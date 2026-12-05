-- Staff Attendance System for Mercury FM
-- Per-organization schema (org_<slug>)
-- Run this migration after provisioning organizations

-- ============================================================================
-- 1. STAFF ATTENDANCE TABLE
-- ============================================================================

do $$
declare
  s text;
begin
  for s in
    select o.schema_name
      from public.organizations o
     where o.schema_name like 'org\_%'
       and to_regclass(quote_ident(o.schema_name) || '.members') is not null
  loop
    execute format($ddl$
      -- Staff Attendance Table
      create table if not exists %1$I.staff_attendance (
        id                    uuid primary key default gen_random_uuid(),
        member_id             uuid not null references %1$I.members(id) on delete cascade,
        work_date             date not null default current_date,
        check_in_at           timestamptz,
        check_in_lat          numeric,
        check_in_lng          numeric,
        check_in_accuracy     numeric,
        check_in_note         text,
        check_out_at          timestamptz,
        check_out_lat         numeric,
        check_out_lng         numeric,
        check_out_accuracy    numeric,
        check_out_note        text,
        created_at            timestamptz not null default now()
      );

      -- Only ONE open record (check_out_at is null) per member
      -- Enforced via unique partial index (not CHECK constraint, which can't use subqueries)
      create unique index if not exists staff_attendance_one_open_idx
        on %1$I.staff_attendance (member_id) where check_out_at is null;

      create index if not exists staff_attendance_member_date_idx
        on %1$I.staff_attendance (member_id, work_date desc);
      create index if not exists staff_attendance_org_date_idx
        on %1$I.staff_attendance (work_date desc);
      create index if not exists staff_attendance_open_idx
        on %1$I.staff_attendance (member_id) where check_out_at is null;

      -- RLS
      alter table %1$I.staff_attendance enable row level security;

      -- Member can read own records
      drop policy if exists staff_attendance_own on %1$I.staff_attendance;
      create policy staff_attendance_own on %1$I.staff_attendance for select using (
        public.in_org(%1$L) and member_id = auth.uid()
      );

      -- Staff (admin, org_admin) can read all in their org
      drop policy if exists staff_attendance_staff on %1$I.staff_attendance;
      create policy staff_attendance_staff on %1$I.staff_attendance for select using (
        public.is_org_staff(%1$L)
      );

      -- No direct INSERT/UPDATE/DELETE from client - only via RPCs
      -- (no policies for insert/update/delete means they're denied by default)

    $ddl$, s);
  end loop;
end $$;

-- ============================================================================
-- 2. HELPER: Get caller's org schema and verify they're staff/member
-- ============================================================================

create or replace function public.get_caller_schema()
returns text
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_schema text;
  v_role public.user_role;
begin
  if auth.uid() is null then
    return null;
  end if;

  select profile.role, organization.schema_name
    into v_role, v_schema
    from public.profiles profile
    join public.organizations organization on organization.id = profile.org_id
   where profile.id = auth.uid()
     and organization.is_active;

  if v_schema is null then
    raise exception 'No active organization found for user';
  end if;

  if v_role not in ('org_admin','admin','cleaner') then
    raise exception 'User is not a staff member of an organization';
  end if;

  return v_schema;
end;
$$;

-- ============================================================================
-- 3. RPC: Get caller's member ID in their org schema
-- ============================================================================

create or replace function public.get_my_member_id()
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_schema text;
  v_member_id uuid;
begin
  v_schema := public.get_caller_schema();
  if v_schema is null then
    return null;
  end if;

  execute format('select id from %I.members where id = auth.uid()', v_schema)
    into v_member_id;

  if v_member_id is null then
    raise exception 'No member record found for current user in organization';
  end if;

  return v_member_id;
end;
$$;

-- ============================================================================
-- 4. RPC: Get today's attendance record for current user
-- ============================================================================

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
begin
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

  if v_record is null then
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

-- ============================================================================
-- 5. RPC: Staff Check-In
-- ============================================================================

create or replace function public.staff_check_in(
  p_lat numeric default null,
  p_lng numeric default null,
  p_accuracy numeric default null,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_schema text;
  v_member_id uuid;
  v_existing record;
  v_work_date date := current_date;
  v_record record;
begin
  -- Get caller's schema and member ID
  v_schema := public.get_caller_schema();
  if v_schema is null then
    return jsonb_build_object('success', false, 'error', 'Not authenticated or no active organization');
  end if;

  -- Get member ID using helper
  begin
    execute format('select id from %I.members where id = auth.uid()', v_schema)
      into v_member_id;
  exception when others then
    return jsonb_build_object('success', false, 'error', 'No member record found for current user');
  end;

  if v_member_id is null then
    return jsonb_build_object('success', false, 'error', 'No member record found for current user');
  end if;

  -- Check for existing open check-in (check_out_at is null)
  execute format($sql$
    select id, check_in_at, check_out_at, work_date
    from %1$I.staff_attendance
    where member_id = $1 and check_out_at is null
    order by check_in_at desc
    limit 1
  $sql$, v_schema) into v_existing using v_member_id;

  if v_existing is not null then
    return jsonb_build_object(
      'success', false,
      'error', 'Already checked in. Please check out first.',
      'existingRecord', jsonb_build_object(
        'id', v_existing.id,
        'checkInAt', v_existing.check_in_at,
        'workDate', v_existing.work_date
      )
    );
  end if;

  -- Check for previous day's open record (forgot to check out)
  -- We'll auto-close it and create new record
  execute format($sql$
    select id, work_date
    from %1$I.staff_attendance
    where member_id = $1
      and work_date < current_date
      and check_out_at is null
    order by work_date desc
    limit 1
  $sql$, v_schema) into v_existing;

  if v_existing is not null then
    -- Auto-close previous day's record
    execute format($sql$
      update %1$I.staff_attendance
      set check_out_at = (work_date + interval '23 hours 59 minutes')::timestamptz,
          check_out_note = 'Auto-closed: Forgot to check out previous day'
      where id = $1
    $sql$, v_schema) using v_existing.id;
  end if;

  -- Create new check-in record
  v_work_date := current_date;

  execute format($sql$
    insert into %1$I.staff_attendance (
      member_id, work_date,
      check_in_at, check_in_lat, check_in_lng, check_in_accuracy, check_in_note,
      created_at
    )
    values ($1, $2, now(), $3, $4, $5, $6, now())
    returning *
  $sql$, v_schema) into v_record
  using v_member_id, v_work_date, p_lat, p_lng, p_accuracy, p_note;

  return jsonb_build_object(
    'success', true,
    'message', 'Checked in successfully',
    'record', to_jsonb(v_record)
  );
end;
$$;

-- ============================================================================
-- 6. RPC: Staff Check-Out
-- ============================================================================

create or replace function public.staff_check_out(
  p_lat numeric default null,
  p_lng numeric default null,
  p_accuracy numeric default null,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_schema text;
  v_member_id uuid;
  v_record record;
begin
  v_schema := public.get_caller_schema();
  if v_schema is null then
    return jsonb_build_object('success', false, 'error', 'Not authenticated or no active organization');
  end if;

  execute format('select id from %I.members where id = auth.uid()', v_schema)
    into v_member_id;

  if v_member_id is null then
    return jsonb_build_object('success', false, 'error', 'No member record found');
  end if;

  -- Find open check-in
  execute format($sql$
    select * from %1$I.staff_attendance
    where member_id = $1 and check_out_at is null
    order by check_in_at desc
    limit 1
  $sql$, v_schema) into v_record using v_member_id;

  if v_record is null then
    return jsonb_build_object('success', false, 'error', 'No active check-in found. Please check in first.');
  end if;

  -- Perform check-out
  execute format($sql$
    update %1$I.staff_attendance
    set check_out_at = now(),
        check_out_lat = $3,
        check_out_lng = $4,
        check_out_accuracy = $5,
        check_out_note = $6
    where id = $2
    returning *
  $sql$, v_schema) into v_record
  using v_schema, v_record.id, p_lat, p_lng, p_accuracy, p_note;

  return jsonb_build_object(
    'success', true,
    'message', 'Checked out successfully',
    'record', to_jsonb(v_record)
  );
end;
$$;

-- ============================================================================
-- 7. RPC: Admin - Get Attendance Records (with filters)
-- ============================================================================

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
  v_member_id uuid;
  v_where text := '';
  v_params jsonb := '[]'::jsonb;
  v_records jsonb;
begin
  v_schema := public.get_caller_schema();
  if v_schema is null then
    return jsonb_build_object('success', false, 'error', 'Not authorized');
  end if;

  -- Verify admin/org_admin
  select role into v_role from public.profiles where id = auth.uid();
  if v_role not in ('org_admin','admin') then
    return jsonb_build_object('success', false, 'error', 'Admin access required');
  end if;

  -- Build where clause
  v_where := 'where work_date between $1 and $2';
  v_params := jsonb_build_array(p_from, p_to);

  if p_member_id is not null then
    v_where := v_where || ' and member_id = $3';
    v_params := jsonb_insert(v_params, '{2}', p_member_id, true);
  end if;

  execute format($sql$
    select sa.id, sa.member_id, m.full_name, m.role,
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
    where sa.work_date between $1 and $2
      %2$s
    order by sa.work_date desc, sa.check_in_at desc
  $sql$, v_schema) into v_records
  using p_from, p_to, p_member_id;

  return jsonb_build_object(
    'success', true,
    'records', coalesce(v_records, '[]'::jsonb)
  );
end;
$$;

-- ============================================================================
-- 8. Trigger: Auto-close previous day's open record on new check-in
-- ============================================================================

create or replace function public.auto_close_prev_day_attendance()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_schema text := TG_TABLE_SCHEMA;
  v_old_record record;
begin
  -- Only on INSERT of new check-in
  if TG_OP <> 'INSERT' then
    return NEW;
  end if;

  -- Find any open record for this member from previous days
  execute format($sql$
    select id, work_date from %1$I.staff_attendance
    where member_id = NEW.member_id
      and work_date < NEW.work_date
      and check_out_at is null
    order by work_date desc
    limit 1
  $sql$, TG_TABLE_SCHEMA) into v_old_record;

  if found then
    -- Auto-close with end-of-day timestamp
    execute format($sql$
      update %1$I.staff_attendance
      set check_out_at = (OLD.work_date + interval '23 hours 59 minutes')::timestamptz,
          check_out_note = 'Auto-closed: Forgot to check out previous day'
      where id = $1
    $sql$, TG_TABLE_SCHEMA)
    using v_old_record.id;
  end if;

  return NEW;
end;
$$;

do $$
declare
  s text;
begin
  for s in
    select o.schema_name
      from public.organizations o
     where o.schema_name like 'org\_%'
       and to_regclass(quote_ident(o.schema_name) || '.staff_attendance') is not null
  loop
    execute format($sql$
      drop trigger if exists trg_auto_close_prev_attendance on %1$I.staff_attendance;
      create trigger trg_auto_close_prev_attendance
      before insert on %1$I.staff_attendance
      for each row execute function public.auto_close_prev_day_attendance();
    $sql$, s);
  end loop;
end $$;

-- ============================================================================
-- 9. Grant execute permissions
-- ============================================================================

revoke all on function public.get_caller_schema() from public, anon, authenticated;
grant execute on function public.get_caller_schema() to authenticated;

revoke all on function public.get_my_member_id() from public, anon, authenticated;
grant execute on function public.get_my_member_id() to authenticated;

revoke all on function public.get_my_attendance_today() from public, anon, authenticated;
grant execute on function public.get_my_attendance_today() to authenticated;

revoke all on function public.staff_check_in(numeric, numeric, numeric, text) from public, anon, authenticated;
grant execute on function public.staff_check_in(numeric, numeric, numeric, text) to authenticated;

revoke all on function public.staff_check_out(numeric, numeric, numeric, text) from public, anon, authenticated;
grant execute on function public.staff_check_out(numeric, numeric, numeric, text) to authenticated;

revoke all on function public.get_attendance(date, date, uuid) from public, anon, authenticated;
grant execute on function public.get_attendance(date, date, uuid) to authenticated;

revoke all on function public.get_my_member_id() from public, anon, authenticated;
grant execute on function public.get_my_member_id() to authenticated;

revoke all on function public.get_caller_schema() from public, anon, authenticated;
grant execute on function public.get_caller_schema() to authenticated;

notify pgrst, 'reload schema';