-- AI agents (2026-12-03). Anyone (guest or signed in) can connect an AI agent
-- (Claude, ChatGPT, Cursor…) to their tasks: the agent adds
-- https://www.prune.win/mcp, prune asks "Allow?" once (OAuth 2.1 with PKCE and
-- dynamic client registration), and the agent gets a key. The agent-mcp Edge
-- Function takes the key and acts on that person's spaces with the same
-- planner_list the website uses: read, add, change, tick and delete tasks.
-- A key can also be made by hand in the menu, for apps without OAuth. Only a
-- SHA-256 of each key and code is stored.
--
-- Apply before deploying the agent-mcp function and the website.
begin;

-- Apps that registered themselves (OAuth dynamic client registration).
create table public.planner_agent_clients (
  id text primary key,
  name text not null check (char_length(name) between 1 and 40),
  redirect_uris text[] not null,
  created_at timestamptz not null default now()
);
alter table public.planner_agent_clients enable row level security;
revoke all on public.planner_agent_clients from public, anon, authenticated;
grant all on public.planner_agent_clients to service_role;

create table public.planner_agent_keys (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  name text not null check (char_length(name) between 1 and 40),
  key_hash bytea not null unique,
  -- The app it was given to through "Allow"; null when made by hand.
  client_id text references public.planner_agent_clients on delete set null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);
create index planner_agent_keys_user on public.planner_agent_keys (user_id);
alter table public.planner_agent_keys enable row level security;
revoke all on public.planner_agent_keys from public, anon, authenticated;
grant all on public.planner_agent_keys to service_role;

-- "Allow" answers: one-time codes, traded for a key within 10 minutes.
create table public.planner_agent_codes (
  code_hash bytea primary key,
  client_id text not null references public.planner_agent_clients on delete cascade,
  user_id uuid not null references auth.users on delete cascade,
  redirect_uri text not null,
  challenge text not null,
  expires_at timestamptz not null
);
alter table public.planner_agent_codes enable row level security;
revoke all on public.planner_agent_codes from public, anon, authenticated;
grant all on public.planner_agent_codes to service_role;

-- A new key for `p_user`: 244 random bits (two version-4 UUIDs). At most 10
-- a person: an app connecting again replaces its old key, and an 11th
-- connection replaces the one used least recently.
create or replace function public.planner_agent_new_key(p_user uuid, p_name text, p_client text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  key_text text := 'prune_' || replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  made public.planner_agent_keys%rowtype;
begin
  if p_client is not null then
    delete from public.planner_agent_keys k where k.user_id = p_user and k.client_id = p_client;
    if (select count(*) from public.planner_agent_keys k where k.user_id = p_user) >= 10 then
      delete from public.planner_agent_keys k where k.id = (select o.id from public.planner_agent_keys o
        where o.user_id = p_user order by coalesce(o.last_used_at, o.created_at), o.id limit 1);
    end if;
  elsif (select count(*) from public.planner_agent_keys k where k.user_id = p_user) >= 10 then
    raise exception using errcode = 'PT409', message = 'You have 10 agents. Remove one to add another.';
  end if;
  insert into public.planner_agent_keys (user_id, name, key_hash, client_id)
    values (p_user, coalesce(nullif(left(btrim(coalesce(p_name, '')), 40), ''), 'Agent'),
      sha256(convert_to(key_text, 'UTF8')), p_client)
    returning * into made;
  return jsonb_build_object('id', made.id, 'name', made.name, 'key', key_text,
    'createdAt', floor(extract(epoch from made.created_at) * 1000)::bigint);
end
$$;
revoke all on function public.planner_agent_new_key(uuid, text, text) from public, anon, authenticated;

-- Whether an app may be sent back to `p_uri`: https, http to this computer
-- (Claude Code, local tools), or an app's own scheme (cursor://, vscode://).
create or replace function public.planner_agent_redirect_ok(p_uri text) returns boolean
language sql immutable set search_path = '' as $$
  select p_uri is not null and char_length(p_uri) <= 500 and p_uri !~ '[\s#]' and (
    p_uri ~* '^https://[^/?]+'
    or p_uri ~* '^http://(localhost|127\.0\.0\.1|\[::1\])(:[0-9]+)?(/|$)'
    or (p_uri ~* '^[a-z][a-z0-9+.-]{2,}:/'
      and lower(substring(p_uri from '^([^:]+):')) not in ('http', 'https', 'javascript', 'data', 'file', 'vbscript', 'blob', 'about', 'ftp', 'ws', 'wss')))
$$;

-- The website: list, make and revoke the caller's keys, and answer an app's
-- request to connect. p_timezone is unused: the browser sends it with every RPC.
create or replace function public.planner_agents(p_action text, p_args jsonb default '{}'::jsonb, p_timezone text default 'UTC') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := auth.uid();
  c public.planner_agent_clients%rowtype;
  code_text text;
  uuid_pattern constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
begin
  if u is null then
    raise exception using errcode = 'PT401', message = 'Open prune again to continue.';
  end if;
  if p_action is null or p_action not in ('list', 'create', 'revoke', 'client', 'authorize')
    or jsonb_typeof(p_args) is distinct from 'object' then
    raise exception using errcode = 'PT400', message = 'Unsupported agent action.';
  end if;
  if exists (select 1 from public.planner_accounts a where a.user_id = u and a."isDeleted") then
    raise exception using errcode = 'PT403', message = 'This account was deleted.';
  end if;

  if p_action = 'create' then
    return public.planner_agent_new_key(u, p_args->>'name', null);
  end if;

  if p_action in ('client', 'authorize') then
    select * into c from public.planner_agent_clients x
      where x.id = p_args->>'client' and (p_args->>'redirect') = any (x.redirect_uris);
    if not found then
      raise exception using errcode = 'PT404', message = 'This app isn''t known. Start connecting from the app again.';
    end if;
    if p_action = 'client' then
      return jsonb_build_object('name', c.name);
    end if;
    if coalesce(p_args->>'challenge', '') !~ '^[A-Za-z0-9_-]{43}$' then
      raise exception using errcode = 'PT400', message = 'This app sent a request prune can''t read.';
    end if;
    code_text := 'prunecode_' || replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
    delete from public.planner_agent_codes x where x.expires_at < now();
    insert into public.planner_agent_codes (code_hash, client_id, user_id, redirect_uri, challenge, expires_at)
      values (sha256(convert_to(code_text, 'UTF8')), c.id, u, p_args->>'redirect', p_args->>'challenge', now() + interval '10 minutes');
    return jsonb_build_object('code', code_text);
  end if;

  if p_action = 'revoke' then
    if jsonb_typeof(p_args->'id') is distinct from 'string' or (p_args->>'id') !~* uuid_pattern then
      raise exception using errcode = 'PT400', message = 'Some changes could not be read. Reload and try again.';
    end if;
    delete from public.planner_agent_keys k where k.user_id = u and k.id = (p_args->>'id')::uuid;
  end if;

  return jsonb_build_object('agents', coalesce((select jsonb_agg(jsonb_build_object(
      'id', k.id,
      'name', k.name,
      'createdAt', floor(extract(epoch from k.created_at) * 1000)::bigint,
      'lastUsedAt', floor(extract(epoch from k.last_used_at) * 1000)::bigint
    ) order by k.created_at, k.id)
    from public.planner_agent_keys k where k.user_id = u), '[]'::jsonb));
end
$$;
revoke all on function public.planner_agents(text, jsonb, text) from public, anon;
grant execute on function public.planner_agents(text, jsonb, text) to authenticated;

-- The agent-mcp function (service role): an app registers itself.
create or replace function public.planner_agent_register(p_name text, p_redirect_uris jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  uris text[];
  made public.planner_agent_clients%rowtype;
begin
  if jsonb_typeof(p_redirect_uris) is distinct from 'array'
    or jsonb_array_length(p_redirect_uris) not between 1 and 10
    or exists (select 1 from jsonb_array_elements(p_redirect_uris) e
      where jsonb_typeof(e) <> 'string' or not public.planner_agent_redirect_ok(e #>> '{}')) then
    raise exception using errcode = 'PT400', message = 'invalid_redirect_uri';
  end if;
  select array_agg(e #>> '{}') into uris from jsonb_array_elements(p_redirect_uris) e;
  -- Apps that registered a week ago and never connected anyone are forgotten.
  delete from public.planner_agent_clients x
    where x.created_at < now() - interval '7 days'
      and not exists (select 1 from public.planner_agent_keys k where k.client_id = x.id)
      and not exists (select 1 from public.planner_agent_codes d where d.client_id = x.id);
  insert into public.planner_agent_clients (id, name, redirect_uris)
    values ('prune-' || replace(gen_random_uuid()::text, '-', ''),
      coalesce(nullif(left(btrim(regexp_replace(coalesce(p_name, ''), '[[:cntrl:]]', '', 'g')), 40), ''), 'AI agent'),
      uris)
    returning * into made;
  return jsonb_build_object('client_id', made.id, 'client_name', made.name, 'redirect_uris', to_jsonb(made.redirect_uris),
    'client_id_issued_at', floor(extract(epoch from made.created_at))::bigint);
end
$$;
revoke all on function public.planner_agent_register(text, jsonb) from public, anon, authenticated;
grant execute on function public.planner_agent_register(text, jsonb) to service_role;

-- The agent-mcp function (service role): an app trades its code for a key.
-- A code works once (a failed try spends it too), for the app and address it was given to, with the PKCE
-- verifier whose SHA-256 the app sent first.
create or replace function public.planner_agent_exchange(p_code text, p_client text, p_redirect text, p_verifier text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  d public.planner_agent_codes%rowtype;
  app text;
begin
  if p_code is null or p_verifier is null or p_verifier !~ '^[A-Za-z0-9._~-]{43,128}$' then
    raise exception using errcode = 'PT400', message = 'invalid_grant';
  end if;
  delete from public.planner_agent_codes x where x.code_hash = sha256(convert_to(p_code, 'UTF8')) returning * into d;
  -- Answered, not raised: a failed try still spends the code.
  if not found or d.expires_at < now() or d.client_id is distinct from p_client
    or d.redirect_uri is distinct from p_redirect
    or d.challenge <> rtrim(translate(encode(sha256(convert_to(p_verifier, 'UTF8')), 'base64'), '+/', '-_'), '=') then
    return jsonb_build_object('error', 'invalid_grant');
  end if;
  select x.name into app from public.planner_agent_clients x where x.id = d.client_id;
  return public.planner_agent_new_key(d.user_id, app, d.client_id) - 'id' - 'name' - 'createdAt';
end
$$;
revoke all on function public.planner_agent_exchange(text, text, text, text) from public, anon, authenticated;
grant execute on function public.planner_agent_exchange(text, text, text, text) to service_role;

-- The agent-mcp function (service role): runs planner_list as the key's
-- owner, as if their browser had called it. Only reading and changing tasks:
-- an agent cannot share, join, leave, rename or erase.
create or replace function public.planner_agent_call(p_key text, p_action text, p_args jsonb default '{}'::jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  k public.planner_agent_keys%rowtype;
  guest boolean;
  zone text;
begin
  if p_key is null or p_key !~ '^prune_[0-9a-f]{64}$' then
    raise exception using errcode = 'PT401', message = 'Connect prune again.';
  end if;
  select * into k from public.planner_agent_keys x where x.key_hash = sha256(convert_to(p_key, 'UTF8'));
  if not found then
    raise exception using errcode = 'PT401', message = 'This connection was removed. Connect prune again.';
  end if;
  if p_action is null or p_action not in ('sync', 'calendar') then
    raise exception using errcode = 'PT400', message = 'Unsupported list action.';
  end if;
  if k.last_used_at is null or k.last_used_at < now() - interval '1 minute' then
    update public.planner_agent_keys x set last_used_at = now() where x.id = k.id;
  end if;

  select coalesce(au.is_anonymous, false) into guest from auth.users au where au.id = k.user_id;
  -- The person's own zone, so the agent never replaces it with UTC.
  zone := coalesce((select r.timezone from public.planner_email_reminders r where r.user_id = k.user_id), 'UTC');
  -- Signed in when the key was made: a key older than a deletion is refused.
  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub', k.user_id,
    'role', 'authenticated',
    'is_anonymous', guest,
    'iat', floor(extract(epoch from k.created_at))::bigint)::text, true);
  perform set_config('request.jwt.claim.sub', k.user_id::text, true);
  return public.planner_list(p_action, p_args, zone);
end
$$;
revoke all on function public.planner_agent_call(text, text, jsonb) from public, anon, authenticated;
grant execute on function public.planner_agent_call(text, text, jsonb) to service_role;

-- Delete everything (and deleting the account) removes the agents' keys and
-- codes: both delete the Personal space.
create or replace function public.planner_forget_agent_keys() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.planner_agent_keys k where k.user_id = old.owner_id;
  delete from public.planner_agent_codes d where d.user_id = old.owner_id;
  return null;
end
$$;
revoke all on function public.planner_forget_agent_keys() from public, anon, authenticated;
create trigger planner_forget_agent_keys after delete on public.planner_spaces
  for each row when (old.kind = 'personal') execute function public.planner_forget_agent_keys();

commit;
