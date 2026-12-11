-- Shared types
create type public.user_role   as enum ('platform_admin','org_admin','admin','cleaner');
create type public.room_status as enum ('check_in','check_out','clean_start','clean_finished','ready');
create type public.task_state  as enum ('in_progress','completed');

create table public.organizations (
  id            uuid primary key default gen_random_uuid(),
  name          text not null unique,
  slug          text not null unique check (slug ~ '^[a-z0-9_]{2,30}$'),
  schema_name   text not null unique,
  is_active     boolean not null default true,
  rooms_locked  boolean not null default false,  -- true once rooms have been loaded at least once
  created_at    timestamptz not null default now()
);

-- Minimal auth map for every user. Only platform_admin and org_admin keep
-- their full details here; admin/cleaner details live in org_<slug>.members.
create table public.profiles (
  id        uuid primary key references auth.users(id) on delete cascade,
  org_id    uuid references public.organizations(id),
  role      public.user_role not null default 'cleaner',
  full_name text,
  nic       text,
  must_change_password boolean,
  check ((role = 'platform_admin' and org_id is null)
      or (role <> 'platform_admin' and org_id is not null)),
  check ((role in ('platform_admin','org_admin')
          and full_name is not null and must_change_password is not null)
      or  (role in ('admin','cleaner')
          and full_name is null and nic is null and must_change_password is null))
);

-- Helper functions (used by every RLS policy)
create function public.my_role() returns public.user_role
language sql stable security definer set search_path = public as $$
  select role from profiles where id = auth.uid() $$;

create function public.my_org_id() returns uuid
language sql stable security definer set search_path = public as $$
  select org_id from profiles where id = auth.uid() $$;

create function public.my_schema() returns text
language sql stable security definer set search_path = public as $$
  select o.schema_name from profiles p join organizations o on o.id = p.org_id
   where p.id = auth.uid() and o.is_active $$;

create function public.is_platform_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.my_role() = 'platform_admin', false) $$;

create function public.in_org(s text) returns boolean
language sql stable as $$ select public.my_schema() = s $$;

create function public.is_org_staff(s text) returns boolean   -- org_admin or admin of that org
language sql stable as $$
  select public.my_schema() = s and public.my_role() in ('org_admin','admin') $$;

-- Creates/backfills the tenant user table for one organization.
-- NIC is revoked from direct authenticated SELECT; org staff read it through
-- public.tenant_users() below.
create or replace function public.ensure_tenant_members(p_schema text, p_org_id uuid)
returns void
language plpgsql security definer set search_path = public as $fn$
begin
  execute format($t$
    create table if not exists %1$I.members (
      id uuid primary key references auth.users(id) on delete cascade,
      full_name text not null,
      nic text,
      phone text,
      role text not null check (role in ('admin','cleaner')),
      is_active boolean not null default true,
      must_change_password boolean not null default true,
      created_at timestamptz not null default now()
    );
    alter table %1$I.members enable row level security;

    drop policy if exists members_read on %1$I.members;
    create policy members_read on %1$I.members for select using (
      public.in_org(%1$L) and id = auth.uid()
    );

    drop policy if exists members_read_staff on %1$I.members;
    create policy members_read_staff on %1$I.members for select using (
      public.is_org_staff(%1$L)
    );

    drop policy if exists members_manage on %1$I.members;
    create policy members_manage on %1$I.members for all
      using (public.is_org_staff(%1$L))
      with check (public.is_org_staff(%1$L));

    revoke all on %1$I.members from authenticated;
    grant select (id, full_name, role, phone, is_active, must_change_password, created_at),
          insert (id, full_name, role, phone, is_active, must_change_password, created_at),
          update (full_name, role, phone, is_active, must_change_password)
      on %1$I.members to authenticated;
    grant delete on %1$I.members to authenticated;
  $t$, p_schema);

  -- One-time backfill from the old public.profiles details.
  execute format($t$
    insert into %1$I.members
      (id, full_name, nic, phone, role, is_active, must_change_password, created_at)
    select p.id, p.full_name, p.nic, null, p.role::text, true,
           coalesce(p.must_change_password, true), now()
      from public.profiles p
     where p.org_id = %2$L
       and p.role in ('admin','cleaner')
    on conflict (id) do nothing
  $t$, p_schema, p_org_id);
end $fn$;

-- Safe to call repeatedly: upgrades every existing organization.
create or replace function public.sync_tenant_members()
returns void
language plpgsql security definer set search_path = public as $fn$
declare tenant record;
begin
  for tenant in select id, schema_name from public.organizations loop
    perform public.ensure_tenant_members(tenant.schema_name, tenant.id);
  end loop;

  -- Backfilled users no longer need their details in the public map.
  update public.profiles
     set full_name = null, nic = null, must_change_password = null
   where role in ('admin','cleaner')
     and exists (select 1 from auth.users u where u.id = public.profiles.id);
end $fn$;

-- Own tenant details (no NIC) for the logged-in admin/cleaner.
create or replace function public.my_tenant_user()
returns table (
  id uuid, full_name text, phone text, role text,
  is_active boolean, must_change_password boolean
)
language plpgsql security definer set search_path = public as $fn$
declare s text;
begin
  s := public.my_schema();
  if s is null then return; end if;
  return query execute format(
    'select id, full_name, phone, role, is_active, must_change_password from %I.members where id = auth.uid()',
    s
  );
end $fn$;

-- Org staff list, including NIC. Non-staff get an exception.
create or replace function public.tenant_users(p_schema text)
returns table (
  id uuid, full_name text, nic text, phone text, role text,
  is_active boolean, must_change_password boolean, created_at timestamptz
)
language plpgsql security definer set search_path = public as $fn$
declare
  v_page_access boolean;
begin
  if not public.is_org_staff(p_schema) then
    raise exception 'Organization staff access required';
  end if;
  if to_regprocedure('public.has_page_access(text)') is not null then
    execute 'select public.has_page_access($1)'
      into v_page_access using 'staff-users';
    if not coalesce(v_page_access, false) then
      raise exception 'Organization staff access required' using errcode = '42501';
    end if;
  end if;
  return query execute format($q$
    select m.id, m.full_name, m.nic, m.phone, m.role,
           m.is_active, m.must_change_password, m.created_at
      from %1$I.members m
     union all
    select p.id, p.full_name, p.nic, null::text, p.role::text,
           true, p.must_change_password, now()
      from public.profiles p
      join public.organizations o on o.id = p.org_id
     where o.schema_name = %1$L and p.role = 'org_admin'
     order by 2
  $q$, p_schema);
end $fn$;

-- Keeps the public map and tenant user record in sync after first password change.
create or replace function public.mark_password_changed()
returns void
language plpgsql security definer set search_path = public as $fn$
declare s text;
begin
  select o.schema_name into s
    from public.profiles p
    join public.organizations o on o.id = p.org_id
   where p.id = auth.uid();

  update public.profiles
     set must_change_password = false
   where id = auth.uid();

  if s is not null then
    execute format('update %I.members set must_change_password = false where id = auth.uid()', s);
  end if;
end $fn$;

-- Service-side organization user list (no NIC) for login options.
create or replace function public.list_organization_users(p_org_id uuid)
returns table (id uuid, full_name text, role text, phone text)
language plpgsql security definer set search_path = public as $fn$
declare s text;
begin
  select o.schema_name into s from public.organizations o where o.id = p_org_id;
  if s is null then return; end if;
  return query execute format($q$
    select m.id, m.full_name, m.role, m.phone from %1$I.members m
     union all
    select p.id, p.full_name, p.role::text, null::text
      from public.profiles p
     where p.org_id = %2$L and p.role = 'org_admin'
     order by 2
  $q$, s, p_org_id);
end $fn$;

-- Inserts a tenant user row without granting service_role access to the
-- tenant schema. All three writes (auth user, public map, tenant row) are
-- rolled back by the API if any step fails.
create or replace function public.insert_tenant_user(
  p_org_id uuid, p_id uuid, p_full_name text, p_nic text,
  p_phone text, p_role text,
  p_must_change_password boolean default true
)
returns void
language plpgsql security definer set search_path = public as $fn$
declare s text;
begin
  if p_role not in ('admin','cleaner') then
    raise exception 'Tenant members must be admin or cleaner';
  end if;
  select o.schema_name into s from public.organizations o where o.id = p_org_id;
  if s is null then raise exception 'Organization not found'; end if;
  execute format($q$
    insert into %1$I.members
      (id, full_name, nic, phone, role, is_active, must_change_password)
    values ($1, $2, $3, $4, $5, true, $6)
  $q$, s) using p_id, p_full_name, p_nic, p_phone, p_role, p_must_change_password;
end $fn$;

-- Admin user management: role changes, NIC lookup for password resets, and
-- clearing the forced-password-change flag. All are service-role only.
create or replace function public.update_tenant_user_role(
  p_org_id uuid, p_user_id uuid, p_role text
)
returns void
language plpgsql security definer set search_path = public as $fn$
declare
  s text;
  updated_count integer;
begin
  if p_role not in ('admin','cleaner') then
    raise exception 'Role must be admin or cleaner';
  end if;
  select o.schema_name into s from public.organizations o where o.id = p_org_id;
  if s is null then raise exception 'Organization not found'; end if;
  execute format('update %I.members set role = $1 where id = $2', s)
    using p_role, p_user_id;
  get diagnostics updated_count = row_count;
  if updated_count = 0 then raise exception 'Tenant user not found'; end if;
end $fn$;

create or replace function public.get_tenant_user_nic(
  p_org_id uuid, p_user_id uuid
)
returns text
language plpgsql security definer set search_path = public as $fn$
declare
  s text;
  nic_value text;
begin
  select o.schema_name into s from public.organizations o where o.id = p_org_id;
  if s is null then raise exception 'Organization not found'; end if;
  execute format('select nic from %I.members where id = $1', s)
    into nic_value using p_user_id;
  return nic_value;
end $fn$;

create or replace function public.set_tenant_user_must_change_password(
  p_org_id uuid, p_user_id uuid, p_must_change_password boolean
)
returns void
language plpgsql security definer set search_path = public as $fn$
declare
  s text;
  updated_count integer;
begin
  select o.schema_name into s from public.organizations o where o.id = p_org_id;
  if s is null then raise exception 'Organization not found'; end if;
  execute format('update %I.members set must_change_password = $1 where id = $2', s)
    using p_must_change_password, p_user_id;
  get diagnostics updated_count = row_count;
  if updated_count = 0 then raise exception 'Tenant user not found'; end if;
end $fn$;

-- Room reads/writes go through public security-definer RPCs, so service_role
-- never needs privileges inside tenant schemas.
create or replace function public.list_organization_rooms(p_org_id uuid)
returns jsonb
language plpgsql security definer set search_path = public as $fn$
declare s text; result jsonb;
begin
  select o.schema_name into s from public.organizations o where o.id = p_org_id;
  if s is null then raise exception 'Organization not found'; end if;

  execute format($q$
    select jsonb_build_object(
      'roomsLocked', (select rooms_locked from public.organizations where id = %2$L),
      'branches', coalesce((
        select jsonb_agg(jsonb_build_object('branch_id', branch_id) order by branch_id)
          from %1$I.branches), '[]'::jsonb),
      'rooms', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'room_id', room_id,
                 'branch_id', branch_id,
                 'current_status', current_status
               ) order by branch_id, room_id)
          from %1$I.rooms), '[]'::jsonb)
    )
  $q$, s, p_org_id) into result;
  return result;
end $fn$;

create or replace function public.save_organization_rooms(p_org_id uuid, p_rooms jsonb)
returns integer
language plpgsql security definer set search_path = public as $fn$
declare
  s text;
  room_ids text[];
  branch_ids text[];
begin
  select o.schema_name into s from public.organizations o where o.id = p_org_id;
  if s is null then raise exception 'Organization not found'; end if;

  select array_agg(distinct value->>'room_id'),
         array_agg(distinct value->>'branch_id')
    into room_ids, branch_ids
    from jsonb_array_elements(p_rooms);
  room_ids := coalesce(room_ids, '{}');
  branch_ids := coalesce(branch_ids, '{}');

  execute format('delete from %1$I.rooms where room_id <> all($1::text[])', s)
    using room_ids;
  execute format('delete from %1$I.branches where branch_id <> all($1::text[])', s)
    using branch_ids;

  execute format(
    'insert into %1$I.branches (branch_id) select unnest($1::text[]) on conflict (branch_id) do nothing',
    s
  ) using branch_ids;

  execute format($q$
    insert into %1$I.rooms (room_id, branch_id)
    select value->>'room_id', value->>'branch_id'
      from jsonb_array_elements($1)
    on conflict (room_id) do update set branch_id = excluded.branch_id
  $q$, s) using p_rooms;

  update public.organizations set rooms_locked = true where id = p_org_id;
  return jsonb_array_length(p_rooms);
end $fn$;

alter table public.organizations enable row level security;
alter table public.profiles      enable row level security;

create policy "platform admin all orgs" on public.organizations for all
  using (public.is_platform_admin()) with check (public.is_platform_admin());
create policy "see own org" on public.organizations for select
  using (id = public.my_org_id());

create policy "platform admin all profiles" on public.profiles for all
  using (public.is_platform_admin()) with check (public.is_platform_admin());
create policy "read profiles in my org" on public.profiles for select
  using (id = auth.uid() or org_id = public.my_org_id());
create policy "update own password state" on public.profiles for update
  using (id = auth.uid() and public.my_role() in ('platform_admin','org_admin'))
  with check (id = auth.uid() and public.my_role() in ('platform_admin','org_admin'));

-- Tell the API which schemas to expose (keeps the list in sync)
create function public.refresh_exposed_schemas() returns void
language plpgsql security definer set search_path = public as $$
declare lst text;
begin
  select 'public,graphql_public' || coalesce(',' || string_agg(schema_name, ',' order by schema_name), '')
    into lst from organizations where is_active;
  execute format('alter role authenticator set pgrst.db_schemas = %L', lst);
  notify pgrst, 'reload config';
  notify pgrst, 'reload schema';
end $$;

-- PROVISIONING: creates the whole table package for one organization
create function public.provision_organization(p_name text, p_slug text)
returns uuid language plpgsql security definer set search_path = public as $fn$
declare
  s   text := 'org_' || p_slug;
  oid uuid;
begin
  if p_slug !~ '^[a-z0-9_]{2,30}$' then
    raise exception 'Slug must be 2-30 chars: a-z, 0-9, underscore';
  end if;

  insert into organizations (name, slug, schema_name)
  values (p_name, p_slug, s) returning id into oid;

  execute format('create schema %I', s);

  execute format($t$
    -- Tenant user details are stored here, never in the public map for
    -- admin/cleaner accounts.
    create table %1$I.members (
      id uuid primary key references auth.users(id) on delete cascade,
      full_name text not null,
      nic text,
      phone text,
      role text not null check (role in ('admin','cleaner')),
      is_active boolean not null default true,
      must_change_password boolean not null default true,
      created_at timestamptz not null default now()
    );

    create table %1$I.branches (branch_id text primary key);

    create table %1$I.rooms (
      room_id        text primary key,
      branch_id      text not null references %1$I.branches(branch_id),
      current_status public.room_status,
      status_time    timestamptz,
      updated_at     timestamptz default now()
    );

    create table %1$I.room_status_history (
      id          bigint generated always as identity primary key,
      room_id     text not null references %1$I.rooms(room_id),
      status      public.room_status not null,
      status_time timestamptz not null,
      created_at  timestamptz not null default now(),
      created_by  uuid references public.profiles(id) on delete set null,
      media_id    uuid
    );
    create index on %1$I.room_status_history (room_id, created_at desc);

    create function %1$I.sync_room_status() returns trigger
    language plpgsql security definer as $b$
    begin
      update %1$I.rooms
         set current_status = new.status, status_time = new.status_time, updated_at = now()
       where room_id = new.room_id;
      return new;
    end $b$;
    create trigger trg_sync_room_status after insert on %1$I.room_status_history
      for each row execute function %1$I.sync_room_status();

    create table %1$I.task_templates (
      id bigint generated always as identity primary key,
      name text not null unique, description text,
      created_at timestamptz not null default now()
    );
    create table %1$I.template_tasks (
      id bigint generated always as identity primary key,
      template_id bigint not null references %1$I.task_templates(id) on delete cascade,
      task_name text not null,
      start_by time,
      finish_by time not null,
      sort_order int not null default 0
    );
    create table %1$I.task_fields (
      id bigint generated always as identity primary key,
      task_id bigint not null references %1$I.template_tasks(id) on delete cascade,
      field_name text not null,
      default_value text,
      sort_order int not null default 0,
      unique (task_id, field_name)
    );
    create table %1$I.daily_assignments (
      id bigint generated always as identity primary key,
      work_date date not null,
      template_id bigint references %1$I.task_templates(id) on delete set null,
      cleaner_id uuid not null references %1$I.members(id),
      unique (work_date, cleaner_id, template_id)
    );
    create table %1$I.daily_tasks (
      id bigint generated always as identity primary key,
      assignment_id bigint not null references %1$I.daily_assignments(id) on delete cascade,
      task_name text not null,
      start_by time,
      finish_by time not null,
      template_task_id bigint references %1$I.template_tasks(id) on delete set null,
      branch_id text,
      room_id text
    );
    create table %1$I.daily_task_field_values (
      id bigint generated always as identity primary key,
      daily_task_id bigint not null references %1$I.daily_tasks(id) on delete cascade,
      field_name text not null,
      field_value text,
      sort_order int not null default 0,
      unique (daily_task_id, field_name)
    );

    create function %1$I.load_template_tasks(p_assignment bigint) returns void
    language plpgsql security definer set search_path = %1$I, public as $b$
    declare
      v_template bigint;
      v_page_access boolean;
    begin
      if not public.is_org_staff(%1$L) then
        return;
      end if;
      if to_regprocedure('public.has_page_access(text)') is not null then
        execute 'select public.has_page_access($1)'
          into v_page_access using 'task-management';
        if not coalesce(v_page_access, false) then
          raise exception 'Permission denied.' using errcode = '42501';
        end if;
      end if;

      select a.template_id into v_template
        from %1$I.daily_assignments a
       where a.id = p_assignment;

      if v_template is null then
        return;
      end if;

      insert into %1$I.daily_tasks
        (assignment_id, task_name, start_by, finish_by, template_task_id)
      select a.id, t.task_name, t.start_by, t.finish_by, t.id
        from %1$I.daily_assignments a
        join %1$I.template_tasks t on t.template_id = a.template_id
       where a.id = p_assignment
       order by t.sort_order;

      insert into %1$I.daily_task_field_values
        (daily_task_id, field_name, field_value, sort_order)
      select dt.id, f.field_name, coalesce(f.default_value, ''), f.sort_order
        from %1$I.daily_tasks dt
        join %1$I.task_fields f on f.task_id = dt.template_task_id
       where dt.assignment_id = p_assignment
         and not exists (
           select 1
             from %1$I.daily_task_field_values v
            where v.daily_task_id = dt.id
              and v.field_name = f.field_name
         );
    end $b$;

    -- Photos and videos stored in Supabase Storage (or legacy database chunks)
    create table %1$I.media (
      id               uuid primary key default gen_random_uuid(),
      kind             text not null check (kind in ('photo','video','signature')),
      mime_type        text not null,
      size_bytes       int  not null,
      chunk_count      int  default 0,
      bucket           text default 'work-media',
      storage_path     text,
      thumb_path       text,
      duration_seconds numeric,
      width            int,
      height           int,
      complete         boolean not null default false,
      created_by       uuid references %1$I.members(id),
      created_at       timestamptz not null default now(),
      constraint media_storage_or_chunks_check check (storage_path is not null or chunk_count > 0)
    );
    create table %1$I.media_chunks (
      media_id    uuid not null references %1$I.media(id) on delete cascade,
      chunk_index int  not null,
      data        bytea not null,
      primary key (media_id, chunk_index)
    );

    alter table %1$I.room_status_history
      add constraint room_status_history_media_id_fkey
      foreign key (media_id) references %1$I.media(id) on delete set null;

    create table %1$I.check_in_registration_counters (
      check_in_date date primary key,
      last_number integer not null check (last_number > 0)
    );

    create table %1$I.check_ins (
      id uuid primary key default gen_random_uuid(),
      submission_id uuid not null unique,
      room_id text not null references %1$I.rooms(room_id),
      status_history_id bigint not null unique references %1$I.room_status_history(id),
      registration_no text not null unique,
      guest_name text not null,
      id_number text not null,
      phone text not null,
      address text,
      emergency_contact text,
      car_reg text,
      visit_reason text check (visit_reason in ('business', 'holiday', 'other')),
      check_in_at timestamptz not null,
      check_out_at timestamptz not null,
      amount numeric(12,2) not null check (amount >= 0),
      currency text not null default 'LKR',
      payment_status text not null default 'pending'
        check (payment_status in (
          'paid', 'partial', 'pending', 'cash', 'online_payment',
          'card_payment', 'bank_transfer', 'other'
        )),
      terms_accepted boolean not null check (terms_accepted),
      terms_version text not null,
      additional_terms text,
      bill_media_id uuid not null references %1$I.media(id),
      id_media_id uuid references %1$I.media(id),
      signature_media_id uuid not null references %1$I.media(id),
      checked_out_at timestamptz,
      check_out_media_id uuid references %1$I.media(id) on delete set null,
      checked_out_by uuid references public.profiles(id) on delete set null,
      created_by uuid references public.profiles(id) on delete set null,
      check_in_confirmed_by uuid references public.profiles(id) on delete set null,
      created_at timestamptz not null default now(),
      check (check_out_at > check_in_at),
      check (checked_out_at is null or checked_out_at >= check_in_at)
    );
    create index check_ins_room_created_at_idx
      on %1$I.check_ins (room_id, created_at desc);

    create table %1$I.check_in_guests (
      id uuid primary key default gen_random_uuid(),
      check_in_id uuid not null references %1$I.check_ins(id) on delete cascade,
      name text not null,
      id_number text,
      sort_order integer not null default 0 check (sort_order >= 0),
      unique (check_in_id, sort_order)
    );
    create index check_in_guests_check_in_idx
      on %1$I.check_in_guests (check_in_id, sort_order);

    create function %1$I.link_room_checkout_to_check_in()
    returns trigger
    language plpgsql
    security definer
    set search_path = pg_catalog, public
    as $b$
    begin
      if new.status = 'check_out' then
        update %1$I.check_ins ci
           set checked_out_at = new.status_time,
               check_out_media_id = new.media_id,
               checked_out_by = new.created_by
         where ci.id = (
           select open_check_in.id
             from %1$I.check_ins open_check_in
            where open_check_in.room_id = new.room_id
              and open_check_in.checked_out_at is null
              and open_check_in.check_in_at <= new.status_time
            order by open_check_in.check_in_at desc, open_check_in.created_at desc
            limit 1
         );
      end if;
      return new;
    end
    $b$;
    create trigger trg_link_room_checkout_to_check_in
      after insert on %1$I.room_status_history
      for each row execute function %1$I.link_room_checkout_to_check_in();

    create table %1$I.task_runs (
      id             bigint generated always as identity primary key,
      daily_task_id  bigint not null references %1$I.daily_tasks(id) on delete cascade,
      run_date       date not null default current_date,
      cleaner_id     uuid not null references %1$I.members(id),
      branch_id      text,
      room_id        text,
      started_at     timestamptz,
      start_photo_id uuid references %1$I.media(id),
      finished_at    timestamptz,
      finish_video_id uuid references %1$I.media(id),
      state          public.task_state not null default 'in_progress',
      unique (daily_task_id)
    );
    create index task_runs_run_date_cleaner_idx on %1$I.task_runs (run_date, cleaner_id);
    create index task_runs_started_at_idx on %1$I.task_runs (started_at desc);

    -- RLS
    alter table %1$I.members               enable row level security;
    alter table %1$I.branches            enable row level security;
    alter table %1$I.rooms               enable row level security;
    alter table %1$I.room_status_history enable row level security;
    alter table %1$I.task_templates      enable row level security;
    alter table %1$I.template_tasks      enable row level security;
    alter table %1$I.task_fields         enable row level security;
    alter table %1$I.daily_assignments   enable row level security;
    alter table %1$I.daily_tasks         enable row level security;
    alter table %1$I.daily_task_field_values enable row level security;
    alter table %1$I.task_runs           enable row level security;
    alter table %1$I.media               enable row level security;
    alter table %1$I.media_chunks        enable row level security;
    alter table %1$I.check_in_registration_counters enable row level security;
    alter table %1$I.check_ins enable row level security;
    alter table %1$I.check_in_guests enable row level security;

    -- member policies are installed by ensure_tenant_members() below.
    create policy read_branches on %1$I.branches for select using (public.in_org(%1$L));
    create policy read_rooms    on %1$I.rooms    for select using (public.in_org(%1$L));

    create policy hist_read  on %1$I.room_status_history for select using (public.is_org_staff(%1$L));
    create policy hist_write on %1$I.room_status_history for insert with check (public.is_org_staff(%1$L));

    create policy tpl_all   on %1$I.task_templates    for all using (public.is_org_staff(%1$L)) with check (public.is_org_staff(%1$L));
    create policy tpt_all   on %1$I.template_tasks    for all using (public.is_org_staff(%1$L)) with check (public.is_org_staff(%1$L));
    create policy tf_all    on %1$I.task_fields       for all using (public.is_org_staff(%1$L)) with check (public.is_org_staff(%1$L));
    create policy asg_all   on %1$I.daily_assignments for all using (public.is_org_staff(%1$L)) with check (public.is_org_staff(%1$L));
    create policy dt_all    on %1$I.daily_tasks       for all using (public.is_org_staff(%1$L)) with check (public.is_org_staff(%1$L));
    create policy dtfv_staff on %1$I.daily_task_field_values for all using (public.is_org_staff(%1$L)) with check (public.is_org_staff(%1$L));
    create policy asg_own   on %1$I.daily_assignments for select using (public.in_org(%1$L) and cleaner_id = auth.uid());
    create policy dt_own    on %1$I.daily_tasks for select using (
      public.in_org(%1$L) and exists (select 1 from %1$I.daily_assignments a
        where a.id = assignment_id and a.cleaner_id = auth.uid()));
    create policy dtfv_own_select on %1$I.daily_task_field_values for select using (
      public.in_org(%1$L) and exists (
        select 1 from %1$I.daily_tasks dt
        join %1$I.daily_assignments a on a.id = dt.assignment_id
        where dt.id = daily_task_id and a.cleaner_id = auth.uid()
      ));
    create policy dtfv_own_update on %1$I.daily_task_field_values for update
      using (
        public.in_org(%1$L) and exists (
          select 1 from %1$I.daily_tasks dt
          join %1$I.daily_assignments a on a.id = dt.assignment_id
          where dt.id = daily_task_id and a.cleaner_id = auth.uid()
        ))
      with check (
        public.in_org(%1$L) and exists (
          select 1 from %1$I.daily_tasks dt
          join %1$I.daily_assignments a on a.id = dt.assignment_id
          where dt.id = daily_task_id and a.cleaner_id = auth.uid()
        ));

    create policy runs_staff on %1$I.task_runs for select using (public.is_org_staff(%1$L));
    create policy runs_own   on %1$I.task_runs for all
      using (public.in_org(%1$L) and cleaner_id = auth.uid())
      with check (public.in_org(%1$L) and cleaner_id = auth.uid());

    create policy media_staff on %1$I.media for select using (public.is_org_staff(%1$L));
    create policy media_own   on %1$I.media for select using (public.in_org(%1$L) and created_by = auth.uid());
    create policy media_insert_own on %1$I.media for insert
      with check (
        (public.in_org(%1$L) and created_by = auth.uid())
        or (public.is_org_staff(%1$L) and created_by is null)
      );

    create policy check_ins_admin_select on %1$I.check_ins for select
      using (public.is_org_staff(%1$L));
    create policy check_ins_admin_insert on %1$I.check_ins for insert
      with check (public.is_org_staff(%1$L));
    create policy check_in_guests_admin_select on %1$I.check_in_guests for select
      using (public.is_org_staff(%1$L));
    create policy check_in_guests_admin_insert on %1$I.check_in_guests for insert
      with check (public.is_org_staff(%1$L));

    -- Grants: authenticated only. service_role is deliberately not granted
    -- anything inside tenant schemas; room access uses public RPCs instead.
    grant usage on schema %1$I to authenticated;
    grant select, insert, update, delete on all tables in schema %1$I to authenticated;
    -- NIC must never be directly readable by authenticated clients.
    revoke select on %1$I.members from authenticated;
    grant select (id, full_name, role, phone, is_active, must_change_password, created_at) on %1$I.members to authenticated;
    grant usage, select on all sequences in schema %1$I to authenticated;
    revoke all on %1$I.media_chunks from authenticated;  -- blobs only through the server API
    revoke all on %1$I.check_in_registration_counters from authenticated;
    revoke insert on %1$I.check_ins, %1$I.check_in_guests from authenticated;
    -- Tenant tables are never accessed directly by service_role.
    revoke all on all tables in schema %1$I from service_role;
    revoke all on all sequences in schema %1$I from service_role;
    revoke usage on schema %1$I from service_role;
  $t$, s);

  perform public.ensure_tenant_members(s, oid);
  perform public.apply_work_media_to_schema(s);
  if to_regprocedure('public.apply_page_access_policies_to_schema(text)') is not null then
    perform public.apply_page_access_policies_to_schema(s);
  end if;
  if to_regprocedure('public.apply_custom_roles_to_schema(text)') is not null then
    perform public.apply_custom_roles_to_schema(s);
  end if;
  perform public.refresh_exposed_schemas();
  return oid;
end $fn$;

-- Only the intended roles may call these functions.
revoke all on function public.provision_organization(text,text)        from public, anon, authenticated;
grant execute on function public.provision_organization(text,text)      to service_role;
revoke all on function public.refresh_exposed_schemas()                 from public, anon, authenticated;
revoke all on function public.ensure_tenant_members(text,uuid)            from public, anon, authenticated;
revoke all on function public.sync_tenant_members()                       from public, anon, authenticated;
revoke all on function public.list_organization_users(uuid)                    from public, anon, authenticated;
revoke all on function public.insert_tenant_user(uuid,uuid,text,text,text,text,boolean) from public, anon, authenticated;
revoke all on function public.update_tenant_user_role(uuid,uuid,text)   from public, anon, authenticated;
revoke all on function public.get_tenant_user_nic(uuid,uuid)            from public, anon, authenticated;
revoke all on function public.set_tenant_user_must_change_password(uuid,uuid,boolean) from public, anon, authenticated;
revoke all on function public.list_organization_rooms(uuid)             from public, anon, authenticated;
revoke all on function public.save_organization_rooms(uuid,jsonb)       from public, anon, authenticated;
revoke all on function public.tenant_users(text)                        from public, anon;
revoke all on function public.my_tenant_user()                          from public, anon;
revoke all on function public.mark_password_changed()                   from public, anon;

grant execute on function public.list_organization_users(uuid),
                           public.insert_tenant_user(uuid,uuid,text,text,text,text,boolean),
                           public.update_tenant_user_role(uuid,uuid,text),
                           public.get_tenant_user_nic(uuid,uuid),
                           public.set_tenant_user_must_change_password(uuid,uuid,boolean),
                           public.list_organization_rooms(uuid),
                           public.save_organization_rooms(uuid,jsonb) to service_role;
grant execute on function public.tenant_users(text),
                           public.my_tenant_user(),
                           public.mark_password_changed() to authenticated;

grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on public.organizations to service_role;
grant select on public.organizations, public.profiles to authenticated;

create or replace function public.check_in_room(
  p_actor_id uuid,
  p_submission_id uuid,
  p_room_id text,
  p_guest_name text,
  p_id_number text,
  p_phone text,
  p_address text,
  p_emergency_contact text,
  p_car_reg text,
  p_visit_reason text,
  p_check_in_at timestamptz,
  p_check_out_at timestamptz,
  p_amount numeric,
  p_currency text,
  p_payment_status text,
  p_terms_accepted boolean,
  p_terms_version text,
  p_bill_media_id uuid,
  p_id_media_id uuid,
  p_signature_media_id uuid,
  p_extra_guests jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_role public.user_role;
  v_schema text;
  v_admin_active boolean;
  v_existing_id uuid;
  v_existing_registration text;
  v_existing_status_id bigint;
  v_existing_actor uuid;
  v_current_status text;
  v_media_valid boolean;
  v_currency text;
  v_extra_guests jsonb := coalesce(p_extra_guests, '[]'::jsonb);
  v_guest jsonb;
  v_guest_name text;
  v_guest_id_number text;
  v_guest_order integer := 0;
  v_registration_date date;
  v_last_number integer;
  v_registration_no text;
  v_status_history_id bigint;
  v_check_in_id uuid;
begin
  if p_actor_id is null or p_submission_id is null then
    raise exception 'A verified user and submission ID are required.';
  end if;

  select profile.role, organization.schema_name
    into v_role, v_schema
    from public.profiles profile
    join public.organizations organization on organization.id = profile.org_id
   where profile.id = p_actor_id
     and profile.role in ('org_admin', 'admin')
     and organization.is_active;
  if v_schema is null then
    raise exception 'Only active organization admins can check in a room.';
  end if;

  if v_role = 'admin' then
    execute format(
      'select exists (select 1 from %I.members where id = $1 and role = ''admin'' and is_active)',
      v_schema
    ) into v_admin_active using p_actor_id;
    if not coalesce(v_admin_active, false) then
      raise exception 'The organization admin account is inactive.';
    end if;
  end if;

  if p_room_id is null or length(btrim(p_room_id)) = 0 then
    raise exception 'Room ID is required.';
  end if;
  if p_guest_name is null or length(btrim(p_guest_name)) not between 1 and 150 then
    raise exception 'Guest name is required and must be at most 150 characters.';
  end if;
  if p_id_number is null or length(btrim(p_id_number)) not between 1 and 40 then
    raise exception 'NIC or passport number is required and must be at most 40 characters.';
  end if;
  if p_phone is null or length(btrim(p_phone)) not between 1 and 20 then
    raise exception 'Phone number is required and must be at most 20 characters.';
  end if;
  if p_address is not null and length(p_address) > 500 then
    raise exception 'Address must be at most 500 characters.';
  end if;
  if p_emergency_contact is not null and length(p_emergency_contact) > 150 then
    raise exception 'Emergency contact must be at most 150 characters.';
  end if;
  if p_car_reg is not null and length(p_car_reg) > 32 then
    raise exception 'Vehicle registration must be at most 32 characters.';
  end if;
  if p_visit_reason is not null and p_visit_reason not in ('business', 'holiday', 'other') then
    raise exception 'Invalid visit reason.';
  end if;
  if p_check_in_at is null or p_check_out_at is null or p_check_out_at <= p_check_in_at then
    raise exception 'Check-out must be later than check-in.';
  end if;
  if p_amount is null or p_amount < 0 then
    raise exception 'Amount must be zero or greater.';
  end if;
  if p_payment_status is null or p_payment_status not in ('paid', 'partial', 'pending') then
    raise exception 'Invalid payment status.';
  end if;
  if p_terms_accepted is distinct from true then
    raise exception 'Terms must be accepted.';
  end if;
  if p_terms_version is null or length(btrim(p_terms_version)) not between 1 and 100 then
    raise exception 'Terms version is required.';
  end if;
  if p_bill_media_id is null or p_signature_media_id is null then
    raise exception 'The Bill photo and customer signature are required.';
  end if;
  if jsonb_typeof(v_extra_guests) is distinct from 'array' then
    raise exception 'Additional guests must be an array.';
  end if;
  if jsonb_array_length(v_extra_guests) > 6 then
    raise exception 'At most six additional guests may be registered.';
  end if;

  v_currency := upper(btrim(coalesce(p_currency, 'LKR')));
  if v_currency !~ '^[A-Z]{3}$' then
    raise exception 'Currency must be a three-letter code.';
  end if;

  for v_guest in select value from jsonb_array_elements(v_extra_guests)
  loop
    if jsonb_typeof(v_guest) is distinct from 'object' then
      raise exception 'Each additional guest must be an object.';
    end if;
    v_guest_name := btrim(coalesce(v_guest ->> 'name', ''));
    v_guest_id_number := nullif(btrim(coalesce(v_guest ->> 'id_number', '')), '');
    if length(v_guest_name) not between 1 and 150 then
      raise exception 'Additional guest names are required and must be at most 150 characters.';
    end if;
    if v_guest_id_number is not null and length(v_guest_id_number) > 40 then
      raise exception 'Additional guest ID numbers must be at most 40 characters.';
    end if;
  end loop;

  perform pg_advisory_xact_lock(hashtextextended(p_submission_id::text, 0));
  execute format(
    'select id, registration_no, status_history_id, created_by from %I.check_ins where submission_id = $1',
    v_schema
  ) into v_existing_id, v_existing_registration, v_existing_status_id, v_existing_actor
    using p_submission_id;
  if v_existing_id is not null then
    if v_existing_actor is distinct from p_actor_id then
      raise exception 'Submission ID is already in use.';
    end if;
    return jsonb_build_object(
      'checkInId', v_existing_id,
      'registrationNo', v_existing_registration,
      'statusHistoryId', v_existing_status_id
    );
  end if;

  execute format(
    'select exists (select 1 from %I.media where id = $1 and kind = ''photo'' and complete)',
    v_schema
  ) into v_media_valid using p_bill_media_id;
  if not coalesce(v_media_valid, false) then
    raise exception 'The Bill photo is not available in this organization.';
  end if;
  if p_id_media_id is not null then
    execute format(
      'select exists (select 1 from %I.media where id = $1 and kind = ''photo'' and complete)',
      v_schema
    ) into v_media_valid using p_id_media_id;
    if not coalesce(v_media_valid, false) then
      raise exception 'The guest ID photo is not available in this organization.';
    end if;
  end if;
  execute format(
    'select exists (select 1 from %I.media where id = $1 and kind = ''signature'' and complete)',
    v_schema
  ) into v_media_valid using p_signature_media_id;
  if not coalesce(v_media_valid, false) then
    raise exception 'The customer signature is not available in this organization.';
  end if;

  execute format(
    'select current_status::text from %I.rooms where room_id = $1 for update',
    v_schema
  ) into v_current_status using p_room_id;
  if v_current_status is distinct from 'ready' then
    raise exception 'Room must be Ready before check-in.';
  end if;

  v_registration_date := (p_check_in_at at time zone 'Asia/Colombo')::date;
  execute format($query$
    insert into %1$I.check_in_registration_counters as counter (check_in_date, last_number)
    values ($1, 1)
    on conflict (check_in_date)
    do update set last_number = counter.last_number + 1
    returning last_number
  $query$, v_schema) into v_last_number using v_registration_date;
  if v_last_number > 9999 then
    raise exception 'Registration number limit reached for this date.';
  end if;
  v_registration_no := 'MFM-' || to_char(v_registration_date, 'YYYYMMDD') || '-' ||
    lpad(v_last_number::text, 4, '0');

  execute format($query$
    insert into %1$I.room_status_history
      (room_id, status, status_time, created_by, media_id)
    values ($1, 'check_in', $2, $3, $4)
    returning id
  $query$, v_schema) into v_status_history_id
    using p_room_id, p_check_in_at, p_actor_id, p_bill_media_id;

  execute format($query$
    insert into %1$I.check_ins (
      submission_id, room_id, status_history_id, registration_no,
      guest_name, id_number, phone, address, emergency_contact, car_reg,
      visit_reason, check_in_at, check_out_at, amount, currency, payment_status,
      terms_accepted, terms_version, bill_media_id, id_media_id,
      signature_media_id, created_by
    )
    values (
      $1, $2, $3, $4,
      btrim($5), btrim($6), btrim($7), nullif(btrim($8), ''),
      nullif(btrim($9), ''), nullif(btrim($10), ''), $11, $12, $13, $14, $15,
      $16, true, btrim($17), $18, $19, $20, $21
    )
    returning id
  $query$, v_schema) into v_check_in_id
    using p_submission_id, p_room_id, v_status_history_id, v_registration_no,
      p_guest_name, p_id_number, p_phone, p_address, p_emergency_contact,
      p_car_reg, p_visit_reason, p_check_in_at, p_check_out_at, p_amount,
      v_currency, p_payment_status, p_terms_version, p_bill_media_id,
      p_id_media_id, p_signature_media_id, p_actor_id;

  for v_guest in select value from jsonb_array_elements(v_extra_guests)
  loop
    v_guest_order := v_guest_order + 1;
    execute format(
      'insert into %I.check_in_guests (check_in_id, name, id_number, sort_order) values ($1, $2, $3, $4)',
      v_schema
    ) using v_check_in_id, btrim(v_guest ->> 'name'),
      nullif(btrim(coalesce(v_guest ->> 'id_number', '')), ''), v_guest_order;
  end loop;

  return jsonb_build_object(
    'checkInId', v_check_in_id,
    'registrationNo', v_registration_no,
    'statusHistoryId', v_status_history_id
  );
end;
$function$;

revoke all on function public.check_in_room(
  uuid, uuid, text, text, text, text, text, text, text, text,
  timestamptz, timestamptz, numeric, text, text, boolean, text,
  uuid, uuid, uuid, jsonb
) from public, anon, authenticated;
grant execute on function public.check_in_room(
  uuid, uuid, text, text, text, text, text, text, text, text,
  timestamptz, timestamptz, numeric, text, text, boolean, text,
  uuid, uuid, uuid, jsonb
) to service_role;

create function public.check_in_room_with_terms(
  p_actor_id uuid,
  p_submission_id uuid,
  p_room_id text,
  p_guest_name text,
  p_id_number text,
  p_phone text,
  p_address text,
  p_emergency_contact text,
  p_car_reg text,
  p_visit_reason text,
  p_check_in_at timestamptz,
  p_check_out_at timestamptz,
  p_amount numeric,
  p_currency text,
  p_payment_method text,
  p_terms_accepted boolean,
  p_terms_version text,
  p_bill_media_id uuid,
  p_id_media_id uuid,
  p_signature_media_id uuid,
  p_check_in_confirmed_by uuid,
  p_additional_terms text,
  p_extra_guests jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_schema text;
  v_org_id uuid;
  v_existing_id uuid;
  v_existing_terms text;
  v_existing_payment_method text;
  v_existing_confirmed_by uuid;
  v_confirmed_by_is_member boolean;
  v_additional_terms text := nullif(btrim(coalesce(p_additional_terms, '')), '');
  v_result jsonb;
begin
  if p_payment_method is null or p_payment_method not in (
    'cash', 'online_payment', 'card_payment', 'bank_transfer', 'other'
  ) then
    raise exception 'Invalid payment method.';
  end if;
  if length(coalesce(v_additional_terms, '')) > 1000 then
    raise exception 'Additional terms must be at most 1000 characters.';
  end if;
  if p_check_in_confirmed_by is null then
    raise exception 'A check-in confirmer is required.';
  end if;

  select organization.schema_name, organization.id
    into v_schema, v_org_id
    from public.profiles profile
    join public.organizations organization on organization.id = profile.org_id
   where profile.id = p_actor_id
     and profile.role in ('org_admin', 'admin')
     and organization.is_active;

  if v_schema is null then
    raise exception 'Only active organization admins can check in a room.';
  end if;

  execute format(
    'select exists (
       select 1 from %I.members tenant_member
        where tenant_member.id = $1 and tenant_member.is_active
     ) or exists (
       select 1 from public.profiles profile
        where profile.id = $1 and profile.org_id = $2 and profile.role = ''org_admin''
     )',
    v_schema
  ) into v_confirmed_by_is_member using p_check_in_confirmed_by, v_org_id;

  if not v_confirmed_by_is_member then
    raise exception 'Check-in confirmer must be an active user in this organization.';
  end if;

  if p_submission_id is not null then
    perform pg_advisory_xact_lock(hashtextextended(p_submission_id::text, 0));
    execute format(
      'select id, additional_terms, payment_status, check_in_confirmed_by
         from %I.check_ins where submission_id = $1',
      v_schema
    ) into v_existing_id, v_existing_terms, v_existing_payment_method, v_existing_confirmed_by
      using p_submission_id;
  end if;

  v_result := public.check_in_room(
    p_actor_id,
    p_submission_id,
    p_room_id,
    p_guest_name,
    p_id_number,
    p_phone,
    p_address,
    p_emergency_contact,
    p_car_reg,
    p_visit_reason,
    p_check_in_at,
    p_check_out_at,
    p_amount,
    p_currency,
    p_payment_status => 'pending',
    p_terms_accepted => p_terms_accepted,
    p_terms_version => p_terms_version,
    p_bill_media_id => p_bill_media_id,
    p_id_media_id => p_id_media_id,
    p_signature_media_id => p_signature_media_id,
    p_extra_guests => p_extra_guests
  );

  if v_existing_id is null then
    execute format(
      'update %I.check_ins
          set payment_status = $1,
              additional_terms = $2,
              check_in_confirmed_by = $3
        where id = $4',
      v_schema
    ) using
      p_payment_method,
      v_additional_terms,
      p_check_in_confirmed_by,
      (v_result ->> 'checkInId')::uuid;
  elsif v_existing_terms is distinct from v_additional_terms
     or v_existing_payment_method is distinct from p_payment_method
     or v_existing_confirmed_by is distinct from p_check_in_confirmed_by then
    raise exception 'Submission ID is already in use.';
  end if;

  return v_result;
end;
$function$;

revoke all on function public.check_in_room_with_terms(
  uuid, uuid, text, text, text, text, text, text, text, text,
  timestamptz, timestamptz, numeric, text, text, boolean, text,
  uuid, uuid, uuid, uuid, text, jsonb
) from public, anon, authenticated;
grant execute on function public.check_in_room_with_terms(
  uuid, uuid, text, text, text, text, text, text, text, text,
  timestamptz, timestamptz, numeric, text, text, boolean, text,
  uuid, uuid, uuid, uuid, text, jsonb
) to service_role;

notify pgrst, 'reload schema';

-- Create a room-clean task and its cleaner assignment in one transaction.
create or replace function public.assign_room_clean_task(
  p_work_date date,
  p_cleaner_id uuid,
  p_branch_id text,
  p_room_id text,
  p_start_by time,
  p_finish_by time
)
returns bigint
language plpgsql
security definer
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
  if not public.is_org_staff(v_schema) then
    raise exception 'Permission denied.';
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
       select 1 from %I.members
        where id = $1 and role = ''cleaner'' and is_active
     )',
    v_schema
  ) into v_cleaner_is_active using p_cleaner_id;
  if not v_cleaner_is_active then
    raise exception 'Selected cleaning staff is not active in this organization.';
  end if;

  execute format(
    'select current_status::text
       from %I.rooms
      where room_id = $1 and branch_id = $2
      for update',
    v_schema
  ) into v_room_status using p_room_id, p_branch_id;
  if v_room_status is null then
    raise exception 'Selected room does not belong to the selected branch.';
  end if;
  if v_room_status is distinct from 'check_out' then
    raise exception 'Room cleaning can only be assigned after checkout.';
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
      order by dt.id
      limit 1
      for update of a, dt',
    v_schema,
    v_schema,
    v_schema,
    v_schema
  ) into v_assignment_id, v_existing_cleaner_id, v_task_id
    using p_work_date, p_branch_id, p_room_id;

  if v_task_id is not null then
    execute format(
      'select exists (
         select 1 from %I.task_runs where daily_task_id = $1
       )',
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
      execute format(
        'update %I.daily_assignments set cleaner_id = $1 where id = $2',
        v_schema
      ) using p_cleaner_id, v_assignment_id;
    elsif v_existing_cleaner_id is distinct from p_cleaner_id then
      execute format(
        'insert into %I.daily_assignments (work_date, cleaner_id, template_id)
         values ($1, $2, null)
         returning id',
        v_schema
      ) into v_assignment_id using p_work_date, p_cleaner_id;
      execute format(
        'update %I.daily_tasks
            set assignment_id = $1, start_by = $2, finish_by = $3
          where id = $4',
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
     values ($1, $2, null)
     returning id',
    v_schema
  ) into v_assignment_id using p_work_date, p_cleaner_id;

  execute format(
    'insert into %I.daily_tasks
       (assignment_id, task_name, start_by, finish_by, branch_id, room_id)
     values ($1, ''Room clean'', $2, $3, $4, $5)
     returning id',
    v_schema
  ) into v_task_id
    using v_assignment_id, p_start_by, p_finish_by, p_branch_id, p_room_id;

  return v_task_id;
end;
$function$;

revoke all on function public.assign_room_clean_task(date, uuid, text, text, time, time)
  from public, anon;
grant execute on function public.assign_room_clean_task(date, uuid, text, text, time, time)
  to authenticated, service_role;

notify pgrst, 'reload schema';
