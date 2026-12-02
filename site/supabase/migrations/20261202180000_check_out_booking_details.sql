-- Keep actual checkout details attached to the guest check-in record.
-- Existing check-out events are backfilled where they can be matched safely.

do $migration$
declare
  tenant record;
  s text;
begin
  for tenant in
    select schema_name from public.organizations order by schema_name
  loop
    s := tenant.schema_name;
    if to_regnamespace(s) is null then
      continue;
    end if;
    if to_regclass(format('%I.check_ins', s)) is null then
      raise exception 'Tenant schema % is missing its check_ins table. Apply the guest check-in migration first.', s;
    end if;
    if to_regclass(format('%I.room_status_history', s)) is null then
      raise exception 'Tenant schema % is missing its room_status_history table.', s;
    end if;
    if to_regclass(format('%I.media', s)) is null then
      raise exception 'Tenant schema % is missing its media table.', s;
    end if;

    execute format($ddl$
      alter table %1$I.check_ins
        add column if not exists checked_out_at timestamptz,
        add column if not exists check_out_media_id uuid references %1$I.media(id) on delete set null,
        add column if not exists checked_out_by uuid references public.profiles(id) on delete set null;

      create or replace function %1$I.link_room_checkout_to_check_in()
      returns trigger
      language plpgsql
      security definer
      set search_path = pg_catalog, public
      as $function$
      begin
        if new.status = 'check_out' then
          update %1$I.check_ins ci
             set checked_out_at = new.status_time,
                 check_out_media_id = new.media_id,
                 checked_out_by = new.created_by
           where ci.id = (
             select open_check_in.id
               from %1$I.check_ins open_check_in
              where open_check_in.room_id = new.room_id
                and open_check_in.checked_out_at is null
                and open_check_in.check_in_at <= new.status_time
              order by open_check_in.check_in_at desc, open_check_in.created_at desc
              limit 1
           );
        end if;
        return new;
      end
      $function$;
    $ddl$, s);

    if not exists (
      select 1
        from pg_constraint
       where conrelid = to_regclass(format('%I.check_ins', s))
         and conname = 'check_ins_checkout_after_checkin'
    ) then
      execute format(
        'alter table %I.check_ins add constraint check_ins_checkout_after_checkin check (checked_out_at is null or checked_out_at >= check_in_at)',
        s
      );
    end if;

    if not exists (
      select 1
        from pg_trigger
       where tgrelid = to_regclass(format('%I.room_status_history', s))
         and tgname = 'trg_link_room_checkout_to_check_in'
         and not tgisinternal
    ) then
      execute format(
        'create trigger trg_link_room_checkout_to_check_in after insert on %I.room_status_history for each row execute function %I.link_room_checkout_to_check_in()',
        s, s
      );
    end if;

    execute format($backfill$
      with checkout_candidates as (
        select
          ci.id as check_in_id,
          history.status_time,
          history.media_id,
          history.created_by,
          row_number() over (
            partition by ci.id
            order by history.status_time, history.id
          ) as checkout_order
        from %1$I.check_ins ci
        join %1$I.room_status_history history
          on history.room_id = ci.room_id
         and history.status = 'check_out'
         and history.status_time >= ci.check_in_at
        where not exists (
          select 1
            from %1$I.room_status_history next_check_in
           where next_check_in.room_id = ci.room_id
             and next_check_in.status = 'check_in'
             and next_check_in.status_time > ci.check_in_at
             and next_check_in.status_time <= history.status_time
        )
      )
      update %1$I.check_ins ci
         set checked_out_at = candidates.status_time,
             check_out_media_id = candidates.media_id,
             checked_out_by = candidates.created_by
        from checkout_candidates candidates
       where candidates.check_in_id = ci.id
         and candidates.checkout_order = 1
         and ci.checked_out_at is null;
    $backfill$, s);
  end loop;
end
$migration$;
