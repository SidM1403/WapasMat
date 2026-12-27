-- WapasMat recurring background tick via Supabase pg_cron + pg_net.
-- Contains ZERO secret values: reads CRON_SECRET (and optional APP_URL) from Supabase Vault.
-- Prerequisite: Store CRON_SECRET in Supabase Dashboard -> Project Settings -> Vault (name: CRON_SECRET).

create extension if not exists pg_cron;
create extension if not exists pg_net;

do $$
begin
  perform cron.unschedule('wapasmat-tick');
exception
  when others then
    null;
end $$;

select cron.schedule(
  'wapasmat-tick',
  '* * * * *',
  $$
  select
    net.http_post(
      url := coalesce(
        (select decrypted_secret from vault.decrypted_secrets where name = 'APP_URL' limit 1),
        'https://wapasmat.vercel.app'
      ) || '/api/internal/tick',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || (
          select decrypted_secret from vault.decrypted_secrets where name = 'CRON_SECRET' limit 1
        )
      ),
           body := jsonb_build_object('source', 'pg_cron', 'at', now()),
           timeout_milliseconds := 60000
    ) as request_id;
  $$
);
