// ─── WhatsApp Cloud API (Meta) ───────────────────────────────────────────────
// Envoi des confirmations de commande, boîte de réception (page admin « Messages »),
// webhooks (messages entrants + statuts envoyé / délivré / lu), médias et vocaux.
//
// Variables d'environnement (voir .env.example) :
//   WHATSAPP_TOKEN            token d'accès (utilisateur système, permanent)
//   WHATSAPP_PHONE_NUMBER_ID  « Phone Number ID » du numéro expéditeur
//   WHATSAPP_WABA_ID          « ID du compte de messagerie » (pour lister les modèles)
//   WHATSAPP_VERIFY_TOKEN     texte libre, à recopier dans Meta > Webhooks > « Vérifier le token »
//   WHATSAPP_APP_SECRET       clé secrète de l'app Meta (vérifie que les webhooks viennent bien de Meta)
//   WHATSAPP_API_VERSION      optionnel (défaut v25.0)

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const multer = require('multer');

const WA = {
  token: (process.env.WHATSAPP_TOKEN || '').trim(),
  phoneId: (process.env.WHATSAPP_PHONE_NUMBER_ID || '').trim(),
  wabaId: (process.env.WHATSAPP_WABA_ID || '').trim(),
  verifyToken: (process.env.WHATSAPP_VERIFY_TOKEN || '').trim(),
  appSecret: (process.env.WHATSAPP_APP_SECRET || '').trim(),
  version: (process.env.WHATSAPP_API_VERSION || 'v25.0').trim()
};
const GRAPH = `https://graph.facebook.com/${WA.version}`;
const configured = () => !!(WA.token && WA.phoneId);
const WINDOW_MS = 24 * 3600 * 1000;
const KINDS = ['confirm', 'reminder', 'shipped', 'delivery', 'stopdesk', 'no_answer', 'custom'];
const STATUS_RANK = { sent: 1, delivered: 2, read: 3 };

const DEFAULT_WA_CONFIG = {
  // Modèles Meta (approuvés dans WhatsApp Manager) utilisés quand la fenêtre de 24 h est fermée.
  // params = variables envoyées dans l'ordre {{1}}, {{2}}, ...
  templates: {
    confirm: { name: '', language: 'fr', params: ['prenom', 'articles_ligne', 'total', 'livraison_ligne'], header_image: '' }
  },
  // Quand la cliente vous a écrit dans les dernières 24 h, on envoie le texte libre
  // de Réglages > Modèles de messages (plus personnel et gratuit).
  prefer_text_in_window: true
};

const nowIso = () => new Date().toISOString();
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
function isPlainObject(v) { return v && typeof v === 'object' && !Array.isArray(v); }
function userError(message, status = 400) { const e = new Error(message); e.status = status; e.expose = true; return e; }
function sendError(res, err, fallback = 'Erreur serveur') {
  if (err && err.expose) return res.status(err.status || 400).json({ message: err.message, code: err.code });
  console.error('[WhatsApp]', fallback, err);
  res.status(500).json({ message: fallback });
}

// 0551901977 / +213 551 90 19 77 / 00213… → 213551901977
function toWaId(phone) {
  let d = String(phone || '').replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('0') && d.length === 10) d = '213' + d.slice(1);
  else if (d.length === 9 && /^[5-7]/.test(d)) d = '213' + d;
  return d.length >= 11 && d.length <= 15 ? d : '';
}
// Variantes possibles d'un même numéro telles qu'enregistrées dans orders.customer_phone
function phoneVariants(waId) {
  const d = String(waId || '').replace(/\D/g, '');
  const out = new Set([d, '+' + d]);
  if (d.startsWith('213') && d.length === 12) {
    const local = '0' + d.slice(3);
    out.add(local); out.add(d.slice(3));
    out.add(`${local.slice(0, 4)} ${local.slice(4, 6)} ${local.slice(6, 8)} ${local.slice(8)}`);
  }
  return [...out];
}
function fmtNum(n) { return Math.round(Number(n) || 0).toLocaleString('fr-FR').replace(/ | /g, ' '); }
// Les paramètres de modèles Meta ne peuvent pas contenir de retour à la ligne ni 4+ espaces
function oneLine(s, max = 900) {
  return String(s ?? '').replace(/\s*\n+\s*/g, ' · ').replace(/\s{2,}/g, ' ').trim().slice(0, max) || '-';
}
function fillTemplate(tpl, vars) {
  return String(tpl || '')
    .replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined ? vars[k] : m))
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

// Même logique que orderVars() côté admin (admin-common.js), + variantes « sur une ligne »
function orderVars(o, s) {
  const c = o.customer || {};
  const name = String(c.name || '').trim();
  const isDesk = o.shipping_type !== 'maison';
  const bureau = o.stopdesk_name || o.yalidine_info?.stopdesk_name || '';
  const tracking = o.yalidine_tracking || '';
  const items = o.items || [];
  const subtotal = items.reduce((t, i) => t + (Number(i.price) || 0) * (Number(i.qty) || 0), 0);
  const trackLink = tracking && s.tracking_url ? s.tracking_url.replace(/\{tracking\}/g, tracking) : '';
  const livraison = isDesk ? 'stop desk' : 'livraison à domicile';
  return {
    prenom: name.split(/\s+/)[0] || '', nom: name, client: name,
    boutique: s.shop_name || 'Nidly',
    articles: items.map(i => `- ${i.name} x${i.qty}`).join('\n'),
    articles_ligne: items.map(i => `${i.name} x${i.qty}`).join(', '),
    total: fmtNum(o.total_amount ?? subtotal + (o.shipping_price || 0)),
    sous_total: fmtNum(subtotal),
    frais: fmtNum(o.shipping_price || 0),
    livraison, bureau, bureau_txt: isDesk && bureau ? ` — bureau ${bureau}` : '',
    livraison_ligne: isDesk ? `stop desk${bureau ? ` (${bureau})` : ''}` : `livraison à domicile${o.commune_name ? ` (${o.commune_name})` : ''}`,
    wilaya: o.wilaya_name || '', commune: o.commune_name || '',
    adresse: c.address || '',
    tracking, lien_suivi: trackLink ? `Suivi : ${trackLink}` : '',
    commande: String(o.id || '').slice(0, 8).toUpperCase(),
    statut: o.yalidine_status || o.status || '',
    paiement: o.payment_method === 'baridimob_paid' ? 'payé par BaridiMob' : o.payment_method === 'baridimob' ? 'BaridiMob' : 'paiement à la livraison',
    montant_a_payer: o.payment_method === 'baridimob_paid' ? '0' : fmtNum(o.total_amount ?? subtotal + (o.shipping_price || 0)),
    infos_baridimob: o.payment_method === 'baridimob' ? String(s.baridimob_info || '').trim() : ''
  };
}

module.exports = function registerWhatsApp(app, deps) {
  const { supabase, authMiddleware, getSettings, dbGetOrderRow, dbListOrderRows, rowToOrder } = deps;

  // ── Stockage (Supabase, ou mémoire en dev) ─────────────────────────────────
  const mem = { contacts: new Map(), messages: [], config: null };
  let dbOk = !!supabase;
  let dbWarned = false;
  function dbFail(error) {
    if (!error) return false;
    if (/wa_(contacts|messages)|relation .* does not exist|schema cache/i.test(error.message || '')) {
      dbOk = false;
      if (!dbWarned) { dbWarned = true; console.warn('⚠️  Tables WhatsApp manquantes : exécute supabase-migration-whatsapp.sql dans Supabase'); }
    }
    return true;
  }
  async function checkDb() {
    if (!supabase) return false;
    const a = await supabase.from('wa_messages').select('id').limit(1);
    const b = await supabase.from('wa_contacts').select('wa_id').limit(1);
    dbOk = !a.error && !b.error;
    return dbOk;
  }
  const useDb = () => supabase && dbOk;

  async function getContact(waId) {
    if (useDb()) {
      const { data, error } = await supabase.from('wa_contacts').select('*').eq('wa_id', waId).maybeSingle();
      if (!dbFail(error)) return data || null;
    }
    return mem.contacts.get(waId) || null;
  }
  async function saveContact(waId, patch) {
    const current = (await getContact(waId)) || { wa_id: waId, unread: 0, created_at: nowIso() };
    const next = { ...current, ...patch, wa_id: waId };
    if (useDb()) {
      const { error } = await supabase.from('wa_contacts').upsert(next, { onConflict: 'wa_id' });
      if (!dbFail(error)) return next;
    }
    mem.contacts.set(waId, next);
    return next;
  }
  async function insertMessage(msg) {
    const row = { created_at: nowIso(), ...msg };
    if (useDb()) {
      const q = row.wa_message_id
        ? supabase.from('wa_messages').upsert(row, { onConflict: 'wa_message_id', ignoreDuplicates: true }).select()
        : supabase.from('wa_messages').insert(row).select();
      const { data, error } = await q;
      if (!dbFail(error)) return { row: data?.[0] || row, inserted: !!data?.length };
    }
    if (row.wa_message_id && mem.messages.some(m => m.wa_message_id === row.wa_message_id)) return { row, inserted: false };
    row.id = row.id || crypto.randomUUID();
    mem.messages.push(row);
    if (mem.messages.length > 5000) mem.messages.splice(0, mem.messages.length - 5000);
    return { row, inserted: true };
  }
  async function updateMessageStatus(waMessageId, status, at, errorText) {
    let current = null;
    if (useDb()) {
      const { data, error } = await supabase.from('wa_messages').select('id, status').eq('wa_message_id', waMessageId).maybeSingle();
      if (dbFail(error)) return;
      current = data;
    } else current = mem.messages.find(m => m.wa_message_id === waMessageId) || null;
    if (!current) return;
    const cur = current.status;
    const allowed = status === 'failed'
      ? cur !== 'read' && cur !== 'delivered'
      : (STATUS_RANK[status] || 0) > (STATUS_RANK[cur] || 0) || cur === 'failed';
    if (!allowed) return;
    const patch = { status, status_at: at || nowIso(), error: status === 'failed' ? (errorText || 'Échec') : null };
    if (useDb()) await supabase.from('wa_messages').update(patch).eq('wa_message_id', waMessageId);
    else Object.assign(current, patch);
  }

  async function getWaConfig() {
    let stored = mem.config;
    if (supabase) {
      const { data, error } = await supabase.from('app_settings').select('value').eq('key', 'whatsapp_api').maybeSingle();
      if (!error && data?.value) stored = data.value;
    }
    const cfg = { ...DEFAULT_WA_CONFIG, ...(stored || {}) };
    cfg.templates = { ...DEFAULT_WA_CONFIG.templates, ...(stored?.templates || {}) };
    return cfg;
  }
  function sanitizeWaConfig(input) {
    const out = { templates: {}, prefer_text_in_window: input?.prefer_text_in_window !== false };
    const t = isPlainObject(input?.templates) ? input.templates : {};
    for (const k of KINDS) {
      const v = t[k];
      if (!isPlainObject(v)) continue;
      const name = String(v.name || '').trim().toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 512);
      out.templates[k] = {
        name,
        language: String(v.language || 'fr').trim().replace(/[^A-Za-z_]/g, '').slice(0, 10) || 'fr',
        params: (Array.isArray(v.params) ? v.params : String(v.params || '').split(','))
          .map(p => String(p).trim().replace(/[{}\s]/g, '')).filter(p => /^\w{1,30}$/.test(p)).slice(0, 10),
        header_image: /^https:\/\/\S+$/i.test(String(v.header_image || '').trim()) ? String(v.header_image).trim().slice(0, 500) : ''
      };
    }
    return out;
  }
  async function saveWaConfig(input) {
    const value = sanitizeWaConfig(input);
    if (supabase) {
      const { error } = await supabase.from('app_settings').upsert({ key: 'whatsapp_api', value, updated_at: nowIso() }, { onConflict: 'key' });
      if (error) { mem.config = value; return { value, persisted: false }; }
      return { value, persisted: true };
    }
    mem.config = value;
    return { value, persisted: false };
  }

  // ── Appels Graph API ───────────────────────────────────────────────────────
  function metaError(data, status) {
    const e = data?.error || {};
    const details = e.error_data?.details;
    const hints = {
      131047: 'Plus de 24 h depuis le dernier message du client : il faut envoyer un modèle approuvé.',
      131026: 'Message non délivrable (numéro sans WhatsApp, ou client qui n\'a pas accepté les nouvelles conditions).',
      131030: 'Numéro non autorisé : en mode test, ajoute ce numéro dans la liste des destinataires (Meta > Étape 1).',
      132001: 'Modèle introuvable : vérifie le nom et la langue du modèle (il doit être approuvé).',
      132000: 'Nombre de variables incorrect pour ce modèle.',
      190: 'Token WhatsApp expiré ou invalide : régénère-le et mets à jour WHATSAPP_TOKEN.',
      131056: 'Trop de messages envoyés à ce numéro en peu de temps, réessaie plus tard.'
    };
    const msg = hints[e.code] || details || e.message || `Erreur WhatsApp ${status}`;
    const err = userError(msg, status >= 500 ? 502 : 400);
    err.code = e.code;
    return err;
  }
  async function graph(method, pathname, body, { form = false } = {}) {
    if (!configured()) throw userError('WhatsApp API non configurée (WHATSAPP_TOKEN / WHATSAPP_PHONE_NUMBER_ID manquants)', 503);
    const opts = { method, headers: { Authorization: `Bearer ${WA.token}` } };
    if (body !== undefined) {
      if (form) opts.body = body;
      else { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
    }
    let res;
    try { res = await fetch(`${GRAPH}${pathname}`, opts); }
    catch (err) { throw userError(`Meta injoignable : ${err.message}`, 502); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data?.error) throw metaError(data, res.status);
    return data;
  }

  async function uploadMedia(buffer, mime, filename) {
    const fd = new FormData();
    fd.append('messaging_product', 'whatsapp');
    fd.append('type', mime);
    fd.append('file', new Blob([buffer], { type: mime }), filename || 'fichier');
    const r = await graph('POST', `/${WA.phoneId}/media`, fd, { form: true });
    return r.id;
  }

  // Envoi brut + enregistrement en base
  async function sendAndStore(to, payload, meta) {
    const r = await graph('POST', `/${WA.phoneId}/messages`, { messaging_product: 'whatsapp', recipient_type: 'individual', to, ...payload });
    const waMessageId = r?.messages?.[0]?.id || null;
    const at = nowIso();
    const { contact_name: contactName, ...fields } = meta;
    const { row } = await insertMessage({
      wa_message_id: waMessageId, wa_id: to, direction: 'out', status: 'sent', created_at: at, status_at: at, ...fields
    });
    const preview = fields.body ? String(fields.body).slice(0, 140) : ({ image: '📷 Photo', audio: '🎤 Vocal', video: '🎬 Vidéo', document: '📄 Document' }[fields.type] || '');
    const contactPatch = { last_message_at: at, last_preview: preview, last_direction: 'out' };
    const existing = await getContact(to);
    if (!existing?.name && contactName) contactPatch.name = contactName;
    await saveContact(to, contactPatch);
    return row;
  }

  function windowOpen(contact) {
    return !!(contact?.last_in_at && Date.now() - new Date(contact.last_in_at).getTime() < WINDOW_MS);
  }

  function templatePayload(tplCfg, vars) {
    const components = [];
    if (tplCfg.header_image) components.push({ type: 'header', parameters: [{ type: 'image', image: { link: tplCfg.header_image } }] });
    if (tplCfg.params?.length) {
      components.push({ type: 'body', parameters: tplCfg.params.map(p => ({ type: 'text', text: oneLine(vars[p] ?? '') })) });
    }
    return { type: 'template', template: { name: tplCfg.name, language: { code: tplCfg.language || 'fr' }, ...(components.length ? { components } : {}) } };
  }
  function templatePreview(tplCfg, vars) {
    const params = (tplCfg.params || []).map((p, i) => `{{${i + 1}}}=${oneLine(vars[p] ?? '', 80)}`).join(' · ');
    return `[Modèle ${tplCfg.name}] ${params}`.slice(0, 1000);
  }

  // Envoie le message « kind » pour une commande : texte libre si la fenêtre de 24 h est
  // ouverte (et préférée), sinon le modèle Meta configuré pour ce type de message.
  async function sendForOrder(order, kind, { mode = 'auto', sentBy = null } = {}) {
    if (!KINDS.includes(kind)) throw userError('Type de message inconnu');
    const to = toWaId(order.customer?.phone);
    if (!to) throw userError('Numéro du client invalide');
    const [settings, cfg, contact] = await Promise.all([getSettings(), getWaConfig(), getContact(to)]);
    const vars = orderVars(order, settings);
    const tplCfg = cfg.templates?.[kind];
    const hasTpl = !!tplCfg?.name;
    const open = windowOpen(contact);
    const base = { order_id: String(order.id), kind, sent_by: sentBy, contact_name: order.customer?.name || null };

    const useText = mode === 'text' || (mode === 'auto' && open && (cfg.prefer_text_in_window || !hasTpl));
    if (useText) {
      if (!open && mode === 'text') throw userError('La cliente ne vous a pas écrit depuis plus de 24 h : seul un modèle approuvé peut être envoyé.');
      const text = fillTemplate(settings.wa_templates?.[kind] || '', vars);
      if (!text) throw userError('Le modèle de message texte est vide (Réglages > Modèles de messages)');
      const row = await sendAndStore(to, { type: 'text', text: { body: text.slice(0, 4096), preview_url: true } }, { ...base, type: 'text', body: text });
      return { mode: 'text', message: row };
    }
    if (!hasTpl) {
      throw userError(open
        ? 'Aucun modèle Meta configuré pour ce message (Messages > ⚙️ Modèles API).'
        : 'La cliente ne vous a jamais écrit (ou il y a plus de 24 h) et aucun modèle Meta n\'est configuré pour ce message. Configure-le dans Messages > ⚙️ Modèles API.');
    }
    const row = await sendAndStore(to, templatePayload(tplCfg, vars), {
      ...base, type: 'template', template_name: tplCfg.name, body: templatePreview(tplCfg, vars)
    });
    return { mode: 'template', message: row };
  }

  async function orderFromId(id) {
    const row = await dbGetOrderRow(id);
    if (!row) throw userError('Commande introuvable', 404);
    return rowToOrder(row);
  }
  async function ordersForContact(waId, limit = 10) {
    const variants = phoneVariants(waId);
    let rows = [];
    if (supabase) {
      const { data, error } = await supabase.from('orders').select('*').in('customer_phone', variants)
        .order('created_at', { ascending: false }).limit(limit);
      if (!error && data) rows = data;
    } else {
      rows = (await dbListOrderRows({ limit: 1000 })).filter(r => toWaId(r.customer_phone) === waId).slice(0, limit);
    }
    return rows.map(rowToOrder);
  }

  // ── Audio : conversion en OGG/Opus (format des vocaux WhatsApp) ───────────
  let ffmpegPath = null;
  try { ffmpegPath = require('ffmpeg-static'); } catch { /* optionnel */ }
  function toOggOpus(buffer, inExt) {
    return new Promise((resolve, reject) => {
      if (!ffmpegPath) return reject(userError('Conversion audio impossible : installe la dépendance ffmpeg-static (npm install).', 500));
      const id = crypto.randomUUID();
      const inFile = path.join(os.tmpdir(), `wa-${id}.${inExt || 'webm'}`);
      const outFile = path.join(os.tmpdir(), `wa-${id}.ogg`);
      fs.writeFileSync(inFile, buffer);
      execFile(ffmpegPath, ['-y', '-i', inFile, '-vn', '-ac', '1', '-ar', '48000', '-c:a', 'libopus', '-b:a', '32k', '-application', 'voip', outFile],
        { timeout: 60000 }, (err) => {
          fs.rm(inFile, { force: true }, () => {});
          if (err) { fs.rm(outFile, { force: true }, () => {}); return reject(userError('Échec de la conversion audio', 500)); }
          const out = fs.readFileSync(outFile);
          fs.rm(outFile, { force: true }, () => {});
          resolve(out);
        });
    });
  }

  // ── Webhook (Meta → serveur) ──────────────────────────────────────────────
  function previewOf(m) {
    switch (m.type) {
      case 'text': return m.text?.body || '';
      case 'image': return '📷 Photo' + (m.image?.caption ? ` — ${m.image.caption}` : '');
      case 'audio': return '🎤 Vocal';
      case 'video': return '🎬 Vidéo' + (m.video?.caption ? ` — ${m.video.caption}` : '');
      case 'document': return '📄 ' + (m.document?.filename || 'Document');
      case 'sticker': return '🙂 Sticker';
      case 'location': return '📍 Position';
      case 'contacts': return '👤 Contact';
      case 'button': return m.button?.text || 'Bouton';
      case 'interactive': return m.interactive?.button_reply?.title || m.interactive?.list_reply?.title || 'Réponse';
      case 'reaction': return `Réaction ${m.reaction?.emoji || ''}`;
      default: return 'Message non pris en charge';
    }
  }
  function bodyOf(m) {
    switch (m.type) {
      case 'text': return m.text?.body || '';
      case 'image': return m.image?.caption || '';
      case 'video': return m.video?.caption || '';
      case 'document': return m.document?.caption || '';
      case 'location': {
        const l = m.location || {};
        return [l.name, l.address, `https://maps.google.com/?q=${l.latitude},${l.longitude}`].filter(Boolean).join('\n');
      }
      case 'contacts': return (m.contacts || []).map(c => `${c.name?.formatted_name || ''} ${(c.phones || []).map(p => p.phone).join(', ')}`).join('\n');
      case 'reaction': return m.reaction?.emoji || '';
      default: return previewOf(m);
    }
  }
  async function handleIncoming(m, contactsInfo) {
    const waId = String(m.from || '');
    if (!waId) return;
    const at = m.timestamp ? new Date(Number(m.timestamp) * 1000).toISOString() : nowIso();
    const media = m[m.type] && m[m.type].id ? m[m.type] : null;
    const { inserted } = await insertMessage({
      wa_message_id: m.id, wa_id: waId, direction: 'in', type: m.type || 'unknown',
      body: bodyOf(m) || null, media_id: media?.id || null, media_mime: media?.mime_type || null,
      media_filename: m.document?.filename || null, status: 'received', created_at: at
    });
    if (!inserted) return; // doublon (Meta renvoie parfois le même webhook)
    const profileName = contactsInfo.find(c => c.wa_id === waId)?.profile?.name;
    const current = await getContact(waId);
    await saveContact(waId, {
      ...(profileName ? { name: profileName } : {}),
      last_in_at: at, last_message_at: at, last_preview: previewOf(m).slice(0, 140), last_direction: 'in',
      unread: (current?.unread || 0) + 1
    });
  }
  async function processWebhook(body) {
    for (const entry of body?.entry || []) {
      for (const change of entry.changes || []) {
        const v = change.value || {};
        if (v.metadata?.phone_number_id && WA.phoneId && String(v.metadata.phone_number_id) !== String(WA.phoneId)) continue;
        for (const m of v.messages || []) {
          try { await handleIncoming(m, v.contacts || []); } catch (err) { console.error('[WhatsApp] message entrant', err.message); }
        }
        for (const s of v.statuses || []) {
          try {
            const errText = (s.errors || []).map(e => e.error_data?.details || e.title || e.message).filter(Boolean).join(' · ');
            await updateMessageStatus(s.id, s.status, s.timestamp ? new Date(Number(s.timestamp) * 1000).toISOString() : nowIso(), errText);
          } catch (err) { console.error('[WhatsApp] statut', err.message); }
        }
      }
    }
  }

  app.get('/api/wa/webhook', (req, res) => {
    const mode = req.query['hub.mode'];
    const tokenQ = req.query['hub.verify_token'];
    if (mode === 'subscribe' && WA.verifyToken && tokenQ === WA.verifyToken) return res.status(200).send(String(req.query['hub.challenge'] || ''));
    res.sendStatus(403);
  });
  let secretWarned = false;
  // Diagnostic : derniers webhooks reçus (affiché dans Messages > ⚙️)
  const hookDiag = { received: 0, last_at: null, last_fields: null, signature_failures: 0, last_signature_failure_at: null };
  app.post('/api/wa/webhook', (req, res) => {
    if (WA.appSecret) {
      const sig = String(req.headers['x-hub-signature-256'] || '');
      const expected = 'sha256=' + crypto.createHmac('sha256', WA.appSecret).update(req.rawBody || Buffer.from('')).digest('hex');
      const ok = sig.length === expected.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
      if (!ok) {
        hookDiag.signature_failures++; hookDiag.last_signature_failure_at = nowIso();
        console.warn('⚠️  Webhook WhatsApp refusé : signature invalide (vérifie WHATSAPP_APP_SECRET = clé secrète de l\'app Meta)');
        return res.sendStatus(401);
      }
    } else if (!secretWarned) {
      secretWarned = true;
      console.warn('⚠️  WHATSAPP_APP_SECRET absent : la signature des webhooks WhatsApp n\'est pas vérifiée');
    }
    hookDiag.received++; hookDiag.last_at = nowIso();
    try { hookDiag.last_fields = (req.body?.entry || []).flatMap(e => (e.changes || []).map(c => c.field)).join(', ') || null; } catch { /* ignore */ }
    res.sendStatus(200); // répondre vite, Meta renvoie sinon
    processWebhook(req.body).catch(err => console.error('[WhatsApp] webhook', err));
  });

  // ── Config / modèles ──────────────────────────────────────────────────────
  app.get('/api/wa/config', authMiddleware, async (req, res) => {
    try {
      if (supabase && (req.query.recheck === '1' || !dbOk)) await checkDb().catch(() => {});
      res.json({
        configured: configured(),
        phone_number_id: WA.phoneId ? `…${WA.phoneId.slice(-4)}` : null,
        waba_set: !!WA.wabaId,
        verify_token_set: !!WA.verifyToken,
        app_secret_set: !!WA.appSecret,
        api_version: WA.version,
        database: !!supabase,
        tables_ok: supabase ? dbOk : null,
        audio_conversion: !!ffmpegPath,
        webhook: hookDiag,
        config: await getWaConfig()
      });
    } catch (err) { sendError(res, err); }
  });
  app.put('/api/wa/config', authMiddleware, async (req, res) => {
    try { const r = await saveWaConfig(req.body || {}); res.json({ config: r.value, persisted: r.persisted }); }
    catch (err) { sendError(res, err); }
  });
  // Le compte WhatsApp (WABA) doit être abonné à l'app pour que Meta envoie les webhooks
  app.get('/api/wa/subscription', authMiddleware, async (req, res) => {
    try {
      if (!WA.wabaId) throw userError('WHATSAPP_WABA_ID manquant');
      const r = await graph('GET', `/${WA.wabaId}/subscribed_apps`);
      res.json({ subscribed: (r.data || []).length > 0, apps: (r.data || []).map(a => a.whatsapp_business_api_data?.name || a.whatsapp_business_api_data?.id || a.id) });
    } catch (err) { sendError(res, err, 'Vérification impossible'); }
  });
  app.post('/api/wa/subscription', authMiddleware, async (req, res) => {
    try {
      if (!WA.wabaId) throw userError('WHATSAPP_WABA_ID manquant');
      const r = await graph('POST', `/${WA.wabaId}/subscribed_apps`);
      res.json({ ok: !!r.success });
    } catch (err) { sendError(res, err, 'Abonnement impossible'); }
  });
  app.get('/api/wa/templates', authMiddleware, async (req, res) => {
    try {
      if (!WA.wabaId) throw userError('Ajoute WHATSAPP_WABA_ID (ID du compte de messagerie) dans les variables du serveur');
      const r = await graph('GET', `/${WA.wabaId}/message_templates?fields=name,language,status,category,components&limit=200`);
      res.json((r.data || []).map(t => {
        const body = (t.components || []).find(c => c.type === 'BODY');
        const header = (t.components || []).find(c => c.type === 'HEADER');
        return {
          name: t.name, language: t.language, status: t.status, category: t.category,
          body: body?.text || '', variables: (String(body?.text || '').match(/\{\{\d+\}\}/g) || []).length,
          header_format: header?.format || null
        };
      }));
    } catch (err) { sendError(res, err, 'Impossible de lire les modèles'); }
  });

  // ── Envoi depuis les commandes ────────────────────────────────────────────
  app.post('/api/wa/orders/:id/send', authMiddleware, async (req, res) => {
    try {
      const order = await orderFromId(req.params.id);
      const r = await sendForOrder(order, String(req.body?.kind || 'confirm'), { mode: req.body?.mode || 'auto', sentBy: req.user?.email });
      res.json({ ok: true, ...r });
    } catch (err) { sendError(res, err, 'Envoi WhatsApp impossible'); }
  });
  app.post('/api/wa/bulk-send', authMiddleware, async (req, res) => {
    try {
      const ids = [...new Set((Array.isArray(req.body?.order_ids) ? req.body.order_ids : []).map(String))].slice(0, 200);
      const kind = String(req.body?.kind || 'confirm');
      if (!ids.length) throw userError('Aucune commande');
      if (!KINDS.includes(kind)) throw userError('Type de message inconnu');
      const results = [];
      for (const id of ids) {
        try {
          const order = await orderFromId(id);
          const r = await sendForOrder(order, kind, { mode: 'auto', sentBy: req.user?.email });
          results.push({ id, ok: true, mode: r.mode, name: order.customer?.name || '' });
        } catch (err) {
          results.push({ id, ok: false, error: err.expose ? err.message : 'Erreur serveur' });
          if (err.code === 190 || err.status === 503) break; // token invalide / non configuré : inutile de continuer
        }
        await sleep(250);
      }
      res.json({ ok: results.filter(r => r.ok).length, failed: results.filter(r => !r.ok).length, results });
    } catch (err) { sendError(res, err, 'Envoi groupé impossible'); }
  });
  // Dernier message WhatsApp (API) par commande, pour les pastilles de la page Commandes
  app.post('/api/wa/orders-status', authMiddleware, async (req, res) => {
    try {
      const ids = [...new Set((Array.isArray(req.body?.ids) ? req.body.ids : []).map(String))].slice(0, 2000);
      const out = {};
      const take = (m) => {
        const cur = out[m.order_id];
        if (!cur || new Date(m.created_at) > new Date(cur.at)) out[m.order_id] = { kind: m.kind, status: m.status, at: m.created_at, error: m.error || null };
      };
      if (useDb()) {
        for (let i = 0; i < ids.length; i += 150) {
          const { data, error } = await supabase.from('wa_messages').select('order_id, kind, status, error, created_at')
            .in('order_id', ids.slice(i, i + 150)).eq('direction', 'out');
          if (dbFail(error)) break;
          (data || []).forEach(take);
        }
      } else {
        const set = new Set(ids);
        mem.messages.filter(m => m.order_id && set.has(m.order_id) && m.direction === 'out').forEach(take);
      }
      res.json(out);
    } catch (err) { sendError(res, err); }
  });

  // ── Boîte de réception ────────────────────────────────────────────────────
  app.get('/api/wa/conversations', authMiddleware, async (req, res) => {
    try {
      let list;
      if (useDb()) {
        const { data, error } = await supabase.from('wa_contacts').select('*').order('last_message_at', { ascending: false, nullsFirst: false }).limit(300);
        if (dbFail(error)) list = [...mem.contacts.values()];
        else list = data || [];
      } else list = [...mem.contacts.values()].sort((a, b) => String(b.last_message_at || '').localeCompare(String(a.last_message_at || '')));
      res.json(list.map(c => ({ ...c, window_open: windowOpen(c) })));
    } catch (err) { sendError(res, err); }
  });
  app.get('/api/wa/conversations/:waId', authMiddleware, async (req, res) => {
    try {
      const waId = toWaId(req.params.waId);
      if (!waId) throw userError('Numéro invalide');
      let messages;
      if (useDb()) {
        const { data, error } = await supabase.from('wa_messages').select('*').eq('wa_id', waId).order('created_at', { ascending: false }).limit(200);
        messages = dbFail(error) ? [] : (data || []).reverse();
      } else messages = mem.messages.filter(m => m.wa_id === waId).slice(-200);
      const [contact, orders] = await Promise.all([getContact(waId), ordersForContact(waId).catch(() => [])]);
      res.json({ wa_id: waId, contact: contact ? { ...contact, window_open: windowOpen(contact) } : { wa_id: waId, window_open: false }, messages, orders });
    } catch (err) { sendError(res, err); }
  });
  app.post('/api/wa/conversations/:waId/read', authMiddleware, async (req, res) => {
    try {
      const waId = toWaId(req.params.waId);
      const contact = await getContact(waId);
      if (contact) await saveContact(waId, { unread: 0 });
      // Coches bleues chez le client sur son dernier message
      if (configured() && contact?.unread) {
        let lastIn = null;
        if (useDb()) {
          const { data } = await supabase.from('wa_messages').select('wa_message_id').eq('wa_id', waId).eq('direction', 'in')
            .order('created_at', { ascending: false }).limit(1);
          lastIn = data?.[0]?.wa_message_id;
        } else lastIn = [...mem.messages].reverse().find(m => m.wa_id === waId && m.direction === 'in')?.wa_message_id;
        if (lastIn) graph('POST', `/${WA.phoneId}/messages`, { messaging_product: 'whatsapp', status: 'read', message_id: lastIn }).catch(() => {});
      }
      res.json({ ok: true });
    } catch (err) { sendError(res, err); }
  });
  app.post('/api/wa/conversations/:waId/text', authMiddleware, async (req, res) => {
    try {
      const waId = toWaId(req.params.waId);
      if (!waId) throw userError('Numéro invalide');
      const body = String(req.body?.body || '').trim();
      if (!body) throw userError('Message vide');
      const row = await sendAndStore(waId, { type: 'text', text: { body: body.slice(0, 4096), preview_url: true } },
        { type: 'text', body, kind: 'manual', sent_by: req.user?.email });
      res.json({ ok: true, message: row });
    } catch (err) { sendError(res, err, 'Envoi impossible'); }
  });
  // Modèle (pour relancer une cliente hors fenêtre de 24 h) : utilise sa dernière commande
  app.post('/api/wa/conversations/:waId/template', authMiddleware, async (req, res) => {
    try {
      const waId = toWaId(req.params.waId);
      if (!waId) throw userError('Numéro invalide');
      const kind = String(req.body?.kind || 'confirm');
      const orders = await ordersForContact(waId, 1);
      if (orders[0]) {
        const r = await sendForOrder(orders[0], kind, { mode: 'template', sentBy: req.user?.email });
        return res.json({ ok: true, ...r });
      }
      const cfg = await getWaConfig();
      const tplCfg = cfg.templates?.[kind];
      if (!tplCfg?.name) throw userError('Aucun modèle Meta configuré pour ce message');
      const contact = await getContact(waId);
      const settings = await getSettings();
      const vars = { prenom: String(contact?.name || '').split(/\s+/)[0] || '', nom: contact?.name || '', boutique: settings.shop_name || 'Nidly' };
      const row = await sendAndStore(waId, templatePayload(tplCfg, vars),
        { type: 'template', template_name: tplCfg.name, body: templatePreview(tplCfg, vars), kind, sent_by: req.user?.email });
      res.json({ ok: true, mode: 'template', message: row });
    } catch (err) { sendError(res, err, 'Envoi du modèle impossible'); }
  });

  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 16 * 1024 * 1024 } });
  app.post('/api/wa/conversations/:waId/media', authMiddleware, upload.single('file'), async (req, res) => {
    try {
      const waId = toWaId(req.params.waId);
      if (!waId) throw userError('Numéro invalide');
      if (!req.file) throw userError('Aucun fichier');
      let mime = String(req.file.mimetype || '').split(';')[0].toLowerCase();
      let buffer = req.file.buffer;
      let filename = req.file.originalname || 'fichier';
      const caption = String(req.body?.caption || '').trim().slice(0, 1024);
      let type;
      if (mime.startsWith('image/')) {
        type = 'image';
        if (!['image/jpeg', 'image/png'].includes(mime)) {
          // WebP, HEIC… → JPEG (formats acceptés par WhatsApp : JPEG et PNG)
          const sharp = require('sharp');
          buffer = await sharp(buffer).rotate().jpeg({ quality: 85 }).toBuffer();
          mime = 'image/jpeg'; filename = filename.replace(/\.\w+$/, '') + '.jpg';
        }
        if (buffer.length > 5 * 1024 * 1024) throw userError('Image trop lourde (5 Mo max)');
      } else if (mime.startsWith('audio/')) {
        type = 'audio';
        const okAudio = ['audio/ogg', 'audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/amr'];
        // Les navigateurs enregistrent en WebM (Chrome) ou OGG/MP4 : on convertit en OGG/Opus = vrai vocal WhatsApp
        if (req.body?.voice === '1' || !okAudio.includes(mime)) {
          const ext = mime.includes('webm') ? 'webm' : mime.includes('mp4') ? 'mp4' : mime.includes('ogg') ? 'ogg' : 'bin';
          buffer = await toOggOpus(buffer, ext);
          mime = 'audio/ogg'; filename = 'vocal.ogg';
        }
      } else if (mime.startsWith('video/')) {
        type = 'video';
        if (!['video/mp4', 'video/3gpp'].includes(mime)) throw userError('Vidéo : seuls les formats MP4 et 3GP sont acceptés par WhatsApp');
      } else {
        type = 'document';
      }
      const mediaId = await uploadMedia(buffer, mime, filename);
      const payload = { type, [type]: { id: mediaId } };
      if (caption && ['image', 'video', 'document'].includes(type)) payload[type].caption = caption;
      if (type === 'document') payload.document.filename = filename;
      const row = await sendAndStore(waId, payload, {
        type, body: caption || null, media_id: mediaId, media_mime: mime, media_filename: type === 'document' ? filename : null,
        kind: 'manual', sent_by: req.user?.email
      });
      res.json({ ok: true, message: row });
    } catch (err) { sendError(res, err, 'Envoi du fichier impossible'); }
  });

  // Lecture d'un média (photo, vocal...) : le serveur le récupère chez Meta avec le token
  app.get('/api/wa/media/:mediaId', authMiddleware, async (req, res) => {
    try {
      const id = String(req.params.mediaId).replace(/[^\w.-]/g, '');
      const info = await graph('GET', `/${id}`);
      if (!info?.url) throw userError('Média introuvable (les médias expirent après ~30 jours)', 404);
      const r = await fetch(info.url, { headers: { Authorization: `Bearer ${WA.token}` } });
      if (!r.ok) throw userError('Média indisponible', 404);
      res.setHeader('Content-Type', info.mime_type || r.headers.get('content-type') || 'application/octet-stream');
      res.setHeader('Cache-Control', 'private, max-age=86400');
      res.send(Buffer.from(await r.arrayBuffer()));
    } catch (err) { sendError(res, err, 'Média indisponible'); }
  });

  // Nombre de conversations non lues (badge du menu)
  app.get('/api/wa/unread', authMiddleware, async (req, res) => {
    try {
      let n = 0;
      if (useDb()) {
        const { count, error } = await supabase.from('wa_contacts').select('wa_id', { count: 'exact', head: true }).gt('unread', 0);
        if (!dbFail(error)) n = count || 0;
      } else n = [...mem.contacts.values()].filter(c => c.unread > 0).length;
      res.json({ unread: n, configured: configured() });
    } catch (err) { sendError(res, err); }
  });

  if (configured()) {
    console.log(`✅ WhatsApp Cloud API configurée (numéro …${WA.phoneId.slice(-4)}, ${WA.version})`);
    if (supabase) checkDb().catch(() => {});
  } else {
    console.log('ℹ️  WhatsApp Cloud API non configurée (WHATSAPP_TOKEN / WHATSAPP_PHONE_NUMBER_ID)');
  }

  return { sendForOrder, configured };
};

module.exports.toWaId = toWaId;
module.exports.orderVars = orderVars;
module.exports.fillTemplate = fillTemplate;
