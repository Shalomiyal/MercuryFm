-- Allow staff to correct their own In progress / Completed task state with an audit reason.
do $do$
declare s text;
begin
  for s in select schema_name from public.organizations where schema_name like 'org\_%'
  loop
    if to_regclass(quote_ident(s) || '.daily_tasks') is null then continue; end if;
    execute format($ddl$
      create table if not exists %1$I.task_state_resets (
        id bigint generated always as identity primary key,
        daily_task_id bigint not null references %1$I.daily_tasks(id) on delete cascade,
        from_state text not null check (from_state in ('in_progress', 'completed')),
        to_state text not null check (to_state in ('not_started', 'in_progress')),
        reason text not null check (length(btrim(reason)) between 5 and 500),
        reset_by uuid references public.profiles(id) on delete set null,
        reset_at timestamptz not null default now()
      );
      alter table %1$I.task_state_resets enable row level security;
      drop policy if exists task_state_resets_read on %1$I.task_state_resets;
      create policy task_state_resets_read on %1$I.task_state_resets for select to authenticated
        using (reset_by = auth.uid() or public.is_org_staff(%1$L));
      grant select on %1$I.task_state_resets to authenticated;
    $ddl$, s);
  end loop;
end $do$;

create or replace function public.reset_my_task_state(p_daily_task_id bigint, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_user_id uuid := auth.uid();
  v_schema text;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_task record;
  v_run record;
  v_from text;
  v_to text;
  v_room_id text;
begin
  if v_user_id is null then return jsonb_build_object('success', false, 'error', 'Authentication required'); end if;
  if length(v_reason) < 5 or length(v_reason) > 500 then
    return jsonb_build_object('success', false, 'error', 'Reset reason must be 5 to 500 characters');
  end if;

  select o.schema_name into v_schema
    from public.profiles p join public.organizations o on o.id = p.org_id
   where p.id = v_user_id and o.is_active;
  if v_schema is null then return jsonb_build_object('success', false, 'error', 'Organization access is required'); end if;

  execute format(
    'select dt.id, dt.room_id, a.cleaner_id
       from %1$I.daily_tasks dt join %1$I.daily_assignments a on a.id = dt.assignment_id
      where dt.id = $1 for update of dt, a', v_schema
  ) into v_task using p_daily_task_id;
  if v_task is null or v_task.cleaner_id is distinct from v_user_id then
    return jsonb_build_object('success', false, 'error', 'You can only reset your own assigned task');
  end if;

  execute format('select * from %I.task_runs where daily_task_id = $1 for update', v_schema)
    into v_run using p_daily_task_id;
  if v_run is null then return jsonb_build_object('success', false, 'error', 'Task is already Not started'); end if;

  v_room_id := coalesce(v_run.room_id, v_task.room_id);
  if v_run.state = 'completed' then
    v_from := 'completed'; v_to := 'in_progress';
    execute format(
      'update %I.task_runs set state = ''in_progress'', finished_at = null, finish_video_id = null where id = $1',
      v_schema
    ) using v_run.id;
    if nullif(v_room_id, '') is not null then
      execute format('insert into %I.room_status_history(room_id,status,status_time,created_by) values ($1,''clean_start'',now(),$2)', v_schema)
        using v_room_id, v_user_id;
    end if;
  elsif v_run.state = 'in_progress' then
    v_from := 'in_progress'; v_to := 'not_started';
    execute format('delete from %I.task_runs where id = $1', v_schema) using v_run.id;
    if nullif(v_room_id, '') is not null then
      execute format('insert into %I.room_status_history(room_id,status,status_time,created_by) values ($1,''check_out'',now(),$2)', v_schema)
        using v_room_id, v_user_id;
    end if;
  else
    return jsonb_build_object('success', false, 'error', 'Only In progress or Completed tasks can be reset');
  end if;

  execute format(
    'insert into %I.task_state_resets(daily_task_id,from_state,to_state,reason,reset_by) values ($1,$2,$3,$4,$5)',
    v_schema
  ) using p_daily_task_id, v_from, v_to, v_reason, v_user_id;

  return jsonb_build_object('success', true, 'task_id', p_daily_task_id, 'from_state', v_from, 'state', v_to);
end;
$$;

revoke all on function public.reset_my_task_state(bigint, text) from public, anon, authenticated;
grant execute on function public.reset_my_task_state(bigint, text) to authenticated;
notify pgrst, 'reload schema';
