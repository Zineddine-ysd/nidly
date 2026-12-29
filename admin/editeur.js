/* ── Éditeur de pages Nidly ───────────────────────────────────────────────────
   Gauche : les sections. Milieu : la vraie page, en brouillon. Droite : les réglages.
   Chaque changement est gardé en brouillon tout seul ; rien n'est en ligne avant « Publier ».
   Types de sections et vérifications : js/page-sections.js (partagé avec le serveur). */
const S = window.NidlySections;
const $ = (id) => document.getElementById(id);
const clone = (v) => JSON.parse(JSON.stringify(v));
const SITE = S.SITE;
const ed = { pages: [], products: [], storage: '', page: null, site: null, sel: null, tab: 'sections', dev: innerWidth <= 760 ? 'm' : 'd', lang: 'fr', open: new Set(), undo: [], redo: [], dirty: { page: false, site: false }, images: null };

// Petit constructeur d'éléments : jamais de HTML avec du texte saisi
function h(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v; else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k in n && !['list', 'style', 'role'].includes(k)) n[k] = v; else n.setAttribute(k, v === true ? '' : v);
  }
  n.append(...kids.flat().filter(x => x != null && x !== false));
  return n;
}
const btn = (label, onclick, cls = 'btn btn-ghost btn-sm', props = {}) => h('button', { type: 'button', class: cls, onclick, ...props }, label);

// ── Accès au document ────────────────────────────────────────────────────────
const docOf = (scope) => (scope === 'site' ? ed.site.doc : ed.page.doc);
const secs = (scope) => docOf(scope).sections;
const findSec = (scope, sid) => secs(scope).find(s => s.id === sid);
const pageId = (scope) => (scope === 'site' ? SITE : ed.page.id);
const helpers = { product: (id) => ed.products.find(p => String(p.id) === String(id))?.name };
function current() {
  if (!ed.sel) return null;
  const sec = findSec(ed.sel.scope, ed.sel.sid); if (!sec) return null;
  const b = ed.sel.bid ? (sec.b || []).find(x => x.id === ed.sel.bid) : null;
  return { scope: ed.sel.scope, sec, b, def: S.TYPES[sec.type], bdef: b && S.TYPES[sec.type].blocks[b.type] };
}

// ── Changements, annuler, refaire ────────────────────────────────────────────
const snap = () => JSON.stringify({ id: ed.page.id, page: ed.page.doc, title: ed.page.title, site: ed.site.doc });
let lastKey = '', lastAt = 0;
function commit(scope, fn, { key = '', keepForm = false } = {}) {
  const now = Date.now();
  if (!key || key !== lastKey || now - lastAt > 1200) { ed.undo.push(snap()); if (ed.undo.length > 100) ed.undo.shift(); }
  lastKey = key; lastAt = now; ed.redo = [];
  fn();
  touched(scope);
  if (!(keepForm && ed.tab === 'page')) drawTree(); // onglet Page : le champ en cours de frappe est dans la liste
  if (!keepForm) drawForm();
  drawTop();
}
function touched(scope) {
  ed.dirty[scope] = true; saveSoon();
  preview(scope === 'site');
}
function travel(from, to) {
  if (!from.length) return;
  to.push(snap());
  const s = JSON.parse(from.pop());
  const siteChanged = JSON.stringify(s.site) !== JSON.stringify(ed.site.doc);
  ed.page.doc = s.page; ed.page.title = s.title; ed.site.doc = s.site;
  if (ed.sel && !current()) ed.sel = null;
  lastKey = ''; ed.dirty.page = true; if (siteChanged) ed.dirty.site = true;
  saveSoon(); preview(siteChanged); drawAll();
}

// ── Enregistrement automatique du brouillon ──────────────────────────────────
let saveTimer = null, saving = Promise.resolve(), blocked = false;
function state(text, bad) { $('saveState').textContent = text; $('saveState').classList.toggle('bad', !!bad); }
function saveSoon(ms = 1200) { if (blocked) return; state('Modifié…'); clearTimeout(saveTimer); saveTimer = setTimeout(save, ms); }
async function saveOne(scope) {
  if (!ed.dirty[scope]) return;
  const v = scope === 'site' ? ed.site : ed.page;
  ed.dirty[scope] = false;
  try {
    const r = await api(`/api/admin/pages/${encodeURIComponent(v.id)}`, { method: 'PUT', body: { rev: v.rev, doc: v.doc, ...(scope === 'page' && v.custom ? { title: v.title } : {}) } });
    Object.assign(v, { rev: r.rev, live: r.live, live_at: r.live_at, changed: r.changed });
  } catch (e) {
    ed.dirty[scope] = true;
    if (e.status === 409) blocked = true;
    throw e;
  }
}
function save() {
  clearTimeout(saveTimer);
  saving = saving.catch(() => {}).then(async () => {
    if (blocked || !(ed.dirty.page || ed.dirty.site)) return;
    state('Enregistrement…');
    try { await saveOne('page'); await saveOne('site'); state(ed.dirty.page || ed.dirty.site ? 'Modifié…' : 'Brouillon enregistré'); drawTop(); }
    catch (e) {
      state(blocked ? 'Changé ailleurs : recharge l\'éditeur' : 'Pas enregistré, je réessaie…', true);
      if (!blocked) { clearTimeout(saveTimer); saveTimer = setTimeout(save, 6000); } else showToast(e.message, 8000);
      throw e;
    }
  });
  saving.catch(() => {});
  return saving;
}
addEventListener('beforeunload', (e) => { if (ed.dirty.page || ed.dirty.site) { e.preventDefault(); e.returnValue = ''; } });

// ── Aperçu ───────────────────────────────────────────────────────────────────
// La page est écrite par le serveur, comme en ligne. Ensuite, seules les sections changées
// sont refaites ici, avec le même code : le résultat suit pendant qu'on tape.
let frame = null, shown = new Map(), fullTimer = null, partTimer = null, fullRun = 0;
const ctx = () => ({ edit: true, page: ed.page.id });
const needsServer = (sec) => S.TYPES[sec.type]?.reload;
const keyOf = (sec) => JSON.stringify(sec);
function preview(full) {
  if (full) { clearTimeout(fullTimer); fullTimer = setTimeout(loadPreview, 350); return; }
  clearTimeout(partTimer); partTimer = setTimeout(patchPreview, 60);
}
async function loadPreview() {
  const run = ++fullRun; clearTimeout(fullTimer); $('wait').hidden = false;
  let r;
  try { r = await api('/api/admin/pages/preview', { method: 'POST', body: { id: ed.page.id, title: ed.page.title, doc: ed.page.doc, site: ed.site.doc } }); }
  catch (e) { if (run === fullRun) { $('wait').hidden = true; showToast(`Aperçu : ${e.message}`, 4000); } return; }
  if (run !== fullRun) return;
  const now = new Map(ed.page.doc.sections.map(s => [s.id, keyOf(s)]));
  const f = h('iframe', { title: 'Aperçu de la page' });
  f.style.visibility = 'hidden';
  f.addEventListener('load', () => {
    if (run !== fullRun) { f.remove(); return; }
    const top = frame?.contentWindow?.scrollY || 0, old = frame;
    frame = f; shown = now; ready(f); fit();
    try { f.contentWindow.scrollTo({ top, behavior: 'instant' }); } catch { /* vieux navigateur */ }
    f.style.visibility = ''; if (old) old.remove(); $('wait').hidden = true;
    mark(!old || !!ed.jump); ed.jump = false;
    patchPreview(); // changements arrivés pendant le chargement
  }, { once: true });
  f.srcdoc = r.html;
  $('stage').appendChild(f);
}
function patchPreview() {
  const d = frame?.contentDocument; if (!d?.body) return;
  const list = ed.page.doc.sections, changed = list.filter(s => shown.get(s.id) !== keyOf(s));
  if (changed.some(needsServer)) return preview(true);
  const foot = d.querySelector('footer'); if (!foot) return preview(true);
  const parent = foot.parentNode, nodes = new Map([...d.querySelectorAll('.nx-s[data-sid]')].map(n => [n.dataset.sid, n]));
  const want = [];
  for (const s of list) {
    let n = nodes.get(s.id);
    if (!n || shown.get(s.id) !== keyOf(s)) {
      const t = d.createElement('template'); t.innerHTML = S.renderSection(s, ctx());
      const fresh = t.content.firstElementChild;
      if (n) { if (fresh) n.replaceWith(fresh); else n.remove(); }
      n = fresh;
    }
    if (n) want.push(n);
  }
  for (const [sid, n] of nodes) if (!list.some(s => s.id === sid)) n.remove();
  const have = [...d.querySelectorAll('.nx-s[data-sid]')];
  if (have.length !== want.length || have.some((n, i) => n !== want[i])) want.forEach(n => parent.insertBefore(n, foot));
  shown = new Map(list.map(s => [s.id, keyOf(s)]));
  const w = frame.contentWindow;
  try { w.nxInit?.(d); if (changed.some(s => s.type === 'acc-produits')) w.loadProducts?.(); } catch (e) { console.warn(e); }
  mark();
}
const FRAME_CSS = `*{cursor:pointer!important} [data-sid]:hover{outline:2px dashed #2C6ECB;outline-offset:-2px} .ed-sel{outline:3px solid #2C6ECB!important;outline-offset:-3px} [data-bid]:hover{outline:2px dashed #2C6ECB;outline-offset:2px} .ed-bsel{outline:3px solid #2C6ECB!important;outline-offset:2px} .pp-lightbox{display:none!important}
#ed-tool{position:absolute;right:8px;z-index:99998;display:flex;gap:2px;background:#2C2420;border-radius:10px;padding:3px;box-shadow:0 4px 16px rgba(0,0,0,.3);direction:ltr} #ed-tool button{width:40px;height:38px;border:0;border-radius:8px;background:none;color:#fff;font:600 16px sans-serif} #ed-tool button:hover{background:rgba(255,255,255,.18)} #ed-tool button:disabled{opacity:.3}`;
function ready(f) {
  const d = f.contentDocument, w = f.contentWindow;
  d.head.appendChild(Object.assign(d.createElement('style'), { textContent: FRAME_CSS }));
  const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
  d.addEventListener('submit', stop, true);
  d.addEventListener('click', (e) => {
    const t = e.target.closest ? e.target : e.target.parentElement;
    const tool = t.closest('#ed-tool button');
    if (tool) { stop(e); return doTool(tool.dataset.t); }
    if (t.closest('.type-tab')) return; // onglets de FoodBox : utiles pour voir les autres lots
    const lang = t.closest('.lang-btn');
    stop(e);
    if (lang) return setLang(lang.dataset.lang || (/FR/.test(lang.textContent) ? 'fr' : 'ar'));
    const sec = t.closest('[data-sid]');
    if (!sec) { if (t.closest('nav')) select({ scope: 'site', sid: 'entete' }); return; }
    const scope = sec.dataset.site ? 'site' : 'page';
    let bid = t.closest('[data-bid]')?.dataset.bid;
    const s = findSec(scope, sec.dataset.sid), lot = t.closest('.lot-card');
    if (lot && s) bid = (s.b || []).find(b => b.s.slug === lot.dataset.slug)?.id;
    if (!s) return;
    select({ scope, sid: s.id, bid: (s.b || []).some(b => b.id === bid) ? bid : null }, { focus: t.closest('[data-f]')?.dataset.f });
  }, true);
  d.addEventListener('keydown', keys);
  applyLang(w);
}
const doTool = (t) => { const c = current(); if (c) ({ up: () => move(c, -1), down: () => move(c, 1), dup: () => duplicate(c), hide: () => toggle(c), add: () => addDialog(secs('page').indexOf(c.sec) + 1), del: () => remove(c) })[t]?.(); };
// Cadre bleu autour de ce qui est choisi, avec une petite barre d'outils
function mark(scroll) {
  const d = frame?.contentDocument; if (!d?.body) return;
  d.querySelectorAll('.ed-sel,.ed-bsel').forEach(n => n.classList.remove('ed-sel', 'ed-bsel'));
  d.getElementById('ed-tool')?.remove();
  if (!ed.sel) return;
  const n = d.querySelector(`[data-sid="${CSS.escape(ed.sel.sid)}"]`); if (!n) return;
  let b = ed.sel.bid && n.querySelector(`[data-bid="${CSS.escape(ed.sel.bid)}"]`);
  const c = current();
  if (!b && c?.b?.s.slug) b = [...n.querySelectorAll('.lot-card')].find(x => x.dataset.slug === c.b.s.slug);
  (b || n).classList.add(b ? 'ed-bsel' : 'ed-sel');
  if (b) { // montrer l'image du diaporama ou la réponse choisie
    const sl = b.closest('.nx-slides'); if (sl?.nxGo) sl.nxGo([...sl.querySelectorAll('.nx-slide')].indexOf(b));
    if (b.tagName === 'DETAILS') b.open = true;
  }
  if (scroll) (b || n).scrollIntoView({ block: b ? 'center' : 'start', behavior: 'smooth' });
  if (ed.sel.scope !== 'page') return;
  const i = secs('page').indexOf(c.sec), last = secs('page').length - 1, tool = d.createElement('div');
  tool.id = 'ed-tool';
  for (const [t, icon, title, off] of [['up', '↑', 'Monter la section', i <= 0], ['down', '↓', 'Descendre la section', i >= last], ['dup', '⧉', 'Dupliquer', !canAdd(c.sec.type)], ['hide', c.sec.off ? '🙈' : '👁', 'Cacher ou montrer', c.def.noHide], ['del', '🗑', 'Supprimer', c.def.fixed], ['add', '+', 'Ajouter une section en dessous']]) {
    const x = d.createElement('button'); x.type = 'button'; x.dataset.t = t; x.textContent = icon; x.title = title; x.setAttribute('aria-label', title); x.disabled = !!off; tool.appendChild(x);
  }
  d.body.appendChild(tool);
  const place = () => { if (tool.isConnected) tool.style.top = `${Math.max(8, n.getBoundingClientRect().top + frame.contentWindow.scrollY + 8)}px`; };
  place(); setTimeout(place, 400); setTimeout(place, 1500);
}
function fit() {
  if (!frame) return;
  const box = $('stage').getBoundingClientRect(), m = ed.dev === 'm', width = m ? 390 : Math.max(1200, Math.round(box.width));
  const k = Math.min(1, (box.width - (m ? 16 : 0)) / width);
  Object.assign(frame.style, { width: `${width}px`, height: `${Math.round(box.height / k)}px`, transform: `translateX(-50%) scale(${k})` });
}
function applyLang(w) {
  const l = ed.lang, d = w.document;
  if (d.documentElement.lang === l) return;
  try { if (typeof w.setLang === 'function') w.setLang(l); else [...d.querySelectorAll('.lang-btn')].find(b => (b.dataset.lang || (/FR/.test(b.textContent) ? 'fr' : 'ar')) === l)?.dispatchEvent(new w.MouseEvent('click')); } catch (e) { console.warn(e); }
  // Pages dont le bouton est écouté par le script de la page : on passe par lui sans l'éditeur
  if (d.documentElement.lang !== l) { d.documentElement.lang = l; d.documentElement.dir = l === 'ar' ? 'rtl' : 'ltr'; }
}
function setLang(l) { ed.lang = l; localStorage.setItem('nidly_lang', l); drawTop(); preview(true); }

// ── Actions sur les sections et leurs éléments ───────────────────────────────
function select(sel, { focus, scroll } = {}) {
  ed.sel = sel;
  if (sel) { ed.open.add(sel.sid); const zone = sel.scope === 'site' && S.TYPES[findSec('site', sel.sid)?.type]?.zone; ed.tab = zone === 'theme' ? 'theme' : 'sections'; }
  drawTree(); drawForm(); mark(scroll);
  if (focus) { const i = $('form').querySelector(`[data-k="${focus}"]`); if (i) { i.focus({ preventScroll: true }); i.scrollIntoView({ block: 'center' }); } }
}
const listOf = (c) => (c.b ? c.sec.b : secs(c.scope));
const itemOf = (c) => c.b || c.sec;
const count = (type) => secs('page').filter(s => s.type === type).length;
const canAdd = (type) => { const d = S.TYPES[type]; return !!d && S.allowed(type, ed.page.id) && !(d.max && count(type) >= d.max) && secs('page').length < S.MAX_SECTIONS; };
const canAddBlock = (sec, type) => { const t = S.TYPES[sec.type]?.blocks?.[type]; return !!t && !t.fixed && (sec.b || []).length < S.MAX_BLOCKS && !(t.max && sec.b.filter(b => b.type === type).length >= t.max); };
function moveTo(scope, list, from, to) { if (from === to || to < 0 || to >= list.length) return; commit(scope, () => list.splice(to, 0, list.splice(from, 1)[0])); if (ed.sel) mark(true); }
function move(c, step) { const l = listOf(c), i = l.indexOf(itemOf(c)); moveTo(c.scope, l, i, i + step); }
function freshIds(x) { const y = clone(x); y.id = S.newId(); if (y.s?._anchor) delete y.s._anchor; (y.b || []).forEach(b => { b.id = S.newId(); }); return y; }
function duplicate(c) {
  if (c.b ? !canAddBlock(c.sec, c.b.type) : !canAdd(c.sec.type)) return;
  const l = listOf(c), copy = freshIds(itemOf(c));
  commit(c.scope, () => { l.splice(l.indexOf(itemOf(c)) + 1, 0, copy); ed.sel = c.b ? { ...ed.sel, bid: copy.id } : { scope: c.scope, sid: copy.id }; }); mark(true);
}
async function toggle(c) {
  const x = itemOf(c); if (c.b ? c.bdef.fixed : c.def.noHide) return;
  if (!x.off && !c.b && c.def.buy && c.def.fixed && !await confirmDialog({ title: 'Cacher les lots ?', text: 'Sans cette section, on ne peut plus commander depuis cette page. Si c\'est la page de tes pubs, les clientes ne pourront plus acheter.', okLabel: 'Cacher', danger: true })) return;
  commit(c.scope, () => { if (x.off) delete x.off; else x.off = true; });
}
function remove(c) {
  if (c.b ? c.bdef.fixed : c.def.fixed) return;
  const l = listOf(c);
  commit(c.scope, () => { l.splice(l.indexOf(itemOf(c)), 1); ed.sel = c.b ? { scope: c.scope, sid: c.sec.id } : null; });
  showToast('Supprimé. « Annuler » (↶) le remet.');
}
function rename(c) {
  const x = itemOf(c), i = h('input', { type: 'text', maxLength: 60, value: x.name || '', placeholder: c.b ? c.bdef.label : c.def.label });
  dialog('Renommer', h('div', {}, h('div', { class: 'ed-f' }, h('label', {}, 'Nom dans la liste (les clientes ne le voient pas)', i)), h('div', { class: 'dialog-btns' }, btn('Enregistrer', () => { commit(c.scope, () => { const v = i.value.trim(); if (v) x.name = v; else delete x.name; }); closeDialog(); }, 'btn btn-primary'))));
  i.focus();
}
const CLIP = 'nidly_editeur_copie';
const clip = () => { try { return JSON.parse(localStorage.getItem(CLIP) || 'null'); } catch { return null; } };
function copy(c) { localStorage.setItem(CLIP, JSON.stringify({ kind: c.b ? 'block' : 'section', type: c.sec.type, item: itemOf(c) })); showToast('Copié. Tu peux le coller ici ou sur une autre page.'); }
function paste(c) {
  const x = clip(); if (!x) return;
  if (x.kind === 'section') {
    if (!canAdd(x.item.type)) return showToast('Cette section ne va pas sur cette page');
    const n = freshIds(x.item), at = c && c.scope === 'page' ? secs('page').indexOf(c.sec) + 1 : secs('page').length;
    commit('page', () => { secs('page').splice(at, 0, n); ed.sel = { scope: 'page', sid: n.id }; });
  } else {
    if (!c || c.sec.type !== x.type || !canAddBlock(c.sec, x.item.type)) return showToast('Choisis d\'abord une section du même genre');
    const n = freshIds(x.item);
    commit(c.scope, () => { c.sec.b.splice(c.b ? c.sec.b.indexOf(c.b) + 1 : c.sec.b.length, 0, n); ed.sel = { scope: c.scope, sid: c.sec.id, bid: n.id }; });
  }
  mark(true);
}
function addSection(type, at) {
  if (!canAdd(type)) return;
  // Section d'origine remise après suppression : elle revient avec son contenu d'origine
  const from = S.TYPES[type].page && ed.page.origin?.sections.find(s => s.type === type);
  const n = from ? freshIds(from) : S.make(type);
  commit('page', () => { secs('page').splice(at ?? secs('page').length, 0, n); ed.sel = { scope: 'page', sid: n.id }; ed.open.add(n.id); });
  closeDialog(); mark(true);
}
function addBlock(sec, scope, type) {
  if (!canAddBlock(sec, type)) return;
  const sample = S.TYPES[sec.type].preset?.().b?.find(b => b.type === type), n = { id: S.newId(), type, s: clone(sample?.s || {}) };
  if (S.TYPES[sec.type].blocks[type].photo) delete n.s.img;
  // À la suite des éléments du même genre
  let at = sec.b.length; for (let i = sec.b.length - 1; i >= 0; i--) if (sec.b[i].type === type) { at = i + 1; break; }
  commit(scope, () => { sec.b.splice(at, 0, n); ed.sel = { scope, sid: sec.id, bid: n.id }; }); mark(true);
}
async function addPhotos(sec, scope, type) {
  const key = S.TYPES[sec.type].blocks[type].photo, room = S.MAX_BLOCKS - sec.b.length;
  const urls = await pickImages({ many: room }); if (!urls?.length) return;
  const live = findSec(scope, sec.id); if (!live) return;
  commit(scope, () => live.b.push(...urls.slice(0, room).map(u => ({ id: S.newId(), type, s: { [key]: u } }))));
  showToast(`${urls.length} photo${urls.length > 1 ? 's ajoutées' : ' ajoutée'}`);
}

// ── Barre du haut ────────────────────────────────────────────────────────────
function drawTop() {
  if (!ed.page) return;
  $('pageName').textContent = ed.page.title;
  $('undo').disabled = !ed.undo.length; $('redo').disabled = !ed.redo.length;
  document.querySelectorAll('[data-dev]').forEach(b => { b.classList.toggle('on', b.dataset.dev === ed.dev); b.setAttribute('aria-pressed', b.dataset.dev === ed.dev); });
  document.querySelectorAll('.ed-top [data-lang]').forEach(b => { b.classList.toggle('on', b.dataset.lang === ed.lang); b.setAttribute('aria-pressed', b.dataset.lang === ed.lang); });
  $('publish').disabled = !(ed.dirty.page || ed.dirty.site || ed.page.changed || ed.site.changed || (ed.page.custom && !ed.page.live));
}

// ── Liste des sections ───────────────────────────────────────────────────────
function row({ scope, sec, b, list }) {
  const d = S.TYPES[sec.type], bd = b && d.blocks[b.type], x = b || sec, sel = ed.sel && ed.sel.sid === sec.id && (ed.sel.bid || null) === (b?.id || null);
  const fixed = b ? bd.fixed : scope === 'site', noHide = b ? bd.fixed : scope === 'site' || d.noHide, folds = !b && d.blocks && scope !== 'zz';
  const open = ed.open.has(sec.id), title = b ? S.blockTitle(sec, b, helpers) : S.sectionTitle(sec), pic = b && bd.photo && S.safeImg(b.s[bd.photo]);
  const li = h('li', { 'data-id': x.id },
    h('div', { class: `ed-row${sel ? ' on' : ''}${x.off ? ' off' : ''}` },
      h('button', { type: 'button', class: `grip${fixed || list.length < 2 ? ' no' : ''}`, title: 'Glisser pour déplacer', 'aria-label': 'Glisser pour déplacer', onpointerdown: (e) => drag(e, li, scope, list), onkeydown: (e) => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); const i = list.indexOf(x); moveTo(scope, list, i, i + (e.key === 'ArrowUp' ? -1 : 1)); } } }, '⠿'),
      h('button', { type: 'button', class: 'name', onclick: () => select({ scope, sid: sec.id, bid: b?.id || null }, { scroll: true }) }, pic ? h('img', { src: pic, alt: '', loading: 'lazy' }) : !b && h('i', { style: 'font-style:normal' }, d.icon), h('span', {}, title)),
      folds && h('button', { type: 'button', class: 'act fold', 'aria-label': open ? 'Replier' : 'Déplier', 'aria-expanded': String(open), onclick: () => { if (open) ed.open.delete(sec.id); else ed.open.add(sec.id); drawTree(); } }, open ? '▾' : '▸'),
      !noHide && h('button', { type: 'button', class: 'act', title: x.off ? 'Montrer' : 'Cacher', 'aria-label': x.off ? 'Montrer' : 'Cacher', onclick: () => toggle({ scope, sec, b, def: d, bdef: bd }) }, x.off ? '🙈' : '👁'),
      scope !== 'site' && h('button', { type: 'button', class: 'act', title: 'Plus d\'actions', 'aria-label': 'Plus d\'actions', onclick: (e) => menu(e.currentTarget, { scope, sec, b, def: d, bdef: bd }) }, '⋯')));
  if (folds && open) {
    const types = S.blockTypes(d, pageId(scope)).filter(([, t]) => !t.fixed);
    li.append(h('ul', { class: 'ed-list' }, sec.b.map(y => row({ scope, sec, b: y, list: sec.b })), types.map(([t, bt]) => h('li', { class: 'nodrag' },
      h('button', { type: 'button', class: 'ed-add', disabled: !canAddBlock(sec, t), onclick: () => addBlock(sec, scope, t) }, `+ ${bt.label}`),
      bt.photo && h('button', { type: 'button', class: 'ed-add', disabled: sec.b.length >= S.MAX_BLOCKS, onclick: () => addPhotos(sec, scope, t) }, '+ Plusieurs photos d\'un coup')))));
  }
  return li;
}
function drawTree() {
  const box = $('tree'), top = box.scrollTop, zone = (z) => secs('site').filter(s => S.TYPES[s.type].zone === z).map(sec => row({ scope: 'site', sec, list: [] }));
  document.querySelectorAll('.ed-tabs button').forEach(b => { b.classList.toggle('on', b.dataset.tab === ed.tab); b.setAttribute('aria-selected', b.dataset.tab === ed.tab); });
  $('main').classList.toggle('has-sel', !!ed.sel);
  if (ed.tab === 'theme') box.replaceChildren(h('p', { class: 'ed-note' }, 'Ces réglages changent toutes les pages du site en même temps.'), h('ul', { class: 'ed-list' }, zone('theme')));
  else if (ed.tab === 'page') box.replaceChildren(...pageTab());
  else {
    const list = secs('page');
    box.replaceChildren(h('div', { class: 'ed-zone' }, 'Haut du site (toutes les pages)'), h('ul', { class: 'ed-list' }, zone('top')),
      h('div', { class: 'ed-zone' }, 'Cette page'), h('ul', { class: 'ed-list' }, list.map(sec => row({ scope: 'page', sec, list }))),
      h('button', { type: 'button', class: 'ed-add big', onclick: () => addDialog(list.length) }, '+ Ajouter une section'),
      h('div', { class: 'ed-zone' }, 'Bas du site (toutes les pages)'), h('ul', { class: 'ed-list' }, zone('bottom')));
  }
  box.scrollTop = top;
}
// Déplacer au doigt ou à la souris
function drag(ev, li, scope, list) {
  if (ev.button) return;
  ev.preventDefault();
  const ul = li.parentNode, items = [...ul.children].filter(x => !x.classList.contains('nodrag')), from = items.indexOf(li), grip = ev.currentTarget, line = h('li', { class: 'ed-drop nodrag' }), box = $('tree');
  let to = from, moved = false;
  grip.setPointerCapture?.(ev.pointerId); li.classList.add('ed-dragging');
  const onMove = (e) => {
    moved = true;
    const r = box.getBoundingClientRect(); if (e.clientY < r.top + 40) box.scrollTop -= 12; else if (e.clientY > r.bottom - 40) box.scrollTop += 12;
    to = items.length; for (let i = 0; i < items.length; i++) { const q = items[i].getBoundingClientRect(); if (e.clientY < q.top + q.height / 2) { to = i; break; } }
    ul.insertBefore(line, items[to] || items[items.length - 1].nextSibling);
  };
  const end = (e) => {
    grip.removeEventListener('pointermove', onMove); grip.removeEventListener('pointerup', end); grip.removeEventListener('pointercancel', end);
    line.remove(); li.classList.remove('ed-dragging');
    if (moved && e.type === 'pointerup') moveTo(scope, list, from, to > from ? to - 1 : to);
  };
  grip.addEventListener('pointermove', onMove); grip.addEventListener('pointerup', end); grip.addEventListener('pointercancel', end);
}
let menuEl = null;
function closeMenu() { menuEl?.remove(); menuEl = null; }
function menu(at, c) {
  closeMenu();
  const l = listOf(c), i = l.indexOf(itemOf(c)), fixed = c.b ? c.bdef.fixed : c.def.fixed, x = clip();
  const it = (label, fn, off, cls = '') => h('button', { type: 'button', class: cls, disabled: !!off, onclick: () => { closeMenu(); fn(); } }, label);
  menuEl = h('div', { class: 'ed-menu', role: 'menu' }, it('Monter', () => move(c, -1), i <= 0), it('Descendre', () => move(c, 1), i >= l.length - 1),
    it('Dupliquer', () => duplicate(c), c.b ? !canAddBlock(c.sec, c.b.type) : !canAdd(c.sec.type)), it('Copier', () => copy(c), fixed), it('Coller en dessous', () => paste(c), !x),
    it('Renommer', () => rename(c)), it('Supprimer', () => remove(c), fixed, 'red'));
  document.body.appendChild(menuEl);
  const r = at.getBoundingClientRect(), m = menuEl.getBoundingClientRect();
  menuEl.style.left = `${Math.max(8, Math.min(innerWidth - m.width - 8, r.right - m.width))}px`; menuEl.style.top = `${Math.max(8, Math.min(innerHeight - m.height - 8, r.bottom + 4))}px`;
}
document.addEventListener('pointerdown', (e) => { if (menuEl && !menuEl.contains(e.target)) closeMenu(); });

// ── Réglages ─────────────────────────────────────────────────────────────────
function drawForm() {
  const box = $('form'), c = current(), top = box.querySelector('.ed-scroll')?.scrollTop || 0, same = box.dataset.for === JSON.stringify(ed.sel);
  box.dataset.for = JSON.stringify(ed.sel);
  if (!c) { box.replaceChildren(h('div', { class: 'ed-empty', style: 'padding:1.4rem' }, 'Appuie sur un endroit de la page, ou sur une section dans la liste, pour changer ses textes, ses photos et ses couleurs.')); return; }
  const x = itemOf(c), bd = c.bdef, body = h('div', { class: 'ed-scroll', style: 'padding:1rem' });
  const back = () => select(c.b ? { scope: c.scope, sid: c.sec.id } : null);
  const head = h('div', { class: 'ed-fhead' }, h('button', { type: 'button', class: `ed-ic${c.b ? '' : ' ed-back'}`, 'aria-label': 'Retour', title: 'Retour', onclick: back }, '←'), h('h2', {}, c.b ? S.blockTitle(c.sec, c.b, helpers) : S.sectionTitle(c.sec)),
    c.scope === 'page' && h('button', { type: 'button', class: 'ed-ic', 'aria-label': 'Plus d\'actions', onclick: (e) => menu(e.currentTarget, c) }, '⋯'));
  const note = c.b ? bd.note : c.def.note; if (note) body.append(h('p', { class: 'ed-note' }, note));
  if (x.off) body.append(h('p', { class: 'ed-note' }, 'Caché : les clientes ne le voient pas. ', btn('Montrer', () => toggle(c), 'ed-link')));
  const fields = (c.b ? bd.fields : c.def.fields || []).filter(f => !f.pages || f.pages.includes(ed.page.id));
  fields.forEach(f => body.append(field(f, x, c.scope)));
  if (!c.b && c.def.blocks) {
    const types = S.blockTypes(c.def, pageId(c.scope));
    body.append(h('div', { class: 'ed-h' }, 'Éléments'), h('ul', { class: 'ed-list' }, c.sec.b.map(y => h('li', {}, h('div', { class: `ed-row${y.off ? ' off' : ''}` }, h('button', { type: 'button', class: 'name', onclick: () => select({ scope: c.scope, sid: c.sec.id, bid: y.id }, { scroll: true }) }, c.def.blocks[y.type].photo && S.safeImg(y.s.img) && h('img', { src: S.safeImg(y.s.img), alt: '', loading: 'lazy' }), h('span', {}, S.blockTitle(c.sec, y, helpers))), h('span', { class: 'act', 'aria-hidden': 'true', style: 'text-align:center' }, '›'))))));
    types.filter(([, t]) => !t.fixed).forEach(([t, bt]) => { body.append(h('button', { type: 'button', class: 'ed-add', disabled: !canAddBlock(c.sec, t), onclick: () => addBlock(c.sec, c.scope, t) }, `+ ${bt.label}`)); if (bt.photo) body.append(h('button', { type: 'button', class: 'ed-add', onclick: () => addPhotos(c.sec, c.scope, t) }, '+ Plusieurs photos d\'un coup')); });
  }
  if (!c.b && c.scope === 'page') {
    const more = h('details', { open: ed.more, ontoggle: (e) => { ed.more = e.currentTarget.open; } }, h('summary', {}, 'Espace, couleurs et affichage'));
    S.COMMON.filter(f => f.k && (!f.generic || !c.def.native)).forEach(f => more.append(field(f, x, c.scope)));
    body.append(more);
  }
  if (!(c.b ? bd.fixed : c.def.fixed)) body.append(h('div', { style: 'margin-top:1rem' }, btn(c.b ? 'Supprimer cet élément' : 'Supprimer cette section', () => remove(c), 'ed-link red')));
  box.replaceChildren(head, body);
  if (same) body.scrollTop = top;
}
let fid = 0;
// Un champ du formulaire ; o = la section ou l'élément, o.s = ses réglages
function field(f, o, scope) {
  if (f.t === 'head') return h('div', { class: 'ed-h' }, f.label);
  const id = `f${++fid}`, v = o.s[f.k], key = `${o.id}.${f.k}`;
  const set = (val, keepForm = true) => commit(scope, () => { if (val === undefined || val === '' || val === false) delete o.s[f.k]; else o.s[f.k] = val; }, { key, keepForm });
  const wrap = (...kids) => h('div', { class: 'ed-f' }, h('label', { htmlFor: id }, f.label), ...kids, f.hint && h('div', { class: 'ed-hint' }, f.hint));
  switch (f.t) {
    case 'text': {
      const cur = () => ({ fr: '', ar: '', ...(o.s[f.k] || {}) });
      const input = (l) => { const i = h(f.long ? 'textarea' : 'input', { id: l === 'fr' ? id : `${id}a`, 'data-k': l === ed.lang ? f.k : null, maxLength: f.long ? 5000 : 300, dir: l === 'ar' ? 'rtl' : 'ltr', 'aria-label': `${f.label}, ${l === 'fr' ? 'français' : 'arabe'}`, oninput: () => { const n = cur(); n[l] = i.value; set(n.fr || n.ar ? n : undefined); } }); if (!f.long) i.type = 'text'; i.value = cur()[l]; return i; };
      const a = input('fr'), b = input('ar'); let last = a; [a, b].forEach(i => i.addEventListener('focus', () => { last = i; }));
      const around = (mark) => { const s = last.selectionStart ?? last.value.length, e = last.selectionEnd ?? s, sel = last.value.slice(s, e) || 'mot'; last.setRangeText(`${mark}${sel}${mark}`, s, e, 'select'); last.dispatchEvent(new Event('input')); last.focus(); };
      return h('div', { class: 'ed-f' }, f.rich && h('span', { class: 'ed-fmt' }, h('button', { type: 'button', title: 'Mettre en gras', onclick: () => around('**') }, h('b', {}, 'G')), h('button', { type: 'button', title: 'Mettre en couleur', onclick: () => around('*') }, 'Couleur')), h('label', { htmlFor: id }, f.label),
        h('div', { class: 'ed-two' }, h('div', { class: 'l' }, a, h('i', {}, 'FR')), h('div', { class: 'l ar' }, b, h('i', {}, 'AR'))), f.hint && h('div', { class: 'ed-hint' }, f.hint));
    }
    case 'plain': { const i = h('input', { id, type: 'text', 'data-k': f.k, maxLength: f.max || 200, value: v || '', oninput: () => set(i.value) }); return wrap(i); }
    case 'date': { const i = h('input', { id, type: 'datetime-local', value: v || '', onchange: () => set(i.value) }); return wrap(i); }
    case 'check': return h('div', { class: 'ed-f' }, h('label', { class: 'ed-check' }, h('input', { type: 'checkbox', checked: !!v, onchange: (e) => set(e.target.checked) }), f.label));
    case 'select': { const i = h('select', { id, onchange: () => set(i.value) }, f.options.map(([a, b]) => h('option', { value: a }, b))); i.value = v ?? f.d ?? f.options[0][0]; return wrap(i); }
    case 'range': { const out = h('output', {}, `${v ?? f.d} ${f.unit}`.trim()), i = h('input', { id, type: 'range', min: f.min, max: f.max, step: f.step, oninput: () => { out.textContent = `${i.value} ${f.unit}`.trim(); set(Number(i.value)); } }); i.value = v ?? f.d; return wrap(h('div', { class: 'ed-range' }, i, out)); }
    case 'color': {
      const t = h('input', { type: 'text', value: v || '', placeholder: f.d ? `${f.d} (actuelle)` : 'Celle de la page', maxLength: 7, 'aria-label': `${f.label}, code`, onchange: () => { const c = S.safeColor(t.value.startsWith('#') ? t.value : `#${t.value}`); t.value = c; if (c) p.value = c; set(c); } });
      const p = h('input', { id, type: 'color', value: v || f.d || '#ffffff', oninput: () => { t.value = p.value; set(p.value); } });
      return wrap(h('div', { class: 'ed-color' }, p, t, btn('Effacer', () => { t.value = ''; p.value = f.d || '#ffffff'; set(''); }, 'ed-link')));
    }
    case 'image': return h('div', { class: 'ed-f' }, h('div', { class: 'lab' }, f.label), h('div', { class: 'ed-img' }, S.safeImg(v) ? h('img', { class: 'pic', src: S.safeImg(v), alt: '' }) : h('div', { class: 'pic' }),
      h('div', {}, btn(v ? 'Changer' : 'Choisir une photo', async () => { const u = await pickImages(); if (u?.[0]) set(u[0], false); }, 'btn btn-ghost btn-sm', { 'data-k': f.k }), v && h('div', {}, btn('Retirer', () => set('', false), 'ed-link red')))));
    case 'images': {
      const l = v || [], put = (n) => set(n.length ? n : undefined, false), swap = (i, j) => { const n = [...l]; [n[i], n[j]] = [n[j], n[i]]; put(n); };
      return h('div', { class: 'ed-f' }, h('div', { class: 'lab' }, f.label), h('div', { class: 'ed-pics' }, l.map((u, i) => h('div', { class: 'p' }, h('img', { src: S.safeImg(u), alt: `Photo ${i + 1}`, loading: 'lazy' }), h('button', { type: 'button', 'aria-label': 'Avancer', disabled: !i, onclick: () => swap(i, i - 1) }, '←'), h('button', { type: 'button', 'aria-label': 'Reculer', disabled: i === l.length - 1, onclick: () => swap(i, i + 1) }, '→'), h('button', { type: 'button', 'aria-label': 'Retirer', onclick: () => put(l.filter((_, k) => k !== i)) }, '✕')))),
        l.length < f.max && h('button', { type: 'button', class: 'ed-add', onclick: async () => { const u = await pickImages({ many: f.max - l.length }); if (u?.length) put([...(o.s[f.k] || []), ...u].slice(0, f.max)); } }, '+ Ajouter des photos'));
    }
    case 'product': { const i = h('select', { id, 'data-k': f.k, onchange: () => set(i.value) }, h('option', { value: '' }, 'Choisir…'), ed.products.map(p => h('option', { value: String(p.id) }, p.name))); i.value = v || ''; return wrap(i); }
    case 'link': {
      const opts = [['', 'Aucun lien']], here = secs('page');
      ed.pages.filter(p => p.url).forEach(p => opts.push([p.id === 'accueil' ? '/index.html' : p.url, p.title]));
      opts.push(['/cart.html', 'Panier'], ['/products/personnaliser.html', 'Composer son lot']);
      ed.products.filter(p => !p.page_url).forEach(p => opts.push([p.url, `Produit : ${p.name}`]));
      if (scope === 'page') here.forEach(s => opts.push([ANCHOR[s.type] || `#${s.s._anchor || `sec-${s.id}`}`, `Sur cette page : ${S.sectionTitle(s)}`]));
      opts.push([`https://wa.me/${S.WA_PHONE}`, 'WhatsApp'], ['?', 'Autre adresse…']);
      const other = h('input', { type: 'text', value: v || '', placeholder: 'https://… ou /pages/…', 'aria-label': 'Autre adresse', style: 'margin-top:.4rem', onchange: () => { const u = S.safeLink(other.value) || S.safeLink(`https://${other.value}`); if (other.value && !u) showToast('Cette adresse n\'est pas valable'); other.value = u; set(u); } });
      const i = h('select', { id, 'data-k': f.k, onchange: () => { other.hidden = i.value !== '?'; if (i.value === '?') other.focus(); else { other.value = i.value; set(i.value); } } }, opts.filter((x, n) => opts.findIndex(y => y[0] === x[0]) === n).map(([a, b]) => h('option', { value: a }, b)));
      i.value = v || ''; if (i.value !== (v || '')) i.value = '?'; other.hidden = i.value !== '?';
      return wrap(i, other);
    }
    default: return h('span');
  }
}
const ANCHOR = { lots: '#lots', 'lots-foodbox': '#lots', photos: '#photos-reels', 'acc-produits': '#products' };

// ── Onglet « Page » ──────────────────────────────────────────────────────────
function pageTab() {
  const p = ed.page, seo = { id: 'seo', s: p.doc.seo || (p.doc.seo = {}) }, out = [];
  if (p.custom) { const i = h('input', { type: 'text', id: 'pTitle', value: p.title, maxLength: 80, onchange: () => { const t = i.value.trim(); if (t) commit('page', () => { p.title = t; }, { key: 'titre' }); } }); out.push(h('div', { class: 'ed-f' }, h('label', { htmlFor: 'pTitle' }, 'Nom de la page'), i)); }
  if (p.url) out.push(h('div', { class: 'ed-f' }, h('div', { class: 'lab' }, 'Adresse'), h('div', { class: 'ed-hint', style: 'word-break:break-all' }, location.origin + p.url), btn('Copier l\'adresse', (e) => copyText(location.origin + p.url, e.currentTarget)), ' ', p.live || !p.custom ? h('a', { class: 'btn btn-ghost btn-sm', href: p.url, target: '_blank', rel: 'noopener' }, 'Voir en ligne ↗') : h('div', { class: 'ed-hint' }, 'Cette adresse marchera après « Publier ».')));
  if (p.id === 'produit') out.push(h('p', { class: 'ed-note' }, 'Le titre et l\'image partagée de chaque produit viennent de sa fiche dans la page Produits.'));
  else { out.push(h('div', { class: 'ed-h' }, 'Google et liens partagés')); S.SEO.forEach(f => out.push(field(f, seo, 'page'))); }
  out.push(h('div', { class: 'ed-h' }, 'Revenir en arrière'), h('div', {}, btn('Oublier mon brouillon', dropDraft, 'ed-link', { disabled: p.custom && !p.live })), h('div', {}, btn('Voir les versions d\'avant', historyDialog, 'ed-link')));
  if (p.custom) out.push(h('div', {}, p.live && btn('Retirer du site sans supprimer', unpublish, 'ed-link')), h('div', {}, btn('Supprimer la page', deletePage, 'ed-link red')));
  return out;
}

// ── Fenêtres ─────────────────────────────────────────────────────────────────
let onClose = null;
function dialog(title, body, closed) { onClose?.(); onClose = closed || null; $('dlgT').textContent = title; $('dlgB').replaceChildren(body); openOverlay('dlg'); }
function closeDialog() { closeOverlay('dlg'); const f = onClose; onClose = null; f?.(); }
$('dlgX').onclick = closeDialog;
$('dlg').addEventListener('click', (e) => { if (e.target === $('dlg')) closeDialog(); });
const choice = (icon, title, text, onclick, props = {}) => h('button', { type: 'button', class: 'ed-choice', onclick, ...props }, h('em', {}, icon), h('span', {}, h('b', {}, title), text && h('small', {}, text)));

function addDialog(at) {
  const own = [], groups = {};
  for (const d of Object.values(S.TYPES)) { if (!S.allowed(d.type, ed.page.id) || d.fixed || !canAdd(d.type)) continue; if (d.page) own.push(d); else (groups[d.group] ||= []).push(d); }
  const body = h('div', {}), draw = (q) => {
    const ok = (d) => !q || normTxt(`${d.label} ${d.about || ''}`).includes(normTxt(q)), part = (t, l) => { const x = l.filter(ok); return x.length ? [h('div', { class: 'section-title' }, t), h('div', { class: 'ed-choices' }, x.map(d => choice(d.icon, d.label, d.about || 'Comme celle d\'origine de cette page.', () => addSection(d.type, at), { 'data-type': d.type })))] : []; };
    list.replaceChildren(...['Images', 'Texte', 'Vente', 'Confiance'].flatMap(g => part(g, groups[g] || [])), ...part('Sections d\'origine de cette page', own));
    if (!list.children.length) list.append(h('p', { class: 'ed-empty' }, secs('page').length >= S.MAX_SECTIONS ? 'Cette page est pleine.' : 'Rien ne correspond.'));
  }, list = h('div', {});
  body.append(h('div', { class: 'ed-f' }, h('input', { type: 'text', placeholder: 'Chercher : photos, avis, questions…', 'aria-label': 'Chercher une section', oninput: (e) => draw(e.target.value) })), clip()?.kind === 'section' && canAdd(clip().item.type) ? btn(`Coller « ${S.sectionTitle(clip().item)} »`, () => { closeDialog(); paste(current()); }) : '', list);
  draw(''); dialog('Ajouter une section', body);
}

function pagesDialog() {
  const line = (p) => h('div', { class: 'ed-line' }, h('button', { type: 'button', class: 'go grow', onclick: () => { closeDialog(); openPage(p.id); } }, h('b', { style: 'font-weight:600' }, p.title), h('small', {}, p.url ? p.url : 'La page de chaque produit ajouté')),
    p.changed && h('span', { class: 'ed-tag wait' }, 'Brouillon'), p.custom ? h('span', { class: `ed-tag${p.live ? ' ok' : ''}` }, p.live ? 'En ligne' : 'Pas en ligne') : p.live && h('span', { class: 'ed-tag ok' }, 'Personnalisée'));
  dialog('Pages', h('div', {}, ed.pages.map(line), h('div', { class: 'dialog-btns' }, btn('+ Nouvelle page', newPageDialog, 'btn btn-primary'))));
}
function newPageDialog() {
  let model = 'vente';
  const name = h('input', { type: 'text', id: 'npName', maxLength: 80, placeholder: 'Ex : Offre Ramadan' }), err = h('div', { class: 'ed-hint', role: 'alert', style: 'color:#B3261E' });
  const box = h('div', { class: 'ed-choices' }), draw = () => box.replaceChildren(...Object.entries(S.MODELS).map(([k, m]) => choice({ vide: '📄', vente: '🛒', questions: '❓', apropos: '👋' }[k], m.label, m.about, () => { model = k; draw(); }, { class: `ed-choice${k === model ? ' on' : ''}`, 'aria-pressed': String(k === model) })));
  draw();
  const go = btn('Créer la page', async () => {
    go.disabled = true; err.textContent = '';
    try { await save(); const p = await api('/api/admin/pages', { method: 'POST', body: { title: name.value, model } }); await loadPages(); closeDialog(); setPage(p); showToast('Page créée. Elle n\'est pas en ligne tant que tu ne publies pas.', 4000); }
    catch (e) { err.textContent = e.message; go.disabled = false; }
  }, 'btn btn-primary');
  dialog('Nouvelle page', h('div', {}, h('div', { class: 'ed-f' }, h('label', { htmlFor: 'npName' }, 'Nom de la page'), name), h('div', { class: 'ed-f' }, h('div', { class: 'lab' }, 'Commencer avec'), box), err, h('div', { class: 'dialog-btns' }, go)));
  name.focus();
}
async function deletePage() {
  const p = ed.page;
  if (!await confirmDialog({ title: `Supprimer « ${p.title} » ?`, text: 'La page et ses versions sont effacées pour de bon. Si une pub ou un lien mène dessus, il ne marchera plus.', okLabel: 'Supprimer', danger: true })) return;
  try { ed.dirty.page = false; await saving.catch(() => {}); await api(`/api/admin/pages/${encodeURIComponent(p.id)}`, { method: 'DELETE' }); await loadPages(); await openPage('accueil'); showToast('Page supprimée'); } catch (e) { showToast(e.message, 5000); }
}
async function resetPage(what, msg) {
  try { await save(); const r = await api(`/api/admin/pages/${encodeURIComponent(ed.page.id)}/reset`, { method: 'POST', body: { rev: ed.page.rev, what } }); await loadPages(); setPage(r); showToast(msg, 4000); } catch (e) { showToast(e.message, 5000); }
}
async function dropDraft() { if (await confirmDialog({ title: 'Oublier le brouillon ?', text: 'La page redevient comme elle est en ligne. Les changements pas encore publiés sont perdus.', okLabel: 'Oublier', danger: true })) resetPage('draft', 'La page est comme en ligne'); }
async function unpublish() { if (await confirmDialog({ title: 'Retirer cette page du site ?', text: 'Son adresse ne marchera plus. Tu gardes la page ici et tu peux la remettre en ligne.', okLabel: 'Retirer', danger: true })) resetPage('original', 'Page retirée du site'); }

async function historyDialog() {
  const p = ed.page; let list = [];
  try { list = (await api(`/api/admin/pages/${encodeURIComponent(p.id)}/history`)).list; } catch (e) { return showToast(e.message, 4000); }
  const use = (doc) => { closeDialog(); commit('page', () => { p.doc = clone(doc); ed.sel = null; }); preview(true); showToast('Version reprise en brouillon. Publie pour la remettre en ligne.', 4500); };
  dialog('Versions d\'avant', h('div', {}, !list.length && h('p', { class: 'ed-empty' }, 'Chaque publication est gardée ici. Tu n\'as encore rien publié sur cette page.'),
    list.map((v, i) => h('div', { class: 'ed-line' }, h('div', { class: 'grow' }, fmtDateTime(v.at), h('small', {}, `${v.count} sections${i ? '' : p.live ? ', en ligne maintenant' : ''}`)), btn('Reprendre', () => use(v.doc)))),
    p.origin && h('div', { class: 'ed-line' }, h('div', { class: 'grow' }, 'Page d\'origine', h('small', {}, 'Celle d\'avant l\'éditeur')), btn('Reprendre', () => use(p.origin)), p.live && btn('Remettre en ligne', async () => {
      if (await confirmDialog({ title: 'Remettre la page d\'origine en ligne ?', text: 'Les clientes revoient tout de suite la page d\'avant l\'éditeur. Tes versions publiées restent dans cette liste.', okLabel: 'Remettre en ligne', danger: true })) { closeDialog(); resetPage('original', 'La page d\'origine est de nouveau en ligne'); }
    }, 'btn btn-ghost btn-sm'))));
}

// ── Choisir ou envoyer des photos ────────────────────────────────────────────
function pickImages({ many = 1 } = {}) {
  return new Promise((resolve) => {
    let done = false; const chosen = [], finish = (l) => { if (done) return; done = true; resolve(l); };
    const grid = h('div', { class: 'ed-lib' }), info = h('p', { class: 'ed-hint', role: 'status' }), ok = btn('Ajouter', () => { finish([...chosen]); closeDialog(); }, 'btn btn-primary', { hidden: many < 2, disabled: true });
    const tap = (u, b) => { if (many < 2) { finish([u]); closeDialog(); return; } const i = chosen.indexOf(u); if (i >= 0) chosen.splice(i, 1); else if (chosen.length < many) chosen.push(u); b.classList.toggle('on', chosen.includes(u)); b.setAttribute('aria-pressed', chosen.includes(u)); ok.disabled = !chosen.length; ok.textContent = chosen.length ? `Ajouter ${chosen.length} photo${chosen.length > 1 ? 's' : ''}` : 'Ajouter'; };
    const tile = (u) => { const b = h('button', { type: 'button', 'aria-label': 'Choisir cette photo', onclick: () => tap(u, b) }, h('img', { src: u, alt: '', loading: 'lazy', onerror: () => b.remove() })); return b; };
    const send = btn(many > 1 ? 'Envoyer des photos' : 'Envoyer une photo', () => {
      const f = $('file'); f.multiple = many > 1; f.value = '';
      f.onchange = async () => {
        const files = [...f.files].slice(0, many); let n = 0, bad = 0; send.disabled = true;
        for (const x of files) {
          info.textContent = `Envoi ${n + 1} sur ${files.length}…`;
          try { const u = await uploadPhoto(x); ed.images = [u, ...(ed.images || [])]; if (many < 2) { finish([u]); closeDialog(); send.disabled = false; return; } const t = tile(u); grid.prepend(t); tap(u, t); } catch (e) { bad++; showToast(e.message, 5000); }
          n++;
        }
        send.disabled = false; info.textContent = bad ? `${files.length - bad} envoyée(s), ${bad} refusée(s).` : 'Photos envoyées. Appuie sur « Ajouter ».';
      };
      f.click();
    }, 'btn btn-primary');
    dialog(many > 1 ? 'Choisir des photos' : 'Choisir une photo', h('div', {}, send, info, h('div', { class: 'section-title' }, 'Déjà sur ton site'), grid, h('div', { class: 'dialog-btns' }, ok)), () => finish(null));
    const fill = () => { grid.replaceChildren(...(ed.images || []).map(tile)); if (!ed.images.length) grid.append(h('p', { class: 'ed-hint' }, 'Aucune photo pour le moment.')); };
    if (ed.images) fill(); else { grid.append(h('div', { class: 'spinner' })); api('/api/admin/pages/images').then(r => { ed.images = r.images; ed.storage = r.storage; fill(); }).catch(e => { grid.textContent = e.message; }); }
  });
}

// ── Publier ──────────────────────────────────────────────────────────────────
function warnings() {
  const w = [], on = secs('page').filter(s => !s.off);
  for (const s of secs('page')) if (s.off && S.TYPES[s.type].fixed && S.TYPES[s.type].buy) w.push('La section « Lots à commander » est cachée : on ne pourra plus commander depuis cette page.');
  for (const s of on) {
    if (s.type === 'g-achat' && !s.s.p) w.push('« Acheter un produit » : aucun produit choisi, la section ne se verra pas.');
    if (s.type === 'g-compte' && !s.s.end) w.push('« Compte à rebours » : pas de date de fin, la section ne se verra pas.');
    if (s.type === 'g-video' && !s.s.url) w.push('« Vidéo » : pas d\'adresse de vidéo.');
    if (s.type === 'g-avis' && s.b.some(b => !b.off && /Colle ici un vrai avis/.test(b.s.text?.fr || ''))) w.push('« Avis » : il reste un texte d\'exemple. Mets de vrais avis reçus, ou cache la section.');
    if ((s.b || []).some(b => !b.off && S.TYPES[s.type].blocks?.[b.type]?.photo && !S.safeImg(b.s.img))) w.push(`« ${S.sectionTitle(s)} » : il manque une photo.`);
  }
  return [...new Set(w)];
}
async function publishDialog() {
  try { await save(); } catch (e) { return showToast('Le brouillon n\'est pas enregistré, la publication attend.', 4500); }
  const p = ed.page, page = p.changed || (p.custom && !p.live), site = ed.site.changed, w = warnings();
  if (!page && !site) return showToast('Rien de nouveau à publier');
  const go = btn('Publier maintenant', async () => {
    go.disabled = true; go.textContent = 'Publication…';
    try {
      if (page) Object.assign(ed.page, keep(await api(`/api/admin/pages/${encodeURIComponent(p.id)}/publish`, { method: 'POST', body: { rev: p.rev } })));
      if (site) Object.assign(ed.site, keep(await api(`/api/admin/pages/${SITE}/publish`, { method: 'POST', body: { rev: ed.site.rev } })));
      await loadPages(); closeDialog(); drawAll(); state('En ligne'); showToast('C\'est en ligne', 3500);
    } catch (e) { go.disabled = false; go.textContent = 'Publier maintenant'; showToast(e.message, 6000); }
  }, 'btn btn-primary');
  dialog('Mettre en ligne ?', h('div', {}, h('p', { class: 'desc' }, 'Les clientes verront ces changements tout de suite :'),
    page && h('div', { class: 'ed-line' }, h('div', { class: 'grow' }, p.title, p.id === 'boites' && h('small', {}, 'C\'est la page où mènent tes pubs.'))), site && h('div', { class: 'ed-line' }, h('div', { class: 'grow' }, 'Réglages de tout le site', h('small', {}, 'Barre, menu, bas de page, couleurs et écritures, sur toutes les pages'))),
    w.map(x => h('div', { class: 'banner banner-warn', style: 'margin:.7rem 0 0' }, x)), h('div', { class: 'dialog-btns' }, btn('Pas encore', closeDialog, 'btn btn-ghost'), go)));
}
const keep = ({ doc, ...r }) => r; // l'éditeur garde son document (mêmes identifiants, sélection intacte)

// ── Démarrage ────────────────────────────────────────────────────────────────
async function loadPages() { const r = await api('/api/admin/pages'); ed.pages = r.pages; ed.storage = r.storage; }
function setPage(p) {
  ed.page = p; ed.sel = null; ed.undo = []; ed.redo = []; ed.dirty.page = false; lastKey = '';
  history.replaceState(null, '', `?page=${encodeURIComponent(p.id)}`);
  if (frame) { frame.remove(); frame = null; } state(p.changed ? 'Brouillon enregistré' : ''); drawAll(); loadPreview();
}
async function openPage(id) {
  try { await save(); setPage(await api(`/api/admin/pages/${encodeURIComponent(id)}`)); }
  catch (e) { showToast(e.message, 5000); }
}
function drawAll() { drawTop(); drawTree(); drawForm(); mark(); }
function keys(e) {
  if (!(e.ctrlKey || e.metaKey) || document.querySelector('.overlay.active')) return;
  const k = e.key.toLowerCase();
  if (k === 's') { e.preventDefault(); save(); }
  else if (k === 'z' || k === 'y') { e.preventDefault(); if (k === 'y' || e.shiftKey) travel(ed.redo, ed.undo); else travel(ed.undo, ed.redo); }
}
document.addEventListener('keydown', keys);
$('undo').onclick = () => travel(ed.undo, ed.redo); $('redo').onclick = () => travel(ed.redo, ed.undo);
$('pageBtn').onclick = pagesDialog; $('histBtn').onclick = historyDialog; $('publish').onclick = publishDialog;
document.querySelectorAll('[data-dev]').forEach(b => { b.onclick = () => { ed.dev = b.dataset.dev; drawTop(); fit(); mark(); }; });
document.querySelectorAll('.ed-top [data-lang]').forEach(b => { b.onclick = () => setLang(b.dataset.lang); });
document.querySelectorAll('.ed-tabs button').forEach(b => { b.onclick = () => { ed.tab = b.dataset.tab; ed.sel = null; drawTree(); drawForm(); mark(); }; });
addEventListener('resize', fit);
(async function start() {
  if (!token) return;
  localStorage.setItem('nidly_lang', 'fr');
  try {
    const [, site, prod] = await Promise.all([loadPages(), api(`/api/admin/pages/${SITE}`), api('/api/admin/products').catch(() => ({ products: [] }))]);
    ed.site = site; ed.products = prod.products || [];
    const want = new URLSearchParams(location.search).get('page');
    await openPage(ed.pages.some(p => p.id === want) ? want : 'accueil');
  } catch (e) { $('wait').hidden = true; $('pageName').textContent = 'Éditeur indisponible'; $('tree').replaceChildren(h('p', { class: 'ed-empty' }, e.message), btn('Réessayer', () => location.reload())); }
})();
