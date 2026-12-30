/* ── Admin Nidly — fonctions partagées (nav, API, WhatsApp, Yalidine) ───────── */

// Même origine que la page (servie par server.js), sauf si l'admin est ouvert
// depuis un serveur de dev statique (Live Server…) : on vise alors l'API locale.
const API_URL = ((location.hostname === 'localhost' || location.hostname === '127.0.0.1') && ['5500', '5501', '5173', '8080'].includes(location.port))
  ? 'http://localhost:3000' : '';
const token = localStorage.getItem('nidly_admin_token');
if (!token) location.href = 'login.html';

let CONFIG = null;   // /api/config
let SETTINGS = null; // /api/settings

// ── API ───────────────────────────────────────────────────────────────────────
class ApiError extends Error {
  constructor(message, status, data) { super(message); this.status = status; this.data = data; }
}
async function api(path, { method = 'GET', body, raw = false } = {}) {
  const opts = { method, headers: { Authorization: `Bearer ${token}` } };
  if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  let res;
  try { res = await fetch(API_URL + path, opts); }
  catch { throw new ApiError('Erreur réseau — serveur injoignable', 0); }
  if (res.status === 401) { logout(); throw new ApiError('Session expirée', 401); }
  if (raw) return res;
  let data = null;
  try { data = await res.json(); } catch { /* pas de JSON */ }
  if (!res.ok) throw new ApiError(data?.message || `Erreur ${res.status}`, res.status, data);
  return data;
}

function logout() {
  localStorage.removeItem('nidly_admin_token');
  try { sessionStorage.removeItem('nidly_retours'); } catch { /* ignore */ } // liste de clients de la page Colis retournés
  location.href = 'login.html';
}

// ── Navigation ────────────────────────────────────────────────────────────────
// Livraisons et Statistiques sont retirés du menu (déc. 2026, à sa demande) ;
// les pages existent toujours : deliveries.html, stats.html.
const NAV_LINKS = [
  ['recap.html', 'Récap du soir'],
  ['orders.html', 'Commandes'],
  ['colis-arrives.html', 'Colis arrivés'],
  ['retours.html', 'Colis retournés'],
  ['messages.html', 'Messages'],
  ['preparation.html', 'Préparation'],
  ['products.html', 'Produits'],
  ['editeur.html', 'Personnaliser'],
  ['settings.html', 'Réglages'],
  ['admins.html', 'Admins']
];
function renderNav(active) {
  const nav = document.getElementById('adminNav');
  if (!nav) return;
  nav.innerHTML = `
    <div class="nav-brand">Nidly <span>Admin</span></div>
    <div class="nav-links-admin">
      ${NAV_LINKS.map(([href, label]) => `<a href="${href}" class="nav-link${href === active ? ' active' : ''}">${label}${href === 'messages.html' ? '<span class="nav-badge" id="navWaBadge" hidden></span>' : ''}</a>`).join('')}
    </div>
    <div class="nav-right">
      <a href="../index.html" target="_blank" rel="noopener">Voir la boutique ↗</a>
      <button class="nav-logout" type="button" onclick="logout()">Déconnexion</button>
    </div>`;
  refreshWaBadge();
  if (!window.__waBadgeTimer) window.__waBadgeTimer = setInterval(() => { if (!document.hidden) refreshWaBadge(); }, 60000);
}
// Pastille « conversations non lues » sur le lien Messages
async function refreshWaBadge() {
  const b = document.getElementById('navWaBadge');
  if (!b) return;
  try {
    const r = await api('/api/wa/unread');
    b.textContent = r.unread > 99 ? '99+' : String(r.unread || '');
    b.hidden = !r.unread;
  } catch { b.hidden = true; }
}

// ── Utilitaires d'affichage ─────────────────────────────────────────────────
function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function hl(text, term) {
  const e = esc(text);
  if (!term) return e;
  const t = esc(term).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return t ? e.replace(new RegExp(`(${t})`, 'gi'), '<mark>$1</mark>') : e;
}
function fmtNum(n) { return Math.round(Number(n) || 0).toLocaleString('fr-FR'); }
function fmtDA(n) { return `${fmtNum(n)} DA`; }
function parseAnyDate(v) {
  if (!v) return null;
  const s = String(v).trim();
  // format Yalidine "2025-01-05 10:22:33" = heure d'Algérie
  const d = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(s) ? new Date(s.replace(' ', 'T') + '+01:00') : new Date(s);
  return isNaN(d) ? null : d;
}
function fmtDate(v) {
  const d = parseAnyDate(v);
  return d ? d.toLocaleDateString('fr-FR', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';
}
function fmtDateTime(v) {
  const d = parseAnyDate(v);
  return d ? d.toLocaleString('fr-FR', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';
}
function timeAgo(v) {
  const d = parseAnyDate(v);
  if (!d) return '—';
  const s = Math.round((Date.now() - d.getTime()) / 1000);
  if (s < 60) return "à l'instant";
  if (s < 3600) return `il y a ${Math.round(s / 60)} min`;
  if (s < 86400) return `il y a ${Math.round(s / 3600)} h`;
  return `il y a ${Math.round(s / 86400)} j`;
}
function shortId(id) { return String(id || '').slice(0, 8).toUpperCase(); }
function normTxt(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}
const frCollator = new Intl.Collator('fr', { sensitivity: 'base', numeric: true });
function sortByName(list, key = 'name') {
  return [...(list || [])].sort((a, b) => frCollator.compare(String(a?.[key] || ''), String(b?.[key] || '')));
}

// ── Toast ─────────────────────────────────────────────────────────────────────
let toastTimer = null;
function showToast(msg, duration = 2800) {
  let t = document.getElementById('toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; t.className = 'toast'; document.body.appendChild(t); }
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), duration);
}

// ── Copier ────────────────────────────────────────────────────────────────────
function copyText(text, btn) {
  const done = () => {
    if (btn) {
      const orig = btn.innerHTML;
      btn.textContent = '✓ Copié';
      btn.classList.add('copied');
      setTimeout(() => { btn.innerHTML = orig; btn.classList.remove('copied'); }, 1600);
    }
    showToast('Copié !');
  };
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(String(text)).then(done).catch(() => fallbackCopy(text) && done());
  } else if (fallbackCopy(text)) done();
}
function fallbackCopy(text) {
  const ta = document.createElement('textarea');
  ta.value = String(text);
  ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { /* ignore */ }
  ta.remove();
  return ok;
}

// ── Photos ────────────────────────────────────────────────────────────────────
// Réduit la photo sur l'appareil avant l'envoi (plus rapide avec une petite connexion),
// puis l'envoie. Renvoie son adresse.
async function shrinkPhoto(file) {
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    if (k === 1 && file.size < 600000) return file;
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    const g = c.getContext('2d'), png = file.type === 'image/png';
    if (!png) { g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); }
    g.drawImage(bmp, 0, 0, c.width, c.height);
    const out = await new Promise(r => c.toBlob(r, png ? 'image/png' : 'image/jpeg', .86));
    return out && out.size < file.size ? out : file;
  } catch { return file; }
}
async function uploadPhoto(file) {
  const fd = new FormData();
  fd.append('photo', await shrinkPhoto(file), 'photo.jpg');
  let res;
  try { res = await fetch(API_URL + '/api/admin/products/photo', { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: fd }); }
  catch { throw new ApiError('Photo non envoyée : vérifie ta connexion', 0); }
  if (res.status === 401) { logout(); throw new ApiError('Session expirée', 401); }
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(d.message || 'Photo non envoyée', res.status, d);
  return d.url;
}

// ── Overlays / dialogues ──────────────────────────────────────────────────────
function openOverlay(id) { document.getElementById(id)?.classList.add('active'); }
function closeOverlay(id) { document.getElementById(id)?.classList.remove('active'); }
document.addEventListener('click', e => {
  if (e.target.classList?.contains('overlay') && !e.target.dataset.locked) e.target.classList.remove('active');
});
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  closeWaMenu();
  const open = [...document.querySelectorAll('.overlay.active')].pop();
  if (open && !open.dataset.locked) open.classList.remove('active');
});

function confirmDialog({ title = 'Confirmer ?', text = '', okLabel = 'Confirmer', danger = false } = {}) {
  return new Promise(resolve => {
    let ov = document.getElementById('confirmDlg');
    if (!ov) {
      ov = document.createElement('div');
      ov.id = 'confirmDlg';
      ov.className = 'overlay';
      ov.innerHTML = `<div class="dialog"><h3></h3><p class="desc"></p>
        <div class="dialog-btns"><button class="btn btn-ghost" data-r="0">Annuler</button><button class="btn" data-r="1"></button></div></div>`;
      document.body.appendChild(ov);
    }
    ov.querySelector('h3').textContent = title;
    ov.querySelector('.desc').textContent = text;
    const ok = ov.querySelector('[data-r="1"]');
    ok.textContent = okLabel;
    ok.className = `btn ${danger ? 'btn-danger' : 'btn-primary'}`;
    const finish = (v) => { ov.classList.remove('active'); ov.onclick = null; resolve(v); };
    ov.onclick = (e) => {
      if (e.target === ov) return finish(false);
      const b = e.target.closest('[data-r]');
      if (b) finish(b.dataset.r === '1');
    };
    ov.classList.add('active');
    ok.focus();
  });
}

// ── Synchro Yalidine par petits paquets ──────────────────────────────────────
// Un seul gros appel pouvait dépasser le temps limite de l'hébergeur : la synchro
// échouait et les colis gardaient un vieux statut. On envoie 40 colis à la fois.
async function syncYalidineInChunks(orderIds, onProgress) {
  const ids = [...new Set((orderIds || []).map(String))];
  const total = { checked: 0, updated: 0, changes: [], not_found: [], errors: [], duration_ms: 0 };
  for (let i = 0; i < ids.length; i += 40) {
    onProgress?.(Math.min(i + 40, ids.length), ids.length);
    const r = await api('/api/yalidine/sync', { method: 'POST', body: { order_ids: ids.slice(i, i + 40) } });
    total.checked += r.checked || 0; total.updated += r.updated || 0; total.duration_ms += r.duration_ms || 0;
    total.changes.push(...(r.changes || [])); total.not_found.push(...(r.not_found || [])); total.errors.push(...(r.errors || []));
  }
  return total;
}

// ── Statuts ───────────────────────────────────────────────────────────────────
const STATUS_META = {
  pending:   { label: 'En attente', color: '#FFB74D' },
  confirmed: { label: 'Confirmée',  color: '#81C784' },
  shipped:   { label: 'Expédiée',   color: '#64B5F6' },
  delivered: { label: 'Livrée',     color: '#7CB342' },
  returned:  { label: 'Retournée',  color: '#EC407A' },
  cancelled: { label: 'Annulée',    color: '#BDBDBD' }
};
function statusLabel(s) { return STATUS_META[s]?.label || s || '—'; }
function paymentBadge(o) {
  if (o?.payment_method === 'baridimob_paid') return '<span class="badge badge-paid" title="Paiement BaridiMob reçu : colis Yalidine à 0 DA">✅ Payé BaridiMob</span>';
  if (o?.payment_method === 'baridimob') return '<span class="badge badge-baridimob" title="Le client souhaite payer avec BaridiMob (pas encore marqué payé)">💳 BaridiMob</span>';
  return '';
}
function statusBadge(s) { return `<span class="badge badge-${esc(s || 'pending')}">${esc(statusLabel(s))}</span>`; }

const YAL_GROUPS = {
  preparation: { label: 'En préparation', icon: '🗂', color: '#4527A0' },
  transit:     { label: 'En transit',     icon: '🚛', color: '#0D47A1' },
  delivery:    { label: 'En livraison',   icon: '🛵', color: '#E65100' },
  problem:     { label: 'À surveiller',   icon: '⚠️', color: '#C62828' },
  delivered:   { label: 'Livrés',         icon: '✅', color: '#1B5E20' },
  returned:    { label: 'Retours',        icon: '↩️', color: '#AD1457' },
  unknown:     { label: 'Inconnu',        icon: '•',  color: '#546E7A' }
};
function yalGroup(status) {
  const s = normTxt(status);
  if (!s || s === 'introuvable chez yalidine') return 'unknown';
  if (s === 'livre') return 'delivered';
  if (s.startsWith('retour') || s.includes('echec livraison') || s.includes('echange echoue')) return 'returned';
  if (['en preparation', 'pas encore expedie', 'pas encore ramasse', 'pret a expedier', 'a verifier'].includes(s)) return 'preparation';
  if (['sorti en livraison', 'pret pour livreur', 'en attente du client'].includes(s)) return 'delivery';
  if (['tentative echouee', 'en alerte', 'bloque', 'en attente'].includes(s)) return 'problem';
  return 'transit';
}
function yalPill(status) {
  const g = yalGroup(status);
  return `<span class="yal-pill yal-${g}" title="${esc(YAL_GROUPS[g].label)}">${esc(status || 'Statut inconnu')}</span>`;
}
const PAYMENT_LABELS = {
  'not-ready': 'Pas encore encaissé', 'not_ready': 'Pas encore encaissé',
  'ready': 'Encaissé — prêt à être versé', 'receivable': 'À recevoir',
  'payed': 'Versé ✅', 'paid': 'Versé ✅'
};
function paymentLabel(p) { return p ? (PAYMENT_LABELS[p] || p) : '—'; }

// ── Config serveur / bannières ───────────────────────────────────────────────
async function loadConfig() {
  try { CONFIG = await api('/api/config'); }
  catch { CONFIG = null; }
  return CONFIG;
}
function renderConfigBanners(containerId) {
  const el = document.getElementById(containerId);
  if (!el || !CONFIG) return;
  const parts = [];
  if (!CONFIG.yalidine_configured) {
    parts.push(`<div class="banner banner-warn">⚠️ Yalidine n'est pas configuré sur le serveur (variables <code>YALIDINE_API_ID</code> / <code>YALIDINE_API_TOKEN</code>). L'envoi et le suivi des colis sont désactivés.</div>`);
  }
  if (CONFIG.database && CONFIG.schema && (CONFIG.schema.ordersColumnsOk === false || CONFIG.schema.settingsTableOk === false)) {
    parts.push(`<div class="banner banner-warn">🛠 Il manque la mise à jour de la base : ouvre Supabase → <b>SQL Editor</b> et exécute le fichier <code>supabase-migration-yalidine.sql</code> (une seule fois). Sans ça, l'historique des colis, le statut « Retournée » et les réglages ne sont pas sauvegardés.</div>`);
  }
  el.innerHTML = parts.join('');
}

// ── Réglages ──────────────────────────────────────────────────────────────────
const DEFAULT_SETTINGS_CLIENT = {
  shop_name: 'Nidly', admin_whatsapp: '213551901977', tracking_url: '', baridimob_info: '',
  wa_templates: {
    confirm: "Bonjour {prenom} 👋\nC'est {boutique}. Nous avons bien reçu votre commande :\n{articles}\nTotal : {total} DA ({livraison}{bureau_txt}).\nPouvez-vous nous confirmer la commande ? Merci 🙏\n{infos_baridimob}",
    reminder: "Bonjour {prenom} 👋\nPetit rappel de {boutique} : votre commande ({articles_ligne}, total {total} DA) attend encore votre confirmation.\nPouvez-vous nous répondre pour qu'on puisse l'expédier ? Merci 🙏",
    shipped: "Bonjour {prenom}, votre commande {boutique} a été expédiée avec Yalidine 📦\nNuméro de suivi : {tracking}\n{lien_suivi}\nLe livreur vous appellera avant la livraison. Merci !",
    delivery: "Bonjour {prenom}, votre colis {boutique} ({tracking}) est en cours de livraison 🚚\nMerci de garder votre téléphone allumé pour l'appel du livreur Yalidine. Montant à payer : {montant_a_payer} DA.",
    stopdesk: "Bonjour {prenom}, votre colis {boutique} ({tracking}) est arrivé au bureau Yalidine {bureau} 📍\nVous pouvez venir le récupérer avec votre pièce d'identité. Montant à payer : {montant_a_payer} DA.",
    no_answer: "Bonjour {prenom}, le livreur Yalidine a essayé de vous joindre pour votre commande {boutique} sans succès 📞\nQuand êtes-vous disponible pour la réception ? Merci de nous répondre ici 🙏",
    custom: 'Bonjour {prenom}, '
  },
  sms_templates: {
    confirm: "Bonjour {prenom}, ici {boutique}. Nous avons bien enregistré votre commande ({articles_ligne}), total {total} DA. Merci de la confirmer en répondant à ce SMS. {infos_baridimob}",
    reminder: "Bonjour {prenom}, petit rappel de {boutique} : votre commande ({articles_ligne}, {total} DA) attend encore votre confirmation. Merci de répondre à ce SMS.",
    arrived: "Bonjour, j'espère que vous allez bien. Votre commande des boîtes de rangement est arrivée au niveau du bureau : {bureau}.",
    returned: "Bonjour {client}, c'est {boutique}. Votre commande ({articles_ligne}) nous est revenue : {raison}. La voulez-vous toujours ? Si oui, répondez OUI et on vous la renvoie."
  },
  parcel_defaults: { weight: 0.5, length: 20, width: 15, height: 10, do_insurance: true, freeshipping: false },
  calculator: {
    mini: { XL: 1, L: 2, M: 3 }, standard: { XL: 2, L: 4, M: 5 }, mega: { XL: 4, L: 8, M: 10 },
    carton: { XL: 21, L: 36, M: 48 }, exclude_test_name: 'zineddine yessad'
  }
};
async function loadSettings(force = false) {
  if (SETTINGS && !force) return SETTINGS;
  try {
    const r = await api('/api/settings');
    SETTINGS = r.settings;
    try { localStorage.setItem('nidly_admin_settings', JSON.stringify(SETTINGS)); } catch { /* ignore */ }
  } catch {
    try { SETTINGS = JSON.parse(localStorage.getItem('nidly_admin_settings') || 'null'); } catch { SETTINGS = null; }
    SETTINGS = SETTINGS || DEFAULT_SETTINGS_CLIENT;
  }
  return SETTINGS;
}

// ── Données Yalidine de référence (triées A→Z, mises en cache) ─────────────
const REF = { wilayas: null, communes: {}, centers: {}, fees: {} };
async function refFetch(path) {
  const res = await fetch(API_URL + path);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.message || `Erreur ${res.status}`);
  return data;
}
async function getWilayasRef() {
  if (!REF.wilayas) {
    const d = await refFetch('/api/yalidine/wilayas');
    REF.wilayas = sortByName((d?.data || []).filter(w => w.is_deliverable));
  }
  return REF.wilayas;
}
async function getCommunesRef(wilayaId) {
  if (!REF.communes[wilayaId]) {
    const d = await refFetch(`/api/yalidine/communes/${wilayaId}`);
    REF.communes[wilayaId] = sortByName((d?.data || []).filter(c => c.is_deliverable));
  }
  return REF.communes[wilayaId];
}
async function getCentersRef(wilayaId) {
  if (!REF.centers[wilayaId]) {
    const d = await refFetch(`/api/yalidine/centers?wilaya_id=${wilayaId}`);
    REF.centers[wilayaId] = sortByName(d?.data || []);
  }
  return REF.centers[wilayaId];
}
async function getFeesRef(wilayaId) {
  if (!REF.fees[wilayaId]) {
    const d = await refFetch(`/api/yalidine/fees?to_wilaya_id=${wilayaId}`);
    REF.fees[wilayaId] = d?.per_commune || {};
  }
  return REF.fees[wilayaId];
}
function feeFor(fees, communeId, type) {
  const e = fees?.[String(communeId)];
  if (!e) return null;
  return type === 'maison'
    ? (e.express_home || e.economic_home || null)
    : (e.express_desk || e.economic_desk || null);
}

// ── WhatsApp ──────────────────────────────────────────────────────────────────
const WA_ICON = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M17.47 14.38c-.3-.15-1.76-.87-2.03-.97-.27-.1-.47-.15-.67.15-.2.3-.77.97-.94 1.16-.17.2-.35.22-.64.08-.3-.15-1.26-.46-2.39-1.48-.88-.79-1.48-1.76-1.65-2.06-.17-.3-.02-.46.13-.6.13-.14.3-.35.45-.52.15-.18.2-.3.3-.5.1-.2.05-.37-.03-.52-.07-.15-.67-1.61-.92-2.2-.24-.58-.49-.5-.67-.51h-.57c-.2 0-.52.07-.79.37-.27.3-1.04 1.02-1.04 2.48s1.07 2.88 1.21 3.07c.15.2 2.1 3.2 5.08 4.49.71.31 1.26.49 1.7.63.71.22 1.36.19 1.87.12.57-.09 1.76-.72 2-1.41.25-.7.25-1.29.18-1.41-.08-.13-.28-.2-.57-.35M12.05 21.8h-.01a9.87 9.87 0 0 1-5.03-1.38l-.36-.21-3.74.98 1-3.65-.24-.37a9.86 9.86 0 0 1-1.51-5.26c0-5.45 4.44-9.88 9.89-9.88 2.64 0 5.12 1.03 6.99 2.9a9.82 9.82 0 0 1 2.89 6.99c0 5.45-4.44 9.88-9.88 9.88m8.41-18.3A11.82 11.82 0 0 0 12.05 0C5.5 0 .16 5.34.16 11.89c0 2.1.55 4.14 1.59 5.95L.06 24l6.3-1.65a11.88 11.88 0 0 0 5.68 1.45h.01c6.55 0 11.89-5.34 11.89-11.89 0-3.18-1.24-6.17-3.48-8.41"/></svg>';

function toWaNumber(phone) {
  let d = String(phone || '').replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('0') && d.length === 10) d = '213' + d.slice(1);
  else if (d.length === 9 && /^[5-7]/.test(d)) d = '213' + d;
  return d.length >= 11 ? d : '';
}
function waUrl(phone, text) {
  const n = toWaNumber(phone);
  if (!n) return null;
  return `https://wa.me/${n}${text ? `?text=${encodeURIComponent(text)}` : ''}`;
}
function openWa(phone, text) {
  const url = waUrl(phone, text);
  if (!url) { showToast('⚠️ Numéro WhatsApp invalide'); return false; }
  window.open(url, '_blank', 'noopener');
  return true;
}
// ── Lots : comptage Mini / Standard / Méga / Perso ──────────────────────────
// Lot perso du site : prix des boîtes donné à la confirmation (0 DA en attendant).
function isPricePending(item) { return /lot\s*perso/i.test(String(item?.name || '')) && !(Number(item?.price) > 0); }
function orderHasPendingPrice(o) { return (o?.items || []).some(isPricePending); }
// « Lot Perso 4-10-16 (XL-L-M) » → { XL: 4, L: 10, M: 16 }
function persoComposition(name) {
  const m = String(name || '').match(/(\d{1,3})\s*-\s*(\d{1,3})\s*-\s*(\d{1,3})/);
  return m ? { XL: +m[1], L: +m[2], M: +m[3] } : null;
}
// Règles : les lots « rangement » comptent dans Standard / Mini ; une composition XL-L-M = lot perso.
// « Boîte à épices — Mini » ou « Mini poubelle » (produits ajoutés dans l'admin) ne sont pas des Lots Mini.
function lotType(name) {
  const d = normTxt(name);
  if (/ — /.test(name) && !/^(lot|foodbox)/.test(d)) return 'autre';
  if (d.includes('perso') || persoComposition(name)) return 'perso';
  if (!/\blots?\b/.test(d) && !/^(mini|standard|mega)( rangement)?( ?x ?\d+)?$/.test(d)) return 'autre';
  if (d.includes('mega')) return 'mega';
  if (d.includes('standard')) return 'standard';
  if (d.includes('mini')) return 'mini';
  return 'autre';
}
// Compte les lots de plusieurs commandes. Un Lot Mini ×2 compte comme un Standard.
// cfg = Réglages > calculateur (compositions et boîtes par carton).
function countLots(orders, cfg) {
  const r = { mini: 0, standard: 0, mega: 0, perso: [], autre: [], units: { XL: 0, L: 0, M: 0 } };
  const addUnits = (c, n) => { for (const k of ['XL', 'L', 'M']) r.units[k] += (Number(c?.[k]) || 0) * n; };
  for (const o of orders) {
    for (const it of o.items || []) {
      const qty = Math.max(1, Number(it.qty) || 1);
      const type = lotType(it.name);
      if (type === 'mini') {
        const std = Math.floor(qty / 2), mini = qty % 2;
        r.standard += std; r.mini += mini;
        addUnits(cfg.standard, std); addUnits(cfg.mini, mini);
      } else if (type === 'standard' || type === 'mega') {
        r[type] += qty; addUnits(cfg[type], qty);
      } else if (type === 'perso') {
        const comp = persoComposition(it.name);
        r.perso.push({ order: o, name: it.name, qty, comp, pending: isPricePending(it) });
        if (comp) addUnits(comp, qty);
      } else {
        r.autre.push({ order: o, name: it.name, qty });
      }
    }
  }
  return r;
}

function orderVars(o, s = SETTINGS || DEFAULT_SETTINGS_CLIENT) {
  const c = o.customer || {};
  const name = String(c.name || '').trim();
  const isDesk = o.shipping_type !== 'maison';
  const bureau = o.stopdesk_name || o.yalidine_info?.stopdesk_name || '';
  const tracking = o.yalidine_tracking || '';
  const items = (o.items || []).map(i => `- ${i.name} x${i.qty}`).join('\n');
  const subtotal = (o.items || []).reduce((t, i) => t + (Number(i.price) || 0) * (Number(i.qty) || 0), 0);
  const trackLink = tracking && s.tracking_url ? s.tracking_url.replace(/\{tracking\}/g, tracking) : '';
  return {
    prenom: name.split(/\s+/)[0] || '', nom: name, client: name,
    boutique: s.shop_name || 'Nidly',
    articles: items,
    articles_ligne: (o.items || []).map(i => `${i.name} x${i.qty}`).join(', '),
    total: fmtNum(o.total_amount ?? subtotal + (o.shipping_price || 0)),
    sous_total: fmtNum(subtotal),
    frais: fmtNum(o.shipping_price || 0),
    livraison: isDesk ? 'stop desk' : 'livraison à domicile',
    livraison_ligne: isDesk ? `stop desk${bureau ? ` (${bureau})` : ''}` : `livraison à domicile${o.commune_name ? ` (${o.commune_name})` : ''}`,
    bureau, bureau_txt: isDesk && bureau ? ` — bureau ${bureau}` : '',
    wilaya: o.wilaya_name || '', commune: o.commune_name || '',
    adresse: c.address || '',
    tracking, lien_suivi: trackLink ? `Suivi : ${trackLink}` : '',
    commande: shortId(o.id), statut: o.yalidine_status || statusLabel(o.status),
    paiement: o.payment_method === 'baridimob_paid' ? 'payé par BaridiMob' : o.payment_method === 'baridimob' ? 'BaridiMob' : 'paiement à la livraison',
    montant_a_payer: o.payment_method === 'baridimob_paid' ? '0' : fmtNum(o.total_amount ?? subtotal + (o.shipping_price || 0)),
    infos_baridimob: o.payment_method === 'baridimob' ? String(s.baridimob_info || '').trim() : ''
  };
}
function fillTemplate(tpl, vars) {
  return String(tpl || '')
    .replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined ? vars[k] : m))
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
function orderRecap(o) {
  const c = o.customer || {};
  const isDesk = o.shipping_type !== 'maison';
  const lines = [
    `🧾 Commande #${shortId(o.id)} — ${fmtDateTime(o.createdAt)}`,
    `👤 ${c.name || '—'} — ${c.phone || '—'}`,
    `📍 ${o.wilaya_name || '—'} / ${o.commune_name || '—'} — ${isDesk ? 'Stop desk' + (o.stopdesk_name ? ' : ' + o.stopdesk_name : '') : 'À domicile'}`,
    !isDesk && c.address ? `🏠 ${c.address}` : null,
    '🛍 Articles :',
    ...(o.items || []).map(i => `- ${i.name} x${i.qty} = ${fmtDA((i.price || 0) * (i.qty || 0))}`),
    `💰 Total : ${fmtDA(o.total_amount)} (dont livraison ${fmtDA(o.shipping_price)})`,
    o.payment_method === 'baridimob' ? '💳 Le client souhaite payer avec BaridiMob' : null,
    o.payment_method === 'baridimob_paid' ? '✅ Payé par BaridiMob (rien à encaisser)' : null,
    o.yalidine_tracking ? `📦 ${o.yalidine_tracking} — ${o.yalidine_status || ''}` : null,
    o.notes ? `📝 ${o.notes}` : null,
    `Statut : ${statusLabel(o.status)}`
  ];
  return lines.filter(Boolean).join('\n');
}

// ── WhatsApp Cloud API (envoi direct depuis le serveur) ──────────────────────
let WA_API = null; // /api/wa/config
async function loadWaApi(force = false) {
  if (WA_API && !force) return WA_API;
  try { WA_API = await api('/api/wa/config'); }
  catch { WA_API = { configured: false }; }
  return WA_API;
}
loadWaApi(); // état de l'API WhatsApp (menus « envoi direct »)
const WA_KIND_LABELS = {
  confirm: '✅ Demande de confirmation', reminder: '🔔 Rappel de confirmation', shipped: '📦 Colis expédié', delivery: '🛵 En cours de livraison',
  stopdesk: '📍 Arrivé au bureau', no_answer: '📞 Client injoignable', custom: '✍️ Message libre'
};
function waTemplateFor(kind) { const t = WA_API?.config?.templates?.[kind]; return t?.name ? t : null; }
// Envoi direct d'un message à la cliente via l'API (après confirmation)
async function sendOrderWa(order, kind, { ask = true } = {}) {
  const s = SETTINGS || DEFAULT_SETTINGS_CLIENT;
  const phone = order.customer?.phone || '';
  if (!toWaNumber(phone)) { showToast('⚠️ Numéro WhatsApp invalide'); return null; }
  if (ask) {
    const text = fillTemplate(s.wa_templates?.[kind] ?? DEFAULT_SETTINGS_CLIENT.wa_templates[kind], orderVars(order, s));
    const tpl = waTemplateFor(kind);
    const ok = await confirmDialog({
      title: `Envoyer sur WhatsApp à ${order.customer?.name || phone} ?`,
      text: `${WA_KIND_LABELS[kind] || kind} · ${phone}\n\n` +
        `Si la cliente vous a écrit dans les dernières 24 h, ce texte part tel quel :\n\n${text}\n\n` +
        (tpl ? `Sinon, c'est le modèle Meta « ${tpl.name} » qui est envoyé.` : '⚠️ Aucun modèle Meta configuré pour ce message : il ne partira que si la fenêtre de 24 h est ouverte.'),
      okLabel: '📤 Envoyer'
    });
    if (!ok) return null;
  }
  try {
    const r = await api(`/api/wa/orders/${encodeURIComponent(order.id)}/send`, { method: 'POST', body: { kind } });
    showToast(r.mode === 'template' ? `✅ Modèle WhatsApp envoyé à ${order.customer?.name || phone}` : `✅ Message WhatsApp envoyé à ${order.customer?.name || phone}`);
    document.dispatchEvent(new CustomEvent('wa-sent', { detail: { orderIds: [String(order.id)] } }));
    return r;
  } catch (err) { showToast('❌ ' + err.message, 6000); return null; }
}
function openInbox(phone) {
  const n = toWaNumber(phone);
  if (!n) { showToast('⚠️ Numéro WhatsApp invalide'); return; }
  location.href = `messages.html?wa=${n}`;
}

let waMenuOrder = null;
function closeWaMenu() { document.getElementById('waMenu')?.classList.remove('open'); waMenuOrder = null; }
document.addEventListener('click', e => {
  const m = document.getElementById('waMenu');
  if (m && m.classList.contains('open') && !m.contains(e.target) && !e.target.closest('[data-action="wa-menu"]')) closeWaMenu();
});
window.addEventListener('resize', closeWaMenu);

function openWaMenu(anchor, order) {
  let menu = document.getElementById('waMenu');
  if (!menu) {
    menu = document.createElement('div');
    menu.id = 'waMenu';
    menu.className = 'wa-menu';
    document.body.appendChild(menu);
    menu.addEventListener('click', e => {
      const b = e.target.closest('button[data-wa]');
      if (!b || !waMenuOrder) return;
      handleWaChoice(b.dataset.wa, waMenuOrder);
      closeWaMenu();
    });
  }
  if (menu.classList.contains('open') && waMenuOrder?.id === order.id) { closeWaMenu(); return; }
  waMenuOrder = order;
  const has = !!order.yalidine_tracking;
  const isDesk = order.shipping_type !== 'maison';
  const phone = order.customer?.phone || '';
  menu.innerHTML = `
    <div class="wa-head">WhatsApp · ${esc(order.customer?.name || '')} · ${esc(phone)}</div>
    ${WA_API?.configured ? `
    <div class="wa-sub">⚡ Envoi direct (API WhatsApp)</div>
    <button data-wa="inbox">💬 Ouvrir dans Messages</button>
    <button data-wa="api:confirm">⚡ Envoyer la confirmation</button>
    <button data-wa="api:reminder">⚡ Envoyer un rappel de confirmation</button>
    ${has ? '<button data-wa="api:shipped">⚡ Envoyer : colis expédié</button>' : ''}
    ${has && isDesk ? '<button data-wa="api:stopdesk">⚡ Envoyer : arrivé au bureau</button>' : ''}
    ${has ? '<button data-wa="api:no_answer">⚡ Envoyer : client injoignable</button>' : ''}
    <hr><div class="wa-sub">Ouvrir WhatsApp (wa.me)</div>` : ''}
    <button data-wa="open">💬 Ouvrir la discussion</button>
    <button data-wa="confirm">✅ Demander la confirmation</button>
    <button data-wa="reminder">🔔 Rappel de confirmation</button>
    ${has ? '<button data-wa="shipped">📦 Colis expédié + n° de suivi</button>' : ''}
    ${has ? '<button data-wa="delivery">🛵 En cours de livraison</button>' : ''}
    ${has && isDesk ? '<button data-wa="stopdesk">📍 Arrivé au bureau Yalidine</button>' : ''}
    <button data-wa="no_answer">📞 Client injoignable</button>
    <button data-wa="custom">✍️ Message libre</button>
    <hr>
    <button data-wa="recap_me">📨 Envoyer le récap sur MON WhatsApp</button>
    <button data-wa="recap_copy">📋 Copier le récap</button>`;
  menu.classList.add('open');
  const r = anchor.getBoundingClientRect();
  const w = menu.offsetWidth || 260;
  const h = menu.offsetHeight || 300;
  let top = r.bottom + window.scrollY + 6;
  if (r.bottom + h + 10 > window.innerHeight) top = r.top + window.scrollY - h - 6;
  menu.style.top = `${Math.max(window.scrollY + 8, top)}px`;
  menu.style.left = `${Math.max(8, Math.min(r.left + window.scrollX, window.scrollX + window.innerWidth - w - 10))}px`;
}

function handleWaChoice(choice, order) {
  const s = SETTINGS || DEFAULT_SETTINGS_CLIENT;
  const phone = order.customer?.phone;
  if (choice.startsWith('api:')) return sendOrderWa(order, choice.slice(4));
  if (choice === 'inbox') return openInbox(phone);
  if (choice === 'open') return openWa(phone, '');
  if (choice === 'recap_copy') return copyText(orderRecap(order));
  if (choice === 'recap_me') {
    if (!s.admin_whatsapp) { showToast('⚠️ Ajoute ton numéro WhatsApp dans Réglages'); return; }
    return openWa(s.admin_whatsapp, orderRecap(order));
  }
  const tpl = s.wa_templates?.[choice] ?? DEFAULT_SETTINGS_CLIENT.wa_templates[choice];
  openWa(phone, fillTemplate(tpl, orderVars(order, s)));
}

// ── Bordereaux (PDF) ──────────────────────────────────────────────────────────
// Passe par le proxy backend pour forcer un vrai téléchargement (le PDF est chez Yalidine).
async function downloadLabel(labelUrl, filename = 'bordereau.pdf') {
  if (!labelUrl) return;
  try {
    const res = await api(`/api/yalidine/label-proxy?url=${encodeURIComponent(labelUrl)}&filename=${encodeURIComponent(filename)}`, { raw: true });
    if (!res.ok) throw new Error('proxy');
    const blob = await res.blob();
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 8000);
  } catch {
    window.open(labelUrl, '_blank', 'noopener');
  }
}

// ── Fiche colis Yalidine (détails + historique) ──────────────────────────────
const PARCEL_FIELDS = [
  ['last_status', 'Dernier statut'], ['date_last_status', 'Date du statut', 'date'],
  ['current_center_name', 'Centre actuel'], ['current_wilaya_name', 'Wilaya actuelle'], ['current_commune_name', 'Commune actuelle'],
  ['to_wilaya_name', 'Destination (wilaya)'], ['to_commune_name', 'Destination (commune)'],
  ['is_stopdesk', 'Stop desk', 'bool'], ['stopdesk_name', 'Bureau'],
  ['firstname', 'Prénom'], ['familyname', 'Nom'], ['contact_phone', 'Téléphone'], ['address', 'Adresse'],
  ['product_list', 'Produits'], ['price', 'Prix articles', 'da'], ['delivery_fee', 'Frais de livraison', 'da'],
  ['freeshipping', 'Livraison gratuite', 'bool'], ['declared_value', 'Valeur déclarée', 'da'], ['do_insurance', 'Assurance', 'bool'],
  ['payment_status', 'Paiement', 'pay'], ['weight', 'Poids (kg)'],
  ['date_creation', 'Créé le', 'date'], ['date_expedition', 'Expédié le', 'date'], ['import_id', 'Import ID']
];
function fmtParcelVal(v, type) {
  if (v === null || v === undefined || v === '') return '—';
  if (type === 'date') return fmtDateTime(v);
  if (type === 'bool') return (v === true || v === 1 || v === '1' || v === 'true') ? 'Oui' : 'Non';
  if (type === 'da') return fmtDA(v);
  if (type === 'pay') return paymentLabel(v);
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}
function ensureParcelOverlay() {
  let ov = document.getElementById('parcelOverlay');
  if (ov) return ov;
  ov = document.createElement('div');
  ov.id = 'parcelOverlay';
  ov.className = 'overlay';
  ov.innerHTML = `<div class="dialog xwide"><div id="parcelBody"></div>
    <div class="dialog-btns"><button class="btn btn-ghost" onclick="closeOverlay('parcelOverlay')">Fermer</button></div></div>`;
  document.body.appendChild(ov);
  return ov;
}
async function openParcelDetails(orderId, { onUpdated } = {}) {
  ensureParcelOverlay();
  const body = document.getElementById('parcelBody');
  body.innerHTML = '<div class="loading"><div class="spinner"></div> Lecture du colis chez Yalidine…</div>';
  openOverlay('parcelOverlay');
  let data, warning = '';
  try {
    data = await api(`/api/orders/${encodeURIComponent(orderId)}/yalidine/status`);
    if (onUpdated && data.order) onUpdated(data.order);
  } catch (err) {
    warning = err.message;
    try {
      const o = await api(`/api/orders/${encodeURIComponent(orderId)}`);
      data = { tracking: o.yalidine_tracking, last_status: o.yalidine_status, parcel: o.yalidine_data, history: o.yalidine_history || [], order: o };
    } catch { body.innerHTML = `<div class="banner banner-warn">❌ ${esc(err.message)}</div>`; return; }
  }
  const p = data.parcel || {};
  const o = data.order || {};
  const history = Array.isArray(data.history) ? data.history : [];
  const timeline = history.length
    ? `<ul class="timeline">${history.map(h => `
        <li><div class="t-status">${esc(h.status || '—')}</div>
          <div class="t-date">${esc(fmtDateTime(h.date_status))}</div>
          ${(h.center_name || h.commune_name || h.wilaya_name) ? `<div class="t-place">📍 ${esc([h.center_name, h.commune_name, h.wilaya_name].filter(Boolean).join(' · '))}</div>` : ''}
          ${h.reason ? `<div class="t-reason">Motif : ${esc(h.reason)}</div>` : ''}
        </li>`).join('')}</ul>`
    : '<p class="desc">Pas d\'historique disponible.</p>';
  body.innerHTML = `
    <h3>📦 ${esc(data.tracking || o.yalidine_tracking || '')} ${yalPill(data.last_status || p.last_status)}</h3>
    <p class="desc">Commande #${esc(shortId(orderId))} — ${esc(o.customer?.name || '')} · ${esc(o.customer?.phone || '')}</p>
    ${warning ? `<div class="banner banner-warn">⚠️ Lecture en direct impossible (${esc(warning)}) — affichage de la dernière copie enregistrée.</div>` : ''}
    ${Object.keys(p).length ? `<div class="detail-grid">${PARCEL_FIELDS.filter(([k]) => p[k] !== undefined).map(([k, label, type]) =>
      `<div class="detail-row"><span class="drk">${esc(label)}</span><span class="drv">${esc(fmtParcelVal(p[k], type))}</span></div>`).join('')}</div>` : ''}
    <div class="section-title">Historique du colis</div>
    ${timeline}
    ${Object.keys(p).length ? `<details class="raw"><summary>Toutes les données brutes Yalidine</summary>
      <div class="detail-grid" style="margin-top:.5rem;">${Object.keys(p).map(k =>
        `<div class="detail-row"><span class="drk">${esc(k)}</span><span class="drv">${esc(fmtParcelVal(p[k]))}</span></div>`).join('')}</div></details>` : ''}
    <div class="dialog-btns" style="justify-content:flex-start;">
      ${p.label || o.yalidine_label ? `<button class="btn btn-ghost btn-sm" id="pdLabel">🖨 Bordereau</button>` : ''}
      <button class="btn btn-ghost btn-sm" id="pdCopy">📋 Copier tracking</button>
    </div>`;
  const lbl = document.getElementById('pdLabel');
  if (lbl) lbl.onclick = () => downloadLabel(p.label || o.yalidine_label, `bordereau-${data.tracking}.pdf`);
  document.getElementById('pdCopy').onclick = (e) => copyText(data.tracking || '', e.currentTarget);
}
