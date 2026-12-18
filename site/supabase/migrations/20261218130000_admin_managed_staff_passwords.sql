-- Organization staff accounts are admin-managed: no email-code verification
-- and no forced/self-service password change.
update public.profiles
   set email_verified = true,
       must_change_password = case
         when role = 'org_admin' then false
         else null
       end
 where org_id is not null
   and role in ('org_admin', 'admin', 'cleaner');

do $do$
declare
  v_schema text;
begin
  for v_schema in
    select schema_name
      from public.organizations
     where schema_name is not null
  loop
    if to_regclass(format('%I.members', v_schema)) is not null then
      execute format(
        'update %I.members set must_change_password = false where must_change_password is distinct from false',
        v_schema
      );
    end if;
  end loop;
end
$do$;

notify pgrst, 'reload schema';
