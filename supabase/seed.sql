-- LOCAL test database only: runs after the migrations on `pnpm db:start` / `pnpm db:reset`.
-- (Never runs on the online project.)

-- Phone notifications go to the local dev server (`pnpm dev`) instead of Cloudflare.
-- host.docker.internal = your PC, seen from inside Docker.
insert into private.settings (key, value) values
  ('push_url',    'http://host.docker.internal:5173/api/push'),
  ('push_secret', 'local-dev-secret')
on conflict (key) do update set value = excluded.value;
