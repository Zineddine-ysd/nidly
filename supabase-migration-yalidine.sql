-- Migration idempotente : suivi Yalidine complet + réglages du panel admin Nidly
-- À exécuter UNE fois dans Supabase (Dashboard > SQL Editor > New query > Run).
-- Sans danger si déjà exécutée : tout est en "if not exists".

-- 1) Colonnes de suivi Yalidine sur les commandes
alter table orders add column if not exists updated_at             timestamptz default now();
alter table orders add column if not exists yalidine_tracking      text;
alter table orders add column if not exists yalidine_label         text;
alter table orders add column if not exists yalidine_import_id     text;
alter table orders add column if not exists yalidine_status        text;
alter table orders add column if not exists yalidine_status_date   timestamptz;  -- date du dernier statut
alter table orders add column if not exists yalidine_status_reason text;         -- motif (ex : "Client ne répond pas")
alter table orders add column if not exists yalidine_data          jsonb;        -- dernière fiche complète du colis
alter table orders add column if not exists yalidine_history       jsonb;        -- historique des statuts
alter table orders add column if not exists yalidine_synced_at     timestamptz;  -- dernière synchro
alter table orders add column if not exists yalidine_delivery_fee  numeric;      -- frais facturés par Yalidine

create index if not exists orders_yalidine_tracking_idx on orders (yalidine_tracking);
create index if not exists orders_created_at_idx        on orders (created_at desc);

-- 2) Nouveau statut "returned" (colis retourné) : on retire l'éventuelle contrainte
--    qui n'autorisait que pending/confirmed/shipped/delivered/cancelled, puis on la
--    recrée avec "returned" en plus.
alter table orders drop constraint if exists orders_status_check;
alter table orders add constraint orders_status_check
  check (status in ('pending','confirmed','shipped','delivered','returned','cancelled'));

-- 3) Réglages du panel admin (WhatsApp, modèles de messages, calculateur, colis par défaut)
create table if not exists app_settings (
  key        text primary key,
  value      jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
