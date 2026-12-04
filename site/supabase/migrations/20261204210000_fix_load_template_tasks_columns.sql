-- Fix load_template_tasks(bigint) across all existing tenant schemas:
-- template_tasks does not have branch_id/room_id columns (those live on daily_tasks
-- or as __branch__/__room__ entries in task_fields), so selecting t.branch_id failed
-- with "column t.branch_id does not exist" during assign_template_tasks.

do $$
declare
  tenant_schema text;
begin
  for tenant_schema in
    select schema_name
      from public.organizations
     where schema_name like 'org\_%'
     order by schema_name
  loop
    if exists (
      select 1
        from information_schema.tables
       where table_schema = tenant_schema
         and table_name = 'daily_tasks'
    ) then
      execute format($create$
        create or replace function %1$I.load_template_tasks(p_assignment bigint)
        returns void
        language plpgsql
        security definer
        set search_path = %1$I, public, pg_temp
        as $body$
        declare
          v_template bigint;
          v_page_access boolean;
        begin
          if not public.is_org_staff(%2$L) then
            return;
          end if;
          if to_regprocedure('public.has_page_access(text)') is not null then
            execute 'select public.has_page_access($1)'
              into v_page_access using 'task-management';
            if not coalesce(v_page_access, false) then
              raise exception 'Permission denied.' using errcode = '42501';
            end if;
          end if;

          select a.template_id into v_template
            from %1$I.daily_assignments a
           where a.id = p_assignment;
          if v_template is null then
            return;
          end if;

          insert into %1$I.daily_tasks
            (assignment_id, task_name, start_by, finish_by, template_task_id, branch_id, room_id)
          select a.id, t.task_name, t.start_by, t.finish_by, t.id, null::text, null::text
            from %1$I.daily_assignments a
            join %1$I.template_tasks t on t.template_id = a.template_id
           where a.id = p_assignment
           order by t.sort_order;

          insert into %1$I.daily_task_field_values
            (daily_task_id, field_name, field_value, sort_order)
          select dt.id, f.field_name, coalesce(f.default_value, ''), f.sort_order
            from %1$I.daily_tasks dt
            join %1$I.task_fields f on f.task_id = dt.template_task_id
           where dt.assignment_id = p_assignment
             and not exists (
               select 1 from %1$I.daily_task_field_values v
                where v.daily_task_id = dt.id and v.field_name = f.field_name
             );
        end;
        $body$;
      $create$, tenant_schema, tenant_schema);
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';
