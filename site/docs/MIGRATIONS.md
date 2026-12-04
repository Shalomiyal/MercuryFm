# Database migrations

## Rules

- Existing migration files are historical and are never edited. Maintained
  bootstrap/provisioning definitions (`docs/platform.sql` and
  `supabase/templates/reset/updated-provision-organization.sql`) must stay
  aligned with new tenant objects.
- Every change after this point is a **new, timestamped, idempotent** file in
  `supabase/migrations/`. These files use `create or replace` / `if not exists`,
  avoid `drop` statements, and are safe to re-run. A narrowly scoped exception
  is permitted when replacing a check constraint is necessary to widen its
  allowed values; the migration must preserve existing rows and explain why.
- Migrations are applied in timestamp order. If a fix is needed, add a newer
  timestamped file rather than editing an older one.
- New code must work before and after a migration. Client code and API handlers
  use fallbacks when a new RPC or table is not deployed yet.
- Never put secret values in a migration or in documentation.

## Baseline scripts (existing projects, run once)

Run these in the Supabase SQL Editor only if your project predates them. Each
file documents its own prerequisite:

1. `supabase/apply-tenant-rpcs.sql` — tenant/provisioning RPCs for an existing project.
   For a brand-new project use `docs/platform.sql` instead.
2. `supabase/fix-list-organization-users.sql` — user listing RPC.
3. `supabase/user-management-rpcs.sql` — role/password tenant-user RPCs.
4. `supabase/tenant-users-migration.sql` and `supabase/members-followup.sql` —
   tenant `members` table and follow-up columns.
5. `supabase/task-fields-and-start-times.sql` — `start_by`, `template_task_id`,
   `task_fields`, `daily_task_field_values`.
6. `supabase/email-verification.sql` — `email_verified` and
   `public.email_verification_codes`.
7. `supabase/grant-tenant-service-role.sql` — verify that this has **not** granted
   tenant-schema access to `service_role`; the intended state is no grants.

Verify the baseline with `npm run check:supabase`. `MISSING_RPCS` should print
`(none)`.

## New migrations (apply in this order)

| Order | File | Purpose |
| --- | --- | --- |
| 1 | `20261124120000_gate_unverified_access.sql` | Server-owned `email_verified` / `must_change_password` gates via `public.my_schema()`, `public.in_org()` and profile updates. |
| 2 | `20261124120100_rate_limits.sql` | `public.rate_limit_buckets` and `public.consume_rate_limit()` shared counter. Handlers fall back to a per-instance counter if missing. |
| 3 | `20261124120200_audit_log.sql` | `public.audit_log` and `public.write_audit_log()` for invite, signup, role, and user-management events. |
| 4 | `20261124120300_org_invites.sql` | `public.organization_invites`, `create_organization_invite()`, `validate_organization_invite()`, `consume_organization_invite()`. Codes are stored as hashes and are single-use. |
| 5 | `20261124120400_auth_context.sql` | `public.get_my_context()` returns profile, schema, and tenant user in one startup call. NIC is deliberately omitted. The client falls back to the older three-call path. |
| 6 | `20261124120500_dashboard_counts.sql` | `public.get_dashboard_counts(date)` aggregates room and task counters in the database. The dashboard falls back to client-side counting if missing. |
| 7 | `20261124120600_idempotent_template_assignment.sql` | `public.assign_template_tasks(date, uuid, bigint)` reuses an existing assignment on the unique `(work_date, cleaner_id, template_id)` key and copies template tasks only once. The client falls back to a read-then-insert path if missing. |
| 8 | `20261202171000_guest_check_ins.sql` | Tenant check-in and additional-guest tables, admin-only RLS, `signature` media kind, concurrency-safe registration numbers, and the transactional `public.check_in_room()` RPC. |
| 9 | `20261202180000_check_out_booking_details.sql` | Captures actual checkout time, checkout media and actor on the matching check-in; backfills existing history where a matching checkout can be identified. |
| 10 | `20261202190000_check_in_additional_terms.sql` | Adds admin-defined check-in terms to existing tenant records and updates the check-in wrapper. |
| 11 | `20261204150000_check_in_payment_methods.sql` | Allows the current payment methods while preserving historical payment values, and updates the check-in wrapper. |
| 12 | `20261204160000_check_in_confirmation.sql` | Adds the selected check-in confirmer to existing tenants and validates organization membership in the wrapper. |
| 13 | `20261204170000_assign_room_clean_task.sql` | Adds the organization-scoped room-clean assignment RPC. |
| 14 | `20261204180000_require_checkout_for_room_clean_task.sql` | Requires checkout before assignment and safely refreshes pending room-clean tasks. |
| 15 | `20261204190000_refresh_provision_organization.sql` | Refreshes the stored organization-provisioning function so future organizations receive the current tenant schema and grants automatically. |
| 16 | `20261204200000_page_level_permissions.sql` | Seeds the confirmed route catalog; adds role defaults, per-user grant/revoke overrides, audit attribution, permission database functions, and restrictive page-aware RLS for existing and future tenant schemas. |
| 17 | `20261204201000_cleaner_pages_role_scope.sql` | Restricts Cleaner Tasks and Cleaner History to cleaner accounts and removes org-admin defaults. |
| 18 | `20261204202000_access_management_org_admin_only.sql` | Restricts Access Management to org_admin and removes defaults for other roles. |
| 19 | `20261204203000_assign_role_eligible_pages.sql` | Allows org admins to assign any page eligible for the selected admin/cleaner role without requiring the org admin to open that page. |
| 20 | `20261204204000_all_organization_pages_assignable.sql` | Makes every organization page except Access Management optional for admins and cleaners, preserves role defaults, and enables organization-scoped page reads. |

Apply them with the Supabase CLI:

```powershell
supabase link --project-ref <YOUR-PROJECT-REF>
supabase db push
```

or paste each file into the Supabase SQL Editor in the order shown. A rerun of
an already-applied migration is harmless.

For existing organizations, apply
`supabase/migrations/20261202171000_guest_check_ins.sql` once after the
prerequisite tenant/media migrations. It iterates over `public.organizations`,
adds the missing room-history media column/FK when needed, and creates the
tenant check-in objects. It fails explicitly if an organization is missing its
tenant `media` or `room_status_history` table. For a fresh database,
`docs/platform.sql` creates the tenant objects and public RPC. When adding this
to an existing deployment, also apply the updated
`supabase/templates/reset/updated-provision-organization.sql` so the stored
`public.provision_organization()` creates the tenant tables for organizations
provisioned after rollout.

Then apply `supabase/migrations/20261202180000_check_out_booking_details.sql`
after the guest check-in migration. It adds actual checkout details to each
tenant's `check_ins` table, installs a trigger that links new `check_out`
history rows to the latest open check-in for that room, and backfills matching
historical checkout events. The maintained bootstrap SQL includes the same
columns and trigger for newly provisioned organizations.

The guest-check-in migration drops and recreates only the tenant
`media_kind_check` constraint so it can also allow `signature`. Existing
`photo`/`video` rows are not changed or removed.

Apply the remaining check-in and room-clean migrations in the order shown in
the table. They update existing tenant schemas and the shared RPCs. The final
`20261204190000_refresh_provision_organization.sql` migration also replaces
the stored `public.provision_organization()` function from the maintained
provisioning template. After this one-time deployment, platform-admin
organization creation uses the refreshed function; no per-organization SQL
setup is needed. The provisioning-function migration creates the schema for
future organizations, while the earlier tenant migrations update organizations
that already exist.

Apply `20261204200000_page_level_permissions.sql` before deploying the matching
application code. It creates the page catalog and permission tables, adds
explicit per-user grant/revoke overrides, updates the existing append-only
`public.audit_log`, and installs restrictive permission policies on each
existing tenant schema and page-gates cross-user profile reads while retaining
self-profile reads for account flows. It also wraps the stored provisioning
function so new organizations receive tenant policies automatically. It does
not drop tables, rewrite user roles, or remove existing tenant data.

The page permission APIs and protected page routes fail closed if the migration
has not been applied; do not deploy the application changes ahead of the
migration. Re-run the migration only if the database transaction rolled back
or the migration was not recorded as applied.

Apply `20261204204000_all_organization_pages_assignable.sql` after the preceding
page-permission migrations. It keeps existing role defaults unchanged, makes
all organization pages except Access Management grantable to admins and
cleaners, and adds organization-scoped page-aware reads for tenant tables.
Access Management remains org-admin-only; existing role-specific write
policies remain unchanged.

## Verification

1. `npm run check:supabase` — expected `MISSING_RPCS: (none)`.
2. Run `docs/rls-tests.sql` in the SQL Editor. It is read-only and rolls back.
   Confirm `anon_can_execute` is false for every listed RPC, zero
   `service_role` grants in `org_*` schemas, and zero non-hashed codes.
3. Sign in as each role once and confirm the correct home page opens. Verify
   that an unverified account is sent to `/verify-email` and an account with
   `must_change_password` is sent to `/change-password`.

## Forward-only fixes

If a deployed migration is wrong, add a newer timestamped file that uses
`create or replace` or `alter table ... add column if not exists`. Do not edit
or re-run destructive statements, and do not reset the database. Document the
new file here and in `CHANGES.md`.
