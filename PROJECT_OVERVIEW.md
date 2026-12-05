# PROJECT OVERVIEW

## 1. PURPOSE
Hotel/room operations app ("MercuryFm" / "Work Track" style). Used by org admins, admins, and cleaners to manage rooms, bookings, daily cleaning tasks, templates, staff attendance, and a work feed (task chat with media). Multi-tenant: each organization gets its own Postgres schema.

## 2. TECH STACK
- React 19.1.1, React Router 7.8.2, Vite 7.1.5, Tailwind CSS 4.1.13, Supabase JS 2.57.4
- Scripts: dev, build, preview, test (vitest), test:e2e (playwright), lint, format
- Env vars (names only): VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY, VITE_TURNSTILE_SITE_KEY, etc.

## 3. FOLDER MAP
- site/src/App.jsx - routes
- site/src/pages/* - page components
- site/src/components/ui/* - reusable UI
- site/src/contexts/* - Auth, DataRefresh, Theme
- site/src/lib/db.js - tenant schema resolver
- site/src/lib/supabase.js - supabase client
- site/supabase/migrations/* - SQL migrations

## 4. ROUTES
See App.jsx lines 38-82 for full table. /admin/tasks, /admin/bookings, /admin/feed, /admin/attendance, cleaner pages.

## 5. AUTH
AuthContext loads profile via get_my_context RPC. Roles: platform_admin, org_admin, admin, cleaner.

## 6. DATABASE
Multi-tenant: public schema holds platform/orgs/users; org_<slug> schemas hold operational tables. db() calls my_schema() RPC to resolve schema.

## 7. MAIN FLOWS
- Bookings: BookingsPage
- Room tasks: DailyTasksPage, CleanerTasksPage
- Task management: templates, assignments, TaskTrackingPage
- Room change: OrganizationRoomsPage
- Attendance: AttendancePage
- Media uploads: lib/media.js, signedUrlCache
- Realtime: DataRefreshContext

## 8. SHARED CODE
Contexts, hooks (useShift, usePagination), lib helpers, UI components.

## 9. KNOWN PROBLEMS
- BookingsPage.jsx had "x is not defined" errors previously
- DailyTasksPage.jsx references DailyTasksPage; attendance identifiers not present there
- Multiple migration files possibly unapplied (cannot verify live DB)

## 10. HOW TO WORK
- npm run dev (port 5173)
- npm test
- Apply migrations via Supabase SQL editor

## 11. OPEN QUESTIONS
- Which migration files are actually applied to the live database? (NOT FOUND / cannot verify)
- Exact role permission matrix per page (page_level_permissions table) - NOT FOUND in repo docs
