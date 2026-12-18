-- Keep room reset and cleaner assignment atomic when returning to checkout.
drop function if exists public.reset_room_to_previous_status(text, text);

create or replace function public.reset_room_to_previous_status(
  p_room_id text,
  p_reason text,
  p_cleaner_id uuid default null
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_user_id uuid := auth.uid();
  v_schema text;
  v_role public.user_role;
  v_current public.room_status;
  v_previous public.room_status;
  v_branch_id text;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_deleted_booking_id uuid;
  v_started boolean := false;
  v_existing_task_id bigint;
  v_existing_assignment_id bigint;
begin
  if v_user_id is null then
    return jsonb_build_object('success', false, 'error', 'Authentication required');
  end if;
  if nullif(btrim(coalesce(p_room_id, '')), '') is null then
    return jsonb_build_object('success', false, 'error', 'Room is required');
  end if;
  if length(v_reason) < 5 or length(v_reason) > 500 then
    return jsonb_build_object('success', false, 'error', 'Reset reason must be 5 to 500 characters');
  end if;

  select p.role, o.schema_name into v_role, v_schema
    from public.profiles p
    join public.organizations o on o.id = p.org_id
   where p.id = v_user_id and o.is_active;

  if v_schema is null then
    return jsonb_build_object('success', false, 'error', 'Organization access is required');
  end if;
  if v_role not in ('org_admin', 'admin') and not public.has_page_access('room-tasks') then
    return jsonb_build_object('success', false, 'error', 'Room management permission is required');
  end if;

  execute format('select current_status, branch_id from %I.rooms where room_id = $1 for update', v_schema)
    into v_current, v_branch_id using p_room_id;
  if v_current is null then
    return jsonb_build_object('success', false, 'error', 'Room or current status not found');
  end if;

  v_previous := case v_current
    when 'ready' then 'clean_finished'::public.room_status
    when 'clean_finished' then 'clean_start'::public.room_status
    when 'clean_start' then 'check_out'::public.room_status
    when 'check_out' then 'check_in'::public.room_status
    when 'check_in' then 'ready'::public.room_status
    else null
  end;

  if v_previous is null then
    return jsonb_build_object('success', false, 'error', 'No previous status is available for this room');
  end if;

  if v_previous = 'check_out' then
    execute format($sql$
      select dt.id, dt.assignment_id,
             exists (select 1 from %1$I.task_runs tr where tr.daily_task_id = dt.id)
        from %1$I.daily_tasks dt
          left join %1$I.daily_task_field_values branch_field
            on branch_field.daily_task_id = dt.id and branch_field.field_name = '__branch__'
          left join %1$I.daily_task_field_values room_field
            on room_field.daily_task_id = dt.id and room_field.field_name = '__room__'
         where lower(btrim(dt.task_name)) = 'room clean'
           and coalesce(nullif(dt.branch_id, ''), branch_field.field_value) = $1
           and coalesce(nullif(dt.room_id, ''), room_field.field_value) = $2
         order by dt.id desc
         limit 1
         for update of dt
    $sql$, v_schema)
      into v_existing_task_id, v_existing_assignment_id, v_started
      using v_branch_id, p_room_id;

    if coalesce(v_started, false) then
      execute format('delete from %I.task_runs where daily_task_id = $1', v_schema)
        using v_existing_task_id;
    end if;

    if v_existing_task_id is not null then
      execute format('delete from %I.daily_tasks where id = $1', v_schema) using v_existing_task_id;
      execute format(
        'delete from %1$I.daily_assignments a
          where a.id = $1
            and not exists (select 1 from %1$I.daily_tasks dt where dt.assignment_id = a.id)',
        v_schema
      ) using v_existing_assignment_id;
    end if;
  end if;

  if v_current = 'clean_finished' and v_previous = 'clean_start' then
    execute format($sql$
      update %1$I.task_runs tr
         set state = 'in_progress', finished_at = null, finish_video_id = null
       where tr.id = (
         select tr2.id
           from %1$I.task_runs tr2
           join %1$I.daily_tasks dt on dt.id = tr2.daily_task_id
           left join %1$I.daily_task_field_values branch_field
             on branch_field.daily_task_id = dt.id and branch_field.field_name = '__branch__'
           left join %1$I.daily_task_field_values room_field
             on room_field.daily_task_id = dt.id and room_field.field_name = '__room__'
          where coalesce(nullif(tr2.branch_id, ''), nullif(dt.branch_id, ''), branch_field.field_value) = $1
            and coalesce(nullif(tr2.room_id, ''), nullif(dt.room_id, ''), room_field.field_value) = $2
          order by tr2.started_at desc, tr2.id desc
          limit 1
       )
    $sql$, v_schema) using v_branch_id, p_room_id;
  end if;

  if v_current = 'check_in' and v_previous = 'ready' then
    execute format(
      'delete from %1$I.check_ins
        where id = (
          select id from %1$I.check_ins
           where room_id = $1 and checked_out_at is null
           order by check_in_at desc limit 1
        ) returning id',
      v_schema
    ) into v_deleted_booking_id using p_room_id;
  end if;

  execute format(
    'insert into %I.room_status_history (room_id, status, status_time, created_by)
     values ($1, $2, now(), $3)', v_schema
  ) using p_room_id, v_previous, v_user_id;

  if v_previous = 'check_out' and p_cleaner_id is not null then
    perform public.assign_room_clean_task(
      current_date,
      p_cleaner_id,
      v_branch_id,
      p_room_id,
      localtime::time,
      (localtime + interval '3 hours')::time
    );
  end if;

  execute format(
    'insert into %I.room_status_resets (room_id, from_status, to_status, reason, reset_by)
     values ($1, $2, $3, $4, $5)', v_schema
  ) using p_room_id, v_current, v_previous, v_reason, v_user_id;

  return jsonb_build_object(
    'success', true,
    'room_id', p_room_id,
    'from_status', v_current,
    'status', v_previous,
    'reason', v_reason,
    'deleted_booking_id', v_deleted_booking_id,
    'cleaner_id', case when v_previous = 'check_out' then p_cleaner_id else null end
  );
end;
$$;

revoke all on function public.reset_room_to_previous_status(text, text, uuid) from public, anon, authenticated;
grant execute on function public.reset_room_to_previous_status(text, text, uuid) to authenticated;
notify pgrst, 'reload schema';
