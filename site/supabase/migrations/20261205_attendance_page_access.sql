-- Register the new "Attendance" page for org_admin and admin only.
-- Additive and safe to re-run. Does not touch get_attendance or any other function.
-- Run in the Supabase SQL Editor, then PostgREST reloads the schema (see notify below).

insert into public.pages (key, name, route, description, assignable_roles)
values
  ('attendance', 'Attendance', '/admin/attendance', 'Staff attendance, hours worked, and locations', array['org_admin','admin']::public.user_role[])
on conflict (key) do update
  set name = excluded.name,
      route = excluded.route,
      description = excluded.description,
      assignable_roles = excluded.assignable_roles;

insert into public.role_default_pages (role, page_id)
select defaults.role::public.user_role, p.id
  from (values
    ('org_admin', 'attendance'),
    ('admin', 'attendance')
  ) as defaults(role, page_key) 
  join public.pages p on p.key = defaults.page_key
on conflict do nothing;

notify pgrst, 'reload schema';