-- Plant Handover: deleting equipment tags.
-- Phones keep a copy of the tag list and only download what changed since last
-- time, so a deleted tag would stay on them. Each delete therefore stamps
-- settings 'tags_reset'; a phone that sees a new stamp downloads the list afresh.
-- (Only administrators can delete tags - policy tags_admin_del.) Safe to run again.

create or replace function public.equipment_tags_removed() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from gone) then return null; end if;    -- nothing was actually deleted
  insert into public.settings (key, value) values ('tags_reset', jsonb_build_object('at', clock_timestamp()))
  on conflict (key) do update set value = excluded.value;
  return null;
end $$;

drop trigger if exists equipment_tags_removed on public.equipment_tags;
create trigger equipment_tags_removed after delete on public.equipment_tags
  referencing old table as gone
  for each statement execute function public.equipment_tags_removed();
