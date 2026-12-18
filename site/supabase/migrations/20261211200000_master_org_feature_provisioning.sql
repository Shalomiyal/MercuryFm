-- Master tenant feature installer. Safe for existing and future organizations.
create or replace function public.apply_current_org_features_to_schema(p_schema text)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if not exists (select 1 from public.organizations where schema_name = p_schema) then
    raise exception 'Unknown organization schema: %', p_schema;
  end if;

  execute format($ddl$
    create table if not exists %1$I.room_exchanges (
      id bigint generated always as identity primary key,
      check_in_id uuid not null references %1$I.check_ins(id) on delete cascade,
      from_room_id text not null references %1$I.rooms(room_id),
      to_room_id text not null references %1$I.rooms(room_id),
      branch_id text not null references %1$I.branches(branch_id),
      reason text not null check (reason in ('guest_dislikes','noise','ac_issue','maintenance','upgrade','downgrade','other')),
      note text,
      rate_difference numeric(12,2) default 0,
      exchanged_by uuid not null references public.profiles(id),
      exchanged_at timestamptz not null default now(),
      clean_status text not null default 'pending' check (clean_status in ('pending','ready','cleaning')),
      resolved_by uuid references public.profiles(id) on delete set null,
      resolved_at timestamptz
    );
    alter table %1$I.room_exchanges add column if not exists clean_status text;
    alter table %1$I.room_exchanges add column if not exists resolved_by uuid references public.profiles(id) on delete set null;
    alter table %1$I.room_exchanges add column if not exists resolved_at timestamptz;
    update %1$I.room_exchanges set clean_status = 'ready' where clean_status is null;
    alter table %1$I.room_exchanges alter column clean_status set default 'pending';
    alter table %1$I.room_exchanges alter column clean_status set not null;
    create index if not exists room_exchanges_check_in_idx on %1$I.room_exchanges(check_in_id);
    create index if not exists room_exchanges_from_room_idx on %1$I.room_exchanges(from_room_id);
    create index if not exists room_exchanges_to_room_idx on %1$I.room_exchanges(to_room_id);
    alter table %1$I.room_exchanges enable row level security;
    drop policy if exists room_exchanges_read on %1$I.room_exchanges;
    create policy room_exchanges_read on %1$I.room_exchanges for select to authenticated
      using (public.is_org_staff(%1$L) or public.has_any_page_access(array['bookings','room-tasks']::text[]));
    drop policy if exists room_exchanges_insert on %1$I.room_exchanges;
    create policy room_exchanges_insert on %1$I.room_exchanges for insert with check (false);
    grant select on %1$I.room_exchanges to authenticated;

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

    create table if not exists %1$I.task_state_resets (
      id bigint generated always as identity primary key,
      daily_task_id bigint not null references %1$I.daily_tasks(id) on delete cascade,
      from_state text not null check (from_state in ('in_progress','completed')),
      to_state text not null check (to_state in ('not_started','in_progress')),
      reason text not null check (length(btrim(reason)) between 5 and 500),
      reset_by uuid references public.profiles(id) on delete set null,
      reset_at timestamptz not null default now()
    );
    alter table %1$I.task_state_resets enable row level security;
    drop policy if exists task_state_resets_read on %1$I.task_state_resets;
    create policy task_state_resets_read on %1$I.task_state_resets for select to authenticated
      using (reset_by = auth.uid() or public.is_org_staff(%1$L));
    grant select on %1$I.task_state_resets to authenticated;

    create or replace function %1$I.require_attendance_location()
    returns trigger language plpgsql security definer set search_path = pg_catalog, public
    as $trigger$
    begin
      if tg_op = 'INSERT' and (new.check_in_lat is null or new.check_in_lng is null) then
        raise exception 'Enable location services before checking in.' using errcode = '22023';
      end if;
      if tg_op = 'UPDATE' and new.check_out_at is not null and old.check_out_at is null
         and (new.check_out_lat is null or new.check_out_lng is null) then
        raise exception 'Enable location services before checking out.' using errcode = '22023';
      end if;
      return new;
    end;
    $trigger$;
    drop trigger if exists trg_require_attendance_location on %1$I.staff_attendance;
    create trigger trg_require_attendance_location before insert or update on %1$I.staff_attendance
      for each row execute function %1$I.require_attendance_location();
  $ddl$, p_schema);
end;
$$;

-- Bring every existing organization up to the current feature level without changing its data.
do $do$
declare s text;
begin
  for s in select schema_name from public.organizations where schema_name is not null
  loop
    perform public.apply_current_org_features_to_schema(s);
  end loop;
end $do$;

-- Extend the existing provisioning wrapper so future organizations receive everything automatically.
create or replace function public.provision_organization(p_name text, p_slug text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org_id uuid;
  v_tenant_schema text;
begin
  v_org_id := public.provision_organization_before_custom_roles(p_name, p_slug);
  select schema_name into v_tenant_schema from public.organizations where id = v_org_id;
  if v_tenant_schema is not null then
    if to_regprocedure('public.apply_page_access_policies_to_schema(text)') is not null then
      perform public.apply_page_access_policies_to_schema(v_tenant_schema);
    end if;
    perform public.apply_custom_roles_to_schema(v_tenant_schema);
    perform public.apply_current_org_features_to_schema(v_tenant_schema);
    perform public.refresh_exposed_schemas();
  end if;
  return v_org_id;
end;
$$;

revoke all on function public.apply_current_org_features_to_schema(text) from public, anon, authenticated;
grant execute on function public.apply_current_org_features_to_schema(text) to service_role;
revoke all on function public.provision_organization(text,text) from public, anon, authenticated;
grant execute on function public.provision_organization(text,text) to service_role;
notify pgrst, 'reload schema';
