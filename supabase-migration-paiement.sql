-- Migration idempotente : mode de paiement des commandes
--   cod            = paiement à la livraison (par défaut)
--   baridimob      = le client a coché « Je souhaite payer avec BaridiMob »
--   baridimob_paid = paiement BaridiMob reçu (bouton « Payé ») : colis Yalidine à 0 DA
-- À exécuter UNE fois dans Supabase (Dashboard > SQL Editor > New query > Run).
-- Sans danger si déjà exécutée.
-- Avant cette migration, le site marche quand même : le choix est noté au début des notes.

alter table orders add column if not exists payment_method text not null default 'cod';

-- Reprend les commandes enregistrées avant la migration (choix noté dans les notes)
update orders
set payment_method = 'baridimob_paid',
    notes = nullif(regexp_replace(notes, '^✅ Payé par BaridiMob( — )?', ''), '')
where notes like '✅ Payé par BaridiMob%';

update orders
set payment_method = 'baridimob',
    notes = nullif(regexp_replace(notes, '^💳 Paiement BaridiMob( — )?', ''), '')
where notes like '💳 Paiement BaridiMob%';
