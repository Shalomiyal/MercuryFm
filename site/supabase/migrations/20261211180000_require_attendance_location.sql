-- Require valid GPS coordinates for staff shift check-in and check-out.
do $do$
declare
  s text;
begin
  for s in select schema_name from public.organizations where schema_name like 'org\_%'
  loop
    if to_regclass(quote_ident(s) || '.staff_attendance') is null then continue; end if;
    execute format($ddl$
      create or replace function %1$I.require_attendance_location()
      returns trigger
      language plpgsql
      security definer
      set search_path = pg_catalog, public
      as $trigger$
      begin
        if tg_op = 'INSERT' and (new.check_in_lat is null or new.check_in_lng is null) then
          raise exception 'Enable location services before checking in.' using errcode = '22023';
        end if;
        if tg_op = 'UPDATE'
           and new.check_out_at is not null
           and old.check_out_at is null
           and (new.check_out_lat is null or new.check_out_lng is null) then
          raise exception 'Enable location services before checking out.' using errcode = '22023';
        end if;
        return new;
      end;
      $trigger$;

      drop trigger if exists trg_require_attendance_location on %1$I.staff_attendance;
      create trigger trg_require_attendance_location
        before insert or update on %1$I.staff_attendance
        for each row execute function %1$I.require_attendance_location();
    $ddl$, s);
  end loop;
end $do$;

notify pgrst, 'reload schema';
