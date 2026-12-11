# Mercury FM — Technical Project Overview

> Handoff document for an AI answering detailed questions about this codebase.
> Root: `E:\KenWeb\MercuryFm\site`. Updated on 2026-12-11 from repository source files.
> No passwords, tokens, keys, or secret values are reproduced anywhere in this document.
> Where behaviour could not be confirmed from source, it is explicitly marked **unclear**.

---

## 1. PROJECT SUMMARY

| Item | Detail |
| --- | --- |
| What it is | A hotel room-status, booking/check-in, staff attendance, and cleaning-management web app. Staff manage room states (check-in / check-out / clean-start / clean-finished / ready), guest bookings, room change requests, daily template tasks with start/finish photo/video evidence, and GPS-backed shift attendance. |
| Who it is for | **platform_admin** (Mercury FM staff, provisions/manages organizations), **org_admin / admin** (organization & operations managers), **cleaner** (field staff), plus **custom organization roles** with configurable per-page access. |
| Primary sources | `README.md`, `src/App.jsx`, `docs/platform.sql`, `api/[...path].js`, `server/handlers/*`, `supabase/migrations/*`. |
| Current state | **Active SPA + Vercel serverless API + Supabase Postgres.** Includes page-level access control, custom organization roles (`RoleEditorModal`), guest check-ins/bookings, staff attendance with Task Chat feed integration, and Supabase Storage (`work-media`) uploads. Custom-role SQL migrations (`20261208120000`, `20261208120100`, `20261208130000`) are authored and ready to apply. |
| Maturity signals | Vitest unit/component tests (`tests/*.test.js(x)`), Playwright E2E tests (`tests/e2e/`), ESLint, Prettier, manual QA checklist (`docs/MANUAL_TEST_CHECKLIST.md`), security audit (`docs/security-audit.md`). |

---

## 2. TECH STACK

### Runtime / frameworks

| Layer | Technology | Evidence |
| --- | --- | --- |
| Language | JavaScript (ESM, `"type": "module"`), JSX | `package.json:5`; `src/**/*.jsx`, `api/**/*.js`, `server/**/*.js` |
| Node | Node 20+ required | `README.md:5-10` |
| Frontend | React `^19.1.1`, React DOM `^19.1.1`, `react-router-dom ^7.8.2` | `package.json:30-32`; `src/main.jsx`, `src/App.jsx` |
| Build tool | Vite `^7.1.5`, `@vitejs/plugin-react ^5.0.2` | `package.json:40,49`; `vite.config.js:1-3` |
| Styling | Tailwind CSS `^4.1.13` + `@tailwindcss/vite ^4.1.13` imported alongside semantic CSS | `package.json:37,47`; `src/styles.css` |
| Animation / UI | `motion ^12.0.0`, `flag-icons ^7.6.0`, `react-signature-canvas ^1.1.0-alpha.2` | `package.json:26-27,33` |
| Backend | Vercel serverless catch-all `api/[...path].js` + thin wrappers (`api/pages.js`, `api/org/*`, `api/me/*`, `api/media/*`) routing to `server/handlers/*`; run locally by Vite middleware | `api/[...path].js`, `server/handlers/*`, `vite.config.js:26-120` |
| Supabase server SDK | `@supabase/server ^1.9.2` (`createAdminClient`, `createContextClient`, `verifyCredentials`) | `package.json:22`; `server/lib/serverSupabase.js` |
| Supabase browser SDK | `@supabase/supabase-js ^2.57.4` | `package.json:23`; `src/lib/supabase.js` |
| Postgres driver | `pg ^8.23.1` for direct SQL (legacy media blobs, provisioning rollback, fallback room status) | `package.json:29`; `server/lib/dbPool.js` |
| Email | `nodemailer ^10.6.1` (SMTP + dev JSON transport) | `package.json:28`; `server/lib/emailVerification.js`, `server/handlers/send-signup-link.js` |
| Declared but unused | `busboy ^1.6.0` — chunks are base64 JSON | `package.json:24`; `server/handlers/media/chunk.js` |
| Excel import/export | `exceljs ^4.4.0` with lazy dynamic import; `overrides` pins `uuid ^11.1.1` | `package.json:25,52-56`, `src/lib/excel.js` |
| Testing & linting | Vitest `^3.2.7`, Testing Library, jsdom, Playwright `^1.65.1`, ESLint `^9.39.5`, Prettier `^3.10.1` | `package.json:13-19,36-50`, `tests/*` |
| Deploy tooling | `vercel ^66.6.0` (devDependency, script-only) | `package.json:48`; `vercel.json:1-5` |

### Database and hosting

| Item | Detail |
| --- | --- |
| Database | Supabase Postgres. Local CLI config declares Postgres 17 (`supabase/config.toml:29-34`); cloud project is a Supabase-hosted instance. |
| Multi-tenancy | One `org_<slug>` schema per organization; shared `public` schema holds `organizations`, `profiles`, `pages`, `role_default_pages`, `user_page_access`, helpers, and RPCs. `docs/platform.sql`, `README.md`. |
| Hosting | SPA + Vercel Functions (`api/[...path].js` and thin route files in `api/**`); `vercel.json:1-5` has SPA catch-all rewrite to `/index.html`. |
| Local dev | `vite --host 127.0.0.1 --port 5173` plus `localApiPlugin()` mounted at `/api` (falls back to `api/[...path].js`); alternative `vercel dev --listen 5173`. `package.json:7-8`, `vite.config.js:26-60`. |
| TLS | Direct Postgres access pins Supabase's public root CA: `certs/prod-ca-2021.crt`, embedded in `server/lib/supabaseCa.js`, consumed by `server/lib/dbPool.js`. |

---

## 3. FOLDER STRUCTURE

```
site/
├── .vscode/                  Editor tasks
├── api/                      Vercel Function entrypoints (mostly thin wrappers over server/handlers)
│   ├── [...path].js          Catch-all router mapping /api/* to server/handlers/*
│   ├── pages.js, me/, media/, org/roles*, org/users*
├── server/
│   ├── handlers/             Serverless handler implementations (auth, users, rooms, check-in, page-access, media/*)
│   └── lib/                  Shared server helpers: serverSupabase, pageAccess, dbPool, supabaseCa, emailVerification, rateLimit, featureFlags, audit, validate
├── certs/                    Public Supabase root CA (non-secret)
├── docs/                     Canonical SQL, legacy schema, audit, manual QA checklist, design artifacts
├── public/images/            Image assets / instructions
├── scripts/                  check-supabase.mjs (Supabase smoke checker)
├── src/                      React SPA
│   ├── components/           AppShell, ProtectedRoute, VerifyEmail, ShiftBanner, feed/, roles/ (RoleEditorModal, RolePageChecklist), tasks/, ui/
│   ├── contexts/             AuthContext (session, merged profile, tenant schema, effective pages), DataRefreshContext, ThemeContext
│   ├── hooks/                useShift (staff check-in/out logic), usePagination, useFeedPosts
│   ├── lib/                  Browser Supabase client, db resolver, api helpers, authFlow, media upload (Storage + legacy DB), rolePages, featureFlags, excel, format
│   ├── pages/                All screens (auth, admin, bookings, attendance, task tracking, feed, access management, users, cleaner, platform)
│   ├── App.jsx               Route table with ProtectedRoute + AppShell
│   ├── main.jsx              React root/providers
│   └── styles.css            Global CSS design system (light + dark themes)
├── supabase/                 Supabase CLI config + SQL migrations + email templates
│   └── migrations/           Timestamped SQL migrations (auth context, guest check-ins, room exchange, page access, staff attendance, custom roles)
├── tests/                    Vitest unit/component tests + Playwright e2e/ specs
├── .env / .env.example       Local configuration / documented variable names
├── package.json / package-lock.json
├── README.md                 Setup, architecture, deployment, migration order, known constraints
├── vercel.json               SPA rewrite
└── vite.config.js            Vite + Tailwind + local /api middleware
```

Important file purposes are also listed per-area in §5, §6, §7 and §12.

---

## 4. ARCHITECTURE

### Component connections

```mermaid
flowchart LR
  B[Browser: React SPA] -->|Supabase JS: auth, PostgREST, RPCs| S[Supabase Auth + PostgREST]
  B -->|fetch /api/... same-origin or VITE_API_BASE_URL| A[API handlers]
  A -->|@supabase/server service-role| S
  A -->|pg + pinned CA| D[(Supabase Postgres: public + org_* schemas)]
  A -->|Nodemailer SMTP| E[External email provider]
  S --> D
  V[Vercel Functions / vercel.json SPA rewrite] --- A
  V --- B
```

| Connection | Implementation |
| --- | --- |
| Browser → auth | `src/lib/supabase.js:14` creates the Supabase client from `VITE_SUPABASE_URL` + publishable key. `src/contexts/AuthContext.jsx` subscribes to auth state and loads effective pages via `/api/me/pages`. |
| Browser → tenant data | `src/lib/db.js` resolves `my_schema` RPC once, caches it, returns `supabase.schema(schemaName)`; `clearTenantCache()` on session change (`AuthContext.jsx:120`). |
| Browser → custom API | `src/lib/api.js` (`apiUrl`, `apiGetAuthed`, `apiPost`, `apiPostAuthed`, `apiPutAuthed`, `apiDeleteAuthed`) attaches bearer token. |
| API → Supabase | `server/lib/serverSupabase.js` memoizes a service-role admin client; `verifyUser()` verifies JWTs against JWKS. `server/lib/pageAccess.js` checks page-level permissions (`requirePageAccess`, `requireAnyPageAccess`). |
| API → Postgres | `server/lib/dbPool.js` builds a `pg.Pool` with `ssl: { ca: SUPABASE_CA, rejectUnauthorized: true }`; used by `server/handlers/create-organization.js`, `server/handlers/update-room-status.js`, and `server/handlers/media/_tenant.js`. |
| API → email | `server/lib/emailVerification.js` uses SMTP when configured, otherwise Nodemailer JSON transport logged in dev. `server/handlers/send-signup-link.js` sends magic links via SMTP or Supabase OTP. |
| Local dev API adapter | `vite.config.js:26-120` maps `/api/*` segments to `server/handlers/<name>.js` or falls back to `api/[...path].js`, parses JSON bodies, and builds Vercel-like `request`/`response`. |
| Multi-tenant exposure | `docs/platform.sql:374-383` `refresh_exposed_schemas()` sets `pgrst.db_schemas` on role `authenticator` to `public,graphql_public` + active org schemas; called after provisioning and org activation. |

### Entry points and startup

1. `index.html:9-12` loads `/src/main.jsx`.
2. `src/main.jsx`: `createRoot(...).render(...)` mounts `ThemeProvider`, `ToastProvider`, `ConfirmProvider`, `DataRefreshProvider`, `AuthProvider`, `ErrorBoundary`, and `App`; imports `src/styles.css`.
3. `src/App.jsx:35-95`: lazy-loaded routes wrapped in `ProtectedRoute` (enforcing auth, `email_verified`, `must_change_password`, role, and `ROUTE_PAGE_KEYS`) and `AppShell`.
4. `src/components/AppShell.jsx`: renders sidebar links filtered by `pageKeys` from `/api/me/pages`, top-bar check-in widget, and `<Outlet />` inside `<PageTransition>`.
5. API side: Vercel routes `/api/*` via `api/[...path].js` (and thin route wrappers in `api/`) to `server/handlers/*`; locally `vite.config.js` mounts the middleware.

---

## 5. FEATURES / MODULES

| Module | Files | How it works / key functions |
| --- | --- | --- |
| Session & profile | `src/contexts/AuthContext.jsx`, `src/lib/supabase.js`, `src/lib/db.js` | `loadProfile()` calls `get_my_context()` RPC (falling back to `profiles` + `my_schema` + `my_tenant_user()`) and overlays `role_id`, `role_name`, `is_active`, `must_change_password`; loads effective pages from `/api/me/pages`. |
| Route guards & page access | `src/components/ProtectedRoute.jsx`, `src/pages/AccessManagementPage.jsx`, `server/handlers/page-access.js`, `server/lib/pageAccess.js` | `ProtectedRoute` enforces session, `email_verified` (when `EMAIL_CODE_VERIFICATION_ENABLED`), `must_change_password`, role, schema, and `ROUTE_PAGE_KEYS` membership. `AccessManagementPage` manages per-user overrides (`user_page_access`) and built-in/custom role page grants (`role_pages`). |
| Signup + verification | `src/pages/SignupPage.jsx`, `src/components/VerifyEmail.jsx`, `server/handlers/start-signup.js`, `send-code.js`, `verify-code.js`, `server/lib/emailVerification.js` | `/start-signup` creates auth user, `cleaner` profile + tenant member, and issues hashed 6-digit code; gated by `EMAIL_CODE_VERIFICATION_ENABLED` (`src/lib/featureFlags.js`, `server/lib/featureFlags.js`). |
| Passwords & recovery | `src/pages/LoginPage.jsx`, `ChangePasswordPage.jsx`, `ForgotPasswordPage.jsx`, `ResetPasswordPage.jsx`, `PlatformLoginPage.jsx`, `AuthCallbackPage.jsx`, `server/handlers/reset-with-nic.js` | Supabase password login; `must_change_password` forces `/change-password` (`mark_password_changed` RPC); forgot-password gated by `FORGOT_PASSWORD_ENABLED`. |
| Organization provisioning | `src/pages/PlatformPage.jsx`, `server/handlers/create-organization.js`, `docs/platform.sql`, `server/handlers/set-organization-active.js` | Platform admin creates org + `org_admin`; `provision_organization()` creates schema/tables/RLS/grants + applies page policies & custom roles; activation calls `refresh_exposed_schemas()`. |
| Room status & guest check-in | `src/pages/RoomStatusPage.jsx`, `BookingsPage.jsx`, `server/handlers/check-in-room.js`, `update-room-status.js`, `src/lib/checkInForm.js` | Guest check-in (`check_in_room_with_terms` RPC with bill/ID photos + signature), check-out / ready transitions (`update-room-status`), room change requests, and room-clean task assignment (`assign_room_clean_task` RPC). |
| Templates & daily assignments | `src/pages/DailyTasksPage.jsx`, `TaskTrackingPage.jsx`, `src/lib/excel.js`, `src/lib/rolePages.js` | Template CRUD (`task_templates`, `template_tasks`, `task_fields`), Excel import/export, daily assignment to cleaner-eligible members (`fetchCleanerEligibleMembers`), and task tracking. |
| Cleaner task execution + media | `src/pages/CleanerTasksPage.jsx`, `CleanerHistoryPage.jsx`, `src/lib/media.js`, `server/handlers/media/*` | Photo compression (≤400 KB) & video validation (≤15 MB, ≤60 s). New uploads go directly to Supabase Storage (`work-media` bucket) from `src/lib/media.js`; legacy chunked DB upload (`/media/start` → `/chunk` → `/complete`) and streaming (`/media/:id`) remain in `server/handlers/media/*`. |
| Org user & custom role management | `src/pages/UsersPage.jsx`, `src/components/roles/RoleEditorModal.jsx`, `RolePageChecklist.jsx`, `src/lib/rolePages.js`, `server/handlers/create-user.js`, `manage-user.js`, `page-access.js` | Lists staff via `tenant_users(p_schema)` and org roles via `/api/org/roles`. Supports creating/editing/deleting custom roles with description + page checklist, and creating/editing/resetting/deleting users with built-in or custom `roleId`. |
| Platform user/org management | `src/pages/PlatformUsersPage.jsx`, `server/handlers/platform-users.js`, `organization-details.js`, `set-organization-active.js` | Lists all users and orgs, filters, toggles active state, role change/reset/delete. |
| Room setup / CSV import | `src/pages/OrganizationRoomsPage.jsx`, `src/lib/roomsCsv.js`, `src/lib/excel.js`, `server/handlers/load-rooms.js`, `list-rooms.js` | Local draft in `localStorage`, CSV/XLSX import, `save_organization_rooms()` / `list_organization_rooms()` RPCs. |
| Staff attendance & Work Feed | `src/pages/AttendancePage.jsx`, `WorkFeedPage.jsx`, `src/components/ShiftBanner.jsx`, `src/hooks/useShift.js`, `src/components/feed/*`, `supabase/migrations/20261205_*.sql` | GPS-optional check-in/out (`staff_check_in`, `staff_check_out`, `get_my_attendance_today`), realtime `attendance_feed` in Task Chat, and Attendance report (`get_attendance` RPC + Excel export). |
| Legacy signup link | `server/handlers/send-signup-link.js`, `src/pages/AuthCallbackPage.jsx`, `supabase/templates/magic-link.html` | Legacy magic-link path still present alongside code-based signup. |

---

## 6. DATA LAYER

### Public schema (canonical: `docs/platform.sql`, `supabase/email-verification.sql`)

| Table | Columns / constraints | Evidence |
| --- | --- | --- |
| `public.organizations` | `id uuid PK default gen_random_uuid()`, `name text UNIQUE NOT NULL`, `slug text UNIQUE NOT NULL CHECK (slug ~ '^[a-z0-9_]{2,30}$')`, `schema_name text UNIQUE NOT NULL`, `is_active bool NOT NULL default true`, `rooms_locked bool NOT NULL default false`, `created_at timestamptz NOT NULL default now()` | `docs/platform.sql:6-14` |
| `public.profiles` | `id uuid PK REFERENCES auth.users(id) ON DELETE CASCADE`, `org_id uuid REFERENCES organizations(id)`, `role public.user_role NOT NULL default 'cleaner'` (enum: `platform_admin, org_admin, admin, cleaner`), `full_name text`, `nic text`, `must_change_password bool`, `email_verified bool NOT NULL default false` | `docs/platform.sql`, `20261208120000_*.sql` |
| `public.pages`, `public.role_default_pages`, `public.user_page_access` | Catalog of pages (`key`, `name`, `route`, `description`, `assignable_roles`), built-in role defaults, and per-user `allow`/`deny` overrides | `20261204200000_page_level_permissions.sql`, `20261208120000_*.sql`, `20261208130000_*.sql` |
| `public.email_verification_codes` | `email text PK`, `code_hash text NOT NULL` (SHA-256), `expires_at timestamptz NOT NULL`, `attempts int NOT NULL default 0`, `last_sent_at timestamptz NOT NULL default now()`, `user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE`; RLS on, service-role only | `supabase/email-verification.sql` |

### `org_<slug>` schema (created by `provision_organization()` + migrations)

| Table | Columns / relationships |
| --- | --- |
| `roles` / `role_pages` | `roles(id uuid PK, name, slug UNIQUE, description, base_role CHECK IN ('admin','cleaner'), is_builtin bool)`; `role_pages(role_id REFERENCES roles ON DELETE CASCADE, page_key REFERENCES public.pages(key) ON DELETE CASCADE, PK(role_id, page_key))` (`20261208120000`, `20261208130000`) |
| `members` | `id uuid PK REFERENCES auth.users ON DELETE CASCADE`, `full_name text NOT NULL`, `nic text`, `phone text`, `role text CHECK IN ('admin','cleaner')`, `role_id uuid REFERENCES roles(id)`, `is_active bool default true`, `must_change_password bool default true`, `created_at timestamptz default now()` (`docs/platform.sql`, `20261208120000`) |
| `branches` | `branch_id text PK` (`platform.sql:415`) |
| `rooms` | `room_id text PK`, `branch_id text REFERENCES branches`, `current_status public.room_status`, `status_time timestamptz`, `updated_at timestamptz default now()` (`:417-423`) |
| `room_status_history` | `id bigint IDENTITY PK`, `room_id REFERENCES rooms`, `status public.room_status NOT NULL`, `status_time timestamptz NOT NULL`, `created_at timestamptz default now()`, `created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL` (`:425-433`) |
| `guest_check_ins` / `room_change_requests` | Guest check-in records (terms, bill/ID/signature media, payment, extra guests) and room exchange workflow (`20261202171000_*`, `20261204200000_room_exchange.sql`) |
| `task_templates` / `template_tasks` / `task_fields` | `task_templates(id, name UNIQUE, description, created_at)`; `template_tasks(id, template_id, task_name, start_by, finish_by, sort_order)`; `task_fields(id, task_id, field_name, default_value, sort_order)` (`docs/platform.sql`) |
| `daily_assignments` / `daily_tasks` / `daily_task_field_values` | `daily_assignments(id, work_date, template_id, cleaner_id)`; `daily_tasks(id, assignment_id, task_name, start_by, finish_by, template_task_id)`; `daily_task_field_values(id, daily_task_id, field_name, field_value, sort_order)` (`docs/platform.sql`) |
| `media` / `media_chunks` | Legacy Postgres `bytea` chunked media tables (`docs/platform.sql:480-495`); new uploads use Supabase Storage `work-media` bucket |
| `task_runs` | `id bigint IDENTITY PK`, `daily_task_id REFERENCES daily_tasks ON DELETE CASCADE`, `run_date`, `cleaner_id REFERENCES members`, `started_at`, `start_photo_id`, `finished_at`, `finish_video_id`, `state public.task_state` |
| `staff_attendance` / `attendance_feed` | `staff_attendance` (check-in/out timestamps, GPS lat/lng/accuracy, notes); `attendance_feed` (realtime check-in/out events for Task Chat) (`20261205_staff_attendance_fix.sql`) |

### Functions / RPCs (all `public`, `SECURITY DEFINER` unless noted)

| Function | Purpose | Evidence |
| --- | --- | --- |
| `my_role()`, `my_org_id()`, `my_schema()`, `get_my_context()` | Resolve current user's role, org, tenant schema, and combined startup context | `docs/platform.sql`, `20261124120400_auth_context.sql`, `20261208120100_*.sql` |
| `is_platform_admin()`, `in_org(text)`, `is_org_staff(text)` | Policy helpers | `docs/platform.sql` |
| `user_has_page_access`, `get_user_effective_pages`, `has_page_access`, `has_any_page_access`, `set_user_page_access` | Page-level access resolution & overrides (custom roles + per-user overrides) | `20261204200000_page_level_permissions.sql`, `20261208120100_*.sql`, `20261208130000_*.sql` |
| `list_roles`, `create_role`, `update_role`, `save_role`, `delete_role`, `set_role_pages`, `get_tenant_role` | Custom role CRUD & role-page management per tenant | `20261208120100_*.sql`, `20261208130000_*.sql` |
| `ensure_tenant_members`, `sync_tenant_members`, `my_tenant_user`, `tenant_users` | Tenant member backfill, own profile, staff user list (incl. NIC, `role_id`, `role_name`) | `docs/platform.sql`, `20261208120100_*.sql` |
| `mark_password_changed()`, `list_organization_users`, `list_organization_users_with_roles`, `insert_tenant_user` | Password-change completion, login/access user lists, member insert | `docs/platform.sql`, `20261208130000_*.sql` |
| `update_tenant_user_role`, `set_tenant_user_role_id`, `get_tenant_user_nic`, `set_tenant_user_must_change_password` | User management RPCs (accepting built-in or custom `role_id`) | `20261208120100_*.sql`, `20261208130000_*.sql` |
| `check_in_room_with_terms`, `assign_room_clean_task` | Guest check-in with terms/media and room-clean task assignment | `20261202171000_*.sql`, `20261204170000_*.sql`, `20261208130000_*.sql` |
| `list_organization_rooms(uuid)`, `save_organization_rooms(uuid,jsonb)`, `refresh_exposed_schemas()`, `provision_organization(text,text)` | Room import/listing, PostgREST schema exposure, tenant provisioning | `docs/platform.sql`, `20261208130000_*.sql` |
| `staff_check_in`, `staff_check_out`, `get_my_attendance_today`, `get_attendance` | Staff shift check-in/out and attendance report | `20261205_staff_attendance_role_restrict.sql`, `20261205_get_attendance_fix.sql`, `20261208130000_*.sql` |

### RLS, triggers, seed, migrations

- **RLS policies**: `public.organizations`, `public.profiles` (plus `repair_platform_permissions.sql`), `email_verification_codes` (enabled, service-only), and all tenant tables. `task_fields` is staff-only; `daily_task_field_values` allows staff full access and cleaners to select/update values on their own assignments. Helper functions `is_platform_admin()`, `in_org()`, `is_org_staff()` gate tenant policies; NIC is never directly selectable by `authenticated`.
- **Trigger**: `trg_sync_room_status` AFTER INSERT on `org_<slug>.room_status_history` executes `<schema>.sync_room_status()` (`platform.sql:443-444`). No views exist.
- **Seed data**: `seed.sql:1-13` inserts legacy unqualified branches/rooms; incompatible with current schema and not referenced by `supabase/config.toml:76` (which expects `supabase/seed.sql`, absent). First `platform_admin` is created manually per `README.md:107-110`; verified with `verify_platform_owner.sql:1-3`. Tenant backfill happens in `ensure_tenant_members()` (`platform.sql:101-111`).
- **Migration status**: `docs/platform.sql` = current baseline for new projects; `supabase/apply-tenant-rpcs.sql` = upgrade for existing project; `user-management-rpcs.sql`, `email-verification.sql`, `fix-list-organization-users.sql`, `fix-room-status-created-by-fk.sql`, `task-fields-and-start-times.sql` = patches (the last one is idempotent and loops every `org_<slug>` schema); **`20261205_staff_attendance_fix.sql`, `20261205_staff_attendance_role_restrict.sql`, `20261205_get_attendance_fix.sql`, `20261205_attendance_page_access.sql` = attendance system (RPC fixes, role restriction, get_attendance fix, page access)**; `tenant-users-migration.sql`, `members-followup.sql`, `updated-provision-organization.sql`, `docs/schema.sql`, `add_profile_nic.sql`, `seed.sql` = historical/superseded; `grant-tenant-service-role.sql` = deprecated stub; `reset_database.sql` = destructive manual utility. Recommended order documented in `README.md`. Duplicates/conflicts are listed in §13.

---

## 7. API / ROUTES

Handlers live in `server/handlers/*.js` and are routed via `api/[...path].js` (plus thin route files `api/pages.js`, `api/org/roles*`, `api/org/users*`, `api/me/*`, `api/media/*`). Auth uses `Authorization: Bearer <Supabase access token>` verified via `server/lib/serverSupabase.js`.

| Method | Path | Purpose / handler | Auth / authorization |
| --- | --- | --- | --- |
| GET | `/api/health`, `/api/ready` | Health/readiness checks (`health.js`, `ready.js`) | Public |
| POST | `/api/send-code`, `/api/verify-code` | 6-digit email verification (`send-code.js`, `verify-code.js`) | Public |
| POST | `/api/start-signup`, `/api/signup-user`, `/api/send-signup-link` | Signup & magic-link (`start-signup.js`, `signup-user.js`, `send-signup-link.js`) | Public / JWT |
| POST | `/api/change-password`, `/api/reset-with-nic` | Password updates (`change-password.js`, `reset-with-nic.js`) | JWT |
| GET | `/api/login-options?slug=` | Organization + user list for login UI (`login-options.js`) | Public |
| GET | `/api/platform-users`, `/api/organization-details` | Platform admin listings (`platform-users.js`, `organization-details.js`) | JWT + `platform_admin` |
| POST | `/api/set-organization-active`, `/api/create-organization` | Org activation & provisioning (`set-organization-active.js`, `create-organization.js`) | JWT + `platform_admin` |
| POST | `/api/create-user`, `/api/manage-user` | Create staff (with built-in or custom `roleId`), update role, reset password, delete (`create-user.js`, `manage-user.js`) | JWT + org manager / `platform_admin` |
| GET | `/api/me/pages` | Current user's effective pages (`page-access.js:mePages`) | JWT |
| GET | `/api/pages` | Assignable organization page catalog (`page-access.js:pages`) | JWT + `access-management`/`staff-users` |
| GET/PUT | `/api/org/users`, `/api/org/users/:userId/pages` | List org users + pages; save user overrides (`page-access.js`) | JWT + `access-management` |
| GET/POST/PUT/DELETE | `/api/org/roles`, `/api/org/roles/:roleId`, `/api/org/roles/:roleId/pages` | List/create/update/delete custom roles & role page access (`page-access.js`) | JWT + `access-management` / `staff-users` (GET) |
| GET/POST | `/api/list-rooms`, `/api/load-rooms` | Room listing & CSV/XLSX import (`list-rooms.js`, `load-rooms.js`) | JWT + `room-setup` / `platform_admin` |
| POST | `/api/check-in-room`, `/api/update-room-status` | Guest check-in & room status transitions (`check-in-room.js`, `update-room-status.js`) | JWT + page access (`['bookings', 'room-tasks']` / `['cleaner-tasks', 'room-tasks']`) |
| POST / GET / HEAD | `/api/media/start`, `/chunk`, `/complete`, `/api/media/:id` | Legacy Postgres chunked upload & Range streaming (`server/handlers/media/*`) | JWT + page access + tenant/ownership checks |

---

## 8. AUTHENTICATION & AUTHORIZATION

| Concept | Implementation |
| --- | --- |
| Roles | Built-in enum `platform_admin, org_admin, admin, cleaner` (`docs/platform.sql:2`) plus per-tenant `org_<slug>.roles` (`base_role` ∈ `{'admin','cleaner'}`) linked via `members.role_id`. `org_admin` and `admin` share organization management access; custom roles derive page access from `role_pages` plus optional per-user overrides in `public.user_page_access`. |
| Browser login | `src/pages/LoginPage.jsx` (`signInWithPassword`) and `src/pages/PlatformLoginPage.jsx`; slug/org/profile consistency checked after login. |
| Server JWT verification | `server/lib/serverSupabase.js`: `verifyCredentials({ token, apikey: null }, { auth: 'user' })` verifies locally against JWKS; returns `userId = auth.userClaims.id`. |
| Page-level authorization | `server/lib/pageAccess.js` (`requirePageAccess`, `requireAnyPageAccess`) checks `user_has_page_access` RPC; frontend `ProtectedRoute.jsx` checks `pageKeys` against `ROUTE_PAGE_KEYS`. |
| Feature flags | `src/lib/featureFlags.js` & `server/lib/featureFlags.js` control `EMAIL_CODE_VERIFICATION_ENABLED` and `FORGOT_PASSWORD_ENABLED`. |

---

## 9. KEY FLOWS

### Flow A — Cleaner self-signup → verification → login → password change

1. `src/pages/SignupPage.jsx:19-44` validates org slug, NIC, email; `apiPost('/start-signup', {...})`.
2. `api/start-signup.js:45-98` resolves active org by slug, creates the auth user with `password = NIC`, inserts `public.profiles` (`role: 'cleaner'`, `email_verified:false`) and calls RPC `insert_tenant_user` with `p_must_change_password:true`; on failure it deletes the auth user (`:119-126`).
3. `api/start-signup.js:100-104` calls `issueCode()`; `api/lib/emailVerification.js:189-216` stores only `code_hash` in `email_verification_codes` (or memory fallback) and sends SMTP email.
4. `SignupPage.jsx:45-54` navigates to `/verify-email` with `codeSent`/`delivered` state; `src/components/VerifyEmail.jsx:55-113` posts `/send-code` and `/verify-code`; `verifyCode()` (`emailVerification.js:247-291`) checks expiry/attempts/hash, deletes the code, and sets `email_verified`.
5. `src/pages/VerifyEmailPage.jsx:13-34` calls `refreshProfile()` and routes to `/login`, `/change-password`, or role home.
6. `src/pages/LoginPage.jsx:39-109` signs in, verifies org/profile, signs out unverified users; `ProtectedRoute.jsx:29-31` forces `/change-password`; `ChangePasswordPage.jsx:27-50` updates auth password, calls `mark_password_changed`, refreshes profile, routes via `homeForRole()` (`src/lib/authFlow.js:75-79`).

### Flow B — Room status updates & cleaner assignment

1. `src/pages/RoomStatusPage.jsx` loads tenant `branches`, `rooms`, `members`, and cleaner-eligible staff (`fetchCleanerEligibleMembers(orgDb, { activeOnly: true })`).
2. `canManageStatus` checks `pageKeys?.has('room-tasks') || profile?.role === 'org_admin'` so custom roles granted `room-tasks` can manage status transitions, room change requests, and cleaner assignments.
3. Guest check-in posts to `/api/check-in-room` (`requireAnyPageAccess(..., ['bookings', 'room-tasks'])`) → `check_in_room_with_terms`; status updates post to `/api/update-room-status`.

### Flow C — Cleaner uploads start photo / finish video

1. `src/pages/CleanerTasksPage.jsx` loads today's `daily_assignments` → `daily_tasks` → `task_runs`.
2. `handleFile()` compresses photos (`src/lib/media.js`) / validates videos and uploads directly to Supabase Storage (`work-media` bucket).
3. Legacy Postgres chunked endpoints (`server/handlers/media/start.js`, `chunk.js`, `complete.js`) gate via `requirePageAccess(request, response, 'cleaner-tasks')` plus task/media ownership; playback (`server/handlers/media/[id].js`) gates via `requireAnyPageAccess` across work/task/booking pages.

### Flow D — Platform admin provisions an organization

1. `src/pages/PlatformPage.jsx:119-161` validates slug/fields and POSTs `/api/create-organization` with bearer token.
2. `api/create-organization.js:31-53` verifies `platform_admin`; `:76-83` calls RPC `provision_organization(p_name, p_slug)`.
3. `docs/platform.sql:386-561` inserts `organizations`, creates `org_<slug>`, 11 tables, trigger, tenant functions, RLS policies, grants, calls `ensure_tenant_members` + `refresh_exposed_schemas`.
4. `api/create-organization.js:87-106` creates the org_admin auth user and inserts `public.profiles` with `role:'org_admin'`, `must_change_password:true` (no tenant member by design, `:108-109`).
5. On failure, rollback deletes the auth user and drops the schema, profiles and org row via direct `pg` (`:116-135`, `api/lib/dbPool.js:18-25`).
6. `PlatformPage.jsx:163-192` can deactivate/reactivate via `/api/set-organization-active`, which calls `refresh_exposed_schemas()` so PostgREST stops exposing that schema (`api/set-organization-active.js:38-53`).

### Flow E — Org admin manages users & custom roles

1. `src/pages/UsersPage.jsx` loads staff via `supabase.rpc('tenant_users', { p_schema: schemaName })`, org roles via `GET /api/org/roles`, and assignable pages via `GET /api/pages`.
2. Custom roles: **+ Create role** opens `RoleEditorModal` (`RolePageChecklist` grouped by Main / Administration / Staff pages) → `POST /api/org/roles` / `PUT /api/org/roles/:roleId` / `DELETE /api/org/roles/:roleId`.
3. Users: **+ New user** (`POST /api/create-user`) and **Edit role / Reset password / Delete** (`POST /api/manage-user`) accept built-in or custom `roleId` and keep `must_change_password` enforced on first login.
4. `AccessManagementPage.jsx` manages both per-user page overrides (`GET /api/org/users`, `PUT /api/org/users/:userId/pages`) and role-level page matrices (`PUT /api/org/roles/:roleId/pages`).

### Flow F — Staff check-in / check-out (admin / cleaner)

1. **Header widget** (`AppShell.jsx:161-165`) or **Cleaner Tasks banner** (`ShiftBanner.jsx`): user clicks **Check In** → `useShift.js:83-100` gets GPS (or "Location unavailable"), calls `supabase.rpc('staff_check_in', {p_lat, p_lng, p_accuracy, p_note})`.
2. RPC (`20261205_staff_attendance_role_restrict.sql:44-145`): verifies role ∈ {admin, cleaner}; inserts `staff_attendance` row (work_date=today, check_in_at=now(), lat/lng); auto-closes any previous-day open record; inserts `attendance_feed` event; returns `{success:true, record: ...}`.
3. Hook updates local state → toast "Checked in at ..." → banner/widget shows check-in time + **Check Out** button.
4. **Check Out**: same flow with `staff_check_out` RPC; updates widget.
5. **Task Chat feed** (`useFeedPosts.js`, `WorkFeed.jsx`): subscribes to `attendance_feed` via realtime; renders `<Name> checked in/out at <time>` + 📍 map link (or "Location unavailable").
6. **Attendance page** (`AttendancePage.jsx`): calls `get_attendance` RPC with filters; displays summary cards, detail table (preferring custom `role_name` when present), per-staff summary, and Excel export.

---

## 10. CONFIGURATION

Names and purposes only; **no values are printed**.

### Environment variables (`.env.example:1-31`, `README.md:206-218`)

| Variable | Purpose | Required / notes |
| --- | --- | --- |
| `VITE_SUPABASE_URL` | Browser Supabase project URL | Required (`src/lib/supabase.js:3-14`) |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Browser publishable key (replaces legacy anon key) | Required (`src/lib/supabase.js:3-14`) |
| `VITE_API_BASE_URL` | External API base; empty ⇒ same-origin `/api` | Optional (`src/lib/api.js:3-7`) |
| `SUPABASE_URL` | Server project URL | Required by `@supabase/server` |
| `SUPABASE_PUBLISHABLE_KEY` | Server publishable key | Required (`.env.example:10`) |
| `SUPABASE_SECRET_KEY` | Elevated server DB/Auth access | Required; never `VITE_` |
| `SUPABASE_JWKS_URL` | JWT verification URL; derived from `SUPABASE_URL` if omitted | Optional per `.env.example:12-13`, listed as set in `README.md:17-18,211` |
| `SUPABASE_DB_URL` | Session pooler Postgres string for media + provisioning rollback | Required for those features; must use `postgres.<project-ref>` user (`:214-218`) |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `SMTP_SECURE` | Outbound email for codes/magic links | Optional locally, required for real delivery (`README.md:212-213`) |
| `NODE_ENV` | Production disables dev JSON email fallback | `api/lib/emailVerification.js:140-142,171-174` |
| `VITE_SUPABASE_ANON_KEY` | Legacy browser fallback read by `src/lib/supabase.js:6` | Undocumented in `.env.example`/README; not present in local `.env` |

### Config files

| File | Purpose |
| --- | --- |
| `.env.example` | Documented variable names and provider hints (`.env.example:1-31`) |
| `.gitignore` | Ignores `node_modules`, `dist`, `.env`, `.env.local`, logs, `.audit-tools`, `.audit-reports` (`:1-8`) |
| `.semgrepignore` | Excludes deps/builds, `.venv`, audit dirs, JSON/SQL/ZIP, vendored skills (`:1-21`) |
| `vite.config.js` | React + Tailwind plugins; `loadEnv(mode, rootDir, '')` assigns all env vars to `process.env` (`:110-111`); local `/api` middleware (`:9-107`) |
| `vercel.json` | Catch-all SPA rewrite to `/index.html` (`:1-5`); Functions auto-discovered from `api/` |
| `supabase/config.toml` | Local Supabase CLI ports, Postgres version, auth/settings; lists only `public,graphql_public` exposed schemas locally (`:14`, `:29-34`, `:76`) |
| `certs/prod-ca-2021.crt`, `api/lib/supabaseCa.js` | Public CA for verified TLS to Supabase Postgres |
| `.vscode/tasks.json` | Editor tasks for doc inspection, install/build/preview, smoke checks |
| `skills-lock.json`, `semgrep-report.json` | Agent skill pins, ad-hoc Semgrep output |

---

## 11. HOW TO RUN

```bash
# 1. Install (Node 20+)
npm install

# 2. Configure
cp .env.example .env          # fill values; never commit .env

# 3. Apply SQL in the Supabase SQL Editor (order documented in README.md:85-92,293-302)
#    New project: docs/platform.sql -> repair_platform_permissions.sql
#                -> supabase/user-management-rpcs.sql (if checker reports missing)
#                -> supabase/email-verification.sql
#    Existing project: supabase/apply-tenant-rpcs.sql
#                -> supabase/fix-list-organization-users.sql
#                -> supabase/user-management-rpcs.sql
#                -> supabase/email-verification.sql
#    Also needed after apply-tenant-rpcs.sql: supabase/fix-room-status-created-by-fk.sql
#    (see §13 conflict note)

# 4. Verify Supabase setup
npm run check:supabase        # scripts/check-supabase.mjs — reads .env only

# 5. Develop
npm run dev                   # http://127.0.0.1:5173, Vite middleware serves /api
npm run dev:vercel            # alternative: vercel dev --listen 5173

# 6. Build / test / lint
npm run build
npm run preview
npm test                      # Vitest unit/component tests
npm run test:e2e              # Playwright E2E tests
npm run lint                  # ESLint
npm run format:check          # Prettier
```

| Command | Source |
| --- | --- |
| `dev`, `dev:vercel`, `build`, `preview`, `check:supabase`, `audit:prod` | `package.json:7-12` |
| `lint`, `lint:fix`, `format`, `format:check`, `test`, `test:watch`, `test:e2e` | `package.json:13-19` |
| Manual QA steps (admin, cleaner, security) | `docs/MANUAL_TEST_CHECKLIST.md` |

Deployment: push to Vercel with the same env vars; `vercel.json:1-5` rewrites SPA routes, and `api/**` (`api/[...path].js` + thin wrappers) is auto-discovered as Functions. Verify with `npm run check:supabase` and `npm test`.

---

## 12. EXTERNAL INTEGRATIONS

| Integration | Where | Notes |
| --- | --- | --- |
| Supabase Auth | `src/lib/supabase.js`, `src/pages/*Login*`, `server/lib/emailVerification.js`, `server/handlers/start-signup.js`, `manage-user.js`, `send-signup-link.js` | Password auth, auth admin user CRUD, password reset, magic links, `email_confirm` |
| Supabase PostgREST / RPCs | `src/lib/db.js`, all browser queries, `server/handlers/*` service-role calls | Tenant schemas exposed via `refresh_exposed_schemas()` |
| Supabase Storage | `src/lib/media.js` | Primary media upload target (`work-media` bucket) |
| Supabase Postgres (Session pooler) | `server/lib/dbPool.js`, `server/handlers/create-organization.js`, `update-room-status.js`, `server/handlers/media/*` | TLS pinned to Supabase public CA; host/user must be the pooler form |
| SMTP email provider | `server/lib/emailVerification.js`, `server/handlers/send-signup-link.js` | Nodemailer (`SMTP_*`) |
| JWKS endpoint | `server/lib/serverSupabase.js` | Local JWT verification via `@supabase/server` (`SUPABASE_JWKS_URL`) |
| Vercel Functions + rewrites | `vercel.json:1-5`, `api/**` | Production hosting |
| Supabase CLI | `supabase/config.toml`, `supabase/migrations/*` | Local DB/init/link/db push workflow |

---

## 13. PROBLEMS & GAPS

### Operational / pending

1. **Custom-role migrations pending DB execution**: `20261208120000_custom_roles_and_must_change_password.sql`, `20261208120100_custom_role_rpcs_and_auth.sql`, and `20261208130000_custom_roles_description_and_rpcs.sql` are merged in order into `supabase/RUN_THIS.sql` for manual execution in the Supabase SQL Editor (CLI `supabase db push` failed on `templates/magic-link.html` path and `SUPABASE_DB_URL` pooler lookup returned `XX000` / `ENOTFOUND`).
2. **Database pooler / credentials**: local `SUPABASE_DB_URL` tenant/user lookup failed (`XX000` / `ENOTFOUND`); verify the pooler connection string/password in `.env` and rotate any exposed secrets.
3. **Unconfirmed email / auth flows**: Brevo email receipt and full login → change-password → verification → role-dashboard flow when feature flags are enabled await user confirmation.

### Security / architectural notes in code

| Area | Finding | Evidence |
| --- | --- | --- |
| Legacy signup path | `server/handlers/signup-user.js` and `send-signup-link.js` remain alongside `start-signup.js` | `server/handlers/signup-user.js`, `send-signup-link.js` |
| Unused dependency | `busboy` declared in `package.json` but unused by chunked upload handler | `package.json:24`, `server/handlers/media/chunk.js` |
| Legacy media endpoints | `server/handlers/media/{start,chunk,complete}.js` are marked `@deprecated` (new uploads use Supabase Storage `work-media`), kept for legacy Postgres `bytea` playback | `src/lib/media.js`, `server/handlers/media/*` |
| Local API shim | `vite.config.js:94` appends cache-busting `?t=` query on dynamic handler import during dev | `vite.config.js:93-95` |
| Unused `contextClient` | `server/lib/serverSupabase.js` exports `contextClient` alongside `adminClient`; handlers use service-role `adminClient` + explicit `requirePageAccess` checks | `server/lib/serverSupabase.js`, `server/lib/pageAccess.js` |

---

## 14. IMPORTANT CODE SNIPPETS

### 14.1 Verified TLS for direct Postgres — `api/lib/dbPool.js:8-25`

```js
function verifiedConnectionString(dbUrl) {
  const url = new URL(dbUrl)
  for (const param of ['sslmode', 'sslrootcert', 'sslcert', 'sslkey']) {
    url.searchParams.delete(param)
  }
  return url.toString()
}

export function createDbPool(dbUrl) {
  if (!dbUrl) {
    throw new Error('SUPABASE_DB_URL is missing')
  }
  return new Pool({
    connectionString: verifiedConnectionString(dbUrl),
    ssl: { ca: SUPABASE_CA, rejectUnauthorized: true },
  })
}
```

### 14.2 Service-role client and JWT verification — `api/lib/serverSupabase.js:11-64`

```js
export function adminClient() {
  if (!cachedAdmin) cachedAdmin = createAdminClient()
  return cachedAdmin
}

export async function verifyUser(request) {
  const token = bearerToken(request)
  if (!token) {
    return { auth: null, userId: null, error: { status: 401, message: 'Authentication required' } }
  }
  const { data: auth, error } = await verifyCredentials(
    { token, apikey: null },
    { auth: 'user' },
  )
  if (error || !auth?.userClaims?.id) { /* 401 + detail */ }
  return { auth, userId: auth.userClaims.id, error: null }
}
```

### 14.3 Email-code policy — `api/lib/emailVerification.js:5-27`

```js
export const CODE_TTL_MS = 10 * 60 * 1000
export const RESEND_COOLDOWN_MS = 60 * 1000
export const MAX_ATTEMPTS = 5

export function hashCode(code) {
  return createHash('sha256').update(String(code)).digest('hex')
}

function hashesEqual(left, right) {
  const a = Buffer.from(left || '', 'hex')
  const b = Buffer.from(right || '', 'hex')
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b)
}
```

### 14.4 Route guard decision order — `src/components/ProtectedRoute.jsx:17-49`

```jsx
if (profile.email_verified === false &&
    !['/verify-email', '/reset-password'].includes(location.pathname)) {
  return <Navigate to="/verify-email" replace state={{ email: session?.user?.email, ... }} />
}
if (profile.must_change_password && location.pathname !== '/change-password') {
  return <Navigate to="/change-password" replace />
}
const allowedRoles = roles || (role ? [role] : null)
if (allowedRoles && !allowedRoles.includes(profile.role)) { /* role home redirect */ }
if (profile.role !== 'platform_admin' && !schemaName) {
  return <div className="page-state error">Your organization is unavailable or inactive.</div>
}
return <Outlet />
```

### 14.5 Profile loading merges two data sources — `src/contexts/AuthContext.jsx:17-56`

```js
const result = await supabase
  .from('profiles')
  .select('id, full_name, role, org_id, must_change_password, email_verified')
  .eq('id', userId)
  .maybeSingle()
// ...
if (data.role !== 'platform_admin') {
  const { data: resolvedSchema } = await supabase.rpc('my_schema')
  if (!['platform_admin', 'org_admin'].includes(data.role)) {
    const { data: tenantUser } = await supabase.rpc('my_tenant_user')
    if (tenantUser?.[0]) {
      data = { ...data, full_name: tenantUser[0].full_name, phone: tenantUser[0].phone,
               is_active: tenantUser[0].is_active,
               must_change_password: tenantUser[0].must_change_password }
    }
  }
}
```

### 14.6 Tenant schema resolver — `src/lib/db.js:6-27`

```js
export async function resolveMySchema() {
  if (cachedSchema) return cachedSchema
  if (cachePromise) return cachePromise
  cachePromise = supabase.rpc('my_schema').then(({ data, error }) => {
    if (error || !data) throw new Error('No active organization is assigned to this account.')
    cachedSchema = data
    return data
  })
  return cachePromise
}
export async function db() { return supabase.schema(await resolveMySchema()) }
export function clearTenantCache() { cachedSchema = null; cachePromise = null }
```

### 14.7 Media MIME allowlist — `api/media/start.js:31-43`

```js
const normalizedMimeType = mimeType.split(';')[0].trim().toLowerCase()
const photoTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif']
const videoTypes = ['video/mp4', 'video/webm', 'video/quicktime', 'video/x-m4v', 'video/3gpp']
if (kind === 'photo' &&
    (!photoTypes.includes(normalizedMimeType) || numericSize > 400 * 1024)) { /* 400 */ }
if (kind === 'video' &&
    (!videoTypes.includes(normalizedMimeType) || numericSize > 15 * 1024 * 1024)) { /* 400 */ }
```

### 14.8 Media response hardening — `api/media/[id].js:63-68`

```js
response.setHeader('Content-Type', media.mime_type)
response.setHeader('X-Content-Type-Options', 'nosniff')
response.setHeader('Content-Security-Policy', "default-src 'none'; sandbox")
response.setHeader('Accept-Ranges', 'bytes')
response.setHeader('Cache-Control', 'private, no-store')
response.setHeader('Content-Disposition', 'inline')
```

### 14.9 Multi-tenant schema exposure — `docs/platform.sql:378-382`

```sql
select 'public,graphql_public' || coalesce(',' || string_agg(schema_name, ',' order by schema_name), '')
  into lst from organizations where is_active;
execute format('alter role authenticator set pgrst.db_schemas = %L', lst);
notify pgrst, 'reload config';
notify pgrst, 'reload schema';
```

### 14.10 Supabase readiness checker — `scripts/check-supabase.mjs:77-100`

```js
const requiredRpcs = [ /* 20 RPC names */ ]
// ... extract /rpc/* paths from GET /rest/v1/ catalog
const missing = requiredRpcs.filter(name => !available.has(name))
console.log('MISSING_RPCS:', missing.length ? missing.join(', ') : '(none)')
```

---

## Appendix — where to look next

| Question | Start here |
| --- | --- |
| "How do I add a role / permission?" | `src/lib/rolePages.js`, `src/pages/AccessManagementPage.jsx`, `src/components/roles/RoleEditorModal.jsx`, `server/handlers/page-access.js`, `supabase/migrations/20261208120000_*.sql`–`20261208130000_*.sql` |
| "Why can't a user log in?" | `src/pages/LoginPage.jsx`, `src/contexts/AuthContext.jsx`, `server/handlers/login-options.js` |
| "Why is a status insert failing?" | `src/pages/RoomStatusPage.jsx`, `server/handlers/update-room-status.js`, `server/handlers/check-in-room.js`, `docs/platform.sql` |
| "How does media upload work?" | `src/lib/media.js` (`work-media` Storage bucket), `server/handlers/media/start.js`, `chunk.js`, `complete.js`, `[id].js` |
| "How is a tenant created?" | `server/handlers/create-organization.js`, `docs/platform.sql`, `server/handlers/set-organization-active.js` |
| "How do template Excel imports work?" | `src/lib/excel.js`, `src/pages/DailyTasksPage.jsx`, `README.md` |
| "What is broken / pending?" | §13, `docs/security-audit.md`, `docs/MANUAL_TEST_CHECKLIST.md` |
| "How does staff attendance work?" | `src/hooks/useShift.js`, `src/components/ShiftBanner.jsx`, `src/pages/AttendancePage.jsx`, `supabase/migrations/20261205_staff_attendance_*.sql` |
| "How does the Task Chat attendance feed work?" | `src/components/feed/useFeedPosts.js`, `src/components/feed/WorkFeed.jsx`, `supabase/migrations/20261205_staff_attendance_fix.sql` |
| "How to fix the admin attendance report?" | `supabase/migrations/20261205_get_attendance_fix.sql`, `supabase/migrations/20261208130000_custom_roles_description_and_rpcs.sql` |
