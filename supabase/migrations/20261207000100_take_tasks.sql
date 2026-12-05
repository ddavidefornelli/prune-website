-- Take a task (2026-12-05).
--
-- In a shared space anyone can take a task as theirs, whatever its stage:
-- a save carrying a takenAt newer than the task's makes the caller its owner.
-- The owner still comes only from the session. A stale save (an older takenAt,
-- or none) never takes a task back from whoever took it since.
--
-- Apply after 20261206000100_task_stages.sql, before deploying the website.
begin;

alter table public.planner_list_tasks add column if not exists taken_at timestamptz;

create or replace function public.planner_list(p_action text, p_args jsonb default '{}'::jsonb, p_timezone text default 'UTC') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := auth.uid();
  s uuid;
  sp public.planner_spaces%rowtype;
  a public.planner_accounts%rowtype;
  r public.planner_email_reminders%rowtype;
  known text := (select z.name from pg_catalog.pg_timezone_names z where z.name = p_timezone);
  -- Client clocks may run ahead; nothing may claim to be newer than this.
  latest numeric := floor(extract(epoch from now()) * 1000) + 60000;
  saves jsonb := coalesce(p_args->'save', '[]'::jsonb);
  removes jsonb := coalesce(p_args->'remove', '[]'::jsonb);
  item jsonb;
  item_id uuid;
  created numeric;
  updated numeric;
  finished numeric;
  starts numeric;
  -- Saves that leave the start as it is: from a website without the calendar.
  keep_start boolean;
  keep_minutes boolean;
  keep_notes boolean;
  doing numeric;
  -- Saves that leave the stage as it is: from a website without stages.
  keep_doing boolean;
  taken numeric;
  range_from timestamptz;
  range_to timestamptz;
  total integer;
  rejected jsonb := '[]'::jsonb;
  signed_in numeric;
  guest boolean := coalesce((auth.jwt()->>'is_anonymous')::boolean, false);
  space_name text;
  uuid_pattern constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
begin
  if u is null then
    raise exception using errcode = 'PT401', message = 'Open prune again to continue.';
  end if;
  if p_action is null or p_action not in ('sync', 'erase', 'share', 'join', 'create', 'people', 'rename', 'leave', 'calendar') then
    raise exception using errcode = 'PT400', message = 'Unsupported list action.';
  end if;
  if jsonb_typeof(p_args) is distinct from 'object'
    or jsonb_typeof(saves) is distinct from 'array'
    or jsonb_typeof(removes) is distinct from 'array'
    or coalesce(jsonb_typeof(p_args->'space'), 'null') not in ('string', 'null')
    or (jsonb_typeof(p_args->'space') = 'string' and (p_args->>'space') !~* uuid_pattern) then
    raise exception using errcode = 'PT400', message = 'Some changes could not be read. Reload and try again.';
  end if;
  if jsonb_array_length(saves) > 200 or jsonb_array_length(removes) > 1000
    or exists (select 1 from jsonb_array_elements(removes) e
      where jsonb_typeof(e) <> 'string' or (e #>> '{}') !~* uuid_pattern) then
    raise exception using errcode = 'PT400', message = 'Some changes could not be read. Reload and try again.';
  end if;
  if guest and p_action in ('share', 'join', 'create') then
    raise exception using errcode = 'PT400', message = 'Sign in to share a list.';
  end if;

  insert into public.planner_accounts(user_id) values (u) on conflict do nothing;
  -- Serialize with deletion and with this account's other syncs.
  select * into a from public.planner_accounts where user_id = u for update;
  if a."isDeleted" then
    -- When this session signed in: the authentication times Supabase puts in
    -- every token of a session (refreshing keeps them), else when it was issued.
    signed_in := coalesce(
      (select max((m->>'timestamp')::numeric)
        from jsonb_array_elements(case when jsonb_typeof(auth.jwt()->'amr') = 'array'
          then auth.jwt()->'amr' else '[]'::jsonb end) m
        where jsonb_typeof(m->'timestamp') = 'number'),
      case when jsonb_typeof(auth.jwt()->'iat') = 'number' then (auth.jwt()->>'iat')::numeric end);
    if a.deleted_at is not null and signed_in > extract(epoch from a.deleted_at) then
      update public.planner_accounts set "isDeleted" = false, deleted_at = null where user_id = u;
    else
      raise exception using errcode = 'PT403', message = 'This account was deleted.';
    end if;
  end if;

  if p_action = 'erase' then
    -- Spaces the caller owns go, with their tasks, for everyone in them.
    delete from public.planner_spaces where owner_id = u;
    delete from public.planner_space_members where user_id = u;
    return jsonb_build_object('tasks', '[]'::jsonb, 'rejected', '[]'::jsonb);
  end if;

  -- Everyone has a Personal space.
  insert into public.planner_spaces (id, owner_id, kind) values (u, u, 'personal') on conflict do nothing;
  insert into public.planner_space_members (space_id, user_id) values (u, u) on conflict do nothing;

  if p_action = 'create' then
    space_name := left(btrim(coalesce(p_args->>'name', '')), 60);
    if (select count(*) from public.planner_spaces x where x.owner_id = u and x.kind = 'group') >= 50 then
      raise exception using errcode = 'PT409', message = 'You own 50 shared spaces. Delete one to make another.';
    end if;
    insert into public.planner_spaces (owner_id, kind, name, share_token)
      values (u, 'group', coalesce(nullif(space_name, ''), 'Shared list'), replace(gen_random_uuid()::text, '-', ''))
      returning * into sp;
    insert into public.planner_space_members (space_id, user_id) values (sp.id, u);
    return jsonb_build_object('space', sp.id, 'token', sp.share_token);
  end if;

  if p_action = 'join' then
    if jsonb_typeof(p_args->'token') is distinct from 'string' then
      raise exception using errcode = 'PT404', message = 'This link doesn''t work any more. Ask for a new one.';
    end if;
    select * into sp from public.planner_spaces x where x.share_token = lower(p_args->>'token');
    if not found then
      raise exception using errcode = 'PT404', message = 'This link doesn''t work any more. Ask for a new one.';
    end if;
    if (select count(*) from public.planner_space_members m where m.user_id = u) >= 100 then
      raise exception using errcode = 'PT409', message = 'You''re in 100 spaces. Leave one to join another.';
    end if;
    insert into public.planner_space_members (space_id, user_id) values (sp.id, u) on conflict do nothing;
    return jsonb_build_object('space', sp.id);
  end if;

  -- The space this call is about: the one asked for, or Personal.
  s := coalesce((p_args->>'space')::uuid, u);
  if not exists (select 1 from public.planner_space_members m where m.space_id = s and m.user_id = u) then
    raise exception using errcode = 'PT404', message = 'This space isn''t available any more.';
  end if;
  -- Serialize with everyone else's writes to the same space.
  select * into sp from public.planner_spaces x where x.id = s for update;

  if p_action = 'share' then
    space_name := left(btrim(coalesce(p_args->>'name', '')), 60);
    if sp.kind = 'personal' then
      if (select count(*) from public.planner_spaces x where x.owner_id = u and x.kind = 'group') >= 50 then
        raise exception using errcode = 'PT409', message = 'You own 50 shared spaces. Delete one to share another.';
      end if;
      insert into public.planner_spaces (owner_id, kind, name, share_token)
        values (u, 'group', coalesce(nullif(space_name, ''), 'Shared list'), replace(gen_random_uuid()::text, '-', ''))
        returning * into sp;
      insert into public.planner_space_members (space_id, user_id) values (sp.id, u);
      -- What was in Personal is now the group's; Personal starts empty.
      update public.planner_list_tasks t set space_id = sp.id where t.space_id = s;
    elsif sp.share_token is null then
      update public.planner_spaces x set share_token = replace(gen_random_uuid()::text, '-', '')
        where x.id = s returning * into sp;
    end if;
    return jsonb_build_object('space', sp.id, 'token', sp.share_token);
  end if;

  if p_action = 'people' then
    return jsonb_build_object('people', coalesce((select jsonb_agg(jsonb_build_object(
        'name', nullif(btrim(coalesce(au.raw_user_meta_data->>'full_name', au.raw_user_meta_data->>'name', '')), ''),
        'email', nullif(au.email, ''),
        'owner', m.user_id = sp.owner_id,
        'you', m.user_id = u
      ) order by m.user_id = sp.owner_id desc, m.joined_at, m.user_id)
      from public.planner_space_members m
      join auth.users au on au.id = m.user_id
      where m.space_id = s), '[]'::jsonb));
  end if;

  if p_action = 'rename' then
    space_name := btrim(coalesce(p_args->>'name', ''));
    if sp.kind <> 'group' or char_length(space_name) not between 1 and 60 then
      raise exception using errcode = 'PT400', message = 'Give the space a name of up to 60 characters.';
    end if;
    update public.planner_spaces x set name = space_name where x.id = s;
    return jsonb_build_object('space', s, 'name', space_name);
  end if;

  if p_action = 'leave' then
    if sp.kind = 'personal' then
      raise exception using errcode = 'PT400', message = 'Your personal space stays.';
    end if;
    if sp.owner_id = u then
      delete from public.planner_spaces x where x.id = s;
    else
      delete from public.planner_space_members m where m.space_id = s and m.user_id = u;
    end if;
    return jsonb_build_object('left', true);
  end if;

  if p_action = 'calendar' then
    if jsonb_typeof(p_args->'from') is distinct from 'number'
      or jsonb_typeof(p_args->'to') is distinct from 'number'
      or (p_args->>'to')::numeric <= (p_args->>'from')::numeric
      or (p_args->>'to')::numeric - (p_args->>'from')::numeric > 777600000
      or abs((p_args->>'from')::numeric) > 7258118400000 then
      raise exception using errcode = 'PT400', message = 'Some changes could not be read. Reload and try again.';
    end if;
    range_from := to_timestamp((p_args->>'from')::numeric / 1000);
    range_to := to_timestamp((p_args->>'to')::numeric / 1000);
    if sp.kind = 'personal' then
      return jsonb_build_object('busy', '[]'::jsonb, 'elsewhere', coalesce((select jsonb_agg(jsonb_build_object(
          'id', t.id,
          'space', t.space_id,
          'spaceName', x.name,
          'title', t.title,
          'startAt', floor(extract(epoch from t.start_at) * 1000)::bigint,
          'minutes', t.minutes,
          'done', t.done,
          'notes', t.notes
        ) order by t.start_at, t.id)
        from public.planner_list_tasks t
        join public.planner_spaces x on x.id = t.space_id and x.kind = 'group'
        join public.planner_space_members m on m.space_id = t.space_id and m.user_id = u
        where t.start_at < range_to and t.start_at + make_interval(mins => t.minutes) > range_from), '[]'::jsonb));
    end if;
    return jsonb_build_object('elsewhere', '[]'::jsonb, 'busy', coalesce((
      with spans as (
        select distinct busy_task.start_at as span_from, busy_task.start_at + make_interval(mins => busy_task.minutes) as span_to
        from public.planner_space_members here
        join public.planner_space_members there on there.user_id = here.user_id and there.space_id <> s
        join public.planner_list_tasks busy_task on busy_task.space_id = there.space_id
        where here.space_id = s and not busy_task.done
          and busy_task.start_at < range_to and busy_task.start_at + make_interval(mins => busy_task.minutes) > range_from
      ), ordered as (
        select busy_span.span_from, busy_span.span_to,
          max(busy_span.span_to) over (order by busy_span.span_from, busy_span.span_to rows between unbounded preceding and 1 preceding) as reach
        from spans busy_span
      ), runs as (
        select busy_order.span_from, busy_order.span_to,
          count(*) filter (where busy_order.reach is null or busy_order.span_from > busy_order.reach) over (order by busy_order.span_from, busy_order.span_to) as run
        from ordered busy_order
      ), merged as (
        select min(busy_run.span_from) as span_from, max(busy_run.span_to) as span_to from runs busy_run group by busy_run.run
      )
      select jsonb_agg(jsonb_build_object(
          'start', floor(extract(epoch from merged.span_from) * 1000)::bigint,
          'end', floor(extract(epoch from merged.span_to) * 1000)::bigint
        ) order by merged.span_from)
      from merged), '[]'::jsonb));
  end if;

  -- Remember the caller's time zone and that they were here, for the
  -- come-back email: at most one write an hour. Guests have no email, so
  -- nothing is recorded for them.
  select * into r from public.planner_email_reminders where user_id = u;
  if not guest and (not found or r.timezone is distinct from p_timezone or r.last_seen_at < now() - interval '1 hour') then
    insert into public.planner_email_reminders as e (user_id, timezone)
      values (u, coalesce(known, 'UTC'))
      on conflict (user_id) do update set
        -- An unknown zone never replaces a known one.
        timezone = coalesce(known, e.timezone),
        last_seen_at = now(),
        comebacks_sent = 0;
  end if;

  delete from public.planner_list_tasks t
    where t.space_id = s and t.id in (select (e #>> '{}')::uuid from jsonb_array_elements(removes) e);

  select count(*) into total from public.planner_list_tasks where space_id = s;
  for item in select value from jsonb_array_elements(saves) loop
    if jsonb_typeof(item) <> 'object'
      or jsonb_typeof(item->'id') is distinct from 'string'
      or (item->>'id') !~* uuid_pattern
      or jsonb_typeof(item->'title') is distinct from 'string'
      or char_length(btrim(item->>'title')) not between 1 and 500
      or jsonb_typeof(item->'done') is distinct from 'boolean'
      or jsonb_typeof(item->'createdAt') is distinct from 'number'
      or jsonb_typeof(item->'updatedAt') is distinct from 'number'
      or coalesce(jsonb_typeof(item->'doneAt'), 'null') not in ('number', 'null')
      or coalesce(jsonb_typeof(item->'startAt'), 'null') not in ('number', 'null')
      or coalesce(jsonb_typeof(item->'notes'), 'string') <> 'string'
      or char_length(coalesce(item->>'notes', '')) > 2000
      or coalesce(jsonb_typeof(item->'minutes'), 'number') <> 'number'
      or (item ? 'minutes' and (item->>'minutes')::numeric not between 15 and 720)
      or coalesce(jsonb_typeof(item->'doingAt'), 'null') not in ('number', 'null')
      or coalesce(jsonb_typeof(item->'takenAt'), 'null') not in ('number', 'null') then
      raise exception using errcode = 'PT400', message = 'Some changes could not be read. Reload and try again.';
    end if;
    item_id := (item->>'id')::uuid;
    created := least(greatest((item->>'createdAt')::numeric, 0), latest);
    updated := least(greatest((item->>'updatedAt')::numeric, 0), latest);
    finished := least(greatest(coalesce((item->>'doneAt')::numeric, updated), 0), latest);
    keep_start := not (item ? 'startAt');
    keep_minutes := not (item ? 'minutes');
    keep_notes := not (item ? 'notes');
    keep_doing := not (item ? 'doingAt');
    doing := case when jsonb_typeof(item->'doingAt') = 'number'
      then least(greatest((item->>'doingAt')::numeric, 0), latest) end;
    taken := case when jsonb_typeof(item->'takenAt') = 'number'
      then least(greatest((item->>'takenAt')::numeric, 0), latest) end;
    -- Any time from 1970 to 2200: a calendar plans ahead, not only up to now.
    starts := case when jsonb_typeof(item->'startAt') = 'number'
      then least(greatest((item->>'startAt')::numeric, 0), 7258118400000) end;

    -- At most 1000 tasks a space: the oldest done task makes room for a new one.
    if not exists (select 1 from public.planner_list_tasks t where t.space_id = s and t.id = item_id) then
      if total >= 1000 then
        delete from public.planner_list_tasks t
          where t.space_id = s and t.id = (select o.id from public.planner_list_tasks o
            where o.space_id = s and o.done order by o.done_at, o.created_at limit 1);
        if not found then
          rejected := rejected || to_jsonb(item->>'id');
          continue;
        end if;
        total := total - 1;
      end if;
      total := total + 1;
    end if;

    -- The owner is never taken from the client: whoever adds a task owns it,
    -- whoever starts it (moves it to doing) takes it over, and so does
    -- whoever takes it (a takenAt newer than the task's).
    insert into public.planner_list_tasks as t (space_id, id, title, done, created_at, updated_at, done_at, start_at, minutes, notes, owner_id, doing_at, taken_at)
      values (s, item_id, btrim(item->>'title'), (item->>'done')::boolean,
        to_timestamp(created / 1000), to_timestamp(updated / 1000),
        case when (item->>'done')::boolean then to_timestamp(finished / 1000) end,
        case when starts is not null then to_timestamp(starts / 1000) end,
        coalesce(round((item->>'minutes')::numeric)::smallint, 60),
        btrim(coalesce(item->>'notes', '')),
        u,
        case when doing is not null then to_timestamp(doing / 1000) end,
        case when taken is not null then to_timestamp(taken / 1000) end)
      on conflict (space_id, id) do update set
        title = excluded.title,
        done = excluded.done,
        updated_at = excluded.updated_at,
        done_at = excluded.done_at,
        start_at = case when keep_start then t.start_at else excluded.start_at end,
        minutes = case when keep_minutes then t.minutes else excluded.minutes end,
        notes = case when keep_notes then t.notes else excluded.notes end,
        owner_id = case
          when excluded.taken_at is not null and (t.taken_at is null or excluded.taken_at > t.taken_at) then u
          when not keep_doing and excluded.doing_at is not null and t.doing_at is null then u
          else t.owner_id end,
        doing_at = case when keep_doing then t.doing_at else excluded.doing_at end,
        taken_at = case when excluded.taken_at is not null and (t.taken_at is null or excluded.taken_at > t.taken_at)
          then excluded.taken_at else t.taken_at end
      where t.updated_at <= excluded.updated_at;
  end loop;

  return jsonb_build_object(
    'tasks', coalesce((select jsonb_agg(jsonb_build_object(
        'id', t.id,
        'title', t.title,
        'done', t.done,
        'createdAt', floor(extract(epoch from t.created_at) * 1000)::bigint,
        'updatedAt', floor(extract(epoch from t.updated_at) * 1000)::bigint,
        'doneAt', floor(extract(epoch from t.done_at) * 1000)::bigint,
        'startAt', floor(extract(epoch from t.start_at) * 1000)::bigint,
        'minutes', t.minutes,
        'notes', t.notes,
        'doingAt', floor(extract(epoch from t.doing_at) * 1000)::bigint,
        'owner', t.owner_id,
        'takenAt', floor(extract(epoch from t.taken_at) * 1000)::bigint
      ) order by t.created_at desc, t.id)
      from public.planner_list_tasks t where t.space_id = s), '[]'::jsonb),
    -- A shared space's people, so its tasks can show whose they are.
    'people', case when sp.kind = 'group' then coalesce((select jsonb_agg(jsonb_build_object(
        'id', m.user_id,
        'name', coalesce(
          nullif(btrim(coalesce(au.raw_user_meta_data->>'full_name', au.raw_user_meta_data->>'name', '')), ''),
          nullif(split_part(coalesce(au.email, ''), '@', 1), '')),
        'you', m.user_id = u
      ) order by m.joined_at, m.user_id)
      from public.planner_space_members m
      join auth.users au on au.id = m.user_id
      where m.space_id = s), '[]'::jsonb) else '[]'::jsonb end,
    'rejected', rejected,
    -- Every space the caller is in: Personal first, then the oldest first.
    'spaces', (select jsonb_agg(jsonb_build_object(
        'id', x.id,
        'kind', x.kind,
        'name', x.name,
        'people', (select count(*) from public.planner_space_members p where p.space_id = x.id),
        'owner', x.owner_id = u
      ) order by x.kind = 'personal' desc, x.created_at, x.id)
      from public.planner_spaces x
      join public.planner_space_members m on m.space_id = x.id and m.user_id = u));
end
$$;
revoke all on function public.planner_list(text, jsonb, text) from public, anon;
grant execute on function public.planner_list(text, jsonb, text) to authenticated;

commit;
