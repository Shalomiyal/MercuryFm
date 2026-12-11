-- Audited admin reset to a room's previous distinct status.
do $do$
declare
  s text;
begin
  for s in select schema_name from public.organizations where schema_name like 'org\_%'
  loop
    if to_regclass(quote_ident(s) || '.rooms') is null then continue; end if;
    execute format($ddl$
      create table if not exists %1$I.room_status_resets (
        id bigint generated always as identity primary key,
        room_id text not null references %1$I.rooms(room_id),
        from_status public.room_status not null,
        to_status public.room_status not null,
        reason text not null check (length(btrim(reason)) between 5 and 500),
        reset_by uuid references public.profiles(id) on delete set null,
        reset_at timestamptz not null default now()
      );
      alter table %1$I.room_status_resets enable row level security;
      drop policy if exists room_status_resets_read on %1$I.room_status_resets;
      create policy room_status_resets_read on %1$I.room_status_resets for select to authenticated
        using (public.is_org_staff(%1$L) or public.has_page_access('room-tasks'));
      grant select on %1$I.room_status_resets to authenticated;
    $ddl$, s);
  end loop;
end $do$;

create or replace function public.reset_room_to_previous_status(
  p_room_id text,
  p_reason text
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
  v_reason text := btrim(coalesce(p_reason, ''));
  v_deleted_booking_id uuid;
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

  execute format('select current_status from %I.rooms where room_id = $1 for update', v_schema)
    into v_current using p_room_id;
  if v_current is null then
    return jsonb_build_object('success', false, 'error', 'Room or current status not found');
  end if;

  execute format(
    'select status from %I.room_status_history
      where room_id = $1 and status is distinct from $2
      order by status_time desc, id desc limit 1',
    v_schema
  ) into v_previous using p_room_id, v_current;

  if v_previous is null then
    return jsonb_build_object('success', false, 'error', 'No previous status is available for this room');
  end if;

  -- Reversing an accidental check-in back to Ready must also remove the active
  -- booking. Dependent guest and exchange rows are removed by their FK cascades.
  if v_current = 'check_in' and v_previous = 'ready' then
    execute format(
      'delete from %1$I.check_ins
        where id = (
          select id from %1$I.check_ins
           where room_id = $1 and checked_out_at is null
           order by check_in_at desc limit 1
        )
        returning id',
      v_schema
    ) into v_deleted_booking_id using p_room_id;
  end if;

  execute format(
    'insert into %I.room_status_history (room_id, status, status_time, created_by)
     values ($1, $2, now(), $3)',
    v_schema
  ) using p_room_id, v_previous, v_user_id;

  execute format(
    'insert into %I.room_status_resets (room_id, from_status, to_status, reason, reset_by)
     values ($1, $2, $3, $4, $5)',
    v_schema
  ) using p_room_id, v_current, v_previous, v_reason, v_user_id;

  return jsonb_build_object(
    'success', true,
    'room_id', p_room_id,
    'from_status', v_current,
    'status', v_previous,
    'reason', v_reason,
    'deleted_booking_id', v_deleted_booking_id
  );
end;
$$;

revoke all on function public.reset_room_to_previous_status(text, text) from public, anon, authenticated;
grant execute on function public.reset_room_to_previous_status(text, text) to authenticated;
notify pgrst, 'reload schema';
