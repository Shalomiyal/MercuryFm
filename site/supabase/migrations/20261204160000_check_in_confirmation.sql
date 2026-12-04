-- Store the selected check-in confirmer separately from the authenticated actor.

do $migration$
declare
  tenant_schema text;
begin
  for tenant_schema in
    select schema_name
      from public.organizations
     where schema_name is not null
  loop
    if to_regclass(format('%I.check_ins', tenant_schema)) is not null then
      execute format(
        'alter table %I.check_ins add column if not exists check_in_confirmed_by uuid references public.profiles(id) on delete set null',
        tenant_schema
      );
    end if;
  end loop;
end;
$migration$;

drop function if exists public.check_in_room_with_terms(
  uuid, uuid, text, text, text, text, text, text, text, text,
  timestamptz, timestamptz, numeric, text, text, boolean, text,
  uuid, uuid, uuid, text, jsonb
);

create function public.check_in_room_with_terms(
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
  p_payment_method text,
  p_terms_accepted boolean,
  p_terms_version text,
  p_bill_media_id uuid,
  p_id_media_id uuid,
  p_signature_media_id uuid,
  p_check_in_confirmed_by uuid,
  p_additional_terms text,
  p_extra_guests jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_schema text;
  v_org_id uuid;
  v_existing_id uuid;
  v_existing_terms text;
  v_existing_payment_method text;
  v_existing_confirmed_by uuid;
  v_confirmed_by_is_member boolean;
  v_additional_terms text := nullif(btrim(coalesce(p_additional_terms, '')), '');
  v_result jsonb;
begin
  if p_payment_method is null or p_payment_method not in (
    'cash', 'online_payment', 'card_payment', 'bank_transfer', 'other'
  ) then
    raise exception 'Invalid payment method.';
  end if;
  if length(coalesce(v_additional_terms, '')) > 1000 then
    raise exception 'Additional terms must be at most 1000 characters.';
  end if;
  if p_check_in_confirmed_by is null then
    raise exception 'A check-in confirmer is required.';
  end if;

  select organization.schema_name, organization.id
    into v_schema, v_org_id
    from public.profiles profile
    join public.organizations organization on organization.id = profile.org_id
   where profile.id = p_actor_id
     and profile.role in ('org_admin', 'admin')
     and organization.is_active;

  if v_schema is null then
    raise exception 'Only active organization admins can check in a room.';
  end if;

  execute format(
    'select exists (
       select 1 from %I.members tenant_member
        where tenant_member.id = $1 and tenant_member.is_active
     ) or exists (
       select 1 from public.profiles profile
        where profile.id = $1 and profile.org_id = $2 and profile.role = ''org_admin''
     )',
    v_schema
  ) into v_confirmed_by_is_member using p_check_in_confirmed_by, v_org_id;

  if not v_confirmed_by_is_member then
    raise exception 'Check-in confirmer must be an active user in this organization.';
  end if;

  if p_submission_id is not null then
    perform pg_advisory_xact_lock(hashtextextended(p_submission_id::text, 0));
    execute format(
      'select id, additional_terms, payment_status, check_in_confirmed_by
         from %I.check_ins where submission_id = $1',
      v_schema
    ) into v_existing_id, v_existing_terms, v_existing_payment_method, v_existing_confirmed_by
      using p_submission_id;
  end if;

  v_result := public.check_in_room(
    p_actor_id,
    p_submission_id,
    p_room_id,
    p_guest_name,
    p_id_number,
    p_phone,
    p_address,
    p_emergency_contact,
    p_car_reg,
    p_visit_reason,
    p_check_in_at,
    p_check_out_at,
    p_amount,
    p_currency,
    p_payment_status => 'pending',
    p_terms_accepted => p_terms_accepted,
    p_terms_version => p_terms_version,
    p_bill_media_id => p_bill_media_id,
    p_id_media_id => p_id_media_id,
    p_signature_media_id => p_signature_media_id,
    p_extra_guests => p_extra_guests
  );

  if v_existing_id is null then
    execute format(
      'update %I.check_ins
          set payment_status = $1,
              additional_terms = $2,
              check_in_confirmed_by = $3
        where id = $4',
      v_schema
    ) using
      p_payment_method,
      v_additional_terms,
      p_check_in_confirmed_by,
      (v_result ->> 'checkInId')::uuid;
  elsif v_existing_terms is distinct from v_additional_terms
     or v_existing_payment_method is distinct from p_payment_method
     or v_existing_confirmed_by is distinct from p_check_in_confirmed_by then
    raise exception 'Submission ID is already in use.';
  end if;

  return v_result;
end;
$function$;

revoke all on function public.check_in_room_with_terms(
  uuid, uuid, text, text, text, text, text, text, text, text,
  timestamptz, timestamptz, numeric, text, text, boolean, text,
  uuid, uuid, uuid, uuid, text, jsonb
) from public, anon, authenticated;
grant execute on function public.check_in_room_with_terms(
  uuid, uuid, text, text, text, text, text, text, text, text,
  timestamptz, timestamptz, numeric, text, text, boolean, text,
  uuid, uuid, uuid, uuid, text, jsonb
) to service_role;

notify pgrst, 'reload schema';
