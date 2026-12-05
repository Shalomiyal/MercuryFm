-- Fix public.get_attendance: the previous version built a duplicate WHERE clause
-- and selected multiple rows into a single jsonb variable, causing a 400 error.
-- Same signature and security checks (admin / org_admin, scoped to caller's org).
-- get_caller_schema() is left unchanged. Do NOT create a new table.
--
-- Run in the Supabase SQL Editor.

create or replace function public.get_attendance(
  p_from date default (current_date - interval '30 days'),
  p_to date default current_date,
  p_member_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_schema text;
  v_role public.user_role;
  v_records jsonb;
begin
  v_schema := public.get_caller_schema();
  if v_schema is null then
    return jsonb_build_object('success', false, 'error', 'Not authorized');
  end if;

  -- Verify admin / org_admin (unchanged security check)
  select role into v_role from public.profiles where id = auth.uid();
  if v_role not in ('org_admin', 'admin') then
    return jsonb_build_object('success', false, 'error', 'Admin access required');
  end if;

  -- Aggregate all matching rows into a single jsonb array.
  -- $3 is always referenced so the USING list always matches the parameters.
  execute format($sql$
    select coalesce(jsonb_agg(t), '[]'::jsonb)
    from (
      select sa.id, sa.member_id, m.full_name, m.role,
             sa.work_date, sa.check_in_at, sa.check_in_lat, sa.check_in_lng,
             sa.check_in_accuracy, sa.check_in_note,
             sa.check_out_at, sa.check_out_lat, sa.check_out_lng,
             sa.check_out_accuracy, sa.check_out_note,
             case
               when sa.check_out_at is not null then
                 extract(epoch from (sa.check_out_at - sa.check_in_at))::numeric
               else null
             end as duration_seconds,
             sa.created_at
      from %1$I.staff_attendance sa
      join %1$I.members m on m.id = sa.member_id
      where sa.work_date between $1 and $2
        and ($3::uuid is null or sa.member_id = $3)
      order by sa.work_date desc, sa.check_in_at desc
    ) t
  $sql$, v_schema)
  into v_records
  using p_from, p_to, p_member_id;

  return jsonb_build_object(
    'success', true,
    'records', coalesce(v_records, '[]'::jsonb)
  );
end;
$$;

revoke all on function public.get_attendance(date, date, uuid) from public, anon, authenticated;
grant execute on function public.get_attendance(date, date, uuid) to authenticated;

notify pgrst, 'reload schema';