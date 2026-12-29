// ─── Personnalisation des pages (admin/editeur.html) ─────────────────────────
// Chaque page est une liste de sections (js/page-sections.js), avec un brouillon et une
// version en ligne. Gardé dans Supabase, table app_settings (aucune nouvelle table) :
//   site_page:<page>  { draft, live, rev, draft_at, live_at, title }
//   site_hist:<page>  les 20 dernières versions mises en ligne
// Tant qu'une page n'a pas été publiée depuis l'éditeur, le fichier HTML d'origine est
// servi tel quel. Si la base ne répond pas : dernière version connue, sinon l'original.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const S = require('../js/page-sections');
const r2 = require('./r2');

const ROOT = path.join(__dirname, '..');
const KEY = 'site_page:', HIST = 'site_hist:';
const PAGES = {
  accueil: { file: 'index.html', label: 'Accueil', url: '/', paths: ['/', '/index.html'], base: '/' },
  boites: { file: 'products/nidlylots.html', label: 'Boîtes de rangement (page des pubs)', url: '/products/nidlylots.html', paths: ['/products/nidlylots.html'], base: '/products/' },
  foodbox: { file: 'products/foodbox-lots.html', label: 'FoodBox', url: '/products/foodbox-lots.html', paths: ['/products/foodbox-lots.html'], base: '/products/' },
  produit: { file: 'products/produit.html', label: 'Page des produits', url: null, paths: [], base: '/' }
};
// Pages qui suivent seulement les réglages de tout le site (couleurs, logo, barre…)
const THEMED = ['/cart.html', '/politique-confidentialite.html', '/products/personnaliser.html', '/products/foodbox-personnaliser.html'];

const { esc, tr, safeColor, safeImg, safeLink } = S;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const js = (v) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028|\u2029/g, ' ');
const clone = (v) => JSON.parse(JSON.stringify(v));
const readFile = (f) => fs.promises.readFile(path.join(ROOT, f), 'utf8');
const hashOf = (f) => { try { return crypto.createHash('md5').update(fs.readFileSync(path.join(ROOT, f))).digest('hex').slice(0, 8); } catch { return '1'; } };
const VERSION = { css: hashOf('css/page-sections.css'), js: hashOf('js/page-runtime.js') };
const darken = (hex, k) => '#' + [1, 3, 5].map(i => Math.round(parseInt(hex.slice(i, i + 2), 16) * k).toString(16).padStart(2, '0')).join('');

// Contenu de départ, lu dans les pages d'origine
const ORIGIN = require('./pages-origine.json');
const DEFAULTS = Object.fromEntries(Object.keys(PAGES).map(id => [id, S.cleanDoc(ORIGIN[id], id)]));
// La galerie « Photos réelles » est relue dans la page : une photo ajoutée au fichier suit toute seule
try {
  const html = fs.readFileSync(path.join(ROOT, PAGES.boites.file), 'utf8');
  const attr = (s, k) => { const m = new RegExp(`${k}="([^"]*)"`).exec(s); return m ? m[1].replace(/&quot;/g, '"').replace(/&#39;/g, '\'').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim() : ''; };
  const shots = [...html.matchAll(/<div class="pp-item"[^>]*>([\s\S]*?)<\/div>/g)].map((m, i) => ({ id: `photo${i + 1}`, type: 'photo', s: { img: new URL(attr(m[1], 'src'), 'https://x.invalid/products/').href.replace('https://x.invalid', ''), cap: { fr: attr(m[1], 'data-fr'), ar: attr(m[1], 'data-ar') } } }));
  const sec = DEFAULTS.boites.sections.find(x => x.type === 'photos');
  if (sec && shots.length) { sec.b = shots; DEFAULTS.boites = S.cleanDoc(DEFAULTS.boites, 'boites'); }
} catch (e) { console.warn('⚠️  Galerie de départ non relue :', e.message); }
const SITE_DEFAULT = S.cleanDoc(S.SITE_DEFAULT, S.SITE);

module.exports = function registerPages(app, deps) {
  const { supabase, authMiddleware, userError, sendError } = deps;
  const mem = new Map(); // sans Supabase (dev local)

  // ── Base ───────────────────────────────────────────────────────────────────
  async function dbAll() {
    if (!supabase) return new Map([...mem].filter(([k]) => k.startsWith(KEY)).map(([k, v]) => [k.slice(KEY.length), clone(v)]));
    const { data, error } = await supabase.from('app_settings').select('key,value').like('key', `${KEY}%`);
    if (error) throw error;
    return new Map((data || []).map(r => [r.key.slice(KEY.length), r.value || {}]));
  }
  async function dbGet(key) {
    if (!supabase) return mem.has(key) ? clone(mem.get(key)) : null;
    const { data, error } = await supabase.from('app_settings').select('value').eq('key', key).maybeSingle();
    if (error) throw error;
    return data?.value || null;
  }
  async function dbSet(key, value) {
    if (!supabase) { mem.set(key, clone(value)); return; }
    const { error } = await supabase.from('app_settings').upsert({ key, value, updated_at: new Date().toISOString() }, { onConflict: 'key' });
    if (error) throw error;
  }
  async function dbDel(key) {
    if (!supabase) { mem.delete(key); return; }
    const { error } = await supabase.from('app_settings').delete().eq('key', key);
    if (error) throw error;
  }

  // ── Ce qui est en ligne ────────────────────────────────────────────────────
  // Gardé en mémoire et relu au plus toutes les 15 s, sans jamais faire attendre une
  // visiteuse : la version connue part tout de suite, la relecture se fait derrière.
  let cache = null, loading = null;
  const composed = new Map();
  function refresh() {
    if (!loading) {
      loading = dbAll().then(rows => {
        const live = new Map();
        for (const [id, v] of rows) if (v.live) live.set(id, { doc: S.cleanDoc(v.live, id), title: v.title || '', stamp: `${v.live_at || ''}` });
        cache = { live, exp: Date.now() + 15000 };
        composed.clear();
      }).catch(e => { console.warn('⚠️  Pages personnalisées illisibles :', e.message); if (cache) cache.exp = Date.now() + 15000; }).finally(() => { loading = null; });
    }
    return loading;
  }
  async function liveNow() {
    if (!cache) await Promise.race([refresh(), new Promise(r => setTimeout(r, 2500))]);
    else if (cache.exp < Date.now()) refresh();
    return cache?.live || new Map();
  }
  refresh();

  // ── Écriture d'une page complète ───────────────────────────────────────────
  // html : la page d'origine ; doc : ses sections (null = on n'y touche pas) ; site : réglages généraux
  function compose(html, { id, doc, site, title, edit = false, themedPath = '' }) {
    const head = [], ctx = { page: id, edit };
    const part = (type) => site.sections.find(x => x.type === type) || { s: {}, b: [] };
    const changed = (type) => !same(part(type), SITE_DEFAULT.sections.find(x => x.type === type));
    const food = id === 'foodbox' || /foodbox/.test(themedPath), cart = themedPath === '/cart.html';

    // 1) Couleurs, écritures, boutons
    const c = part('t-couleurs').s, col = (k, d) => safeColor(c[k]) || d;
    const main = food ? col('food', '#2a7f7f') : col('main', '#c47b6b');
    const vars = [`--nx-page:${col('bg', '#faf7f2')}`, `--nx-main:${main}`, `--nx-text:${col('text', '#2c2420')}`, `--nx-soft:${col('soft', '#7a5c52')}`, `--nx-light:${food ? '#e0f2f1' : col('light', '#f0e0d6')}`];
    if (c.bg) vars.push(`--cream:${c.bg}`);
    if (c.main) vars.push(`--terra:${c.main}`, `--terracotta:${c.main}`, `--terra-d:${darken(c.main, .84)}`);
    if (c.text) vars.push(`--char:${c.text}`, `--charcoal:${c.text}`);
    if (c.soft) vars.push(`--bark:${c.soft}`);
    if (c.light) vars.push(`--blush:${c.light}`);
    if (c.food) vars.push(`--teal:${c.food}`, `--teal-d:${darken(c.food, .72)}`);
    const f = part('t-polices').s, known = (list, v) => (list.some(x => x[0] && x[0] === v) ? v : '');
    const ft = known(S.FONTS_T, f.title), fb = known(S.FONTS_B, f.body);
    vars.push(`--nx-ft:'${ft || 'Cormorant Garamond'}',serif`, `--nx-fb:'${fb || 'DM Sans'}',sans-serif`);
    const shape = { soft: '.6rem', square: '0' }[part('t-boutons').s.shape];
    vars.push(`--nx-r:${shape || '3rem'}`, `--nx-navh:${['accueil', 'boites', 'foodbox'].includes(id) ? '4rem' : '0rem'}`); // barre du haut posée sur la page
    let css = `:root{${vars.join(';')}}`;
    if (c.bg) css += `nav{background:${c.bg}f0!important}`;
    if (shape) css += `.btn-primary,.btn-ghost,.btn-add,.btn-white,.btn-white-outline,.btn-custom-lot,.btn-photos-reels,.btn-wa,.nav-cart,.nav-cart-btn,.cart-btn,.nav-cart-link,.nav-back,.add,.qty,.msg a,.preset{border-radius:${shape}!important}`;
    if (ft) html = html.replace(/'Cormorant Garamond'/g, `'${ft}'`);
    if (fb) html = html.replace(/'DM Sans'/g, `'${fb}'`);
    if (ft || fb) head.push(`<link href="https://fonts.googleapis.com/css2?${[ft, fb].filter(Boolean).map(n => `family=${n.replace(/ /g, '+')}:wght@300;400;500;600`).join('&')}&display=swap" rel="stylesheet">`);
    const icon = safeImg(part('t-partage').s.icon);
    if (icon) head.push(`<link rel="icon" href="${esc(icon)}">`);

    // 2) Sections de la page
    if (doc) {
      const start = html.indexOf('</nav>') + 6, end = html.indexOf('<footer', start);
      if (start > 5 && end > start) html = `${html.slice(0, start)}\n\n${S.renderSections(doc, ctx)}\n\n${html.slice(end)}`;
      for (const sec of doc.sections) {
        const meta = S.TYPES[sec.type]?.meta;
        if (meta) head.push(`<script>window.NIDLY_LOTS = ${js(meta(sec))};</script>`);
        if (sec.type === 'fiche') {
          const lines = (sec.b || []).filter(b => !b.off && b.s.t).map(b => b.s.t);
          head.push(`<script>window.NIDLY_FICHE = ${js({ fr: lines.map(t => S.plain(t.fr || t.ar)), ar: lines.map(t => S.plain(t.ar || t.fr)) })};</script>`);
        }
      }
      const seo = doc.seo || {}, name = seo.title || (title ? `${title} — Nidly` : '');
      if (id !== 'produit') {
        if (name) html = html.replace(/<title>[\s\S]*?<\/title>/, () => `<title>${esc(name)}</title>`);
        if (seo.desc) head.push(`<meta name="description" content="${esc(seo.desc)}">`, `<meta property="og:description" content="${esc(seo.desc)}">`);
        if (name) head.push(`<meta property="og:title" content="${esc(name)}">`);
        if (safeImg(seo.img)) head.push(`<meta property="og:image" content="${esc(seo.img)}">`);
      }
    }

    // 3) En-tête : barre d'annonce, logo, menu
    const sid = (type) => (edit ? ` data-sid="${esc(part(type).id)}" data-site="1"` : '');
    const bar = part('t-barre').s;
    if (bar.on && S.has(bar.t)) {
      const tag = safeLink(bar.l) ? 'a' : 'div';
      css += `:root{--nx-bar:38px}body{padding-top:38px}nav{top:38px!important}`;
      html = html.replace(/<body[^>]*>/, m => `${m}\n<${tag} class="nx-bar" data-nxl${sid('t-barre')}${tag === 'a' ? ` href="${esc(safeLink(bar.l))}"` : ''} style="background:${safeColor(bar.bg) || '#2c2420'};color:${safeColor(bar.fg) || '#ffffff'}"><span${tr(bar.t, 't', ctx)}</span></${tag}>`);
    }
    const h = part('t-entete'), logo = safeImg(h.s.logo);
    html = html.replace(/(<a\b[^>]*class="nav-logo"[^>]*>)([\s\S]*?)(<\/a>)/, (m, a, inner, z) => {
      if (edit) a = a.replace(/>$/, `${sid('t-entete')}>`);
      return a + (logo && !/Food/.test(inner) ? `<img src="${esc(logo)}" alt="Nidly" style="height:${Number(h.s.logoh) || 36}px;width:auto;display:block">` : inner) + z;
    });
    const items = (h.b || []).filter(b => !b.off && S.has(b.s.t));
    const menu = (cls) => items.map(b => `<a href="${esc(safeLink(b.s.l) || '#')}"${edit ? ` data-bid="${esc(b.id)}"` : ''}${cls}${tr(b.s.t, 't', ctx)}</a>`).join('\n    ');
    if (changed('t-entete') && !cart) {
      const old = /(<div class="nav-links">)[\s\S]*?(<\/div>)/;
      if (old.test(html)) html = html.replace(old, (m, a, z) => `<div class="nav-links" data-nxl>\n    ${menu('')}\n  ${z}`);
      else if (h.s.show === 'all') html = html.replace(/(<a\b[^>]*class="nav-logo"[\s\S]*?<\/a>)/, (m) => `${m}\n  <div class="nx-links" data-nxl>\n    ${menu('')}\n  </div>`);
      if (h.s.show === 'all' && items.length) html = html.replace(/<nav>/, () => `<nav class="nx-hasmenu">\n  <button type="button" class="nx-burger" aria-label="Menu" aria-expanded="false">☰</button>`)
        .replace(/<\/nav>/, () => `</nav>\n<div class="nx-drawer" data-nxl hidden>\n    ${menu('')}\n</div>`);
    }
    // 4) Bas de page et bulle WhatsApp
    const foot = part('t-pied');
    if (changed('t-pied') && !cart) {
      html = html.replace(/<footer[\s\S]*?<\/footer>/, () => `<footer class="nx-foot" data-nxl${sid('t-pied')} style="background:${safeColor(foot.s.bg) || 'var(--nx-text)'};color:${safeColor(foot.s.fg) || '#ffffff'}">
  <div class="nx-foot-links">${(foot.b || []).filter(b => !b.off && S.has(b.s.t)).map(b => `<a href="${esc(safeLink(b.s.l) || '#')}"${/^https?:/.test(b.s.l || '') ? ' target="_blank" rel="noopener"' : ''}${edit ? ` data-bid="${esc(b.id)}"` : ''}${tr(b.s.t, 't', ctx)}</a>`).join('')}</div>
  ${S.el('p', 'nx-foot-text', foot.s.text, 'text', ctx)}
</footer>`);
    } else if (edit) html = html.replace(/<footer\b/, () => `<footer${sid('t-pied')}`);
    const wa = part('t-whatsapp').s;
    if (wa.show) {
      css += '.wa-float{display:none!important}';
      if (wa.show === 'all' && !cart) html = html.replace(/<\/body>/, () => `<div class="nx-wafloat" data-nxl${sid('t-whatsapp')}>${S.el('div', 'nx-wabubble', wa.t, 't', ctx)}<a href="https://wa.me/${S.digits(wa.phone) || S.WA_PHONE}" target="_blank" rel="noopener" aria-label="WhatsApp">${S.WA_SVG}</a></div>\n</body>`);
    }

    // 5) Fichiers communs. Dans l'aperçu : ni pixel Meta, ni statistiques
    html = html.replace(/<\/head>/, () => `${head.join('\n')}\n<link rel="stylesheet" href="/css/page-sections.css?v=${VERSION.css}">\n<style id="nx-theme">${css}</style>\n</head>`)
      .replace(/<\/body>/, () => `<script src="/js/page-runtime.js?v=${VERSION.js}"></script>\n</body>`);
    if (edit) html = html.replace(/<script async src="https:\/\/www\.googletagmanager[^>]*><\/script>/g, '').replace(/<noscript>[\s\S]*?<\/noscript>/g, '')
      .replace(/<head>/, () => `<head>\n<base href="${PAGES[id]?.base || '/'}">\n<script>window.NIDLY_EDIT = true; window.fbq = function () {};</script>`);
    return html;
  }

  const siteOf = (live) => live.get(S.SITE)?.doc || SITE_DEFAULT;
  async function pageHtml(key, file, opts, live) {
    const stamp = `${live.get(opts.id)?.stamp || ''}|${live.get(S.SITE)?.stamp || ''}`;
    const hit = composed.get(key);
    if (hit && hit.stamp === stamp) return hit.html;
    const html = compose(await readFile(file), { ...opts, site: siteOf(live) });
    composed.set(key, { stamp, html });
    return html;
  }
  function serve(file, optsOf) {
    return async (req, res, next) => {
      try {
        const live = await liveNow(), opts = optsOf(req, live);
        if (!opts || !(opts.doc || live.get(S.SITE))) return next(); // rien de publié : fichier d'origine
        const html = await pageHtml(`${opts.id}|${opts.themedPath || ''}`, file, opts, live);
        res.setHeader('Cache-Control', 'no-cache');
        res.type('html').send(html);
      } catch (e) { console.warn('⚠️  Page servie sans personnalisation :', e.message); next(); }
    };
  }
  for (const [id, p] of Object.entries(PAGES)) for (const u of p.paths) app.get(u, serve(p.file, (req, live) => ({ id, doc: live.get(id)?.doc })));
  for (const p of THEMED) app.get(p, serve(p.slice(1), () => ({ id: '', doc: null, themedPath: p })));
  app.get('/pages/:slug', serve('server/page-modele.html', (req, live) => { const x = live.get('p-' + req.params.slug); return x ? { id: 'p-' + req.params.slug, doc: x.doc, title: x.title } : null; }));

  // Page d'un produit (/p/<slug>) : server/catalog.js écrit la fiche, on ajoute le reste
  async function applyProduct(html) {
    try {
      const live = await liveNow(), doc = live.get('produit')?.doc;
      return doc || live.get(S.SITE) ? compose(html, { id: 'produit', doc, site: siteOf(live) }) : html;
    } catch (e) { console.warn('⚠️  Page produit sans personnalisation :', e.message); return html; }
  }

  // ── Admin ──────────────────────────────────────────────────────────────────
  const isCustom = (id) => /^p-[a-z0-9-]{1,60}$/.test(id);
  const known = (id) => id === S.SITE || Object.prototype.hasOwnProperty.call(PAGES, id) || isCustom(id);
  const original = (id) => (id === S.SITE ? SITE_DEFAULT : DEFAULTS[id] || { sections: [], seo: {} });
  const urlOf = (id) => (isCustom(id) ? `/pages/${id.slice(2)}` : PAGES[id]?.url || null);
  async function rowFor(req) {
    const id = String(req.params.id || '');
    if (!known(id)) throw userError('Page inconnue', 404);
    const row = await dbGet(KEY + id);
    if (!row && isCustom(id)) throw userError('Cette page n\'existe plus', 404);
    return { id, row: row || { rev: 0 } };
  }
  const view = (id, row) => ({
    id, url: urlOf(id), title: row.title || PAGES[id]?.label || '', custom: isCustom(id), rev: row.rev || 0,
    live: !!row.live, live_at: row.live_at || null, draft_at: row.draft_at || null, changed: !!row.draft && !same(row.draft, row.live || original(id)),
    doc: S.cleanDoc(row.draft || row.live || original(id), id), origin: isCustom(id) ? null : original(id)
  });
  const checkRev = (row, rev) => { if (Number(rev) !== (row.rev || 0)) { const e = userError('Cette page a été changée ailleurs (autre onglet ou autre appareil). Recharge l\'éditeur.', 409); throw e; } };
  const route = (fn, msg) => async (req, res) => { try { await fn(req, res); } catch (e) { sendError(res, e, msg); } };

  app.get('/api/admin/pages', authMiddleware, route(async (req, res) => {
    const rows = await dbAll();
    const line = (id, row = {}) => ({ id, title: row.title || PAGES[id]?.label, url: urlOf(id), custom: isCustom(id), live: !!row.live, changed: !!row.draft && !same(row.draft, row.live || original(id)) });
    res.json({
      pages: [...Object.keys(PAGES).map(id => line(id, rows.get(id))), ...[...rows].filter(([id]) => isCustom(id)).map(([id, r]) => line(id, r)).sort((a, b) => a.title.localeCompare(b.title, 'fr'))],
      storage: r2.ready() ? 'cloudflare' : 'supabase'
    });
  }, 'Pages indisponibles'));

  app.post('/api/admin/pages', authMiddleware, route(async (req, res) => {
    const title = String(req.body?.title || '').trim().slice(0, 80);
    if (!title) throw userError('Donne un nom à la page');
    const model = S.MODELS[req.body?.model] || S.MODELS.vide;
    const rows = await dbAll();
    if ([...rows.keys()].filter(isCustom).length >= 100) throw userError('100 pages au maximum');
    const base = title.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/œ/g, 'oe').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'page';
    let id = `p-${base}`;
    for (let i = 2; rows.has(id); i++) id = `p-${base}-${i}`;
    const from = req.body?.from ? rows.get(String(req.body.from)) : null; // dupliquer une page
    const doc = from && isCustom(String(req.body.from)) ? (from.draft || from.live) : { sections: model.types.map(S.make) };
    if (!from && doc.sections[0]?.s?.title) doc.sections[0].s.title = { fr: title, ar: '' };
    const row = { title, rev: 1, draft: S.cleanDoc(doc, id), draft_at: new Date().toISOString() };
    await dbSet(KEY + id, row);
    res.status(201).json(view(id, row));
  }, 'Page non créée'));

  // Images déjà en ligne, pour les réutiliser
  app.get('/api/admin/pages/images', authMiddleware, route(async (req, res) => {
    const seen = new Set(), list = [];
    const add = (u) => { const x = safeImg(u); if (x && !seen.has(x)) { seen.add(x); list.push(x); } };
    if (r2.ready()) { try { (await r2.list()).forEach(x => add(x.url)); } catch (e) { console.warn('⚠️  Images Cloudflare illisibles :', e.message); } }
    if (deps.catalog?.listPhotos) { try { (await deps.catalog.listPhotos()).forEach(add); } catch (e) { console.warn('⚠️  Images Supabase illisibles :', e.message); } }
    // Celles des pages d'origine, copiées dans le dossier « assets » du site
    try { fs.readdirSync(path.join(ROOT, 'assets')).filter(f => /\.(jpe?g|png|webp)$/i.test(f)).forEach(f => add(S.R2 + f)); } catch { /* dossier absent */ }
    res.json({ images: list.slice(0, 600), storage: r2.ready() ? 'cloudflare' : 'supabase' });
  }, 'Images indisponibles'));

  app.post('/api/admin/pages/preview', authMiddleware, route(async (req, res) => {
    const id = String(req.body?.id || '');
    if (!known(id) || id === S.SITE) throw userError('Page inconnue', 404);
    const doc = S.cleanDoc(req.body.doc, id), site = S.cleanDoc(req.body.site || SITE_DEFAULT, S.SITE);
    const html = id === 'produit' && deps.catalog?.samplePage ? await deps.catalog.samplePage() : await readFile(PAGES[id]?.file || 'server/page-modele.html');
    res.json({ html: compose(html, { id, doc, site, title: String(req.body.title || ''), edit: req.body.edit !== false }) });
  }, 'Aperçu indisponible'));

  app.get('/api/admin/pages/:id', authMiddleware, route(async (req, res) => { const { id, row } = await rowFor(req); res.json(view(id, row)); }, 'Page indisponible'));

  app.put('/api/admin/pages/:id', authMiddleware, route(async (req, res) => {
    const { id, row } = await rowFor(req);
    checkRev(row, req.body?.rev);
    const doc = S.cleanDoc(req.body.doc, id);
    if (JSON.stringify(doc).length > 700000) throw userError('Cette page est trop lourde. Mets une partie sur une autre page.');
    const next = { ...row, draft: doc, draft_at: new Date().toISOString(), rev: (row.rev || 0) + 1 };
    if (isCustom(id) && req.body.title !== undefined) next.title = String(req.body.title).trim().slice(0, 80) || row.title;
    await dbSet(KEY + id, next);
    const { doc: _d, origin: _o, ...info } = view(id, next);
    res.json(info);
  }, 'Brouillon non enregistré'));

  app.post('/api/admin/pages/:id/publish', authMiddleware, route(async (req, res) => {
    const { id, row } = await rowFor(req);
    checkRev(row, req.body?.rev);
    const doc = S.cleanDoc(row.draft || row.live || original(id), id), at = new Date().toISOString();
    if (!row.live || !same(doc, row.live)) {
      const hist = (await dbGet(HIST + id))?.list || [];
      await dbSet(HIST + id, { list: [{ at, by: String(req.user?.email || '').slice(0, 120), doc }, ...hist].slice(0, 20) });
    }
    const next = { ...row, draft: null, live: doc, live_at: at, rev: (row.rev || 0) + 1 };
    await dbSet(KEY + id, next);
    cache = null; await refresh();
    res.json(view(id, next));
  }, 'Page non publiée'));

  // what : « draft » (oublier le brouillon) ou « original » (remettre la page d'origine en ligne)
  app.post('/api/admin/pages/:id/reset', authMiddleware, route(async (req, res) => {
    const { id, row } = await rowFor(req);
    checkRev(row, req.body?.rev);
    const next = { ...row, draft: null, rev: (row.rev || 0) + 1 };
    if (req.body?.what === 'original') { next.live = null; next.live_at = null; if (isCustom(id)) next.draft = row.draft || row.live; }
    else if (!row.live && isCustom(id)) throw userError('Cette page n\'a pas encore été publiée : il n\'y a pas de version à reprendre.');
    await dbSet(KEY + id, next);
    cache = null; await refresh();
    res.json(view(id, next));
  }, 'Retour en arrière impossible'));

  app.get('/api/admin/pages/:id/history', authMiddleware, route(async (req, res) => {
    const { id } = await rowFor(req);
    const list = (await dbGet(HIST + id))?.list || [];
    res.json({ list: list.map(x => ({ at: x.at, by: x.by, count: x.doc?.sections?.length || 0, doc: S.cleanDoc(x.doc, id) })) });
  }, 'Versions indisponibles'));

  app.delete('/api/admin/pages/:id', authMiddleware, route(async (req, res) => {
    const { id } = await rowFor(req);
    if (!isCustom(id)) throw userError('Cette page fait partie du site : tu peux la modifier, pas la supprimer');
    await dbDel(KEY + id); await dbDel(HIST + id);
    cache = null; await refresh();
    res.json({ deleted: true });
  }, 'Page non supprimée'));

  // Une photo encore utilisée dans une page (brouillon, en ligne ou ancienne version) ne doit pas être effacée
  async function usesImage(url) {
    const rows = await dbAll();
    if ([...rows.values()].some(v => JSON.stringify(v).includes(url))) return true;
    for (const id of rows.keys()) if (JSON.stringify(await dbGet(HIST + id) || '').includes(url)) return true;
    return false;
  }

  return { applyProduct, usesImage, compose, DEFAULTS, SITE_DEFAULT };
};
