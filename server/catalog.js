// ─── Produits, lots, photos et stock ─────────────────────────────────────────
// Tout ce que la page « Produits » de l'admin gère, et ce que le site en montre.
//   - products      : le produit (textes, photos, prix, stock, visible, ordre)
//   - product_lots  : ses lots / variantes (Lot Mini, « Rouge », « Pack de 3 »…)
//   - page_url      : produit qui a sa page faite à la main (nidlylots.html, celle des
//                     pubs). Les autres ont leur page toute seule : /p/<slug>
//   - stock vide    : stock non suivi, le produit reste toujours commandable
// Le stock baisse dès la commande, et revient si elle est annulée ou supprimée.
// Structure de la base : supabase-migration-produits.sql. Tant qu'elle n'est pas
// exécutée, le site marche comme avant et la page « Produits » explique quoi faire.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const sharp = require('sharp');
const { findInCatalog } = require('./pricing');
const r2 = require('./r2');

const ROOT = path.join(__dirname, '..');
const BUCKET = 'nidly-produits';
const MAX_PHOTOS = 10;
const LOW_STOCK = 10; // au-dessus, le site ne montre pas la quantité
const RELEASED = '_annulee'; // dans orders.stock_held : stock déjà remis (commande annulée)

// Produits d'avant la gestion des produits, tant que la migration n'est pas faite (elle
// écrit la même chose dans la base)
const R2 = 'https://pub-12434a5f32c545c093a23ed6f43df5d8.r2.dev/assets/';
const LEGACY = {
  'kit douche zen': { img: R2 + 'sav.jpg' },
  'boites de rangement': { page: 'products/nidlylots.html', img: R2 + 'demo.png' },
  'foodbox 2 compartiments': { page: 'products/foodbox-lots.html', img: R2 + '2compa3.jpg' },
  'foodbox 3 compartiments': { page: 'products/foodbox-lots.html', img: R2 + '3compa2.jpg' }
};
// Produit de chaque lot des pages faites à la main (dans la base, « Lot Mini » était rangé sous FoodBox)
function legacyOwner(slug) {
  if (/^lot-(mini|standard|mega)$/.test(slug)) return 'boites de rangement';
  const m = /^Lot \d+ — ([23]) compartiments$/.exec(slug || '');
  return m ? `foodbox ${m[1]} compartiments` : null;
}

// ── Petits outils ────────────────────────────────────────────────────────────
function norm(s) {
  return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}
function slugify(s) {
  return norm(s).replace(/œ/g, 'oe').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'produit';
}
const text = (v, max) => { const s = String(v ?? '').trim(); return s ? s.slice(0, max) : null; };
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
// Seulement de vraies adresses d'image (pas de « javascript: », pas de texte cassé)
const safeImg = (u) => { const s = String(u || '').trim(); return /^(https?:\/\/|\/(?!\/))[^\s"'<>\\]+$/i.test(s) ? s.slice(0, 600) : null; };
const escHtml = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const slugOf = (p) => p.slug || slugify(p.name);
const urlOf = (p) => (p.page_url ? '/' + String(p.page_url).replace(/^\/+/, '') : `/p/${slugOf(p)}`);
const byPosition = (a, b) => ((a.position ?? 1000) - (b.position ?? 1000)) || String(a.created_at || '').localeCompare(String(b.created_at || ''));

function imagesOf(p) {
  const list = (Array.isArray(p.images) ? p.images : []).map(safeImg).filter(Boolean);
  if (list.length) return list;
  const one = safeImg(p.image_url);
  return one ? [one] : [];
}

module.exports = function registerCatalog(app, deps) {
  const { supabase, authMiddleware, userError, sendError, pages } = deps;

  // Données de démo quand Supabase n'est pas configuré (dev local)
  const mem = {
    products: [
      { id: 'demo-product-0001', name: 'Kit Douche Zen', price: 1500, description: '2 Porte-savonnettes + rangements muraux pour la salle de bain.', image_url: null, badge: null },
      { id: 'demo-product-0002', name: 'Boîtes de Rangement', price: 5700, description: 'Sets de boîtes modulables.', image_url: null, badge: 'lots', page_url: 'products/nidlylots.html' }
    ].map((p, i) => ({ name_ar: null, description_ar: null, images: [], compare_at_price: null, stock: null, active: true, position: i + 1, slug: null, page_url: null, ...p })),
    lots: [['lot-mini', 'Lot Mini', 2000], ['lot-standard', 'Lot Standard', 3600], ['lot-mega', 'Lot Méga', 5700]].map(([slug, name, price], i) => ({
      id: `demo-lot-000${i + 1}`, product_id: 'demo-product-0002', slug, name, price, name_ar: null, tagline: null, compare_at_price: null, stock: null, active: true, position: i + 1
    }))
  };

  // ── Lecture ────────────────────────────────────────────────────────────────
  // { products, lots, ready } — ready = la migration « produits » est faite
  async function readAll() {
    if (!supabase) return { products: mem.products, lots: mem.lots, ready: true };
    const [p, l] = await Promise.all([
      supabase.from('products').select('*').order('created_at'),
      supabase.from('product_lots').select('*').order('created_at')
    ]);
    if (p.error || l.error) throw (p.error || l.error);
    const products = p.data || [], lots = l.data || [];
    const sample = products[0] || lots[0];
    let ready = !!sample && 'stock' in sample && 'active' in sample;
    if (!sample) ready = !(await supabase.from('products').select('id, stock, active, slug').limit(1)).error;
    if (!ready) {
      for (const x of products) {
        const old = LEGACY[norm(x.name)];
        if (old) { x.page_url = old.page || null; if (!safeImg(x.image_url)) x.image_url = old.img; }
      }
      for (const l of lots) {
        const owner = legacyOwner(l.slug), p = owner && products.find(x => norm(x.name) === owner);
        if (p) l.product_id = p.id;
      }
    }
    return { products: [...products].sort(byPosition), lots: [...lots].sort(byPosition), ready };
  }

  // Le site public relit la base au plus toutes les 15 s (les pubs amènent beaucoup de visites)
  let cache = null;
  function forget() { cache = null; }
  async function readPublic() {
    if (cache && cache.exp > Date.now()) return cache.value;
    const value = await readAll();
    cache = { value, exp: Date.now() + 15000 };
    return value;
  }

  const lotsOf = (all, p) => all.lots.filter(l => l.product_id != null && String(l.product_id) === String(p.id));

  // Tout ce qui peut être mis dans une commande, avec le nom écrit sur la commande.
  // Page faite à la main : « Lot Mini ». Autres produits : « Boîte à épices — Pack de 3 ».
  function sellables(all) {
    const byId = new Map(all.products.map(p => [String(p.id), p]));
    const out = [];
    for (const l of all.lots) {
      const p = l.product_id != null ? byId.get(String(l.product_id)) : null;
      const own = !p || !!p.page_url;
      out.push({
        key: `l:${l.id}`, id: l.id, name: own ? l.name : `${p.name} — ${l.name}`, price: Number(l.price) || 0,
        stock: l.stock ?? null, available: l.active !== false && (own || p.active !== false)
      });
    }
    for (const p of all.products) {
      if (!p.page_url && lotsOf(all, p).length) continue; // se commande par lot
      out.push({ key: `p:${p.id}`, id: p.id, name: p.name, price: Number(p.price) || 0, stock: p.stock ?? null, available: p.active !== false });
    }
    return out;
  }

  // ── Ce que le site voit (sans le stock exact) ──────────────────────────────
  const publicStock = (stock) => ({
    sold_out: stock != null && stock <= 0,
    left: stock != null && stock > 0 && stock <= LOW_STOCK ? stock : null
  });
  function publicLot(l, p) {
    return {
      id: l.id, name: l.name, name_ar: l.name_ar || null, price: Number(l.price) || 0,
      compare_at_price: l.compare_at_price || null, tagline: l.tagline || null, slug: l.slug || null,
      page: p?.page_url || null, ...publicStock(l.stock ?? null)
    };
  }
  function publicProduct(all, p) {
    const allLots = lotsOf(all, p);
    const lots = allLots.filter(l => l.active !== false).map(l => publicLot(l, p));
    const images = imagesOf(p);
    // Un produit en lots est épuisé quand tous ses lots le sont
    const st = allLots.length ? { sold_out: lots.every(l => l.sold_out), left: null } : publicStock(p.stock ?? null);
    const prices = lots.map(l => l.price);
    const from = !p.page_url && lots.length > 0;
    return {
      id: p.id, name: p.name, name_ar: p.name_ar || null,
      price: from ? Math.min(...prices) : Number(p.price) || 0,
      price_from: from && new Set(prices).size > 1,
      compare_at_price: p.compare_at_price || null,
      desc: p.description || null, desc_ar: p.description_ar || null,
      image_url: images[0] || null, images, badge: p.badge || null,
      slug: slugOf(p), url: urlOf(p), page_url: p.page_url || null, lots, ...st
    };
  }
  function visible(all, p) {
    if (p.active === false) return false;
    const lots = lotsOf(all, p);
    return !!p.page_url || !lots.length || lots.some(l => l.active !== false);
  }
  function findProduct(all, ref) {
    const r = String(ref || '');
    return all.products.find(p => String(p.id) === r) || all.products.find(p => slugOf(p) === r) || null;
  }

  app.get('/api/products', async (req, res) => {
    try {
      const all = await readPublic();
      res.json(all.products.filter(p => visible(all, p)).map(p => publicProduct(all, p)));
    } catch (err) { sendError(res, err, 'Produits indisponibles'); }
  });
  app.get('/api/products/:ref', async (req, res) => {
    try {
      const all = await readPublic();
      const p = findProduct(all, req.params.ref);
      if (!p || !visible(all, p)) return res.status(404).json({ message: 'Produit introuvable' });
      res.json(publicProduct(all, p));
    } catch (err) { sendError(res, err, 'Produit indisponible'); }
  });
  // Lots des pages faites à la main (nidlylots.html, foodbox-lots.html)
  app.get('/api/lots', async (req, res) => {
    try {
      const all = await readPublic();
      const byId = new Map(all.products.map(p => [String(p.id), p]));
      res.json(all.lots.filter(l => l.active !== false)
        .map(l => [l, l.product_id != null ? byId.get(String(l.product_id)) : null])
        .filter(([, p]) => !p || p.page_url)
        .map(([l, p]) => publicLot(l, p)));
    } catch (err) { sendError(res, err, 'Lots indisponibles'); }
  });

  // Page d'un produit. Le titre, la photo et le prix sont écrits par le serveur pour
  // que le lien partagé (WhatsApp, Facebook, Instagram) affiche le bon aperçu.
  const productFile = () => fs.promises.readFile(path.join(ROOT, 'products', 'produit.html'), 'utf8');
  const productData = (product) => `<script>window.NIDLY_PRODUCT = ${JSON.stringify(product).replace(/</g, '\\u003c').replace(/\u2028|\u2029/g, ' ')};</script>`;
  app.get('/p/:slug', async (req, res) => {
    try {
      let html = await productFile();
      let product = null, failed = false;
      try {
        const all = await readPublic();
        const p = findProduct(all, req.params.slug);
        if (p && visible(all, p)) {
          if (p.page_url) return res.redirect(302, urlOf(p));
          product = publicProduct(all, p);
        }
      } catch (e) { failed = true; console.warn('⚠️  Page produit sans la base :', e.message); }
      if (product) {
        const host = `https://${req.headers.host || ''}`;
        const img = product.images[0] ? (product.images[0].startsWith('/') ? host + product.images[0] : product.images[0]) : '';
        const desc = String(product.desc || 'Paiement à la livraison, partout en Algérie.').replace(/\s+/g, ' ').slice(0, 180);
        const meta = `<title>${escHtml(product.name)} — Nidly</title>
<meta name="description" content="${escHtml(desc)}">
<meta property="og:type" content="product">
<meta property="og:title" content="${escHtml(`${product.name} — ${product.price} DA`)}">
<meta property="og:description" content="${escHtml(desc)}">
<meta property="og:url" content="${escHtml(host + product.url)}">${img ? `\n<meta property="og:image" content="${escHtml(img)}">` : ''}`;
        html = html
          .replace(/<!--META-->[\s\S]*?<!--\/META-->/, () => meta)
          .replace('<!--DATA-->', () => productData(product));
      }
      if (pages) html = await pages.applyProduct(html); // sections ajoutées dans l'éditeur
      res.setHeader('Cache-Control', 'no-cache');
      res.status(product || failed ? 200 : 404).type('html').send(html);
    } catch (err) { sendError(res, err, 'Page indisponible'); }
  });

  // Un vrai produit pour l'aperçu de l'éditeur de pages
  async function samplePage() {
    const all = await readPublic(), list = all.products.filter(p => !p.page_url && visible(all, p));
    const product = list.length ? publicProduct(all, list[0]) : { id: 'exemple', name: 'Exemple de produit', price: 1500, desc: 'La description de ton produit.', images: [], lots: [], sold_out: false, left: null };
    return (await productFile()).replace('<!--DATA-->', () => productData(product));
  }

  // ── Stock ──────────────────────────────────────────────────────────────────
  // items → { "l:<id>": quantité } pour les articles dont le stock est suivi
  function wantedStock(items, list) {
    const wanted = {};
    for (const i of items || []) {
      const c = findInCatalog(i, list);
      if (c && c.stock != null) wanted[c.key] = (wanted[c.key] || 0) + (Number(i.qty) || 1);
    }
    return wanted;
  }
  // Même règle que nidly_stock_set dans supabase-migration-produits.sql
  function memStockSet(held, wanted, strict) {
    const row = (k) => (k.startsWith('p:') ? mem.products : mem.lots).find(x => String(x.id) === k.slice(2));
    const keys = [...new Set([...Object.keys(held), ...Object.keys(wanted)])].filter(k => /^[pl]:/.test(k));
    const diff = (k) => (Number(wanted[k]) || 0) - (Number(held[k]) || 0);
    const missing = keys.filter(k => strict && diff(k) > 0 && row(k)?.stock != null && row(k).stock < diff(k)).map(k => ({ key: k, left: Math.max(0, row(k).stock) }));
    if (missing.length) return { ok: false, missing };
    for (const k of keys) { const r = row(k); if (r && r.stock != null) r.stock -= diff(k); }
    return { ok: true };
  }
  async function stockSet(order, wanted, strict) {
    forget();
    if (!supabase) {
      const r = memStockSet(order?.stock_held || {}, wanted, strict);
      if (r.ok && order) order.stock_held = wanted;
      return r;
    }
    const { data, error } = await supabase.rpc('nidly_stock_set', { p_order: order ? String(order.id) : null, p_wanted: wanted, p_strict: !!strict });
    if (error) throw error;
    return data || { ok: true };
  }

  // Retire le stock d'une commande qui va être créée. Renvoie ce qui a été retiré
  // (à mettre dans orders.stock_held), ou lève une erreur 409 s'il n'y en a plus assez.
  async function reserveStock(items, list, { strict = true } = {}) {
    const wanted = wantedStock(items, list);
    if (!Object.keys(wanted).length) return wanted;
    const r = await stockSet(null, wanted, strict);
    if (r.ok) return wanted;
    const missing = (r.missing || []).map(m => {
      const c = list.find(x => x.key === m.key);
      const mine = items.filter(i => findInCatalog(i, list)?.key === m.key);
      return { ids: mine.map(i => i.id).filter(Boolean), name: c?.name || 'Article', left: m.left };
    });
    const err = userError(missing.map(m => (m.left > 0 ? `Il ne reste que ${m.left} × « ${m.name} ».` : `« ${m.name} » est épuisé.`)).join(' '), 409);
    err.code = 'stock';
    err.items = missing;
    throw err;
  }
  async function releaseStock(held) {
    const back = {};
    for (const [k, n] of Object.entries(held || {})) if (/^[pl]:/.test(k) && Number(n) > 0) back[k] = -Number(n);
    if (Object.keys(back).length) await stockSet(null, back, false);
  }
  // Articles masqués dans l'admin mais encore dans un vieux panier
  function unavailableItems(items, list) {
    return items.map(i => [i, findInCatalog(i, list)]).filter(([, c]) => c && !c.available)
      .map(([i, c]) => ({ ids: i.id ? [i.id] : [], name: c.name, left: 0 }));
  }

  // Après chaque changement d'une commande : annulée → le stock revient ; remise en
  // route ou articles modifiés → le stock suit. Commande d'avant la gestion du stock
  // (stock_held vide) : on n'y touche pas. « Retournée » : stock inchangé, c'est à la
  // boutique de le remettre si le colis revient en bon état.
  async function orderChanged(row, patch) {
    try {
      if (!row || !isObj(row.stock_held) || !(patch.status !== undefined || patch.items !== undefined)) return;
      const held = row.stock_held;
      let wanted;
      if (row.status === 'cancelled') {
        if (held[RELEASED]) return;
        wanted = { [RELEASED]: 1 };
      } else if (held[RELEASED] || patch.items !== undefined) {
        wanted = wantedStock(row.items, sellables(await readAll()));
      } else return;
      await stockSet(row, wanted, false);
    } catch (e) { console.warn('⚠️  Stock non mis à jour pour la commande', row?.id, ':', e.message); }
  }
  async function orderDeleted(row) {
    if (!row || !isObj(row.stock_held) || !['pending', 'confirmed'].includes(row.status || 'pending')) return;
    try { await releaseStock(row.stock_held); }
    catch (e) { console.warn('⚠️  Stock non remis pour la commande supprimée', row.id, ':', e.message); }
  }

  // ── Photos ─────────────────────────────────────────────────────────────────
  // Envoyées chez Cloudflare R2 si les clés sont sur l'hébergeur (server/r2.js), sinon dans
  // Supabase Storage. Jamais sur le disque de l'hébergeur : il est vidé à chaque mise en ligne.
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 12 * 1024 * 1024, files: 1 } }).single('photo');
  async function preparePhoto(buf) {
    try {
      const img = sharp(buf, { failOn: 'none', limitInputPixels: 80e6 }).rotate(); // photo de téléphone : dans le bon sens
      const small = img.resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true });
      const transparent = (await sharp(buf).metadata()).hasAlpha && !(await sharp(buf).stats()).isOpaque;
      return transparent
        ? { ext: 'png', type: 'image/png', buf: await small.png({ quality: 80, compressionLevel: 9, palette: true }).toBuffer() }
        : { ext: 'jpg', type: 'image/jpeg', buf: await small.flatten({ background: '#ffffff' }).jpeg({ quality: 80, mozjpeg: true }).toBuffer() };
    } catch (e) {
      console.warn('Photo illisible :', e.message);
      throw userError('Photo illisible. Envoie une image JPG, PNG ou WebP.');
    }
  }
  async function storePhoto({ buf, ext, type }) {
    const name = `${Date.now()}-${crypto.randomBytes(5).toString('hex')}.${ext}`;
    if (r2.ready()) return r2.put(name, buf, type);
    if (!supabase) {
      const dir = path.join(ROOT, 'assets', 'products');
      await fs.promises.mkdir(dir, { recursive: true });
      await fs.promises.writeFile(path.join(dir, name), buf);
      return `/assets/products/${name}`;
    }
    const box = () => supabase.storage.from(BUCKET);
    const send = () => box().upload(name, buf, { contentType: type, cacheControl: '31536000', upsert: false });
    let { error } = await send();
    if (error && /bucket/i.test(error.message || '')) {
      await supabase.storage.createBucket(BUCKET, { public: true });
      ({ error } = await send());
    }
    if (error) throw error;
    return box().getPublicUrl(name).data.publicUrl;
  }
  // Efface les photos retirées, seulement celles de notre dossier et plus utilisées ailleurs
  async function dropPhotos(urls) {
    try {
      const all = await readAll();
      const used = new Set(all.products.flatMap(imagesOf));
      const gone = [];
      for (const u of urls) if (u && !used.has(u) && !(pages && await pages.usesImage(u))) gone.push(u);
      for (const u of gone) if (r2.ready()) await r2.remove(u);
      if (!supabase) {
        for (const u of gone) if (/^\/assets\/products\/[\w.-]+$/.test(u)) fs.unlink(path.join(ROOT, u), () => {});
        return;
      }
      const names = gone.map(u => u.match(new RegExp(`/object/public/${BUCKET}/([\\w.-]+)$`))?.[1]).filter(Boolean);
      if (names.length) await supabase.storage.from(BUCKET).remove(names);
    } catch (e) { console.warn('Photos non effacées :', e.message); }
  }

  // Photos déjà envoyées dans Supabase, pour les réutiliser dans l'éditeur de pages
  async function listPhotos() {
    if (!supabase) return [];
    const box = supabase.storage.from(BUCKET);
    const { data, error } = await box.list('', { limit: 500, sortBy: { column: 'created_at', order: 'desc' } });
    if (error) throw error;
    return (data || []).filter(f => /\.(jpe?g|png|webp)$/i.test(f.name)).map(f => box.getPublicUrl(f.name).data.publicUrl);
  }

  app.post('/api/admin/products/photo', authMiddleware, (req, res) => {
    upload(req, res, async (err) => {
      try {
        if (err) throw userError(err.code === 'LIMIT_FILE_SIZE' ? 'Photo trop lourde (12 Mo maximum).' : 'Photo non reçue, réessaie.');
        if (!req.file) throw userError('Aucune photo reçue');
        res.status(201).json({ url: await storePhoto(await preparePhoto(req.file.buffer)) });
      } catch (e) { sendError(res, e, 'Photo non enregistrée'); }
    });
  });

  // ── Lecture et vérification du formulaire ──────────────────────────────────
  function readPrice(v, label) {
    const n = Math.round(Number(v));
    if (v === '' || v == null || !Number.isFinite(n) || n < 1 || n > 10000000) throw userError(`Prix manquant ou invalide : ${label}`);
    return n;
  }
  function readCompare(v, price, label) {
    if (v === '' || v == null || Number(v) === 0) return null;
    const n = Math.round(Number(v));
    if (!Number.isFinite(n) || n <= price) throw userError(`L'ancien prix (barré) doit être plus grand que le prix : ${label}`);
    return n;
  }
  function readStock(v, label) {
    if (v === '' || v == null) return null;
    const n = Number(v);
    if (!Number.isInteger(n) || n < -100000 || n > 1000000) throw userError(`Stock invalide : ${label}`);
    return n;
  }
  // Seuls les champs envoyés sont changés
  function readProduct(b, current) {
    const f = {};
    const name = b.name !== undefined ? text(b.name, 120) : current?.name;
    if (!name) throw userError('Donne un nom au produit');
    if (b.name !== undefined || !current) f.name = name;
    if (b.name_ar !== undefined) f.name_ar = text(b.name_ar, 120);
    if (b.description !== undefined) f.description = text(b.description, 4000);
    if (b.description_ar !== undefined) f.description_ar = text(b.description_ar, 4000);
    if (b.badge !== undefined) f.badge = text(b.badge, 30);
    if (b.active !== undefined) f.active = b.active !== false;
    if (b.stock !== undefined) f.stock = readStock(b.stock, name);
    if (b.images !== undefined) {
      if (!Array.isArray(b.images)) throw userError('Photos invalides');
      f.images = [...new Set(b.images.map(safeImg).filter(Boolean))].slice(0, MAX_PHOTOS);
      f.image_url = f.images[0] || null;
    }
    const lots = b.lots === undefined ? null : readLots(b.lots);
    const own = !!current?.page_url;
    if (lots?.length && !own) {
      // Produit en lots : le prix affiché sur l'accueil est celui du lot le moins cher
      f.price = Math.min(...(lots.some(l => l.active) ? lots.filter(l => l.active) : lots).map(l => l.price));
      f.compare_at_price = null;
      f.stock = null;
    } else {
      if (b.price !== undefined || !current) f.price = readPrice(b.price, name);
      if (b.compare_at_price !== undefined) f.compare_at_price = readCompare(b.compare_at_price, f.price ?? Number(current.price), name);
    }
    return { fields: f, lots };
  }
  function readLots(list) {
    if (!Array.isArray(list)) throw userError('Lots invalides');
    if (list.length > 30) throw userError('30 lots maximum par produit');
    const seen = new Set();
    return list.map((l, i) => {
      const name = text(l?.name, 80);
      if (!name) throw userError(`Donne un nom au lot n° ${i + 1}`);
      if (seen.has(norm(name))) throw userError(`Deux lots portent le même nom : ${name}`);
      seen.add(norm(name));
      const price = readPrice(l.price, name);
      const out = {
        id: l.id ? String(l.id) : null, name, name_ar: text(l.name_ar, 80), tagline: text(l.tagline, 160), price,
        compare_at_price: readCompare(l.compare_at_price, price, name), active: l.active !== false, position: i + 1
      };
      if (l.stock !== undefined) out.stock = readStock(l.stock, name);
      return out;
    });
  }

  // ── Écriture ───────────────────────────────────────────────────────────────
  async function dbInsert(table, row) {
    if (!supabase) {
      const full = { id: `${table === 'products' ? 'prod' : 'lot'}-${crypto.randomUUID()}`, created_at: new Date().toISOString(), stock: null, ...row };
      mem[table === 'products' ? 'products' : 'lots'].push(full);
      return full;
    }
    const { data, error } = await supabase.from(table).insert(row).select().single();
    if (error) throw error;
    return data;
  }
  async function dbUpdate(table, id, patch) {
    if (!Object.keys(patch).length) return;
    if (!supabase) { Object.assign(mem[table === 'products' ? 'products' : 'lots'].find(r => String(r.id) === String(id)) || {}, patch); return; }
    const { error } = await supabase.from(table).update(patch).eq('id', id);
    if (error) throw error;
  }
  async function dbDelete(table, id) {
    if (!supabase) {
      const list = mem[table === 'products' ? 'products' : 'lots'];
      const i = list.findIndex(r => String(r.id) === String(id));
      if (i >= 0) list.splice(i, 1);
      return;
    }
    const { error } = await supabase.from(table).delete().eq('id', id);
    if (error) throw error;
  }

  const NOT_READY = 'La base n\'est pas encore à jour : suis l\'étape affichée en haut de la page Produits.';
  async function readForWrite() {
    const all = await readAll();
    if (!all.ready) throw userError(NOT_READY, 409);
    return all;
  }
  function checkName(all, name, exceptId) {
    if (all.products.some(p => String(p.id) !== String(exceptId) && norm(p.name) === norm(name))) throw userError(`Un autre produit s'appelle déjà « ${name} »`);
  }
  function freeSlug(all, name, exceptId) {
    const base = slugify(name);
    const taken = new Set(all.products.filter(p => String(p.id) !== String(exceptId)).map(slugOf));
    if (!taken.has(base)) return base;
    for (let i = 2; ; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
  }

  function adminProduct(all, p) {
    return {
      id: p.id, name: p.name, name_ar: p.name_ar || '', description: p.description || '', description_ar: p.description_ar || '',
      price: Number(p.price) || 0, compare_at_price: p.compare_at_price || null, badge: p.badge || '',
      images: imagesOf(p), stock: p.stock ?? null, active: p.active !== false, page_url: p.page_url || null, url: urlOf(p),
      lots: lotsOf(all, p).map(l => ({
        id: l.id, name: l.name, name_ar: l.name_ar || '', tagline: l.tagline || '', price: Number(l.price) || 0,
        compare_at_price: l.compare_at_price || null, stock: l.stock ?? null, active: l.active !== false,
        fixed: !!l.slug // lot d'une page faite à la main : nom gardé, pas de suppression
      }))
    };
  }

  app.get('/api/admin/products', authMiddleware, async (req, res) => {
    try {
      const all = await readAll();
      res.json({ ready: all.ready, products: all.products.map(p => adminProduct(all, p)) });
    } catch (err) { sendError(res, err, 'Erreur lors du chargement des produits'); }
  });
  // Pour ajouter un article à une commande depuis l'admin
  app.get('/api/admin/catalog', authMiddleware, async (req, res) => {
    try { res.json(sellables(await readAll()).map(({ id, name, price, stock, available }) => ({ id, name, price, stock, available }))); }
    catch (err) { sendError(res, err, 'Erreur lors du chargement du catalogue'); }
  });
  // Texte à coller dans Supabase (les .sql ne sont pas servis au public)
  app.get('/api/admin/products/migration', authMiddleware, async (req, res) => {
    try { res.json({ sql: await fs.promises.readFile(path.join(ROOT, 'supabase-migration-produits.sql'), 'utf8') }); }
    catch (err) { sendError(res, err, 'Fichier introuvable'); }
  });

  app.post('/api/products', authMiddleware, async (req, res) => {
    try {
      const all = await readForWrite();
      const { fields, lots } = readProduct(req.body || {}, null);
      checkName(all, fields.name, null);
      const position = Math.min(999, ...all.products.map(p => p.position ?? 1000)) - 1; // le plus récent en premier
      const p = await dbInsert('products', { images: [], active: true, ...fields, slug: freeSlug(all, fields.name, null), position });
      try {
        for (const { id, ...l } of lots || []) await dbInsert('product_lots', { stock: null, ...l, product_id: p.id });
      } catch (e) {
        for (const l of lotsOf(await readAll(), p)) await dbDelete('product_lots', l.id);
        await dbDelete('products', p.id);
        throw e;
      }
      forget();
      const now = await readAll();
      res.status(201).json(adminProduct(now, findProduct(now, p.id)));
    } catch (err) { sendError(res, err, 'Erreur lors de la création du produit'); }
  });

  app.put('/api/admin/products/order', authMiddleware, async (req, res) => {
    try {
      const all = await readForWrite();
      const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).map(String);
      if (ids.length !== all.products.length || !all.products.every(p => ids.includes(String(p.id)))) throw userError('La liste a changé, recharge la page', 409);
      for (const p of all.products) {
        const position = ids.indexOf(String(p.id)) + 1;
        if (p.position !== position) await dbUpdate('products', p.id, { position });
      }
      forget();
      res.json({ ok: true });
    } catch (err) { sendError(res, err, 'Ordre non enregistré'); }
  });

  app.put('/api/products/:id', authMiddleware, async (req, res) => {
    try {
      const all = await readForWrite();
      const p = all.products.find(x => String(x.id) === String(req.params.id));
      if (!p) return res.status(404).json({ message: 'Produit introuvable' });
      const { fields, lots } = readProduct(req.body || {}, p);
      if (fields.name) checkName(all, fields.name, p.id);
      if (!p.slug) fields.slug = freeSlug(all, p.name, p.id); // l'adresse ne change plus, même si le nom change
      const before = imagesOf(p);

      if (lots) {
        const mine = lotsOf(all, p);
        const keep = new Set(lots.map(l => l.id).filter(Boolean));
        if ([...keep].some(id => !mine.some(m => String(m.id) === id))) throw userError('Un lot a été supprimé entre-temps, recharge la page', 409);
        const removed = mine.filter(m => !keep.has(String(m.id)));
        const fixed = removed.find(m => m.slug);
        if (fixed) throw userError(`« ${fixed.name} » est utilisé par ta page de pub : masque-le au lieu de le supprimer`);
        for (const { id, ...l } of lots) {
          const old = id && mine.find(m => String(m.id) === id);
          if (old?.slug) delete l.name; // le récap et la préparation comptent ces lots par leur nom
          if (old) await dbUpdate('product_lots', old.id, l);
          else await dbInsert('product_lots', { stock: null, ...l, product_id: p.id });
        }
        for (const m of removed) await dbDelete('product_lots', m.id);
      }
      await dbUpdate('products', p.id, fields);
      forget();
      if (fields.images) await dropPhotos(before.filter(u => !fields.images.includes(u)));
      const now = await readAll();
      res.json(adminProduct(now, findProduct(now, p.id)));
    } catch (err) { sendError(res, err, 'Erreur lors de la mise à jour du produit'); }
  });

  app.delete('/api/products/:id', authMiddleware, async (req, res) => {
    try {
      const all = await readForWrite();
      const p = all.products.find(x => String(x.id) === String(req.params.id));
      if (!p) return res.status(404).json({ message: 'Produit introuvable' });
      if (p.page_url) throw userError('Ce produit a sa propre page (celle de tes pubs) : masque-le au lieu de le supprimer');
      for (const l of lotsOf(all, p)) await dbDelete('product_lots', l.id);
      await dbDelete('products', p.id);
      forget();
      await dropPhotos(imagesOf(p));
      res.json({ deleted: true });
    } catch (err) { sendError(res, err, 'Erreur lors de la suppression du produit'); }
  });

  // Pour les commandes : null si la base ne répond pas (la commande est gardée quand même)
  async function loadForOrder() {
    try {
      const all = await readAll();
      return { list: sellables(all), ready: all.ready };
    } catch (e) {
      console.warn('⚠️  Catalogue illisible :', e.message);
      return { list: null, ready: false };
    }
  }

  return { samplePage, listPhotos, loadForOrder, unavailableItems, reserveStock, releaseStock, orderChanged, orderDeleted };
};
