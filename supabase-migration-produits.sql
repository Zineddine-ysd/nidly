-- Migration idempotente : gestion des produits depuis l'admin (photos, lots, stock)
-- À exécuter UNE fois dans Supabase (Dashboard > SQL Editor > New query > Run).
-- Sans danger si déjà exécutée : rien n'est supprimé, aucun prix n'est changé.
-- Avant cette migration, le site marche comme avant ; seule la page « Produits » de
-- l'admin attend.

-- 1) Produits : textes en arabe, plusieurs photos, prix barré, stock, visible, ordre, adresse
alter table products add column if not exists name_ar          text;
alter table products add column if not exists description_ar   text;
alter table products add column if not exists images           jsonb   not null default '[]'::jsonb;
alter table products add column if not exists compare_at_price integer;
alter table products add column if not exists stock            integer;                      -- vide = stock non suivi
alter table products add column if not exists active           boolean not null default true; -- false = masqué
alter table products add column if not exists position         integer not null default 1000; -- ordre sur l'accueil
alter table products add column if not exists slug             text;                         -- adresse : /p/<slug>
alter table products add column if not exists page_url         text;                         -- page faite à la main (pubs)
create unique index if not exists products_slug_idx on products (slug) where slug is not null;

-- 2) Lots / variantes : chaque lot est rattaché à un produit
alter table product_lots add column if not exists name_ar          text;
alter table product_lots add column if not exists compare_at_price integer;
alter table product_lots add column if not exists stock            integer;
alter table product_lots add column if not exists active           boolean not null default true;
alter table product_lots add column if not exists position         integer not null default 1000;
do $$
declare id_type text;
begin
  -- même type que products.id, quel qu'il soit
  select format_type(atttypid, atttypmod) into id_type
  from pg_attribute where attrelid = 'products'::regclass and attname = 'id';
  execute format('alter table product_lots add column if not exists product_id %s', id_type);
end $$;
create index if not exists product_lots_product_idx on product_lots (product_id);

-- 3) Commandes : ce qui a été retiré du stock pour cette commande (vide = commande d'avant)
alter table orders add column if not exists stock_held jsonb;

-- 4) Les produits déjà en ligne : on garde leurs pages, leurs lots et leurs photos
update products set page_url = 'products/nidlylots.html'
where page_url is null and name = 'Boîtes de Rangement';
update products set page_url = 'products/foodbox-lots.html'
where page_url is null and name in ('FOODBOX 2 Compartiments', 'FOODBOX 3 Compartiments');

-- Rattache les lots de ces pages à leur produit (« Lot Mini » était rangé sous FoodBox)
update product_lots l set product_id = p.id from products p
where p.page_url = 'products/nidlylots.html' and l.slug in ('lot-mini', 'lot-standard', 'lot-mega')
  and l.product_id is distinct from p.id;
update product_lots l set product_id = p.id from products p
where p.name = 'FOODBOX 2 Compartiments' and l.slug like 'Lot % — 2 compartiments'
  and l.product_id is distinct from p.id;
update product_lots l set product_id = p.id from products p
where p.name = 'FOODBOX 3 Compartiments' and l.slug like 'Lot % — 3 compartiments'
  and l.product_id is distinct from p.id;
update product_lots set position = case slug
    when 'lot-mini' then 1 when 'lot-standard' then 2 when 'lot-mega' then 3
    when 'Lot 10 — 2 compartiments' then 1 when 'Lot 20 — 2 compartiments' then 2 when 'Lot 30 — 2 compartiments' then 3
    when 'Lot 10 — 3 compartiments' then 1 when 'Lot 20 — 3 compartiments' then 2 when 'Lot 30 — 3 compartiments' then 3
  end
where coalesce(position, 1000) = 1000 and slug in ('lot-mini', 'lot-standard', 'lot-mega',
  'Lot 10 — 2 compartiments', 'Lot 20 — 2 compartiments', 'Lot 30 — 2 compartiments',
  'Lot 10 — 3 compartiments', 'Lot 20 — 3 compartiments', 'Lot 30 — 3 compartiments');

-- Photos des deux FoodBox : l'adresse enregistrée était « A + '2compa3.jpg' », donc image cassée sur l'accueil
update products
set image_url = 'https://pub-12434a5f32c545c093a23ed6f43df5d8.r2.dev/assets/' || substring(image_url from '''([^'']+)''')
where image_url like 'A + ''%''';
update products set image_url = 'https://pub-12434a5f32c545c093a23ed6f43df5d8.r2.dev/assets/sav.jpg'
where image_url is null and name = 'Kit Douche Zen';
update products set image_url = 'https://pub-12434a5f32c545c093a23ed6f43df5d8.r2.dev/assets/demo.png'
where image_url is null and name = 'Boîtes de Rangement';
update products set images = jsonb_build_array(image_url)
where images = '[]'::jsonb and image_url is not null;

-- 5) Dossier des photos (Supabase Storage) : lisible par tous, écrit seulement par le serveur
insert into storage.buckets (id, name, public)
values ('nidly-produits', 'nidly-produits', true)
on conflict (id) do nothing;

-- 6) Mouvement de stock en une seule opération : deux clientes ne peuvent pas prendre
--    la même dernière pièce. Clés : « p:<id produit> » ou « l:<id lot> ».
--    p_order  : commande concernée (vide pour une commande pas encore créée)
--    p_wanted : ce que la commande doit retenir au total, ex. {"l:abc": 2}
--    p_strict : true = refuser s'il n'y a pas assez de stock (commandes du site)
create or replace function nidly_stock_set(p_order text, p_wanted jsonb, p_strict boolean default false)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_held    jsonb := '{}'::jsonb;
  v_missing jsonb := '[]'::jsonb;
  v_left    integer;
  v_diff    integer;
  v_key     text;
  v_keys    text[];
begin
  if p_order is not null then
    select stock_held into v_held from orders where id::text = p_order for update;
    if not found then return jsonb_build_object('ok', false, 'error', 'order'); end if;
    if v_held is null then return jsonb_build_object('ok', true, 'skipped', true); end if;
  end if;

  -- Toujours dans le même ordre : deux commandes ne peuvent pas se bloquer l'une l'autre
  select coalesce(array_agg(k order by k), '{}') into v_keys
  from (select jsonb_object_keys(p_wanted) as k union select jsonb_object_keys(v_held)) keys
  where k like 'p:%' or k like 'l:%';

  -- 1er passage : verrouille et vérifie, sans toucher à rien
  foreach v_key in array v_keys loop
    v_diff := coalesce((p_wanted ->> v_key)::integer, 0) - coalesce((v_held ->> v_key)::integer, 0);
    v_left := null;
    if v_key like 'p:%' then select stock into v_left from products     where id::text = substr(v_key, 3) for update;
    else                     select stock into v_left from product_lots where id::text = substr(v_key, 3) for update;
    end if;
    if p_strict and v_diff > 0 and v_left is not null and v_left < v_diff then
      v_missing := v_missing || jsonb_build_object('key', v_key, 'left', greatest(v_left, 0));
    end if;
  end loop;
  if jsonb_array_length(v_missing) > 0 then
    return jsonb_build_object('ok', false, 'missing', v_missing);
  end if;

  -- 2e passage : applique
  foreach v_key in array v_keys loop
    v_diff := coalesce((p_wanted ->> v_key)::integer, 0) - coalesce((v_held ->> v_key)::integer, 0);
    if v_diff <> 0 then
      if v_key like 'p:%' then update products     set stock = stock - v_diff where id::text = substr(v_key, 3) and stock is not null;
      else                     update product_lots set stock = stock - v_diff where id::text = substr(v_key, 3) and stock is not null;
      end if;
    end if;
  end loop;
  if p_order is not null then
    update orders set stock_held = p_wanted where id::text = p_order;
  end if;
  return jsonb_build_object('ok', true);
end $$;

-- Seul le serveur peut bouger le stock (jamais une visiteuse avec une clé publique)
revoke all on function nidly_stock_set(text, jsonb, boolean) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function nidly_stock_set(text, jsonb, boolean) from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on function nidly_stock_set(text, jsonb, boolean) from authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function nidly_stock_set(text, jsonb, boolean) to service_role;
  end if;
end $$;

-- 7) L'API Supabase relit la structure tout de suite
notify pgrst, 'reload schema';
