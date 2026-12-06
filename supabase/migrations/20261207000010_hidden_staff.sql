-- Plant Handover: hidden service accounts (e.g. "Backup Service" used by the monthly backup).
-- A hidden person can still sign in with their password, but is not on the sign-in list
-- and not offered in staff pickers. Safe to run more than once.

alter table public.staff add column if not exists hidden boolean not null default false;

create or replace function public.sign_in_roster()
returns table (id uuid, name text, job_title text, role text, has_account boolean)
language sql stable security definer set search_path = public as $$
  select s.id, s.name, s.job_title, s.role, s.auth_user_id is not null
  from public.staff s
  where s.active and not s.hidden and (s.role in ('engineer','manager','administrator') or s.is_admin)
  order by s.name
$$;

-- The monthly backup signs in by name: hidden accounts are found here instead.
create or replace function public.sign_in_hidden_id(p_name text)
returns uuid
language sql stable security definer set search_path = public as $$
  select s.id from public.staff s
  where s.hidden and s.active and s.auth_user_id is not null
    and lower(regexp_replace(btrim(s.name), '\s+', ' ', 'g')) = lower(regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g'))
  limit 1
$$;
grant execute on function public.sign_in_roster() to anon, authenticated;
grant execute on function public.sign_in_hidden_id(text) to anon, authenticated;
