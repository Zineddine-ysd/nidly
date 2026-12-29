// ─── Sections des pages (éditeur « Personnaliser ») ──────────────────────────
// Le même fichier sert au serveur (server/pages.js : vérifie et écrit les pages) et à
// l'éditeur de l'admin (formulaires et aperçu). Une page = une liste de sections :
//   { id, type, off, name, s: { réglages }, b: [ { id, type, off, name, s } ] }
// Sécurité : aucun code HTML n'est accepté. Tout texte est échappé ; seuls **gras**,
// *accent*, [texte](lien) et les retours à la ligne sont transformés ici.
// Types « page: [...] » : sections d'origine, écrites avec les mêmes classes que la page.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.NidlySections = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const R2 = 'https://pub-12434a5f32c545c093a23ed6f43df5d8.r2.dev/assets/';
  const WA_PHONE = '213551901977';
  const MAX_SECTIONS = 80, MAX_BLOCKS = 100;

  // ── Outils ─────────────────────────────────────────────────────────────────
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  // Adresses d'image : https ou fichier du site, jamais « javascript: » ni texte cassé
  const safeImg = (u) => { const s = String(u ?? '').trim(); return /^(https:\/\/|\/(?!\/))[^\s"'<>\\()]+$/i.test(s) && s.length <= 600 ? s : ''; };
  const safeLink = (u) => {
    const s = String(u ?? '').trim();
    if (!s || s.length > 600 || /[\s"'<>\\`]/.test(s)) return '';
    return /^(https?:\/\/[^/]|\/(?!\/)|#|tel:\+?\d|mailto:)/i.test(s) ? s : '';
  };
  const safeColor = (c) => (/^#[0-9a-f]{6}$/i.test(String(c ?? '')) ? String(c).toLowerCase() : '');
  const youtubeId = (u) => (/(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:[^#]*&)?v=|shorts\/|embed\/|live\/))([\w-]{11})/.exec(String(u || '')) || [])[1] || '';
  // Texte simple → HTML sûr
  function fmt(text) {
    return esc(text)
      .replace(/\[([^\]\n]{1,200})\]\(([^)\s]{1,600})\)/g, (m, label, url) => {
        const u = safeLink(url.replace(/&amp;/g, '&'));
        return u ? `<a href="${esc(u)}">${label}</a>` : label;
      })
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/\*([^*]+)\*/g, '<em>$1</em>')
      .replace(/\r?\n/g, '<br>');
  }
  const plain = (text) => String(text ?? '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/\*+/g, '').replace(/\s+/g, ' ').trim();
  const has = (v) => !!(v && (v.fr || v.ar));
  // Attributs d'un texte en deux langues : les pages remplacent le contenu par data-fr / data-ar
  function tr(v, key, ctx) {
    const fr = fmt(v?.fr || ''), ar = fmt(v?.ar || '');
    return `${ctx?.edit && key ? ` data-f="${key}"` : ''} data-fr="${esc(fr)}"${ar ? ` data-ar="${esc(ar)}"` : ''}>${fr}`;
  }
  // <tag class="…" data-fr data-ar>texte</tag>, rien si le texte est vide
  function el(tag, cls, v, key, ctx, attrs = '') {
    return has(v) ? `<${tag}${cls ? ` class="${cls}"` : ''}${attrs}${tr(v, key, ctx)}</${tag}>` : '';
  }
  const bid = (b, ctx) => (ctx?.edit ? ` data-bid="${esc(b.id)}"` : '');
  const f1 = (key, ctx) => (ctx?.edit ? ` data-f="${key}"` : '');
  const vis = (sec, type) => (sec.b || []).filter(b => !b.off && (!type || b.type === type));
  const link = (url, cls, v, key, ctx, attrs = '') => (has(v) ? `<a href="${esc(safeLink(url) || '#')}"${/^https?:/i.test(url || '') ? ' target="_blank" rel="noopener"' : ''} class="${cls}"${attrs}${tr(v, key, ctx)}</a>` : '');
  const img = (src, alt, attrs = '') => (safeImg(src) ? `<img src="${esc(safeImg(src))}" alt="${esc(plain(alt))}"${attrs}>` : '');
  const digits = (v) => String(v || '').replace(/\D/g, '').slice(0, 15);
  const pick = (v, list) => (list.includes(v) ? v : list[0]);

  // ── Champs des formulaires ─────────────────────────────────────────────────
  const T = (k, label, o = {}) => ({ k, t: 'text', label, ...o });                 // texte FR + AR
  const TL = (k, label, o = {}) => ({ k, t: 'text', long: true, label, ...o });
  const X = (k, label, o = {}) => ({ k, t: 'plain', label, ...o });                // texte sans traduction
  const I = (k, label = 'Image', o = {}) => ({ k, t: 'image', label, ...o });
  const G = (k, label = 'Photos', o = {}) => ({ k, t: 'images', label, max: 20, ...o });
  const L = (k, label = 'Lien', o = {}) => ({ k, t: 'link', label, ...o });
  const S = (k, label, options, o = {}) => ({ k, t: 'select', label, options, ...o });
  const R = (k, label, min, max, step, unit, d, o = {}) => ({ k, t: 'range', label, min, max, step, unit, d, ...o });
  const C = (k, label, o = {}) => ({ k, t: 'color', label, ...o });
  const K = (k, label, o = {}) => ({ k, t: 'check', label, ...o });
  const P = (k, label = 'Produit', o = {}) => ({ k, t: 'product', label, ...o });
  const H = (label) => ({ t: 'head', label });

  const A = (fr, ar = '') => ({ fr, ar });
  const ALIGN = S('align', 'Alignement', [['center', 'Centré'], ['start', 'Côté du texte'], ['end', 'Côté opposé']], { d: 'center' });
  const RATIO = S('ratio', 'Forme des photos', [['4/3', 'Paysage'], ['1/1', 'Carré'], ['3/4', 'Portrait'], ['16/9', 'Large']], { d: '4/3' });
  const COLS = R('cols', 'Colonnes sur ordinateur', 1, 6, 1, '', 3);
  const MCOLS = R('mcols', 'Colonnes sur téléphone', 1, 3, 1, '', 1);
  // Réglages communs à toutes les sections
  const COMMON = [
    H('Espace et affichage'),
    R('_mt', 'Espace au-dessus', 0, 160, 4, 'px', 0), R('_mb', 'Espace en dessous', 0, 160, 4, 'px', 0),
    C('_bg', 'Couleur du fond'), C('_fg', 'Couleur du texte', { generic: true }),
    S('_vis', 'Visible sur', [['', 'Téléphone et ordinateur'], ['m', 'Téléphone seulement'], ['d', 'Ordinateur seulement']]),
    X('_anchor', 'Nom pour les liens', { hint: 'Facultatif. Exemple : avis. Un lien vers #avis descend jusqu\'ici.', max: 40 })
  ];

  const WA_SVG = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/></svg>';
  const SPIN = (c) => `<div style="text-align:center;padding:3rem;color:var(--bark)">
      <div style="width:28px;height:28px;border:2px solid var(--${c ? 'teal-l' : 'blush'});border-top-color:var(--${c ? 'teal' : 'terra'});border-radius:50%;animation:spin .7s linear infinite;margin:0 auto 1rem"></div>
      <span data-fr="Chargement…" data-ar="جارٍ التحميل…">Chargement…</span>
    </div>`;
  const SHELF = `<div class="hero-visual">
      <div class="hero-deco-circle"></div>
      <div class="hero-deco-circle"></div>
      <svg class="shelf-scene" viewBox="0 0 380 420" fill="none" xmlns="http://www.w3.org/2000/svg">
        <rect x="30" y="160" width="320" height="10" rx="5" fill="rgba(255,255,255,0.4)"/>
        <rect x="30" y="290" width="320" height="10" rx="5" fill="rgba(255,255,255,0.4)"/>
        <rect x="50" y="110" width="80" height="50" rx="8" fill="rgba(255,255,255,0.85)"/>
        <rect x="55" y="115" width="70" height="40" rx="5" fill="rgba(255,255,255,0.4)"/>
        <circle cx="90" cy="135" r="5" fill="rgba(196,123,107,0.8)"/>
        <rect x="145" y="100" width="90" height="60" rx="8" fill="rgba(255,255,255,0.75)"/>
        <rect x="150" y="105" width="80" height="50" rx="5" fill="rgba(255,255,255,0.3)"/>
        <circle cx="190" cy="130" r="5" fill="rgba(196,123,107,0.8)"/>
        <ellipse cx="305" cy="145" rx="25" ry="18" fill="rgba(168,181,160,0.7)"/>
        <ellipse cx="295" cy="133" rx="15" ry="10" fill="rgba(168,181,160,0.9)"/>
        <rect x="302" y="148" width="6" height="14" rx="3" fill="rgba(122,92,82,0.5)"/>
        <rect x="60" y="220" width="60" height="40" rx="10" fill="rgba(255,255,255,0.8)"/>
        <rect x="65" y="225" width="50" height="8" rx="4" fill="rgba(212,165,160,0.6)"/>
        <rect x="70" y="235" width="15" height="20" rx="4" fill="rgba(240,224,214,0.9)"/>
        <rect x="160" y="210" width="110" height="55" rx="10" fill="rgba(255,255,255,0.75)"/>
        <rect x="167" y="218" width="30" height="40" rx="5" fill="rgba(212,165,160,0.5)"/>
        <rect x="202" y="218" width="30" height="40" rx="5" fill="rgba(168,181,160,0.5)"/>
        <rect x="237" y="218" width="26" height="40" rx="5" fill="rgba(240,224,214,0.7)"/>
        <rect x="305" y="224" width="30" height="40" rx="10" fill="rgba(255,255,255,0.7)"/>
        <ellipse cx="320" cy="224" rx="18" ry="5" fill="rgba(255,255,255,0.9)"/>
        <line x1="310" y1="210" x2="320" y2="225" stroke="rgba(168,181,160,0.9)" stroke-width="2"/>
        <ellipse cx="308" cy="207" rx="6" ry="9" fill="rgba(168,181,160,0.8)"/>
        <circle cx="340" cy="60" r="40" fill="rgba(255,255,255,0.08)"/>
        <circle cx="60" cy="350" r="30" fill="rgba(255,255,255,0.06)"/>
      </svg>
    </div>`;
  const LIGHTBOX = `<div class="pp-lightbox" id="ppLightbox" aria-hidden="true">
  <div class="pp-lb-overlay" id="ppLbOverlay"></div>
  <button type="button" class="pp-lb-nav pp-lb-prev" id="ppLbPrev" aria-label="Précédent">‹</button>
  <button type="button" class="pp-lb-nav pp-lb-next" id="ppLbNext" aria-label="Suivant">›</button>
  <div class="pp-lb-figure">
    <button type="button" class="pp-lb-close" id="ppLbClose" aria-label="Fermer">✕</button>
    <img src="" alt="" id="ppLbImg">
    <span class="pp-lb-caption" id="ppLbCaption"></span>
  </div>
</div>`;

  const TYPES = {};
  const def = (type, d) => { TYPES[type] = { type, fields: [], blocks: null, ...d }; };
  const secHead = (s, ctx) => `${el('span', 'sec-label', s.label, 'label', ctx)}\n  ${el('h2', 'sec-title', s.title, 'title', ctx)}`;
  const LABEL = T('label', 'Petit titre au-dessus'), TITLE = T('title', 'Titre', { rich: true });

  // ══ Sections d'origine : accueil ═══════════════════════════════════════════
  def('acc-hero', {
    page: ['accueil'], label: 'Grande bannière', icon: '🏠', native: true,
    fields: [T('eyebrow', 'Petit texte au-dessus'), T('title', 'Titre', { rich: true, long: true }), TL('sub', 'Texte'),
      H('Boutons'), T('b1', 'Bouton principal'), L('l1', 'Lien du bouton principal'), T('b2', 'Deuxième bouton'), L('l2', 'Lien du deuxième bouton'),
      H('Image'), I('img', 'Photo à la place du dessin')],
    render: (sec, ctx) => { const s = sec.s, st = ' style="text-decoration:none;font-weight:400;line-height:normal"'; return `<section class="hero">
  <div class="hero-left">
    ${el('p', 'hero-eyebrow', s.eyebrow, 'eyebrow', ctx)}
    ${el('h1', 'hero-title', s.title, 'title', ctx)}
    ${el('p', 'hero-sub', s.sub, 'sub', ctx)}
    <div class="hero-btns">
      ${link(s.l1, 'btn-primary', s.b1, 'b1', ctx, st)}
      ${link(s.l2, 'btn-ghost', s.b2, 'b2', ctx, st)}
    </div>
  </div>
  <div class="hero-right"${f1('img', ctx)}>${safeImg(s.img) ? img(s.img, s.title?.fr, ' style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"') : SHELF}</div>
</section>`; }
  });
  def('acc-bandeau', {
    page: ['accueil'], label: 'Bandeau qui défile', icon: '➿', native: true,
    blocks: { mot: { label: 'Texte', fields: [T('t', 'Texte')], title: b => b.s.t?.fr } },
    render: (sec, ctx) => { const one = (c) => vis(sec).map(b => `<span${bid(b, c)}${tr(b.s.t, 't', c)}</span><span class="dot">✦</span>`).join('\n    ');
      return `<div class="band">\n  <div class="band-track">\n    ${one(ctx)}\n    ${one(null)}\n  </div>\n</div>`; }
  });
  def('acc-produits', {
    page: ['accueil'], label: 'Tous les produits', icon: '🛍', native: true, fixed: true, max: 1,
    note: 'Les produits, leurs prix et leur ordre viennent de la page Produits.',
    fields: [T('label', 'Petit titre au-dessus'), TITLE],
    render: (sec, ctx) => `<div class="section-heading" id="products">
  ${el('span', 'section-eyebrow', sec.s.label, 'label', ctx)}
  ${el('h2', 'section-title', sec.s.title, 'title', ctx)}
</div>
<div class="products" id="productsGrid"></div>`
  });
  def('acc-pourquoi', {
    page: ['accueil'], label: 'Pourquoi nous', icon: '🌿', native: true,
    fields: [T('label', 'Petit titre au-dessus'), TITLE, TL('text', 'Texte')],
    blocks: { carte: { label: 'Carte', fields: [X('icon', 'Symbole', { max: 8 }), T('title', 'Titre'), TL('text', 'Texte')], title: b => b.s.title?.fr } },
    render: (sec, ctx) => `<section class="why">
  <div class="why-left">
    ${el('span', 'section-eyebrow', sec.s.label, 'label', ctx)}
    ${el('h2', 'why-title', sec.s.title, 'title', ctx)}
    ${el('p', 'why-desc', sec.s.text, 'text', ctx)}
  </div>
  <div class="why-right">
    ${vis(sec).map(b => `<div class="why-card"${bid(b, ctx)}><div class="why-icon"${f1('icon', ctx)}>${esc(b.s.icon)}</div>${el('h4', '', b.s.title, 'title', ctx)}${el('p', '', b.s.text, 'text', ctx)}</div>`).join('\n    ')}
  </div>
</section>`
  });
  const stars = (n) => '★'.repeat(Math.max(1, Math.min(5, Number(n) || 5)));
  const REVIEW = { label: 'Avis', title: b => b.s.name || b.s.text?.fr, fields: [TL('text', 'Avis'), X('name', 'Prénom', { max: 60 }), X('loc', 'Ville', { max: 60 }), R('stars', 'Étoiles', 1, 5, 1, '', 5), X('icon', 'Symbole', { max: 8 }), C('bg', 'Couleur du rond')] };
  def('acc-avis', {
    page: ['accueil'], label: 'Avis de clientes', icon: '⭐', native: true, fields: [T('label', 'Petit titre au-dessus'), TITLE], blocks: { avis: REVIEW },
    render: (sec, ctx) => `<div class="section-heading">
  ${el('span', 'section-eyebrow', sec.s.label, 'label', ctx)}
  ${el('h2', 'section-title', sec.s.title, 'title', ctx)}
</div>
<div class="testimonials">
  ${vis(sec).map(b => `<div class="testi-card"${bid(b, ctx)}>
    <div class="testi-quote">"</div>
    ${el('p', 'testi-text', b.s.text, 'text', ctx)}
    <div class="testi-author"><div class="testi-avatar" style="background:${safeColor(b.s.bg) || 'var(--blush)'};">${esc(b.s.icon)}</div><div><div class="testi-name"${f1('name', ctx)}>${esc([b.s.name, b.s.loc].filter(Boolean).join(' — '))}</div><div class="testi-stars">${stars(b.s.stars)}</div></div></div>
  </div>`).join('\n  ')}
</div>`
  });

  // ══ Sections d'origine : page des boîtes (pubs) et FoodBox ═════════════════
  def('intro', {
    page: ['boites', 'foodbox'], label: 'Haut de page', icon: '🏷', native: true,
    fields: [T('label', 'Petit texte au-dessus'), T('title', 'Titre', { rich: true, long: true }), TL('text', 'Texte'),
      H('Boutons'), X('i1', 'Symbole du 1er bouton', { max: 8 }), T('b1', '1er bouton'), L('l1', 'Lien du 1er bouton'), X('i2', 'Symbole du 2e bouton', { max: 8 }), T('b2', '2e bouton'), L('l2', 'Lien du 2e bouton')],
    blocks: { badge: { label: 'Étiquette', fields: [X('icon', 'Symbole', { max: 8 }), T('t', 'Texte'), K('strong', 'Mise en avant (couleur pleine)')], title: b => b.s.t?.fr } },
    render: (sec, ctx) => { const s = sec.s; return `<div class="intro">
  ${el('div', 'intro-eyebrow', s.label, 'label', ctx)}
  ${el('h1', '', s.title, 'title', ctx)}
  ${el('p', '', s.text, 'text', ctx)}
  <div class="intro-badges">
    ${vis(sec).map(b => `<span class="badge${b.s.strong ? ' badge-lid' : ''}"${bid(b, ctx)}>${esc(b.s.icon)} <span${tr(b.s.t, 't', ctx)}</span></span>`).join('\n    ')}
  </div>
  ${has(s.b1) ? `<a href="${esc(safeLink(s.l1) || '#lots')}" class="btn-custom-lot">
    <span>${esc(s.i1)}</span>
    <span${tr(s.b1, 'b1', ctx)}</span>
    <span class="arrow">→</span>
  </a>` : ''}${has(s.b2) ? `
  <br>
  <a href="${esc(safeLink(s.l2) || '#lots')}" class="btn-photos-reels">
    <span>${esc(s.i2)}</span>
    <span${tr(s.b2, 'b2', ctx)}</span>
    <span class="arrow">↓</span>
  </a>` : ''}
</div>`; }
  });
  def('annonce', {
    page: ['boites'], label: 'Annonce encadrée', icon: '📣', native: true,
    fields: [X('icon', 'Symbole', { max: 8 }), T('title', 'Titre'), T('text', 'Texte', { rich: true, long: true }), T('note', 'Petite étiquette')],
    preset: () => ({ s: { icon: '📣', title: A('Ton annonce'), text: A('Écris ici ce que tu veux annoncer.') } }),
    render: (sec, ctx) => `<div class="excuse-banner">
  <div class="excuse-inner">
    <div class="excuse-icon"${f1('icon', ctx)}>${esc(sec.s.icon)}</div>
    <div>
      ${el('div', 'excuse-title', sec.s.title, 'title', ctx)}
      ${el('div', 'excuse-text', sec.s.text, 'text', ctx)}
      ${el('div', 'excuse-new', sec.s.note, 'note', ctx)}
    </div>
  </div>
</div>`
  });
  const LOT_FIELDS = [T('tag', 'Étiquette sur la photo'), T('tagline', 'Phrase sous le nom'), G('imgs', 'Photos du lot', { max: 12 }), TL('uses', 'Utilisations, une par ligne'), T('savings', 'Petite étiquette sous le prix'),
    K('featured', 'Mettre ce lot en avant'), T('pop', 'Ruban du lot mis en avant')];
  const lotTitle = b => b.name || b.s.slug;
  // Réglages des lots lus par le script de la page (window.NIDLY_LOTS)
  function lotsMeta(sec) {
    const out = {}, lines = (v) => String(v || '').split(/\n/).map(x => x.trim()).filter(Boolean).slice(0, 20);
    for (const b of sec.b || []) {
      const s = b.s, m = { featured: !!s.featured };
      for (const k of ['tag', 'tagline', 'savings', 'pop']) { m[`${k}_fr`] = plain(s[k]?.fr) || (k === 'savings' ? null : ''); m[`${k}_ar`] = plain(s[k]?.ar) || m[`${k}_fr`]; }
      m.uses_fr = lines(s.uses?.fr); m.uses_ar = s.uses?.ar ? lines(s.uses.ar) : m.uses_fr;
      const imgs = (s.imgs || []).map(safeImg).filter(Boolean);
      if (imgs.length) m.imgs = imgs;
      out[b.s.slug] = m;
    }
    return out;
  }
  const LOTS_NOTE = 'C\'est ici que les clientes commandent. Les prix, le stock et le contenu des lots viennent de la page Produits.';
  def('lots', {
    page: ['boites'], label: 'Lots à commander', icon: '🛒', native: true, fixed: true, max: 1, reload: true, note: LOTS_NOTE, buy: true,
    fields: [LABEL, TITLE], blocks: { lot: { label: 'Lot', fixed: true, fields: LOT_FIELDS, title: lotTitle } }, meta: lotsMeta,
    render: (sec, ctx) => `<section class="lots-section" id="lots">
  ${secHead(sec.s, ctx)}
  <div id="lotsContainer">
    ${SPIN()}
  </div>
</section>`
  });
  def('lots-foodbox', {
    page: ['foodbox'], label: 'Lots à commander', icon: '🛒', native: true, fixed: true, max: 1, reload: true, note: LOTS_NOTE, buy: true,
    fields: [LABEL, TITLE], blocks: { lot: { label: 'Lot', fixed: true, fields: LOT_FIELDS, title: lotTitle } }, meta: lotsMeta,
    render: (sec, ctx) => `<section class="lots-section" id="lots">
  ${secHead(sec.s, ctx)}
  <div class="type-tabs">
    <button class="type-tab active" id="tab2" onclick="switchType('2')">🍱 <span data-fr="2 compartiments" data-ar="2 أقسام">2 compartiments</span></button>
    <button class="type-tab" id="tab3" onclick="switchType('3')">🥘 <span data-fr="3 compartiments" data-ar="3 أقسام">3 compartiments</span></button>
  </div>
  <div id="lotsContainer">
    ${SPIN(1)}
  </div>
</section>`
  });
  def('trait', {
    page: ['boites', 'foodbox'], label: 'Trait avec un mot', icon: '➖', native: true, fields: [T('t', 'Texte')], preset: () => ({ s: { t: A('Nidly') } }),
    render: (sec, ctx) => `<div class="divider">${el('span', '', sec.s.t, 't', ctx)}</div>`
  });
  const ATOUT = { label: 'Atout', fields: [X('icon', 'Symbole', { max: 8 }), T('title', 'Titre'), TL('text', 'Texte')], title: b => b.s.title?.fr };
  const atouts = (sec, cls, ctx) => `<div class="${cls}">
    ${vis(sec, 'atout').map(b => `<div class="detail-badge"${bid(b, ctx)}><span class="detail-badge-icon">${esc(b.s.icon)}</span><div>${el('strong', '', b.s.title, 'title', ctx)}${el('span', '', b.s.text, 'text', ctx)}</div></div>`).join('\n    ')}
  </div>`;
  def('tailles', {
    page: ['boites'], label: 'Tailles et détails', icon: '📐', native: true,
    fields: [LABEL, TITLE, I('img', 'Grande photo')],
    blocks: {
      taille: { label: 'Taille', fields: [S('size', 'Taille', [['xl', 'XL'], ['l', 'L'], ['m', 'M']]), X('dim', 'Dimensions', { max: 40 }), T('name', 'Nom'), T('text', 'Texte', { rich: true, long: true })], title: b => b.s.name?.fr },
      atout: ATOUT,
      legende: { label: 'Légende de la photo', fields: [T('t', 'Texte')], title: b => b.s.t?.fr }
    },
    render: (sec, ctx) => `<section class="dims-section">
  ${secHead(sec.s, ctx)}
  <div class="dims-cards">
    ${vis(sec, 'taille').map(b => { const z = pick(b.s.size, ['xl', 'l', 'm']); return `<div class="dim-card"${bid(b, ctx)}>
      <div class="dim-card-left">
        <div class="dim-box ${z}">${z.toUpperCase()}</div>
        <div class="dim-pill"${f1('dim', ctx)}>${esc(b.s.dim)}</div>
      </div>
      <div class="dim-info">
        ${el('div', 'dim-name', b.s.name, 'name', ctx)}
        ${el('div', 'dim-details', b.s.text, 'text', ctx)}
      </div>
    </div>`; }).join('\n    ')}
  </div>
  ${atouts(sec, 'details-badges', ctx)}
  ${safeImg(sec.s.img) ? `<div class="demo-photo-wrap">
    ${img(sec.s.img, 'Démonstration des boîtes Nidly', ` loading="lazy"${f1('img', ctx)}`)}
    <div class="demo-caption">
      ${vis(sec, 'legende').map(b => `<span${bid(b, ctx)}${tr(b.s.t, 't', ctx)}</span>`).join('\n      ')}
    </div>
  </div>` : ''}
</section>`
  });
  const PHOTO = { label: 'Photo', photo: 'img', fields: [I('img', 'Photo'), T('cap', 'Légende')], title: b => b.s.cap?.fr || 'Photo' };
  def('photos', {
    page: ['boites'], label: 'Photos réelles', icon: '📸', native: true, max: 1, fields: [LABEL], blocks: { photo: PHOTO },
    render: (sec, ctx) => `<div class="product-photos" id="photos-reels">
  ${el('span', 'sec-label', sec.s.label, 'label', ctx)}
  <div class="product-photos-grid" id="ppGrid">
    ${vis(sec).filter(b => ctx?.edit || safeImg(b.s.img)).map((b, i) => `<div class="pp-item"${bid(b, ctx)}>${img(b.s.img, b.s.cap?.fr || `Photo ${i + 1}`, ` loading="${i ? 'lazy' : 'eager'}"`)}${el('span', 'pp-label', b.s.cap, 'cap', ctx)}</div>`).join('\n    ')}
  </div>
</div>
${LIGHTBOX}`
  });
  def('precision', {
    page: ['boites'], label: 'Précision importante', icon: '📦', native: true,
    fields: [X('icon', 'Symbole', { max: 8 }), T('title', 'Titre'), T('sub', 'Sous-titre'), X('hicon', 'Symbole de la phrase du bas', { max: 8 }), T('hl', 'Phrase du bas', { rich: true, long: true })],
    blocks: { ligne: { label: 'Ligne', fields: [T('t', 'Texte', { rich: true, long: true })], title: b => b.s.t?.fr } },
    render: (sec, ctx) => `<div class="notice-wrap">
  <div class="notice-card">
    <div class="notice-header">
      <div class="notice-icon"${f1('icon', ctx)}>${esc(sec.s.icon)}</div>
      <div>
        ${el('div', 'notice-title', sec.s.title, 'title', ctx)}
        ${el('div', 'notice-sub', sec.s.sub, 'sub', ctx)}
      </div>
    </div>
    <div class="notice-divider"></div>
    <ul class="notice-list">
      ${vis(sec).map(b => `<li${bid(b, ctx)}><span class="notice-check">✓</span><span${tr(b.s.t, 't', ctx)}</span></li>`).join('\n      ')}
    </ul>
    ${has(sec.s.hl) ? `<div class="notice-highlight">
      <span>${esc(sec.s.hicon)}</span>
      <span${tr(sec.s.hl, 'hl', ctx)}</span>
    </div>` : ''}
  </div>
</div>`
  });
  def('whatsapp', {
    page: ['boites', 'foodbox'], label: 'Encadré WhatsApp', icon: '💬', native: true,
    fields: [T('title', 'Titre'), T('sub', 'Sous-titre'), T('note', 'Phrase rassurante', { long: true }), T('btn', 'Bouton'), X('phone', 'Numéro WhatsApp', { max: 20, hint: 'Avec 213 devant.' })],
    blocks: { ligne: { label: 'Ligne', fields: [T('t', 'Texte')], title: b => b.s.t?.fr } },
    render: (sec, ctx) => { const fb = ctx?.page === 'foodbox'; return `<section class="wa-section">
  <div class="wa-card">
    <div class="wa-card-content">
      <div class="wa-card-header">
        <div class="wa-logo">💬</div>
        <div>
          ${el('div', 'wa-card-title', sec.s.title, 'title', ctx)}
          ${el('div', 'wa-card-sub', sec.s.sub, 'sub', ctx)}
        </div>
      </div>
      <div class="wa-features">
        ${vis(sec).map(b => `<div class="wa-feat"${bid(b, ctx)}><div class="wa-feat-dot"></div><span${tr(b.s.t, 't', ctx)}</span></div>`).join('\n        ')}
      </div>
      ${has(sec.s.note) ? `<div class="${fb ? 'wa-note' : 'wa-order-note'}">
        <span${fb ? '' : ' class="wa-order-note-icon"'}>🔒</span>
        <span${tr(sec.s.note, 'note', ctx)}</span>
      </div>` : ''}
    </div>
    <div class="wa-card-action">
      <a href="https://wa.me/${digits(sec.s.phone) || WA_PHONE}" target="_blank" rel="noopener" class="btn-wa">
        ${WA_SVG}
        <span${tr(sec.s.btn, 'btn', ctx)}</span>
      </a>
    </div>
  </div>
</section>`; }
  });
  def('pourquoi', {
    page: ['boites', 'foodbox'], label: 'Pourquoi nous', icon: '🌿', native: true, fields: [LABEL, TITLE],
    blocks: { carte: { label: 'Carte', fields: [X('icon', 'Symbole', { max: 8 }), T('title', 'Titre'), TL('text', 'Texte')], title: b => b.s.title?.fr } },
    render: (sec, ctx) => `<section class="why-section">
  ${secHead(sec.s, ctx)}
  <div class="why-grid">
    ${vis(sec).map(b => `<div class="why-card"${bid(b, ctx)}><span class="why-icon"${f1('icon', ctx)}>${esc(b.s.icon)}</span>${el('h4', '', b.s.title, 'title', ctx)}${el('p', '', b.s.text, 'text', ctx)}</div>`).join('\n    ')}
  </div>
</section>`
  });
  def('comparatif', {
    page: ['boites', 'foodbox'], label: 'Tableau comparatif', icon: '📊', native: true, max: 1, reload: true,
    fields: [LABEL, TITLE, H('Colonnes'), T('c1', '1re colonne'), T('c2', '2e colonne (mise en avant)'), T('c3', '3e colonne')],
    blocks: {
      ligne: { label: 'Ligne', fields: [T('t', 'Nom de la ligne'), T('v1', '1re colonne'), T('v2', '2e colonne'), T('v3', '3e colonne'), K('price', 'Écrire en grand, comme un prix')], title: b => b.s.t?.fr },
      prix: { label: 'Prix des lots', max: 1, note: 'Les prix se mettent à jour tout seuls depuis la page Produits.', pages: ['boites'], fields: [T('t', 'Nom de la ligne')], title: b => b.s.t?.fr }
    },
    render: (sec, ctx) => { const main = ctx?.page === 'foodbox' ? 'teal' : 'terra'; const s = sec.s; return `<section class="compare-section">
  ${secHead(s, ctx)}
  <table>
    <thead>
      <tr>
        <th></th>
        <th${tr(s.c1, 'c1', ctx)}</th>
        <th class="hl" style="color:var(--${main})"${tr(s.c2, 'c2', ctx)}</th>
        <th${tr(s.c3, 'c3', ctx)}</th>
      </tr>
    </thead>
    <tbody>
      ${vis(sec).map(b => (b.type === 'prix' ? `<tr${bid(b, ctx)}>
        <td${tr(b.s.t, 't', ctx)}</td>
        <td class="price-cell" id="cmpPriceMini">2 000 DA</td>
        <td class="price-cell hl" style="color:var(--terra)" id="cmpPriceStandard">3 600 DA</td>
        <td class="price-cell" id="cmpPriceMega">5 700 DA</td>
      </tr>` : `<tr${bid(b, ctx)}><td${tr(b.s.t, 't', ctx)}</td>${['v1', 'v2', 'v3'].map((k, i) => { const c = [b.s.price && 'price-cell', i === 1 && 'hl'].filter(Boolean).join(' '); return `<td${c ? ` class="${c}"` : ''}${tr(b.s[k], k, ctx)}</td>`; }).join('')}</tr>`)).join('\n      ')}
    </tbody>
  </table>
</section>`; }
  });
  def('avis', {
    page: ['boites', 'foodbox'], label: 'Avis de clientes', icon: '⭐', native: true, fields: [LABEL, TITLE], blocks: { avis: REVIEW },
    render: (sec, ctx) => `<section class="reviews">
  ${secHead(sec.s, ctx)}
  <div class="reviews-scroll">
    ${vis(sec).map(b => `<div class="review-card"${bid(b, ctx)}><div class="r-stars">${stars(b.s.stars)}</div>${el('p', 'r-text', b.s.text, 'text', ctx)}<div class="r-author"><div class="r-avatar" style="background:${safeColor(b.s.bg) || 'var(--sage-l)'}">${esc(b.s.icon)}</div><div><div class="r-name"${f1('name', ctx)}>${esc(b.s.name)}</div><div class="r-loc">${esc(b.s.loc)}</div></div></div></div>`).join('\n    ')}
  </div>
</section>`
  });
  def('appel', {
    page: ['boites', 'foodbox'], label: 'Appel à commander', icon: '🎯', native: true,
    fields: [T('title', 'Titre', { rich: true, long: true }), TL('text', 'Texte'), T('b1', '1er bouton'), L('l1', 'Lien du 1er bouton'), T('b2', '2e bouton', { pages: ['boites'] }), L('l2', 'Lien du 2e bouton', { pages: ['boites'] })],
    render: (sec, ctx) => { const s = sec.s, two = ctx?.page !== 'foodbox'; return `<section class="cta-section">
  ${el('h2', '', s.title, 'title', ctx)}
  ${el('p', '', s.text, 'text', ctx)}
  ${two ? '<div class="cta-btns">\n    ' : ''}${link(s.l1, 'btn-white', s.b1, 'b1', ctx)}${two ? `\n    ${link(s.l2, 'btn-white-outline', s.b2, 'b2', ctx)}\n  </div>` : ''}
</section>`; }
  });
  def('formats', {
    page: ['foodbox'], label: 'Formats', icon: '🍱', native: true, fields: [LABEL, TITLE],
    blocks: { format: { label: 'Format', fields: [X('icon', 'Symbole', { max: 8 }), T('name', 'Nom'), X('dim', 'Dimensions', { max: 40 }), TL('text', 'Texte')], title: b => b.s.name?.fr }, atout: ATOUT },
    render: (sec, ctx) => `<section class="specs-section">
  ${secHead(sec.s, ctx)}
  <div class="specs-grid">
    ${vis(sec, 'format').map(b => `<div class="spec-card"${bid(b, ctx)}>
      <span class="spec-icon">${esc(b.s.icon)}</span>
      ${el('div', 'spec-name', b.s.name, 'name', ctx)}
      <div class="spec-dims"${f1('dim', ctx)}>${esc(b.s.dim)}</div>
      ${el('div', 'spec-desc', b.s.text, 'text', ctx)}
    </div>`).join('\n    ')}
  </div>
  ${atouts(sec, 'detail-badges', ctx)}
</section>`
  });
  def('fiche', {
    page: ['produit'], label: 'Fiche du produit', icon: '🛒', native: true, fixed: true, max: 1, reload: true, buy: true, noHide: true,
    note: 'Photos, prix, choix et bouton d\'achat : ils viennent de la page Produits. Cette page sert à tous les produits que tu ajoutes.',
    blocks: { ligne: { label: 'Phrase rassurante', fields: [T('t', 'Texte')], title: b => b.s.t?.fr } },
    render: () => '<main id="main"></main>'
  });

  // ══ Sections à ajouter sur n'importe quelle page ═══════════════════════════
  const hx = (s, ctx, tag = 'h2') => `${el('div', 'nx-eyebrow', s.label, 'label', ctx)}${el(tag, 'nx-title', s.title, 'title', ctx)}${el('div', 'nx-text', s.text, 'text', ctx)}`;
  const HEAD = [T('label', 'Petit titre au-dessus'), TITLE, T('text', 'Texte', { rich: true, long: true })];
  const BTN1 = [T('b1', 'Bouton'), L('l1', 'Lien du bouton')], BTN2 = [T('b2', '2e bouton'), L('l2', 'Lien du 2e bouton')];
  const btns = (s, ctx) => { const h = link(s.l1, 'nx-btn', s.b1, 'b1', ctx) + link(s.l2, 'nx-btn nx-btn2', s.b2, 'b2', ctx); return h ? `<div class="nx-btns">${h}</div>` : ''; };
  const wrap = (sec, cls, inner, w) => `<section class="nx ${cls} nx-a-${pick(sec.s.align || 'center', ['center', 'start', 'end'])}"><div class="nx-in${w ? ` nx-${w}` : ''}">${inner}</div></section>`;
  const ph = (ctx, cls = '') => (ctx?.edit ? `<div class="nx-ph ${cls}">Choisis une image</div>` : '');
  const gridVars = (s, d = 3, m = 1) => ` style="--c:${Math.max(1, Math.min(6, Number(s.cols) || d))};--m:${Math.max(1, Math.min(3, Number(s.mcols) || m))}"`;
  const ratio = (s) => pick(s.ratio, ['4/3', '1/1', '3/4', '16/9']);

  def('g-banniere', {
    group: 'Images', label: 'Bannière avec image', icon: '🖼', about: 'Une grande photo avec un titre et des boutons par-dessus.',
    fields: [I('img', 'Photo'), I('mimg', 'Autre photo pour le téléphone (facultatif)'), ...HEAD, H('Boutons'), ...BTN1, ...BTN2, H('Mise en page'), ALIGN,
      S('h', 'Hauteur', [['m', 'Moyenne'], ['s', 'Petite'], ['l', 'Grande'], ['full', 'Tout l\'écran']]), R('dark', 'Assombrir la photo', 0, 80, 5, '%', 35)],
    preset: () => ({ s: { img: R2 + 'phreel2.jpg', title: A('Un titre qui donne envie', 'عنوان يلفت الانتباه'), text: A('Une phrase courte pour expliquer.', 'جملة قصيرة للشرح.'), b1: A('Voir les lots', 'شاهدي الطرود'), l1: '/products/nidlylots.html', dark: 35, h: 'm', align: 'center' } }),
    render: (sec, ctx) => { const s = sec.s; return `<section class="nx nx-banner nx-h-${pick(s.h, ['m', 's', 'l', 'full'])} nx-a-${pick(s.align || 'center', ['center', 'start', 'end'])}">
  ${safeImg(s.img) ? `<picture${f1('img', ctx)}>${safeImg(s.mimg) ? `<source media="(max-width:768px)" srcset="${esc(safeImg(s.mimg))}">` : ''}${img(s.img, s.title?.fr)}</picture>` : ph(ctx, 'nx-ph-bg')}
  <div class="nx-shade" style="opacity:${Math.max(0, Math.min(80, Number(s.dark ?? 35))) / 100}"></div>
  <div class="nx-in nx-over">${hx(s, ctx)}${btns(s, ctx)}</div>
</section>`; }
  });
  def('g-diaporama', {
    group: 'Images', label: 'Diaporama', icon: '🎞', about: 'Plusieurs bannières qui défilent.',
    fields: [S('h', 'Hauteur', [['m', 'Moyenne'], ['s', 'Petite'], ['l', 'Grande'], ['full', 'Tout l\'écran']]), R('sec', 'Changer toutes les (0 = jamais)', 0, 12, 1, 's', 5), R('dark', 'Assombrir les photos', 0, 80, 5, '%', 30), ALIGN],
    blocks: { image: { label: 'Image', photo: 'img', title: b => b.s.title?.fr || 'Image', fields: [I('img', 'Photo'), TITLE, TL('text', 'Texte'), ...BTN1] } },
    preset: () => ({ s: { h: 'm', sec: 5, dark: 30 }, b: [{ type: 'image', s: { img: R2 + 'phreel2.jpg', title: A('Première image'), b1: A('Voir les lots', 'شاهدي الطرود'), l1: '/products/nidlylots.html' } }, { type: 'image', s: { img: R2 + 'photo2.jpg', title: A('Deuxième image') } }] }),
    render: (sec, ctx) => { const s = sec.s, list = vis(sec); return `<section class="nx nx-slides nx-h-${pick(s.h, ['m', 's', 'l', 'full'])} nx-a-${pick(s.align || 'center', ['center', 'start', 'end'])}" data-nx="slides" data-sec="${Math.max(0, Math.min(12, Number(s.sec ?? 5) || 0))}">
  ${list.map((b, i) => `<div class="nx-slide nx-banner${i ? '' : ' on'}"${bid(b, ctx)}>${img(b.s.img, b.s.title?.fr, i ? ' loading="lazy"' : '') || ph(ctx, 'nx-ph-bg')}<div class="nx-shade" style="opacity:${Math.max(0, Math.min(80, Number(s.dark ?? 30))) / 100}"></div><div class="nx-in nx-over">${hx(b.s, ctx)}${btns(b.s, ctx)}</div></div>`).join('\n  ')}
  ${list.length > 1 ? `<div class="nx-dots">${list.map((b, i) => `<button type="button" data-go="${i}" aria-label="Image ${i + 1}"${i ? '' : ' class="on"'}></button>`).join('')}</div>` : ''}
</section>`; }
  });
  def('g-texte', {
    group: 'Texte', label: 'Texte', icon: '📝', about: 'Un titre, un texte et des boutons.',
    fields: [...HEAD, H('Boutons'), ...BTN1, ...BTN2, H('Mise en page'), ALIGN, S('size', 'Taille du texte', [['m', 'Normale'], ['l', 'Grande'], ['s', 'Petite']])],
    preset: () => ({ s: { title: A('Ton titre', 'عنوانك'), text: A('Ton texte ici. Mets un mot en **gras** ou en *couleur*.', 'اكتبي نصك هنا.'), align: 'center' } }),
    render: (sec, ctx) => wrap(sec, `nx-rich nx-t-${pick(sec.s.size, ['m', 'l', 's'])}`, hx(sec.s, ctx) + btns(sec.s, ctx), 'narrow')
  });
  def('g-image-texte', {
    group: 'Images', label: 'Image et texte', icon: '🖼', about: 'Une photo d\'un côté, le texte de l\'autre.',
    fields: [I('img', 'Photo'), S('side', 'Place de la photo', [['start', 'Avant le texte'], ['end', 'Après le texte']]), RATIO, ...HEAD, H('Boutons'), ...BTN1, ...BTN2],
    preset: () => ({ s: { img: R2 + 'boiteslot11.jpg', ratio: '4/3', side: 'start', title: A('Raconte ton produit', 'احكي عن منتجك'), text: A('Explique en deux phrases ce qui le rend utile.', 'اشرحي في جملتين فائدته.'), align: 'start' } }),
    render: (sec, ctx) => `<section class="nx nx-split nx-a-start${sec.s.side === 'end' ? ' nx-rev' : ''}"><div class="nx-in">
  <div class="nx-pic" style="aspect-ratio:${ratio(sec.s)}"${f1('img', ctx)}>${img(sec.s.img, sec.s.title?.fr, ' loading="lazy"') || ph(ctx)}</div>
  <div class="nx-side">${hx(sec.s, ctx)}${btns(sec.s, ctx)}</div>
</div></section>`
  });
  def('g-colonnes', {
    group: 'Texte', label: 'Colonnes', icon: '▥', about: 'Des cartes côte à côte : photo ou symbole, titre, texte.',
    fields: [...HEAD, H('Mise en page'), { ...COLS }, { ...MCOLS }, RATIO, K('card', 'Fond blanc autour de chaque carte'), ALIGN],
    blocks: { carte: { label: 'Colonne', fields: [I('img', 'Photo'), X('icon', 'Ou un symbole', { max: 8 }), T('title', 'Titre'), T('text', 'Texte', { rich: true, long: true }), ...BTN1], title: b => b.s.title?.fr } },
    preset: () => ({ s: { title: A('Pourquoi nous choisir', 'لماذا تختاريننا'), cols: 3, mcols: 1, card: true, align: 'center' }, b: [['🚚', 'Livraison partout', 'توصيل لكل الولايات'], ['💵', 'Paiement à la livraison', 'الدفع عند الاستلام'], ['💬', 'Une question ?', 'لديك سؤال؟']].map(([icon, fr, ar]) => ({ type: 'carte', s: { icon, title: A(fr, ar), text: A('Écris une phrase ici.', 'اكتبي جملة هنا.') } })) }),
    render: (sec, ctx) => wrap(sec, 'nx-cols', `${hx(sec.s, ctx)}<div class="nx-grid"${gridVars(sec.s)}>${vis(sec).map(b => `<div class="nx-card${sec.s.card ? ' nx-white' : ''}"${bid(b, ctx)}>${safeImg(b.s.img) ? `<div class="nx-pic" style="aspect-ratio:${ratio(sec.s)}"${f1('img', ctx)}>${img(b.s.img, b.s.title?.fr, ' loading="lazy"')}</div>` : b.s.icon ? `<div class="nx-icon"${f1('icon', ctx)}>${esc(b.s.icon)}</div>` : ''}${el('h3', 'nx-h3', b.s.title, 'title', ctx)}${el('div', 'nx-text', b.s.text, 'text', ctx)}${link(b.s.l1, 'nx-more', b.s.b1, 'b1', ctx)}</div>`).join('')}</div>`)
  });
  def('g-galerie', {
    group: 'Images', label: 'Galerie de photos', icon: '📸', about: 'Autant de photos que tu veux, avec une légende. Elles s\'ouvrent en grand.',
    fields: [...HEAD, H('Mise en page'), { ...COLS, d: 4 }, { ...MCOLS, d: 2 }, RATIO, ALIGN], blocks: { photo: PHOTO },
    preset: () => ({ s: { title: A('Photos réelles', 'صور حقيقية'), cols: 4, mcols: 2, ratio: '4/3', align: 'center' }, b: ['phreel1.jpg', 'phreel2.jpg', 'phreel3.jpg', 'phreel4.jpg'].map(p => ({ type: 'photo', s: { img: R2 + p } })) }),
    render: (sec, ctx) => wrap(sec, 'nx-gal', `${hx(sec.s, ctx)}<div class="nx-grid"${gridVars(sec.s, 4, 2)} data-nx="gallery">${vis(sec).filter(b => ctx?.edit || safeImg(b.s.img)).map((b, i) => `<figure class="nx-shot" style="aspect-ratio:${ratio(sec.s)}"${bid(b, ctx)}>${img(b.s.img, b.s.cap?.fr || `Photo ${i + 1}`, ' loading="lazy"') || ph(ctx)}${el('figcaption', '', b.s.cap, 'cap', ctx)}</figure>`).join('')}</div>`)
  });
  def('g-video', {
    group: 'Images', label: 'Vidéo', icon: '▶️', about: 'Une vidéo YouTube, ou un fichier mp4 déjà en ligne.',
    fields: [...HEAD, H('Vidéo'), X('url', 'Adresse de la vidéo', { max: 400, hint: 'Lien YouTube, ou adresse https d\'un fichier .mp4.' }), I('cover', 'Image avant lecture'), S('ratio', 'Forme', [['16/9', 'Large'], ['9/16', 'Verticale'], ['1/1', 'Carré']]), K('auto', 'Lancer toute seule, sans le son (mp4)')],
    preset: () => ({ s: { title: A('Regarde en vidéo', 'شاهدي الفيديو'), ratio: '16/9' } }),
    render: (sec, ctx) => { const s = sec.s, yt = youtubeId(s.url), mp4 = !yt && /^https:\/\/[^\s"'<>\\]+\.(mp4|webm)(\?[^\s"'<>\\]*)?$/i.test(s.url || '') ? s.url : ''; const cover = safeImg(s.cover) || (yt ? `https://i.ytimg.com/vi/${yt}/hqdefault.jpg` : '');
      const box = yt ? `<button type="button" class="nx-play" data-nx="youtube" data-yt="${yt}" aria-label="Lancer la vidéo">${cover ? `<img src="${esc(cover)}" alt="" loading="lazy">` : ''}<span>▶</span></button>`
        : mp4 ? `<video src="${esc(mp4)}" playsinline preload="metadata"${cover ? ` poster="${esc(cover)}"` : ''}${s.auto ? ' autoplay muted loop' : ' controls'}></video>` : (ctx?.edit ? '<div class="nx-ph">Colle l\'adresse de ta vidéo</div>' : '');
      return !box && !has(s.title) && !has(s.text) ? '' : wrap(sec, 'nx-video', `${hx(s, ctx)}${box ? `<div class="nx-frame nx-v${pick(s.ratio, ['16/9', '9/16', '1/1']).replace('/', '-')}" style="aspect-ratio:${pick(s.ratio, ['16/9', '9/16', '1/1'])}">${box}</div>` : ''}`); }
  });
  def('g-produits', {
    group: 'Vente', label: 'Produits', icon: '🛍', about: 'Une grille avec tes produits, leurs prix et leurs photos.',
    note: 'Photos, prix et stock viennent de la page Produits.',
    fields: [...HEAD, H('Produits'), S('mode', 'Montrer', [['all', 'Tous les produits'], ['pick', 'Seulement ceux de la liste']]), R('max', 'Nombre maximum', 1, 24, 1, '', 8), { ...COLS, d: 4 }, { ...MCOLS, d: 2 }, ALIGN],
    blocks: { produit: { label: 'Produit choisi', fields: [P('p')], title: (b, h) => h?.product?.(b.s.p) || 'Produit à choisir' } },
    preset: () => ({ s: { title: A('Nos produits', 'منتجاتنا'), mode: 'all', max: 8, cols: 4, mcols: 2, align: 'center' } }),
    render: (sec, ctx) => { const s = sec.s, ids = vis(sec).map(b => String(b.s.p || '')).filter(Boolean); return wrap(sec, 'nx-prods', `${hx(s, ctx)}<div class="nx-grid"${gridVars(s, 4, 2)} data-nx="products" data-max="${Math.max(1, Math.min(24, Number(s.max) || 8))}"${s.mode === 'pick' ? ` data-ids="${esc(ids.join(','))}"` : ''}></div>`); }
  });
  def('g-achat', {
    group: 'Vente', label: 'Acheter un produit', icon: '🛒', about: 'Un seul produit avec ses photos, ses lots, son prix et le bouton « Ajouter au panier ». Idéal pour une page de pub.', buy: true,
    note: 'Photos, prix et stock viennent de la page Produits.',
    fields: [P('p'), T('label', 'Petit titre au-dessus'), T('title', 'Titre à la place du nom', { rich: true }), T('text', 'Texte à la place de la description', { rich: true, long: true }), T('btn', 'Texte du bouton'), G('imgs', 'Photos à la place de celles du produit', { max: 12 })],
    preset: () => ({ s: { p: '', btn: A('Ajouter au panier', 'أضيفي إلى السلة') } }),
    render: (sec, ctx) => { const s = sec.s; if (!s.p) return ctx?.edit ? '<section class="nx"><div class="nx-in"><div class="nx-ph">Choisis le produit à vendre</div></div></section>' : '';
      const imgs = (s.imgs || []).map(safeImg).filter(Boolean);
      return `<section class="nx nx-buy nx-a-start"><div class="nx-in" data-nx="buy" data-product="${esc(s.p)}"${imgs.length ? ` data-imgs="${esc(imgs.join(' '))}"` : ''}>
  <div class="nx-buy-pics"></div>
  <div class="nx-side">${el('div', 'nx-eyebrow', s.label, 'label', ctx)}${has(s.title) ? el('h2', 'nx-title', s.title, 'title', ctx) : '<h2 class="nx-title nx-buy-name"></h2>'}<div class="nx-buy-price"></div><div class="nx-buy-lots"></div><div class="nx-buy-act"></div>${has(s.text) ? el('div', 'nx-text', s.text, 'text', ctx) : '<div class="nx-text nx-buy-desc"></div>'}<template class="nx-buy-btn">${el('span', '', has(s.btn) ? s.btn : A('Ajouter au panier', 'أضيفي إلى السلة'), 'btn', ctx)}</template></div>
</div></section>`; }
  });
  def('g-faq', {
    group: 'Texte', label: 'Questions fréquentes', icon: '❓', about: 'Des questions qui s\'ouvrent quand on appuie dessus.',
    fields: [...HEAD, K('first', 'Ouvrir la première')], blocks: { question: { label: 'Question', fields: [T('q', 'Question'), T('a', 'Réponse', { rich: true, long: true })], title: b => b.s.q?.fr } },
    preset: () => ({ s: { title: A('Questions fréquentes', 'الأسئلة الشائعة') }, b: [['Comment je paie ?', 'À la livraison, quand tu reçois ton colis.', 'كيف أدفع؟', 'عند الاستلام، حين يصلك طردك.'], ['Vous livrez où ?', 'Partout en Algérie, à domicile ou au bureau Yalidine.', 'أين توصلون؟', 'إلى كل ولايات الجزائر، للمنزل أو لمكتب Yalidine.']].map(([q, a, qa, aa]) => ({ type: 'question', s: { q: A(q, qa), a: A(a, aa) } })) }),
    render: (sec, ctx) => wrap(sec, 'nx-faq', `${hx(sec.s, ctx)}<div class="nx-list">${vis(sec).map((b, i) => `<details${bid(b, ctx)}${sec.s.first && !i ? ' open' : ''}><summary><span${tr(b.s.q, 'q', ctx)}</span></summary>${el('div', 'nx-text', b.s.a, 'a', ctx)}</details>`).join('')}</div>`, 'narrow')
  });
  def('g-avis', {
    group: 'Confiance', label: 'Avis', icon: '⭐', about: 'Les mots de tes clientes, avec photo si tu veux.',
    fields: [...HEAD, { ...COLS }, ALIGN], blocks: { avis: { label: 'Avis', title: b => b.s.name || b.s.text?.fr, fields: [TL('text', 'Avis'), X('name', 'Prénom', { max: 60 }), X('loc', 'Ville', { max: 60 }), R('stars', 'Étoiles', 1, 5, 1, '', 5), I('img', 'Photo reçue (facultatif)')] } },
    preset: () => ({ s: { title: A('Vos avis', 'آراؤكم'), cols: 3, align: 'center' }, b: [1, 2, 3].map(() => ({ type: 'avis', s: { text: A('Colle ici un vrai avis reçu.'), name: 'Prénom', loc: 'Ville', stars: 5 } })) }),
    render: (sec, ctx) => wrap(sec, 'nx-revs', `${hx(sec.s, ctx)}<div class="nx-grid nx-swipe"${gridVars(sec.s)}>${vis(sec).map(b => `<div class="nx-card nx-white nx-a-start"${bid(b, ctx)}>${safeImg(b.s.img) ? `<div class="nx-pic" style="aspect-ratio:4/3"${f1('img', ctx)}>${img(b.s.img, 'Photo envoyée par une cliente', ' loading="lazy"')}</div>` : ''}<div class="nx-stars" aria-label="${stars(b.s.stars).length} sur 5">${stars(b.s.stars)}</div>${el('div', 'nx-text', b.s.text, 'text', ctx)}<div class="nx-who"${f1('name', ctx)}><b>${esc(b.s.name)}</b> ${esc(b.s.loc)}</div></div>`).join('')}</div>`)
  });
  def('g-defile', {
    group: 'Texte', label: 'Bandeau qui défile', icon: '➿', about: 'Des mots qui passent en continu.',
    fields: [R('speed', 'Durée d\'un tour', 8, 60, 2, 's', 20)], blocks: { mot: { label: 'Texte', fields: [T('t', 'Texte')], title: b => b.s.t?.fr } },
    preset: () => ({ s: { speed: 20, _bg: '#2c2420', _fg: '#ffffff' }, b: [['Paiement à la livraison', 'الدفع عند الاستلام'], ['Livraison partout en Algérie', 'توصيل لكل الجزائر'], ['Couvercle inclus', 'مع الغطاء']].map(([fr, ar]) => ({ type: 'mot', s: { t: A(fr, ar) } })) }),
    render: (sec, ctx) => { const one = (c) => vis(sec).map(b => `<span${bid(b, c)}${tr(b.s.t, 't', c)}</span><i>✦</i>`).join(''); const h = `${one(ctx)}`; return h ? `<div class="nx nx-band"><div class="nx-track" style="animation-duration:${Math.max(8, Math.min(60, Number(sec.s.speed) || 20))}s">${h}${one(null)}${one(null)}${one(null)}</div></div>` : ''; }
  });
  def('g-appel', {
    group: 'Vente', label: 'Appel à commander', icon: '🎯', about: 'Un fond de couleur, une phrase et un gros bouton.',
    fields: [...HEAD, H('Boutons'), ...BTN1, ...BTN2],
    preset: () => ({ s: { title: A('Prête à tout *ranger* ?', 'مستعدة لترتيب *كل شيء*؟'), text: A('Commande maintenant, paie à la livraison.', 'اطلبي الآن وادفعي عند الاستلام.'), b1: A('Choisir mon lot', 'اختاري طردك'), l1: '/products/nidlylots.html' } }),
    render: (sec, ctx) => wrap(sec, 'nx-cta', hx(sec.s, ctx) + btns(sec.s, ctx), 'narrow')
  });
  def('g-whatsapp', {
    group: 'Confiance', label: 'Bouton WhatsApp', icon: '💬', about: 'Une phrase et un bouton pour t\'écrire.',
    fields: [...HEAD, T('btn', 'Bouton'), X('phone', 'Numéro WhatsApp', { max: 20, hint: 'Avec 213 devant. Vide : ton numéro actuel.' }), T('msg', 'Message déjà écrit pour la cliente'), ALIGN],
    preset: () => ({ s: { title: A('Une question ?', 'لديك سؤال؟'), btn: A('Écris-nous sur WhatsApp', 'راسلينا على واتساب'), align: 'center' } }),
    render: (sec, ctx) => wrap(sec, 'nx-wa', `${hx(sec.s, ctx)}<div class="nx-btns"><a class="nx-btn nx-btn-wa" target="_blank" rel="noopener" href="https://wa.me/${digits(sec.s.phone) || WA_PHONE}${sec.s.msg?.fr ? `?text=${encodeURIComponent(plain(sec.s.msg.fr))}` : ''}">${WA_SVG}<span${tr(has(sec.s.btn) ? sec.s.btn : A('WhatsApp'), 'btn', ctx)}</span></a></div>`, 'narrow')
  });
  def('g-compte', {
    group: 'Vente', label: 'Compte à rebours', icon: '⏳', about: 'Le temps qui reste avant la fin d\'une vraie promo. Disparaît tout seul à la fin.',
    fields: [T('title', 'Titre', { rich: true }), TL('text', 'Texte'), { k: 'end', t: 'date', label: 'Fin de la promo (heure d\'Algérie)' }, ...BTN1],
    preset: () => ({ s: { title: A('La promo se termine dans', 'ينتهي العرض خلال') } }),
    render: (sec, ctx) => { const ok = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(sec.s.end || ''); if (!ok && !ctx?.edit) return ''; return wrap(sec, 'nx-count', `${hx(sec.s, ctx)}${ok ? `<div class="nx-clock" data-nx="countdown" data-end="${esc(sec.s.end)}:00+01:00" dir="ltr">${[['j', 'jours', 'أيام'], ['h', 'heures', 'ساعات'], ['m', 'minutes', 'دقائق'], ['s', 'secondes', 'ثواني']].map(([k, fr, ar]) => `<div><b data-u="${k}">0</b><span data-fr="${fr}" data-ar="${ar}">${fr}</span></div>`).join('')}</div>` : '<div class="nx-ph">Choisis la date de fin</div>'}${btns(sec.s, ctx)}`, 'narrow'); }
  });
  def('g-tableau', {
    group: 'Texte', label: 'Tableau', icon: '📊', about: 'Pour comparer deux ou trois choses.',
    fields: [...HEAD, H('Colonnes'), T('c1', '1re colonne'), T('c2', '2e colonne'), T('c3', '3e colonne (facultatif)')], blocks: { ligne: { label: 'Ligne', fields: [T('t', 'Nom de la ligne'), T('v1', '1re colonne'), T('v2', '2e colonne'), T('v3', '3e colonne')], title: b => b.s.t?.fr } },
    preset: () => ({ s: { title: A('Comparer', 'المقارنة'), c1: A('Nous', 'نحن'), c2: A('Ailleurs', 'غيرنا') }, b: [{ type: 'ligne', s: { t: A('Couvercle', 'غطاء'), v1: A('Oui', 'نعم'), v2: A('Non', 'لا') } }] }),
    render: (sec, ctx) => { const s = sec.s, ks = ['1', '2', '3'].filter(k => has(s['c' + k])); return wrap(sec, 'nx-table', `${hx(s, ctx)}<div class="nx-scroll"><table><thead><tr><th></th>${ks.map(k => `<th${tr(s['c' + k], 'c' + k, ctx)}</th>`).join('')}</tr></thead><tbody>${vis(sec).map(b => `<tr${bid(b, ctx)}><th scope="row"${tr(b.s.t, 't', ctx)}</th>${ks.map(k => `<td${tr(b.s['v' + k], 'v' + k, ctx)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`); }
  });
  def('g-espace', {
    group: 'Texte', label: 'Espace ou trait', icon: '➖', about: 'Pour aérer entre deux sections.',
    fields: [R('px', 'Hauteur', 8, 200, 4, 'px', 48), K('line', 'Montrer un trait')], preset: () => ({ s: { px: 48 } }),
    render: (sec) => `<div class="nx-space" style="height:${Math.max(8, Math.min(200, Number(sec.s.px) || 48))}px">${sec.s.line ? '<hr>' : ''}</div>`
  });

  // ══ Réglages de tout le site ═══════════════════════════════════════════════
  const FONTS_T = [['', 'Cormorant Garamond (actuelle)'], ['Playfair Display', 'Playfair Display'], ['Lora', 'Lora'], ['Marcellus', 'Marcellus'], ['Poppins', 'Poppins'], ['Montserrat', 'Montserrat'], ['Nunito', 'Nunito'], ['Quicksand', 'Quicksand']];
  const FONTS_B = [['', 'DM Sans (actuelle)'], ['Inter', 'Inter'], ['Poppins', 'Poppins'], ['Montserrat', 'Montserrat'], ['Nunito', 'Nunito'], ['Quicksand', 'Quicksand'], ['Lora', 'Lora']];
  const LIEN = { lien: { label: 'Lien', fields: [T('t', 'Texte'), L('l', 'Lien')], title: b => b.s.t?.fr } };
  const SITE = 'site';
  def('t-barre', { page: [SITE], zone: 'top', label: 'Barre d\'annonce', icon: '📢', fixed: true, fields: [K('on', 'Montrer la barre en haut de toutes les pages'), T('t', 'Texte'), L('l', 'Lien (facultatif)'), C('bg', 'Couleur du fond'), C('fg', 'Couleur du texte')] });
  def('t-entete', { page: [SITE], zone: 'top', label: 'Logo et menu', icon: '☰', fixed: true, fields: [I('logo', 'Image du logo (vide : « Nidly » écrit)'), R('logoh', 'Hauteur du logo', 20, 80, 2, 'px', 36), S('show', 'Menu', [['', 'Comme aujourd\'hui (accueil, sur ordinateur)'], ['all', 'Sur toutes les pages, avec un bouton ☰ sur téléphone']])], blocks: LIEN });
  def('t-pied', { page: [SITE], zone: 'bottom', label: 'Bas de page', icon: '🔻', fixed: true, fields: [T('text', 'Texte du bas'), C('bg', 'Couleur du fond'), C('fg', 'Couleur du texte')], blocks: LIEN });
  def('t-couleurs', { page: [SITE], zone: 'theme', label: 'Couleurs', icon: '🎨', fixed: true, fields: [C('bg', 'Fond des pages', { d: '#faf7f2' }), C('main', 'Couleur principale (boutons, prix)', { d: '#c47b6b' }), C('text', 'Titres et textes foncés', { d: '#2c2420' }), C('soft', 'Textes secondaires', { d: '#7a5c52' }), C('light', 'Fonds doux', { d: '#f0e0d6' }), C('food', 'Couleur principale de FoodBox', { d: '#2a7f7f' })] });
  def('t-polices', { page: [SITE], zone: 'theme', label: 'Écritures', icon: '🔤', fixed: true, fields: [S('title', 'Titres', FONTS_T), S('body', 'Textes', FONTS_B)] });
  def('t-boutons', { page: [SITE], zone: 'theme', label: 'Boutons', icon: '🔘', fixed: true, fields: [S('shape', 'Forme', [['', 'Arrondis (actuelle)'], ['soft', 'Coins doux'], ['square', 'Carrés']])] });
  def('t-whatsapp', { page: [SITE], zone: 'theme', label: 'Bulle WhatsApp', icon: '💬', fixed: true, fields: [S('show', 'Montrer', [['', 'Comme aujourd\'hui (pages des lots)'], ['all', 'Sur toutes les pages sauf le panier'], ['none', 'Nulle part']]), T('t', 'Texte de la bulle'), X('phone', 'Numéro WhatsApp', { max: 20, hint: 'Avec 213 devant.' })] });
  def('t-partage', { page: [SITE], zone: 'theme', label: 'Icône du site', icon: '🔗', fixed: true, fields: [I('icon', 'Petite image dans l\'onglet du navigateur')] });
  const SITE_DEFAULT = { sections: [
    { id: 'barre', type: 't-barre', s: { bg: '#2c2420', fg: '#ffffff', t: A('Paiement à la livraison, partout en Algérie', 'الدفع عند الاستلام، في كل الجزائر') } },
    { id: 'entete', type: 't-entete', s: {}, b: [['Rangement', 'تنظيم'], ['Salle de bain', 'الحمام'], ['Cuisine', 'المطبخ']].map(([fr, ar], i) => ({ id: 'menu' + i, type: 'lien', s: { t: A(fr, ar), l: '/index.html#products' } })) },
    { id: 'pied', type: 't-pied', s: { text: A('© 2026 Nidly — Fait avec ♥ pour les intérieurs organisés', '© 2026 Nidly — صنع بـ ♥ للمنازل المنظمة') }, b: [['Contact', 'تواصل معنا'], ['Instagram', 'انستغرام']].map(([fr, ar], i) => ({ id: 'pied' + i, type: 'lien', s: { t: A(fr, ar), l: 'https://www.instagram.com/evergl1nt' } })) },
    { id: 'couleurs', type: 't-couleurs', s: {} }, { id: 'polices', type: 't-polices', s: {} }, { id: 'boutons', type: 't-boutons', s: {} },
    { id: 'whatsapp', type: 't-whatsapp', s: { t: A('Une question ?', 'لديك سؤال؟'), phone: WA_PHONE } }, { id: 'partage', type: 't-partage', s: {} }
  ] };

  // ── Modèles pour une nouvelle page ─────────────────────────────────────────
  const MODELS = {
    vide: { label: 'Page vide', about: 'Un titre et un texte.', types: ['g-texte'] },
    vente: { label: 'Page de vente', about: 'Bannière, produit à acheter, atouts, photos, avis, questions. Pour une pub.', types: ['g-banniere', 'g-achat', 'g-colonnes', 'g-galerie', 'g-faq', 'g-appel'] },
    questions: { label: 'Questions fréquentes', about: 'Les réponses aux questions qu\'on te pose.', types: ['g-faq', 'g-whatsapp'] },
    apropos: { label: 'À propos', about: 'Présente ta boutique.', types: ['g-image-texte', 'g-colonnes', 'g-whatsapp'] }
  };

  // ── Création et vérification ───────────────────────────────────────────────
  let seq = 0;
  const newId = () => (Date.now().toString(36).slice(-6) + (seq++ % 1296).toString(36).padStart(2, '0') + Math.random().toString(36).slice(2, 6)).slice(0, 14);
  const fieldsOf = (d) => [...(d.fields || []), ...(d.type?.startsWith('t-') ? [] : COMMON.filter(f => !f.generic || !d.native))];
  const allowed = (type, page) => { const d = TYPES[type]; return !!d && (d.page ? d.page.includes(page) : page !== SITE); };
  function blockTypes(d, page) { return Object.entries(d?.blocks || {}).filter(([, b]) => !b.pages || b.pages.includes(page)); }

  function cleanField(f, v) {
    const str = (x, max) => String(x ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f\u2028\u2029]/g, '').slice(0, max);
    switch (f.t) {
      case 'text': { const o = isObj(v) ? v : { fr: typeof v === 'string' ? v : '' }, max = f.long ? 5000 : 300; const fr = str(o.fr, max), ar = str(o.ar, max); return fr || ar ? { fr, ar } : undefined; }
      case 'plain': return str(v, f.max || 200).trim() || undefined;
      case 'image': return safeImg(v) || undefined;
      case 'images': { const l = (Array.isArray(v) ? v : []).map(safeImg).filter(Boolean).slice(0, f.max || 20); return l.length ? l : undefined; }
      case 'link': return safeLink(v) || undefined;
      case 'color': return safeColor(v) || undefined;
      case 'check': return v === true ? true : undefined;
      case 'select': { const o = f.options.map(x => x[0]); return o.includes(v) && v !== '' ? v : undefined; }
      case 'range': { const n = Number(v); return v === '' || v == null || !Number.isFinite(n) ? undefined : Math.max(f.min, Math.min(f.max, n)); }
      case 'product': return /^[\w-]{1,80}$/.test(String(v ?? '')) ? String(v) : undefined;
      case 'date': return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(String(v ?? '')) ? String(v) : undefined;
      default: return undefined;
    }
  }
  function cleanSettings(fields, s, extra = {}) {
    const out = {};
    for (const f of fields) if (f.k) { const v = cleanField(f, isObj(s) ? s[f.k] : undefined); if (v !== undefined) out[f.k] = v; }
    return { ...out, ...extra };
  }
  const cleanId = (id, seen) => { let i = /^[\w-]{1,24}$/.test(String(id ?? '')) ? String(id) : newId(); while (seen.has(i)) i = newId(); seen.add(i); return i; };
  // Ne garde que ce que l'éditeur sait écrire : types connus, champs connus, valeurs sûres
  function cleanDoc(doc, page) {
    const seen = new Set(), count = {}, sections = [];
    for (const x of (Array.isArray(doc?.sections) ? doc.sections : []).slice(0, MAX_SECTIONS)) {
      const d = TYPES[x?.type];
      if (!d || !allowed(x.type, page)) continue;
      count[x.type] = (count[x.type] || 0) + 1;
      if (d.max && count[x.type] > d.max) continue;
      const sec = { id: cleanId(x.id, seen), type: x.type, s: cleanSettings(fieldsOf(d), x.s) };
      if (x.off === true && !d.noHide && d.page?.[0] !== SITE) sec.off = true;
      const name = cleanField({ t: 'plain', max: 60 }, x.name); if (name) sec.name = name;
      if (sec.s._anchor) { const a = sec.s._anchor.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, ''); if (a) sec.s._anchor = a; else delete sec.s._anchor; }
      if (d.blocks) {
        const types = Object.fromEntries(blockTypes(d, page)), n = {};
        sec.b = (Array.isArray(x.b) ? x.b : []).slice(0, MAX_BLOCKS).map(y => {
          const t = types[y?.type]; if (!t) return null;
          n[y.type] = (n[y.type] || 0) + 1; if (t.max && n[y.type] > t.max) return null;
          const b = { id: cleanId(y.id, seen), type: y.type, s: cleanSettings(t.fields, y.s) };
          if (t.fixed) b.s.slug = String(y.s?.slug || '').replace(/[<>"'\\]/g, '').slice(0, 80);
          if (y.off === true && !t.fixed) b.off = true;
          const bn = cleanField({ t: 'plain', max: 60 }, y.name); if (bn) b.name = bn;
          return b;
        }).filter(Boolean);
      }
      sections.push(sec);
    }
    // Les sections indispensables (commander, produits) ne peuvent pas disparaître
    for (const [type, d] of Object.entries(TYPES)) if (d.fixed && d.page.includes(page) && !count[type]) {
      const back = page === SITE ? SITE_DEFAULT.sections.find(y => y.type === type) : null;
      sections.push(back ? JSON.parse(JSON.stringify(back)) : { id: cleanId(null, seen), type, s: {}, ...(d.blocks ? { b: [] } : {}) });
    }
    const out = { sections };
    if (page !== SITE) out.seo = cleanSettings(SEO, doc?.seo);
    return out;
  }
  const SEO = [X('title', 'Titre dans Google et dans l\'onglet', { max: 120 }), X('desc', 'Description pour Google et les liens partagés', { max: 300 }), I('img', 'Image quand on partage le lien')];
  function make(type) {
    const p = TYPES[type]?.preset?.() || {};
    const sec = { id: newId(), type, s: p.s || {} };
    if (TYPES[type]?.blocks) sec.b = (p.b || []).map(b => ({ id: newId(), ...b }));
    return sec;
  }

  // ── Écriture d'une page ────────────────────────────────────────────────────
  function renderSection(sec, ctx) {
    const d = TYPES[sec.type];
    if (!d) return '';
    // Cachée : retirée de la page, sauf les sections dont le script de la page a besoin
    if (sec.off && !d.fixed) return '';
    const inner = d.render(sec, ctx);
    if (!inner) return '';
    const s = sec.s || {}, st = [], cls = ['nx-s', d.native ? 'nx-native' : ''];
    if (s._mt) st.push(`padding-top:${Number(s._mt)}px`);
    if (s._mb) st.push(`padding-bottom:${Number(s._mb)}px`);
    if (safeColor(s._bg)) { st.push(`--nx-bg:${safeColor(s._bg)}`); cls.push('nx-hasbg'); }
    if (safeColor(s._fg)) { st.push(`--nx-fg:${safeColor(s._fg)}`); cls.push('nx-hasfg'); }
    if (s._vis === 'm') cls.push('nx-only-m'); if (s._vis === 'd') cls.push('nx-only-d');
    if (sec.off) st.push('display:none');
    return `<div class="${cls.filter(Boolean).join(' ')}" id="${esc(s._anchor || 'sec-' + sec.id)}"${ctx?.edit ? ` data-sid="${esc(sec.id)}"` : ''}${st.length ? ` style="${st.join(';')}"` : ''}>\n${inner}\n</div>`;
  }
  const renderSections = (doc, ctx) => (doc.sections || []).map(s => renderSection(s, ctx)).filter(Boolean).join('\n\n');

  function sectionTitle(sec, h) {
    const d = TYPES[sec.type]; if (sec.name) return sec.name;
    return d?.label || sec.type;
  }
  function blockTitle(sec, b, h) {
    const t = TYPES[sec.type]?.blocks?.[b.type];
    return b.name || plain(t?.title?.(b, h)).slice(0, 60) || t?.label || 'Élément';
  }

  return { TYPES, COMMON, SEO, MODELS, SITE, SITE_DEFAULT, MAX_SECTIONS, MAX_BLOCKS, R2, WA_PHONE, WA_SVG,
    esc, fmt, plain, has, tr, el, safeImg, safeLink, safeColor, youtubeId, digits,
    fieldsOf, allowed, blockTypes, cleanDoc, make, newId, renderSection, renderSections, sectionTitle, blockTitle, FONTS_T, FONTS_B };
});
