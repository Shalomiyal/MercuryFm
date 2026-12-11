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
