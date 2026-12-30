// ─── SMS via un téléphone Android (application « SMS Gateway for Android ») ──
// Le téléphone envoie les SMS avec sa propre puce. L'admin lui transmet les messages
// par le serveur cloud de l'application (https://sms-gate.app, doc : https://docs.sms-gate.app).
//
// Variables d'environnement (voir .env.example) :
//   SMS_GATEWAY_USER      identifiant affiché dans l'appli (section « Cloud Server »)
//   SMS_GATEWAY_PASSWORD  mot de passe affiché dans l'appli
//   SMS_GATEWAY_URL       optionnel (défaut https://api.sms-gate.app/3rdparty/v1)
//   SMS_SIM_NUMBER        optionnel : 1 ou 2 si le téléphone a deux puces

const { toWaId, orderVars, fillTemplate } = require('./whatsapp');

const SMS = {
  user: (process.env.SMS_GATEWAY_USER || '').trim(),
  password: (process.env.SMS_GATEWAY_PASSWORD || '').trim(),
  url: (process.env.SMS_GATEWAY_URL || 'https://api.sms-gate.app/3rdparty/v1').trim().replace(/\/+$/, ''),
  sim: parseInt(process.env.SMS_SIM_NUMBER || '', 10) || null
};
const configured = () => !!(SMS.user && SMS.password);
const SMS_KINDS = ['confirm', 'reminder'];
const str = (v, max = 150) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const fmtAmount = (v) => { const n = Math.round(Number(String(v ?? '').replace(/[^\d.]/g, '')) || 0); return n ? String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') : ''; };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function userError(message, status = 400) { const e = new Error(message); e.status = status; e.expose = true; return e; }
function sendError(res, err, fallback) {
  if (!err.expose) console.error(fallback, err);
  const msg = err.expose ? err.message : fallback;
  res.status(err.status || 500).json({ message: msg, error: msg }); // l'admin lit « message »
}

module.exports = function registerSms(app, deps) {
  const { authMiddleware, getSettings, dbGetOrderRow, rowToOrder } = deps;

  async function sendSms(phoneE164, text) {
    const body = { textMessage: { text }, phoneNumbers: [phoneE164], withDeliveryReport: true, ttl: 6 * 3600 };
    if (SMS.sim) body.simNumber = SMS.sim;
    const res = await fetch(`${SMS.url}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Basic ' + Buffer.from(`${SMS.user}:${SMS.password}`).toString('base64')
      },
      body: JSON.stringify(body)
    });
    let data = null;
    try { data = await res.json(); } catch { /* réponse vide */ }
    if (res.status === 401) throw userError('Identifiants SMS refusés : vérifie SMS_GATEWAY_USER et SMS_GATEWAY_PASSWORD', 503);
    if (!res.ok) throw userError(`Passerelle SMS : ${data?.message || data?.error || 'erreur ' + res.status}`, 502);
    return data || {};
  }

  async function sendForOrder(order, kind, settings) {
    const wa = toWaId(order.customer?.phone);
    if (!wa) throw userError('Numéro du client invalide');
    const tpl = settings.sms_templates?.[kind];
    const text = fillTemplate(tpl || '', orderVars(order, settings));
    if (!text) throw userError('Le texte SMS est vide (Réglages > Textes SMS)');
    const r = await sendSms('+' + wa, text.slice(0, 640));
    return { id: r.id || null, state: r.state || null };
  }

  app.get('/api/sms/config', authMiddleware, (req, res) => {
    res.json({ configured: configured(), sim: SMS.sim, host: (() => { try { return new URL(SMS.url).host; } catch { return SMS.url; } })() });
  });

  app.post('/api/sms/bulk-send', authMiddleware, async (req, res) => {
    try {
      if (!configured()) throw userError('SMS non configuré : ajoute SMS_GATEWAY_USER et SMS_GATEWAY_PASSWORD', 503);
      const ids = [...new Set((Array.isArray(req.body?.order_ids) ? req.body.order_ids : []).map(String))].slice(0, 200);
      const kind = String(req.body?.kind || 'confirm');
      if (!ids.length) throw userError('Aucune commande');
      if (!SMS_KINDS.includes(kind)) throw userError('Type de SMS inconnu');
      const settings = await getSettings();
      const results = [];
      for (const id of ids) {
        try {
          const row = await dbGetOrderRow(id);
          if (!row) throw userError('Commande introuvable', 404);
          const order = rowToOrder(row);
          const r = await sendForOrder(order, kind, settings);
          results.push({ id, ok: true, name: order.customer?.name || '', sms_id: r.id });
        } catch (err) {
          results.push({ id, ok: false, error: err.expose ? err.message : 'Erreur serveur' });
          if (err.status === 503) break; // identifiants faux : inutile de continuer
        }
        await sleep(300);
      }
      res.json({ ok: results.filter(r => r.ok).length, failed: results.filter(r => !r.ok).length, results });
    } catch (err) { sendError(res, err, 'Envoi SMS impossible'); }
  });

  // POST /api/sms/arrived-send — « Colis arrivé au bureau » à partir du fichier
  // exporté de Yalidine (page Colis arrivés). Les lignes viennent du fichier, pas de la base.
  app.post('/api/sms/arrived-send', authMiddleware, async (req, res) => {
    try {
      if (!configured()) throw userError('SMS non configuré : ajoute SMS_GATEWAY_USER et SMS_GATEWAY_PASSWORD', 503);
      const items = (Array.isArray(req.body?.items) ? req.body.items : []).slice(0, 200);
      if (!items.length) throw userError('Aucun client');
      const settings = await getSettings();
      const tpl = settings.sms_templates?.arrived || '';
      if (!tpl.trim()) throw userError('Le texte SMS « colis arrivé » est vide (Réglages > Textes SMS)');
      const results = [];
      for (const it of items) {
        const tracking = str(it?.tracking, 40);
        try {
          const wa = toWaId(it?.phone);
          if (!wa) throw userError('Numéro invalide');
          const prenom = str(it.prenom, 60), nom = str(it.nom, 60);
          const vars = {
            prenom, nom, client: [prenom, nom].filter(Boolean).join(' '),
            boutique: settings.shop_name || 'Nidly',
            bureau: str(it.bureau), commune: str(it.commune, 80), wilaya: str(it.wilaya, 80),
            tracking, total: fmtAmount(it.total), articles_ligne: str(it.articles, 200)
          };
          const text = fillTemplate(tpl, vars);
          if (!text) throw userError('Texte vide');
          const r = await sendSms('+' + wa, text.slice(0, 640));
          results.push({ tracking, ok: true, sms_id: r.id || null });
        } catch (err) {
          results.push({ tracking, ok: false, error: err.expose ? err.message : 'Erreur serveur' });
          if (err.status === 503) break;
        }
        await sleep(300);
      }
      res.json({ ok: results.filter(r => r.ok).length, failed: results.filter(r => !r.ok).length, results });
    } catch (err) { sendError(res, err, 'Envoi SMS impossible'); }
  });

  return { configured, sendSms };
};
