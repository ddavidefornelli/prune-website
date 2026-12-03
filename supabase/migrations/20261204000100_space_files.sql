-- Files (2026-12-03): every space has folders and files. Everyone in a space
-- sees, adds, renames, moves and deletes them, like its tasks. Guests have
-- files in Personal too (sign-in is only for sharing).
--
-- The bytes live in the private Storage bucket `space-files`, at
-- `<space id>/<file id>`. A file is first recorded here ('attach', which
-- checks the limits), then uploaded by its author: the bucket accepts an
-- object only for a recorded file of a space the uploader is in, and only its
-- members may read it. Nobody deletes objects from the browser: a deleted file
-- row (deleted itself, with its folder, its space, or its account) leaves its
-- path in planner_file_trash, and the hourly daily-reminders run removes those
-- objects with the service role (planner_claim_file_trash / planner_file_trash_done).
--
-- planner_files(action, args), for `authenticated` (guests included):
--   'list'   {space?}  the space's id, its folders and uploaded files, and the bytes used.
--   'folder' {space?, parent?, name}  a new folder. Returns {id}.
--   'attach' {space?, folder?, name, size, type}  records a file to upload. Returns {id, path}.
--   'rename' {space?, kind, id, name}  kind is 'folder' or 'file'.
--   'move'   {space?, kind, id, folder?}  into a folder (null: the top).
--   'delete' {space?, kind, id}  a folder goes with everything in it.
-- space defaults to Personal. Changes ping the space's people (Realtime).
--
-- Apply before deploying the website with Files; then deploy daily-reminders.
begin;

create table public.planner_space_folders (
  space_id uuid not null references public.planner_spaces on delete cascade,
  id uuid not null default gen_random_uuid(),
  parent_id uuid,
  name text not null check (char_length(name) between 1 and 120),
  created_by uuid references auth.users on delete set null,
  created_at timestamptz not null default now(),
  primary key (space_id, id),
  foreign key (space_id, parent_id) references public.planner_space_folders (space_id, id) on delete cascade,
  check (parent_id is distinct from id)
);
create index planner_space_folders_parent on public.planner_space_folders (space_id, parent_id);
alter table public.planner_space_folders enable row level security;
revoke all on public.planner_space_folders from public, anon, authenticated;
grant all on public.planner_space_folders to service_role;

create table public.planner_space_files (
  space_id uuid not null references public.planner_spaces on delete cascade,
  id uuid not null default gen_random_uuid(),
  folder_id uuid,
  name text not null check (char_length(name) between 1 and 200),
  -- As declared before the upload; the list reports the stored object's size.
  size bigint not null check (size between 0 and 26214400),
  type text not null default '' check (char_length(type) <= 200),
  created_by uuid references auth.users on delete set null,
  created_at timestamptz not null default now(),
  primary key (space_id, id),
  foreign key (space_id, folder_id) references public.planner_space_folders (space_id, id) on delete cascade
);
create index planner_space_files_folder on public.planner_space_files (space_id, folder_id);
alter table public.planner_space_files enable row level security;
revoke all on public.planner_space_files from public, anon, authenticated;
grant all on public.planner_space_files to service_role;

-- Objects to remove from Storage: the paths of deleted files.
create table public.planner_file_trash (
  path text primary key,
  trashed_at timestamptz not null default now()
);
alter table public.planner_file_trash enable row level security;
revoke all on public.planner_file_trash from public, anon, authenticated;
grant all on public.planner_file_trash to service_role;

create or replace function public.planner_files_trash() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.planner_file_trash (path)
    select c.space_id::text || '/' || c.id::text from changed c
    on conflict do nothing;
  return null;
end;
$$;
revoke all on function public.planner_files_trash() from public, anon, authenticated;
create trigger planner_files_trash after delete on public.planner_space_files
  referencing old table as changed for each statement execute function public.planner_files_trash();

-- Everyone else in the space hears about it, as with tasks.
create or replace function public.planner_files_broadcast() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform public.planner_space_notify(array(select distinct c.space_id from changed c));
  return null;
end;
$$;
revoke all on function public.planner_files_broadcast() from public, anon, authenticated;
create trigger planner_folders_broadcast_insert after insert on public.planner_space_folders
  referencing new table as changed for each statement execute function public.planner_files_broadcast();
create trigger planner_folders_broadcast_update after update on public.planner_space_folders
  referencing new table as changed for each statement execute function public.planner_files_broadcast();
create trigger planner_folders_broadcast_delete after delete on public.planner_space_folders
  referencing old table as changed for each statement execute function public.planner_files_broadcast();
create trigger planner_files_broadcast_insert after insert on public.planner_space_files
  referencing new table as changed for each statement execute function public.planner_files_broadcast();
create trigger planner_files_broadcast_update after update on public.planner_space_files
  referencing new table as changed for each statement execute function public.planner_files_broadcast();
create trigger planner_files_broadcast_delete after delete on public.planner_space_files
  referencing old table as changed for each statement execute function public.planner_files_broadcast();

-- The bucket: private, 25 MB a file.
insert into storage.buckets (id, name, public, file_size_limit)
  values ('space-files', 'space-files', false, 26214400)
  on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit;

-- May the caller read (or, with p_upload, upload) the object `p_name`?
-- Read: a recorded file of a space they are in. Upload: also their own record.
create or replace function public.planner_file_access(p_name text, p_upload boolean) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  u uuid := auth.uid();
  uuid_pattern constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  s uuid;
  f uuid;
begin
  if u is null or p_name is null or split_part(p_name, '/', 3) <> ''
    or split_part(p_name, '/', 1) !~* uuid_pattern or split_part(p_name, '/', 2) !~* uuid_pattern then
    return false;
  end if;
  s := split_part(p_name, '/', 1)::uuid;
  f := split_part(p_name, '/', 2)::uuid;
  return exists (
    select 1 from public.planner_space_files x
      join public.planner_space_members m on m.space_id = x.space_id and m.user_id = u
      where x.space_id = s and x.id = f and (not p_upload or x.created_by = u));
end;
$$;
revoke all on function public.planner_file_access(text, boolean) from public, anon;
grant execute on function public.planner_file_access(text, boolean) to authenticated;

-- No update or delete policy: objects are never replaced, and only the sweep removes them.
create policy "space files: members read" on storage.objects for select to authenticated
  using (bucket_id = 'space-files' and public.planner_file_access(name, false));
create policy "space files: authors upload" on storage.objects for insert to authenticated
  with check (bucket_id = 'space-files' and public.planner_file_access(name, true));

-- p_timezone is unused: the browser sends it with every RPC.
create or replace function public.planner_files(p_action text, p_args jsonb default '{}'::jsonb, p_timezone text default 'UTC') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := auth.uid();
  s uuid;
  item_id uuid;
  target uuid;
  kind text := p_args->>'kind';
  clean text;
  depth integer;
  used bigint;
  uuid_pattern constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  max_folders constant integer := 200;
  max_files constant integer := 500;
  max_depth constant integer := 8;
  max_file_bytes constant bigint := 26214400;
  max_space_bytes constant bigint := 262144000;
begin
  if u is null then
    raise exception using errcode = 'PT401', message = 'Open prune again to continue.';
  end if;
  if p_action is null or p_action not in ('list', 'folder', 'attach', 'rename', 'move', 'delete') then
    raise exception using errcode = 'PT400', message = 'Unsupported files action.';
  end if;
  if jsonb_typeof(p_args) is distinct from 'object'
    or exists (select 1 from (values ('space'), ('id'), ('parent'), ('folder')) k(key)
      where coalesce(jsonb_typeof(p_args->k.key), 'null') not in ('string', 'null')
        or (jsonb_typeof(p_args->k.key) = 'string' and (p_args->>k.key) !~* uuid_pattern))
    or (p_action in ('rename', 'move', 'delete') and (kind is null or kind not in ('folder', 'file') or p_args->>'id' is null)) then
    raise exception using errcode = 'PT400', message = 'That could not be read. Reload and try again.';
  end if;
  if exists (select 1 from public.planner_accounts a where a.user_id = u and a."isDeleted") then
    raise exception using errcode = 'PT403', message = 'This account was deleted.';
  end if;

  -- Everyone has a Personal space, as in planner_list.
  insert into public.planner_spaces (id, owner_id, kind) values (u, u, 'personal') on conflict do nothing;
  insert into public.planner_space_members (space_id, user_id) values (u, u) on conflict do nothing;
  s := coalesce((p_args->>'space')::uuid, u);
  if not exists (select 1 from public.planner_space_members m where m.space_id = s and m.user_id = u) then
    raise exception using errcode = 'PT404', message = 'This space isn''t available any more.';
  end if;
  -- One change at a time per space, with the list's own writes.
  perform 1 from public.planner_spaces x where x.id = s for update;

  item_id := (p_args->>'id')::uuid;
  target := coalesce((p_args->>'parent')::uuid, (p_args->>'folder')::uuid);
  if target is not null and not exists (select 1 from public.planner_space_folders d where d.space_id = s and d.id = target) then
    raise exception using errcode = 'PT404', message = 'That folder isn''t there any more.';
  end if;
  if p_action in ('folder', 'attach', 'rename') then
    clean := btrim(regexp_replace(coalesce(p_args->>'name', ''), '[\x00-\x1f\x7f/\\]', '', 'g'));
    if clean = '' then
      raise exception using errcode = 'PT400', message = 'Give it a name.';
    end if;
  end if;

  if p_action = 'list' then
    return jsonb_build_object(
      'space', s,
      'folders', coalesce((select jsonb_agg(jsonb_build_object(
          'id', d.id, 'parent', d.parent_id, 'name', d.name,
          'createdAt', floor(extract(epoch from d.created_at) * 1000)::bigint
        ) order by lower(d.name), d.id)
        from public.planner_space_folders d where d.space_id = s), '[]'::jsonb),
      -- Only files whose upload finished.
      'files', coalesce((select jsonb_agg(jsonb_build_object(
          'id', f.id, 'folder', f.folder_id, 'name', f.name,
          'size', coalesce((o.metadata->>'size')::bigint, f.size), 'type', f.type,
          'createdAt', floor(extract(epoch from f.created_at) * 1000)::bigint,
          'mine', f.created_by = u
        ) order by lower(f.name), f.id)
        from public.planner_space_files f
        join storage.objects o on o.bucket_id = 'space-files' and o.name = f.space_id::text || '/' || f.id::text
        where f.space_id = s), '[]'::jsonb),
      'used', (select coalesce(sum(f.size), 0) from public.planner_space_files f where f.space_id = s),
      'limit', max_space_bytes);
  end if;

  if p_action = 'folder' then
    if (select count(*) from public.planner_space_folders d where d.space_id = s) >= max_folders then
      raise exception using errcode = 'PT409', message = 'This space has 200 folders. Delete one to add another.';
    end if;
    with recursive up as (
      select d.id, d.parent_id, 1 as n from public.planner_space_folders d where d.space_id = s and d.id = target
      union all
      select d.id, d.parent_id, up.n + 1 from public.planner_space_folders d join up on d.id = up.parent_id and d.space_id = s
    ) select coalesce(max(n), 0) into depth from up;
    if depth >= max_depth then
      raise exception using errcode = 'PT409', message = 'Folders go eight deep at most.';
    end if;
    insert into public.planner_space_folders (space_id, parent_id, name, created_by)
      values (s, target, left(clean, 120), u) returning id into item_id;
    return jsonb_build_object('id', item_id);
  end if;

  if p_action = 'attach' then
    if jsonb_typeof(p_args->'size') is distinct from 'number' or (p_args->>'size')::numeric < 0
      or (p_args->>'size')::numeric <> floor((p_args->>'size')::numeric) then
      raise exception using errcode = 'PT400', message = 'That could not be read. Reload and try again.';
    end if;
    if (p_args->>'size')::bigint > max_file_bytes then
      raise exception using errcode = 'PT409', message = 'Files can be up to 25 MB.';
    end if;
    -- Records whose upload never finished stop counting after a day.
    delete from public.planner_space_files f
      where f.space_id = s and f.created_at < now() - interval '1 day'
        and not exists (select 1 from storage.objects o
          where o.bucket_id = 'space-files' and o.name = f.space_id::text || '/' || f.id::text);
    if (select count(*) from public.planner_space_files f where f.space_id = s) >= max_files then
      raise exception using errcode = 'PT409', message = 'This space has 500 files. Delete some to add more.';
    end if;
    select coalesce(sum(greatest(f.size, coalesce((o.metadata->>'size')::bigint, 0))), 0) into used
      from public.planner_space_files f
      left join storage.objects o on o.bucket_id = 'space-files' and o.name = f.space_id::text || '/' || f.id::text
      where f.space_id = s;
    if used + (p_args->>'size')::bigint > max_space_bytes then
      raise exception using errcode = 'PT409', message = 'This space is full (250 MB). Delete some files to add more.';
    end if;
    insert into public.planner_space_files (space_id, folder_id, name, size, type, created_by)
      values (s, target, left(clean, 200), (p_args->>'size')::bigint, left(coalesce(p_args->>'type', ''), 200), u)
      returning id into item_id;
    return jsonb_build_object('id', item_id, 'path', s::text || '/' || item_id::text);
  end if;

  if kind = 'folder' and not exists (select 1 from public.planner_space_folders d where d.space_id = s and d.id = item_id)
    or kind = 'file' and not exists (select 1 from public.planner_space_files f where f.space_id = s and f.id = item_id) then
    raise exception using errcode = 'PT404', message = 'That isn''t there any more.';
  end if;

  if p_action = 'rename' then
    if kind = 'folder' then
      update public.planner_space_folders set name = left(clean, 120) where space_id = s and id = item_id;
    else
      update public.planner_space_files set name = left(clean, 200) where space_id = s and id = item_id;
    end if;
  elsif p_action = 'move' then
    if kind = 'file' then
      update public.planner_space_files set folder_id = target where space_id = s and id = item_id;
    else
      -- Never into itself or anything inside it, and never deeper than eight.
      if target is not null and exists (
        with recursive up as (
          select d.id, d.parent_id from public.planner_space_folders d where d.space_id = s and d.id = target
          union all
          select d.id, d.parent_id from public.planner_space_folders d join up on d.id = up.parent_id and d.space_id = s
        ) select 1 from up where up.id = item_id) then
        raise exception using errcode = 'PT409', message = 'A folder can''t go inside itself.';
      end if;
      with recursive up as (
        select d.id, d.parent_id, 1 as n from public.planner_space_folders d where d.space_id = s and d.id = target
        union all
        select d.id, d.parent_id, up.n + 1 from public.planner_space_folders d join up on d.id = up.parent_id and d.space_id = s
      ), down as (
        select d.id, 1 as n from public.planner_space_folders d where d.space_id = s and d.id = item_id
        union all
        select d.id, down.n + 1 from public.planner_space_folders d join down on d.parent_id = down.id and d.space_id = s
      ) select coalesce((select max(n) from up), 0) + (select max(n) from down) into depth;
      if depth > max_depth then
        raise exception using errcode = 'PT409', message = 'Folders go eight deep at most.';
      end if;
      update public.planner_space_folders set parent_id = target where space_id = s and id = item_id;
    end if;
  else
    if kind = 'folder' then
      delete from public.planner_space_folders where space_id = s and id = item_id;
    else
      delete from public.planner_space_files where space_id = s and id = item_id;
    end if;
  end if;
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.planner_files(text, jsonb, text) from public, anon;
grant execute on function public.planner_files(text, jsonb, text) to authenticated;

-- The sweep (daily-reminders, service role): paths to remove, then done.
create or replace function public.planner_claim_file_trash(p_limit integer) returns setof text
language sql security definer set search_path = '' as $$
  select t.path from public.planner_file_trash t order by t.trashed_at limit greatest(1, least(p_limit, 1000));
$$;
revoke all on function public.planner_claim_file_trash(integer) from public, anon, authenticated;
grant execute on function public.planner_claim_file_trash(integer) to service_role;

create or replace function public.planner_file_trash_done(p_paths text[]) returns void
language sql security definer set search_path = '' as $$
  delete from public.planner_file_trash t where t.path = any (p_paths);
$$;
revoke all on function public.planner_file_trash_done(text[]) from public, anon, authenticated;
grant execute on function public.planner_file_trash_done(text[]) to service_role;

commit;
