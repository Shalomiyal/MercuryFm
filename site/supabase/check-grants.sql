-- Check grants on profiles table in the tenant schema
select grantee, privilege_type 
from information_schema.table_privileges 
where table_schema = 'org_mercuryfm' 
and table_name = 'profiles';

-- Check current pgrst.db_schemas setting
select rolname, rolconfig 
from pg_roles 
where rolname = 'authenticator';