-- Plant Handover: equipment tags keep every field the "Add tag" form collects,
-- and the database (not each phone's clock) stamps when a tag changed.
-- Safe to run more than once.

alter table public.equipment_tags
  add column if not exists alt        text[]      not null default '{}',
  add column if not exists sw_healthy text        not null default '',
  add column if not exists sw_active  text        not null default '',
  add column if not exists pcv_sp     text        not null default '',
  add column if not exists service    text        not null default '',
  add column if not exists serial     text        not null default '',
  add column if not exists system     text        not null default '',
  add column if not exists comment    text        not null default '',
  add column if not exists added_by   text        not null default '',
  add column if not exists created_at timestamptz not null default now();

-- Phones download only the tags changed since their last sync (updated_at > last seen).
-- A phone with a slow clock used to write an "old" updated_at, and other phones then
-- never picked that tag up. The server clock is now the only one used.
create or replace function public.equipment_tags_touch() returns trigger
language plpgsql set search_path = public as $$
begin
  new.tag_no := upper(btrim(regexp_replace(new.tag_no, '\s+', ' ', 'g')));
  new.updated_at := clock_timestamp();
  if tg_op = 'INSERT' then
    new.created_at := coalesce(new.created_at, now());
  else
    new.created_at := old.created_at;      -- never rewritten by an edit
    new.added_by   := old.added_by;
  end if;
  return new;
end $$;

drop trigger if exists equipment_tags_touch on public.equipment_tags;
create trigger equipment_tags_touch before insert or update on public.equipment_tags
  for each row execute function public.equipment_tags_touch();

alter table public.equipment_tags drop constraint if exists equipment_tags_no_blank;
alter table public.equipment_tags add constraint equipment_tags_no_blank check (btrim(tag_no) <> '') not valid;
