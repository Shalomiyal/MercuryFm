-- Room Exchange feature for checked-in guests
-- Safe to run and re-run in Supabase SQL Editor.

do $do$
declare
  s text;
begin
  for s in
    select o.schema_name
      from public.organizations o
     where o.schema_name like 'org\_%'
       and to_regclass(quote_ident(o.schema_name) || '.rooms') is not null
       and to_regclass(quote_ident(o.schema_name) || '.check_ins') is not null
  loop
    execute format($ddl$
      -- 1. Room exchanges table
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
        exchanged_at      timestamptz not null default now()
      );
      create index if not exists room_exchanges_check_in_idx on %1$I.room_exchanges (check_in_id);
      create index if not exists room_exchanges_from_room_idx on %1$I.room_exchanges (from_room_id);
      create index if not exists room_exchanges_to_room_idx   on %1$I.room_exchanges (to_room_id);

      -- RLS
      alter table %1$I.room_exchanges enable row level security;

      -- Staff can read all
      drop policy if exists room_exchanges_read on %1$I.room_exchanges;
      create policy room_exchanges_read on %1$I.room_exchanges for select
        using (public.is_org_staff(%1$L));

      -- Only the exchange_room() function can insert (via security definer)
      drop policy if exists room_exchanges_insert on %1$I.room_exchanges;
      create policy room_exchanges_insert on %1$I.room_exchanges for insert
        with check (false);  -- only the SECURITY DEFINER function can insert

      -- NO update or delete policies for anyone

    $ddl$, s);
  end loop;
end $do$;

-- Helper: create cleaning task for a room (shared with approve_room_change)
create or replace function public.create_room_cleaning_task(
  p_schema text,
  p_room_id text,
  p_assignment_id bigint,
  p_task_name text default 'Clean room'
) returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_branch_id text;
  v_finish_by time;
begin
  execute format('select branch_id from %I.rooms where room_id = $1', p_schema)
    into v_branch_id
    using p_room_id;

  if v_branch_id is null then
    raise exception 'Room %% not found in schema %%', p_room_id, p_schema;
  end if;

  v_finish_by := (now() + interval '4 hours')::time;

  execute format($sql$
    insert into %1$I.daily_tasks (assignment_id, task_name, finish_by, room_id, branch_id)
    values ($1, $2, $3, $4, $5)
  $sql$, p_schema)
  using p_assignment_id, p_task_name, p_room_id, v_branch_id;
end;
$$;

revoke all on function public.create_room_cleaning_task(text, text, bigint, text) from public, anon, authenticated;
grant execute on function public.create_room_cleaning_task(text, text, bigint, text) to authenticated;

-- Main function: exchange_room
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
  v_check_in record;
  v_old_room_id text;
  v_new_room record;
  v_branch_id text;
  v_assignment_id bigint;
  v_cleaner_id uuid;
  v_task_name text := 'Clean room after guest exchange';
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
     and profile.role in ('org_admin', 'admin')
     and organization.is_active;

  if v_schema is null then
    return jsonb_build_object('success', false, 'error', 'Caller is not an active org admin/admin');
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

  execute format('select room_id, branch_id, current_status from %I.rooms where room_id = $1 for update', v_schema)
    into v_new_room
    using p_new_room_id;

  if v_new_room is null then
    return jsonb_build_object('success', false, 'error', 'New room not found');
  end if;

  if v_new_room.current_status is distinct from 'ready' then
    return jsonb_build_object('success', false, 'error', 'New room must be Ready. Current status: ' || coalesce(v_new_room.current_status, 'none'));
  end if;

  if v_old_room_id = p_new_room_id then
    return jsonb_build_object('success', false, 'error', 'Guest is already in that room');
  end if;

  v_branch_id := v_new_room.branch_id;

  -- Update check_in to new room FIRST (while both rows locked)
  execute format('update %I.check_ins set room_id = $1 where id = $2', v_schema)
    using p_new_room_id, p_check_in_id;

  -- Insert status for OLD room (clean_start - room needs cleaning) -- NOT 'check_out' to avoid triggering checkout trigger
  execute format($sql$
    insert into %1$I.room_status_history (room_id, status, status_time, created_by)
    values ($1, 'clean_start', now(), $2)
    on conflict do nothing
  $sql$, v_schema)
  using v_old_room_id, auth.uid();

  -- Insert status for NEW room (check_in)
  execute format($sql$
    insert into %1$I.room_status_history (room_id, status, status_time, created_by)
    values ($1, 'check_in', now(), $2)
    on conflict do nothing
  $sql$, v_schema)
  using p_new_room_id, auth.uid();

  -- Create cleaning task for OLD room
  execute format($sql$
    select id from %1$I.members
    where role = 'cleaner' and is_active = true
    order by random() limit 1
  $sql$, v_schema)
  into v_cleaner_id;

  if v_cleaner_id is not null then
    execute format($sql$
      insert into %1$I.daily_assignments (work_date, template_id, cleaner_id)
      values (current_date, null, $1)
      returning id
    $sql$, v_schema)
    into v_assignment_id
    using v_cleaner_id;

    perform public.create_room_cleaning_task(v_schema, v_old_room_id, v_assignment_id, 'Clean room after guest exchange');
  end if;

  -- Record the exchange
  execute format($sql$
    insert into %1$I.room_exchanges (
      check_in_id, from_room_id, to_room_id, branch_id,
      reason, note, rate_difference, exchanged_by
    )
    values ($1, $2, $3, $4, $5, $6, $7, $7)
    returning id
  $sql$, v_schema)
  using
    p_check_in_id,
    v_old_room_id,
    p_new_room_id,
    v_branch_id,
    p_reason,
    p_note,
    p_rate_difference,
    auth.uid();

  return jsonb_build_object(
    'success', true,
    'message', 'Room exchanged successfully',
    'old_room', v_old_room_id,
    'new_room', p_new_room_id,
    'rate_difference', v_rate_diff
  );
end;
$$;

revoke all on function public.exchange_room(uuid, text, text, text, numeric) from public, anon, authenticated;
grant execute on function public.exchange_room(uuid, text, text, text, numeric) to authenticated;

-- Add to tenant provisioning for new orgs
do $do$
declare
  s text;
begin
  for s in
    select o.schema_name
      from public.organizations o
     where o.schema_name like 'org\_%'
       and to_regclass(quote_ident(o.schema_name) || '.rooms') is not null
       and to_regclass(quote_ident(o.schema_name) || '.check_ins') is not null
  loop
    execute format($ddl$
      -- room_exchanges table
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
        exchanged_at      timestamptz not null default now()
      );
      create index if not exists room_exchanges_check_in_idx on %1$I.room_exchanges (check_in_id);
      create index if not exists room_exchanges_from_room_idx on %1$I.room_exchanges (from_room_id);
      create index if not exists room_exchanges_to_room_idx   on %1$I.room_exchanges (to_room_id);

      alter table %1$I.room_exchanges enable row level security;

      drop policy if exists room_exchanges_read on %1$I.room_exchanges;
      create policy room_exchanges_read on %1$I.room_exchanges for select
        using (public.is_org_staff(%1$L));

      drop policy if exists room_exchanges_insert on %1$I.room_exchanges;
      create policy room_exchanges_insert on %1$I.room_exchanges for insert
        with check (false);

      -- Helper function for cleaning tasks
      create or replace function %1$I.create_room_cleaning_task(
        p_room_id text,
        p_assignment_id bigint,
        p_task_name text default 'Clean room'
      ) returns void
      language plpgsql
      security definer
      set search_path = pg_catalog, public
      as $$
      declare
        v_branch_id text;
        v_finish_by time;
      begin
        select branch_id into v_branch_id from %1$I.rooms where room_id = p_room_id;
        if v_branch_id is null then
          raise exception 'Room %% not found', p_room_id;
        end if;
        v_finish_by := (now() + interval '4 hours')::time;
        insert into %1$I.daily_tasks (assignment_id, task_name, finish_by, room_id, branch_id)
        values (p_assignment_id, p_task_name, v_finish_by, p_room_id, v_branch_id);
      end $$;

      revoke all on function %1$I.create_room_cleaning_task(text, bigint, text) from public, anon, authenticated;
      grant execute on function %1$I.create_room_cleaning_task(text, bigint, text) to authenticated;
    $ddl$, s);
  end loop;
end $do$;

notify pgrst, 'reload schema';