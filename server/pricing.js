// ─── Prix des commandes du site ──────────────────────────────────────────────
// Le navigateur envoie des noms et des prix, mais on ne le croit pas : chaque
// article est retrouvé dans le catalogue (tables product_lots et products) et
// repart avec le nom et le prix de la boutique.
//   - Lot perso : prix à 0 DA exprès, la boutique le donne à la confirmation.
//   - FoodBox personnalisé : prix recalculé (mêmes paliers que foodbox-personnaliser.html).
//   - Article inconnu : la commande est gardée, mais marquée « to_check » : elle ne
//     part pas chez Yalidine tant que la boutique n'a pas vérifié (Modifier > Enregistrer).

function norm(s) {
  return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

// Garder identique à PALIERS / calcPrix dans products/foodbox-personnaliser.html
const FOODBOX_PALIERS = [
  { min: 30, total: 4950, unitaire: 165 },
  { min: 20, total: 3500, unitaire: 175 },
  { min: 10, total: 1850, unitaire: 185 }
];
function foodboxCustomPrice(total) {
  const p = FOODBOX_PALIERS.find(x => total >= x.min);
  if (!p) return null;
  return Math.round((p.total + (total - p.min) * p.unitaire) / 50) * 50;
}

function persoItem(item) {
  const m = String(item.id || '').match(/^lot-perso-(\d{1,2})-(\d{1,2})-(\d{1,2})$/)
    || String(item.name || '').match(/^lot\s*perso\s+(\d{1,2})-(\d{1,2})-(\d{1,2})(?:\s*\(XL-L-M\))?$/i);
  if (!m) return null;
  const [xl, l, mm] = m.slice(1).map(Number);
  if (!(xl + l + mm)) return null;
  return { ...item, name: `Lot Perso ${xl}-${l}-${mm} (XL-L-M)`, price: 0 };
}

function foodboxCustomItem(item) {
  const m = String(item.id || '').match(/^foodbox-custom-(\d{1,3})x2-(\d{1,3})x3$/);
  if (!m) return null;
  const c2 = Number(m[1]), c3 = Number(m[2]);
  const price = foodboxCustomPrice(c2 + c3);
  if (price === null) return null;
  const parts = [c2 ? `${c2}× 2 comp.` : '', c3 ? `${c3}× 3 comp.` : ''].filter(Boolean);
  return { ...item, name: 'FoodBox Personnalisé — ' + parts.join(' + '), price };
}

// Retrouve un article dans le catalogue (sert au prix et au stock)
function findInCatalog(item, catalog) {
  const usable = catalog.filter(c => c && c.name && Number(c.price) > 0);
  const byId = item.id ? usable.filter(c => String(c.id) === String(item.id)) : [];
  const byName = usable.filter(c => norm(c.name) === norm(item.name));
  // Les vieilles pages utilisent des ids courts (« 1 », « 2 »…) qui peuvent tomber sur
  // un autre produit : un id seul ne suffit que s'il est long (uuid de la base).
  return byId.find(c => byName.includes(c))
    || (byId.length === 1 && String(item.id).length >= 12 ? byId[0] : null)
    || byName.find(c => Number(c.price) === item.price)
    || byName[0]
    || null;
}

function catalogItem(item, catalog) {
  const found = findInCatalog(item, catalog);
  return found ? { ...item, name: String(found.name).slice(0, 200), price: Math.round(Number(found.price)) } : null;
}

// items : déjà passés par sanitizeItems. catalog : [{ id, name, price }], ou null si la base n'a pas répondu.
function priceItems(items, catalog) {
  const notes = [];
  const priced = items.map(item => {
    const ok = persoItem(item) || foodboxCustomItem(item) || catalogItem(item, catalog || []);
    if (!ok) {
      notes.push(`« ${item.name.slice(0, 60)} » ${catalog ? "n'est pas dans le catalogue" : 'pas comparé au catalogue'} : vérifie l'article et le prix (${item.price} DA) avant l'envoi`);
      return { ...item, to_check: true };
    }
    if (ok.price !== item.price) notes.push(`prix de « ${ok.name} » corrigé (${item.price} → ${ok.price} DA)`);
    return ok;
  });
  return { items: priced, notes };
}

module.exports = { priceItems, findInCatalog, foodboxCustomPrice };
