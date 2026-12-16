-- Migration idempotente : mode de paiement des commandes (case « Je souhaite payer avec BaridiMob »)
-- À exécuter UNE fois dans Supabase (Dashboard > SQL Editor > New query > Run).
-- Sans danger si déjà exécutée.
-- Avant cette migration, le site marche quand même : le choix BaridiMob est noté au début des notes.

alter table orders add column if not exists payment_method text not null default 'cod';

-- Reprend les commandes BaridiMob enregistrées avant la migration (choix noté dans les notes)
update orders
set payment_method = 'baridimob',
    notes = nullif(regexp_replace(notes, '^💳 Paiement BaridiMob( — )?', ''), '')
where notes like '💳 Paiement BaridiMob%';
