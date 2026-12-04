-- Organization page-level permissions. Additive and safe to re-run.
-- Public pages are not assignable; platform pages stay platform-admin-only.

create table if not exists public.pages (
  id uuid primary key default gen_random_uuid(),
  key text not null unique,
  name text not null,
  route text not null unique,
  description text not null default '',
  is_active boolean not null default true,
  assignable_roles public.user_role[] not null default '{}',
  created_at timestamptz not null default now()
);

create table if not exists public.role_default_pages (
  role public.user_role not null,
  page_id uuid not null references public.pages(id) on delete restrict,
  primary key (role, page_id)
);

create table if not exists public.user_page_access (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  page_id uuid not null references public.pages(id) on delete restrict,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  granted_by uuid not null references public.profiles(id) on delete restrict,
  effect text not null check (effect in ('grant', 'revoke')),
  created_at timestamptz not null default now(),
  unique (user_id, page_id)
);

create index if not exists user_page_access_org_user_idx
  on public.user_page_access (organization_id, user_id);

alter table public.audit_log
  add column if not exists page_id uuid references public.pages(id) on delete set null;

alter table public.pages enable row level security;
alter table public.role_default_pages enable row level security;
alter table public.user_page_access enable row level security;

revoke all on table public.pages, public.role_default_pages,
  public.user_page_access from anon, authenticated;
grant all on table public.pages, public.role_default_pages,
  public.user_page_access to service_role;

insert into public.pages (key, name, route, description, assignable_roles)
values
  ('dashboard', 'Dashboard', '/admin', 'Organization dashboard', array['org_admin','admin']::public.user_role[]),
  ('room-tasks', 'Room Tasks', '/admin/rooms', 'Room status and cleaning assignments', array['org_admin','admin']::public.user_role[]),
  ('bookings', 'Bookings', '/admin/bookings', 'Check-in and booking management', array['org_admin','admin']::public.user_role[]),
  ('task-management', 'Task Management', '/admin/tasks', 'Daily task and template management', array['org_admin','admin']::public.user_role[]),
  ('task-tracking', 'Task Tracking', '/admin/task-tracking', 'Cleaner task tracking', array['org_admin','admin']::public.user_role[]),
  ('task-feed', 'Task Chat', '/admin/feed', 'Work feed and task chat', array['org_admin','admin']::public.user_role[]),
  ('staff-users', 'Staff & Users', '/admin/users', 'Organization user administration', array['org_admin']::public.user_role[]),
  ('room-setup', 'Room & Branch Setup', '/admin/rooms-setup', 'Organization room and branch setup', array['org_admin']::public.user_role[]),
  ('cleaner-tasks', 'My Tasks', '/cleaner/tasks', 'Cleaner daily assignments', array['cleaner']::public.user_role[]),
  ('cleaner-history', 'Activity History', '/cleaner/history', 'Cleaner activity history', array['cleaner']::public.user_role[]),
  ('access-management', 'Access Management', '/admin/access-management', 'Manage page access for organization admins and cleaners', array['org_admin']::public.user_role[]),
  ('platform-organizations', 'Organizations', '/platform', 'Platform organization administration', array['platform_admin']::public.user_role[]),
  ('platform-users', 'Platform Users', '/platform/users', 'Platform user administration', array['platform_admin']::public.user_role[]),
  ('login', 'Login', '/login', 'Authentication entry point', '{}'::public.user_role[]),
  ('signup', 'Sign Up', '/signup', 'Account signup', '{}'::public.user_role[]),
  ('forgot-password', 'Forgot Password', '/forgot-password', 'Password recovery', '{}'::public.user_role[]),
  ('auth-callback', 'Authentication Callback', '/auth/callback', 'Authentication callback', '{}'::public.user_role[]),
  ('platform-login', 'Platform Login', '/platform-login', 'Platform authentication entry point', '{}'::public.user_role[]),
  ('reset-password', 'Reset Password', '/reset-password', 'Password reset', '{}'::public.user_role[]),
  ('verify-email', 'Verify Email', '/verify-email', 'Email verification', '{}'::public.user_role[]),
  ('change-password', 'Change Password', '/change-password', 'Required password change', '{}'::public.user_role[])
on conflict (key) do update
  set name = excluded.name,
      route = excluded.route,
      description = excluded.description,
      assignable_roles = excluded.assignable_roles;

insert into public.role_default_pages (role, page_id)
select defaults.role::public.user_role, p.id
  from (values
    ('platform_admin', 'platform-organizations'),
    ('platform_admin', 'platform-users'),
    ('org_admin', 'dashboard'),
    ('org_admin', 'room-tasks'),
    ('org_admin', 'bookings'),
    ('org_admin', 'task-management'),
    ('org_admin', 'task-tracking'),
    ('org_admin', 'task-feed'),
    ('org_admin', 'staff-users'),
    ('org_admin', 'room-setup'),
    ('org_admin', 'access-management'),
    ('admin', 'dashboard'),
    ('admin', 'room-tasks'),
    ('admin', 'bookings'),
    ('admin', 'task-management'),
    ('admin', 'task-tracking'),
    ('admin', 'task-feed'),
    ('cleaner', 'cleaner-tasks'),
    ('cleaner', 'cleaner-history')
  ) as defaults(role, page_key)
  join public.pages p on p.key = defaults.page_key
on conflict do nothing;

create or replace function public.user_has_page_access(
  p_user_id uuid,
  p_organization_id uuid,
  p_page_id uuid
) returns boolean
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare
  v_role public.user_role;
  v_org_id uuid;
  v_org_active boolean;
  v_effect text;
begin
  select pr.role, pr.org_id
    into v_role, v_org_id
    from public.profiles pr
   where pr.id = p_user_id;

  if v_role is null or v_org_id is distinct from p_organization_id then
    return false;
  end if;

  if v_role <> 'platform_admin' then
    select o.is_active into v_org_active
      from public.organizations o
     where o.id = v_org_id;
    if not coalesce(v_org_active, false) then
      return false;
    end if;
  end if;

  if not exists (
    select 1
      from public.pages p
     where p.id = p_page_id
       and p.is_active
       and p.assignable_roles @> array[v_role]::public.user_role[]
  ) then
    return false;
  end if;

  select a.effect into v_effect
    from public.user_page_access a
   where a.user_id = p_user_id
     and a.page_id = p_page_id
     and a.organization_id = v_org_id;
  if found then
    return v_effect = 'grant';
  end if;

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
language sql stable security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
      from public.profiles pr
      join public.pages p
        on p.key = p_page_key
       and p.is_active
       and p.assignable_roles @> array[pr.role]::public.user_role[]
      left join public.organizations o on o.id = pr.org_id
      left join public.user_page_access a
        on a.user_id = pr.id
       and a.page_id = p.id
       and a.organization_id = pr.org_id
     where pr.id = auth.uid()
       and (pr.role = 'platform_admin' or coalesce(o.is_active, false))
       and coalesce(
         a.effect = 'grant',
         a.effect is null and exists (
           select 1 from public.role_default_pages d
            where d.role = pr.role and d.page_id = p.id
         )
       )
  );
$$;

create or replace function public.has_any_page_access(p_page_keys text[])
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from unnest(coalesce(p_page_keys, '{}'::text[])) page_key
     where public.has_page_access(page_key)
  );
$$;

alter table public.profiles enable row level security;

do $migration$
begin
  if not exists (
    select 1 from pg_policies
     where schemaname = 'public'
       and tablename = 'profiles'
       and policyname = 'profiles_page_access_gate'
  ) then
    create policy profiles_page_access_gate on public.profiles
      as restrictive for select to authenticated
      using (
        id = auth.uid()
        or public.is_platform_admin()
        or public.has_any_page_access(array['bookings','room-tasks','task-feed']::text[])
      );
  end if;
end
$migration$;

create or replace function public.get_dashboard_counts(
  p_work_date date default current_date
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_schema text;
  v_result jsonb;
begin
  v_schema := public.my_schema();
  if v_schema is null then
    raise exception 'No active organization is assigned to this account.'
      using errcode = '42501';
  end if;
  if not public.has_page_access('dashboard') then
    raise exception 'Permission denied.' using errcode = '42501';
  end if;

  execute format($q$
    select jsonb_build_object(
             'rooms_ready',
               (select count(*) from %1$I.rooms where current_status = 'ready'),
             'rooms_cleaning',
               (select count(*) from %1$I.rooms where current_status = 'clean_start'),
             'rooms_total',
               (select count(*) from %1$I.rooms),
             'tasks_completed',
               (select count(*)
                  from %1$I.task_runs tr
                  join %1$I.daily_tasks dt on dt.id = tr.daily_task_id
                  join %1$I.daily_assignments da on da.id = dt.assignment_id
                 where da.work_date = $1 and tr.state = 'completed'),
             'tasks_pending',
               (select count(*)
                  from %1$I.daily_tasks dt
                  join %1$I.daily_assignments da on da.id = dt.assignment_id
                 where da.work_date = $1
                   and not exists (
                     select 1 from %1$I.task_runs tr
                      where tr.daily_task_id = dt.id and tr.state = 'completed'
                   ))
           )
  $q$, v_schema) into v_result using p_work_date;
  return v_result;
end;
$$;

do $migration$
declare
  tenant_schema text;
begin
  for tenant_schema in
    select schema_name from public.organizations where schema_name is not null
  loop
    if to_regprocedure(format('%I.load_template_tasks(bigint)', tenant_schema)) is not null then
      execute format($create$
        create or replace function %1$I.load_template_tasks(p_assignment bigint)
        returns void
        language plpgsql security definer
        set search_path = %1$I, public
        as $body$
        declare
          v_template bigint;
        begin
          if not public.is_org_staff(%2$L) then
            return;
          end if;
          if not public.has_page_access('task-management') then
            raise exception 'Permission denied.' using errcode = '42501';
          end if;

          select a.template_id into v_template
            from %1$I.daily_assignments a
           where a.id = p_assignment;
          if v_template is null then
            return;
          end if;

          insert into %1$I.daily_tasks
            (assignment_id, task_name, start_by, finish_by, template_task_id, branch_id, room_id)
          select a.id, t.task_name, t.start_by, t.finish_by, t.id, null::text, null::text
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
               select 1 from %1$I.daily_task_field_values v
                where v.daily_task_id = dt.id and v.field_name = f.field_name
             );
        end;
        $body$;
      $create$, tenant_schema, tenant_schema);
    end if;
  end loop;
end
$migration$;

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
language sql stable security definer
set search_path = public, pg_temp
as $$
  select p.id,
         p.key,
         p.name,
         p.route,
         p.description,
         d.page_id is not null,
         a.effect
    from public.profiles pr
    join public.pages p
      on p.is_active
     and p.assignable_roles @> array[pr.role]::public.user_role[]
    left join public.organizations o on o.id = pr.org_id
    left join public.role_default_pages d
      on d.role = pr.role and d.page_id = p.id
    left join public.user_page_access a
      on a.user_id = pr.id
     and a.page_id = p.id
     and a.organization_id = pr.org_id
   where pr.id = p_user_id
     and (pr.role = 'platform_admin' or coalesce(o.is_active, false))
     and coalesce(a.effect = 'grant', a.effect is null and d.page_id is not null)
   order by p.name;
$$;

create or replace function public.tenant_users(p_schema text)
returns table (
  id uuid,
  full_name text,
  nic text,
  phone text,
  role text,
  is_active boolean,
  must_change_password boolean,
  created_at timestamptz
)
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  if not public.is_org_staff(p_schema)
     or not public.has_page_access('staff-users') then
    raise exception 'Organization staff access required' using errcode = '42501';
  end if;
  return query execute format($query$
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
  $query$, p_schema);
end;
$$;

create or replace function public.assign_template_tasks(
  p_work_date date,
  p_cleaner_id uuid,
  p_template_id bigint
) returns bigint
language plpgsql security definer
set search_path = public
as $$
declare
  v_schema text;
  v_assignment bigint;
  v_has_tasks boolean;
begin
  v_schema := public.my_schema();
  if v_schema is null then
    raise exception 'No active organization is assigned to this account.';
  end if;
  if not public.is_org_staff(v_schema)
     or not public.has_page_access('task-management') then
    raise exception 'Permission denied.' using errcode = '42501';
  end if;

  execute format($query$
    insert into %1$I.daily_assignments (work_date, cleaner_id, template_id)
    values ($1, $2, $3)
    on conflict (work_date, cleaner_id, template_id) do nothing
  $query$, v_schema) using p_work_date, p_cleaner_id, p_template_id;

  execute format($query$
    select id from %1$I.daily_assignments
     where work_date = $1 and cleaner_id = $2 and template_id = $3
     order by id desc limit 1 for update
  $query$, v_schema) into v_assignment
    using p_work_date, p_cleaner_id, p_template_id;

  if v_assignment is null then
    raise exception 'Could not create or find the requested assignment.';
  end if;

  execute format(
    'select exists (select 1 from %I.daily_tasks where assignment_id = $1)',
    v_schema
  ) into v_has_tasks using v_assignment;

  if not v_has_tasks then
    execute format('select %1$I.load_template_tasks($1)', v_schema)
      using v_assignment;
  end if;

  return v_assignment;
end;
$$;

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
  if not public.is_org_staff(v_schema)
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
       select 1 from %I.members
        where id = $1 and role = ''cleaner'' and is_active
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
  if v_actor_role <> 'org_admin' or v_actor_org is distinct from p_organization_id then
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

  if not exists (
    select 1 from public.organizations
     where id = p_organization_id and is_active
  ) then
    raise exception 'Organization is unavailable' using errcode = '42501';
  end if;

  if exists (
    select 1
      from unnest(p_page_ids) selected(page_id)
      left join public.pages p on p.id = selected.page_id
     where p.id is null
        or not p.is_active
        or not (p.assignable_roles @> array[v_target_role]::public.user_role[])
  ) then
    raise exception 'One or more pages are not assignable' using errcode = '42501';
  end if;

  for v_page in
    select p.id, p.key
      from public.pages p
     where p.is_active
       and p.assignable_roles @> array[v_target_role]::public.user_role[]
  loop
    select exists (
      select 1 from public.role_default_pages d
       where d.role = v_target_role and d.page_id = v_page.id
    ) into v_default;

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

create or replace function public.apply_page_access_policies_to_schema(p_schema text)
returns void
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_table text;
  v_page_keys text[];
begin
  if not exists (
    select 1 from public.organizations o where o.schema_name = p_schema
  ) then
    raise exception 'Unknown organization schema';
  end if;

  for v_table, v_page_keys in
    select policy.table_name, policy.page_keys
      from (values
        ('members', array['dashboard','room-tasks','bookings','task-management','task-tracking','task-feed','staff-users','cleaner-tasks','cleaner-history']::text[]),
        ('branches', array['dashboard','room-tasks','bookings','task-management','room-setup','cleaner-tasks']::text[]),
        ('rooms', array['dashboard','room-tasks','bookings','task-management','room-setup','cleaner-tasks']::text[]),
        ('room_status_history', array['dashboard','room-tasks','task-feed','cleaner-tasks','cleaner-history']::text[]),
        ('task_templates', array['task-management']::text[]),
        ('template_tasks', array['task-management']::text[]),
        ('task_fields', array['task-management']::text[]),
        ('daily_assignments', array['dashboard','room-tasks','task-management','task-tracking','cleaner-tasks','cleaner-history']::text[]),
        ('daily_tasks', array['dashboard','room-tasks','task-management','task-tracking','cleaner-tasks','cleaner-history']::text[]),
        ('daily_task_field_values', array['task-management','cleaner-tasks','cleaner-history']::text[]),
        ('task_runs', array['dashboard','bookings','task-tracking','task-feed','cleaner-tasks','cleaner-history']::text[]),
        ('media', array['bookings','room-tasks','task-tracking','task-feed','cleaner-tasks','cleaner-history']::text[]),
        ('check_ins', array['bookings']::text[]),
        ('check_in_guests', array['bookings']::text[])
      ) as policy(table_name, page_keys)
  loop
    if to_regclass(format('%I.%I', p_schema, v_table)) is not null then
      if not exists (
        select 1 from pg_policies
         where schemaname = p_schema
           and tablename = v_table
           and policyname = 'page_access_gate'
      ) then
        execute format(
          'create policy page_access_gate on %I.%I as restrictive for all to authenticated using (public.has_any_page_access(%L::text[])) with check (public.has_any_page_access(%L::text[]))',
          p_schema, v_table, v_page_keys::text, v_page_keys::text
        );
      end if;
    end if;
  end loop;
end;
$$;

revoke all on function public.user_has_page_access(uuid, uuid, uuid)
  from public, anon, authenticated;
revoke all on function public.get_user_effective_pages(uuid)
  from public, anon, authenticated;
revoke all on function public.get_dashboard_counts(date)
  from public, anon;
revoke all on function public.tenant_users(text) from public, anon;
revoke all on function public.assign_template_tasks(date, uuid, bigint)
  from public, anon;
revoke all on function public.assign_room_clean_task(date, uuid, text, text, time, time)
  from public, anon;
revoke all on function public.set_user_page_access(uuid, uuid, uuid, uuid[])
  from public, anon, authenticated;
revoke all on function public.apply_page_access_policies_to_schema(text)
  from public, anon, authenticated;
grant execute on function public.user_has_page_access(uuid, uuid, uuid) to service_role;
grant execute on function public.get_user_effective_pages(uuid) to service_role;
grant execute on function public.get_dashboard_counts(date)
  to authenticated, service_role;
grant execute on function public.tenant_users(text) to authenticated;
grant execute on function public.assign_template_tasks(date, uuid, bigint)
  to authenticated, service_role;
grant execute on function public.assign_room_clean_task(date, uuid, text, text, time, time)
  to authenticated, service_role;
grant execute on function public.set_user_page_access(uuid, uuid, uuid, uuid[]) to service_role;
grant execute on function public.apply_page_access_policies_to_schema(text) to service_role;

revoke all on function public.has_page_access(text) from public, anon;
revoke all on function public.has_any_page_access(text[]) from public, anon;
grant execute on function public.has_page_access(text) to authenticated, service_role;
grant execute on function public.has_any_page_access(text[]) to authenticated, service_role;

do $migration$
begin
  if to_regclass('storage.objects') is not null
     and not exists (
       select 1 from pg_policies
        where schemaname = 'storage'
          and tablename = 'objects'
          and policyname = 'work_media_page_access'
     ) then
    execute $policy$
      create policy work_media_page_access on storage.objects
        as restrictive for all to authenticated
        using (
          bucket_id <> 'work-media'
          or (
            (storage.foldername(name))[1] = public.my_schema()
            and case
              when (storage.foldername(name))[3] = 'rooms' then
                public.has_any_page_access(array['room-tasks','bookings']::text[])
              else
                public.has_any_page_access(array[
                  'cleaner-tasks','cleaner-history','task-feed',
                  'task-tracking','bookings','room-tasks'
                ]::text[])
            end
          )
        )
        with check (
          bucket_id <> 'work-media'
          or (
            (storage.foldername(name))[1] = public.my_schema()
            and case
              when (storage.foldername(name))[3] = 'rooms' then
                public.has_any_page_access(array['room-tasks','bookings']::text[])
              else
                public.has_any_page_access(array[
                  'cleaner-tasks','cleaner-history','task-feed',
                  'task-tracking','bookings','room-tasks'
                ]::text[])
            end
          )
        )
    $policy$;
  end if;
end
$migration$;

do $migration$
begin
  if to_regprocedure('public.provision_organization(text,text)') is not null
     and to_regprocedure('public.provision_organization_before_page_permissions(text,text)') is null then
    execute 'alter function public.provision_organization(text, text) rename to provision_organization_before_page_permissions';
  end if;
end
$migration$;

create or replace function public.provision_organization(p_name text, p_slug text)
returns uuid
language plpgsql security definer
set search_path = public
as $$
declare
  organization_id uuid;
  tenant_schema text;
begin
  organization_id := public.provision_organization_before_page_permissions(p_name, p_slug);
  select schema_name into tenant_schema
    from public.organizations
   where id = organization_id;
  perform public.apply_page_access_policies_to_schema(tenant_schema);
  return organization_id;
end;
$$;

revoke all on function public.provision_organization_before_page_permissions(text, text)
  from public, anon, authenticated, service_role;
revoke all on function public.provision_organization(text, text)
  from public, anon, authenticated;
grant execute on function public.provision_organization(text, text) to service_role;

do $migration$
declare
  tenant_schema text;
begin
  for tenant_schema in
    select schema_name from public.organizations where schema_name is not null
  loop
    perform public.apply_page_access_policies_to_schema(tenant_schema);
  end loop;
end
$migration$;

notify pgrst, 'reload schema';
