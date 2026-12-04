-- Organization admins can assign pages to role-eligible users without opening those pages themselves.
create or replace function public.set_user_page_access(
  p_actor_id uuid,
  p_target_user_id uuid,
  p_organization_id uuid,
  p_page_ids uuid[]
) returns void
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_actor_org uuid;
  v_actor_role public.user_role;
  v_target_org uuid;
  v_target_role public.user_role;
  v_page record;
  v_default boolean;
  v_current boolean;
  v_desired boolean;
  v_existing_effect text;
begin
  if p_page_ids is null or cardinality(p_page_ids) > 100
     or cardinality(p_page_ids) <> (
       select count(distinct page_id) from unnest(p_page_ids) as selected(page_id)
     ) then
    raise exception 'Invalid page selection' using errcode = '22023';
  end if;

  select role, org_id into v_actor_role, v_actor_org
    from public.profiles
   where id = p_actor_id;
  if v_actor_role <> 'org_admin' or v_actor_org is distinct from p_organization_id then
    raise exception 'Organization admin access required' using errcode = '42501';
  end if;

  select role, org_id into v_target_role, v_target_org
    from public.profiles
   where id = p_target_user_id
   for update;
  if v_target_role not in ('admin', 'cleaner')
     or v_target_org is distinct from p_organization_id
     or p_target_user_id = p_actor_id then
    raise exception 'Target user is not eligible' using errcode = '42501';
  end if;

  if not exists (
    select 1 from public.organizations
     where id = p_organization_id and is_active
  ) then
    raise exception 'Organization is unavailable' using errcode = '42501';
  end if;

  if exists (
    select 1
      from unnest(p_page_ids) selected(page_id)
      left join public.pages p on p.id = selected.page_id
     where p.id is null
        or not p.is_active
        or not (p.assignable_roles @> array[v_target_role]::public.user_role[])
  ) then
    raise exception 'One or more pages are not assignable' using errcode = '42501';
  end if;

  for v_page in
    select p.id, p.key
      from public.pages p
     where p.is_active
       and p.assignable_roles @> array[v_target_role]::public.user_role[]
  loop
    select exists (
      select 1 from public.role_default_pages d
       where d.role = v_target_role and d.page_id = v_page.id
    ) into v_default;

    select a.effect into v_existing_effect
      from public.user_page_access a
     where a.user_id = p_target_user_id
       and a.page_id = v_page.id
       and a.organization_id = p_organization_id;
    v_current := case
      when found then v_existing_effect = 'grant'
      else v_default
    end;
    v_desired := v_page.id = any(p_page_ids);

    if v_current is distinct from v_desired then
      insert into public.user_page_access (
        user_id, page_id, organization_id, granted_by, effect
      ) values (
        p_target_user_id, v_page.id, p_organization_id, p_actor_id,
        case when v_desired then 'grant' else 'revoke' end
      )
      on conflict (user_id, page_id) do update
        set organization_id = excluded.organization_id,
            granted_by = excluded.granted_by,
            effect = excluded.effect,
            created_at = now();

      insert into public.audit_log (
        actor_id, action, org_id, target_user_id, page_id, metadata
      ) values (
        p_actor_id,
        case when v_desired then 'page_access_granted' else 'page_access_revoked' end,
        p_organization_id,
        p_target_user_id,
        v_page.id,
        jsonb_build_object('page_key', v_page.key)
      );
    elsif v_existing_effect is not null and v_desired = v_default then
      delete from public.user_page_access
       where user_id = p_target_user_id
         and page_id = v_page.id
         and organization_id = p_organization_id;
    end if;

    v_existing_effect := null;
  end loop;
end;
$$;

revoke all on function public.set_user_page_access(uuid, uuid, uuid, uuid[])
  from public, anon, authenticated;
grant execute on function public.set_user_page_access(uuid, uuid, uuid, uuid[])
  to service_role;

notify pgrst, 'reload schema';
