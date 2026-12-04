-- Room Change Requests — guest wants to move rooms
-- Safe to run and re-run in Supabase SQL Editor.
-- Adds table, RLS, and helper functions.

do $do$
declare
  s text;
begin
  for s in
    select o.schema_name
      from public.organizations o
     where o.schema_name like 'org\_%'
       and to_regclass(quote_ident(o.schema_name) || '.rooms') is not null
  loop
    execute format($t$
      -- 1. Table
      create table if not exists %1$I.room_change_requests (
        id              bigint generated always as identity primary key,
        original_room_id  text not null references %1$I.rooms(room_id),
        requested_room_id text not null references %1$I.rooms(room_id),
        guest_name        text not null,
        reason            text,
        status            text not null check (status in ('pending','approved','rejected')) default 'pending',
        requested_at      timestamptz not null default now(),
        processed_at      timestamptz,
        processed_by      uuid references public.profiles(id)
      );
      create index if not exists room_change_requests_orig_idx  on %1$I.room_change_requests (original_room_id);
      create index if not exists room_change_requests_req_idx   on %1$I.room_change_requests (requested_room_id);
      create index if not exists room_change_requests_status_idx on %1$I.room_change_requests (status);

      -- 2. RLS
      alter table %1$I.room_change_requests enable row level security;

      -- Staff can read all
      drop policy if exists rcr_read on %1$I.room_change_requests;
      create policy rcr_read on %1$I.room_change_requests for select
        using (public.is_org_staff(%1$L));

      -- Staff can create (e.g. front desk)
      drop policy if exists rcr_create on %1$I.room_change_requests;
      create policy rcr_create on %1$I.room_change_requests for insert
        with check (public.is_org_staff(%1$L));

      -- Staff can update status
      drop policy if exists rcr_update on %1$I.room_change_requests;
      create policy rcr_update on %1$I.room_change_requests for update
        using (public.is_org_staff(%1$L))
        with check (public.is_org_staff(%1$L));

    $t$, s);
  end loop;
end $do$;

-- Public RPC to approve a room change request
create or replace function public.approve_room_change(
  p_org_id uuid,
  p_request_id bigint,
  p_user_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  s text;
  r record;
  v_cleaner uuid;
  v_assignment bigint;
begin
  select o.schema_name into s
    from public.organizations o where o.id = p_org_id;
  if s is null then
    return jsonb_build_object('success', false, 'error', 'Organization not found');
  end if;

  -- Get the request
  execute format('select * from %I.room_change_requests where id = $1', s)
    into r using p_request_id;
  if r is null then
    return jsonb_build_object('success', false, 'error', 'Request not found');
  end if;
  if r.status <> 'pending' then
    return jsonb_build_object('success', false, 'error', 'Request already processed');
  end if;

  -- Mark request as approved
  execute format($t$
    update %1$I.room_change_requests
       set status = 'approved', processed_at = now(), processed_by = $1
     where id = $2
  $t$, s) using p_user_id, p_request_id;

  -- 1. Create check-in for new room (clean_start)
  execute format($t$
    insert into %1$I.room_status_history (room_id, status, status_time, created_by)
    values ($1, 'clean_start', now(), $2)
    on conflict do nothing
  $t$, s) using r.requested_room_id, p_user_id;

  -- 2. Create check-out for old room
  execute format($t$
    insert into %1$I.room_status_history (room_id, status, status_time, created_by)
    values ($1, 'check_out', now(), $2)
    on conflict do nothing
  $t$, s) using r.original_room_id, p_user_id;

  -- 3. Create a daily assignment + task for the new room (assign to any available cleaner)
  -- Find an active cleaner in this org
  execute format($t$
    select id from %1$I.members
    where role = 'cleaner' and is_active = true
    order by random() limit 1
  $t$, s) into v_cleaner;

  if v_cleaner is not null then
    -- Create a daily assignment for today with a "Room Change" template if exists, else create ad-hoc
    execute format($t$
      insert into %1$I.daily_assignments (work_date, template_id, cleaner_id)
      values (current_date, null, $1)
      returning id
    $t$, s) into v_assignment using v_cleaner;

    -- Create the task
    execute format($t$
      insert into %1$I.daily_tasks (assignment_id, task_name, finish_by, room_id, branch_id)
      select $1, 'Clean room for guest move-in', (now() + interval '4 hours')::time, $2, rooms.branch_id
      from %1$I.rooms
      where rooms.room_id = $2
    $t$, s) using v_assignment, r.requested_room_id;
  end if;

  return jsonb_build_object('success', true, 'message', 'Room change approved, cleaner assigned');
end;
$$;

-- Public RPC to reject a room change request
create or replace function public.reject_room_change(
  p_org_id uuid,
  p_request_id bigint,
  p_user_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  s text;
  r record;
begin
  select o.schema_name into s
    from public.organizations o where o.id = p_org_id;
  if s is null then
    return jsonb_build_object('success', false, 'error', 'Organization not found');
  end if;

  execute format($t$
    update %1$I.room_change_requests
       set status = 'rejected', processed_at = now(), processed_by = $1
     where id = $2 and status = 'pending'
    returning *
  $t$, s) into r using p_user_id, p_request_id;

  if r is null then
    return jsonb_build_object('success', false, 'error', 'Request not found or already processed');
  end if;

  return jsonb_build_object('success', true, 'message', 'Room change rejected');
end;
$$;

revoke all on function public.approve_room_change(uuid, bigint, uuid) from public, anon, authenticated;
revoke all on function public.reject_room_change(uuid, bigint, uuid) from public, anon, authenticated;
grant execute on function public.approve_room_change(uuid, bigint, uuid) to service_role;
grant execute on function public.reject_room_change(uuid, bigint, uuid) to service_role;

notify pgrst, 'reload schema';