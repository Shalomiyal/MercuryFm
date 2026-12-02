-- Guest registration records and atomic room check-in for every tenant.
-- The media_kind_check replacement only widens the allowed values; it does not
-- remove or rewrite existing media rows.

create or replace function public.check_in_room(
  p_actor_id uuid,
  p_submission_id uuid,
  p_room_id text,
  p_guest_name text,
  p_id_number text,
  p_phone text,
  p_address text,
  p_emergency_contact text,
  p_car_reg text,
  p_visit_reason text,
  p_check_in_at timestamptz,
  p_check_out_at timestamptz,
  p_amount numeric,
  p_currency text,
  p_payment_status text,
  p_terms_accepted boolean,
  p_terms_version text,
  p_bill_media_id uuid,
  p_id_media_id uuid,
  p_signature_media_id uuid,
  p_extra_guests jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_role public.user_role;
  v_schema text;
  v_admin_active boolean;
  v_existing_id uuid;
  v_existing_registration text;
  v_existing_status_id bigint;
  v_existing_actor uuid;
  v_current_status text;
  v_media_valid boolean;
  v_currency text;
  v_extra_guests jsonb := coalesce(p_extra_guests, '[]'::jsonb);
  v_guest jsonb;
  v_guest_name text;
  v_guest_id_number text;
  v_guest_order integer := 0;
  v_registration_date date;
  v_last_number integer;
  v_registration_no text;
  v_status_history_id bigint;
  v_check_in_id uuid;
begin
  if p_actor_id is null or p_submission_id is null then
    raise exception 'A verified user and submission ID are required.';
  end if;

  select profile.role, organization.schema_name
    into v_role, v_schema
    from public.profiles profile
    join public.organizations organization on organization.id = profile.org_id
   where profile.id = p_actor_id
     and profile.role in ('org_admin', 'admin')
     and organization.is_active;

  if v_schema is null then
    raise exception 'Only active organization admins can check in a room.';
  end if;

  if v_role = 'admin' then
    execute format(
      'select exists (select 1 from %I.members where id = $1 and role = ''admin'' and is_active)',
      v_schema
    )
      into v_admin_active
      using p_actor_id;
    if not coalesce(v_admin_active, false) then
      raise exception 'The organization admin account is inactive.';
    end if;
  end if;

  if p_room_id is null or length(btrim(p_room_id)) = 0 then
    raise exception 'Room ID is required.';
  end if;
  if p_guest_name is null or length(btrim(p_guest_name)) not between 1 and 150 then
    raise exception 'Guest name is required and must be at most 150 characters.';
  end if;
  if p_id_number is null or length(btrim(p_id_number)) not between 1 and 40 then
    raise exception 'NIC or passport number is required and must be at most 40 characters.';
  end if;
  if p_phone is null or length(btrim(p_phone)) not between 1 and 20 then
    raise exception 'Phone number is required and must be at most 20 characters.';
  end if;
  if p_address is not null and length(p_address) > 500 then
    raise exception 'Address must be at most 500 characters.';
  end if;
  if p_emergency_contact is not null and length(p_emergency_contact) > 150 then
    raise exception 'Emergency contact must be at most 150 characters.';
  end if;
  if p_car_reg is not null and length(p_car_reg) > 32 then
    raise exception 'Vehicle registration must be at most 32 characters.';
  end if;
  if p_visit_reason is not null and p_visit_reason not in ('business', 'holiday', 'other') then
    raise exception 'Invalid visit reason.';
  end if;
  if p_check_in_at is null or p_check_out_at is null or p_check_out_at <= p_check_in_at then
    raise exception 'Check-out must be later than check-in.';
  end if;
  if p_amount is null or p_amount < 0 then
    raise exception 'Amount must be zero or greater.';
  end if;
  if p_payment_status is null or p_payment_status not in ('paid', 'partial', 'pending') then
    raise exception 'Invalid payment status.';
  end if;
  if p_terms_accepted is distinct from true then
    raise exception 'Terms must be accepted.';
  end if;
  if p_terms_version is null or length(btrim(p_terms_version)) not between 1 and 100 then
    raise exception 'Terms version is required.';
  end if;
  if p_bill_media_id is null or p_signature_media_id is null then
    raise exception 'The Bill photo and customer signature are required.';
  end if;
  if jsonb_typeof(v_extra_guests) is distinct from 'array' then
    raise exception 'Additional guests must be an array.';
  end if;
  if jsonb_array_length(v_extra_guests) > 6 then
    raise exception 'At most six additional guests may be registered.';
  end if;

  v_currency := upper(btrim(coalesce(p_currency, 'LKR')));
  if v_currency !~ '^[A-Z]{3}$' then
    raise exception 'Currency must be a three-letter code.';
  end if;

  for v_guest in select value from jsonb_array_elements(v_extra_guests)
  loop
    if jsonb_typeof(v_guest) is distinct from 'object' then
      raise exception 'Each additional guest must be an object.';
    end if;
    v_guest_name := btrim(coalesce(v_guest ->> 'name', ''));
    v_guest_id_number := nullif(btrim(coalesce(v_guest ->> 'id_number', '')), '');
    if length(v_guest_name) not between 1 and 150 then
      raise exception 'Additional guest names are required and must be at most 150 characters.';
    end if;
    if v_guest_id_number is not null and length(v_guest_id_number) > 40 then
      raise exception 'Additional guest ID numbers must be at most 40 characters.';
    end if;
  end loop;

  perform pg_advisory_xact_lock(hashtextextended(p_submission_id::text, 0));

  execute format(
    'select id, registration_no, status_history_id, created_by from %I.check_ins where submission_id = $1',
    v_schema
  )
    into v_existing_id, v_existing_registration, v_existing_status_id, v_existing_actor
    using p_submission_id;

  if v_existing_id is not null then
    if v_existing_actor is distinct from p_actor_id then
      raise exception 'Submission ID is already in use.';
    end if;
    return jsonb_build_object(
      'checkInId', v_existing_id,
      'registrationNo', v_existing_registration,
      'statusHistoryId', v_existing_status_id
    );
  end if;

  execute format(
    'select exists (select 1 from %I.media where id = $1 and kind = ''photo'' and complete)',
    v_schema
  )
    into v_media_valid
    using p_bill_media_id;
  if not coalesce(v_media_valid, false) then
    raise exception 'The Bill photo is not available in this organization.';
  end if;

  if p_id_media_id is not null then
    execute format(
      'select exists (select 1 from %I.media where id = $1 and kind = ''photo'' and complete)',
      v_schema
    )
      into v_media_valid
      using p_id_media_id;
    if not coalesce(v_media_valid, false) then
      raise exception 'The guest ID photo is not available in this organization.';
    end if;
  end if;

  execute format(
    'select exists (select 1 from %I.media where id = $1 and kind = ''signature'' and complete)',
    v_schema
  )
    into v_media_valid
    using p_signature_media_id;
  if not coalesce(v_media_valid, false) then
    raise exception 'The customer signature is not available in this organization.';
  end if;

  execute format(
    'select current_status::text from %I.rooms where room_id = $1 for update',
    v_schema
  )
    into v_current_status
    using p_room_id;
  if v_current_status is distinct from 'ready' then
    raise exception 'Room must be Ready before check-in.';
  end if;

  v_registration_date := (p_check_in_at at time zone 'Asia/Colombo')::date;
  execute format($query$
    insert into %1$I.check_in_registration_counters as counter (check_in_date, last_number)
    values ($1, 1)
    on conflict (check_in_date)
    do update set last_number = counter.last_number + 1
    returning last_number
  $query$, v_schema)
    into v_last_number
    using v_registration_date;

  if v_last_number > 9999 then
    raise exception 'Registration number limit reached for this date.';
  end if;
  v_registration_no := 'MFM-' || to_char(v_registration_date, 'YYYYMMDD') || '-' ||
    lpad(v_last_number::text, 4, '0');

  execute format($query$
    insert into %1$I.room_status_history
      (room_id, status, status_time, created_by, media_id)
    values ($1, 'check_in', $2, $3, $4)
    returning id
  $query$, v_schema)
    into v_status_history_id
    using p_room_id, p_check_in_at, p_actor_id, p_bill_media_id;

  execute format($query$
    insert into %1$I.check_ins (
      submission_id, room_id, status_history_id, registration_no,
      guest_name, id_number, phone, address, emergency_contact, car_reg,
      visit_reason, check_in_at, check_out_at, amount, currency, payment_status,
      terms_accepted, terms_version, bill_media_id, id_media_id,
      signature_media_id, created_by
    )
    values (
      $1, $2, $3, $4,
      btrim($5), btrim($6), btrim($7), nullif(btrim($8), ''),
      nullif(btrim($9), ''), nullif(btrim($10), ''), $11, $12, $13, $14, $15,
      $16, true, btrim($17), $18, $19, $20, $21
    )
    returning id
  $query$, v_schema)
    into v_check_in_id
    using
      p_submission_id, p_room_id, v_status_history_id, v_registration_no,
      p_guest_name, p_id_number, p_phone, p_address, p_emergency_contact,
      p_car_reg, p_visit_reason, p_check_in_at, p_check_out_at, p_amount,
      v_currency, p_payment_status, p_terms_version, p_bill_media_id,
      p_id_media_id, p_signature_media_id, p_actor_id;

  for v_guest in select value from jsonb_array_elements(v_extra_guests)
  loop
    v_guest_order := v_guest_order + 1;
    execute format(
      'insert into %I.check_in_guests (check_in_id, name, id_number, sort_order) values ($1, $2, $3, $4)',
      v_schema
    )
      using
        v_check_in_id,
        btrim(v_guest ->> 'name'),
        nullif(btrim(coalesce(v_guest ->> 'id_number', '')), ''),
        v_guest_order;
  end loop;

  return jsonb_build_object(
    'checkInId', v_check_in_id,
    'registrationNo', v_registration_no,
    'statusHistoryId', v_status_history_id
  );
end;
$function$;

revoke all on function public.check_in_room(
  uuid, uuid, text, text, text, text, text, text, text, text,
  timestamptz, timestamptz, numeric, text, text, boolean, text,
  uuid, uuid, uuid, jsonb
) from public, anon, authenticated;
grant execute on function public.check_in_room(
  uuid, uuid, text, text, text, text, text, text, text, text,
  timestamptz, timestamptz, numeric, text, text, boolean, text,
  uuid, uuid, uuid, jsonb
) to service_role;

do $migration$
declare
  tenant record;
  s text;
begin
  for tenant in
    select schema_name from public.organizations order by schema_name
  loop
    s := tenant.schema_name;
    if to_regnamespace(s) is null then
      continue;
    end if;
    if to_regclass(format('%I.media', s)) is null then
      raise exception 'Tenant schema % is missing its media table.', s;
    end if;
    if to_regclass(format('%I.room_status_history', s)) is null then
      raise exception 'Tenant schema % is missing its room_status_history table.', s;
    end if;

    execute format(
      'alter table %I.room_status_history add column if not exists media_id uuid',
      s
    );
    if not exists (
      select 1
        from pg_constraint
       where conrelid = to_regclass(format('%I.room_status_history', s))
         and conname = 'room_status_history_media_id_fkey'
    ) then
      execute format(
        'alter table %I.room_status_history add constraint room_status_history_media_id_fkey foreign key (media_id) references %I.media(id) on delete set null',
        s, s
      );
    end if;

    execute format('alter table %I.media drop constraint if exists media_kind_check', s);
    execute format(
      'alter table %I.media add constraint media_kind_check check (kind in (''photo'', ''video'', ''signature''))',
      s
    );

    execute format($ddl$
      create table if not exists %1$I.check_in_registration_counters (
        check_in_date date primary key,
        last_number integer not null check (last_number > 0)
      );

      create table if not exists %1$I.check_ins (
        id uuid primary key default gen_random_uuid(),
        submission_id uuid not null unique,
        room_id text not null references %1$I.rooms(room_id),
        status_history_id bigint not null unique references %1$I.room_status_history(id),
        registration_no text not null unique,
        guest_name text not null,
        id_number text not null,
        phone text not null,
        address text,
        emergency_contact text,
        car_reg text,
        visit_reason text check (visit_reason in ('business', 'holiday', 'other')),
        check_in_at timestamptz not null,
        check_out_at timestamptz not null,
        amount numeric(12,2) not null check (amount >= 0),
        currency text not null default 'LKR',
        payment_status text not null default 'pending'
          check (payment_status in ('paid', 'partial', 'pending')),
        terms_accepted boolean not null check (terms_accepted),
        terms_version text not null,
        bill_media_id uuid not null references %1$I.media(id),
        id_media_id uuid references %1$I.media(id),
        signature_media_id uuid not null references %1$I.media(id),
        created_by uuid references public.profiles(id) on delete set null,
        created_at timestamptz not null default now(),
        check (check_out_at > check_in_at)
      );

      create index if not exists check_ins_room_created_at_idx
        on %1$I.check_ins (room_id, created_at desc);

      create table if not exists %1$I.check_in_guests (
        id uuid primary key default gen_random_uuid(),
        check_in_id uuid not null references %1$I.check_ins(id) on delete cascade,
        name text not null,
        id_number text,
        sort_order integer not null default 0 check (sort_order >= 0),
        unique (check_in_id, sort_order)
      );

      create index if not exists check_in_guests_check_in_idx
        on %1$I.check_in_guests (check_in_id, sort_order);

      alter table %1$I.check_in_registration_counters enable row level security;
      alter table %1$I.check_ins enable row level security;
      alter table %1$I.check_in_guests enable row level security;
      revoke all on %1$I.check_in_registration_counters from authenticated, anon;
      grant select on %1$I.check_ins, %1$I.check_in_guests to authenticated;
    $ddl$, s);

    if not exists (
      select 1 from pg_policies
       where schemaname = s and tablename = 'check_ins'
         and policyname = 'check_ins_admin_select'
    ) then
      execute format(
        'create policy check_ins_admin_select on %I.check_ins for select to authenticated using (public.is_org_staff(%L))',
        s, s
      );
    end if;
    if not exists (
      select 1 from pg_policies
       where schemaname = s and tablename = 'check_ins'
         and policyname = 'check_ins_admin_insert'
    ) then
      execute format(
        'create policy check_ins_admin_insert on %I.check_ins for insert to authenticated with check (public.is_org_staff(%L))',
        s, s
      );
    end if;
    if not exists (
      select 1 from pg_policies
       where schemaname = s and tablename = 'check_in_guests'
         and policyname = 'check_in_guests_admin_select'
    ) then
      execute format(
        'create policy check_in_guests_admin_select on %I.check_in_guests for select to authenticated using (public.is_org_staff(%L))',
        s, s
      );
    end if;
    if not exists (
      select 1 from pg_policies
       where schemaname = s and tablename = 'check_in_guests'
         and policyname = 'check_in_guests_admin_insert'
    ) then
      execute format(
        'create policy check_in_guests_admin_insert on %I.check_in_guests for insert to authenticated with check (public.is_org_staff(%L))',
        s, s
      );
    end if;
    if not exists (
      select 1 from pg_policies
       where schemaname = s and tablename = 'media'
         and policyname = 'media_insert_null_creator'
    ) then
      execute format(
        'create policy media_insert_null_creator on %I.media for insert to authenticated with check (public.is_org_staff(%L) and created_by is null)',
        s, s
      );
    end if;
    if not exists (
      select 1 from pg_policies
       where schemaname = s and tablename = 'media'
         and policyname = 'media_insert_admin_restrictive'
    ) then
      execute format(
        'create policy media_insert_admin_restrictive on %I.media as restrictive for insert to authenticated with check (created_by = auth.uid() or (created_by is null and public.is_org_staff(%L)))',
        s, s
      );
    end if;
  end loop;
end;
$migration$;

notify pgrst, 'reload schema';
