/* ── Colis retournés : lecture de l'export Yalidine et tri des clients ─────────
   Utilisé par retours.html. Aucune donnée n'est envoyée d'ici.

   Qui relancer se décide sur la DERNIÈRE tentative du livreur :
   - jamais venu au bureau, absent, ne répond pas, injoignable → à relancer ;
   - annulé, pas commandé, refusé, ne peut pas payer → laissé de côté ;
   - raison inconnue → laissé de côté, à rajouter à la main.
*/
(function (root) {
  // Minuscules, sans accents, sans les \' de l'export
  const norm = s => String(s ?? '').replace(/\\/g, '').replace(/[’`]/g, "'")
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
  const clean = s => String(s ?? '').replace(/\\(['"])/g, '$1').replace(/\s+/g, ' ').trim();

  // Texte {raison} mis dans le message : écrit pour suivre « Votre commande nous est revenue : … »
  const RAISONS = {
    bureau: { label: 'Jamais venu au bureau', texte: "elle n'a pas été récupérée au bureau de livraison" },
    absent: { label: 'Absent', texte: "vous n'étiez pas là au moment de la livraison" },
    injoignable: { label: 'Injoignable', texte: "le livreur n'a pas réussi à vous joindre" }
  };

  // Raison écrite par Yalidine → { relancer, cat, label }
  function classer(raison) {
    const r = norm(raison);
    if (/annul/.test(r)) return { relancer: false, cat: 'annule', label: 'Annulé par le client' };
    if (/pas commande/.test(r)) return { relancer: false, cat: 'annule', label: "Dit qu'il n'a pas commandé" };
    if (/refus/.test(r)) return { relancer: false, cat: 'annule', label: 'Colis refusé' };
    if (/pay/.test(r)) return { relancer: false, cat: 'paiement', label: 'Ne pouvait pas payer' };
    if (/no.?show|pas presente|pas venu/.test(r)) return { relancer: true, cat: 'bureau', label: RAISONS.bureau.label };
    if (/injoignable|repond pas|ne repond|eteint/.test(r)) return { relancer: true, cat: 'injoignable', label: RAISONS.injoignable.label };
    if (/absent|report/.test(r)) return { relancer: true, cat: 'absent', label: RAISONS.absent.label };
    return { relancer: false, cat: 'inconnu', label: r ? clean(raison) : 'Raison non indiquée' };
  }

  // « Echèc livraison (Client absent (échoué)) » → « Client absent (échoué) »
  function raisonDe(cellule) {
    const s = clean(cellule);
    const m = s.match(/\((.*)\)\s*$/);
    return m ? m[1].trim() : s;
  }

  // Nom complet : sans « - », sans mot répété. On n'utilise pas le prénom seul,
  // parce que prénom et nom sont souvent inversés dans l'export.
  function nomComplet(prenom, nom) {
    const vus = new Set();
    return `${clean(prenom)} ${clean(nom)}`.split(' ')
      .filter(m => /[\p{L}\p{N}]/u.test(m) && !vus.has(norm(m)) && vus.add(norm(m))).join(' ');
  }

  function telephone(v) {
    let d = String(v ?? '').replace(/\D/g, '');
    if (d.length === 9 && /^[567]/.test(d)) d = '0' + d; // zéro perdu par Excel
    return d;
  }
  const cleTel = v => telephone(v).slice(-9);

  const COLS = {
    tracking: ['tracking'], statut: ['dernier statut'], prenom: ['prenom'], nom: ['nom'], phone: ['telephone'],
    commune: ['commune'], wilaya: ['wilaya destination'], articles: ['designation'], total: ['prix a ramasser', 'prix'],
    retourLe: ['date dernier statut']
  };

  // Lignes du fichier → { colis: [retours], autres: nombre de colis pas en retour, tests }
  function lireRetours(table, { nomTest = '' } = {}) {
    const h = table.findIndex(r => r.some(c => norm(c) === 'tracking'));
    if (h < 0) throw new Error("Colonne « tracking » introuvable : est-ce bien l'export Yalidine ?");
    const head = table[h].map(norm);
    const idx = {};
    for (const [k, noms] of Object.entries(COLS)) idx[k] = noms.map(n => head.indexOf(n)).find(i => i >= 0) ?? -1;
    if (idx.phone < 0) throw new Error('Colonne « téléphone » introuvable dans le fichier');
    if (idx.statut < 0) throw new Error('Colonne « dernier statut » introuvable dans le fichier');
    // « première tentative », « deuxième tentative »… autant qu'il y en a, sans les dates
    const tent = head.map((n, i) => (/tentative$/.test(n) && !/^date/.test(n) ? i : -1)).filter(i => i >= 0);
    if (!tent.length) throw new Error("Colonnes « tentative » introuvables : exporte la liste complète depuis Yalidine");

    let autres = 0, tests = 0;
    const colis = [], autresTel = new Set();
    table.slice(h + 1).filter(r => r.some(c => c !== null && c !== '')).forEach((r, i) => {
      const get = k => (idx[k] >= 0 ? clean(r[idx[k]]) : '');
      const statut = get('statut'), s = norm(statut), phone = telephone(get('phone'));
      if (!/^retour|echec livraison/.test(s)) { autres++; if (phone) autresTel.add(cleTel(phone)); return; }
      const client = nomComplet(get('prenom'), get('nom'));
      const total = Number(idx.total >= 0 ? r[idx.total] : 0) || 0;
      if (nomTest && !total && norm(client) === norm(nomTest)) { tests++; return; }
      const raisons = tent.map(c => clean(r[c])).filter(Boolean).map(raisonDe);
      const raison = raisons[raisons.length - 1] || '';
      colis.push({
        key: i, tracking: get('tracking'), statut, client, phone, commune: get('commune'), wilaya: get('wilaya'),
        articles: get('articles'), total, retourLe: get('retourLe'), raisons, raison,
        ...classer(raison), revenu: s === 'retourne au vendeur'
      });
    });
    // Même numéro : un seul message. Et on signale ceux qui ont un autre colis livré ou en route.
    const vus = new Set();
    for (const c of colis) {
      const t = cleTel(c.phone);
      c.autreColis = !!t && autresTel.has(t);
      c.doublon = false;
      if (c.relancer && t) { c.doublon = vus.has(t); vus.add(t); }
    }
    return { colis, autres, tests };
  }

  const api = { norm, classer, raisonDe, nomComplet, telephone, cleTel, lireRetours, RAISONS };
  root.Retours = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
