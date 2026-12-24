const express = require('express');
const cors = require('cors');
const jwt = require('jsonwebtoken');
const path = require('path');
const fs = require('fs');
const bcrypt = require('bcrypt');
const https = require('https');
const crypto = require('crypto');
const multer = require('multer');
const sharp = require('sharp');
const compression = require('compression');
const supabase = require('./config/supabase'); // charge aussi le .env (dotenv)
const { clientIp, createLimiter, limitByIp, tooMany } = require('./server/protection');
const { priceItems } = require('./server/pricing');

const app = express();
const PORT = process.env.PORT || 3000;
const { getAdminKey } = require('./server/admin-key')(supabase);

// ─── Config Yalidine ───────────────────────────────────────────────────────────
const YALIDINE_API_ID       = process.env.YALIDINE_API_ID    || '';
const YALIDINE_API_TOKEN    = process.env.YALIDINE_API_TOKEN || '';
const YALIDINE_BASE_URL     = (process.env.YALIDINE_BASE_URL || 'https://api.guepex.app/v1').replace(/\/+$/, '');
const YALIDINE_FROM_WILAYA  = process.env.YALIDINE_FROM_WILAYA || 'Béjaïa';            // Wilaya expéditeur (nom)
const YALIDINE_FROM_WILAYA_ID = parseInt(process.env.YALIDINE_FROM_WILAYA_ID || '6', 10); // Wilaya expéditeur (id, pour les tarifs)
const YALIDINE_AUTO_SYNC_MINUTES = Math.max(0, parseFloat(process.env.YALIDINE_AUTO_SYNC_MINUTES ?? '30') || 0);
const YALIDINE_WEBHOOK_SECRET = process.env.YALIDINE_WEBHOOK_SECRET || '';
const yalidineConfigured = () => !!(YALIDINE_API_ID && YALIDINE_API_TOKEN);

const VALID_STATUSES = ['pending', 'confirmed', 'shipped', 'delivered', 'returned', 'cancelled'];

let ordersFallback = []; // lignes "orders" (même format que Supabase) quand pas de Supabase
let productsFallback = [
  { id: 'demo-1', name: 'Kit Douche Zen', price: 1500, desc: '2 Porte-savonnettes + rangements muraux pour la salle de bain.', image_url: null, badge: null }
];
let lotsFallback = [
  { id: 'demo-lot-1', name: 'Lot Standard', price: 3600, tagline: "L'équilibre parfait entre quantité et prix.", slug: 'lot-standard' }
];
// Admin de démo utilisable uniquement quand Supabase n'est pas configuré (dev local)
let adminsFallback = [
  { email: 'admin@nidly.dz', password_hash: bcrypt.hashSync('admin123', 10), created_at: new Date().toISOString() }
];

app.use(compression());
app.use(cors());
// rawBody gardé pour vérifier la signature des webhooks Yalidine
app.use(express.json({ limit: '1mb', verify: (req, res, buf) => { req.rawBody = buf; } }));

// Fichiers serveur qui ne doivent jamais être servis au public
app.use((req, res, next) => {
  const p = decodeURIComponent(req.path).toLowerCase();
  if (p === '/server.js' || p.startsWith('/server/') || p.startsWith('/config/') || p.startsWith('/scripts/') || p.startsWith('/node_modules/') ||
      /^\/package(-lock)?\.json$/.test(p) || p.endsWith('.sql') || p.endsWith('.md') || p.startsWith('/.')) {
    return res.status(404).send('Not found');
  }
  next();
});

// Cache long pour les fichiers statiques (images/css/js) — gros gain de bande passante
// sur les visites répétées ; les .html ne sont volontairement pas mis en cache pour que
// les mises à jour du site (prix, produits...) apparaissent immédiatement.
app.use(express.static(path.join(__dirname), {
  setHeaders: (res, filePath) => {
    const ext = path.extname(filePath).toLowerCase();
    const isAdmin = filePath.includes(`${path.sep}admin${path.sep}`);
    if (['.jpg', '.jpeg', '.png', '.gif', '.webp', '.avif', '.svg', '.ico'].includes(ext)) {
      res.setHeader('Cache-Control', 'public, max-age=2592000'); // 30 jours
    } else if (['.css', '.js'].includes(ext) && !isAdmin) {
      res.setHeader('Cache-Control', 'public, max-age=86400'); // 1 jour
    } else {
      res.setHeader('Cache-Control', 'no-cache'); // html + fichiers de l'admin : toujours frais
    }
  }
}));

// ─── Upload images produits (multer) ────────────────────────────────────────
const UPLOAD_DIR = path.join(__dirname, 'assets', 'products');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, UPLOAD_DIR),
    filename: (req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase();
      cb(null, `${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`);
    }
  }),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (/^image\//.test(file.mimetype)) cb(null, true);
    else cb(new Error('Fichier non supporté — image uniquement'));
  }
});
function deleteUploadedFile(imageUrl) {
  if (!imageUrl || !imageUrl.startsWith('/assets/products/')) return;
  fs.unlink(path.join(__dirname, imageUrl), () => {});
}

// Redimensionne (max 1600px) et recompresse chaque photo uploadée depuis l'admin —
// évite que des photos de téléphone non compressées (plusieurs Mo) plombent la
// bande passante Render à chaque affichage. Garde la transparence en PNG si elle
// est réellement utilisée, sinon convertit en JPEG (bien plus léger).
async function optimizeUploadedImage(file) {
  if (!file) return null;
  const buf = fs.readFileSync(file.path);
  const img = sharp(buf, { failOn: 'none' });
  const meta = await img.metadata();
  const pipeline = meta.width && meta.width > 1600 ? img.resize({ width: 1600, withoutEnlargement: true }) : img;

  let alphaUsed = false;
  if (meta.hasAlpha) {
    const stats = await sharp(buf).stats();
    alphaUsed = stats.isOpaque === false;
  }

  const ext = path.extname(file.filename).toLowerCase();
  let outPath, outBuf;
  if (alphaUsed) {
    outPath = file.path.slice(0, -ext.length) + '.png';
    outBuf = await pipeline.png({ quality: 80, compressionLevel: 9, palette: true }).toBuffer();
  } else {
    outPath = file.path.slice(0, -ext.length) + '.jpg';
    outBuf = await pipeline.flatten({ background: '#ffffff' }).jpeg({ quality: 80, mozjpeg: true }).toBuffer();
  }
  fs.writeFileSync(outPath, outBuf);
  if (outPath !== file.path) fs.unlink(file.path, () => {});
  return `/assets/products/${path.basename(outPath)}`;
}

// ─── Petits utilitaires ─────────────────────────────────────────────────────
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const nowIso = () => new Date().toISOString();
function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}
function toInt(v) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : null;
}
function strOrNull(v, max = 500) {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  return s ? s.slice(0, max) : null;
}
function userError(message, status = 400) {
  const e = new Error(message);
  e.status = status;
  e.expose = true;
  return e;
}
function sendError(res, err, fallback = 'Erreur serveur') {
  if (err && err.expose) return res.status(err.status || 400).json({ message: err.message });
  console.error(fallback, err);
  res.status(500).json({ message: fallback });
}
function normTxt(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}
const frCollator = new Intl.Collator('fr', { sensitivity: 'base', numeric: true });
const byName = (a, b) => frCollator.compare(String(a?.name || ''), String(b?.name || ''));

// Téléphone au format Yalidine : 0XXXXXXXXX
function toLocalPhone(phone) {
  let d = String(phone || '').replace(/[^\d+]/g, '');
  if (d.startsWith('+')) d = d.slice(1);
  if (d.startsWith('00213')) d = '0' + d.slice(5);
  else if (d.startsWith('213') && d.length >= 12) d = '0' + d.slice(3);
  else if (/^[5-7]\d{8}$/.test(d)) d = '0' + d;
  return d;
}

// Dates Yalidine ("2025-01-05 10:22:33", heure d'Algérie UTC+1) → ISO
function yalDateToIso(s) {
  if (!s) return null;
  const str = String(s).trim();
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/.test(str)) {
    const d = new Date(str.replace(' ', 'T') + '+01:00');
    return isNaN(d) ? null : d.toISOString();
  }
  const d = new Date(str);
  return isNaN(d) ? null : d.toISOString();
}

function itemsSubtotal(items) {
  return (Array.isArray(items) ? items : []).reduce((s, i) => s + (Number(i.price) || 0) * (Number(i.qty) || 0), 0);
}

// Lot perso du site : prix des boîtes donné par la boutique à la confirmation (0 DA en attendant)
function isPricePendingItem(i) { return /lot\s*perso/i.test(String(i?.name || '')) && !(Number(i?.price) > 0); }

function sanitizeItems(items) {
  if (!Array.isArray(items)) return [];
  return items.slice(0, 60).map(i => {
    const item = {
      name: String(i?.name || '').trim().slice(0, 200),
      price: Math.max(0, Math.round(Number(i?.price) || 0)),
      qty: Math.max(1, Math.min(999, parseInt(i?.qty, 10) || 1))
    };
    if (i?.id !== undefined && i?.id !== null && i?.id !== '') item.id = String(i.id).slice(0, 80);
    return item;
  }).filter(i => i.name);
}

// ─── Client HTTP Yalidine (file d'attente anti-quota + retries) ─────────────
// Yalidine limite le nombre d'appels (par seconde / minute / heure / jour).
// Tous les appels passent par ici : ils sont espacés et automatiquement relancés
// en cas de "429 Too Many Requests".
const YAL_MIN_INTERVAL_MS = 260;
let yalNextSlot = 0;
const yalQuota = { second: null, minute: null, hour: null, day: null, updatedAt: null };

function updateYalQuota(h = {}) {
  const pick = k => (h[k] !== undefined ? parseInt(h[k], 10) : null);
  const q = {
    second: pick('x-second-quota-left'), minute: pick('x-minute-quota-left'),
    hour: pick('x-hour-quota-left'), day: pick('x-day-quota-left')
  };
  if (Object.values(q).some(v => v !== null && !isNaN(v))) Object.assign(yalQuota, q, { updatedAt: nowIso() });
}

async function takeYalSlot() {
  const now = Date.now();
  let slot = Math.max(now, yalNextSlot);
  // Quota "par minute" presque épuisé → on laisse respirer l'API
  if (yalQuota.minute !== null && yalQuota.minute <= 1) {
    slot = Math.max(slot, now + 15000);
    yalQuota.minute = null;
  }
  yalNextSlot = slot + YAL_MIN_INTERVAL_MS;
  if (slot > now) await sleep(slot - now);
}

function rawYalidineRequest(method, endpoint, body) {
  return new Promise((resolve, reject) => {
    const url = new URL(YALIDINE_BASE_URL + endpoint);
    const payload = body != null ? JSON.stringify(body) : null;
    const headers = {
      'X-API-ID': YALIDINE_API_ID,
      'X-API-TOKEN': YALIDINE_API_TOKEN,
      'Accept': 'application/json'
    };
    if (payload) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = https.request({
      hostname: url.hostname, port: url.port || 443,
      path: url.pathname + url.search, method, headers, timeout: 30000
    }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', c => { data += c; });
      res.on('end', () => {
        updateYalQuota(res.headers);
        let parsed = data;
        try { parsed = data ? JSON.parse(data) : null; } catch { /* réponse non JSON */ }
        resolve({ status: res.statusCode, body: parsed, headers: res.headers });
      });
    });
    req.on('timeout', () => req.destroy(new Error('délai dépassé (30s)')));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function yalidineRequest(method, endpoint, body = null, { retries = 3 } = {}) {
  if (!yalidineConfigured()) {
    return { status: 503, body: { message: 'Yalidine non configuré (YALIDINE_API_ID / YALIDINE_API_TOKEN manquants)' }, headers: {} };
  }
  for (let attempt = 0; ; attempt++) {
    await takeYalSlot();
    let result;
    try {
      result = await rawYalidineRequest(method, endpoint, body);
    } catch (err) {
      if (method === 'GET' && attempt < 2) { await sleep(1000 * (attempt + 1)); continue; }
      throw err;
    }
    if (result.status === 429 && attempt < retries) {
      await sleep([2000, 6000, 15000][attempt] || 15000);
      continue;
    }
    if (result.status >= 500 && method === 'GET' && attempt < 1) { await sleep(1500); continue; }
    return result;
  }
}

function yalError(result, fallback) {
  const b = result?.body;
  if (b && typeof b === 'object') {
    const m = b.message || b.error?.message || (typeof b.error === 'string' ? b.error : null);
    if (m) return String(m);
  }
  if (typeof b === 'string' && b.length && b.length < 300 && !/<html/i.test(b)) return b;
  if (result?.status === 401 || result?.status === 403) return 'Identifiants API Yalidine refusés (vérifie YALIDINE_API_ID / TOKEN)';
  if (result?.status === 429) return 'Quota Yalidine dépassé, réessaie dans une minute';
  return fallback;
}

// Les réponses Yalidine "objet unique" sont souvent enveloppées : { data: [ {...} ] }
function unwrapOne(body) {
  if (!body || typeof body !== 'object') return null;
  if (Array.isArray(body)) return body[0] || null;
  if (Array.isArray(body.data)) return body.data[0] || null;
  if (body.data && typeof body.data === 'object') return body.data;
  return body;
}

// Récupère toutes les pages d'une liste Yalidine ({ has_more, data: [...] })
async function yalidineGetAll(endpoint, maxPages = 40) {
  const sep = endpoint.includes('?') ? '&' : '?';
  let all = [];
  for (let page = 1; page <= maxPages; page++) {
    const r = await yalidineRequest('GET', page > 1 ? `${endpoint}${sep}page=${page}` : endpoint);
    if (r.status !== 200 || !r.body || typeof r.body !== 'object') {
      throw userError(yalError(r, `Erreur Yalidine (HTTP ${r.status})`), r.status === 404 ? 404 : 502);
    }
    const list = Array.isArray(r.body.data) ? r.body.data : (Array.isArray(r.body) ? r.body : []);
    all = all.concat(list);
    if (!r.body.has_more || !list.length) break;
  }
  return all;
}

// ─── Cache des données de référence (wilayas, communes, bureaux, tarifs) ────
// Ces données changent rarement : on les garde en mémoire 12h. Ça économise le
// quota Yalidine (chaque visiteur du panier en déclenchait avant) et accélère le site.
const REF_TTL = 12 * 3600 * 1000;
const FEES_TTL = 6 * 3600 * 1000;
const refCache = new Map();
const refInflight = new Map();

async function cachedRef(key, ttl, loader) {
  const hit = refCache.get(key);
  if (hit && hit.exp > Date.now()) return hit.value;
  if (refInflight.has(key)) return refInflight.get(key);
  const p = (async () => {
    try {
      const value = await loader();
      refCache.set(key, { value, exp: Date.now() + ttl });
      return value;
    } catch (err) {
      if (hit) return hit.value; // données périmées plutôt que rien
      throw err;
    } finally {
      refInflight.delete(key);
    }
  })();
  refInflight.set(key, p);
  return p;
}

const getWilayas  = () => cachedRef('wilayas', REF_TTL, async () => (await yalidineGetAll('/wilayas/')).sort(byName));
const getCommunes = (wid) => cachedRef(`communes:${wid}`, REF_TTL, async () => (await yalidineGetAll(`/communes/?wilaya_id=${wid}`)).sort(byName));
const getCenters  = (wid) => cachedRef(`centers:${wid || 'all'}`, REF_TTL, async () =>
  (await yalidineGetAll(wid ? `/centers/?wilaya_id=${wid}` : '/centers/'))
    .sort((a, b) => byName(a, b) || frCollator.compare(String(a.commune_name || ''), String(b.commune_name || ''))));
const getFees = (from, to) => cachedRef(`fees:${from}:${to}`, FEES_TTL, async () => {
  const r = await yalidineRequest('GET', `/fees/?from_wilaya_id=${from}&to_wilaya_id=${to}`);
  if (r.status !== 200 || !r.body || typeof r.body !== 'object') throw userError(yalError(r, 'Tarifs Yalidine indisponibles'), 502);
  return r.body;
});
async function getCenter(centerId) {
  const id = toInt(centerId);
  if (!id) return null;
  for (const [key, entry] of refCache) {
    if (key.startsWith('centers:') && Array.isArray(entry.value)) {
      const c = entry.value.find(x => Number(x.center_id) === id);
      if (c) return c;
    }
  }
  return cachedRef(`center:${id}`, REF_TTL, async () => {
    const r = await yalidineRequest('GET', `/centers/${id}`);
    const c = r.status === 200 ? unwrapOne(r.body) : null;
    if (!c || !c.commune_name) throw userError(yalError(r, `Bureau Yalidine ${id} introuvable`), 404);
    return c;
  });
}

// ─── Statuts Yalidine ────────────────────────────────────────────────────────
// Groupes : preparation | transit | delivery | problem | delivered | returned
// Statut posé par la synchro quand Yalidine ne trouve plus le colis (supprimé chez eux) :
// sans ça, le colis gardait pour toujours son ancien statut (« En préparation »…).
const YAL_NOT_FOUND = 'Introuvable chez Yalidine';
function yalStatusGroup(status) {
  const s = normTxt(status);
  if (!s || s === normTxt(YAL_NOT_FOUND)) return 'unknown';
  if (s === 'livre') return 'delivered';
  if (s.startsWith('retour') || s.includes('echec livraison') || s.includes('echange echoue')) return 'returned';
  if (['en preparation', 'pas encore expedie', 'pas encore ramasse', 'pret a expedier', 'a verifier'].includes(s)) return 'preparation';
  if (['sorti en livraison', 'pret pour livreur', 'en attente du client'].includes(s)) return 'delivery';
  if (['tentative echouee', 'en alerte', 'bloque', 'en attente'].includes(s)) return 'problem';
  return 'transit';
}
function isFinalYalStatus(status) {
  const s = normTxt(status);
  return s === 'livre' || s === 'retourne au vendeur' || s === 'echange echoue' || s === normTxt(YAL_NOT_FOUND);
}
function mapToOrderStatus(yalStatus, current) {
  const g = yalStatusGroup(yalStatus);
  if (g === 'delivered') return 'delivered';
  if (g === 'returned') return 'returned';
  if (g === 'unknown') return current;
  if (current === 'cancelled' || current === 'delivered' || current === 'returned') return current;
  return 'shipped';
}

// ─── Réglages (stockés dans Supabase : table app_settings) ───────────────────
const DEFAULT_SETTINGS = {
  shop_name: 'Nidly',
  admin_whatsapp: '213551901977',
  tracking_url: '',
  baridimob_info: '',
  wa_templates: {
    confirm: "Bonjour {prenom} 👋\nC'est {boutique}. Nous avons bien reçu votre commande :\n{articles}\nTotal : {total} DA ({livraison}{bureau_txt}).\nPouvez-vous nous confirmer la commande ? Merci 🙏\n{infos_baridimob}",
    reminder: "Bonjour {prenom} 👋\nPetit rappel de {boutique} : votre commande ({articles_ligne}, total {total} DA) attend encore votre confirmation.\nPouvez-vous nous répondre pour qu'on puisse l'expédier ? Merci 🙏",
    shipped: "Bonjour {prenom}, votre commande {boutique} a été expédiée avec Yalidine 📦\nNuméro de suivi : {tracking}\n{lien_suivi}\nLe livreur vous appellera avant la livraison. Merci !",
    delivery: "Bonjour {prenom}, votre colis {boutique} ({tracking}) est en cours de livraison 🚚\nMerci de garder votre téléphone allumé pour l'appel du livreur Yalidine. Montant à payer : {montant_a_payer} DA.",
    stopdesk: "Bonjour {prenom}, votre colis {boutique} ({tracking}) est arrivé au bureau Yalidine {bureau} 📍\nVous pouvez venir le récupérer avec votre pièce d'identité. Montant à payer : {montant_a_payer} DA.",
    no_answer: "Bonjour {prenom}, le livreur Yalidine a essayé de vous joindre pour votre commande {boutique} sans succès 📞\nQuand êtes-vous disponible pour la réception ? Merci de nous répondre ici 🙏",
    custom: "Bonjour {prenom}, "
  },
  sms_templates: {
    confirm: "Bonjour {prenom}, ici {boutique}. Nous avons bien enregistré votre commande ({articles_ligne}), total {total} DA. Merci de la confirmer en répondant à ce SMS. {infos_baridimob}",
    reminder: "Bonjour {prenom}, petit rappel de {boutique} : votre commande ({articles_ligne}, {total} DA) attend encore votre confirmation. Merci de répondre à ce SMS.",
    arrived: "Bonjour, j'espère que vous allez bien. Votre commande des boîtes de rangement est arrivée au niveau du bureau : {bureau}."
  },
  parcel_defaults: { weight: 0.5, length: 20, width: 15, height: 10, do_insurance: true, freeshipping: false },
  calculator: {
    mini:     { XL: 1, L: 2, M: 3 },
    standard: { XL: 2, L: 4, M: 5 },
    mega:     { XL: 4, L: 8, M: 10 },
    carton:   { XL: 21, L: 36, M: 48 },
    exclude_test_name: 'zineddine yessad'
  }
};
let settingsFallback = {};
let settingsCache = null;
let settingsPersisted = !!supabase;

function isPlainObject(v) { return v && typeof v === 'object' && !Array.isArray(v); }
function deepMerge(base, extra) {
  const out = { ...base };
  for (const [k, v] of Object.entries(extra || {})) {
    out[k] = isPlainObject(v) && isPlainObject(base[k]) ? deepMerge(base[k], v) : v;
  }
  return out;
}

async function getSettings() {
  if (settingsCache && settingsCache.exp > Date.now()) return settingsCache.value;
  let stored = settingsFallback;
  if (supabase) {
    const { data, error } = await supabase.from('app_settings').select('value').eq('key', 'admin').maybeSingle();
    if (!error) { settingsPersisted = true; if (data?.value) stored = data.value; }
    else settingsPersisted = false;
  }
  const value = deepMerge(DEFAULT_SETTINGS, stored || {});
  settingsCache = { value, exp: Date.now() + 60000 };
  return value;
}

function sanitizeSettings(input) {
  const s = {};
  if (!isPlainObject(input)) return s;
  if (input.shop_name !== undefined) s.shop_name = String(input.shop_name || '').slice(0, 60);
  if (input.admin_whatsapp !== undefined) s.admin_whatsapp = String(input.admin_whatsapp || '').replace(/[^\d]/g, '').slice(0, 15);
  if (input.tracking_url !== undefined) s.tracking_url = String(input.tracking_url || '').trim().slice(0, 300);
  if (input.baridimob_info !== undefined) s.baridimob_info = String(input.baridimob_info || '').trim().slice(0, 500);
  if (isPlainObject(input.wa_templates)) {
    s.wa_templates = {};
    for (const [k, v] of Object.entries(input.wa_templates)) {
      if (/^[a-z_]{1,30}$/.test(k)) s.wa_templates[k] = String(v ?? '').slice(0, 2000);
    }
  }
  if (isPlainObject(input.sms_templates)) {
    s.sms_templates = {};
    for (const k of ['confirm', 'reminder', 'arrived']) {
      if (input.sms_templates[k] !== undefined) s.sms_templates[k] = String(input.sms_templates[k] ?? '').slice(0, 640);
    }
  }
  const num = (v, def, max = 10000) => { const n = parseFloat(v); return Number.isFinite(n) && n >= 0 ? Math.min(n, max) : def; };
  if (isPlainObject(input.parcel_defaults)) {
    const p = input.parcel_defaults, d = DEFAULT_SETTINGS.parcel_defaults;
    s.parcel_defaults = {
      weight: num(p.weight, d.weight, 150), length: num(p.length, d.length, 300),
      width: num(p.width, d.width, 300), height: num(p.height, d.height, 300),
      do_insurance: p.do_insurance !== false, freeshipping: !!p.freeshipping
    };
  }
  if (isPlainObject(input.calculator)) {
    const c = input.calculator;
    s.calculator = {};
    for (const k of ['mini', 'standard', 'mega', 'carton']) {
      if (isPlainObject(c[k])) {
        const def = DEFAULT_SETTINGS.calculator[k];
        s.calculator[k] = { XL: num(c[k].XL, def.XL, 999), L: num(c[k].L, def.L, 999), M: num(c[k].M, def.M, 999) };
        if (k === 'carton') for (const sz of ['XL', 'L', 'M']) s.calculator[k][sz] = Math.max(1, s.calculator[k][sz]);
      }
    }
    if (c.exclude_test_name !== undefined) s.calculator.exclude_test_name = String(c.exclude_test_name || '').slice(0, 80);
  }
  return s;
}

async function saveSettings(input) {
  const current = await getSettings();
  const merged = deepMerge(current, sanitizeSettings(input));
  if (supabase) {
    const { error } = await supabase.from('app_settings')
      .upsert({ key: 'admin', value: merged, updated_at: nowIso() }, { onConflict: 'key' });
    settingsPersisted = !error;
    if (error) {
      console.warn('⚠️  Réglages non sauvegardés en base (table app_settings manquante ?) :', error.message);
      settingsFallback = merged;
    }
  } else {
    settingsFallback = merged;
  }
  settingsCache = { value: merged, exp: Date.now() + 60000 };
  return merged;
}

// ─── Helpers Supabase : produits / lots ─────────────────────────────────────
async function getProducts() {
  if (supabase) {
    const { data, error } = await supabase.from('products').select('*').order('created_at');
    if (!error && data) {
      return data.map(p => ({
        id: p.id, name: p.name, price: p.price,
        desc: p.description, image_url: p.image_url, badge: p.badge
      }));
    }
  }
  return productsFallback;
}

async function getLots() {
  if (supabase) {
    const { data, error } = await supabase.from('product_lots').select('*').order('created_at');
    if (!error && data) {
      return data.map(l => ({
        id: l.id, name: l.name, price: l.price, tagline: l.tagline, slug: l.slug
      }));
    }
  }
  return lotsFallback;
}

async function getProductById(id) {
  if (supabase) {
    const { data, error } = await supabase.from('products').select('*').eq('id', id).single();
    if (!error && data) {
      return { id: data.id, name: data.name, price: data.price, desc: data.description, image_url: data.image_url, badge: data.badge };
    }
  }
  return productsFallback.find(p => p.id === id);
}

async function createProduct({ name, price, description, badge, image_url }) {
  if (supabase) {
    const { data, error } = await supabase.from('products').insert({
      name, price, description: description || null, badge: badge || null, image_url: image_url || null
    }).select().single();
    if (error) throw error;
    return { id: data.id, name: data.name, price: data.price, desc: data.description, image_url: data.image_url, badge: data.badge };
  }
  const product = { id: 'prod-' + Date.now(), name, price, desc: description || null, image_url: image_url || null, badge: badge || null };
  productsFallback.push(product);
  return product;
}

async function updateProduct(id, fields) {
  if (supabase) {
    const payload = {};
    if (fields.name !== undefined) payload.name = fields.name;
    if (fields.price !== undefined) payload.price = fields.price;
    if (fields.description !== undefined) payload.description = fields.description;
    if (fields.badge !== undefined) payload.badge = fields.badge;
    if (fields.image_url !== undefined) payload.image_url = fields.image_url;
    const { data, error } = await supabase.from('products').update(payload).eq('id', id).select().single();
    if (error) throw error;
    return { id: data.id, name: data.name, price: data.price, desc: data.description, image_url: data.image_url, badge: data.badge };
  }
  const product = productsFallback.find(p => String(p.id) === String(id));
  if (!product) return null;
  if (fields.name !== undefined) product.name = fields.name;
  if (fields.price !== undefined) product.price = fields.price;
  if (fields.description !== undefined) product.desc = fields.description;
  if (fields.badge !== undefined) product.badge = fields.badge;
  if (fields.image_url !== undefined) product.image_url = fields.image_url;
  return product;
}

async function deleteProduct(id) {
  if (supabase) {
    const { data } = await supabase.from('products').select('image_url').eq('id', id).single();
    const { error } = await supabase.from('products').delete().eq('id', id);
    if (error) throw error;
    if (data?.image_url) deleteUploadedFile(data.image_url);
    return true;
  }
  const idx = productsFallback.findIndex(p => String(p.id) === String(id));
  if (idx === -1) return false;
  if (productsFallback[idx].image_url) deleteUploadedFile(productsFallback[idx].image_url);
  productsFallback.splice(idx, 1);
  return true;
}

async function createLot({ name, price, tagline, slug }) {
  if (supabase) {
    const { data, error } = await supabase.from('product_lots').insert({ name, price, tagline: tagline || null, slug: slug || null }).select().single();
    if (error) throw error;
    return { id: data.id, name: data.name, price: data.price, tagline: data.tagline, slug: data.slug };
  }
  const lot = { id: 'lot-' + Date.now(), name, price, tagline: tagline || null, slug: slug || null };
  lotsFallback.push(lot);
  return lot;
}

async function updateLot(id, fields) {
  if (supabase) {
    const payload = {};
    ['name', 'price', 'tagline', 'slug'].forEach(k => { if (fields[k] !== undefined) payload[k] = fields[k]; });
    const { data, error } = await supabase.from('product_lots').update(payload).eq('id', id).select().single();
    if (error) throw error;
    return { id: data.id, name: data.name, price: data.price, tagline: data.tagline, slug: data.slug };
  }
  const lot = lotsFallback.find(l => String(l.id) === String(id));
  if (!lot) return null;
  ['name', 'price', 'tagline', 'slug'].forEach(k => { if (fields[k] !== undefined) lot[k] = fields[k]; });
  return lot;
}

async function deleteLot(id) {
  if (supabase) {
    const { error } = await supabase.from('product_lots').delete().eq('id', id);
    if (error) throw error;
    return true;
  }
  const idx = lotsFallback.findIndex(l => String(l.id) === String(id));
  if (idx === -1) return false;
  lotsFallback.splice(idx, 1);
  return true;
}

// ─── Couche données : commandes ─────────────────────────────────────────────
// Colonnes ajoutées par supabase-migration-yalidine.sql. Si la migration n'a pas
// encore été exécutée, on les retire automatiquement des mises à jour pour que
// le site continue de fonctionner (en mode "dégradé").
const OPTIONAL_ORDER_COLUMNS = [
  'yalidine_status_date', 'yalidine_status_reason', 'yalidine_data', 'yalidine_history',
  'yalidine_synced_at', 'yalidine_delivery_fee', 'updated_at'
];
let schemaWarningShown = false;
let schemaStatus = { checked: false, ordersColumnsOk: null, settingsTableOk: null };

async function checkSchema() {
  if (!supabase) { schemaStatus = { checked: true, ordersColumnsOk: true, settingsTableOk: true }; return schemaStatus; }
  const a = await supabase.from('orders')
    .select('id, yalidine_status_date, yalidine_status_reason, yalidine_data, yalidine_history, yalidine_synced_at, yalidine_delivery_fee').limit(1);
  const b = await supabase.from('app_settings').select('key').limit(1);
  schemaStatus = { checked: true, ordersColumnsOk: !a.error, settingsTableOk: !b.error };
  return schemaStatus;
}

// ─── Mode de paiement ────────────────────────────────────────────────────────
// 'cod' = paiement à la livraison (par défaut), 'baridimob' = le client a coché
// « Je souhaite payer avec BaridiMob », 'baridimob_paid' = paiement BaridiMob reçu
// (bouton « Payé » de l'admin) : le colis Yalidine part alors à 0 DA, livraison
// comprise. Stocké dans la colonne orders.payment_method
// (supabase-migration-paiement.sql). Tant que la colonne n'existe pas, le choix
// est noté au début des notes, pour ne rien perdre.
const PAYMENT_METHODS = ['cod', 'baridimob', 'baridimob_paid'];
const BARIDIMOB_NOTE = '💳 Paiement BaridiMob';
const BARIDIMOB_PAID_NOTE = '✅ Payé par BaridiMob';
const PAYMENT_NOTE_RE = /^(💳 Paiement BaridiMob|✅ Payé par BaridiMob)( — )?/;
function normPaymentMethod(v) { return PAYMENT_METHODS.includes(v) ? v : 'cod'; }
// Depuis le site, la cliente choisit seulement « à la livraison » ou « BaridiMob ».
// « Payé » (colis à 0 DA) ne peut venir que de l'admin.
function publicPaymentMethod(v) { return v === 'baridimob' ? 'baridimob' : 'cod'; }
function orderPaymentMethod(o) {
  if (o.payment_method) return normPaymentMethod(o.payment_method);
  const n = String(o.notes || '');
  if (n.startsWith(BARIDIMOB_PAID_NOTE)) return 'baridimob_paid';
  return n.startsWith(BARIDIMOB_NOTE) ? 'baridimob' : 'cod';
}
function isPaidOrder(row) { return orderPaymentMethod(row) === 'baridimob_paid'; }
function isMissingColumnError(error, col) {
  const msg = `${error?.code || ''} ${error?.message || ''}`;
  return /PGRST204|column|schema cache/i.test(msg) && msg.includes(col);
}
function withPaymentNote(notes, method) {
  const clean = String(notes || '').replace(PAYMENT_NOTE_RE, '');
  const tag = method === 'baridimob_paid' ? BARIDIMOB_PAID_NOTE : method === 'baridimob' ? BARIDIMOB_NOTE : '';
  if (!tag) return clean || null;
  return clean ? `${tag} — ${clean}` : tag;
}

function rowToOrder(o) {
  const yd = isPlainObject(o.yalidine_data) ? o.yalidine_data : null;
  return {
    id: o.id,
    status: o.status || 'pending',
    items: Array.isArray(o.items) ? o.items : [],
    customer: { name: o.customer_name || '', phone: o.customer_phone || '', address: o.customer_address || '' },
    wilaya_id: o.wilaya_id ?? null,
    commune_id: o.commune_id ?? null,
    wilaya_name: o.wilaya_name || null,
    commune_name: o.commune_name || null,
    stopdesk_id: o.stopdesk_id || null,
    stopdesk_name: o.stopdesk_name || null,
    shipping_price: Number(o.shipping_price) || 0,
    shipping_type: o.shipping_type || 'desk',
    total_amount: o.total_amount != null ? Number(o.total_amount) : itemsSubtotal(o.items) + (Number(o.shipping_price) || 0),
    notes: o.notes || null,
    payment_method: orderPaymentMethod(o),
    yalidine_tracking: o.yalidine_tracking || null,
    yalidine_label: o.yalidine_label || null,
    yalidine_import_id: o.yalidine_import_id || null,
    yalidine_status: o.yalidine_status || null,
    yalidine_status_date: o.yalidine_status_date || yalDateToIso(yd?.date_last_status) || null,
    yalidine_status_reason: o.yalidine_status_reason || null,
    yalidine_synced_at: o.yalidine_synced_at || null,
    yalidine_info: yd ? {
      current_center: yd.current_center_name || null,
      current_wilaya: yd.current_wilaya_name || null,
      current_commune: yd.current_commune_name || null,
      payment_status: yd.payment_status || null,
      delivery_fee: yd.delivery_fee ?? o.yalidine_delivery_fee ?? null,
      price: yd.price ?? null,
      freeshipping: yd.freeshipping ?? null,
      date_creation: yalDateToIso(yd.date_creation),
      date_expedition: yalDateToIso(yd.date_expedition),
      stopdesk_name: yd.stopdesk_name || null
    } : null,
    createdAt: o.created_at,
    updatedAt: o.updated_at || null
  };
}

async function dbGetOrderRow(id) {
  if (supabase) {
    const { data, error } = await supabase.from('orders').select('*').eq('id', id).maybeSingle();
    if (error) {
      if (/invalid input syntax/i.test(error.message || '')) return null; // id mal formé
      throw error;
    }
    return data || null;
  }
  return ordersFallback.find(o => String(o.id) === String(id)) || null;
}

async function dbListOrderRows({ limit = 500, ids = null, trackings = null, tracked = false } = {}) {
  if (supabase) {
    if (ids || trackings) {
      const values = (ids || trackings).map(String);
      const col = ids ? 'id' : 'yalidine_tracking';
      let rows = [];
      for (const part of chunk(values, 100)) {
        const { data, error } = await supabase.from('orders').select('*').in(col, part);
        if (error) throw error;
        rows = rows.concat(data || []);
      }
      return rows;
    }
    let q = supabase.from('orders').select('*').order('created_at', { ascending: false });
    if (tracked) q = q.not('yalidine_tracking', 'is', null);
    const { data, error } = await q.limit(limit);
    if (error) throw error;
    return data || [];
  }
  let rows = [...ordersFallback].sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  if (ids) { const set = new Set(ids.map(String)); rows = rows.filter(r => set.has(String(r.id))); }
  if (trackings) { const set = new Set(trackings.map(String)); rows = rows.filter(r => set.has(String(r.yalidine_tracking))); }
  if (tracked) rows = rows.filter(r => r.yalidine_tracking);
  return rows.slice(0, limit);
}

async function dbInsertOrderRow(row) {
  if (supabase) {
    let { data, error } = await supabase.from('orders').insert(row).select().single();
    if (error && 'payment_method' in row && isMissingColumnError(error, 'payment_method')) {
      // Colonne pas encore créée : on garde le choix BaridiMob dans les notes
      console.warn('⚠️  Colonne "payment_method" manquante → exécute supabase-migration-paiement.sql dans Supabase');
      const { payment_method, ...rest } = row;
      rest.notes = withPaymentNote(rest.notes, payment_method);
      ({ data, error } = await supabase.from('orders').insert(rest).select().single());
    }
    if (error) throw error;
    return data;
  }
  const full = { id: 'ord-' + Date.now() + '-' + Math.round(Math.random() * 1e4), created_at: nowIso(), ...row };
  ordersFallback.push(full);
  return full;
}

async function dbUpdateOrderRow(id, patch) {
  if (!supabase) {
    const row = ordersFallback.find(o => String(o.id) === String(id));
    if (!row) return null;
    Object.assign(row, patch);
    return row;
  }
  let payload = { ...patch };
  for (let attempt = 0; attempt < 4; attempt++) {
    if (!Object.keys(payload).length) return dbGetOrderRow(id);
    const { data, error } = await supabase.from('orders').update(payload).eq('id', id).select().maybeSingle();
    if (!error) return data;
    const msg = `${error.code || ''} ${error.message || ''}`;
    if ('payment_method' in payload && isMissingColumnError(error, 'payment_method')) {
      const { payment_method, ...rest } = payload;
      const cur = await dbGetOrderRow(id);
      rest.notes = withPaymentNote(rest.notes !== undefined ? rest.notes : cur?.notes, payment_method);
      payload = rest;
      continue;
    }
    if (/PGRST204|column|schema cache/i.test(msg)) {
      const stripped = Object.fromEntries(Object.entries(payload).filter(([k]) => !OPTIONAL_ORDER_COLUMNS.includes(k)));
      if (Object.keys(stripped).length === Object.keys(payload).length) throw error;
      if (!schemaWarningShown) {
        console.warn('⚠️  Colonnes Yalidine manquantes dans "orders" → exécute supabase-migration-yalidine.sql dans Supabase');
        schemaWarningShown = true;
      }
      payload = stripped;
      continue;
    }
    if ((error.code === '23514' || /check constraint/i.test(msg)) && payload.status === 'returned') {
      console.warn('⚠️  Le statut "returned" est bloqué par une contrainte SQL → exécute supabase-migration-yalidine.sql');
      const { status, ...rest } = payload;
      payload = rest;
      continue;
    }
    throw error;
  }
  throw new Error('Mise à jour de la commande impossible');
}

async function dbDeleteOrderRow(id) {
  if (supabase) {
    const { error } = await supabase.from('orders').delete().eq('id', id);
    if (error) throw error;
    return true;
  }
  const idx = ordersFallback.findIndex(o => String(o.id) === String(id));
  if (idx === -1) return false;
  ordersFallback.splice(idx, 1);
  return true;
}

function computeStats(orders) {
  const REVENUE_STATUSES = new Set(['confirmed', 'shipped', 'delivered']);
  const ordersByStatus = { pending: 0, confirmed: 0, shipped: 0, delivered: 0, returned: 0, cancelled: 0 };
  let totalRevenue = 0;
  let revenueCount = 0;
  let yalidineShippedCount = 0;
  const byDay = {};
  const productTotals = {};
  const wilayaTotals = {};

  for (const o of orders) {
    const status = o.status || 'pending';
    if (ordersByStatus[status] !== undefined) ordersByStatus[status]++;
    const items = Array.isArray(o.items) ? o.items : [];
    const subtotal = itemsSubtotal(items);
    const total = o.total_amount != null ? Number(o.total_amount) : subtotal + Number(o.shipping_price || 0);

    if (REVENUE_STATUSES.has(status)) { totalRevenue += total; revenueCount++; }
    if (o.yalidine_tracking) yalidineShippedCount++;

    const createdAt = o.created_at || o.createdAt;
    if (createdAt) {
      const day = new Date(createdAt).toISOString().slice(0, 10);
      if (!byDay[day]) byDay[day] = { date: day, orders: 0, revenue: 0 };
      byDay[day].orders++;
      if (REVENUE_STATUSES.has(status)) byDay[day].revenue += total;
    }

    items.forEach(i => {
      const name = i.name || 'Article';
      if (!productTotals[name]) productTotals[name] = { name, qty: 0, revenue: 0 };
      productTotals[name].qty += Number(i.qty) || 0;
      productTotals[name].revenue += (Number(i.price) || 0) * (Number(i.qty) || 0);
    });

    if (o.wilaya_name) wilayaTotals[o.wilaya_name] = (wilayaTotals[o.wilaya_name] || 0) + 1;
  }

  const last30Days = [];
  const today = new Date();
  for (let i = 29; i >= 0; i--) {
    const d = new Date(today);
    d.setDate(d.getDate() - i);
    const day = d.toISOString().slice(0, 10);
    last30Days.push(byDay[day] || { date: day, orders: 0, revenue: 0 });
  }

  const topProducts = Object.values(productTotals).sort((a, b) => b.qty - a.qty).slice(0, 10);
  const topWilayas = Object.entries(wilayaTotals)
    .map(([wilaya, count]) => ({ wilaya, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 10);

  return {
    totalOrders: orders.length,
    ordersByStatus,
    totalRevenue,
    avgOrderValue: revenueCount ? Math.round(totalRevenue / revenueCount) : 0,
    yalidineShippedCount,
    last30Days,
    topProducts,
    topWilayas
  };
}

// ─── Yalidine : construction / création / mise à jour des colis ─────────────
async function buildParcelPayload(row, opts = {}, { forUpdate = false } = {}) {
  const settings = await getSettings();
  const d = settings.parcel_defaults || {};
  const fullName = String(row.customer_name || '').trim().replace(/\s+/g, ' ');
  const parts = fullName.split(' ').filter(Boolean);
  const firstname = parts[0] || 'Client';
  const familyname = parts.slice(1).join(' ') || '-';

  const items = Array.isArray(row.items) ? row.items : [];
  const productList = items.map(i => `${i.name} x${i.qty}`).join(', ').slice(0, 250) || 'Produit';
  const shipping = Number(row.shipping_price) || 0;
  const total = row.total_amount != null ? Number(row.total_amount) : itemsSubtotal(items) + shipping;
  // "price" = montant des articles encaissé par le livreur (les frais de livraison
  // sont ajoutés par Yalidine sauf si freeshipping = true)
  // Payé par BaridiMob : le livreur n'encaisse rien (articles à 0 DA, livraison offerte)
  const paid = isPaidOrder(row);
  const hasPriceOpt = opts.price !== undefined && opts.price !== '' && opts.price !== null;
  // Lot perso commandé sur le site sans prix : la boutique le fixe à la confirmation.
  // Tant qu'il est à 0 DA, on bloque l'envoi pour ne pas créer un colis à encaisser 0 DA.
  if (!hasPriceOpt && !paid && items.some(isPricePendingItem)) {
    throw userError('Prix du lot perso à compléter : clique sur « Modifier » et mets le prix des boîtes avant l\'envoi à Yalidine.');
  }
  if (!hasPriceOpt && !paid && items.some(i => i.to_check)) {
    throw userError('Article à vérifier : il n\'est pas dans ton catalogue. Clique sur « Modifier », vérifie l\'article et le prix, puis « Enregistrer » avant l\'envoi à Yalidine.');
  }
  const price = Math.max(0, Math.round(hasPriceOpt ? Number(opts.price) : (paid ? 0 : total - shipping)));

  const isStopdesk = opts.is_stopdesk !== undefined ? !!opts.is_stopdesk : row.shipping_type !== 'maison';
  const stopdeskId = isStopdesk ? toInt(opts.stopdesk_id ?? row.stopdesk_id) : null;
  if (isStopdesk && !stopdeskId) throw userError('Bureau stop desk manquant — clique sur « Modifier » pour choisir un bureau.');

  let toWilaya = String(opts.to_wilaya_name || row.wilaya_name || '').trim();
  let toCommune = String(opts.to_commune_name || row.commune_name || '').trim();
  if (isStopdesk) {
    // La commune doit être celle du bureau, sinon Yalidine refuse
    // ("stopdesk_id does not belong to to_commune_name")
    try {
      const center = await getCenter(stopdeskId);
      if (center?.commune_name) {
        toCommune = center.commune_name;
        toWilaya = center.wilaya_name || toWilaya;
      }
    } catch (e) { console.warn('Bureau Yalidine introuvable :', e.message); }
  }
  if (!toWilaya || !toCommune) throw userError('Wilaya ou commune manquante — clique sur « Modifier » pour la compléter.');

  const phone = toLocalPhone(row.customer_phone);
  if (!/^0\d{8,9}$/.test(phone)) throw userError(`Numéro de téléphone invalide (${row.customer_phone || 'vide'})`);

  const num = (v, def) => { const n = parseFloat(v); return Number.isFinite(n) && n >= 0 ? n : def; };
  const payload = {
    firstname,
    familyname,
    contact_phone: phone,
    address: String(row.customer_address || '').trim() || (isStopdesk ? (row.stopdesk_name || 'Stop desk') : toCommune),
    to_commune_name: toCommune,
    to_wilaya_name: toWilaya,
    product_list: productList,
    price,
    do_insurance: opts.do_insurance !== undefined ? !!opts.do_insurance : d.do_insurance !== false,
    declared_value: Math.round(num(opts.declared_value, 0) || price || Math.max(0, total - shipping)),
    length: num(opts.length, num(d.length, 0)),
    width: num(opts.width, num(d.width, 0)),
    height: num(opts.height, num(d.height, 0)),
    weight: num(opts.weight, num(d.weight, 0)),
    freeshipping: paid ? true : (opts.freeshipping !== undefined ? !!opts.freeshipping : !!d.freeshipping),
    is_stopdesk: isStopdesk,
    has_exchange: !!opts.has_exchange
  };
  if (isStopdesk) payload.stopdesk_id = stopdeskId;
  if (payload.has_exchange) payload.product_to_collect = String(opts.product_to_collect || '').slice(0, 250) || 'Échange';
  if (!forUpdate) {
    payload.order_id = String(row.id).slice(0, 64);
    payload.from_wilaya_name = YALIDINE_FROM_WILAYA;
    // Autorisation d'ouverture du colis : le client peut ouvrir le colis avant de payer
    payload.opening_decision = 'accept';
  }
  return payload;
}

async function createParcelsForRows(rows, opts = {}) {
  const results = [];
  const prepared = [];
  for (const row of rows) {
    try {
      prepared.push({ row, parcel: await buildParcelPayload(row, opts) });
    } catch (err) {
      results.push({ order_id: row.id, ok: false, message: err.message });
    }
  }
  for (const part of chunk(prepared, 25)) {
    let r;
    try {
      r = await yalidineRequest('POST', '/parcels/', part.map(p => p.parcel));
    } catch (err) {
      part.forEach(p => results.push({ order_id: p.row.id, ok: false, message: 'Connexion Yalidine impossible : ' + err.message }));
      continue;
    }
    const body = r.body && typeof r.body === 'object' ? r.body : {};
    for (const p of part) {
      const key = p.parcel.order_id;
      let pr = body[key];
      if (!pr && Array.isArray(body)) pr = body.find(x => x && String(x.order_id) === key);
      if (!pr && part.length === 1 && !Array.isArray(body)) {
        pr = Object.values(body).find(v => v && typeof v === 'object' && 'success' in v);
      }
      if (pr && pr.success && pr.tracking) {
        const patch = {
          yalidine_tracking: pr.tracking,
          yalidine_label: pr.label || null,
          yalidine_import_id: pr.import_id ?? null,
          yalidine_status: 'En préparation',
          yalidine_status_date: nowIso(),
          yalidine_status_reason: null,
          status: 'shipped',
          updated_at: nowIso()
        };
        let saved = true;
        try { await dbUpdateOrderRow(p.row.id, patch); }
        catch (e) {
          saved = false;
          console.error(`❌ Colis ${pr.tracking} créé chez Yalidine mais NON enregistré pour la commande ${p.row.id} :`, e);
        }
        results.push({
          order_id: p.row.id, ok: true, tracking: pr.tracking, label: pr.label || null,
          labels: pr.labels || null, import_id: pr.import_id ?? null, saved,
          ...(saved ? {} : { message: `Colis créé (${pr.tracking}) mais pas enregistré en base — note le tracking !` })
        });
      } else {
        results.push({
          order_id: p.row.id, ok: false,
          message: (pr && pr.message) || yalError(r, `Erreur Yalidine (HTTP ${r.status})`)
        });
      }
    }
  }
  return results;
}

// Applique les données d'un colis Yalidine à une commande → patch BDD
function parcelPatch(row, parcel, history) {
  const newStatus = mapToOrderStatus(parcel.last_status, row.status);
  const patch = {
    yalidine_status: parcel.last_status || row.yalidine_status || null,
    yalidine_status_date: yalDateToIso(parcel.date_last_status),
    yalidine_data: parcel,
    yalidine_synced_at: nowIso()
  };
  const fee = parseFloat(parcel.delivery_fee);
  if (Number.isFinite(fee)) patch.yalidine_delivery_fee = fee;
  if (parcel.label) patch.yalidine_label = parcel.label;
  if (newStatus && newStatus !== row.status) { patch.status = newStatus; patch.updated_at = nowIso(); }
  if (Array.isArray(history)) {
    patch.yalidine_history = history.slice(0, 80);
    const latest = history.find(h => normTxt(h.status) === normTxt(parcel.last_status)) || history[0];
    patch.yalidine_status_reason = latest?.reason || null;
  }
  return patch;
}

function sortHistory(list) {
  const t = (h) => new Date(yalDateToIso(h.date_status) || 0).getTime();
  return [...list].sort((a, b) => t(b) - t(a));
}

async function fetchParcelsByTrackings(trackings) {
  const map = new Map();
  for (const part of chunk([...new Set(trackings.map(String))], 50)) {
    const list = await yalidineGetAll(`/parcels/?tracking=${part.map(encodeURIComponent).join(',')}`, 5);
    for (const p of list) if (p?.tracking) map.set(String(p.tracking), p);
  }
  return map;
}

async function fetchHistoriesByTrackings(trackings) {
  const map = new Map();
  for (const part of chunk([...new Set(trackings.map(String))], 20)) {
    const list = await yalidineGetAll(`/histories/?tracking=${part.map(encodeURIComponent).join(',')}`, 10);
    for (const h of list) {
      const t = String(h?.tracking || '');
      if (!t) continue;
      if (!map.has(t)) map.set(t, []);
      map.get(t).push(h);
    }
  }
  for (const [t, arr] of map) map.set(t, sortHistory(arr));
  return map;
}

async function fetchHistory(tracking) {
  try {
    return sortHistory(await yalidineGetAll(`/histories/${encodeURIComponent(tracking)}`, 5));
  } catch {
    const m = await fetchHistoriesByTrackings([tracking]);
    return m.get(String(tracking)) || [];
  }
}

async function refreshOrderFromYalidine(row) {
  const tracking = row.yalidine_tracking;
  const r = await yalidineRequest('GET', `/parcels/${encodeURIComponent(tracking)}`);
  if (r.status === 404) throw userError('Colis introuvable chez Yalidine (supprimé ?)', 404);
  if (r.status !== 200) throw userError(yalError(r, `Erreur Yalidine (HTTP ${r.status})`), 502);
  const parcel = unwrapOne(r.body);
  if (!parcel || !parcel.tracking) throw userError('Colis introuvable chez Yalidine', 404);
  let history = [];
  try { history = await fetchHistory(tracking); } catch (e) { console.warn('Historique Yalidine indisponible :', e.message); }
  const updated = await dbUpdateOrderRow(row.id, parcelPatch(row, parcel, history));
  return { parcel, history, row: updated || row };
}

async function pushOrderToYalidine(row, opts = {}) {
  if (!row.yalidine_tracking) return { ok: false, message: 'Pas de colis Yalidine pour cette commande' };
  if (!yalidineConfigured()) return { ok: false, message: 'Yalidine non configuré' };
  let payload;
  try { payload = await buildParcelPayload(row, opts, { forUpdate: true }); }
  catch (err) { return { ok: false, message: err.message }; }
  const r = await yalidineRequest('PATCH', `/parcels/${encodeURIComponent(row.yalidine_tracking)}`, payload);
  if (r.status < 200 || r.status >= 300) {
    return {
      ok: false,
      message: yalError(r, `Yalidine a refusé la modification (HTTP ${r.status}). Un colis n'est modifiable que tant qu'il est « En préparation ».`)
    };
  }
  let refreshed = null;
  try { refreshed = (await refreshOrderFromYalidine(row)).row; } catch { /* on garde la réponse PATCH */ }
  return { ok: true, message: 'Colis mis à jour chez Yalidine', row: refreshed };
}

// ─── Synchronisation des statuts Yalidine ────────────────────────────────────
const syncState = { running: false, lastRun: null, lastSource: null, lastResult: null, lastError: null };

async function syncOrderRows(rows) {
  const tracked = rows.filter(r => r.yalidine_tracking);
  const result = { checked: tracked.length, updated: 0, changes: [], not_found: [], errors: [] };
  if (!tracked.length) return result;

  const parcels = await fetchParcelsByTrackings(tracked.map(r => r.yalidine_tracking));
  const toUpdate = [];
  const notFoundRows = [];
  for (const row of tracked) {
    const parcel = parcels.get(String(row.yalidine_tracking));
    if (!parcel) {
      result.not_found.push({ order_id: row.id, tracking: row.yalidine_tracking });
      if (row.yalidine_status !== YAL_NOT_FOUND) notFoundRows.push(row);
      continue;
    }
    const prevDate = isPlainObject(row.yalidine_data) ? row.yalidine_data.date_last_status : undefined;
    const statusChanged = (parcel.last_status || null) !== (row.yalidine_status || null);
    const dateChanged = prevDate !== undefined && String(prevDate || '') !== String(parcel.date_last_status || '');
    const orderStatusChanged = mapToOrderStatus(parcel.last_status, row.status) !== row.status;
    if (statusChanged || dateChanged || orderStatusChanged || !row.yalidine_data) toUpdate.push({ row, parcel });
  }

  for (const row of notFoundRows) {
    try {
      await dbUpdateOrderRow(row.id, { yalidine_status: YAL_NOT_FOUND, yalidine_synced_at: nowIso() });
      result.updated++;
      result.changes.push({ order_id: row.id, name: row.customer_name, tracking: row.yalidine_tracking, from: row.yalidine_status || null, to: YAL_NOT_FOUND, status: row.status, reason: null });
    } catch (e) { result.errors.push(`${row.yalidine_tracking} : ${e.message}`); }
  }

  let histories = new Map();
  if (toUpdate.length) {
    try { histories = await fetchHistoriesByTrackings(toUpdate.map(u => u.row.yalidine_tracking)); }
    catch (e) { result.errors.push('Historiques : ' + e.message); }
  }

  for (const { row, parcel } of toUpdate) {
    const history = histories.get(String(row.yalidine_tracking));
    const patch = parcelPatch(row, parcel, history);
    const before = { yal: row.yalidine_status || null, status: row.status };
    try {
      await dbUpdateOrderRow(row.id, patch);
      result.updated++;
      if ((parcel.last_status || null) !== before.yal || (patch.status && patch.status !== before.status)) {
        result.changes.push({
          order_id: row.id, name: row.customer_name, tracking: row.yalidine_tracking,
          from: before.yal, to: parcel.last_status || null,
          status: patch.status || before.status, reason: patch.yalidine_status_reason || null
        });
      }
    } catch (e) {
      result.errors.push(`${row.yalidine_tracking} : ${e.message}`);
    }
  }
  return result;
}

async function runSync(rows, source) {
  if (syncState.running) throw userError('Une synchronisation est déjà en cours, réessaie dans quelques secondes.', 409);
  syncState.running = true;
  const started = Date.now();
  try {
    const result = await syncOrderRows(rows);
    result.duration_ms = Date.now() - started;
    syncState.lastRun = nowIso();
    syncState.lastSource = source;
    syncState.lastResult = { checked: result.checked, updated: result.updated, changes: result.changes.length, not_found: result.not_found.length, errors: result.errors.length };
    syncState.lastError = null;
    if (source !== 'manuel' && result.changes.length) console.log(`🔄 Sync Yalidine (${source}) : ${result.changes.length} changement(s) de statut`);
    return result;
  } catch (err) {
    syncState.lastError = err.message;
    syncState.lastRun = nowIso();
    syncState.lastSource = source;
    throw err;
  } finally {
    syncState.running = false;
  }
}

async function activeTrackedRows(scope = 'active') {
  const rows = await dbListOrderRows({ tracked: true, limit: scope === 'all' ? 3000 : 2000 });
  return scope === 'all' ? rows : rows.filter(r => !isFinalYalStatus(r.yalidine_status));
}

async function autoSync() {
  if (!yalidineConfigured() || syncState.running) return;
  try { await runSync(await activeTrackedRows('active'), 'auto'); }
  catch (e) { console.warn('Sync Yalidine auto échouée :', e.message); }
}

// Webhook : on regroupe les trackings reçus pendant quelques secondes puis on
// relit les colis depuis l'API (source de vérité), quel que soit le format reçu.
const webhookPending = new Set();
let webhookTimer = null;
function scheduleWebhookSync(trackings) {
  trackings.forEach(t => webhookPending.add(t));
  if (webhookTimer) return;
  webhookTimer = setTimeout(async function flush() {
    webhookTimer = null;
    if (syncState.running) { webhookTimer = setTimeout(flush, 10000); return; }
    const list = [...webhookPending];
    webhookPending.clear();
    try {
      const rows = await dbListOrderRows({ trackings: list });
      if (rows.length) await runSync(rows, 'webhook');
    } catch (e) { console.warn('Sync webhook Yalidine échouée :', e.message); }
  }, 4000);
}
function collectTrackings(node, out = new Set(), depth = 0) {
  if (!node || depth > 6 || out.size > 300) return out;
  if (Array.isArray(node)) node.forEach(n => collectTrackings(n, out, depth + 1));
  else if (typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      if (k === 'tracking' && typeof v === 'string' && v.length < 60) out.add(v.trim());
      else if (typeof v === 'object') collectTrackings(v, out, depth + 1);
    }
  }
  return out;
}

// ─── API Wilayas & Communes → utiliser /api/yalidine/wilayas et /api/yalidine/communes/:id

// ─── API Produits ───────────────────────────────────────────────────────────
app.get('/api/products', async (req, res) => {
  try { res.json(await getProducts()); } catch { res.json(productsFallback); }
});
app.get('/api/lots', async (req, res) => {
  try { res.json(await getLots()); } catch { res.json(lotsFallback); }
});
app.get('/api/products/:id', async (req, res) => {
  try {
    const product = await getProductById(req.params.id);
    if (!product) return res.status(404).json({ message: 'Produit introuvable' });
    res.json(product);
  } catch {
    const p = productsFallback.find(x => x.id === req.params.id);
    if (!p) return res.status(404).json({ message: 'Produit introuvable' });
    res.json(p);
  }
});

// ─── API Produits (Admin — CRUD) ─────────────────────────────────────────────
app.post('/api/products', authMiddleware, upload.single('image'), async (req, res) => {
  try {
    const { name, price, description, badge } = req.body || {};
    if (!name || price === undefined || price === '') return res.status(400).json({ message: 'Nom et prix requis' });
    const image_url = req.file ? await optimizeUploadedImage(req.file) : (req.body.image_url || null);
    const product = await createProduct({ name, price: parseFloat(price), description, badge, image_url });
    res.status(201).json(product);
  } catch (err) {
    console.error('Erreur createProduct:', err);
    res.status(500).json({ message: 'Erreur lors de la création du produit' });
  }
});

app.put('/api/products/:id', authMiddleware, upload.single('image'), async (req, res) => {
  try {
    const body = req.body || {};
    const fields = {};
    if (body.name !== undefined) fields.name = body.name;
    if (body.price !== undefined && body.price !== '') fields.price = parseFloat(body.price);
    if (body.description !== undefined) fields.description = body.description;
    if (body.badge !== undefined) fields.badge = body.badge;
    if (req.file) fields.image_url = await optimizeUploadedImage(req.file);
    else if (body.image_url !== undefined) fields.image_url = body.image_url;
    const product = await updateProduct(req.params.id, fields);
    if (!product) return res.status(404).json({ message: 'Produit introuvable' });
    res.json(product);
  } catch (err) {
    console.error('Erreur updateProduct:', err);
    res.status(500).json({ message: 'Erreur lors de la mise à jour du produit' });
  }
});

app.delete('/api/products/:id', authMiddleware, async (req, res) => {
  try {
    const deleted = await deleteProduct(req.params.id);
    if (!deleted) return res.status(404).json({ message: 'Produit introuvable' });
    res.json({ deleted: true });
  } catch (err) {
    console.error('Erreur deleteProduct:', err);
    res.status(500).json({ message: 'Erreur lors de la suppression du produit' });
  }
});

// ─── API Lots (Admin — CRUD) ──────────────────────────────────────────────────
app.post('/api/lots', authMiddleware, async (req, res) => {
  try {
    const { name, price, tagline, slug } = req.body || {};
    if (!name || price === undefined) return res.status(400).json({ message: 'Nom et prix requis' });
    const lot = await createLot({ name, price: parseFloat(price), tagline, slug });
    res.status(201).json(lot);
  } catch (err) {
    console.error('Erreur createLot:', err);
    res.status(500).json({ message: 'Erreur lors de la création du lot' });
  }
});

app.put('/api/lots/:id', authMiddleware, async (req, res) => {
  try {
    const body = req.body || {};
    const fields = {};
    if (body.name !== undefined) fields.name = body.name;
    if (body.price !== undefined) fields.price = parseFloat(body.price);
    if (body.tagline !== undefined) fields.tagline = body.tagline;
    if (body.slug !== undefined) fields.slug = body.slug;
    const lot = await updateLot(req.params.id, fields);
    if (!lot) return res.status(404).json({ message: 'Lot introuvable' });
    res.json(lot);
  } catch (err) {
    console.error('Erreur updateLot:', err);
    res.status(500).json({ message: 'Erreur lors de la mise à jour du lot' });
  }
});

app.delete('/api/lots/:id', authMiddleware, async (req, res) => {
  try {
    const deleted = await deleteLot(req.params.id);
    if (!deleted) return res.status(404).json({ message: 'Lot introuvable' });
    res.json({ deleted: true });
  } catch (err) {
    console.error('Erreur deleteLot:', err);
    res.status(500).json({ message: 'Erreur lors de la suppression du lot' });
  }
});

// ─── API Auth Admin ─────────────────────────────────────────────────────────
// 10 mots de passe faux par IP en 15 minutes ; une connexion réussie remet à zéro
const loginLimiter = createLimiter({ max: 10, windowMs: 15 * 60 * 1000 });
app.post('/api/auth/login', async (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) return res.status(400).json({ message: 'Email et mot de passe requis' });
  if (typeof email !== 'string' || typeof password !== 'string') return res.status(400).json({ message: 'Email et mot de passe invalides' });
  const ip = clientIp(req);
  const wait = loginLimiter.blockedFor(ip);
  if (wait) return tooMany(res, wait, 'Trop de mots de passe faux.');
  loginLimiter.hit(ip); // compté avant la vérification : des essais envoyés en même temps comptent tous
  if (supabase) {
    try {
      const { data, error } = await supabase
        .from('admins').select('email, password_hash').eq('email', email).single();
      if (error || !data) return res.status(401).json({ message: 'Identifiants incorrects' });
      const isValid = await bcrypt.compare(password, data.password_hash);
      if (isValid) {
        const token = jwt.sign({ email }, await getAdminKey(), { expiresIn: '7d' });
        loginLimiter.reset(ip);
        return res.json({ token });
      }
      return res.status(401).json({ message: 'Identifiants incorrects' });
    } catch { return res.status(500).json({ message: 'Erreur serveur' }); }
  }
  // Mode fallback (dev sans Supabase) — admin de démo : admin@nidly.dz / admin123
  const fallbackAdmin = adminsFallback.find(a => a.email === email);
  if (fallbackAdmin && await bcrypt.compare(password, fallbackAdmin.password_hash)) {
    const token = jwt.sign({ email }, await getAdminKey(), { expiresIn: '7d' });
    loginLimiter.reset(ip);
    return res.json({ token });
  }
  res.status(401).json({ message: 'Identifiants incorrects' });
});

// Le compte existe-t-il encore ? Relu en base au plus une fois par minute, pour qu'un
// admin supprimé perde son accès tout de suite au lieu de garder sa session 7 jours.
const adminSeen = new Map(); // email → { ok, exp }
async function adminExists(email) {
  if (!email) return false;
  if (!supabase) return adminsFallback.some(a => a.email === email);
  const hit = adminSeen.get(email);
  if (hit && hit.exp > Date.now()) return hit.ok;
  const { data, error } = await supabase.from('admins').select('email').eq('email', email).limit(1);
  if (error) {
    // Base injoignable : on ne met personne dehors pour ça, la session signée reste valable
    console.warn('⚠️  Vérification du compte admin impossible :', error.message);
    return true;
  }
  const ok = !!data?.length;
  adminSeen.set(email, { ok, exp: Date.now() + 60000 });
  return ok;
}
async function readAdmin(req) {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith('Bearer ')) return { message: 'Connexion admin requise' };
  let key, user;
  try { key = await getAdminKey(); }
  catch (e) { console.warn('⚠️  Clé admin illisible :', e.message); return { status: 503, message: 'Base de données injoignable, réessaie dans un instant' }; }
  try { user = jwt.verify(auth.slice(7), key); } catch { return { message: 'Token invalide' }; }
  let ok = true;
  try { ok = await adminExists(user.email); } catch (e) { console.warn('⚠️  Vérification du compte admin impossible :', e.message); }
  return ok ? { user } : { message: 'Ce compte admin n\'existe plus' };
}
async function authMiddleware(req, res, next) {
  const { user, message, status } = await readAdmin(req);
  if (!user) return res.status(status || 401).json({ message });
  req.user = user;
  next();
}

// ─── API Admins ─────────────────────────────────────────────────────────────
app.get('/api/admins', authMiddleware, async (req, res) => {
  try {
    if (supabase) {
      const { data, error } = await supabase.from('admins').select('*').order('created_at', { ascending: true });
      if (error) throw error;
      res.json((data || []).map(({ password_hash, ...rest }) => rest));
    } else {
      res.json(adminsFallback.map(({ password_hash, ...rest }) => rest));
    }
  } catch (err) {
    console.error('Erreur getAdmins:', err);
    res.status(500).json({ message: 'Erreur lors du chargement des admins' });
  }
});

app.post('/api/admins', authMiddleware, async (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) return res.status(400).json({ message: 'Email et mot de passe requis' });
  if (password.length < 6) return res.status(400).json({ message: 'Mot de passe trop court (6 caractères min.)' });
  try {
    const password_hash = await bcrypt.hash(password, 10);
    if (supabase) {
      const { data: existing } = await supabase.from('admins').select('email').eq('email', email).single();
      if (existing) return res.status(409).json({ message: 'Cet email est déjà utilisé' });
      const { data, error } = await supabase.from('admins').insert({ email, password_hash }).select().single();
      if (error) throw error;
      adminSeen.delete(email);
      const { password_hash: _drop, ...safe } = data;
      return res.status(201).json(safe);
    }
    if (adminsFallback.find(a => a.email === email)) return res.status(409).json({ message: 'Cet email est déjà utilisé' });
    adminsFallback.push({ email, password_hash, created_at: new Date().toISOString() });
    res.status(201).json({ email });
  } catch (err) {
    console.error('Erreur createAdmin:', err);
    res.status(500).json({ message: "Erreur lors de la création de l'admin" });
  }
});

app.delete('/api/admins/:email', authMiddleware, async (req, res) => {
  const email = decodeURIComponent(req.params.email);
  try {
    if (supabase) {
      const { count } = await supabase.from('admins').select('*', { count: 'exact', head: true });
      if ((count || 0) <= 1) return res.status(400).json({ message: 'Impossible de supprimer le dernier admin' });
      const { error } = await supabase.from('admins').delete().eq('email', email);
      if (error) throw error;
      adminSeen.delete(email);
      return res.json({ deleted: true });
    }
    if (adminsFallback.length <= 1) return res.status(400).json({ message: 'Impossible de supprimer le dernier admin' });
    const idx = adminsFallback.findIndex(a => a.email === email);
    if (idx === -1) return res.status(404).json({ message: 'Admin introuvable' });
    adminsFallback.splice(idx, 1);
    res.json({ deleted: true });
  } catch (err) {
    console.error('Erreur deleteAdmin:', err);
    res.status(500).json({ message: "Erreur lors de la suppression de l'admin" });
  }
});

// ─── API Statistiques ────────────────────────────────────────────────────────
app.get('/api/stats', authMiddleware, async (req, res) => {
  try {
    let orders = [];
    if (supabase) {
      const { data, error } = await supabase
        .from('orders')
        .select('status, total_amount, shipping_price, items, wilaya_name, created_at, yalidine_tracking')
        .limit(5000);
      if (error) throw error;
      orders = data || [];
    } else {
      orders = ordersFallback;
    }
    res.json(computeStats(orders));
  } catch (err) {
    console.error('Erreur stats:', err);
    res.status(500).json({ message: 'Erreur lors du calcul des statistiques' });
  }
});

// ─── API Réglages ────────────────────────────────────────────────────────────
app.get('/api/settings', authMiddleware, async (req, res) => {
  try { res.json({ settings: await getSettings(), defaults: DEFAULT_SETTINGS, persisted: settingsPersisted }); }
  catch (err) { sendError(res, err, 'Erreur chargement réglages'); }
});
app.put('/api/settings', authMiddleware, async (req, res) => {
  try {
    const settings = await saveSettings(req.body?.settings || req.body || {});
    res.json({ settings, persisted: settingsPersisted });
  } catch (err) { sendError(res, err, 'Erreur sauvegarde réglages'); }
});

// ─── API Commandes (Admin) ──────────────────────────────────────────────────
app.get('/api/orders', authMiddleware, async (req, res) => {
  try {
    const limit = Math.min(3000, Math.max(1, parseInt(req.query.limit, 10) || 500));
    const rows = await dbListOrderRows({ limit, tracked: req.query.tracked === '1' });
    res.json(rows.map(rowToOrder));
  } catch (err) {
    sendError(res, err, 'Erreur lors du chargement des commandes');
  }
});

app.get('/api/orders/:id', authMiddleware, async (req, res) => {
  try {
    const row = await dbGetOrderRow(req.params.id);
    if (!row) return res.status(404).json({ message: 'Commande introuvable' });
    res.json({ ...rowToOrder(row), yalidine_data: row.yalidine_data || null, yalidine_history: row.yalidine_history || [] });
  } catch (err) { sendError(res, err, 'Erreur chargement commande'); }
});

// Modification complète d'une commande (avant ou après envoi à Yalidine)
app.put('/api/orders/:id', authMiddleware, async (req, res) => {
  try {
    const row = await dbGetOrderRow(req.params.id);
    if (!row) return res.status(404).json({ message: 'Commande introuvable' });
    const b = req.body || {};
    const patch = {};

    if (b.customer && typeof b.customer === 'object') {
      if (b.customer.name !== undefined) {
        const name = strOrNull(b.customer.name, 120);
        if (!name) return res.status(400).json({ message: 'Le nom du client est requis' });
        patch.customer_name = name;
      }
      if (b.customer.phone !== undefined) {
        const phone = strOrNull(b.customer.phone, 40);
        if (!phone) return res.status(400).json({ message: 'Le téléphone est requis' });
        patch.customer_phone = phone;
      }
      if (b.customer.address !== undefined) patch.customer_address = strOrNull(b.customer.address, 300) || '';
    }
    for (const k of ['wilaya_id', 'commune_id', 'stopdesk_id']) if (b[k] !== undefined) patch[k] = toInt(b[k]);
    for (const k of ['wilaya_name', 'commune_name', 'stopdesk_name']) if (b[k] !== undefined) patch[k] = strOrNull(b[k], 150);
    if (b.notes !== undefined) patch.notes = strOrNull(b.notes, 1000);
    if (b.payment_method !== undefined) patch.payment_method = normPaymentMethod(b.payment_method);
    if (b.shipping_type !== undefined) patch.shipping_type = b.shipping_type === 'maison' ? 'maison' : 'desk';
    if ((patch.shipping_type || row.shipping_type) === 'maison' && b.shipping_type !== undefined) {
      patch.stopdesk_id = null;
      patch.stopdesk_name = null;
    }
    if (b.shipping_price !== undefined) patch.shipping_price = Math.max(0, Math.round(Number(b.shipping_price) || 0));
    if (b.items !== undefined) {
      const items = sanitizeItems(b.items);
      if (!items.length) return res.status(400).json({ message: 'La commande doit contenir au moins un article' });
      patch.items = items;
    }
    if (b.status !== undefined) {
      if (!VALID_STATUSES.includes(b.status)) return res.status(400).json({ message: 'Statut invalide' });
      patch.status = b.status;
    }
    const items = patch.items || row.items || [];
    const shipping = patch.shipping_price !== undefined ? patch.shipping_price : (Number(row.shipping_price) || 0);
    patch.total_amount = itemsSubtotal(items) + shipping;
    patch.updated_at = nowIso();

    const updated = await dbUpdateOrderRow(row.id, patch);
    let yalidine = null;
    let finalRow = updated;
    if (b.sync_yalidine && updated?.yalidine_tracking) {
      yalidine = await pushOrderToYalidine(updated, b.parcel_options || {});
      if (yalidine.row) finalRow = yalidine.row;
      delete yalidine.row;
    }
    res.json({ order: rowToOrder(finalRow || updated), yalidine });
  } catch (err) { sendError(res, err, 'Erreur lors de la modification de la commande'); }
});

app.patch('/api/orders/:id/status', authMiddleware, async (req, res) => {
  const { status } = req.body || {};
  if (!VALID_STATUSES.includes(status)) return res.status(400).json({ message: 'Statut invalide' });
  try {
    const updated = await dbUpdateOrderRow(req.params.id, { status, updated_at: nowIso() });
    if (!updated) return res.status(404).json({ message: 'Commande introuvable' });
    res.json(rowToOrder(updated));
  } catch (err) { sendError(res, err, 'Erreur mise à jour statut'); }
});

// Changement de statut en masse
app.post('/api/orders/bulk-status', authMiddleware, async (req, res) => {
  const { order_ids, status, only_from } = req.body || {};
  if (!VALID_STATUSES.includes(status)) return res.status(400).json({ message: 'Statut invalide' });
  if (!Array.isArray(order_ids) || !order_ids.length) return res.status(400).json({ message: 'Aucune commande' });
  try {
    const rows = await dbListOrderRows({ ids: order_ids.slice(0, 1000) });
    const results = [];
    for (const row of rows) {
      if (Array.isArray(only_from) && !only_from.includes(row.status)) {
        results.push({ order_id: row.id, ok: false, skipped: true, message: 'Ignorée' });
        continue;
      }
      try {
        await dbUpdateOrderRow(row.id, { status, updated_at: nowIso() });
        results.push({ order_id: row.id, ok: true });
      } catch (e) { results.push({ order_id: row.id, ok: false, message: e.message }); }
    }
    res.json({ results, updated: results.filter(r => r.ok).length });
  } catch (err) { sendError(res, err, 'Erreur mise à jour en masse'); }
});

// ─── API Confirmation client (PUBLIQUE, sans auth) ───────────────────────────
// Déclenchée quand le client clique sur "Envoyer la confirmation" WhatsApp/Viber
// dans cart.html. Volontairement limitée : ne fait QUE pending → confirmed.
const confirmLimiter = createLimiter({ max: 60, windowMs: 10 * 60 * 1000 });
app.post('/api/orders/:id/confirm', limitByIp(confirmLimiter, 'Trop de demandes.'), async (req, res) => {
  try {
    const row = await dbGetOrderRow(req.params.id);
    if (!row) return res.status(404).json({ message: 'Commande introuvable' });
    if (row.status !== 'pending') return res.json({ ok: true, alreadyHandled: true, status: row.status });
    const updated = await dbUpdateOrderRow(row.id, { status: 'confirmed', updated_at: nowIso() });
    res.json({ ok: true, status: updated?.status || 'confirmed' });
  } catch (err) {
    console.error('Erreur confirm order:', err);
    res.status(500).json({ message: 'Erreur serveur' });
  }
});

app.delete('/api/orders/:id', authMiddleware, async (req, res) => {
  try {
    const deleted = await dbDeleteOrderRow(req.params.id);
    if (!deleted) return res.status(404).json({ message: 'Introuvable' });
    res.json({ deleted: true });
  } catch (err) { sendError(res, err, 'Erreur lors de la suppression'); }
});

// ─── API Création commande (Front + admin) ──────────────────────────────────
// Catalogue de la boutique, ou null si la base ne répond pas
async function loadCatalog() {
  if (!supabase) return [...lotsFallback, ...productsFallback];
  const [lots, products] = await Promise.all([
    supabase.from('product_lots').select('id, name, price'),
    supabase.from('products').select('id, name, price')
  ]);
  if (lots.error || products.error) {
    console.warn('⚠️  Catalogue illisible :', (lots.error || products.error).message);
    return null;
  }
  return [...(lots.data || []), ...(products.data || [])];
}
// Prix de livraison affiché au panier (même calcul que getPrixYalidine dans cart.html).
// null si Yalidine ne répond pas vite : la commande passe quand même.
const CART_FROM_WILAYA_ID = 6; // = FROM_WILAYA_ID de cart.html
async function cartShippingPrice(wilayaId, communeId, type) {
  if (!wilayaId || !communeId || !yalidineConfigured()) return null;
  try {
    const fees = await Promise.race([getFees(CART_FROM_WILAYA_ID, wilayaId), sleep(3000).then(() => null)]);
    const e = fees?.per_commune?.[String(communeId)];
    if (!e) return null;
    const p = type === 'maison' ? (e.express_home || e.economic_home) : (e.express_desk || e.economic_desk);
    return Number(p) > 0 ? Math.round(Number(p)) : null;
  } catch { return null; }
}
const orderIpLimiter = createLimiter({ max: 30, windowMs: 10 * 60 * 1000 });
const orderPhoneLimiter = createLimiter({ max: 6, windowMs: 60 * 60 * 1000 });

app.post('/api/orders', async (req, res) => {
  // Avec une connexion admin : prix, articles et paiement libres. Sans : commande du site, tout est vérifié.
  let isAdmin = false;
  if (req.headers.authorization) {
    const { user, message, status } = await readAdmin(req);
    if (!user) return res.status(status || 401).json({ message });
    isAdmin = true;
  }
  const b = req.body || {};
  let items = sanitizeItems(b.items);
  if (!items.length) return res.status(400).json({ message: 'Panier vide' });
  const name = strOrNull(b.customer?.name, 120);
  const phone = strOrNull(b.customer?.phone, 40);
  if (!name || !phone) return res.status(400).json({ message: 'Nom et téléphone requis' });
  let shippingPrice = Math.max(0, Math.round(Number(b.shipping_price) || 0));
  const shippingType = b.shipping_type === 'maison' ? 'maison' : 'desk';
  let notes = strOrNull(b.notes, 1000);
  if (!isAdmin) {
    const ip = clientIp(req);
    const phoneKey = toLocalPhone(phone);
    const wait = Math.max(orderIpLimiter.blockedFor(ip), orderPhoneLimiter.blockedFor(phoneKey));
    if (wait) return tooMany(res, wait, 'Trop de commandes envoyées.');
    orderIpLimiter.hit(ip);
    orderPhoneLimiter.hit(phoneKey);
  }
  try {
    if (!isAdmin) {
      const [catalog, fee] = await Promise.all([
        loadCatalog().catch(() => null),
        cartShippingPrice(toInt(b.wilaya_id), toInt(b.commune_id), shippingType)
      ]);
      const checked = priceItems(items, catalog);
      items = checked.items;
      if (fee !== null && fee !== shippingPrice) {
        checked.notes.push(`livraison corrigée (${shippingPrice} → ${fee} DA)`);
        shippingPrice = fee;
      }
      // La mention « Payé par BaridiMob » dans les notes est réservée à l'admin
      while (notes && PAYMENT_NOTE_RE.test(notes)) notes = strOrNull(notes.replace(PAYMENT_NOTE_RE, ''), 1000);
      if (checked.notes.length) notes = `⚠️ Contrôle du site : ${checked.notes.join(' ; ')}`.slice(0, 700) + (notes ? ` — Note de la cliente : ${notes}` : '');
    }
    const row = await dbInsertOrderRow({
      status: 'pending',
      customer_name: name,
      customer_phone: phone,
      customer_address: strOrNull(b.customer?.address, 300) || '',
      wilaya_id: toInt(b.wilaya_id),
      commune_id: toInt(b.commune_id),
      wilaya_name: strOrNull(b.wilaya_name, 150),
      commune_name: strOrNull(b.commune_name, 150),
      stopdesk_id: shippingType === 'desk' ? toInt(b.stopdesk_id) : null,
      stopdesk_name: shippingType === 'desk' ? strOrNull(b.stopdesk_name, 150) : null,
      shipping_price: shippingPrice,
      shipping_type: shippingType,
      total_amount: itemsSubtotal(items) + shippingPrice,
      items,
      notes,
      payment_method: isAdmin ? normPaymentMethod(b.payment_method) : publicPaymentMethod(b.payment_method)
    });
    const order = rowToOrder(row);
    // Notification push sur les appareils de l'admin (commandes BaridiMob seulement)
    if (order.payment_method === 'baridimob') await push.notifyBaridiOrder(order);
    res.status(201).json(order);
  } catch (err) {
    console.error('Erreur création commande:', err);
    res.status(500).json({ message: 'Erreur lors de la création de la commande' });
  }
});

// ──────────────────────────────────────────────────────────────────────────────
// ─── API Yalidine ─────────────────────────────────────────────────────────────
// ──────────────────────────────────────────────────────────────────────────────

// Routes publiques du panier : elles consomment le quota Yalidine quand le cache est vide
const refLimit = limitByIp(createLimiter({ max: 600, windowMs: 10 * 60 * 1000 }), 'Trop de demandes.');
const validWilaya = (id) => id > 0 && id <= 99;

// GET /api/yalidine/wilayas — wilayas Yalidine triées A→Z (en cache)
app.get('/api/yalidine/wilayas', refLimit, async (req, res) => {
  try {
    const list = await getWilayas();
    res.json({ data: list, total_data: list.length, has_more: false });
  } catch (err) {
    res.status(err.status === 401 ? 502 : (err.status || 502)).json({ message: 'Erreur connexion Yalidine : ' + err.message, data: [] });
  }
});

// GET /api/yalidine/communes/:wilaya_id — communes triées A→Z (en cache)
app.get('/api/yalidine/communes/:wilaya_id', refLimit, async (req, res) => {
  const wid = toInt(req.params.wilaya_id);
  if (!validWilaya(wid)) return res.status(400).json({ message: 'wilaya_id invalide', data: [] });
  try {
    const list = await getCommunes(wid);
    res.json({ data: list, total_data: list.length, has_more: false });
  } catch (err) {
    res.status(err.status === 401 ? 502 : (err.status || 502)).json({ message: 'Erreur connexion Yalidine : ' + err.message, data: [] });
  }
});

// GET /api/yalidine/centers?wilaya_id=X — bureaux stop desk triés A→Z (en cache)
app.get('/api/yalidine/centers', refLimit, async (req, res) => {
  const wid = req.query.wilaya_id ? toInt(req.query.wilaya_id) : null;
  if (req.query.wilaya_id && !validWilaya(wid)) return res.status(400).json({ message: 'wilaya_id invalide', data: [] });
  try {
    const list = await getCenters(wid);
    res.json({ data: list, total_data: list.length, has_more: false });
  } catch (err) {
    res.status(err.status === 401 ? 502 : (err.status || 502)).json({ message: 'Erreur connexion Yalidine : ' + err.message, data: [] });
  }
});

// GET /api/yalidine/fees — tarifs entre wilayas (en cache)
app.get('/api/yalidine/fees', refLimit, async (req, res) => {
  const from = toInt(req.query.from_wilaya_id) || YALIDINE_FROM_WILAYA_ID;
  const to = toInt(req.query.to_wilaya_id);
  if (!to) return res.status(400).json({ message: 'to_wilaya_id requis' });
  if (!validWilaya(from) || !validWilaya(to)) return res.status(400).json({ message: 'wilaya_id invalide' });
  try {
    res.json(await getFees(from, to));
  } catch (err) {
    res.status(err.status === 401 ? 502 : (err.status || 502)).json({ message: 'Erreur connexion Yalidine : ' + err.message });
  }
});

// POST /api/yalidine/cache/clear — vider le cache wilayas/communes/bureaux/tarifs
app.post('/api/yalidine/cache/clear', authMiddleware, (req, res) => {
  const n = refCache.size;
  refCache.clear();
  res.json({ cleared: n });
});

// POST /api/orders/:id/yalidine — créer le colis Yalidine d'une commande
app.post('/api/orders/:id/yalidine', authMiddleware, async (req, res) => {
  if (!yalidineConfigured()) return res.status(503).json({ message: 'Yalidine non configuré (YALIDINE_API_ID / YALIDINE_API_TOKEN manquants)' });
  try {
    const row = await dbGetOrderRow(req.params.id);
    if (!row) return res.status(404).json({ message: 'Commande introuvable' });
    if (row.yalidine_tracking) return res.status(409).json({ message: 'Déjà envoyée à Yalidine', tracking: row.yalidine_tracking });
    if (row.status === 'cancelled') return res.status(400).json({ message: 'Commande annulée' });
    const [result] = await createParcelsForRows([row], req.body || {});
    if (!result?.ok) return res.status(400).json({ message: result?.message || 'Erreur Yalidine lors de la création du colis' });
    const updated = await dbGetOrderRow(row.id);
    res.json({ success: true, ...result, order: updated ? rowToOrder(updated) : null });
  } catch (err) { sendError(res, err, 'Erreur connexion Yalidine'); }
});

// POST /api/yalidine/bulk-create — créer les colis de plusieurs commandes d'un coup
// body : { order_ids: [...], confirm_pending: true, options: { weight, length, ... } }
app.post('/api/yalidine/bulk-create', authMiddleware, async (req, res) => {
  if (!yalidineConfigured()) return res.status(503).json({ message: 'Yalidine non configuré' });
  const { order_ids, confirm_pending = true, options = {} } = req.body || {};
  if (!Array.isArray(order_ids) || !order_ids.length) return res.status(400).json({ message: 'Aucune commande sélectionnée' });
  try {
    const ids = [...new Set(order_ids.map(String))].slice(0, 300);
    const rows = await dbListOrderRows({ ids });
    const byId = new Map(rows.map(r => [String(r.id), r]));
    const results = [];
    const toSend = [];
    for (const id of ids) {
      const row = byId.get(id);
      if (!row) { results.push({ order_id: id, ok: false, skipped: true, message: 'Commande introuvable' }); continue; }
      if (row.yalidine_tracking) { results.push({ order_id: id, ok: false, skipped: true, message: `Déjà envoyée (${row.yalidine_tracking})` }); continue; }
      if (row.status === 'cancelled') { results.push({ order_id: id, ok: false, skipped: true, message: 'Annulée' }); continue; }
      if (row.status === 'pending') {
        if (!confirm_pending) { results.push({ order_id: id, ok: false, skipped: true, message: 'En attente (non confirmée)' }); continue; }
        try { await dbUpdateOrderRow(row.id, { status: 'confirmed', updated_at: nowIso() }); row.status = 'confirmed'; }
        catch (e) { results.push({ order_id: id, ok: false, message: 'Confirmation impossible : ' + e.message }); continue; }
      }
      toSend.push(row);
    }
    results.push(...await createParcelsForRows(toSend, options));
    const order = new Map(ids.map((id, i) => [id, i]));
    results.sort((a, b) => (order.get(String(a.order_id)) ?? 0) - (order.get(String(b.order_id)) ?? 0));
    const names = new Map(rows.map(r => [String(r.id), r.customer_name]));
    results.forEach(r => { r.name = names.get(String(r.order_id)) || null; });
    res.json({
      results,
      labels: results.find(r => r.labels)?.labels || null,
      summary: {
        ok: results.filter(r => r.ok).length,
        failed: results.filter(r => !r.ok && !r.skipped).length,
        skipped: results.filter(r => r.skipped).length
      }
    });
  } catch (err) { sendError(res, err, 'Erreur création des colis'); }
});

// PATCH /api/orders/:id/yalidine — renvoyer les infos de la commande vers le colis Yalidine
app.patch('/api/orders/:id/yalidine', authMiddleware, async (req, res) => {
  try {
    const row = await dbGetOrderRow(req.params.id);
    if (!row) return res.status(404).json({ message: 'Commande introuvable' });
    const result = await pushOrderToYalidine(row, req.body || {});
    if (!result.ok) return res.status(400).json({ message: result.message });
    res.json({ ok: true, message: result.message, order: rowToOrder(result.row || row) });
  } catch (err) { sendError(res, err, 'Erreur mise à jour Yalidine'); }
});

// GET /api/orders/:id/yalidine/status — relire le colis + son historique depuis Yalidine
app.get('/api/orders/:id/yalidine/status', authMiddleware, async (req, res) => {
  try {
    const row = await dbGetOrderRow(req.params.id);
    if (!row) return res.status(404).json({ message: 'Commande introuvable' });
    if (!row.yalidine_tracking) return res.status(404).json({ message: 'Pas de tracking Yalidine pour cette commande' });
    const { parcel, history, row: updated } = await refreshOrderFromYalidine(row);
    res.json({
      tracking: row.yalidine_tracking,
      last_status: parcel.last_status || null,
      group: yalStatusGroup(parcel.last_status),
      parcel, history,
      order: rowToOrder(updated)
    });
  } catch (err) { sendError(res, err, 'Erreur Yalidine'); }
});

// DELETE /api/orders/:id/yalidine — supprimer le colis Yalidine (possible si "En préparation")
app.delete('/api/orders/:id/yalidine', authMiddleware, async (req, res) => {
  try {
    const row = await dbGetOrderRow(req.params.id);
    if (!row) return res.status(404).json({ message: 'Commande introuvable' });
    const tracking = row.yalidine_tracking;
    if (!tracking) return res.status(404).json({ message: 'Pas de tracking Yalidine pour cette commande' });
    const r = await yalidineRequest('DELETE', `/parcels/${encodeURIComponent(tracking)}`);
    const one = unwrapOne(r.body);
    const ok = r.status >= 200 && r.status < 300 && !(one && one.deleted === false);
    if (!ok && r.status !== 404) {
      return res.status(400).json({ message: yalError(r, 'Suppression refusée par Yalidine (le colis n\'est plus « En préparation » ?)') });
    }
    await dbUpdateOrderRow(row.id, {
      yalidine_tracking: null, yalidine_label: null, yalidine_import_id: null, yalidine_status: null,
      yalidine_status_date: null, yalidine_status_reason: null, yalidine_data: null, yalidine_history: null,
      yalidine_delivery_fee: null, yalidine_synced_at: null,
      status: row.status === 'cancelled' ? 'cancelled' : 'confirmed',
      updated_at: nowIso()
    });
    res.json({ deleted: true, tracking, already_absent: r.status === 404 });
  } catch (err) { sendError(res, err, 'Erreur Yalidine'); }
});

// POST /api/yalidine/sync — met à jour les statuts de tous les colis en cours
// body : { order_ids?: [...], scope?: 'active' | 'all' }
app.post('/api/yalidine/sync', authMiddleware, async (req, res) => {
  if (!yalidineConfigured()) return res.status(503).json({ message: 'Yalidine non configuré' });
  try {
    const { order_ids, scope = 'active' } = req.body || {};
    const rows = Array.isArray(order_ids) && order_ids.length
      ? await dbListOrderRows({ ids: order_ids.slice(0, 2000) })
      : await activeTrackedRows(scope === 'all' ? 'all' : 'active');
    const result = await runSync(rows, 'manuel');
    res.json(result);
  } catch (err) { sendError(res, err, 'Erreur synchronisation Yalidine'); }
});

// Webhook Yalidine (à déclarer dans ton espace Yalidine/Guepex → Webhooks)
app.get('/api/yalidine/webhook', (req, res) => {
  if (req.query.crc_token) return res.type('text/plain').send(String(req.query.crc_token));
  res.json({ ok: true });
});
app.post('/api/yalidine/webhook', (req, res) => {
  if (YALIDINE_WEBHOOK_SECRET) {
    const sig = String(req.get('x-yalidine-signature') || '');
    const expected = crypto.createHmac('sha256', YALIDINE_WEBHOOK_SECRET).update(req.rawBody || Buffer.from('')).digest('hex');
    const valid = sig.length === expected.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
    if (!valid) return res.status(401).json({ message: 'Signature invalide' });
  }
  res.json({ received: true });
  const trackings = [...collectTrackings(req.body)];
  if (trackings.length && yalidineConfigured()) scheduleWebhookSync(trackings);
});

// GET /api/yalidine/label-proxy — proxy de téléchargement d'un bordereau Yalidine
// Le PDF est hébergé chez Yalidine (cross-origin) : on le renvoie avec
// Content-Disposition: attachment pour forcer un vrai téléchargement.
function isPublicHttpsUrl(parsed) {
  const host = parsed.hostname;
  const isPrivateHost =
    host === 'localhost' || host === '0.0.0.0' ||
    /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) || /^169\.254\./.test(host) || host.endsWith('.internal');
  return parsed.protocol === 'https:' && !isPrivateHost;
}
app.get('/api/yalidine/label-proxy', authMiddleware, (req, res) => {
  const labelUrl = req.query.url;
  if (!labelUrl) return res.status(400).json({ message: 'Paramètre url manquant' });
  let parsed;
  try { parsed = new URL(labelUrl); }
  catch { return res.status(400).json({ message: 'URL invalide' }); }
  if (!isPublicHttpsUrl(parsed)) return res.status(400).json({ message: 'URL non autorisée' });

  const filename = String(req.query.filename || `bordereau-${Date.now()}.pdf`).replace(/[^\w.\-]/g, '_').slice(0, 80);
  const fetchUrl = (u, redirectsLeft) => {
    const upstreamReq = https.get(u.href, (upstream) => {
      const code = upstream.statusCode || 0;
      if (code >= 300 && code < 400 && upstream.headers.location && redirectsLeft > 0) {
        upstream.resume();
        let next;
        try { next = new URL(upstream.headers.location, u); } catch { return res.status(502).json({ message: 'Redirection invalide' }); }
        if (!isPublicHttpsUrl(next)) return res.status(400).json({ message: 'Redirection non autorisée' });
        return fetchUrl(next, redirectsLeft - 1);
      }
      if (code >= 400) {
        upstream.resume();
        return res.status(502).json({ message: 'Erreur lors du téléchargement du bordereau chez Yalidine' });
      }
      res.setHeader('Content-Type', upstream.headers['content-type'] || 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      upstream.pipe(res);
    });
    upstreamReq.setTimeout(30000, () => upstreamReq.destroy(new Error('délai dépassé')));
    upstreamReq.on('error', (err) => {
      if (!res.headersSent) res.status(500).json({ message: 'Erreur connexion au fichier Yalidine', error: err.message });
    });
  };
  fetchUrl(parsed, 3);
});

// ─── WhatsApp Cloud API (confirmations, page Messages, webhooks) ─────────────
const whatsapp = require('./server/whatsapp')(app, {
  supabase, authMiddleware, getSettings, dbGetOrderRow, dbListOrderRows, rowToOrder
});

// ─── SMS via un téléphone Android (SMS Gateway for Android) ─────────────────
const sms = require('./server/sms')(app, { authMiddleware, getSettings, dbGetOrderRow, rowToOrder });

// ─── Notifications push (nouvelles commandes BaridiMob) ──────────────────────
const push = require('./server/push')(app, { supabase, authMiddleware });

// ─── Config (état Yalidine, synchro, base de données) ───────────────────────
app.get('/api/config', authMiddleware, async (req, res) => {
  if (!schemaStatus.checked || req.query.recheck === '1') {
    try { await checkSchema(); } catch { /* ignore */ }
  }
  res.json({
    yalidine_configured: yalidineConfigured(),
    yalidine_from_wilaya: YALIDINE_FROM_WILAYA,
    yalidine_from_wilaya_id: YALIDINE_FROM_WILAYA_ID,
    yalidine_api_host: (() => { try { return new URL(YALIDINE_BASE_URL).host; } catch { return YALIDINE_BASE_URL; } })(),
    auto_sync_minutes: YALIDINE_AUTO_SYNC_MINUTES,
    webhook_secret_set: !!YALIDINE_WEBHOOK_SECRET,
    sync: { ...syncState },
    quota: yalQuota,
    database: !!supabase,
    schema: schemaStatus,
    settings_persisted: settingsPersisted
  });
});

app.listen(PORT, () => {
  console.log(`✅ Nidly API sur http://localhost:${PORT}`);
  if (supabase) {
    console.log('✅ Supabase connecté');
    checkSchema().then(s => {
      if (!s.ordersColumnsOk || !s.settingsTableOk) {
        console.warn('⚠️  Migration manquante : exécute supabase-migration-yalidine.sql dans Supabase (SQL Editor)');
      }
    }).catch(() => {});
  } else console.log('⚠️  Mode fallback (pas de Supabase)');
  if (yalidineConfigured()) {
    console.log(`✅ Yalidine configuré (${YALIDINE_BASE_URL}, expéditeur : ${YALIDINE_FROM_WILAYA})`);
    if (YALIDINE_AUTO_SYNC_MINUTES > 0) {
      setTimeout(autoSync, 60 * 1000);
      setInterval(autoSync, YALIDINE_AUTO_SYNC_MINUTES * 60 * 1000);
      console.log(`🔄 Synchro auto des statuts Yalidine toutes les ${YALIDINE_AUTO_SYNC_MINUTES} min`);
    }
  } else {
    console.log('⚠️  Yalidine non configuré (ajoutez YALIDINE_API_ID et YALIDINE_API_TOKEN dans .env)');
  }
});
