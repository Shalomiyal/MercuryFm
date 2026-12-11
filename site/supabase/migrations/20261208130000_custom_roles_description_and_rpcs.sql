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
    'select current_status::text from %I.rooms
      where room_id = $1 and branch_id = $2 for update',
    v_schema
  ) into v_room_status using p_room_id, p_branch_id;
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
      where a.work_date = $1
        and lower(btrim(dt.task_name)) = ''room clean''
        and coalesce(nullif(dt.branch_id, ''''), branch_field.field_value) = $2
        and coalesce(nullif(dt.room_id, ''''), room_field.field_value) = $3
      order by dt.id limit 1 for update of a, dt',
    v_schema, v_schema, v_schema, v_schema
  ) into v_assignment_id, v_existing_cleaner_id, v_task_id
    using p_work_date, p_branch_id, p_room_id;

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
