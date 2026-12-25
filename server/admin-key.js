// ─── Clé qui signe les connexions admin ──────────────────────────────────────
// 1) JWT_SECRET si la variable est définie sur le serveur.
// 2) Sinon, une clé aléatoire créée une seule fois et gardée dans Supabase
//    (app_settings, clé « admin_session_key »), jamais écrite dans le code.
// Personne n'est bloqué hors de l'admin : au pire, il faut se reconnecter une fois.

const crypto = require('crypto');

// Valeurs publiques (ancien code, .env.example) : refusées même si quelqu'un les recopie
const PUBLIC_VALUES = ['nidly-secret-change-en-prod', 'change-moi-par-une-longue-chaine-aleatoire'];
const ROW_KEY = 'admin_session_key';

module.exports = function createAdminKey(supabase) {
  const fromEnv = String(process.env.JWT_SECRET || '').trim();
  const envOk = !!fromEnv && !PUBLIC_VALUES.includes(fromEnv);
  if (!envOk) console.warn('⚠️  JWT_SECRET absent : une clé aléatoire gardée en base est utilisée pour les connexions admin');
  let cached = envOk ? process.env.JWT_SECRET : null;
  let pending = null;

  async function load() {
    if (!supabase) return crypto.randomBytes(48).toString('hex'); // dev local : valable jusqu'au redémarrage
    const read = async () => {
      const { data, error } = await supabase.from('app_settings').select('value').eq('key', ROW_KEY).maybeSingle();
      if (error) throw new Error(error.message);
      return typeof data?.value?.key === 'string' && data.value.key.length >= 64 ? data.value.key : null;
    };
    const existing = await read();
    if (existing) return existing;
    // ignoreDuplicates + relecture : deux serveurs qui démarrent ensemble gardent la même clé
    const { error } = await supabase.from('app_settings').upsert(
      { key: ROW_KEY, value: { key: crypto.randomBytes(48).toString('hex') }, updated_at: new Date().toISOString() },
      { onConflict: 'key', ignoreDuplicates: true });
    if (error) throw new Error(error.message);
    const saved = await read();
    if (!saved) throw new Error('clé admin non enregistrée');
    return saved;
  }

  // Rejette si la base ne répond pas : on répond 503, jamais avec une clé devinable
  async function getAdminKey() {
    if (cached) return cached;
    if (!pending) pending = load().then(k => { cached = k; return k; }).finally(() => { pending = null; });
    return pending;
  }
  return { getAdminKey, envOk };
};
