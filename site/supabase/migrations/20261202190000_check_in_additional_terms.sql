-- Persist optional admin-defined terms on each tenant's guest check-ins.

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
        'alter table %I.check_ins add column if not exists additional_terms text',
        tenant_schema
      );
    end if;
  end loop;
end;
$migration$;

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
  p_payment_status text,
  p_terms_accepted boolean,
  p_terms_version text,
  p_bill_media_id uuid,
  p_id_media_id uuid,
  p_signature_media_id uuid,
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
  v_existing_id uuid;
  v_existing_terms text;
  v_additional_terms text := nullif(btrim(coalesce(p_additional_terms, '')), '');
  v_result jsonb;
begin
  if length(coalesce(v_additional_terms, '')) > 1000 then
    raise exception 'Additional terms must be at most 1000 characters.';
  end if;

  select organization.schema_name
    into v_schema
    from public.profiles profile
    join public.organizations organization on organization.id = profile.org_id
   where profile.id = p_actor_id
     and profile.role in ('org_admin', 'admin')
     and organization.is_active;

  if v_schema is not null then
    perform pg_advisory_xact_lock(hashtextextended(p_submission_id::text, 0));
    execute format(
      'select id, additional_terms from %I.check_ins where submission_id = $1',
      v_schema
    ) into v_existing_id, v_existing_terms using p_submission_id;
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
    p_payment_status,
    p_terms_accepted,
    p_terms_version,
    p_bill_media_id,
    p_id_media_id,
    p_signature_media_id,
    p_extra_guests
  );

  if v_schema is null then
    raise exception 'Only active organization admins can check in a room.';
  end if;

  if v_existing_id is null then
    execute format(
      'update %I.check_ins set additional_terms = $1 where id = $2',
      v_schema
    ) using v_additional_terms, (v_result ->> 'checkInId')::uuid;
  elsif v_existing_terms is distinct from v_additional_terms then
    raise exception 'Additional terms conflict with the existing submission.';
  end if;

  return v_result;
end;
$function$;

revoke all on function public.check_in_room_with_terms(
  uuid, uuid, text, text, text, text, text, text, text, text,
  timestamptz, timestamptz, numeric, text, text, boolean, text,
  uuid, uuid, uuid, text, jsonb
) from public, anon, authenticated;
grant execute on function public.check_in_room_with_terms(
  uuid, uuid, text, text, text, text, text, text, text, text,
  timestamptz, timestamptz, numeric, text, text, boolean, text,
  uuid, uuid, uuid, text, jsonb
) to service_role;

notify pgrst, 'reload schema';
