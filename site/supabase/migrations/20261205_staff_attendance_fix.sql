-- Staff Attendance fix + feed events
-- Fixes the "there is no parameter $1" 400 error on staff_check_in / staff_check_out
-- by correcting EXECUTE ... USING parameter passing, and adds a per-org feed table
-- so staff check-in / check-out appear on the admin Work feed (Task Chat).
--
-- Run this in the Supabase SQL Editor AFTER 20261205_staff_attendance.sql.

-- ============================================================================
-- 1. Per-org attendance feed table (staff check-in / check-out events)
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
      create table if not exists %1$I.attendance_feed (
        id          uuid primary key default gen_random_uuid(),
        member_id   uuid not null references %1$I.members(id) on delete cascade,
        event_type  text not null,
        event_at    timestamptz not null default now(),
        lat         numeric,
        lng         numeric,
        created_at  timestamptz not null default now()
      );

      create index if not exists attendance_feed_event_at_idx
        on %1$I.attendance_feed (event_at desc);

      alter table %1$I.attendance_feed enable row level security;

      drop policy if exists attendance_feed_read on %1$I.attendance_feed;
      create policy attendance_feed_read on %1$I.attendance_feed for select using (
        public.is_org_staff(%1$L)
      );

      grant select on %1$I.attendance_feed to authenticated;
    $ddl$, s);

    -- Best-effort: add to the realtime publication so the feed updates live.
    begin
      execute format(
        'alter publication supabase_realtime add table %1$I.attendance_feed', s
      );
    exception when others then
      null;
    end;
  end loop;
end $$;

-- ============================================================================
-- 2. RPC: Get today's attendance record for current user (unchanged behaviour)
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
-- 3. RPC: Staff Check-In (fixed USING clause + feed event)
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
  v_schema := public.get_caller_schema();
  if v_schema is null then
    return jsonb_build_object('success', false, 'error', 'Not authenticated or no active organization');
  end if;

  begin
    execute format('select id from %I.members where id = auth.uid()', v_schema)
      into v_member_id;
  exception when others then
    return jsonb_build_object('success', false, 'error', 'No member record found for current user');
  end;

  if v_member_id is null then
    return jsonb_build_object('success', false, 'error', 'No member record found for current user');
  end if;

  -- Existing open check-in (check_out_at is null)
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

  -- Auto-close a previous day's open record (forgot to check out).
  -- FIX: the original migration referenced $1 here without a USING clause.
  execute format($sql$
    select id, work_date
    from %1$I.staff_attendance
    where member_id = $1
      and work_date < current_date
      and check_out_at is null
    order by work_date desc
    limit 1
  $sql$, v_schema) into v_existing using v_member_id;

  if v_existing is not null then
    execute format($sql$
      update %1$I.staff_attendance
      set check_out_at = (work_date + interval '23 hours 59 minutes')::timestamptz,
          check_out_note = 'Auto-closed: Forgot to check out previous day'
      where id = $1
    $sql$, v_schema) using v_existing.id;
  end if;

  v_work_date := current_date;

  -- Create the new check-in record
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

  -- Feed event (best effort — never block check-in on the feed write)
  begin
    execute format($sql$
      insert into %1$I.attendance_feed (member_id, event_type, event_at, lat, lng)
      values ($1, 'check_in', $2, $3, $4)
    $sql$, v_schema)
    using v_member_id, v_record.check_in_at, p_lat, p_lng;
  exception when others then
    null;
  end;

  return jsonb_build_object(
    'success', true,
    'message', 'Checked in successfully',
    'record', to_jsonb(v_record)
  );
end;
$$;

-- ============================================================================
-- 4. RPC: Staff Check-Out (fixed USING clause + feed event)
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

  -- Find the open check-in
  execute format($sql$
    select * from %1$I.staff_attendance
    where member_id = $1 and check_out_at is null
    order by check_in_at desc
    limit 1
  $sql$, v_schema) into v_record using v_member_id;

  if v_record is null then
    return jsonb_build_object('success', false, 'error', 'No active check-in found. Please check in first.');
  end if;

  -- Perform check-out.
  -- FIX: the original migration passed an extra, unused v_schema as $1.
  execute format($sql$
    update %1$I.staff_attendance
    set check_out_at = now(),
        check_out_lat = $2,
        check_out_lng = $3,
        check_out_accuracy = $4,
        check_out_note = $5
    where id = $1
    returning *
  $sql$, v_schema) into v_record
  using v_record.id, p_lat, p_lng, p_accuracy, p_note;

  -- Feed event (best effort)
  begin
    execute format($sql$
      insert into %1$I.attendance_feed (member_id, event_type, event_at, lat, lng)
      values ($1, 'check_out', $2, $3, $4)
    $sql$, v_schema)
    using v_member_id, v_record.check_out_at, p_lat, p_lng;
  exception when others then
    null;
  end;

  return jsonb_build_object(
    'success', true,
    'message', 'Checked out successfully',
    'record', to_jsonb(v_record)
  );
end;
$$;

-- ============================================================================
-- 5. Trigger function: auto-close previous day's open record on new check-in
-- ============================================================================

-- The original trigger function referenced NEW.member_id / NEW.work_date inside a
-- dynamic EXECUTE string, where NEW is not visible. That raised:
--   "missing FROM-clause entry for table \"new\""
-- when staff_check_in inserted a row. Pass the NEW values via USING instead.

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
  if TG_OP <> 'INSERT' then
    return NEW;
  end if;

  execute format($sql$
    select id, work_date
    from %1$I.staff_attendance
    where member_id = $1
      and work_date < $2
      and check_out_at is null
    order by work_date desc
    limit 1
  $sql$, v_schema)
  into v_old_record
  using NEW.member_id, NEW.work_date;

  if v_old_record is not null then
    execute format($sql$
      update %1$I.staff_attendance
      set check_out_at = ($2::date + interval '23 hours 59 minutes')::timestamptz,
          check_out_note = 'Auto-closed: Forgot to check out previous day'
      where id = $1
    $sql$, v_schema)
    using v_old_record.id, v_old_record.work_date;
  end if;

  return NEW;
end;
$$;

-- ============================================================================
-- 6. Grants
-- ============================================================================

revoke all on function public.get_my_attendance_today() from public, anon, authenticated;
grant execute on function public.get_my_attendance_today() to authenticated;

revoke all on function public.staff_check_in(numeric, numeric, numeric, text) from public, anon, authenticated;
grant execute on function public.staff_check_in(numeric, numeric, numeric, text) to authenticated;

revoke all on function public.staff_check_out(numeric, numeric, numeric, text) from public, anon, authenticated;
grant execute on function public.staff_check_out(numeric, numeric, numeric, text) to authenticated;

notify pgrst, 'reload schema';