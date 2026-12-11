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
