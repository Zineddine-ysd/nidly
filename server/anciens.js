// ─── Refaire un colis à partir d'un ancien (page Commandes) ──────────────────
// Rien n'est créé ici : on donne seulement à l'admin de quoi remplir « Nouvelle
// commande ». L'ancien peut être une commande de la base, ou un colis qui existe
// seulement chez Yalidine (retrouvé par son numéro de suivi).

const { findInCatalog } = require('./pricing');

const REF = /^[A-Za-z0-9][\w-]{3,39}$/;
const COLONNES = 'id, status, customer_name, customer_phone, wilaya_name, commune_name, stopdesk_name, shipping_type, items, yalidine_tracking, yalidine_status, created_at';
const cleTel = v => String(v ?? '').replace(/\D/g, '').slice(-9);
const oui = v => v === true || v === 1 || v === '1' || v === 'true';
const txt = v => String(v ?? '').replace(/\s+/g, ' ').trim();

// « Lot Mini x1, Lot Standard x2 » → articles. Yalidine ne garde que le montant total.
function articlesDuColis(p, catalogue) {
  const total = Math.max(0, Math.round(Number(p.price) || 0));
  const items = txt(p.product_list).split(/\s*,\s*/).filter(Boolean).map(s => {
    const m = s.match(/^(.*\S)\s+x\s*(\d{1,3})$/i);
    const item = { name: (m ? m[1] : s).slice(0, 200), qty: Math.max(1, Number(m?.[2]) || 1), price: 0 };
    const c = findInCatalog(item, catalogue);
    return c ? { ...item, id: String(c.id), price: Math.round(Number(c.price)) } : item;
  });
  const somme = () => items.reduce((s, i) => s + i.price * i.qty, 0);
  // Un seul article : on connaît son prix d'avant
  if (total && items.length === 1 && total % items[0].qty === 0) items[0].price = total / items[0].qty;
  return { items, total, prix_a_verifier: !items.length || somme() !== total };
}

// Colis Yalidine → même forme qu'une commande de l'admin
function commandeDuColis(p, catalogue, yalDateToIso) {
  const desk = oui(p.is_stopdesk);
  const { items, total, prix_a_verifier } = articlesDuColis(p, catalogue);
  return {
    id: null,
    // Un seul mot : l'envoi avait mis « - » à la place du nom de famille
    customer: { name: [p.firstname, p.familyname].map(txt).filter(x => /[\p{L}\p{N}]/u.test(x)).join(' '), phone: txt(p.contact_phone), address: txt(p.address) },
    wilaya_id: Number(p.to_wilaya_id) || null, wilaya_name: txt(p.to_wilaya_name) || null,
    commune_id: Number(p.to_commune_id) || null, commune_name: txt(p.to_commune_name) || null,
    stopdesk_id: desk ? Number(p.stopdesk_id) || null : null, stopdesk_name: desk ? txt(p.stopdesk_name) || null : null,
    shipping_type: desk ? 'desk' : 'maison',
    shipping_price: oui(p.freeshipping) ? 0 : Math.round(Number(p.delivery_fee) || 0),
    items,
    // Rien à encaisser : payé d'avance ou offert, c'est à la boutique de le dire
    payment_method: total ? 'cod' : 'baridimob_paid',
    yalidine_tracking: txt(p.tracking), yalidine_status: p.last_status || null,
    createdAt: yalDateToIso(p.date_creation),
    prix_a_verifier: !!total && prix_a_verifier, ancien_total: total
  };
}

module.exports = function registerAnciens(app, d) {
  const { supabase, authMiddleware, userError, sendError, rowToOrder, dbListOrderRows, yalStatusGroup } = d;

  const leger = row => {
    const o = rowToOrder(row);
    return {
      id: o.id, status: o.status, items: o.items, customer: { name: o.customer.name, phone: o.customer.phone },
      wilaya_name: o.wilaya_name, commune_name: o.commune_name, stopdesk_name: o.stopdesk_name, shipping_type: o.shipping_type,
      yalidine_tracking: o.yalidine_tracking, yalidine_status: o.yalidine_status, createdAt: o.createdAt
    };
  };

  // Toutes les commandes, même très anciennes : Supabase en donne 1000 au plus à la fois
  async function lireTout(filtre = q => q) {
    if (!supabase) return dbListOrderRows({ limit: 20000 });
    const rows = [];
    for (let i = 0; i < 40; i++) {
      const { data, error } = await filtre(supabase.from('orders').select(COLONNES))
        .order('created_at', { ascending: false }).order('id', { ascending: true }).range(rows.length, rows.length + 999);
      if (error) throw error;
      if (!data?.length) break;
      rows.push(...data);
    }
    return rows;
  }

  app.get('/api/anciens', authMiddleware, async (req, res) => {
    try { res.json((await lireTout()).filter(r => r.yalidine_tracking || ['delivered', 'returned', 'cancelled'].includes(r.status)).map(leger)); }
    catch (err) { sendError(res, err, 'Anciens colis illisibles'); }
  });

  // Commandes pas encore terminées pour ce numéro : évite d'envoyer deux fois
  app.get('/api/anciens/en-cours', authMiddleware, async (req, res) => {
    try {
      const tel = cleTel(req.query.phone), actifs = ['pending', 'confirmed', 'shipped'];
      if (tel.length < 8) return res.json([]);
      const rows = await lireTout(q => q.in('status', actifs));
      res.json(rows.filter(r => actifs.includes(r.status) && cleTel(r.customer_phone) === tel &&
        !['delivered', 'returned'].includes(yalStatusGroup(r.yalidine_status))).map(leger));
    } catch (err) { sendError(res, err, 'Commandes en cours illisibles'); }
  });

  // Un ancien colis en entier, par numéro de suivi (ou numéro de commande)
  app.get('/api/anciens/:ref', authMiddleware, async (req, res) => {
    try {
      const ref = txt(req.params.ref);
      if (!REF.test(ref)) throw userError('Numéro de suivi invalide');
      // Yalidine écrit « yal-ABC123 »
      const refs = [...new Set([ref, ref.replace(/^([a-z]+-)(.+)$/i, (_, a, b) => a.toLowerCase() + b.toUpperCase())])];
      const row = (await dbListOrderRows({ trackings: refs }))[0] || await d.dbGetOrderRow(ref);
      if (row) return res.json(rowToOrder(row));
      if (!d.yalidineConfigured()) throw userError('Aucune commande avec ce numéro', 404);
      const r = await d.yalidineRequest('GET', `/parcels/${encodeURIComponent(refs[refs.length - 1])}`);
      const p = r.status === 200 ? d.unwrapOne(r.body) : null;
      if (r.status !== 200 && r.status !== 404) throw userError(d.yalError(r, `Erreur Yalidine (HTTP ${r.status})`), 502);
      if (!p?.tracking) throw userError('Colis introuvable, ni dans tes commandes ni chez Yalidine', 404);
      const { list } = await d.catalog.loadForOrder();
      res.json(commandeDuColis(p, list || [], d.yalDateToIso));
    } catch (err) { sendError(res, err, 'Ancien colis illisible'); }
  });
};
module.exports.commandeDuColis = commandeDuColis;
