-- Cleaner-only pages must not be available in organization-admin navigation or access grants.
update public.pages
   set assignable_roles = array['cleaner']::public.user_role[]
 where key in ('cleaner-tasks', 'cleaner-history');

delete from public.role_default_pages rdp
 using public.pages p
 where rdp.page_id = p.id
   and rdp.role = 'org_admin'
   and p.key in ('cleaner-tasks', 'cleaner-history');

notify pgrst, 'reload schema';
