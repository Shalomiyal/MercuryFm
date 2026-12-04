-- Provision tenant schema for existing org without deleting
-- Run this in Supabase SQL Editor

do $$
declare
  v_slug text := 'mercuryfm';  -- your org slug
  v_schema text;
  v_org_id uuid;
begin
  -- Get org info
  select schema_name, id into v_schema, v_org_id
    from public.organizations
   where slug = v_slug;

  if v_schema is null then
    raise exception 'Organization with slug % not found', v_slug;
  end if;

  -- Create the tenant schema if it doesn't exist
  execute format('create schema if not exists %I', v_schema);

  -- Grant usage to authenticated
  execute format('grant usage on schema %I to authenticated', v_schema);

  -- Run the provisioning logic for this specific org
  perform public.ensure_tenant_members(v_schema, v_org_id);
  perform public.apply_work_media_to_schema(v_schema);
  perform public.refresh_exposed_schemas();

  raise notice 'Schema % provisioned for org %', v_schema, v_org_id;
end $$;

notify pgrst, 'reload schema';