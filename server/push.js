// ─── Notifications push (comme Shopify) pour les nouvelles commandes BaridiMob ─
// Web Push standard, sans application mobile et sans dépendance npm :
//   - clés VAPID générées une fois et gardées dans Supabase (app_settings, clé « push_vapid »)
//   - appareils abonnés gardés dans app_settings (clé « push_subs »)
//   - chiffrement du message : RFC 8291 (aes128gcm), signature VAPID : RFC 8292 (ES256)
// Sur Android, la notification arrive même Chrome fermé (tant que Chrome n'est pas
// « forcé à l'arrêt »). Sur ordinateur, Chrome doit tourner en arrière-plan.

const crypto = require('crypto');

const b64u = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => Buffer.from(String(s || '').replace(/-/g, '+').replace(/_/g, '/'), 'base64');
const fmtDA = (n) => `${Math.round(Number(n) || 0).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} DA`;

// ── Chiffrement du contenu (RFC 8291, aes128gcm) ─────────────────────────────
function encryptPayload(subscription, payload) {
  const uaPublic = unb64u(subscription.keys.p256dh);
  const authSecret = unb64u(subscription.keys.auth);
  if (uaPublic.length !== 65 || authSecret.length < 16) throw new Error('Abonnement push invalide');
  const ecdh = crypto.createECDH('prime256v1');
  const asPublic = ecdh.generateKeys();
  const shared = ecdh.computeSecret(uaPublic);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, authSecret, keyInfo, 32));
  const salt = crypto.randomBytes(16);
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const plain = Buffer.concat([Buffer.from(payload, 'utf8'), Buffer.from([2])]); // 2 = dernier bloc
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
  const rs = Buffer.alloc(4); rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, encrypted]);
}

// ── Signature VAPID (RFC 8292) ──────────────────────────────────────────────
function vapidHeader(endpoint, vapid, subject) {
  const aud = new URL(endpoint).origin;
  const header = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const claims = b64u(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject }));
  const key = crypto.createPrivateKey({ key: vapid.privateJwk, format: 'jwk' });
  const sig = crypto.sign('sha256', Buffer.from(`${header}.${claims}`), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${header}.${claims}.${b64u(sig)}, k=${vapid.publicKey}`;
}

function generateVapid() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pubJwk = publicKey.export({ format: 'jwk' });
  const raw = Buffer.concat([Buffer.from([4]), unb64u(pubJwk.x), unb64u(pubJwk.y)]);
  return { publicKey: b64u(raw), privateJwk: privateKey.export({ format: 'jwk' }) };
}

module.exports = function registerPush(app, deps) {
  const { supabase, authMiddleware } = deps;
  const mem = {};

  async function readKey(key) {
    if (!supabase) return mem[key] ?? null;
    const { data, error } = await supabase.from('app_settings').select('value').eq('key', key).maybeSingle();
    if (error) throw error;
    return data?.value ?? null;
  }
  async function writeKey(key, value) {
    if (!supabase) { mem[key] = value; return; }
    const { error } = await supabase.from('app_settings')
      .upsert({ key, value, updated_at: new Date().toISOString() }, { onConflict: 'key' });
    if (error) throw error;
  }

  let vapidCache = null;
  async function getVapid() {
    if (vapidCache) return vapidCache;
    let v = await readKey('push_vapid');
    if (!v?.publicKey || !v?.privateJwk) {
      v = generateVapid();
      await writeKey('push_vapid', v);
    }
    vapidCache = v;
    return v;
  }
  async function getSubs() {
    const v = await readKey('push_subs');
    return Array.isArray(v?.list) ? v.list : [];
  }
  async function saveSubs(list) { await writeKey('push_subs', { list }); }

  async function sendOne(sub, payload, vapid) {
    const body = encryptPayload(sub, JSON.stringify(payload));
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    try {
      const res = await fetch(sub.endpoint, {
        method: 'POST',
        headers: {
          Authorization: vapidHeader(sub.endpoint, vapid, sub.subject || 'mailto:admin@nidly.invalid'),
          TTL: '86400',
          Urgency: 'high',
          'Content-Encoding': 'aes128gcm',
          'Content-Type': 'application/octet-stream'
        },
        body,
        signal: ctrl.signal
      });
      const text = res.ok ? '' : await res.text().catch(() => '');
      return { ok: res.ok, status: res.status, gone: res.status === 404 || res.status === 410, message: text.slice(0, 200) };
    } catch (err) {
      return { ok: false, status: 0, gone: false, message: err.message };
    } finally { clearTimeout(timer); }
  }

  // Envoie à tous les appareils abonnés ; retire ceux qui n'existent plus
  async function notifyAll(payload) {
    const subs = await getSubs();
    if (!subs.length) return { sent: 0, failed: 0, devices: 0 };
    const vapid = await getVapid();
    const results = await Promise.all(subs.map(s => sendOne(s, payload, vapid)));
    const gone = new Set(results.map((r, i) => (r.gone ? subs[i].endpoint : null)).filter(Boolean));
    if (gone.size) await saveSubs(subs.filter(s => !gone.has(s.endpoint))).catch(() => {});
    results.forEach((r, i) => { if (!r.ok && !r.gone) console.warn('⚠️  Notification push refusée :', subs[i].label || '', r.status, r.message); });
    return { sent: results.filter(r => r.ok).length, failed: results.filter(r => !r.ok).length, devices: subs.length - gone.size, results };
  }

  // Appelé à la création d'une commande BaridiMob (ne bloque jamais la commande)
  async function notifyBaridiOrder(order) {
    try {
      const items = (order.items || []).map(i => `${i.name} x${i.qty}`).join(', ');
      const place = [order.wilaya_name, order.shipping_type === 'maison' ? 'domicile' : order.stopdesk_name].filter(Boolean).join(' · ');
      const payload = {
        title: '💳 Nouvelle commande BaridiMob',
        body: [`${order.customer?.name || 'Client'} · ${fmtDA(order.total_amount)}`, items, place].filter(Boolean).join('\n').slice(0, 300),
        tag: `order-${order.id}`,
        url: '/admin/orders.html'
      };
      await Promise.race([notifyAll(payload), new Promise(r => setTimeout(r, 6000))]);
    } catch (err) { console.warn('⚠️  Notification push impossible :', err.message); }
  }

  app.get('/api/push/config', authMiddleware, async (req, res) => {
    try {
      const [vapid, subs] = await Promise.all([getVapid(), getSubs()]);
      res.json({ publicKey: vapid.publicKey, devices: subs.map(s => ({ endpoint: s.endpoint, label: s.label || 'Appareil', created_at: s.created_at })) });
    } catch (err) { console.error('push config', err); res.status(500).json({ message: 'Notifications indisponibles : ' + err.message }); }
  });

  app.post('/api/push/subscribe', authMiddleware, async (req, res) => {
    const sub = req.body?.subscription;
    if (!sub?.endpoint || !/^https:\/\//.test(sub.endpoint) || !sub.keys?.p256dh || !sub.keys?.auth) {
      return res.status(400).json({ message: 'Abonnement invalide' });
    }
    try {
      const origin = String(req.get('origin') || '').trim();
      const entry = {
        endpoint: String(sub.endpoint).slice(0, 1000),
        keys: { p256dh: String(sub.keys.p256dh).slice(0, 200), auth: String(sub.keys.auth).slice(0, 100) },
        label: String(req.body?.label || 'Appareil').slice(0, 80),
        subject: /^https:\/\/[^\s/]+$/.test(origin) ? origin : 'mailto:admin@nidly.invalid',
        created_at: new Date().toISOString()
      };
      const subs = (await getSubs()).filter(s => s.endpoint !== entry.endpoint);
      subs.push(entry);
      await saveSubs(subs.slice(-20));
      res.json({ ok: true, devices: subs.length });
    } catch (err) { console.error('push subscribe', err); res.status(500).json({ message: 'Enregistrement impossible : ' + err.message }); }
  });

  app.post('/api/push/unsubscribe', authMiddleware, async (req, res) => {
    try {
      const endpoint = String(req.body?.endpoint || '');
      const subs = (await getSubs()).filter(s => s.endpoint !== endpoint);
      await saveSubs(subs);
      res.json({ ok: true, devices: subs.length });
    } catch (err) { res.status(500).json({ message: err.message }); }
  });

  app.post('/api/push/test', authMiddleware, async (req, res) => {
    try {
      const r = await notifyAll({
        title: '💳 Test Nidly',
        body: 'Les notifications BaridiMob marchent sur cet appareil.',
        tag: 'nidly-test', url: '/admin/orders.html'
      });
      if (!r.devices) return res.status(400).json({ message: 'Aucun appareil abonné' });
      res.json({ sent: r.sent, failed: r.failed, devices: r.devices });
    } catch (err) { res.status(500).json({ message: err.message }); }
  });

  return { notifyBaridiOrder, notifyAll };
};

module.exports.encryptPayload = encryptPayload;
module.exports.vapidHeader = vapidHeader;
module.exports.generateVapid = generateVapid;
