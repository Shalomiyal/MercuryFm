-- Keep role defaults unchanged while allowing org admins to grant any
-- organization page to an admin or cleaner, except Access Management.
update public.pages
   set assignable_roles = array['org_admin','admin','cleaner']::public.user_role[]
 where key in (
   'dashboard',
   'room-tasks',
   'bookings',
   'task-management',
   'task-tracking',
   'task-feed',
   'staff-users',
   'room-setup',
   'cleaner-tasks',
   'cleaner-history'
 );

-- A page grant also permits reading that page's tenant data. Existing write
-- policies remain in force, so role-specific mutations are not widened here.
create or replace function public.apply_page_access_policies_to_schema(p_schema text)
returns void
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_table text;
  v_page_keys text[];
begin
  if not exists (
    select 1 from public.organizations o where o.schema_name = p_schema
  ) then
    raise exception 'Unknown organization schema';
  end if;

  for v_table, v_page_keys in
    select policy.table_name, policy.page_keys
      from (values
        ('members', array['dashboard','room-tasks','bookings','task-management','task-tracking','task-feed','staff-users','cleaner-tasks','cleaner-history']::text[]),
        ('branches', array['dashboard','room-tasks','bookings','task-management','room-setup','cleaner-tasks']::text[]),
        ('rooms', array['dashboard','room-tasks','bookings','task-management','room-setup','cleaner-tasks']::text[]),
        ('room_status_history', array['dashboard','room-tasks','task-feed','cleaner-tasks','cleaner-history']::text[]),
        ('task_templates', array['task-management']::text[]),
        ('template_tasks', array['task-management']::text[]),
        ('task_fields', array['task-management']::text[]),
        ('daily_assignments', array['dashboard','room-tasks','task-management','task-tracking','cleaner-tasks','cleaner-history']::text[]),
        ('daily_tasks', array['dashboard','room-tasks','task-management','task-tracking','cleaner-tasks','cleaner-history']::text[]),
        ('daily_task_field_values', array['task-management','cleaner-tasks','cleaner-history']::text[]),
        ('task_runs', array['dashboard','bookings','task-tracking','task-feed','cleaner-tasks','cleaner-history']::text[]),
        ('media', array['bookings','room-tasks','task-tracking','task-feed','cleaner-tasks','cleaner-history']::text[]),
        ('check_ins', array['bookings']::text[]),
        ('check_in_guests', array['bookings']::text[])
      ) as policy(table_name, page_keys)
  loop
    if to_regclass(format('%I.%I', p_schema, v_table)) is not null then
      if not exists (
        select 1 from pg_policies
         where schemaname = p_schema
           and tablename = v_table
           and policyname = 'page_access_gate'
      ) then
        execute format(
          'create policy page_access_gate on %I.%I as restrictive for all to authenticated using (public.has_any_page_access(%L::text[])) with check (public.has_any_page_access(%L::text[]))',
          p_schema, v_table, v_page_keys::text, v_page_keys::text
        );
      end if;

      if not exists (
        select 1 from pg_policies
         where schemaname = p_schema
           and tablename = v_table
           and policyname = 'page_access_read'
      ) then
        execute format(
          'create policy page_access_read on %I.%I for select to authenticated using (public.in_org(%L) and public.has_any_page_access(%L::text[]))',
          p_schema, v_table, p_schema, v_page_keys::text
        );
      end if;
    end if;
  end loop;
end;
$$;

create or replace function public.tenant_users(p_schema text)
returns table (
  id uuid,
  full_name text,
  nic text,
  phone text,
  role text,
  is_active boolean,
  must_change_password boolean,
  created_at timestamptz
)
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  if public.my_schema() is distinct from p_schema
     or not public.has_page_access('staff-users') then
    raise exception 'Staff page access required' using errcode = '42501';
  end if;
  return query execute format($query$
    select m.id, m.full_name, m.nic, m.phone, m.role,
           m.is_active, m.must_change_password, m.created_at
      from %1$I.members m
     union all
    select p.id, p.full_name, p.nic, null::text, p.role::text,
           true, p.must_change_password, now()
      from public.profiles p
      join public.organizations o on o.id = p.org_id
     where o.schema_name = %1$L and p.role = 'org_admin'
     order by 2
  $query$, p_schema);
end;
$$;

revoke all on function public.apply_page_access_policies_to_schema(text)
  from public, anon, authenticated;
grant execute on function public.apply_page_access_policies_to_schema(text)
  to service_role;
revoke all on function public.tenant_users(text) from public, anon;
grant execute on function public.tenant_users(text) to authenticated;

do $migration$
begin
  if to_regclass('storage.objects') is not null
     and not exists (
       select 1 from pg_policies
        where schemaname = 'storage'
          and tablename = 'objects'
          and policyname = 'work_media_page_access_read'
     ) then
    execute $policy$
      create policy work_media_page_access_read on storage.objects
        for select to authenticated
        using (
          bucket_id = 'work-media'
          and (storage.foldername(name))[1] = public.my_schema()
          and case
            when (storage.foldername(name))[3] = 'rooms' then
              public.has_any_page_access(array['room-tasks','bookings']::text[])
            else
              public.has_any_page_access(array[
                'cleaner-tasks','cleaner-history','task-feed',
                'task-tracking','bookings','room-tasks'
              ]::text[])
          end
        )
    $policy$;
  end if;
end
$migration$;

do $migration$
declare
  tenant_schema text;
begin
  for tenant_schema in
    select schema_name from public.organizations where schema_name is not null
  loop
    perform public.apply_page_access_policies_to_schema(tenant_schema);
  end loop;
end
$migration$;

notify pgrst, 'reload schema';
