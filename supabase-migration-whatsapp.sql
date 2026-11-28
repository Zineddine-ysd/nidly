-- Migration idempotente : messagerie WhatsApp Cloud API (page « Messages » de l'admin Nidly)
-- À exécuter UNE fois dans Supabase (Dashboard > SQL Editor > New query > Run).
-- Sans danger si déjà exécutée : tout est en "if not exists".

-- 1) Une ligne par client WhatsApp (numéro au format international sans +, ex : 213551901977)
create table if not exists wa_contacts (
  wa_id           text primary key,
  name            text,
  last_in_at      timestamptz,          -- dernier message REÇU du client (fenêtre de 24 h)
  last_message_at timestamptz,          -- dernier message dans un sens ou l'autre
  last_preview    text,
  last_direction  text,
  unread          integer not null default 0,
  created_at      timestamptz not null default now()
);
create index if not exists wa_contacts_last_message_idx on wa_contacts (last_message_at desc);

-- 2) Tous les messages envoyés / reçus
create table if not exists wa_messages (
  id             uuid primary key default gen_random_uuid(),
  wa_message_id  text unique,           -- identifiant Meta (wamid...)
  wa_id          text not null,
  direction      text not null check (direction in ('in', 'out')),
  type           text not null default 'text',  -- text, image, audio, video, document, template, sticker, location...
  body           text,
  media_id       text,                  -- id du média chez Meta (lisible ~30 jours)
  media_mime     text,
  media_filename text,
  template_name  text,
  order_id       text,                  -- commande liée (si envoyé depuis la page Commandes)
  kind           text,                  -- confirm, shipped, delivery, stopdesk, no_answer, custom, manual
  status         text,                  -- received, sent, delivered, read, failed
  error          text,
  sent_by        text,                  -- email de l'admin qui a envoyé
  created_at     timestamptz not null default now(),
  status_at      timestamptz
);
create index if not exists wa_messages_contact_idx on wa_messages (wa_id, created_at desc);
create index if not exists wa_messages_order_idx   on wa_messages (order_id);
