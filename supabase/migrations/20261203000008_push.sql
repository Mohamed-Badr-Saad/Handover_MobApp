-- Plant Handover: phone notifications (Web Push).
--
-- How it works
--   1. A phone that allows notifications saves its push address with push_subscribe().
--   2. Every row added to public.notifications (new handover, comment, action ...)
--      fires notifications_push(), which picks the people who may see it
--      (managers' database -> managers only; never the person who did it)
--      and asks the Cloudflare Worker (/api/push) to deliver it.
--   3. The Worker encrypts and sends the message, and reports dead addresses back
--      with push_gone() so they are removed.
--
-- The Worker address and the shared secret live in private.settings, which the
-- app (anon / signed-in users) cannot read. Read the secret once with:
--   select value from private.settings where key = 'push_secret';
-- and save it in Cloudflare as the secret PUSH_SECRET.
-- Safe to run more than once.

create extension if not exists pg_net with schema extensions;

create schema if not exists private;
revoke all on schema private from public;
revoke all on schema private from anon, authenticated;

create table if not exists private.settings (
  key   text primary key,
  value text not null
);
revoke all on private.settings from public, anon, authenticated;
-- Row Level Security with no policies: nobody but the database owner (and the
-- functions below, which run as the owner) can read it.
alter table private.settings enable row level security;

insert into private.settings (key, value) values
  ('push_url',    'https://handover-mobapp.badrm7103.workers.dev/api/push'),
  ('push_secret', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
on conflict (key) do nothing;

-- ----------------------------------------------------------------------------- subscriptions

create table if not exists public.push_subscriptions (
  endpoint   text primary key,
  staff_id   uuid not null references public.staff(id) on delete cascade,
  p256dh     text not null,
  auth       text not null,
  user_agent text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists push_subscriptions_staff_idx on public.push_subscriptions (staff_id);

alter table public.push_subscriptions enable row level security;
drop policy if exists push_read_own on public.push_subscriptions;
create policy push_read_own on public.push_subscriptions for select to authenticated
  using (staff_id = (select public.my_staff_id()));
-- No insert/update/delete policies: changes go through the functions below.
revoke all on public.push_subscriptions from anon;
grant select on public.push_subscriptions to authenticated;

-- Save this phone's push address for the signed-in person. If someone else used
-- the same phone before, the phone now belongs to the new person.
create or replace function public.push_subscribe(p_endpoint text, p_p256dh text, p_auth text, p_ua text default '')
returns void language plpgsql security definer set search_path = public as $$
declare v_me uuid := public.my_staff_id();
begin
  if v_me is null then raise exception 'not allowed' using errcode = '42501'; end if;
  if p_endpoint is null or p_endpoint !~ '^https://' or length(p_endpoint) > 1000
     or coalesce(p_p256dh, '') = '' or coalesce(p_auth, '') = '' then
    raise exception 'bad subscription' using errcode = '22023';
  end if;
  insert into public.push_subscriptions (endpoint, staff_id, p256dh, auth, user_agent)
  values (p_endpoint, v_me, p_p256dh, p_auth, left(coalesce(p_ua, ''), 300))
  on conflict (endpoint) do update
    set staff_id = excluded.staff_id, p256dh = excluded.p256dh, auth = excluded.auth,
        user_agent = excluded.user_agent, updated_at = now();
end $$;

-- Stop notifications on this phone (sign-out, or "Turn off" in Profile).
create or replace function public.push_unsubscribe(p_endpoint text)
returns void language sql security definer set search_path = public as $$
  delete from public.push_subscriptions
   where endpoint = p_endpoint and staff_id = public.my_staff_id();
$$;

-- Called by the Worker with the shared secret: remove addresses the push service
-- says no longer exist (app uninstalled, notifications switched off ...).
create or replace function public.push_gone(p_secret text, p_endpoints text[])
returns int language plpgsql security definer set search_path = public as $$
declare v_n int;
begin
  if p_secret is null or p_secret <> (select value from private.settings where key = 'push_secret') then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  delete from public.push_subscriptions where endpoint = any (coalesce(p_endpoints, '{}'));
  get diagnostics v_n = row_count;
  return v_n;
end $$;

revoke all on function public.push_subscribe(text, text, text, text) from public, anon;
revoke all on function public.push_unsubscribe(text) from public, anon;
revoke all on function public.push_gone(text, text[]) from public;
grant execute on function public.push_subscribe(text, text, text, text) to authenticated;
grant execute on function public.push_unsubscribe(text) to authenticated;
grant execute on function public.push_gone(text, text[]) to anon, authenticated;

-- ----------------------------------------------------------------------------- sending

-- The words shown on the phone, the same as the app's Notifications page.
create or replace function public.push_message(n public.notifications)
returns jsonb language plpgsql stable set search_path = public as $$
declare
  who   text := coalesce(nullif(n.actor_name, ''), 'Someone');
  head  text;
  body  text := coalesce(nullif(n.title, ''), '');
  st    text := case n.status when 'info' then 'Info' when 'info_followup' then 'Info & Follow-up'
                              when 'draft' then 'Draft' else coalesce(n.status, '') end;
begin
  head := case n.type
    when 'handover'   then who || ' submitted a handover'
    when 'comment'    then who || ' commented on a handover'
    when 'action'     then who || ' added an action required'
    when 'actionDone' then who || ' completed an action required'
    when 'attachment' then who || ' attached a file'
    when 'status'     then who || ' changed a status to ' || st
    when 'deleted'    then who || ' deleted a handover'
    when 'import'     then who || ' imported ' || coalesce(n.count, 0) || ' handovers'
    else who || ' updated a handover' end;
  if n.type in ('action', 'actionDone') and coalesce(n.text, '') <> '' then
    body := body || ' - ' || n.text;
  end if;
  if n.db = 'managers' then body := 'Managers'' database · ' || body; end if;
  return jsonb_build_object(
    'title', head,
    'body',  left(body, 240),
    'url',   case when n.handover_id is not null and n.type <> 'deleted'
                  then '#/handover/' || n.handover_id else '#/notifications' end,
    'tag',   'ph-' || coalesce(n.handover_id::text, n.id::text),
    'id',    n.id
  );
end $$;

-- Who gets it: everyone signed up who may see that database, except the author.
create or replace function public.push_targets(p_db text, p_except uuid, p_only uuid default null)
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('endpoint', p.endpoint, 'p256dh', p.p256dh, 'auth', p.auth)), '[]'::jsonb)
    from public.push_subscriptions p
    join public.staff s on s.id = p.staff_id
   where s.active and s.auth_user_id is not null
     and (p_only is null or s.id = p_only)
     and (p_except is null or s.id <> p_except)
     and (p_db = 'engineers' or s.role = 'manager');
$$;
revoke all on function public.push_targets(text, uuid, uuid) from public, anon, authenticated;

create or replace function public.push_send(p_targets jsonb, p_message jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare v_url text; v_secret text;
begin
  if p_targets is null or jsonb_array_length(p_targets) = 0 then return; end if;
  select value into v_url    from private.settings where key = 'push_url';
  select value into v_secret from private.settings where key = 'push_secret';
  if coalesce(v_url, '') = '' or coalesce(v_secret, '') = '' then return; end if;
  perform net.http_post(
    url     := v_url,
    body    := jsonb_build_object('subscriptions', p_targets, 'message', p_message),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-push-secret', v_secret),
    timeout_milliseconds := 8000
  );
end $$;
revoke all on function public.push_send(jsonb, jsonb) from public, anon, authenticated;

create or replace function public.notifications_push() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  begin
    perform public.push_send(public.push_targets(new.db, new.actor_id), public.push_message(new));
  exception when others then
    -- A notification must never fail to save because the phone push could not be sent.
    raise warning 'phone notification skipped: %', sqlerrm;
  end;
  return null;
end $$;

drop trigger if exists notifications_push on public.notifications;
create trigger notifications_push after insert on public.notifications
  for each row execute function public.notifications_push();

-- "Send a test" in Profile: a notification to the signed-in person's own phones.
create or replace function public.push_test()
returns int language plpgsql security definer set search_path = public as $$
declare v_me uuid := public.my_staff_id(); v_t jsonb;
begin
  if v_me is null then raise exception 'not allowed' using errcode = '42501'; end if;
  v_t := public.push_targets('engineers', null, v_me);
  perform public.push_send(v_t, jsonb_build_object(
    'title', 'Plant Handover', 'body', 'Notifications are working on this phone.',
    'url', '#/notifications', 'tag', 'ph-test', 'id', gen_random_uuid()));
  return jsonb_array_length(v_t);
end $$;
revoke all on function public.push_test() from public, anon;
grant execute on function public.push_test() to authenticated;
