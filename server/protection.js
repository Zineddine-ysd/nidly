// ─── Protection contre les essais en boucle ──────────────────────────────────
// Compteurs en mémoire, sans dépendance : une limite par adresse IP (et par
// numéro de téléphone pour les commandes). Les limites sont larges exprès : en
// Algérie, beaucoup de clientes partagent la même IP mobile.

// Adresse du visiteur. Derrière l'hébergeur, la connexion vient du proxy : on lit
// l'en-tête qu'il ajoute. null = impossible à connaître, dans ce cas on ne limite
// pas (sinon toutes les clientes partageraient le même compteur).
function clientIp(req) {
  const h = (k) => String(req.headers?.[k] || '').split(',')[0].trim();
  const ip = h('cf-connecting-ip') || h('true-client-ip') || h('x-real-ip') || h('x-forwarded-for');
  if (ip) return ip.slice(0, 60);
  // Pas d'en-tête : connexion directe (dev), ou proxy interne qu'il ne faut pas compter
  const direct = String(req.socket?.remoteAddress || '').replace(/^::ffff:/, '');
  if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|f[cd])/i.test(direct)) return null;
  return direct || null;
}

function createLimiter({ max, windowMs, maxKeys = 20000 }) {
  const hits = new Map(); // clé → { n, reset }
  function entry(key) {
    const e = hits.get(key);
    if (e && e.reset > Date.now()) return e;
    if (e) hits.delete(key);
    return null;
  }
  function cleanup() {
    const now = Date.now();
    for (const [k, e] of hits) if (e.reset <= now) hits.delete(k);
    // Toujours trop de clés (attaque depuis plein d'IP) : on retire les plus anciennes
    for (const k of hits.keys()) { if (hits.size <= maxKeys) break; hits.delete(k); }
  }
  return {
    // Secondes à attendre si la limite est atteinte, 0 sinon
    blockedFor(key) {
      const e = key ? entry(key) : null;
      return e && e.n >= max ? Math.max(1, Math.ceil((e.reset - Date.now()) / 1000)) : 0;
    },
    hit(key) {
      if (!key) return;
      const e = entry(key);
      if (e) { e.n++; return; }
      if (hits.size >= maxKeys) cleanup();
      hits.set(key, { n: 1, reset: Date.now() + windowMs });
    },
    reset(key) { hits.delete(key); }
  };
}

function tooMany(res, seconds, message) {
  res.setHeader('Retry-After', String(seconds));
  const min = Math.ceil(seconds / 60);
  return res.status(429).json({ message: `${message} Réessaie dans ${min} minute${min > 1 ? 's' : ''}.` });
}

// Middleware : compte chaque appel par IP
function limitByIp(limiter, message) {
  return function rateLimit(req, res, next) {
    const ip = clientIp(req);
    const wait = limiter.blockedFor(ip);
    if (wait) return tooMany(res, wait, message);
    limiter.hit(ip);
    next();
  };
}

module.exports = { clientIp, createLimiter, limitByIp, tooMany };
