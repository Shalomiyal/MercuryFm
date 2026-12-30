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
  v_checkout timestamptz;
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
  if (not public.is_org_staff(v_schema) and not public.has_page_access('room-tasks'))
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
  ) into v_cleaner_is_active using p_cleaner_id;
  if not v_cleaner_is_active then
    raise exception 'Selected cleaning staff is not active in this organization.';
  end if;

  execute format(
    'select current_status::text, status_time from %I.rooms
      where room_id = $1 and branch_id = $2 for update',
    v_schema
  ) into v_room_status, v_checkout using p_room_id, p_branch_id;
  if v_room_status is null then
    raise exception 'Selected room does not belong to the selected branch.';
  end if;
  if v_room_status not in ('check_out', 'clean_start') then
    raise exception 'Room cleaning can only be assigned after checkout or while cleaning is active.';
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
      left join %I.daily_task_field_values checkout_field
         on checkout_field.daily_task_id = dt.id and checkout_field.field_name = ''__checkout__''
      where (($4 = ''check_out'' and checkout_field.field_value = $5)
          or ($4 = ''clean_start'' and a.work_date = $1))
        and lower(btrim(dt.task_name)) = ''room clean''
        and coalesce(nullif(dt.branch_id, ''''), branch_field.field_value) = $2
        and coalesce(nullif(dt.room_id, ''''), room_field.field_value) = $3
      order by dt.id desc limit 1 for update of a, dt',
    v_schema, v_schema, v_schema, v_schema, v_schema
  ) into v_assignment_id, v_existing_cleaner_id, v_task_id
    using p_work_date, p_branch_id, p_room_id, v_room_status,
          to_char(v_checkout at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"');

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
  if v_room_status = 'check_out' then
    execute format(
      'insert into %I.daily_task_field_values (daily_task_id, field_name, field_value)
       values ($1, ''__checkout__'', $2)', v_schema
    ) using v_task_id, to_char(v_checkout at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"');
  end if;
  return v_task_id;
end;
$function$;
