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
  v_room_matches_branch boolean;
  v_assignment_id bigint;
  v_existing_cleaner_id uuid;
  v_task_id bigint;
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
    'select exists (
       select 1 from %I.rooms
        where room_id = $1 and branch_id = $2
     )',
    v_schema
  ) into v_room_matches_branch using p_room_id, p_branch_id;
  if not v_room_matches_branch then
    raise exception 'Selected room does not belong to the selected branch.';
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
    if v_existing_cleaner_id = p_cleaner_id then
      return v_task_id;
    end if;
    raise exception 'A room-clean task is already assigned for this room and date.';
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
