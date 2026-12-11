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
