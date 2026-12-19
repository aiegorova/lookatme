-- Схема базы для гардероба. Выполните целиком в Supabase → SQL Editor → New query → Run.

create extension if not exists pgcrypto;

create table if not exists clients (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  note text,
  created_at timestamptz not null default now()
);

create table if not exists categories (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  sort int not null default 0
);

create table if not exists subcategories (
  id uuid primary key default gen_random_uuid(),
  category_id uuid not null references categories(id) on delete cascade,
  name text not null,
  sort int not null default 0,
  unique (category_id, name)
);

create table if not exists reasons (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  sort int not null default 0
);

create table if not exists items (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references clients(id) on delete cascade,
  subcategory_id uuid references subcategories(id) on delete set null,
  name text not null default '',
  image_path text,
  sig text,             -- «отпечаток» картинки для поиска совпадений при импорте PDF
  aspect real,
  status text not null default 'have' check (status in ('have', 'no', 'wait')),
  reason_id uuid references reasons(id) on delete set null,
  note text,
  link text,
  source text,
  created_at timestamptz not null default now()
);

create table if not exists outfits (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references clients(id) on delete cascade,
  name text not null default '',
  note text,
  source text,
  sort int not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists outfit_items (
  id uuid primary key default gen_random_uuid(),
  outfit_id uuid not null references outfits(id) on delete cascade,
  item_id uuid not null references items(id) on delete cascade,
  image_path text,      -- своя картинка вещи в этом образе (например, половинка куртки), иначе берётся фото вещи
  x real not null default 0,
  y real not null default 0,
  w real not null default 0.3,
  h real not null default 0.3,
  z int not null default 0
);

create index if not exists items_client_idx on items(client_id);
create index if not exists outfits_client_idx on outfits(client_id);
create index if not exists outfit_items_outfit_idx on outfit_items(outfit_id);
create index if not exists outfit_items_item_idx on outfit_items(item_id);

-- Доступ: читать и менять данные могут только вошедшие пользователи
do $$
declare t text;
begin
  foreach t in array array['clients','categories','subcategories','reasons','items','outfits','outfit_items'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists "signed in full access" on %I', t);
    execute format('create policy "signed in full access" on %I for all to authenticated using (true) with check (true)', t);
  end loop;
end $$;

grant usage on schema public to authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;

-- Хранилище картинок
insert into storage.buckets (id, name, public)
values ('wardrobe', 'wardrobe', true)
on conflict (id) do update set public = true;

drop policy if exists "wardrobe read" on storage.objects;
drop policy if exists "wardrobe insert" on storage.objects;
drop policy if exists "wardrobe update" on storage.objects;
drop policy if exists "wardrobe delete" on storage.objects;
create policy "wardrobe read" on storage.objects for select to authenticated using (bucket_id = 'wardrobe');
create policy "wardrobe insert" on storage.objects for insert to authenticated with check (bucket_id = 'wardrobe');
create policy "wardrobe update" on storage.objects for update to authenticated using (bucket_id = 'wardrobe');
create policy "wardrobe delete" on storage.objects for delete to authenticated using (bucket_id = 'wardrobe');
