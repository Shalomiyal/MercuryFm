-- >>> supabase/migrations/20261208120000_custom_roles_and_must_change_password.sql
-- ============================================================================
-- Custom Roles, Role Pages, and Forced Password Change Support
-- Idempotent migration: safe to re-run.
-- Applies to public schema, provision_organization, and all existing org_<slug> schemas.
-- ============================================================================

-- 1. Ensure must_change_password exists on public.profiles
alter table public.profiles
  add column if not exists must_change_password boolean not null default false;

-- 2. Ensure organization pages are properly configured in public.pages
--    org_admin and admin both have access to staff-users and access-management.
--    All organization pages can be assigned to custom roles.
update public.pages
   set assignable_roles = array['org_admin','admin']::public.user_role[]
 where key in ('staff-users', 'access-management');

update public.pages
   set assignable_roles = array['org_admin','admin','cleaner']::public.user_role[]
 where key in (
   'dashboard',
   'room-tasks',
   'bookings',
   'task-management',
   'task-tracking',
   'attendance',
   'task-feed',
   'room-setup',
   'cleaner-tasks',
   'cleaner-history'
 );

insert into public.role_default_pages (role, page_id)
select defaults.role::public.user_role, p.id
  from (values
    ('admin', 'staff-users'),
    ('admin', 'access-management')
  ) as defaults(role, page_key)
  join public.pages p on p.key = defaults.page_key
on conflict do nothing;

-- 3. Helper to apply custom roles & role_pages to any tenant schema
create or replace function public.apply_custom_roles_to_schema(p_schema text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_org_admin_role_id uuid;
  v_admin_role_id uuid;
  v_cleaner_role_id uuid;
begin
  if not exists (
    select 1 from public.organizations o where o.schema_name = p_schema
  ) then
    raise exception 'Unknown organization schema: %', p_schema;
  end if;

  execute format($sql$
    create table if not exists %1$I.roles (
      id uuid primary key default gen_random_uuid(),
      name text not null,
      slug text not null unique,
      base_role text not null default 'cleaner' check (base_role in ('admin', 'cleaner')),
      is_builtin boolean not null default false,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    );

    create unique index if not exists roles_name_lower_uidx
      on %1$I.roles (lower(name));

    create table if not exists %1$I.role_pages (
      role_id uuid not null references %1$I.roles(id) on delete cascade,
      page_key text not null references public.pages(key) on delete cascade,
      created_at timestamptz not null default now(),
      primary key (role_id, page_key)
    );

    alter table %1$I.members
      add column if not exists role_id uuid references %1$I.roles(id) on delete restrict;

    alter table %1$I.roles enable row level security;
    alter table %1$I.role_pages enable row level security;

    revoke all on table %1$I.roles, %1$I.role_pages from anon;
    grant select on table %1$I.roles, %1$I.role_pages to authenticated;
    grant all on table %1$I.roles, %1$I.role_pages to service_role;
    grant select (role_id) on %1$I.members to authenticated;
  $sql$, p_schema);

  -- RLS policies for roles and role_pages
  if not exists (
    select 1 from pg_policies
     where schemaname = p_schema and tablename = 'roles' and policyname = 'roles_org_read'
  ) then
    execute format(
      'create policy roles_org_read on %1$I.roles for select to authenticated using (public.in_org(%1$L))',
      p_schema
    );
  end if;

  if not exists (
    select 1 from pg_policies
     where schemaname = p_schema and tablename = 'role_pages' and policyname = 'role_pages_org_read'
  ) then
    execute format(
      'create policy role_pages_org_read on %1$I.role_pages for select to authenticated using (public.in_org(%1$L))',
      p_schema
    );
  end if;

  -- Seed built-in roles
  execute format($sql$
    insert into %1$I.roles (name, slug, base_role, is_builtin)
    values
      ('Org Admin', 'org_admin', 'admin', true),
      ('Admin', 'admin', 'admin', true),
      ('Cleaner', 'cleaner', 'cleaner', true)
    on conflict (slug) do update
      set is_builtin = true,
          base_role = excluded.base_role;
  $sql$, p_schema);

  execute format('select id from %1$I.roles where slug = ''org_admin''', p_schema) into v_org_admin_role_id;
  execute format('select id from %1$I.roles where slug = ''admin''', p_schema) into v_admin_role_id;
  execute format('select id from %1$I.roles where slug = ''cleaner''', p_schema) into v_cleaner_role_id;

  -- Seed default role_pages only if the role currently has no pages configured
  execute format($sql$
    insert into %1$I.role_pages (role_id, page_key)
    select $1, p.key
      from public.role_default_pages d
      join public.pages p on p.id = d.page_id
     where d.role = 'org_admin'
       and not exists (select 1 from %1$I.role_pages rp where rp.role_id = $1)
    on conflict do nothing;

    insert into %1$I.role_pages (role_id, page_key)
    select $1, k
      from unnest(array['staff-users', 'access-management']::text[]) as k
     where exists (select 1 from public.pages p where p.key = k)
    on conflict do nothing;
  $sql$, p_schema) using v_org_admin_role_id;

  execute format($sql$
    insert into %1$I.role_pages (role_id, page_key)
    select $1, p.key
      from public.role_default_pages d
      join public.pages p on p.id = d.page_id
     where d.role = 'admin'
       and not exists (select 1 from %1$I.role_pages rp where rp.role_id = $1)
    on conflict do nothing;
  $sql$, p_schema) using v_admin_role_id;

  execute format($sql$
    insert into %1$I.role_pages (role_id, page_key)
    select $1, p.key
      from public.role_default_pages d
      join public.pages p on p.id = d.page_id
     where d.role = 'cleaner'
       and not exists (select 1 from %1$I.role_pages rp where rp.role_id = $1)
    on conflict do nothing;
  $sql$, p_schema) using v_cleaner_role_id;

  -- Backfill existing members.role_id
  execute format($sql$
    update %1$I.members m
       set role_id = r.id
      from %1$I.roles r
     where m.role_id is null
       and r.slug = m.role;
  $sql$, p_schema);
end;
$$;

-- 4. Apply to all existing organizations
do $migration$
declare
  v_schema text;
begin
  for v_schema in
    select schema_name from public.organizations where schema_name is not null
  loop
    perform public.apply_custom_roles_to_schema(v_schema);
  end loop;
end
$migration$;

-- 5. Update provision_organization so new organizations automatically get custom roles & page policies
do $migration$
declare
  v_def text;
begin
  select pg_get_functiondef(p.oid)
    into v_def
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname = 'provision_organization';

  if v_def is not null and position('apply_custom_roles_to_schema' in v_def) = 0 then
    v_def := regexp_replace(
      v_def,
      'return oid;\s*end\s*\$fn\$\s*;?\s*$',
      E'  perform public.apply_page_access_policies_to_schema(s);\n  perform public.apply_custom_roles_to_schema(s);\n  return oid;\nend $fn$;',
      'i'
    );
    execute v_def;
  end if;
end
$migration$;

notify pgrst, 'reload schema';

-- Organization staff accounts are admin-managed: no email verification or self-service password change.
update public.profiles
   set email_verified = true,
       must_change_password = case
         when role = 'org_admin' then false
         else null
       end
 where org_id is not null
   and role in ('org_admin', 'admin', 'cleaner');

do $do$
declare s text;
begin
  for s in select schema_name from public.organizations where schema_name is not null
  loop
    if to_regclass(format('%I.members', s)) is not null then
      execute format(
        'update %I.members set must_change_password = false where must_change_password is distinct from false',
        s
      );
    end if;
  end loop;
end $do$;

notify pgrst, 'reload schema';

-- 14. Staff task state reset
-- Allow staff to correct their own In progress / Completed task state with an audit reason.
do $do$
declare s text;
begin
  for s in select schema_name from public.organizations where schema_name like 'org\_%'
  loop
    if to_regclass(quote_ident(s) || '.daily_tasks') is null then continue; end if;
    execute format($ddl$
      create table if not exists %1$I.task_state_resets (
        id bigint generated always as identity primary key,
        daily_task_id bigint not null references %1$I.daily_tasks(id) on delete cascade,
        from_state text not null check (from_state in ('in_progress', 'completed')),
        to_state text not null check (to_state in ('not_started', 'in_progress')),
        reason text not null check (length(btrim(reason)) between 5 and 500),
        reset_by uuid references public.profiles(id) on delete set null,
        reset_at timestamptz not null default now()
      );
      alter table %1$I.task_state_resets enable row level security;
      drop policy if exists task_state_resets_read on %1$I.task_state_resets;
      create policy task_state_resets_read on %1$I.task_state_resets for select to authenticated
        using (reset_by = auth.uid() or public.is_org_staff(%1$L));
      grant select on %1$I.task_state_resets to authenticated;
    $ddl$, s);
  end loop;
end $do$;

create or replace function public.reset_my_task_state(p_daily_task_id bigint, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_user_id uuid := auth.uid();
  v_schema text;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_task record;
  v_run record;
  v_from text;
  v_to text;
  v_room_id text;
begin
  if v_user_id is null then return jsonb_build_object('success', false, 'error', 'Authentication required'); end if;
  if length(v_reason) < 5 or length(v_reason) > 500 then
    return jsonb_build_object('success', false, 'error', 'Reset reason must be 5 to 500 characters');
  end if;

  select o.schema_name into v_schema
    from public.profiles p join public.organizations o on o.id = p.org_id
   where p.id = v_user_id and o.is_active;
  if v_schema is null then return jsonb_build_object('success', false, 'error', 'Organization access is required'); end if;

  execute format(
    'select dt.id, dt.room_id, a.cleaner_id
       from %1$I.daily_tasks dt join %1$I.daily_assignments a on a.id = dt.assignment_id
      where dt.id = $1 for update of dt, a', v_schema
  ) into v_task using p_daily_task_id;
  if v_task is null or v_task.cleaner_id is distinct from v_user_id then
    return jsonb_build_object('success', false, 'error', 'You can only reset your own assigned task');
  end if;

  execute format('select * from %I.task_runs where daily_task_id = $1 for update', v_schema)
    into v_run using p_daily_task_id;
  if v_run is null then return jsonb_build_object('success', false, 'error', 'Task is already Not started'); end if;

  v_room_id := coalesce(v_run.room_id, v_task.room_id);
  if v_run.state = 'completed' then
    v_from := 'completed'; v_to := 'in_progress';
    execute format(
      'update %I.task_runs set state = ''in_progress'', finished_at = null, finish_video_id = null where id = $1',
      v_schema
    ) using v_run.id;
    if nullif(v_room_id, '') is not null then
      execute format('insert into %I.room_status_history(room_id,status,status_time,created_by) values ($1,''clean_start'',now(),$2)', v_schema)
        using v_room_id, v_user_id;
    end if;
  elsif v_run.state = 'in_progress' then
    v_from := 'in_progress'; v_to := 'not_started';
    execute format('delete from %I.task_runs where id = $1', v_schema) using v_run.id;
    if nullif(v_room_id, '') is not null then
      execute format('insert into %I.room_status_history(room_id,status,status_time,created_by) values ($1,''check_out'',now(),$2)', v_schema)
        using v_room_id, v_user_id;
    end if;
  else
    return jsonb_build_object('success', false, 'error', 'Only In progress or Completed tasks can be reset');
  end if;

  execute format(
    'insert into %I.task_state_resets(daily_task_id,from_state,to_state,reason,reset_by) values ($1,$2,$3,$4,$5)',
    v_schema
  ) using p_daily_task_id, v_from, v_to, v_reason, v_user_id;

  return jsonb_build_object('success', true, 'task_id', p_daily_task_id, 'from_state', v_from, 'state', v_to);
end;
$$;

revoke all on function public.reset_my_task_state(bigint, text) from public, anon, authenticated;
grant execute on function public.reset_my_task_state(bigint, text) to authenticated;
notify pgrst, 'reload schema';

-- >>> supabase/migrations/20261208120100_custom_role_rpcs_and_auth.sql
-- ============================================================================
-- Custom Role RPCs, Page Access Resolution, Context, Attendance & Password Reset
-- Idempotent migration: safe to re-run.
-- ============================================================================

-- 1. Role management RPCs (per-tenant)
-- PostgreSQL cannot CREATE OR REPLACE a RETURNS TABLE function when its OUT
-- columns changed, so remove the older signature first.
drop function if exists public.list_roles(text);

create or replace function public.list_roles(p_schema text default null)
returns table (
  id uuid,
  name text,
  slug text,
  base_role text,
  is_builtin boolean,
  page_keys text[],
  user_count bigint,
  created_at timestamptz,
  updated_at timestamptz
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_schema text := coalesce(nullif(trim(p_schema), ''), public.my_schema());
begin
  if v_schema is null then
    raise exception 'Organization schema is required' using errcode = '42501';
  end if;
  if not exists (select 1 from public.organizations o where o.schema_name = v_schema) then
    raise exception 'Unknown organization schema' using errcode = '22023';
  end if;

  if not public.is_platform_admin() then
    if public.my_schema() is distinct from v_schema
       or (not public.has_page_access('access-management') and not public.has_page_access('staff-users')) then
      raise exception 'Permission denied' using errcode = '42501';
    end if;
  end if;

  return query execute format($sql$
    select r.id,
           r.name,
           r.slug,
           r.base_role,
           r.is_builtin,
           coalesce(
             (select array_agg(rp.page_key order by rp.page_key)
                from %1$I.role_pages rp
               where rp.role_id = r.id),
             '{}'::text[]
           ) as page_keys,
           (select count(*)::bigint
              from %1$I.members m
             where m.role_id = r.id) as user_count,
           r.created_at,
           r.updated_at
      from %1$I.roles r
     order by r.is_builtin desc, lower(r.name) asc
  $sql$, v_schema);
end;
$$;

create or replace function public.save_role(
  p_schema text,
  p_role_id uuid default null,
  p_name text default null,
  p_base_role text default 'cleaner'
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_schema text := nullif(trim(p_schema), '');
  v_name text := trim(coalesce(p_name, ''));
  v_base text := coalesce(nullif(trim(p_base_role), ''), 'cleaner');
  v_slug text;
  v_role_id uuid;
  v_is_builtin boolean;
  v_suffix int := 1;
begin
  if v_schema is null then
    raise exception 'Organization schema is required' using errcode = '22023';
  end if;
  if not exists (select 1 from public.organizations o where o.schema_name = v_schema) then
    raise exception 'Unknown organization schema' using errcode = '22023';
  end if;
  if not public.is_platform_admin() then
    if public.my_schema() is distinct from v_schema
       or not public.has_page_access('access-management') then
      raise exception 'Access management permission required' using errcode = '42501';
    end if;
  end if;

  if v_name = '' or length(v_name) > 60 then
    raise exception 'Role name must be 1 to 60 characters' using errcode = '22023';
  end if;
  if v_base not in ('admin', 'cleaner') then
    raise exception 'Base role must be admin or cleaner' using errcode = '22023';
  end if;

  if p_role_id is not null then
    execute format('select is_builtin from %1$I.roles where id = $1', v_schema)
      into v_is_builtin using p_role_id;
    if v_is_builtin is null then
      raise exception 'Role not found' using errcode = 'P0002';
    end if;
    if v_is_builtin then
      raise exception 'Built-in roles cannot be renamed' using errcode = '42501';
    end if;

    execute format($sql$
      update %1$I.roles
         set name = $1,
             base_role = $2,
             updated_at = now()
       where id = $3
    $sql$, v_schema) using v_name, v_base, p_role_id;
    return p_role_id;
  end if;

  v_slug := trim(both '_' from regexp_replace(lower(v_name), '[^a-z0-9]+', '_', 'g'));
  if v_slug = '' or v_slug in ('platform_admin', 'org_admin', 'admin', 'cleaner') then
    v_slug := 'custom_' || coalesce(nullif(v_slug, ''), 'role');
  end if;

  while exists (
    select 1 from pg_catalog.pg_class where false
  ) loop end loop;

  loop
    execute format('select exists(select 1 from %1$I.roles where slug = $1)', v_schema)
      into v_is_builtin using v_slug;
    exit when not v_is_builtin;
    v_suffix := v_suffix + 1;
    v_slug := regexp_replace(v_slug, '_\d+$', '') || '_' || v_suffix;
  end loop;

  execute format($sql$
    insert into %1$I.roles (name, slug, base_role, is_builtin)
    values ($1, $2, $3, false)
    returning id
  $sql$, v_schema) into v_role_id using v_name, v_slug, v_base;

  return v_role_id;
end;
$$;

create or replace function public.delete_role(
  p_schema text,
  p_role_id uuid
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_schema text := nullif(trim(p_schema), '');
  v_is_builtin boolean;
  v_assigned_count bigint;
begin
  if v_schema is null or p_role_id is null then
    raise exception 'Schema and role ID are required' using errcode = '22023';
  end if;
  if not exists (select 1 from public.organizations o where o.schema_name = v_schema) then
    raise exception 'Unknown organization schema' using errcode = '22023';
  end if;
  if not public.is_platform_admin() then
    if public.my_schema() is distinct from v_schema
       or not public.has_page_access('access-management') then
      raise exception 'Access management permission required' using errcode = '42501';
    end if;
  end if;

  execute format('select is_builtin from %1$I.roles where id = $1', v_schema)
    into v_is_builtin using p_role_id;
  if v_is_builtin is null then
    raise exception 'Role not found' using errcode = 'P0002';
  end if;
  if v_is_builtin then
    raise exception 'Built-in roles cannot be deleted' using errcode = '42501';
  end if;

  execute format('select count(*) from %1$I.members where role_id = $1', v_schema)
    into v_assigned_count using p_role_id;
  if coalesce(v_assigned_count, 0) > 0 then
    raise exception 'Cannot delete a role that still has % user(s) assigned. Reassign them first.', v_assigned_count
      using errcode = '23503';
  end if;

  execute format('delete from %1$I.roles where id = $1', v_schema) using p_role_id;
end;
$$;

create or replace function public.set_role_pages(
  p_schema text,
  p_role_id uuid,
  p_page_keys text[]
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_schema text := nullif(trim(p_schema), '');
  v_slug text;
  v_keys text[] := coalesce(p_page_keys, '{}'::text[]);
  v_invalid_count int;
begin
  if v_schema is null or p_role_id is null then
    raise exception 'Schema and role ID are required' using errcode = '22023';
  end if;
  if not exists (select 1 from public.organizations o where o.schema_name = v_schema) then
    raise exception 'Unknown organization schema' using errcode = '22023';
  end if;
  if not public.is_platform_admin() then
    if public.my_schema() is distinct from v_schema
       or not public.has_page_access('access-management') then
      raise exception 'Access management permission required' using errcode = '42501';
    end if;
  end if;

  execute format('select slug from %1$I.roles where id = $1', v_schema)
    into v_slug using p_role_id;
  if v_slug is null then
    raise exception 'Role not found' using errcode = 'P0002';
  end if;

  select count(*)
    into v_invalid_count
    from unnest(v_keys) as k
   where not exists (
     select 1 from public.pages p
      where p.key = k
        and p.is_active
        and p.key not in (
          'platform-organizations','platform-users',
          'login','signup','forgot-password','auth-callback',
          'platform-login','reset-password','verify-email','change-password'
        )
   );
  if v_invalid_count > 0 then
    raise exception 'One or more selected pages cannot be assigned to organization roles'
      using errcode = '42501';
  end if;

  -- org_admin always retains staff-users and access-management
  if v_slug = 'org_admin' then
    v_keys := (
      select array_agg(distinct k)
        from unnest(v_keys || array['staff-users', 'access-management']::text[]) as k
    );
  end if;

  execute format('delete from %1$I.role_pages where role_id = $1', v_schema) using p_role_id;

  if array_length(v_keys, 1) > 0 then
    execute format($sql$
      insert into %1$I.role_pages (role_id, page_key)
      select $1, k
        from unnest($2::text[]) as k
      on conflict do nothing
    $sql$, v_schema) using p_role_id, v_keys;
  end if;

  execute format('update %1$I.roles set updated_at = now() where id = $1', v_schema) using p_role_id;
end;
$$;

-- 2. Tenant user role_id helpers (used by server handlers)
create or replace function public.set_tenant_user_role_id(
  p_org_id uuid,
  p_user_id uuid,
  p_role_id uuid
)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_schema text;
  v_base_role text;
  v_slug text;
  v_updated int;
begin
  select o.schema_name into v_schema from public.organizations o where o.id = p_org_id;
  if v_schema is null then
    raise exception 'Organization not found' using errcode = 'P0002';
  end if;

  execute format('select base_role, slug from %1$I.roles where id = $1', v_schema)
    into v_base_role, v_slug using p_role_id;
  if v_base_role is null or v_slug = 'org_admin' then
    raise exception 'Invalid organization role' using errcode = '22023';
  end if;

  execute format('update %1$I.members set role_id = $1, role = $2 where id = $3', v_schema)
    using p_role_id, v_base_role, p_user_id;
  get diagnostics v_updated = row_count;
  if v_updated = 0 then
    raise exception 'Tenant user not found' using errcode = 'P0002';
  end if;

  return v_base_role;
end;
$$;

-- Keep insert_tenant_user 7-arg signature and auto-link role_id
create or replace function public.insert_tenant_user(
  p_org_id uuid, p_id uuid, p_full_name text, p_nic text,
  p_phone text, p_role text,
  p_must_change_password boolean default true
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  s text;
  v_role_id uuid;
begin
  if p_role not in ('admin','cleaner') then
    raise exception 'Tenant members must be admin or cleaner';
  end if;
  select o.schema_name into s from public.organizations o where o.id = p_org_id;
  if s is null then raise exception 'Organization not found'; end if;

  execute format('select id from %1$I.roles where slug = $1', s)
    into v_role_id using p_role;

  execute format($sql$
    insert into %1$I.members (id, full_name, nic, phone, role, role_id, must_change_password)
    values ($1, $2, $3, $4, $5, $6, $7)
    on conflict (id) do update
      set full_name = excluded.full_name,
          nic = coalesce(excluded.nic, %1$I.members.nic),
          phone = excluded.phone,
          role = excluded.role,
          role_id = coalesce(excluded.role_id, %1$I.members.role_id),
          must_change_password = excluded.must_change_password
  $sql$, s) using p_id, p_full_name, p_nic, p_phone, p_role, v_role_id, p_must_change_password;
end;
$$;

-- Update tenant_users to include role_id and role_name
drop function if exists public.tenant_users(text);
create or replace function public.tenant_users(p_schema text)
returns table (
  id uuid,
  full_name text,
  nic text,
  phone text,
  role text,
  role_id uuid,
  role_name text,
  is_active boolean,
  must_change_password boolean,
  created_at timestamptz
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if public.my_schema() is distinct from p_schema
     or not public.has_page_access('staff-users') then
    raise exception 'Staff page access required' using errcode = '42501';
  end if;
  return query execute format($query$
    select m.id,
           m.full_name,
           m.nic,
           m.phone,
           m.role,
           m.role_id,
           coalesce(r.name, initcap(m.role)) as role_name,
           m.is_active,
           m.must_change_password,
           m.created_at
      from %1$I.members m
      left join %1$I.roles r on r.id = m.role_id
     union all
    select p.id,
           p.full_name,
           p.nic,
           null::text as phone,
           p.role::text as role,
           (select r2.id from %1$I.roles r2 where r2.slug = 'org_admin' limit 1) as role_id,
           'Org Admin'::text as role_name,
           true as is_active,
           p.must_change_password,
           now() as created_at
      from public.profiles p
      join public.organizations o on o.id = p.org_id
     where o.schema_name = %1$L and p.role = 'org_admin'
     order by 2
  $query$, p_schema);
end;
$$;

-- 3. Update page access resolution to honor org_<slug>.role_pages
create or replace function public.user_has_page_access(
  p_user_id uuid,
  p_organization_id uuid,
  p_page_id uuid
) returns boolean
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_role public.user_role;
  v_org_id uuid;
  v_org_active boolean;
  v_schema text;
  v_page_key text;
  v_effect text;
  v_role_id uuid;
  v_role_granted boolean := false;
begin
  select pr.role, pr.org_id
    into v_role, v_org_id
    from public.profiles pr
   where pr.id = p_user_id;

  if v_role is null or v_org_id is distinct from p_organization_id then
    return false;
  end if;

  select p.key into v_page_key
    from public.pages p
   where p.id = p_page_id and p.is_active;
  if v_page_key is null then
    return false;
  end if;

  if v_role = 'platform_admin' then
    return exists (
      select 1 from public.role_default_pages d
       where d.role = v_role and d.page_id = p_page_id
    );
  end if;

  select o.is_active, o.schema_name
    into v_org_active, v_schema
    from public.organizations o
   where o.id = v_org_id;
  if not coalesce(v_org_active, false) or v_schema is null then
    return false;
  end if;

  -- Never grant platform or public auth pages inside an org
  if v_page_key in (
    'platform-organizations','platform-users',
    'login','signup','forgot-password','auth-callback',
    'platform-login','reset-password','verify-email','change-password'
  ) then
    return false;
  end if;

  if v_role = 'org_admin' and v_page_key in ('staff-users', 'access-management') then
    return true;
  end if;

  select a.effect into v_effect
    from public.user_page_access a
   where a.user_id = p_user_id
     and a.page_id = p_page_id
     and a.organization_id = v_org_id;
  if found then
    return v_effect = 'grant';
  end if;

  -- Check tenant role_pages first
  begin
    if v_role = 'org_admin' then
      execute format($sql$
        select exists (
          select 1
            from %1$I.roles r
            join %1$I.role_pages rp on rp.role_id = r.id
           where r.slug = 'org_admin'
             and rp.page_key = $1
        )
      $sql$, v_schema) into v_role_granted using v_page_key;
      return coalesce(v_role_granted, false);
    else
      execute format('select role_id from %1$I.members where id = $1', v_schema)
        into v_role_id using p_user_id;
      if v_role_id is not null then
        execute format(
          'select exists (select 1 from %1$I.role_pages rp where rp.role_id = $1 and rp.page_key = $2)',
          v_schema
        ) into v_role_granted using v_role_id, v_page_key;
        return coalesce(v_role_granted, false);
      end if;
    end if;
  exception when undefined_table then
    null;
  end;

  return exists (
    select 1
      from public.role_default_pages d
     where d.role = v_role
       and d.page_id = p_page_id
  );
end;
$$;

create or replace function public.has_page_access(p_page_key text)
returns boolean
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_org_id uuid;
  v_page_id uuid;
begin
  if v_user_id is null or p_page_key is null then
    return false;
  end if;
  select pr.org_id into v_org_id from public.profiles pr where pr.id = v_user_id;
  select p.id into v_page_id from public.pages p where p.key = p_page_key and p.is_active;
  if v_page_id is null then
    return false;
  end if;
  return public.user_has_page_access(v_user_id, v_org_id, v_page_id);
end;
$$;

create or replace function public.get_user_effective_pages(p_user_id uuid)
returns table (
  id uuid,
  key text,
  name text,
  route text,
  description text,
  is_default boolean,
  effect text
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_role public.user_role;
  v_org_id uuid;
  v_org_active boolean;
  v_schema text;
  v_role_id uuid;
begin
  select pr.role, pr.org_id
    into v_role, v_org_id
    from public.profiles pr
   where pr.id = p_user_id;

  if v_role is null then
    return;
  end if;

  if v_role = 'platform_admin' then
    return query
      select p.id, p.key, p.name, p.route, p.description, true, null::text
        from public.pages p
        join public.role_default_pages d on d.page_id = p.id and d.role = 'platform_admin'
       where p.is_active
       order by p.name;
    return;
  end if;

  select o.is_active, o.schema_name
    into v_org_active, v_schema
    from public.organizations o
   where o.id = v_org_id;
  if not coalesce(v_org_active, false) or v_schema is null then
    return;
  end if;

  if v_role = 'org_admin' then
    execute format('select id from %1$I.roles where slug = ''org_admin''', v_schema)
      into v_role_id;
  else
    execute format('select role_id from %1$I.members where id = $1', v_schema)
      into v_role_id using p_user_id;
    if v_role_id is null then
      execute format('select id from %1$I.roles where slug = $1', v_schema)
        into v_role_id using v_role::text;
    end if;
  end if;

  return query execute format($sql$
    select p.id,
           p.key,
           p.name,
           p.route,
           p.description,
           (rp.page_key is not null) as is_default,
           a.effect
      from public.pages p
      left join %1$I.role_pages rp
        on rp.role_id = $1 and rp.page_key = p.key
      left join public.user_page_access a
        on a.user_id = $2 and a.page_id = p.id and a.organization_id = $3
     where p.is_active
       and p.key not in (
         'platform-organizations','platform-users',
         'login','signup','forgot-password','auth-callback',
         'platform-login','reset-password','verify-email','change-password'
       )
       and (
         ($4 = 'org_admin' and p.key in ('staff-users', 'access-management'))
         or a.effect = 'grant'
         or (a.effect is null and rp.page_key is not null)
       )
     order by p.name
  $sql$, v_schema) using v_role_id, p_user_id, v_org_id, v_role::text;
end;
$$;

-- 4. Update get_my_context to include role_id and role_name
create or replace function public.get_my_context()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_profile jsonb;
  v_schema text;
  v_tenant jsonb := null;
begin
  select jsonb_build_object(
           'id', p.id,
           'full_name', p.full_name,
           'role', p.role::text,
           'org_id', p.org_id,
           'must_change_password', p.must_change_password,
           'email_verified', p.email_verified
         )
    into v_profile
    from public.profiles p
   where p.id = auth.uid();

  if v_profile is null then
    return null;
  end if;

  v_schema := public.my_schema();

  if v_schema is not null and v_profile->>'role' in ('admin', 'cleaner') then
    begin
      execute format($q$
        select to_jsonb(row_data)
          from (
            select m.id, m.full_name, m.phone, m.role::text as role,
                   m.role_id, r.name as role_name,
                   m.is_active, m.must_change_password
              from %1$I.members m
              left join %1$I.roles r on r.id = m.role_id
             where m.id = auth.uid()
          ) row_data
      $q$, v_schema)
      into v_tenant;
    exception when others then
      v_tenant := null;
    end;
  end if;

  return jsonb_build_object(
    'profile', v_profile,
    'schema_name', v_schema,
    'tenant_user', v_tenant
  );
end;
$$;

-- 5. Update mark_password_changed so it clears must_change_password on both profiles and members
create or replace function public.mark_password_changed()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  s text;
begin
  select o.schema_name into s
    from public.profiles p
    left join public.organizations o on o.id = p.org_id
   where p.id = auth.uid();

  update public.profiles
     set must_change_password = false
   where id = auth.uid();

  if s is not null then
    begin
      execute format('update %1$I.members set must_change_password = false where id = $1', s)
        using auth.uid();
    exception when others then
      null;
    end;
  end if;
end;
$$;

-- 6. Allow custom-role users who have 'attendance' or 'cleaner-tasks' page access to check in / out
create or replace function public.get_my_attendance_today()
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_schema text;
  v_member_id uuid;
  v_record record;
  v_role public.user_role;
begin
  select role into v_role from public.profiles where id = auth.uid();
  if v_role is null or v_role not in ('admin', 'cleaner') then
    raise exception 'Check-in is not available for your role';
  end if;

  v_schema := public.get_caller_schema();
  v_member_id := public.get_my_member_id();

  execute format($sql$
    select id, work_date, check_in_at, check_in_lat, check_in_lng,
           check_in_accuracy, check_in_note,
           check_out_at, check_out_lat, check_out_lng,
           check_out_accuracy, check_out_note,
           created_at
    from %1$I.staff_attendance
    where member_id = $1
      and work_date = current_date
    order by check_in_at desc
    limit 1
  $sql$, v_schema) into v_record using v_member_id;

  if v_record.id is null then
    return jsonb_build_object(
      'hasRecord', false,
      'isCheckedIn', false,
      'isCheckedOut', false,
      'message', 'No attendance record for today'
    );
  end if;

  return jsonb_build_object(
    'hasRecord', true,
    'isCheckedIn', v_record.check_in_at is not null,
    'isCheckedOut', v_record.check_out_at is not null,
    'record', to_jsonb(v_record)
  );
end;
$$;

-- 7. Grants
revoke all on function public.list_roles(text) from public, anon;
revoke all on function public.save_role(text, uuid, text, text) from public, anon;
revoke all on function public.delete_role(text, uuid) from public, anon;
revoke all on function public.set_role_pages(text, uuid, text[]) from public, anon;
revoke all on function public.set_tenant_user_role_id(uuid, uuid, uuid) from public, anon, authenticated;

grant execute on function public.list_roles(text),
                            public.save_role(text, uuid, text, text),
                            public.delete_role(text, uuid),
                            public.set_role_pages(text, uuid, text[]) to authenticated, service_role;
grant execute on function public.set_tenant_user_role_id(uuid, uuid, uuid) to service_role;
grant execute on function public.tenant_users(text) to authenticated, service_role;

notify pgrst, 'reload schema';

-- >>> supabase/migrations/20261208130000_custom_roles_description_and_rpcs.sql
-- ============================================================================
-- Custom Roles Description, Full Server-Side RPCs (list/create/update/delete/set_role_pages),
-- Built-in Lockout Protection, Provisioning Sync, and Custom-Role Permission Enforcement.
-- Idempotent migration: safe to re-run.
-- ============================================================================

-- 1. Ensure organization pages are assignable cleanly and org_admin/admin keep admin pages
update public.pages
   set assignable_roles = array['org_admin','admin']::public.user_role[]
 where key in ('staff-users', 'access-management');

update public.pages
   set assignable_roles = array['org_admin','admin','cleaner']::public.user_role[]
 where key in (
   'dashboard',
   'room-tasks',
   'bookings',
   'task-management',
   'task-tracking',
   'attendance',
   'task-feed',
   'room-setup',
   'cleaner-tasks',
   'cleaner-history'
 );

insert into public.role_default_pages (role, page_id)
select defaults.role::public.user_role, p.id
  from (values
    ('org_admin', 'staff-users'),
    ('org_admin', 'access-management'),
    ('admin', 'staff-users'),
    ('admin', 'access-management')
  ) as defaults(role, page_key)
  join public.pages p on p.key = defaults.page_key
on conflict do nothing;

-- 2. Helper to apply custom roles (including description), role_pages, and feed/member policies to any tenant schema
create or replace function public.apply_custom_roles_to_schema(p_schema text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_org_admin_role_id uuid;
  v_admin_role_id uuid;
  v_cleaner_role_id uuid;
begin
  if not exists (
    select 1 from public.organizations o where o.schema_name = p_schema
  ) then
    raise exception 'Unknown organization schema: %', p_schema;
  end if;

  execute format($sql$
    create table if not exists %1$I.roles (
      id uuid primary key default gen_random_uuid(),
      name text not null,
      slug text not null unique,
      description text not null default '',
      base_role text not null default 'cleaner' check (base_role in ('admin', 'cleaner')),
      is_builtin boolean not null default false,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    );

    alter table %1$I.roles
      add column if not exists description text not null default '';

    create unique index if not exists roles_name_lower_uidx
      on %1$I.roles (lower(name));

    create table if not exists %1$I.role_pages (
      role_id uuid not null references %1$I.roles(id) on delete cascade,
      page_key text not null references public.pages(key) on delete cascade,
      created_at timestamptz not null default now(),
      primary key (role_id, page_key)
    );

    alter table %1$I.members
      add column if not exists role_id uuid references %1$I.roles(id) on delete restrict;

    alter table %1$I.roles enable row level security;
    alter table %1$I.role_pages enable row level security;

    revoke all on table %1$I.roles, %1$I.role_pages from anon;
    grant select on table %1$I.roles, %1$I.role_pages to authenticated;
    grant all on table %1$I.roles, %1$I.role_pages to service_role;
    grant select (role_id) on %1$I.members to authenticated;
  $sql$, p_schema);

  if not exists (
    select 1 from pg_policies
     where schemaname = p_schema and tablename = 'roles' and policyname = 'roles_org_read'
  ) then
    execute format(
      'create policy roles_org_read on %1$I.roles for select to authenticated using (public.in_org(%1$L))',
      p_schema
    );
  end if;

  if not exists (
    select 1 from pg_policies
     where schemaname = p_schema and tablename = 'role_pages' and policyname = 'role_pages_org_read'
  ) then
    execute format(
      'create policy role_pages_org_read on %1$I.role_pages for select to authenticated using (public.in_org(%1$L))',
      p_schema
    );
  end if;

  -- Allow custom-role users with task-feed access to read attendance_feed events
  if to_regclass(format('%I.attendance_feed', p_schema)) is not null
     and not exists (
       select 1 from pg_policies
        where schemaname = p_schema and tablename = 'attendance_feed' and policyname = 'attendance_feed_page_access_read'
     ) then
    execute format(
      'create policy attendance_feed_page_access_read on %1$I.attendance_feed for select to authenticated using (public.in_org(%1$L) and public.has_page_access(''task-feed''))',
      p_schema
    );
  end if;

  -- Allow custom-role users with attendance or access-management access to read active staff list in members
  if to_regclass(format('%I.members', p_schema)) is not null then
    execute format('drop policy if exists page_access_gate on %1$I.members', p_schema);
    execute format(
      'create policy page_access_gate on %1$I.members as restrictive for all to authenticated using (public.has_any_page_access(%2$L::text[])) with check (public.has_any_page_access(%2$L::text[]))',
      p_schema,
      array['dashboard','room-tasks','bookings','task-management','task-tracking','attendance','task-feed','staff-users','access-management','cleaner-tasks','cleaner-history']::text
    );

    if not exists (
       select 1 from pg_policies
        where schemaname = p_schema and tablename = 'members' and policyname = 'members_attendance_page_read'
     ) then
      execute format(
        'create policy members_attendance_page_read on %1$I.members for select to authenticated using (public.in_org(%1$L) and public.has_any_page_access(array[''attendance'',''access-management'']::text[]))',
        p_schema
      );
    end if;
  end if;

  -- Seed built-in roles
  execute format($sql$
    insert into %1$I.roles (name, slug, description, base_role, is_builtin)
    values
      ('Org Admin', 'org_admin', 'Full organization administration access', 'admin', true),
      ('Admin', 'admin', 'Operations and staff management access', 'admin', true),
      ('Cleaner', 'cleaner', 'Field cleaning staff access', 'cleaner', true)
    on conflict (slug) do update
      set is_builtin = true,
          base_role = excluded.base_role,
          description = case
            when coalesce(%1$I.roles.description, '') = '' then excluded.description
            else %1$I.roles.description
          end;
  $sql$, p_schema);

  execute format('select id from %1$I.roles where slug = ''org_admin''', p_schema) into v_org_admin_role_id;
  execute format('select id from %1$I.roles where slug = ''admin''', p_schema) into v_admin_role_id;
  execute format('select id from %1$I.roles where slug = ''cleaner''', p_schema) into v_cleaner_role_id;

  -- Seed default role_pages if empty, and guarantee org_admin & admin keep staff-users & access-management
  execute format($sql$
    insert into %1$I.role_pages (role_id, page_key)
    select $1, p.key
      from public.role_default_pages d
      join public.pages p on p.id = d.page_id
     where d.role = 'org_admin'
       and not exists (select 1 from %1$I.role_pages rp where rp.role_id = $1)
    on conflict do nothing;

    insert into %1$I.role_pages (role_id, page_key)
    select $1, k
      from unnest(array['staff-users', 'access-management']::text[]) as k
     where exists (select 1 from public.pages p where p.key = k)
    on conflict do nothing;
  $sql$, p_schema) using v_org_admin_role_id;

  execute format($sql$
    insert into %1$I.role_pages (role_id, page_key)
    select $1, p.key
      from public.role_default_pages d
      join public.pages p on p.id = d.page_id
     where d.role = 'admin'
       and not exists (select 1 from %1$I.role_pages rp where rp.role_id = $1)
    on conflict do nothing;

    insert into %1$I.role_pages (role_id, page_key)
    select $1, k
      from unnest(array['staff-users', 'access-management']::text[]) as k
     where exists (select 1 from public.pages p where p.key = k)
    on conflict do nothing;
  $sql$, p_schema) using v_admin_role_id;

  execute format($sql$
    insert into %1$I.role_pages (role_id, page_key)
    select $1, p.key
      from public.role_default_pages d
      join public.pages p on p.id = d.page_id
     where d.role = 'cleaner'
       and not exists (select 1 from %1$I.role_pages rp where rp.role_id = $1)
    on conflict do nothing;
  $sql$, p_schema) using v_cleaner_role_id;

  -- Backfill existing members.role_id
  execute format($sql$
    update %1$I.members m
       set role_id = r.id
      from %1$I.roles r
     where m.role_id is null
       and r.slug = m.role;
  $sql$, p_schema);
end;
$$;

-- 3. Apply to all existing org_<slug> schemas
do $migration$
declare
  v_schema text;
begin
  for v_schema in
    select schema_name from public.organizations where schema_name is not null
  loop
    if to_regprocedure('public.apply_page_access_policies_to_schema(text)') is not null then
      perform public.apply_page_access_policies_to_schema(v_schema);
    end if;
    perform public.apply_custom_roles_to_schema(v_schema);
  end loop;
end
$migration$;

-- 4. Reliably wrap provision_organization so future orgs automatically get page policies & custom roles
do $migration$
begin
  if to_regprocedure('public.provision_organization(text,text)') is not null
     and to_regprocedure('public.provision_organization_before_custom_roles(text,text)') is null then
    execute 'alter function public.provision_organization(text, text) rename to provision_organization_before_custom_roles';
  end if;
end
$migration$;

create or replace function public.provision_organization(p_name text, p_slug text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org_id uuid;
  v_tenant_schema text;
begin
  v_org_id := public.provision_organization_before_custom_roles(p_name, p_slug);
  select schema_name into v_tenant_schema
    from public.organizations
   where id = v_org_id;
  if v_tenant_schema is not null then
    if to_regprocedure('public.apply_page_access_policies_to_schema(text)') is not null then
      perform public.apply_page_access_policies_to_schema(v_tenant_schema);
    end if;
    perform public.apply_custom_roles_to_schema(v_tenant_schema);
    perform public.refresh_exposed_schemas();
  end if;
  return v_org_id;
end;
$$;

revoke all on function public.provision_organization_before_custom_roles(text, text)
  from public, anon, authenticated, service_role;
revoke all on function public.provision_organization(text, text)
  from public, anon, authenticated;
grant execute on function public.provision_organization(text, text) to service_role;

-- 5. SECURITY DEFINER Role Management RPCs
--    Note: list_roles is dropped and recreated because `description` is added to the return columns.
drop function if exists public.list_roles(text);
create or replace function public.list_roles(p_schema text default null)
returns table (
  id uuid,
  name text,
  slug text,
  description text,
  base_role text,
  is_builtin boolean,
  page_keys text[],
  user_count bigint,
  created_at timestamptz,
  updated_at timestamptz
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_schema text := coalesce(nullif(trim(p_schema), ''), public.my_schema());
begin
  if v_schema is null then
    raise exception 'Organization schema is required' using errcode = '42501';
  end if;
  if not exists (select 1 from public.organizations o where o.schema_name = v_schema) then
    raise exception 'Unknown organization schema' using errcode = '22023';
  end if;

  if not public.is_platform_admin() then
    if public.my_schema() is distinct from v_schema
       or public.my_role() not in ('org_admin', 'admin')
       or (not public.has_page_access('access-management') and not public.has_page_access('staff-users')) then
      raise exception 'Permission denied' using errcode = '42501';
    end if;
  end if;

  return query execute format($sql$
    select r.id,
           r.name,
           r.slug,
           coalesce(r.description, '') as description,
           r.base_role,
           r.is_builtin,
           coalesce(
             (select array_agg(rp.page_key order by rp.page_key)
                from %1$I.role_pages rp
               where rp.role_id = r.id),
             '{}'::text[]
           ) as page_keys,
           (select count(*)::bigint
              from %1$I.members m
             where m.role_id = r.id) as user_count,
           r.created_at,
           r.updated_at
      from %1$I.roles r
     order by r.is_builtin desc, lower(r.name) asc
  $sql$, v_schema);
end;
$$;

create or replace function public.create_role(
  p_schema text,
  p_name text,
  p_description text default '',
  p_base_role text default 'cleaner',
  p_page_keys text[] default '{}'::text[]
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_schema text := nullif(trim(p_schema), '');
  v_name text := trim(coalesce(p_name, ''));
  v_desc text := trim(coalesce(p_description, ''));
  v_base text := coalesce(nullif(trim(p_base_role), ''), 'cleaner');
  v_keys text[] := coalesce(p_page_keys, '{}'::text[]);
  v_slug text;
  v_role_id uuid;
  v_exists boolean;
  v_invalid_count int;
  v_suffix int := 1;
begin
  if v_schema is null then
    raise exception 'Organization schema is required' using errcode = '22023';
  end if;
  if not exists (select 1 from public.organizations o where o.schema_name = v_schema) then
    raise exception 'Unknown organization schema' using errcode = '22023';
  end if;
  if not public.is_platform_admin() then
    if public.my_schema() is distinct from v_schema
       or public.my_role() not in ('org_admin', 'admin')
       or (not public.has_page_access('access-management') and not public.has_page_access('staff-users')) then
      raise exception 'Organization admin access required' using errcode = '42501';
    end if;
  end if;

  if char_length(v_name) < 2 or char_length(v_name) > 30 then
    raise exception 'Role name must be 2 to 30 characters' using errcode = '22023';
  end if;
  if lower(v_name) in ('org_admin', 'org admin', 'admin', 'cleaner', 'platform_admin', 'platform admin') then
    raise exception 'Role name cannot match a built-in role name' using errcode = '22023';
  end if;
  if char_length(v_desc) > 200 then
    raise exception 'Description must be 200 characters or fewer' using errcode = '22023';
  end if;
  if v_base not in ('admin', 'cleaner') then
    raise exception 'Base role must be admin or cleaner' using errcode = '22023';
  end if;

  execute format('select exists(select 1 from %1$I.roles where lower(name) = lower($1))', v_schema)
    into v_exists using v_name;
  if v_exists then
    raise exception 'A role with this name already exists' using errcode = '23505';
  end if;

  select count(*)
    into v_invalid_count
    from unnest(v_keys) as k
   where not exists (
     select 1 from public.pages p
      where p.key = k
        and p.is_active
        and p.key not in (
          'platform-organizations','platform-users',
          'login','signup','forgot-password','auth-callback',
          'platform-login','reset-password','verify-email','change-password'
        )
   );
  if v_invalid_count > 0 then
    raise exception 'One or more selected pages cannot be assigned to organization roles'
      using errcode = '42501';
  end if;

  v_slug := trim(both '_' from regexp_replace(lower(v_name), '[^a-z0-9]+', '_', 'g'));
  if v_slug = '' or v_slug in ('platform_admin', 'org_admin', 'admin', 'cleaner') then
    v_slug := 'custom_' || coalesce(nullif(v_slug, ''), 'role');
  end if;

  loop
    execute format('select exists(select 1 from %1$I.roles where slug = $1)', v_schema)
      into v_exists using v_slug;
    exit when not v_exists;
    v_suffix := v_suffix + 1;
    v_slug := regexp_replace(v_slug, '_\d+$', '') || '_' || v_suffix;
  end loop;

  execute format($sql$
    insert into %1$I.roles (name, slug, description, base_role, is_builtin)
    values ($1, $2, $3, $4, false)
    returning id
  $sql$, v_schema) into v_role_id using v_name, v_slug, v_desc, v_base;

  if array_length(v_keys, 1) > 0 then
    execute format($sql$
      insert into %1$I.role_pages (role_id, page_key)
      select $1, k
        from unnest($2::text[]) as k
      on conflict do nothing
    $sql$, v_schema) using v_role_id, v_keys;
  end if;

  return v_role_id;
end;
$$;

create or replace function public.update_role(
  p_schema text,
  p_role_id uuid,
  p_name text,
  p_description text default null,
  p_base_role text default null,
  p_page_keys text[] default null
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_schema text := nullif(trim(p_schema), '');
  v_name text := trim(coalesce(p_name, ''));
  v_desc text;
  v_base text;
  v_is_builtin boolean;
  v_current_base text;
  v_exists boolean;
  v_invalid_count int;
begin
  if v_schema is null or p_role_id is null then
    raise exception 'Schema and role ID are required' using errcode = '22023';
  end if;
  if not exists (select 1 from public.organizations o where o.schema_name = v_schema) then
    raise exception 'Unknown organization schema' using errcode = '22023';
  end if;
  if not public.is_platform_admin() then
    if public.my_schema() is distinct from v_schema
       or public.my_role() not in ('org_admin', 'admin')
       or (not public.has_page_access('access-management') and not public.has_page_access('staff-users')) then
      raise exception 'Organization admin access required' using errcode = '42501';
    end if;
  end if;

  execute format('select is_builtin, base_role from %1$I.roles where id = $1', v_schema)
    into v_is_builtin, v_current_base using p_role_id;
  if v_is_builtin is null then
    raise exception 'Role not found' using errcode = 'P0002';
  end if;
  if v_is_builtin then
    raise exception 'Built-in roles cannot be renamed or edited' using errcode = '42501';
  end if;

  if char_length(v_name) < 2 or char_length(v_name) > 30 then
    raise exception 'Role name must be 2 to 30 characters' using errcode = '22023';
  end if;
  if lower(v_name) in ('org_admin', 'org admin', 'admin', 'cleaner', 'platform_admin', 'platform admin') then
    raise exception 'Role name cannot match a built-in role name' using errcode = '22023';
  end if;

  if p_description is not null then
    v_desc := trim(p_description);
    if char_length(v_desc) > 200 then
      raise exception 'Description must be 200 characters or fewer' using errcode = '22023';
    end if;
  end if;

  v_base := coalesce(nullif(trim(p_base_role), ''), v_current_base);
  if v_base not in ('admin', 'cleaner') then
    raise exception 'Base role must be admin or cleaner' using errcode = '22023';
  end if;

  execute format('select exists(select 1 from %1$I.roles where lower(name) = lower($1) and id <> $2)', v_schema)
    into v_exists using v_name, p_role_id;
  if v_exists then
    raise exception 'A role with this name already exists' using errcode = '23505';
  end if;

  if p_page_keys is not null then
    select count(*)
      into v_invalid_count
      from unnest(p_page_keys) as k
     where not exists (
       select 1 from public.pages p
        where p.key = k
          and p.is_active
          and p.key not in (
            'platform-organizations','platform-users',
            'login','signup','forgot-password','auth-callback',
            'platform-login','reset-password','verify-email','change-password'
          )
     );
    if v_invalid_count > 0 then
      raise exception 'One or more selected pages cannot be assigned to organization roles'
        using errcode = '42501';
    end if;
  end if;

  execute format($sql$
    update %1$I.roles
       set name = $1,
           description = coalesce($2, description),
           base_role = $3,
           updated_at = now()
     where id = $4
  $sql$, v_schema) using v_name, v_desc, v_base, p_role_id;

  if v_base is distinct from v_current_base then
    execute format('update %1$I.members set role = $1 where role_id = $2', v_schema)
      using v_base, p_role_id;
    execute format($sql$
      update public.profiles p
         set role = $1::public.user_role
        from %1$I.members m
       where m.id = p.id
         and m.role_id = $2
         and p.role <> 'org_admin'
    $sql$, v_schema) using v_base, p_role_id;
  end if;

  if p_page_keys is not null then
    execute format('delete from %1$I.role_pages where role_id = $1', v_schema) using p_role_id;
    if array_length(p_page_keys, 1) > 0 then
      execute format($sql$
        insert into %1$I.role_pages (role_id, page_key)
        select $1, k
          from unnest($2::text[]) as k
        on conflict do nothing
      $sql$, v_schema) using p_role_id, p_page_keys;
    end if;
  end if;
end;
$$;

create or replace function public.save_role(
  p_schema text,
  p_role_id uuid default null,
  p_name text default null,
  p_base_role text default 'cleaner'
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_role_id is null then
    return public.create_role(p_schema, p_name, '', p_base_role, '{}'::text[]);
  else
    perform public.update_role(p_schema, p_role_id, p_name, null, p_base_role, null);
    return p_role_id;
  end if;
end;
$$;

create or replace function public.delete_role(
  p_schema text,
  p_role_id uuid
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_schema text := nullif(trim(p_schema), '');
  v_is_builtin boolean;
  v_assigned_count bigint;
begin
  if v_schema is null or p_role_id is null then
    raise exception 'Schema and role ID are required' using errcode = '22023';
  end if;
  if not exists (select 1 from public.organizations o where o.schema_name = v_schema) then
    raise exception 'Unknown organization schema' using errcode = '22023';
  end if;
  if not public.is_platform_admin() then
    if public.my_schema() is distinct from v_schema
       or public.my_role() not in ('org_admin', 'admin')
       or (not public.has_page_access('access-management') and not public.has_page_access('staff-users')) then
      raise exception 'Organization admin access required' using errcode = '42501';
    end if;
  end if;

  execute format('select is_builtin from %1$I.roles where id = $1', v_schema)
    into v_is_builtin using p_role_id;
  if v_is_builtin is null then
    raise exception 'Role not found' using errcode = 'P0002';
  end if;
  if v_is_builtin then
    raise exception 'Built-in roles cannot be deleted' using errcode = '42501';
  end if;

  execute format('select count(*) from %1$I.members where role_id = $1', v_schema)
    into v_assigned_count using p_role_id;
  if coalesce(v_assigned_count, 0) > 0 then
    raise exception 'Cannot delete a role that still has % user(s) assigned. Reassign them first.', v_assigned_count
      using errcode = '23503';
  end if;

  execute format('delete from %1$I.roles where id = $1', v_schema) using p_role_id;
end;
$$;

create or replace function public.set_role_pages(
  p_schema text,
  p_role_id uuid,
  p_page_keys text[]
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_schema text := nullif(trim(p_schema), '');
  v_slug text;
  v_keys text[] := coalesce(p_page_keys, '{}'::text[]);
  v_invalid_count int;
begin
  if v_schema is null or p_role_id is null then
    raise exception 'Schema and role ID are required' using errcode = '22023';
  end if;
  if not exists (select 1 from public.organizations o where o.schema_name = v_schema) then
    raise exception 'Unknown organization schema' using errcode = '22023';
  end if;
  if not public.is_platform_admin() then
    if public.my_schema() is distinct from v_schema
       or public.my_role() not in ('org_admin', 'admin')
       or (not public.has_page_access('access-management') and not public.has_page_access('staff-users')) then
      raise exception 'Organization admin access required' using errcode = '42501';
    end if;
  end if;

  execute format('select slug from %1$I.roles where id = $1', v_schema)
    into v_slug using p_role_id;
  if v_slug is null then
    raise exception 'Role not found' using errcode = 'P0002';
  end if;

  select count(*)
    into v_invalid_count
    from unnest(v_keys) as k
   where not exists (
     select 1 from public.pages p
      where p.key = k
        and p.is_active
        and p.key not in (
          'platform-organizations','platform-users',
          'login','signup','forgot-password','auth-callback',
          'platform-login','reset-password','verify-email','change-password'
        )
   );
  if v_invalid_count > 0 then
    raise exception 'One or more selected pages cannot be assigned to organization roles'
      using errcode = '42501';
  end if;

  -- org_admin and admin always retain staff-users and access-management so nobody locks themselves out
  if v_slug in ('org_admin', 'admin') then
    v_keys := (
      select array_agg(distinct k)
        from unnest(v_keys || array['staff-users', 'access-management']::text[]) as k
    );
  end if;

  execute format('delete from %1$I.role_pages where role_id = $1', v_schema) using p_role_id;

  if array_length(v_keys, 1) > 0 then
    execute format($sql$
      insert into %1$I.role_pages (role_id, page_key)
      select $1, k
        from unnest($2::text[]) as k
      on conflict do nothing
    $sql$, v_schema) using p_role_id, v_keys;
  end if;

  execute format('update %1$I.roles set updated_at = now() where id = $1', v_schema) using p_role_id;
end;
$$;

-- 6. Service-role tenant role lookup & organization users with role metadata
create or replace function public.get_tenant_role(
  p_org_id uuid,
  p_role_id uuid
)
returns table (
  id uuid,
  name text,
  slug text,
  base_role text,
  is_builtin boolean
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_schema text;
begin
  select o.schema_name into v_schema from public.organizations o where o.id = p_org_id;
  if v_schema is null or p_role_id is null then
    return;
  end if;

  return query execute format(
    'select r.id, r.name, r.slug, r.base_role, r.is_builtin from %1$I.roles r where r.id = $1',
    v_schema
  ) using p_role_id;
end;
$$;

create or replace function public.list_organization_users_with_roles(p_org_id uuid)
returns table (
  id uuid,
  full_name text,
  role text,
  role_id uuid,
  role_name text,
  phone text,
  role_page_keys text[]
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_schema text;
begin
  select o.schema_name into v_schema from public.organizations o where o.id = p_org_id;
  if v_schema is null then return; end if;

  return query execute format($q$
    select m.id,
           m.full_name,
           m.role,
           m.role_id,
           coalesce(r.name, initcap(m.role)) as role_name,
           m.phone,
           coalesce(
             (select array_agg(rp.page_key order by rp.page_key)
                from %1$I.role_pages rp
               where rp.role_id = m.role_id),
             '{}'::text[]
           ) as role_page_keys
      from %1$I.members m
      left join %1$I.roles r on r.id = m.role_id
     union all
    select p.id,
           p.full_name,
           p.role::text,
           (select r2.id from %1$I.roles r2 where r2.slug = 'org_admin' limit 1) as role_id,
           'Org Admin'::text as role_name,
           null::text as phone,
           coalesce(
             (select array_agg(rp2.page_key order by rp2.page_key)
                from %1$I.roles r2
                join %1$I.role_pages rp2 on rp2.role_id = r2.id
               where r2.slug = 'org_admin'),
             '{}'::text[]
           ) as role_page_keys
      from public.profiles p
     where p.org_id = %2$L and p.role = 'org_admin'
     order by 2
  $q$, v_schema, p_org_id);
end;
$$;

-- Keep update_tenant_user_role in sync with built-in role_id when called without roleId
create or replace function public.update_tenant_user_role(
  p_org_id uuid, p_user_id uuid, p_role text
)
returns void
language plpgsql security definer set search_path = public as $fn$
declare
  s text;
  v_role_id uuid;
  updated_count integer;
begin
  if p_role not in ('admin','cleaner') then
    raise exception 'Role must be admin or cleaner';
  end if;

  select o.schema_name into s from public.organizations o where o.id = p_org_id;
  if s is null then raise exception 'Organization not found'; end if;
  if not exists (select 1 from information_schema.schemata where schema_name = s) then
    raise exception 'Organization schema not found';
  end if;

  execute format('select id from %I.roles where slug = $1', s)
    into v_role_id using p_role;

  execute format('update %I.members set role = $1, role_id = coalesce($2, role_id) where id = $3', s)
    using p_role, v_role_id, p_user_id;
  get diagnostics updated_count = row_count;
  if updated_count = 0 then
    raise exception 'Tenant user not found';
  end if;
end $fn$;

-- 7. Update set_user_page_access to allow org_admin/admin and respect custom role_pages defaults
create or replace function public.set_user_page_access(
  p_actor_id uuid,
  p_target_user_id uuid,
  p_organization_id uuid,
  p_page_ids uuid[]
) returns void
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_actor_org uuid;
  v_actor_role public.user_role;
  v_target_org uuid;
  v_target_role public.user_role;
  v_target_role_id uuid;
  v_schema text;
  v_page record;
  v_default boolean;
  v_current boolean;
  v_desired boolean;
  v_existing_effect text;
begin
  if p_page_ids is null or cardinality(p_page_ids) > 100
     or cardinality(p_page_ids) <> (
       select count(distinct page_id) from unnest(p_page_ids) as selected(page_id)
     ) then
    raise exception 'Invalid page selection' using errcode = '22023';
  end if;

  select role, org_id into v_actor_role, v_actor_org
    from public.profiles
   where id = p_actor_id;
  if v_actor_role not in ('org_admin', 'admin') or v_actor_org is distinct from p_organization_id then
    raise exception 'Organization admin access required' using errcode = '42501';
  end if;

  select role, org_id into v_target_role, v_target_org
    from public.profiles
   where id = p_target_user_id
   for update;
  if v_target_role not in ('admin', 'cleaner')
     or v_target_org is distinct from p_organization_id
     or p_target_user_id = p_actor_id then
    raise exception 'Target user is not eligible' using errcode = '42501';
  end if;

  select schema_name into v_schema
    from public.organizations
   where id = p_organization_id and is_active;
  if v_schema is null then
    raise exception 'Organization is unavailable' using errcode = '42501';
  end if;

  execute format('select role_id from %1$I.members where id = $1', v_schema)
    into v_target_role_id using p_target_user_id;

  if exists (
    select 1
      from unnest(p_page_ids) selected(page_id)
      left join public.pages p on p.id = selected.page_id
     where p.id is null
        or not p.is_active
        or p.key in (
          'platform-organizations','platform-users',
          'login','signup','forgot-password','auth-callback',
          'platform-login','reset-password','verify-email','change-password'
        )
  ) then
    raise exception 'One or more pages are not assignable' using errcode = '42501';
  end if;

  for v_page in
    select p.id, p.key
      from public.pages p
     where p.is_active
       and p.key not in (
         'platform-organizations','platform-users',
         'login','signup','forgot-password','auth-callback',
         'platform-login','reset-password','verify-email','change-password'
       )
  loop
    if v_target_role_id is not null then
      execute format(
        'select exists (select 1 from %1$I.role_pages rp where rp.role_id = $1 and rp.page_key = $2)',
        v_schema
      ) into v_default using v_target_role_id, v_page.key;
    else
      select exists (
        select 1 from public.role_default_pages d
         where d.role = v_target_role and d.page_id = v_page.id
      ) into v_default;
    end if;

    select a.effect into v_existing_effect
      from public.user_page_access a
     where a.user_id = p_target_user_id
       and a.page_id = v_page.id
       and a.organization_id = p_organization_id;
    v_current := case
      when found then v_existing_effect = 'grant'
      else v_default
    end;
    v_desired := v_page.id = any(p_page_ids);

    if v_current is distinct from v_desired then
      insert into public.user_page_access (
        user_id, page_id, organization_id, granted_by, effect
      ) values (
        p_target_user_id, v_page.id, p_organization_id, p_actor_id,
        case when v_desired then 'grant' else 'revoke' end
      )
      on conflict (user_id, page_id) do update
        set organization_id = excluded.organization_id,
            granted_by = excluded.granted_by,
            effect = excluded.effect,
            created_at = now();

      insert into public.audit_log (
        actor_id, action, org_id, target_user_id, page_id, metadata
      ) values (
        p_actor_id,
        case when v_desired then 'page_access_granted' else 'page_access_revoked' end,
        p_organization_id,
        p_target_user_id,
        v_page.id,
        jsonb_build_object('page_key', v_page.key)
      );
    elsif v_existing_effect is not null and v_desired = v_default then
      delete from public.user_page_access
       where user_id = p_target_user_id
         and page_id = v_page.id
         and organization_id = p_organization_id;
    end if;

    v_existing_effect := null;
  end loop;
end;
$$;

-- 8. Allow custom roles with 'attendance' page access to view Attendance, and include role_name
create or replace function public.get_attendance(
  p_from date default (current_date - interval '30 days'),
  p_to date default current_date,
  p_member_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_schema text;
  v_role public.user_role;
  v_records jsonb;
begin
  v_schema := public.get_caller_schema();
  if v_schema is null then
    return jsonb_build_object('success', false, 'error', 'Not authorized');
  end if;

  select role into v_role from public.profiles where id = auth.uid();
  if v_role not in ('org_admin', 'admin') and not public.has_page_access('attendance') then
    return jsonb_build_object('success', false, 'error', 'Attendance access required');
  end if;

  execute format($sql$
    select coalesce(jsonb_agg(t), '[]'::jsonb)
    from (
      select sa.id, sa.member_id, m.full_name, m.role,
             coalesce(r.name, initcap(m.role)) as role_name,
             sa.work_date, sa.check_in_at, sa.check_in_lat, sa.check_in_lng,
             sa.check_in_accuracy, sa.check_in_note,
             sa.check_out_at, sa.check_out_lat, sa.check_out_lng,
             sa.check_out_accuracy, sa.check_out_note,
             case
               when sa.check_out_at is not null then
                 extract(epoch from (sa.check_out_at - sa.check_in_at))::numeric
               else null
             end as duration_seconds,
             sa.created_at
      from %1$I.staff_attendance sa
      join %1$I.members m on m.id = sa.member_id
      left join %1$I.roles r on r.id = m.role_id
      where sa.work_date between $1 and $2
        and ($3::uuid is null or sa.member_id = $3)
      order by sa.work_date desc, sa.check_in_at desc
    ) t
  $sql$, v_schema)
  into v_records
  using p_from, p_to, p_member_id;

  return jsonb_build_object(
    'success', true,
    'records', coalesce(v_records, '[]'::jsonb)
  );
end;
$$;

-- 9. Allow assign_room_clean_task to assign custom-role members who have 'cleaner-tasks' page access
create or replace function public.assign_room_clean_task(
  p_work_date date,
  p_cleaner_id uuid,
  p_branch_id text,
  p_room_id text,
  p_start_by time,
  p_finish_by time
) returns bigint
language plpgsql security definer
set search_path = public
as $function$
declare
  v_schema text;
  v_cleaner_is_active boolean;
  v_room_status text;
  v_checkout timestamptz;
  v_assignment_id bigint;
  v_existing_cleaner_id uuid;
  v_task_id bigint;
  v_has_task_run boolean;
  v_assignment_is_single_task boolean;
begin
  v_schema := public.my_schema();
  if v_schema is null then
    raise exception 'No active organization is assigned to this account.';
  end if;
  if (not public.is_org_staff(v_schema) and not public.has_page_access('room-tasks'))
     or not public.has_page_access('room-tasks') then
    raise exception 'Permission denied.' using errcode = '42501';
  end if;
  if p_work_date is null
     or p_cleaner_id is null
     or nullif(btrim(p_branch_id), '') is null
     or nullif(btrim(p_room_id), '') is null then
    raise exception 'Work date, cleaner, branch, and room are required.';
  end if;
  if p_start_by is null or p_finish_by is null then
    raise exception 'Start and finish times are required.';
  end if;

  execute format(
    'select exists (
       select 1 from %1$I.members m
        where m.id = $1
          and m.is_active
          and (
            m.role = ''cleaner''
            or exists (
              select 1 from %1$I.role_pages rp
               where rp.role_id = m.role_id and rp.page_key = ''cleaner-tasks''
            )
          )
     )',
    v_schema
  ) into v_cleaner_is_active using p_cleaner_id;
  if not v_cleaner_is_active then
    raise exception 'Selected cleaning staff is not active in this organization.';
  end if;

  execute format(
    'select current_status::text, status_time from %I.rooms
      where room_id = $1 and branch_id = $2 for update',
    v_schema
  ) into v_room_status, v_checkout using p_room_id, p_branch_id;
  if v_room_status is null then
    raise exception 'Selected room does not belong to the selected branch.';
  end if;
  if v_room_status not in ('check_out', 'clean_start') then
    raise exception 'Room cleaning can only be assigned after checkout or while cleaning is active.';
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended(p_work_date::text || ':' || p_branch_id || ':' || p_room_id, 0)
  );

  execute format(
    'select a.id, a.cleaner_id, dt.id
       from %I.daily_assignments a
       join %I.daily_tasks dt on dt.assignment_id = a.id
       left join %I.daily_task_field_values branch_field
         on branch_field.daily_task_id = dt.id and branch_field.field_name = ''__branch__''
       left join %I.daily_task_field_values room_field
         on room_field.daily_task_id = dt.id and room_field.field_name = ''__room__''
      left join %I.daily_task_field_values checkout_field
         on checkout_field.daily_task_id = dt.id and checkout_field.field_name = ''__checkout__''
      where (($4 = ''check_out'' and checkout_field.field_value = $5)
          or ($4 = ''clean_start'' and a.work_date = $1))
        and lower(btrim(dt.task_name)) = ''room clean''
        and coalesce(nullif(dt.branch_id, ''''), branch_field.field_value) = $2
        and coalesce(nullif(dt.room_id, ''''), room_field.field_value) = $3
      order by dt.id desc limit 1 for update of a, dt',
    v_schema, v_schema, v_schema, v_schema, v_schema
  ) into v_assignment_id, v_existing_cleaner_id, v_task_id
    using p_work_date, p_branch_id, p_room_id, v_room_status,
          to_char(v_checkout at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"');

  if v_task_id is not null then
    execute format(
      'select exists (select 1 from %I.task_runs where daily_task_id = $1)',
      v_schema
    ) into v_has_task_run using v_task_id;
    if v_has_task_run then
      if v_existing_cleaner_id = p_cleaner_id then
        return v_task_id;
      end if;
      raise exception 'Room-clean task has already started and cannot be reassigned.';
    end if;

    execute format(
      'select count(*) = 1 from %I.daily_tasks where assignment_id = $1',
      v_schema
    ) into v_assignment_is_single_task using v_assignment_id;
    if v_assignment_is_single_task then
      execute format('update %I.daily_assignments set cleaner_id = $1 where id = $2', v_schema)
        using p_cleaner_id, v_assignment_id;
    elsif v_existing_cleaner_id is distinct from p_cleaner_id then
      execute format(
        'insert into %I.daily_assignments (work_date, cleaner_id, template_id)
         values ($1, $2, null) returning id',
        v_schema
      ) into v_assignment_id using p_work_date, p_cleaner_id;
      execute format(
        'update %I.daily_tasks set assignment_id = $1, start_by = $2,
          finish_by = $3 where id = $4',
        v_schema
      ) using v_assignment_id, p_start_by, p_finish_by, v_task_id;
      return v_task_id;
    end if;
    execute format(
      'update %I.daily_tasks set start_by = $1, finish_by = $2 where id = $3',
      v_schema
    ) using p_start_by, p_finish_by, v_task_id;
    return v_task_id;
  end if;

  execute format(
    'insert into %I.daily_assignments (work_date, cleaner_id, template_id)
     values ($1, $2, null) returning id',
    v_schema
  ) into v_assignment_id using p_work_date, p_cleaner_id;

  execute format(
    'insert into %I.daily_tasks
       (assignment_id, task_name, start_by, finish_by, branch_id, room_id)
     values ($1, ''Room clean'', $2, $3, $4, $5) returning id',
    v_schema
  ) into v_task_id
    using v_assignment_id, p_start_by, p_finish_by, p_branch_id, p_room_id;
  if v_room_status = 'check_out' then
    execute format(
      'insert into %I.daily_task_field_values (daily_task_id, field_name, field_value)
       values ($1, ''__checkout__'', $2)', v_schema
    ) using v_task_id, to_char(v_checkout at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"');
  end if;
  return v_task_id;
end;
$function$;

-- 10. Grants
revoke all on function public.list_roles(text) from public, anon;
revoke all on function public.create_role(text, text, text, text, text[]) from public, anon;
revoke all on function public.update_role(text, uuid, text, text, text, text[]) from public, anon;
revoke all on function public.save_role(text, uuid, text, text) from public, anon;
revoke all on function public.delete_role(text, uuid) from public, anon;
revoke all on function public.set_role_pages(text, uuid, text[]) from public, anon;
revoke all on function public.get_tenant_role(uuid, uuid) from public, anon, authenticated;
revoke all on function public.list_organization_users_with_roles(uuid) from public, anon, authenticated;
revoke all on function public.apply_custom_roles_to_schema(text) from public, anon, authenticated;

grant execute on function public.list_roles(text),
                            public.create_role(text, text, text, text, text[]),
                            public.update_role(text, uuid, text, text, text, text[]),
                            public.save_role(text, uuid, text, text),
                            public.delete_role(text, uuid),
                            public.set_role_pages(text, uuid, text[]) to authenticated, service_role;

grant execute on function public.get_tenant_role(uuid, uuid),
                            public.list_organization_users_with_roles(uuid),
                            public.apply_custom_roles_to_schema(text) to service_role;

notify pgrst, 'reload schema';

-- 11. Room exchange: transfer the guest form, restore old room, and offer Clean / Ready
-- ============================================================================
-- Room Exchange: return old room to Ready by default, shift check-in form
-- status history link to new room, and add Clean / Ready choice RPC.
-- Idempotent migration: safe to run and re-run in Supabase SQL Editor.
-- ============================================================================

do $do$
declare
  s text;
  v_has_clean_status boolean;
begin
  for s in
    select o.schema_name
      from public.organizations o
     where o.schema_name like 'org\_%'
       and to_regclass(quote_ident(o.schema_name) || '.rooms') is not null
       and to_regclass(quote_ident(o.schema_name) || '.check_ins') is not null
  loop
    execute format($ddl$
      create table if not exists %1$I.room_exchanges (
        id                bigint generated always as identity primary key,
        check_in_id       uuid not null references %1$I.check_ins(id) on delete cascade,
        from_room_id      text not null references %1$I.rooms(room_id),
        to_room_id        text not null references %1$I.rooms(room_id),
        branch_id         text not null references %1$I.branches(branch_id),
        reason            text not null
          check (reason in ('guest_dislikes', 'noise', 'ac_issue', 'maintenance', 'upgrade', 'downgrade', 'other')),
        note              text,
        rate_difference   numeric(12,2) default 0,
        exchanged_by      uuid not null references public.profiles(id),
        exchanged_at      timestamptz not null default now(),
        clean_status      text not null default 'pending' check (clean_status in ('pending', 'ready', 'cleaning')),
        resolved_by       uuid references public.profiles(id) on delete set null,
        resolved_at       timestamptz
      );
      create index if not exists room_exchanges_check_in_idx on %1$I.room_exchanges (check_in_id);
      create index if not exists room_exchanges_from_room_idx on %1$I.room_exchanges (from_room_id);
      create index if not exists room_exchanges_to_room_idx on %1$I.room_exchanges (to_room_id);
    $ddl$, s);

    select exists (
      select 1
        from information_schema.columns
       where table_schema = s
         and table_name = 'room_exchanges'
         and column_name = 'clean_status'
    ) into v_has_clean_status;

    if not v_has_clean_status then
      execute format($ddl$
        alter table %1$I.room_exchanges
          add column clean_status text,
          add column if not exists resolved_by uuid references public.profiles(id) on delete set null,
          add column if not exists resolved_at timestamptz;

        -- Existing historical exchanges default to 'ready' (or 'cleaning' if room is still awaiting clean)
        update %1$I.room_exchanges re
           set clean_status = case
             when r.current_status in ('check_out', 'clean_start', 'clean_finished') then 'cleaning'
             else 'ready'
           end
          from %1$I.rooms r
         where r.room_id = re.from_room_id
           and r.branch_id = re.branch_id
           and re.clean_status is null;

        update %1$I.room_exchanges
           set clean_status = 'ready'
         where clean_status is null;

        alter table %1$I.room_exchanges
          alter column clean_status set default 'pending',
          alter column clean_status set not null;

        alter table %1$I.room_exchanges
          drop constraint if exists room_exchanges_clean_status_check;
        alter table %1$I.room_exchanges
          add constraint room_exchanges_clean_status_check
          check (clean_status in ('pending', 'ready', 'cleaning'));
      $ddl$, s);
    else
      execute format($ddl$
        alter table %1$I.room_exchanges
          add column if not exists resolved_by uuid references public.profiles(id) on delete set null,
          add column if not exists resolved_at timestamptz;
      $ddl$, s);
    end if;

    execute format($ddl$
      alter table %1$I.room_exchanges enable row level security;

      drop policy if exists room_exchanges_read on %1$I.room_exchanges;
      create policy room_exchanges_read on %1$I.room_exchanges for select to authenticated
        using (
          public.is_org_staff(%1$L)
          or public.has_any_page_access(array['bookings', 'room-tasks']::text[])
        );

      drop policy if exists room_exchanges_insert on %1$I.room_exchanges;
      create policy room_exchanges_insert on %1$I.room_exchanges for insert
        with check (false);

      grant select on %1$I.room_exchanges to authenticated;
    $ddl$, s);
  end loop;
end $do$;

-- Exchange a checked-in guest to a new Ready room:
-- 1. Shifts check_ins.room_id & status_history_id (with bill photo) to the new room (status -> check_in).
-- 2. Returns the old room back to 'ready' (no automatic cleaning assignment).
-- 3. Records room_exchanges with clean_status = 'pending' so admin can choose Ready vs Clean later.
create or replace function public.exchange_room(
  p_check_in_id uuid,
  p_new_room_id text,
  p_reason text,
  p_note text default null,
  p_rate_difference numeric(12,2) default 0
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_schema text;
  v_caller_id uuid := auth.uid();
  v_role public.user_role;
  v_org_id uuid;
  v_has_access boolean := false;
  v_check_in record;
  v_old_room_id text;
  v_old_branch_id text;
  v_new_room record;
  v_branch_id text;
  v_new_status_history_id bigint;
  v_exchange_id bigint;
  v_rate_diff numeric(12,2) := coalesce(p_rate_difference, 0);
begin
  if v_caller_id is null then
    return jsonb_build_object('success', false, 'error', 'Authentication required');
  end if;

  select profile.role, organization.schema_name, organization.id
    into v_role, v_schema, v_org_id
    from public.profiles profile
    join public.organizations organization on organization.id = profile.org_id
   where profile.id = v_caller_id
     and organization.is_active;

  if v_schema is null then
    return jsonb_build_object('success', false, 'error', 'Organization access is required');
  end if;

  if v_role in ('org_admin', 'admin') then
    v_has_access := true;
  elsif to_regprocedure('public.has_page_access(text)') is not null then
    v_has_access := public.has_page_access('bookings');
  end if;

  if not coalesce(v_has_access, false) then
    return jsonb_build_object('success', false, 'error', 'Bookings permission is required to exchange a room');
  end if;

  if p_reason is null or p_reason not in ('guest_dislikes', 'noise', 'ac_issue', 'maintenance', 'upgrade', 'downgrade', 'other') then
    return jsonb_build_object('success', false, 'error', 'Valid exchange reason is required');
  end if;

  execute format('select * from %I.check_ins where id = $1 for update', v_schema)
    into v_check_in
    using p_check_in_id;

  if v_check_in is null then
    return jsonb_build_object('success', false, 'error', 'Check-in not found');
  end if;

  if v_check_in.checked_out_at is not null then
    return jsonb_build_object('success', false, 'error', 'Cannot exchange room: guest already checked out');
  end if;

  v_old_room_id := v_check_in.room_id;

  if v_old_room_id = p_new_room_id then
    return jsonb_build_object('success', false, 'error', 'Guest is already in that room');
  end if;

  -- Lock old room and new room in deterministic order
  execute format('select branch_id from %I.rooms where room_id = $1 for update', v_schema)
    into v_old_branch_id
    using v_old_room_id;

  execute format('select room_id, branch_id, current_status from %I.rooms where room_id = $1 for update', v_schema)
    into v_new_room
    using p_new_room_id;

  if v_new_room is null then
    return jsonb_build_object('success', false, 'error', 'New room not found');
  end if;

  if v_new_room.current_status is distinct from 'ready' then
    return jsonb_build_object('success', false, 'error', 'New room must be Ready. Current status: ' || coalesce(v_new_room.current_status::text, 'none'));
  end if;

  v_branch_id := v_new_room.branch_id;

  -- 1. Create check_in status history row for the NEW room (carrying the guest's bill media)
  execute format(
    'insert into %1$I.room_status_history (room_id, status, status_time, created_by, media_id)
     values ($1, ''check_in'', now(), $2, $3)
     returning id',
    v_schema
  )
    into v_new_status_history_id
    using p_new_room_id, v_caller_id, v_check_in.bill_media_id;

  -- 2. Shift the check_in form record to the NEW room
  execute format(
    'update %1$I.check_ins
        set room_id = $1,
            status_history_id = $2
      where id = $3',
    v_schema
  )
    using p_new_room_id, v_new_status_history_id, p_check_in_id;

  -- 3. Resolve any previous pending exchange flag on the room the guest just moved into
  execute format(
    'update %1$I.room_exchanges
        set clean_status = ''ready'',
            resolved_by = coalesce(resolved_by, $2),
            resolved_at = coalesce(resolved_at, now())
      where to_room_id is not null
        and from_room_id = $1
        and clean_status = ''pending''',
    v_schema
  )
    using p_new_room_id, v_caller_id;

  -- 4. Return the OLD room status back to 'ready' (guest only moved; admin can choose Clean if needed)
  execute format(
    'insert into %1$I.room_status_history (room_id, status, status_time, created_by)
     values ($1, ''ready'', now(), $2)',
    v_schema
  )
    using v_old_room_id, v_caller_id;

  -- 5. Record the exchange with clean_status = 'pending'
  execute format(
    'insert into %1$I.room_exchanges
       (check_in_id, from_room_id, to_room_id, branch_id, reason, note, rate_difference, exchanged_by, clean_status)
     values ($1, $2, $3, $4, $5, $6, $7, $8, ''pending'')
     returning id',
    v_schema
  )
    into v_exchange_id
    using
      p_check_in_id,
      v_old_room_id,
      p_new_room_id,
      coalesce(v_old_branch_id, v_branch_id),
      p_reason,
      nullif(btrim(coalesce(p_note, '')), ''),
      v_rate_diff,
      v_caller_id;

  return jsonb_build_object(
    'success', true,
    'message', 'Room exchanged successfully',
    'exchange_id', v_exchange_id,
    'old_room', v_old_room_id,
    'new_room', p_new_room_id,
    'rate_difference', v_rate_diff
  );
end;
$$;

revoke all on function public.exchange_room(uuid, text, text, text, numeric) from public, anon, authenticated;
grant execute on function public.exchange_room(uuid, text, text, text, numeric) to authenticated;

-- Resolve an exchanged room as either 'ready' (keep/pull status back to Ready)
-- or 'clean' (mark as check_out and assign selected cleaning staff).
create or replace function public.resolve_exchanged_room(
  p_exchange_id bigint,
  p_action text,
  p_cleaner_id uuid default null
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_schema text;
  v_caller_id uuid := auth.uid();
  v_role public.user_role;
  v_has_access boolean := false;
  v_exchange record;
  v_room record;
  v_cleaner_valid boolean := false;
  v_assignment_id bigint;
  v_existing_task_id bigint;
  v_existing_assignment_id bigint;
  v_existing_cleaner_id uuid;
  v_has_task_run boolean := false;
  v_start_by time := localtime;
  v_finish_by time := (localtime + interval '3 hours')::time;
  v_remaining_tasks int;
begin
  if v_caller_id is null then
    return jsonb_build_object('success', false, 'error', 'Authentication required');
  end if;

  if p_action is null or p_action not in ('ready', 'clean') then
    return jsonb_build_object('success', false, 'error', 'Action must be ready or clean');
  end if;

  select profile.role, organization.schema_name
    into v_role, v_schema
    from public.profiles profile
    join public.organizations organization on organization.id = profile.org_id
   where profile.id = v_caller_id
     and organization.is_active;

  if v_schema is null then
    return jsonb_build_object('success', false, 'error', 'Organization access is required');
  end if;

  if v_role in ('org_admin', 'admin') then
    v_has_access := true;
  elsif to_regprocedure('public.has_any_page_access(text[])') is not null then
    v_has_access := public.has_any_page_access(array['room-tasks', 'bookings']::text[]);
  end if;

  if not coalesce(v_has_access, false) then
    return jsonb_build_object('success', false, 'error', 'Room management permission is required');
  end if;

  execute format('select * from %I.room_exchanges where id = $1 for update', v_schema)
    into v_exchange
    using p_exchange_id;

  if v_exchange is null then
    return jsonb_build_object('success', false, 'error', 'Room exchange record not found');
  end if;

  execute format('select room_id, branch_id, current_status from %I.rooms where room_id = $1 for update', v_schema)
    into v_room
    using v_exchange.from_room_id;

  if v_room is null then
    return jsonb_build_object('success', false, 'error', 'Exchanged room not found');
  end if;

  if v_room.current_status = 'check_in' then
    return jsonb_build_object('success', false, 'error', 'A guest is currently checked into this room');
  end if;

  if p_action = 'ready' then
    if v_room.current_status in ('clean_start', 'clean_finished') then
      return jsonb_build_object('success', false, 'error', 'Cleaning has already started for this room');
    end if;

    -- Pull status back to ready if it was marked check_out
    if v_room.current_status is distinct from 'ready' then
      execute format(
        'insert into %1$I.room_status_history (room_id, status, status_time, created_by)
         values ($1, ''ready'', now(), $2)',
        v_schema
      )
        using v_exchange.from_room_id, v_caller_id;

      -- Remove any unstarted today Room clean task for this room
      execute format(
        'select dt.id, dt.assignment_id
           from %1$I.daily_tasks dt
           join %1$I.daily_assignments a on a.id = dt.assignment_id
          where a.work_date = current_date
            and lower(btrim(dt.task_name)) = ''room clean''
            and dt.room_id = $1
            and dt.branch_id = $2
            and not exists (select 1 from %1$I.task_runs tr where tr.daily_task_id = dt.id)
          order by dt.id desc
          limit 1',
        v_schema
      )
        into v_existing_task_id, v_existing_assignment_id
        using v_exchange.from_room_id, v_room.branch_id;

      if v_existing_task_id is not null then
        execute format('delete from %1$I.daily_tasks where id = $1', v_schema)
          using v_existing_task_id;
        execute format('select count(*) from %1$I.daily_tasks where assignment_id = $1', v_schema)
          into v_remaining_tasks
          using v_existing_assignment_id;
        if coalesce(v_remaining_tasks, 0) = 0 then
          execute format('delete from %1$I.daily_assignments where id = $1', v_schema)
            using v_existing_assignment_id;
        end if;
      end if;
    end if;

    execute format(
      'update %1$I.room_exchanges
          set clean_status = ''ready'',
              resolved_by = $1,
              resolved_at = now()
        where id = $2',
      v_schema
    )
      using v_caller_id, p_exchange_id;

    return jsonb_build_object(
      'success', true,
      'action', 'ready',
      'room_id', v_exchange.from_room_id,
      'status', 'ready'
    );
  end if;

  -- p_action = 'clean': require cleaner, mark check_out, and assign Room clean task
  if p_cleaner_id is null then
    return jsonb_build_object('success', false, 'error', 'Please select a cleaning staff member');
  end if;

  if to_regclass(format('%I.role_pages', v_schema)) is not null then
    execute format(
      'select exists (
         select 1 from %1$I.members m
          where m.id = $1
            and m.is_active
            and (
              m.role = ''cleaner''
              or exists (
                select 1 from %1$I.role_pages rp
                 where rp.role_id = m.role_id and rp.page_key = ''cleaner-tasks''
              )
            )
       )',
      v_schema
    ) into v_cleaner_valid using p_cleaner_id;
  else
    execute format(
      'select exists (
         select 1 from %1$I.members m
          where m.id = $1 and m.is_active and m.role = ''cleaner''
       )',
      v_schema
    ) into v_cleaner_valid using p_cleaner_id;
  end if;

  if not coalesce(v_cleaner_valid, false) then
    return jsonb_build_object('success', false, 'error', 'Selected cleaning staff is not active in this organization');
  end if;

  if v_room.current_status is distinct from 'check_out' then
    execute format(
      'insert into %1$I.room_status_history (room_id, status, status_time, created_by)
       values ($1, ''check_out'', now(), $2)',
      v_schema
    )
      using v_exchange.from_room_id, v_caller_id;
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended(current_date::text || ':' || v_room.branch_id || ':' || v_exchange.from_room_id, 0)
  );

  execute format(
    'select a.id, a.cleaner_id, dt.id
       from %1$I.daily_assignments a
       join %1$I.daily_tasks dt on dt.assignment_id = a.id
      where a.work_date = current_date
        and lower(btrim(dt.task_name)) = ''room clean''
        and dt.branch_id = $1
        and dt.room_id = $2
      order by dt.id limit 1 for update of a, dt',
    v_schema
  )
    into v_existing_assignment_id, v_existing_cleaner_id, v_existing_task_id
    using v_room.branch_id, v_exchange.from_room_id;

  if v_existing_task_id is not null then
    execute format('select exists (select 1 from %1$I.task_runs where daily_task_id = $1)', v_schema)
      into v_has_task_run using v_existing_task_id;
    if v_has_task_run and v_existing_cleaner_id is distinct from p_cleaner_id then
      return jsonb_build_object('success', false, 'error', 'Room-clean task has already started and cannot be reassigned');
    end if;

    if v_existing_cleaner_id is distinct from p_cleaner_id then
      execute format('select count(*) = 1 from %1$I.daily_tasks where assignment_id = $1', v_schema)
        into v_cleaner_valid using v_existing_assignment_id;
      if v_cleaner_valid then
        execute format('update %1$I.daily_assignments set cleaner_id = $1 where id = $2', v_schema)
          using p_cleaner_id, v_existing_assignment_id;
      else
        execute format(
          'insert into %1$I.daily_assignments (work_date, cleaner_id, template_id)
           values (current_date, $1, null) returning id',
          v_schema
        ) into v_assignment_id using p_cleaner_id;
        execute format('update %1$I.daily_tasks set assignment_id = $1, start_by = $2, finish_by = $3 where id = $4', v_schema)
          using v_assignment_id, v_start_by, v_finish_by, v_existing_task_id;
      end if;
    end if;
  else
    execute format(
      'insert into %1$I.daily_assignments (work_date, cleaner_id, template_id)
       values (current_date, $1, null) returning id',
      v_schema
    ) into v_assignment_id using p_cleaner_id;

    execute format(
      'insert into %1$I.daily_tasks
         (assignment_id, task_name, start_by, finish_by, branch_id, room_id)
       values ($1, ''Room clean'', $2, $3, $4, $5)',
      v_schema
    ) using v_assignment_id, v_start_by, v_finish_by, v_room.branch_id, v_exchange.from_room_id;
  end if;

  execute format(
    'update %1$I.room_exchanges
        set clean_status = ''cleaning'',
            resolved_by = $1,
            resolved_at = now()
      where id = $2',
    v_schema
  )
    using v_caller_id, p_exchange_id;

  return jsonb_build_object(
    'success', true,
    'action', 'clean',
    'room_id', v_exchange.from_room_id,
    'status', 'check_out',
    'cleaner_id', p_cleaner_id
  );
end;
$$;

revoke all on function public.resolve_exchanged_room(bigint, text, uuid) from public, anon, authenticated;
grant execute on function public.resolve_exchanged_room(bigint, text, uuid) to authenticated;

notify pgrst, 'reload schema';

-- 12. Audited room status reset
-- Audited admin reset to a room's previous distinct status.
do $do$
declare
  s text;
begin
  for s in select schema_name from public.organizations where schema_name like 'org\_%'
  loop
    if to_regclass(quote_ident(s) || '.rooms') is null then continue; end if;
    execute format($ddl$
      create table if not exists %1$I.room_status_resets (
        id bigint generated always as identity primary key,
        room_id text not null references %1$I.rooms(room_id),
        from_status public.room_status not null,
        to_status public.room_status not null,
        reason text not null check (length(btrim(reason)) between 5 and 500),
        reset_by uuid references public.profiles(id) on delete set null,
        reset_at timestamptz not null default now()
      );
      alter table %1$I.room_status_resets enable row level security;
      drop policy if exists room_status_resets_read on %1$I.room_status_resets;
      create policy room_status_resets_read on %1$I.room_status_resets for select to authenticated
        using (public.is_org_staff(%1$L) or public.has_page_access('room-tasks'));
      grant select on %1$I.room_status_resets to authenticated;
    $ddl$, s);
  end loop;
end $do$;

drop function if exists public.reset_room_to_previous_status(text, text);

create or replace function public.reset_room_to_previous_status(
  p_room_id text,
  p_reason text,
  p_cleaner_id uuid default null
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_user_id uuid := auth.uid();
  v_schema text;
  v_role public.user_role;
  v_current public.room_status;
  v_previous public.room_status;
  v_branch_id text;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_deleted_booking_id uuid;
  v_started boolean := false;
  v_existing_task_id bigint;
  v_existing_assignment_id bigint;
begin
  if v_user_id is null then
    return jsonb_build_object('success', false, 'error', 'Authentication required');
  end if;
  if nullif(btrim(coalesce(p_room_id, '')), '') is null then
    return jsonb_build_object('success', false, 'error', 'Room is required');
  end if;
  if length(v_reason) < 5 or length(v_reason) > 500 then
    return jsonb_build_object('success', false, 'error', 'Reset reason must be 5 to 500 characters');
  end if;

  select p.role, o.schema_name into v_role, v_schema
    from public.profiles p
    join public.organizations o on o.id = p.org_id
   where p.id = v_user_id and o.is_active;

  if v_schema is null then
    return jsonb_build_object('success', false, 'error', 'Organization access is required');
  end if;
  if v_role not in ('org_admin', 'admin') and not public.has_page_access('room-tasks') then
    return jsonb_build_object('success', false, 'error', 'Room management permission is required');
  end if;

  execute format('select current_status, branch_id from %I.rooms where room_id = $1 for update', v_schema)
    into v_current, v_branch_id using p_room_id;
  if v_current is null then
    return jsonb_build_object('success', false, 'error', 'Room or current status not found');
  end if;

  v_previous := case v_current
    when 'ready' then 'clean_finished'::public.room_status
    when 'clean_finished' then 'clean_start'::public.room_status
    when 'clean_start' then 'check_out'::public.room_status
    when 'check_out' then 'check_in'::public.room_status
    when 'check_in' then 'ready'::public.room_status
    else null
  end;

  if v_previous is null then
    return jsonb_build_object('success', false, 'error', 'No previous status is available for this room');
  end if;

  if v_previous = 'check_out' then
    execute format($sql$
      select dt.id, dt.assignment_id,
             exists (select 1 from %1$I.task_runs tr where tr.daily_task_id = dt.id)
        from %1$I.daily_tasks dt
          left join %1$I.daily_task_field_values branch_field
            on branch_field.daily_task_id = dt.id and branch_field.field_name = '__branch__'
          left join %1$I.daily_task_field_values room_field
            on room_field.daily_task_id = dt.id and room_field.field_name = '__room__'
         where lower(btrim(dt.task_name)) = 'room clean'
           and coalesce(nullif(dt.branch_id, ''), branch_field.field_value) = $1
           and coalesce(nullif(dt.room_id, ''), room_field.field_value) = $2
         order by dt.id desc
         limit 1
         for update of dt
    $sql$, v_schema)
      into v_existing_task_id, v_existing_assignment_id, v_started
      using v_branch_id, p_room_id;

    if coalesce(v_started, false) then
      execute format('delete from %I.task_runs where daily_task_id = $1', v_schema)
        using v_existing_task_id;
    end if;

    if v_existing_task_id is not null then
      execute format('delete from %I.daily_tasks where id = $1', v_schema) using v_existing_task_id;
      execute format(
        'delete from %1$I.daily_assignments a
          where a.id = $1
            and not exists (select 1 from %1$I.daily_tasks dt where dt.assignment_id = a.id)',
        v_schema
      ) using v_existing_assignment_id;
    end if;
  end if;

  if v_current = 'clean_finished' and v_previous = 'clean_start' then
    execute format($sql$
      update %1$I.task_runs tr
         set state = 'in_progress', finished_at = null, finish_video_id = null
       where tr.id = (
         select tr2.id
           from %1$I.task_runs tr2
           join %1$I.daily_tasks dt on dt.id = tr2.daily_task_id
           left join %1$I.daily_task_field_values branch_field
             on branch_field.daily_task_id = dt.id and branch_field.field_name = '__branch__'
           left join %1$I.daily_task_field_values room_field
             on room_field.daily_task_id = dt.id and room_field.field_name = '__room__'
          where coalesce(nullif(tr2.branch_id, ''), nullif(dt.branch_id, ''), branch_field.field_value) = $1
            and coalesce(nullif(tr2.room_id, ''), nullif(dt.room_id, ''), room_field.field_value) = $2
          order by tr2.started_at desc, tr2.id desc
          limit 1
       )
    $sql$, v_schema) using v_branch_id, p_room_id;
  end if;

  -- Reversing an accidental check-in back to Ready must also remove the active
  -- booking. Dependent guest and exchange rows are removed by their FK cascades.
  if v_current = 'check_in' and v_previous = 'ready' then
    execute format(
      'delete from %1$I.check_ins
        where id = (
          select id from %1$I.check_ins
           where room_id = $1 and checked_out_at is null
           order by check_in_at desc limit 1
        )
        returning id',
      v_schema
    ) into v_deleted_booking_id using p_room_id;
  end if;

  execute format(
    'insert into %I.room_status_history (room_id, status, status_time, created_by)
     values ($1, $2, now(), $3)',
    v_schema
  ) using p_room_id, v_previous, v_user_id;

  if v_previous = 'check_out' and p_cleaner_id is not null then
    perform public.assign_room_clean_task(
      current_date, p_cleaner_id, v_branch_id, p_room_id,
      localtime::time, (localtime + interval '3 hours')::time
    );
  end if;

  execute format(
    'insert into %I.room_status_resets (room_id, from_status, to_status, reason, reset_by)
     values ($1, $2, $3, $4, $5)',
    v_schema
  ) using p_room_id, v_current, v_previous, v_reason, v_user_id;

  return jsonb_build_object(
    'success', true,
    'room_id', p_room_id,
    'from_status', v_current,
    'status', v_previous,
    'reason', v_reason,
    'deleted_booking_id', v_deleted_booking_id,
    'cleaner_id', case when v_previous = 'check_out' then p_cleaner_id else null end
  );
end;
$$;

revoke all on function public.reset_room_to_previous_status(text, text, uuid) from public, anon, authenticated;
grant execute on function public.reset_room_to_previous_status(text, text, uuid) to authenticated;
notify pgrst, 'reload schema';

-- 13. Require GPS for staff attendance
-- Require valid GPS coordinates for staff shift check-in and check-out.
do $do$
declare
  s text;
begin
  for s in select schema_name from public.organizations where schema_name like 'org\_%'
  loop
    if to_regclass(quote_ident(s) || '.staff_attendance') is null then continue; end if;
    execute format($ddl$
      create or replace function %1$I.require_attendance_location()
      returns trigger
      language plpgsql
      security definer
      set search_path = pg_catalog, public
      as $trigger$
      begin
        if tg_op = 'INSERT' and (new.check_in_lat is null or new.check_in_lng is null) then
          raise exception 'Enable location services before checking in.' using errcode = '22023';
        end if;
        if tg_op = 'UPDATE'
           and new.check_out_at is not null
           and old.check_out_at is null
           and (new.check_out_lat is null or new.check_out_lng is null) then
          raise exception 'Enable location services before checking out.' using errcode = '22023';
        end if;
        return new;
      end;
      $trigger$;

      drop trigger if exists trg_require_attendance_location on %1$I.staff_attendance;
      create trigger trg_require_attendance_location
        before insert or update on %1$I.staff_attendance
        for each row execute function %1$I.require_attendance_location();
    $ddl$, s);
  end loop;
end $do$;

notify pgrst, 'reload schema';

-- 15. Master existing/future organization feature provisioning
-- Master tenant feature installer. Safe for existing and future organizations.
create or replace function public.apply_current_org_features_to_schema(p_schema text)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if not exists (select 1 from public.organizations where schema_name = p_schema) then
    raise exception 'Unknown organization schema: %', p_schema;
  end if;

  execute format($ddl$
    create table if not exists %1$I.room_exchanges (
      id bigint generated always as identity primary key,
      check_in_id uuid not null references %1$I.check_ins(id) on delete cascade,
      from_room_id text not null references %1$I.rooms(room_id),
      to_room_id text not null references %1$I.rooms(room_id),
      branch_id text not null references %1$I.branches(branch_id),
      reason text not null check (reason in ('guest_dislikes','noise','ac_issue','maintenance','upgrade','downgrade','other')),
      note text,
      rate_difference numeric(12,2) default 0,
      exchanged_by uuid not null references public.profiles(id),
      exchanged_at timestamptz not null default now(),
      clean_status text not null default 'pending' check (clean_status in ('pending','ready','cleaning')),
      resolved_by uuid references public.profiles(id) on delete set null,
      resolved_at timestamptz
    );
    alter table %1$I.room_exchanges add column if not exists clean_status text;
    alter table %1$I.room_exchanges add column if not exists resolved_by uuid references public.profiles(id) on delete set null;
    alter table %1$I.room_exchanges add column if not exists resolved_at timestamptz;
    update %1$I.room_exchanges set clean_status = 'ready' where clean_status is null;
    alter table %1$I.room_exchanges alter column clean_status set default 'pending';
    alter table %1$I.room_exchanges alter column clean_status set not null;
    create index if not exists room_exchanges_check_in_idx on %1$I.room_exchanges(check_in_id);
    create index if not exists room_exchanges_from_room_idx on %1$I.room_exchanges(from_room_id);
    create index if not exists room_exchanges_to_room_idx on %1$I.room_exchanges(to_room_id);
    alter table %1$I.room_exchanges enable row level security;
    drop policy if exists room_exchanges_read on %1$I.room_exchanges;
    create policy room_exchanges_read on %1$I.room_exchanges for select to authenticated
      using (public.is_org_staff(%1$L) or public.has_any_page_access(array['bookings','room-tasks']::text[]));
    drop policy if exists room_exchanges_insert on %1$I.room_exchanges;
    create policy room_exchanges_insert on %1$I.room_exchanges for insert with check (false);
    grant select on %1$I.room_exchanges to authenticated;

    create table if not exists %1$I.room_status_resets (
      id bigint generated always as identity primary key,
      room_id text not null references %1$I.rooms(room_id),
      from_status public.room_status not null,
      to_status public.room_status not null,
      reason text not null check (length(btrim(reason)) between 5 and 500),
      reset_by uuid references public.profiles(id) on delete set null,
      reset_at timestamptz not null default now()
    );
    alter table %1$I.room_status_resets enable row level security;
    drop policy if exists room_status_resets_read on %1$I.room_status_resets;
    create policy room_status_resets_read on %1$I.room_status_resets for select to authenticated
      using (public.is_org_staff(%1$L) or public.has_page_access('room-tasks'));
    grant select on %1$I.room_status_resets to authenticated;

    create table if not exists %1$I.task_state_resets (
      id bigint generated always as identity primary key,
      daily_task_id bigint not null references %1$I.daily_tasks(id) on delete cascade,
      from_state text not null check (from_state in ('in_progress','completed')),
      to_state text not null check (to_state in ('not_started','in_progress')),
      reason text not null check (length(btrim(reason)) between 5 and 500),
      reset_by uuid references public.profiles(id) on delete set null,
      reset_at timestamptz not null default now()
    );
    alter table %1$I.task_state_resets enable row level security;
    drop policy if exists task_state_resets_read on %1$I.task_state_resets;
    create policy task_state_resets_read on %1$I.task_state_resets for select to authenticated
      using (reset_by = auth.uid() or public.is_org_staff(%1$L));
    grant select on %1$I.task_state_resets to authenticated;

    create or replace function %1$I.require_attendance_location()
    returns trigger language plpgsql security definer set search_path = pg_catalog, public
    as $trigger$
    begin
      if tg_op = 'INSERT' and (new.check_in_lat is null or new.check_in_lng is null) then
        raise exception 'Enable location services before checking in.' using errcode = '22023';
      end if;
      if tg_op = 'UPDATE' and new.check_out_at is not null and old.check_out_at is null
         and (new.check_out_lat is null or new.check_out_lng is null) then
        raise exception 'Enable location services before checking out.' using errcode = '22023';
      end if;
      return new;
    end;
    $trigger$;
    drop trigger if exists trg_require_attendance_location on %1$I.staff_attendance;
    create trigger trg_require_attendance_location before insert or update on %1$I.staff_attendance
      for each row execute function %1$I.require_attendance_location();
  $ddl$, p_schema);
end;
$$;

-- Bring every existing organization up to the current feature level without changing its data.
do $do$
declare s text;
begin
  for s in select schema_name from public.organizations where schema_name is not null
  loop
    perform public.apply_current_org_features_to_schema(s);
  end loop;
end $do$;

-- Extend the existing provisioning wrapper so future organizations receive everything automatically.
create or replace function public.provision_organization(p_name text, p_slug text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org_id uuid;
  v_tenant_schema text;
begin
  v_org_id := public.provision_organization_before_custom_roles(p_name, p_slug);
  select schema_name into v_tenant_schema from public.organizations where id = v_org_id;
  if v_tenant_schema is not null then
    if to_regprocedure('public.apply_page_access_policies_to_schema(text)') is not null then
      perform public.apply_page_access_policies_to_schema(v_tenant_schema);
    end if;
    perform public.apply_custom_roles_to_schema(v_tenant_schema);
    perform public.apply_current_org_features_to_schema(v_tenant_schema);
    perform public.refresh_exposed_schemas();
  end if;
  return v_org_id;
end;
$$;

revoke all on function public.apply_current_org_features_to_schema(text) from public, anon, authenticated;
grant execute on function public.apply_current_org_features_to_schema(text) to service_role;
revoke all on function public.provision_organization(text,text) from public, anon, authenticated;
grant execute on function public.provision_organization(text,text) to service_role;
notify pgrst, 'reload schema';
