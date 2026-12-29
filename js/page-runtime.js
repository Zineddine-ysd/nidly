// ─── Vie des sections ajoutées dans l'éditeur de pages ───────────────────────
// Diaporama, galerie en grand, produits, achat, compte à rebours, vidéo, menu, langue.
// Chargé seulement sur les pages personnalisées, après le script de la page.
(function () {
  'use strict';
  const EDIT = !!window.NIDLY_EDIT, root = document.documentElement;
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ar = () => root.lang === 'ar';
  const da = n => `${Number(n || 0).toLocaleString('fr-DZ')} DA`;
  const loc = (o, k) => (ar() && o[`${k}_ar`]) || o[k] || '';
  const once = (el) => (el.dataset.ok ? false : (el.dataset.ok = '1'));

  // Langue : les pages changent <html lang> ; on suit pour nos textes
  function applyLang(r = document) {
    const l = ar() ? 'ar' : 'fr';
    $$('.nx-s [data-fr], [data-nxl] [data-fr], [data-nxl][data-fr]', r).forEach(el => {
      const t = el.getAttribute('data-' + l) || el.getAttribute('data-fr') || el.getAttribute('data-ar');
      if (t != null && el.innerHTML !== t) el.innerHTML = t;
    });
  }

  // ── Produits (une seule lecture pour toute la page) ──
  let all = null;
  const products = () => all || (all = fetch('/api/products').then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }).catch(e => { all = null; throw e; }));

  async function grid(el) {
    const ids = el.dataset.ids !== undefined ? el.dataset.ids.split(',').filter(Boolean) : null;
    try {
      let list = await products();
      if (ids) list = ids.map(i => list.find(p => String(p.id) === i)).filter(Boolean);
      const draw = () => {
        el.innerHTML = list.slice(0, Number(el.dataset.max) || 8).map(p => `<a class="nx-prod" href="${esc(p.url)}">
          <div class="nx-pic" style="aspect-ratio:1/1">${p.image_url ? `<img src="${esc(p.image_url)}" alt="${esc(loc(p, 'name'))}" loading="lazy">` : ''}${p.sold_out || p.badge ? `<span class="nx-badge">${esc(p.sold_out ? (ar() ? 'نفد المخزون' : 'Épuisé') : p.badge)}</span>` : ''}</div>
          <h3 class="nx-h3">${esc(loc(p, 'name'))}</h3>
          <div class="nx-price">${p.price_from ? `<small>${ar() ? 'ابتداءً من' : 'Dès'}</small> ` : ''}<span dir="ltr">${da(p.price)}</span>${p.compare_at_price ? `<s dir="ltr">${da(p.compare_at_price)}</s>` : ''}</div></a>`).join('') || (EDIT ? '<div class="nx-ph">Aucun produit à montrer</div>' : '');
      };
      draw(); redraw.push(draw);
    } catch (e) { el.innerHTML = EDIT ? '<div class="nx-ph">Produits indisponibles pour le moment</div>' : ''; }
  }

  // ── Acheter un produit : même panier que la page du produit ──
  const cart = () => { try { return JSON.parse(localStorage.getItem('nidly_cart') || '[]'); } catch { return []; } };
  async function buy(el) {
    const $ = (s) => el.querySelector(s);
    let p;
    try { p = (await products()).find(x => String(x.id) === el.dataset.product); } catch { p = null; }
    if (!p) { $('.nx-buy-act').innerHTML = `<p class="nx-text">${ar() ? 'هذا المنتج غير متوفر حالياً.' : 'Ce produit n\'est pas disponible pour le moment.'}</p>`; return; }
    const own = (el.dataset.imgs || '').split(' ').filter(Boolean), pics = own.length ? own : p.images;
    let lot = p.lots.find(l => !l.sold_out) || null, qty = 1, shot = 0;
    const item = () => lot || p, needLot = () => p.lots.length > 0 && !lot;
    const label = $('.nx-buy-btn')?.content?.firstElementChild;
    function draw() {
      const c = item(), out = needLot() || c.sold_out;
      $('.nx-buy-pics').innerHTML = `<div class="nx-pic" style="aspect-ratio:1/1">${pics[shot] ? `<img src="${esc(pics[shot])}" alt="${esc(loc(p, 'name'))}">` : ''}</div>${pics.length > 1 ? `<div class="nx-thumbs">${pics.map((u, i) => `<button type="button" data-shot="${i}" class="${i === shot ? 'on' : ''}" aria-label="Photo ${i + 1}"><img src="${esc(u)}" alt="" loading="lazy"></button>`).join('')}</div>` : ''}`;
      if ($('.nx-buy-name')) $('.nx-buy-name').textContent = loc(p, 'name');
      if ($('.nx-buy-desc')) $('.nx-buy-desc').textContent = loc(p, 'desc');
      $('.nx-buy-price').innerHTML = `<span dir="ltr">${da(c.price)}</span>${c.compare_at_price ? `<s dir="ltr">${da(c.compare_at_price)}</s>` : ''}`;
      $('.nx-buy-lots').innerHTML = p.lots.map((l, i) => `<button type="button" data-lot="${i}" class="${l === lot ? 'on' : ''}" aria-pressed="${l === lot}"${l.sold_out ? ' disabled' : ''}><span><b>${esc(loc(l, 'name'))}</b><small>${esc(l.sold_out ? (ar() ? 'نفد المخزون' : 'Épuisé') : l.left ? (ar() ? `بقي ${l.left} فقط` : `Il en reste ${l.left}`) : l.tagline || '')}</small></span><span dir="ltr">${da(l.price)}</span></button>`).join('');
      const text = label ? (ar() ? label.getAttribute('data-ar') : '') || label.getAttribute('data-fr') : 'Ajouter au panier';
      $('.nx-buy-act').innerHTML = out ? `<button type="button" class="nx-btn" disabled>${ar() ? 'نفد المخزون' : 'Épuisé'}</button>`
        : `<div class="nx-qty" dir="ltr"><button type="button" data-q="-1" aria-label="Moins">−</button><span>${qty}</span><button type="button" data-q="1" aria-label="Plus">+</button></div><button type="button" class="nx-btn" data-add>${text}</button><div class="nx-warn" role="status"></div>`;
    }
    el.addEventListener('click', ev => {
      const b = ev.target.closest('button'); if (!b || EDIT) return;
      const c = item();
      if (b.dataset.shot) shot = +b.dataset.shot;
      else if (b.dataset.lot) { lot = p.lots[+b.dataset.lot]; qty = Math.min(qty, lot.left || 99); }
      else if (b.dataset.q) qty = Math.max(1, Math.min(c.left || 99, qty + Number(b.dataset.q)));
      else if (b.hasAttribute('data-add')) {
        const list = cart(), old = list.find(i => String(i.id) === String(c.id));
        if (c.left && (old?.qty || 0) + qty > c.left) { el.querySelector('.nx-warn').textContent = ar() ? `بقي ${c.left} فقط.` : `Il n'en reste que ${c.left}.`; return; }
        // Lots des pages d'origine (Lot Mini…) : même nom et même forme qu'ajoutés depuis leur page
        const name = lot ? (p.page_url ? lot.name : `${p.name} — ${lot.name}`) : p.name;
        if (old) { old.qty += qty; old.price = c.price; }
        else list.push({ id: c.id, name, price: c.price, qty, img: p.images[0] || '', ...(p.page_url ? {} : { type: 'produit' }) });
        localStorage.setItem('nidly_cart', JSON.stringify(list));
        try { fbq('track', 'AddToCart', { content_name: name, content_ids: [c.id], content_type: 'product', currency: 'DZD', value: c.price * qty }); } catch (e) { /* pas de pixel */ }
        b.disabled = true; b.textContent = ar() ? 'تمت الإضافة' : 'Ajouté au panier';
        setTimeout(() => { location.href = '/cart.html'; }, 700);
        return;
      } else return;
      draw();
    });
    draw(); redraw.push(draw);
    if (!EDIT) try { fbq('track', 'ViewContent', { content_name: p.name, content_ids: [p.id], content_type: 'product', currency: 'DZD', value: item().price }); } catch (e) { /* pas de pixel */ }
  }

  // ── Diaporama ──
  function slides(el) {
    const s = $$('.nx-slide', el), dots = $$('.nx-dots button', el); let cur = 0, timer = null;
    if (s.length < 2) return;
    const go = (i) => { s[cur].classList.remove('on'); dots[cur]?.classList.remove('on'); cur = (i + s.length) % s.length; s[cur].classList.add('on'); dots[cur]?.classList.add('on'); };
    const play = () => { clearInterval(timer); const n = Number(el.dataset.sec); if (n && !EDIT) timer = setInterval(() => { if (el.isConnected) go(cur + 1); else clearInterval(timer); }, n * 1000); };
    el.nxGo = go;
    dots.forEach((d, i) => d.addEventListener('click', () => { go(i); play(); }));
    let x = 0;
    el.addEventListener('touchstart', e => { x = e.touches[0].clientX; }, { passive: true });
    el.addEventListener('touchend', e => { const d = e.changedTouches[0].clientX - x; if (Math.abs(d) > 40) { go(cur + (d < 0 ? 1 : -1)); play(); } }, { passive: true });
    play();
  }

  // ── Galerie en grand ──
  let box = null, shots = [], at = 0;
  function show(i) {
    at = (i + shots.length) % shots.length;
    const im = shots[at].querySelector('img'), cap = shots[at].querySelector('figcaption');
    box.querySelector('img').src = im.src; box.querySelector('img').alt = im.alt; box.querySelector('p').textContent = cap ? cap.textContent : '';
  }
  function close() { box.hidden = true; document.body.style.overflow = ''; }
  function gallery(el) {
    el.addEventListener('click', ev => {
      const f = ev.target.closest('.nx-shot'); if (!f || EDIT) return;
      if (!box) {
        box = document.createElement('div'); box.className = 'nx-box'; box.setAttribute('role', 'dialog');
        box.innerHTML = '<button type="button" data-b="x" aria-label="Fermer">✕</button><button type="button" data-b="p" aria-label="Photo précédente">‹</button><img alt=""><p></p><button type="button" data-b="n" aria-label="Photo suivante">›</button>';
        document.body.appendChild(box);
        box.addEventListener('click', e => { const b = e.target.dataset.b; if (b === 'p') show(at - 1); else if (b === 'n') show(at + 1); else if (b === 'x' || e.target === box) close(); });
        document.addEventListener('keydown', e => { if (box.hidden) return; if (e.key === 'Escape') close(); if (e.key === 'ArrowLeft') show(at - 1); if (e.key === 'ArrowRight') show(at + 1); });
        let x = 0;
        box.addEventListener('touchstart', e => { x = e.touches[0].clientX; }, { passive: true });
        box.addEventListener('touchend', e => { const d = e.changedTouches[0].clientX - x; if (Math.abs(d) > 40) show(at + (d < 0 ? 1 : -1)); }, { passive: true });
      }
      shots = $$('.nx-shot', el); box.hidden = false; document.body.style.overflow = 'hidden'; show(shots.indexOf(f));
    });
  }

  // ── Compte à rebours : la section disparaît à la fin ──
  function countdown(el) {
    const end = new Date(el.dataset.end).getTime();
    const tick = () => {
      const left = Math.floor((end - Date.now()) / 1000);
      if (!(left > 0)) { if (!EDIT) (el.closest('.nx-s') || el).style.display = 'none'; clearInterval(t); return; }
      const v = { j: Math.floor(left / 86400), h: Math.floor(left / 3600) % 24, m: Math.floor(left / 60) % 60, s: left % 60 };
      for (const k in v) { const b = el.querySelector(`[data-u="${k}"]`); if (b) b.textContent = String(v[k]).padStart(2, '0'); }
    };
    const t = setInterval(tick, 1000); tick();
  }
  function youtube(el) {
    el.addEventListener('click', () => {
      if (EDIT || !/^[\w-]{11}$/.test(el.dataset.yt)) return;
      const f = document.createElement('iframe');
      f.src = `https://www.youtube-nocookie.com/embed/${el.dataset.yt}?autoplay=1&rel=0`; f.allow = 'autoplay; encrypted-media; picture-in-picture'; f.allowFullscreen = true; f.title = 'Vidéo';
      el.replaceWith(f);
    });
  }

  const redraw = [];
  const KINDS = { slides, gallery, products: grid, buy, countdown, youtube };
  function init(r = document) {
    $$('[data-nx]', r).forEach(el => { if (KINDS[el.dataset.nx] && once(el)) KINDS[el.dataset.nx](el); });
    applyLang(r);
  }
  window.nxInit = init;

  // Menu ☰
  const burger = document.querySelector('.nx-burger'), drawer = document.querySelector('.nx-drawer');
  if (burger && drawer) {
    const set = (open) => { drawer.hidden = !open; burger.setAttribute('aria-expanded', String(open)); };
    burger.addEventListener('click', () => set(drawer.hidden));
    drawer.addEventListener('click', e => { if (e.target.closest('a')) set(false); });
  }
  new MutationObserver(() => { applyLang(); redraw.forEach(f => f()); }).observe(root, { attributes: true, attributeFilter: ['lang'] });
  init();
})();
