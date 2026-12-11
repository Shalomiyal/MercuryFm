-- One-off fix for TEST-101 and TEST-102 (branch MAIN) only
-- Run in Supabase SQL Editor. Preview first, then run the transaction.

-- 1. PREVIEW: see current state for these two rooms today
do $$
declare
  v_schema text := 'org_main';
begin
  raise notice '=== ROOMS ===';
  execute format($q$
    select room_id, branch_id, current_status, status_time, updated_at
    from %1$I.rooms
    where room_id in ('TEST-101','TEST-102') and branch_id = 'MAIN'
  $q$, v_schema);

  raise notice '=== ROOM STATUS HISTORY (latest 3 per room) ===';
  execute format($q$
    select room_id, status, status_time, created_at
    from %1$I.room_status_history
    where room_id in ('TEST-101','TEST-102')
    order by room_id, created_at desc
    limit 6
  $q$, v_schema);

  raise notice '=== DAILY TASKS TODAY (Room clean) ===';
  execute format($q$
    select dt.id, dt.assignment_id, dt.task_name, dt.branch_id, dt.room_id,
           da.work_date, da.cleaner_id,
           tr.id as run_id, tr.state, tr.started_at, tr.finished_at,
           tr.start_photo_id, tr.finish_video_id
    from %1$I.daily_tasks dt
    join %1$I.daily_assignments da on da.id = dt.assignment_id
    left join %1$I.task_runs tr on tr.daily_task_id = dt.id
    where dt.task_name = 'Room clean'
      and dt.room_id in ('TEST-101','TEST-102')
      and dt.branch_id = 'MAIN'
      and da.work_date = current_date
  $q$, v_schema);
end $$;

-- 2. FIX TRANSACTION
begin;

-- 2a. Set room status to Ready in rooms table
update org_main.rooms
set current_status = 'ready',
    status_time = now(),
    updated_at = now()
where room_id in ('TEST-101','TEST-102')
  and branch_id = 'MAIN';

-- 2b. Insert 'ready' into room_status_history (triggers sync_room_status to update rooms again, idempotent)
insert into org_main.room_status_history (room_id, status, status_time, created_by)
values
  ('TEST-101', 'ready', now(), auth.uid()),
  ('TEST-102', 'ready', now(), auth.uid())
on conflict do nothing;

-- 2c. Delete task_runs for today's Room clean tasks for these rooms
delete from org_main.task_runs
where daily_task_id in (
  select dt.id
  from org_main.daily_tasks dt
  join org_main.daily_assignments da on da.id = dt.assignment_id
  where dt.task_name = 'Room clean'
    and dt.room_id in ('TEST-101','TEST-102')
    and dt.branch_id = 'MAIN'
    and da.work_date = current_date
);

-- 2d. Delete the daily_tasks themselves (so admin can re-assign clean)
delete from org_main.daily_tasks
where task_name = 'Room clean'
  and room_id in ('TEST-101','TEST-102')
  and branch_id = 'MAIN'
  and assignment_id in (
    select id from org_main.daily_assignments
    where work_date = current_date
  );

-- 2e. Clean up empty daily_assignments for today (no remaining tasks)
delete from org_main.daily_assignments
where work_date = current_date
  and not exists (
    select 1 from org_main.daily_tasks dt
    where dt.assignment_id = daily_assignments.id
  );

commit;

-- 3. VERIFY: confirm end state
do $$
declare
  v_schema text := 'org_main';
begin
  raise notice '=== AFTER FIX: ROOMS ===';
  execute format($q$
    select room_id, branch_id, current_status, status_time
    from %1$I.rooms
    where room_id in ('TEST-101','TEST-102') and branch_id = 'MAIN'
  $q$, v_schema);

  raise notice '=== AFTER FIX: ROOM STATUS HISTORY (latest 2 per room) ===';
  execute format($q$
    select room_id, status, status_time
    from %1$I.room_status_history
    where room_id in ('TEST-101','TEST-102')
    order by room_id, created_at desc
    limit 4
  $q$, v_schema);

  raise notice '=== AFTER FIX: DAILY TASKS TODAY (should be 0 rows) ===';
  execute format($q$
    select dt.id, dt.task_name, dt.room_id, da.work_date
    from %1$I.daily_tasks dt
    join %1$I.daily_assignments da on da.id = dt.assignment_id
    where dt.task_name = 'Room clean'
      and dt.room_id in ('TEST-101','TEST-102')
      and dt.branch_id = 'MAIN'
      and da.work_date = current_date
  $q$, v_schema);
end $$;