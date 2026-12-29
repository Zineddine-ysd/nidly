// ─── Images chez Cloudflare R2 ───────────────────────────────────────────────
// Le stockage qui sert déjà les photos du site (dossier « assets »). R2 parle le même
// langage que S3 : on signe la demande ici, sans librairie en plus.
// Variables à mettre sur l'hébergeur (jamais dans le code, le dépôt est public) :
//   R2_ACCOUNT_ID, R2_BUCKET, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY
//   R2_PUBLIC_URL (facultatif : l'adresse publique, sinon celle d'aujourd'hui)
// Sans elles, les photos vont dans Supabase, comme avant.

const crypto = require('crypto');

const env = (k) => String(process.env[k] || '').trim();
const PUBLIC_URL = (env('R2_PUBLIC_URL') || 'https://pub-12434a5f32c545c093a23ed6f43df5d8.r2.dev').replace(/\/+$/, '');
const FOLDER = 'assets/envois/'; // les photos envoyées depuis l'admin : les seules qu'on a le droit d'effacer

const ready = () => !!(/^[a-f0-9]{32}$/i.test(env('R2_ACCOUNT_ID')) && env('R2_BUCKET') && env('R2_ACCESS_KEY_ID') && env('R2_SECRET_ACCESS_KEY'));
const sha = (v) => crypto.createHash('sha256').update(v).digest('hex');
const hmac = (k, v) => crypto.createHmac('sha256', k).update(v).digest();
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());

// Signature AWS v4 (région « auto », service « s3 »)
function sign({ method, path, query = {}, headers = {}, body = '', now = new Date(), accessKey, secret, host }) {
  const stamp = now.toISOString().replace(/[-:]|\.\d{3}/g, ''), day = stamp.slice(0, 8);
  const hash = sha(body);
  const all = Object.fromEntries(Object.entries({ ...headers, host, 'x-amz-content-sha256': hash, 'x-amz-date': stamp }).map(([k, v]) => [k.toLowerCase(), String(v).trim()]));
  const names = Object.keys(all).sort();
  const qs = Object.keys(query).sort().map(k => `${enc(k)}=${enc(String(query[k]))}`).join('&');
  const uri = path.split('/').map(enc).join('/');
  const canonical = [method, uri, qs, names.map(k => `${k}:${all[k]}\n`).join(''), names.join(';'), hash].join('\n');
  const scope = `${day}/auto/s3/aws4_request`;
  const key = hmac(hmac(hmac(hmac('AWS4' + secret, day), 'auto'), 's3'), 'aws4_request');
  const signature = crypto.createHmac('sha256', key).update(['AWS4-HMAC-SHA256', stamp, scope, sha(canonical)].join('\n')).digest('hex');
  const { host: _h, ...sent } = all;
  return { url: `https://${host}${uri}${qs ? '?' + qs : ''}`, headers: { ...sent, authorization: `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}` } };
}

async function call(method, key, { query, headers, body } = {}) {
  const r = sign({ method, path: `/${env('R2_BUCKET')}${key ? '/' + key : ''}`, query, headers, body: body || '', accessKey: env('R2_ACCESS_KEY_ID'), secret: env('R2_SECRET_ACCESS_KEY'), host: `${env('R2_ACCOUNT_ID')}.r2.cloudflarestorage.com` });
  const res = await fetch(r.url, { method, headers: r.headers, body: body || undefined, signal: AbortSignal.timeout(30000) });
  if (!res.ok && !(method === 'DELETE' && res.status === 404)) {
    const code = (/<Code>([^<]+)</.exec(await res.text().catch(() => '')) || [])[1] || '';
    throw new Error(`Cloudflare R2 a refusé (${res.status}${code ? ' ' + code : ''})`);
  }
  return res;
}

async function put(name, buf, type) {
  await call('PUT', FOLDER + name, { body: buf, headers: { 'content-type': type, 'cache-control': 'public, max-age=31536000' } });
  return `${PUBLIC_URL}/${FOLDER}${name}`;
}
// Efface une photo envoyée depuis l'admin ; ne touche à aucune autre
async function remove(url) {
  const base = `${PUBLIC_URL}/${FOLDER}`;
  const name = String(url || '').startsWith(base) ? url.slice(base.length) : '';
  if (/^[\w.-]+$/.test(name)) await call('DELETE', FOLDER + name);
}
// Toutes les images du dossier « assets », les plus récentes d'abord
async function list() {
  const out = [];
  let token = null;
  for (let page = 0; page < 5; page++) {
    const xml = await (await call('GET', '', { query: { 'list-type': '2', prefix: 'assets/', 'max-keys': '1000', ...(token ? { 'continuation-token': token } : {}) } })).text();
    for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
      const get = (t) => ((new RegExp(`<${t}>([^<]*)</${t}>`)).exec(m[1]) || [])[1] || '';
      const key = get('Key').replace(/&amp;/g, '&');
      if (/\.(jpe?g|png|webp|gif|avif)$/i.test(key)) out.push({ url: `${PUBLIC_URL}/${key.split('/').map(encodeURIComponent).join('/')}`, at: get('LastModified') });
    }
    token = (/<NextContinuationToken>([^<]+)</.exec(xml) || [])[1];
    if (!token) break;
  }
  return out.sort((a, b) => b.at.localeCompare(a.at));
}

module.exports = { ready, put, remove, list, sign, PUBLIC_URL, FOLDER };
