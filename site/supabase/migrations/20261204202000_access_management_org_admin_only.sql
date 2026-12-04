-- Access Management is restricted to organization admins.
update public.pages
   set assignable_roles = array['org_admin']::public.user_role[]
 where key = 'access-management';

delete from public.role_default_pages rdp
 using public.pages p
 where rdp.page_id = p.id
   and rdp.role <> 'org_admin'
   and p.key = 'access-management';

notify pgrst, 'reload schema';
