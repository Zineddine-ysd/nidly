// ─── Relance des clients dont le colis est revenu (page « Colis retournés ») ──
// Le tri du fichier se fait dans le navigateur (admin/retours.js). Ici : l'envoi des
// SMS et la liste des colis déjà relancés, pour ne pas écrire deux fois au même client,
// même depuis un autre appareil. Rangée dans app_settings (aucune migration) :
// numéro de colis → { at, via }. Ni nom, ni téléphone, ni texte du message.

const { toWaId } = require('./whatsapp');

const KEY = 'retours_relances';
const GARDE_JOURS = 180;
const TRACKING = /^[A-Za-z0-9][\w-]{3,39}$/;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

module.exports = function registerRetours(app, { supabase, authMiddleware, sms, userError, sendError }) {
  let mem = {}; // sans Supabase (dev local)

  async function lire() {
    if (!supabase) return { ...mem };
    const { data, error } = await supabase.from('app_settings').select('value').eq('key', KEY).maybeSingle();
    if (error) throw error;
    return data?.value && typeof data.value === 'object' ? data.value : {};
  }
  async function ecrire(value) {
    if (!supabase) { mem = value; return; }
    const { error } = await supabase.from('app_settings').upsert({ key: KEY, value, updated_at: new Date().toISOString() }, { onConflict: 'key' });
    if (error) throw error;
  }
  // Une modification à la fois : deux clics rapprochés ne s'effacent pas l'un l'autre
  let file = Promise.resolve();
  function modifier(fn) {
    const p = file.then(async () => {
      const v = await lire(), limite = Date.now() - GARDE_JOURS * 86400000;
      for (const [k, x] of Object.entries(v)) if (!(new Date(x?.at).getTime() > limite)) delete v[k];
      fn(v);
      await ecrire(v);
    });
    file = p.catch(() => {});
    return p;
  }
  const noter = (tracking, via) => modifier(v => { v[tracking] = { at: new Date().toISOString(), via }; });

  app.get('/api/retours/relances', authMiddleware, async (req, res) => {
    try { res.json({ relances: await lire() }); }
    catch (err) { sendError(res, err, 'Liste des clients déjà relancés illisible'); }
  });

  // WhatsApp ouvert depuis la page (l'envoi se fait dans WhatsApp), ou marque retirée
  app.post('/api/retours/relances', authMiddleware, async (req, res) => {
    try {
      const tracking = String(req.body?.tracking || '');
      if (!TRACKING.test(tracking)) throw userError('Numéro de colis invalide');
      if (req.body?.retirer) await modifier(v => { delete v[tracking]; });
      else await noter(tracking, 'whatsapp');
      res.json({ ok: true });
    } catch (err) { sendError(res, err, 'Relance non enregistrée'); }
  });

  // Le texte de chaque client arrive tel qu'il a été relu dans la page.
  app.post('/api/sms/returned-send', authMiddleware, async (req, res) => {
    try {
      if (!sms.configured()) throw userError('SMS non configuré : ajoute SMS_GATEWAY_USER et SMS_GATEWAY_PASSWORD', 503);
      const items = (Array.isArray(req.body?.items) ? req.body.items : []).slice(0, 50);
      if (!items.length) throw userError('Aucun client');
      // Liste illisible = on n'envoie pas : on ne saurait pas qui a déjà reçu le message
      const deja = await lire();
      const results = [];
      for (const it of items) {
        const tracking = String(it?.tracking || '');
        try {
          if (!TRACKING.test(tracking)) throw userError('Numéro de colis invalide');
          if (deja[tracking] && !it.encore) throw userError('Déjà relancé');
          const wa = toWaId(it.phone);
          if (!wa) throw userError('Numéro invalide');
          const text = String(it.text || '').trim();
          if (!text) throw userError('Message vide');
          if (text.length > 640) throw userError('Message trop long (640 caractères au maximum)');
          await sms.sendSms('+' + wa, text);
          deja[tracking] = { at: new Date().toISOString(), via: 'sms' };
          let note = true;
          try { await noter(tracking, 'sms'); }
          catch (e) { note = false; console.error('Relance non notée :', e.message); }
          results.push({ tracking, ok: true, note });
        } catch (err) {
          results.push({ tracking, ok: false, error: err.expose ? err.message : 'Erreur serveur' });
          if (err.status === 503) break; // identifiants faux : inutile de continuer
        }
        await sleep(300);
      }
      res.json({ ok: results.filter(r => r.ok).length, failed: results.filter(r => !r.ok).length, results });
    } catch (err) { sendError(res, err, 'Envoi SMS impossible'); }
  });
};
