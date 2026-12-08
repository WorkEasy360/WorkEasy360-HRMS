# Developer guide

Everything you need to change WorkEasy360 HRMS and ship it. Production details live in [deploy/README.md](./deploy/README.md), the domain model in [ARCHITECTURE.md](./ARCHITECTURE.md), and day-to-day user workflows in [WORKFLOWS.md](./WORKFLOWS.md).

## At a glance

| | |
|---|---|
| **Live site** | https://hrms.workeasy360.com (API under `/api`, health at `/api/health`) |
| **Repository** | https://github.com/WorkEasy360/WorkEasy360-HRMS, branch `main` |
| **Deploy** | Push to `main`. GitHub Actions builds the images, pushes them to ECR and deploys them with SSM `WE360-Deploy-hrms` (about 5 min). |
| **Stack** | Backend: Express + TypeScript + Prisma 5 (PostgreSQL). Frontend: Next.js 16 + React 19 + Tailwind 4. |
| **Production DB** | The product's own PostgreSQL 18 container on the shared host (database `hrms`, schema `hrms`), backed up before every deploy and nightly. |
| **Server** | WorkEasy360 shared host `shared-1` (EC2 `i-0e090c563d8506a50`, ap-south-1), platform product `hrms`, behind Cloudflare. No inbound ports, no SSH: admin access is AWS Systems Manager. |
| **Sign-in** | WorkEasy360 only (`WORKEASY360_SSO_ONLY=true` since 2026-12-05): sign-up, sign-in and passwords are WorkEasy360's, on the web and in the Android app. |

## Run it locally

Setting up a new machine from scratch? Follow [docs/NEW-DEVICE-SETUP.md](./docs/NEW-DEVICE-SETUP.md).

Prerequisites: Node 20+, Docker Desktop.

1. **Database:** the local Postgres is the Docker container `workeasy-postgres` on port **5433**, not the native Postgres on 5432.
   ```bash
   # start Docker Desktop first
   docker start workeasy-postgres
   ```
   On a new machine, create it once:
   ```bash
   docker run -d --name workeasy-postgres -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=workeasy360 -p 5433:5432 -v workeasy-pgdata:/var/lib/postgresql/data postgres:16
   ```
2. **Backend** (http://localhost:4000):
   ```bash
   cd backend
   npm install
   cp .env.example .env    # first time only: set DATABASE_URL to port 5433; JWT secrets must be 32+ chars
   npx prisma migrate dev  # LOCAL ONLY: applies migrations to your local DB
   npm run dev
   ```
3. **Frontend** (http://localhost:3000):
   ```bash
   cd frontend
   npm install
   cp .env.local.example .env.local   # first time only
   npm run dev
   ```
4. Open http://localhost:3000/register and create a test organization.

Useful local switches in `backend/.env`:
- `MAIL_TRANSPORT=log` turns on the invite, reset and notification emails, but prints them to the backend console instead of sending them. Links in the log open the real pages.
- `ALLOW_PUBLIC_REGISTRATION=false` hides and blocks sign-up, like production after launch.

To stop everything: `Ctrl+C` in both terminals, then `docker stop workeasy-postgres`.

## Where things are

### Backend (`backend/src`)

- `index.ts`: middleware (helmet, CORS, body limit, rate limits), route mounting, `/api/health`, graceful shutdown.
- `modules/<feature>/<feature>.routes.ts`: one Express router per feature. The essential release has twenty: `announcements`, `assistant`, `attendance` (register, corrections and the work schedule), `audit`, `auth`, `automation`, `compensation`, `departments`, `documents`, `employees`, `helpdesk`, `integrations`, `leaveRequests`, `leaveTypes`, `onboarding`, `organizations`, `payroll`, `policies`, `recruitment` (mounted at `/api/hiring`) and `roles`.
- `ai/`: **the AI assistant** — providers, the turn loop, and what this product lets it see and do. `modules/assistant/` holds the route, the read-only tools and the confirmable actions. See [docs/04-ai-assistant.md](./docs/04-ai-assistant.md).
- `workeasy360/`: **sign in with WorkEasy360 Accounts** (OpenID Connect client, flows, entitlement cache, provisioning, back-channel logout, routes, operator commands). See [docs/workeasy360-sso.md](./docs/workeasy360-sso.md).
- `auth/`: `sessions.ts` (every session is a row; every request checks it) and `sessionCookie.ts` (the httpOnly cookie of WorkEasy360 sessions)
- `scripts/workeasy360.ts`: operator commands (`npm run workeasy360 -- <command>`)
- `middleware/`
  - `auth.ts` (`requireAuth`: access token, open session, WorkEasy360 entitlement)
  - `requirePermission.ts`
  - `rateLimit.ts` (in-memory)
  - `errorHandler.ts`
- `utils/`
  - `permissions.ts`: the permission catalog and default roles (Admin, HR, Manager, Employee). Payroll and helpdesk queue access are explicit grants; `leave:approve` / `attendance:approve` are the manager-level ones and `leave:manage` / `attendance:manage` the org-wide HR ones.
  - `approvals.ts`: where a request routes (assigned manager → authorized HR), and the self-approval guard
  - `workSchedule.ts`: working days, holidays, the organization time zone, and how one day is counted
  - `employeeExit.ts`: recording an exit and revoking HRMS access without touching the shared identity
  - `tenant.ts`: `assertInOrg`, `assertCanDecide` (tenant isolation and approval rules)
  - `jwt.ts`, `refreshTokens.ts`, `passwordTokens.ts`: tokens and single-use links
  - `mailer.ts`, `emailTemplates.ts`, `notifications.ts`: SES email, queued and best-effort
  - `createEmployee.ts`: shared by "Add employee" and "Confirm joining"
  - `automations.ts`: the fixed catalog of internal rules, their switches, and the one joining checklist
  - `date.ts`: date helpers for `@db.Date` columns (UTC midnight)
- `prisma/schema.prisma` and `prisma/migrations/`: the schema; migrations are committed and applied in order.

### Frontend (`frontend/src`)

- `app/(app)/…/page.tsx`: signed-in pages. HR/Admin see seven: `dashboard` (Home), `employees`, `attendance`, `payroll`, `hiring`, `helpdesk`, `settings`. Employees see five: `dashboard`, `my-details`, `attendance`, `payslips`, `helpdesk`. `app/(app)/layout.tsx` is the shell: sidebar, search, the "waiting on you" bell, and the mobile bottom bar.
- Approvals are **not** a page. They appear inside Home and inside the Attendance & Leave tab that owns the request.
- `app/login`, `register`, `forgot-password`, `reset-password`: public pages.
- `lib/`
  - `api.ts` (`apiFetch`: auth header, token refresh, readable errors)
  - `auth-context.tsx` (`useAuth`, `hasPermission`)
  - `navigation.ts`: **the seven/five menus and the mobile bottom bar, in one place**
  - `use-app-config.ts`: server flags such as email and registration
- `components/AssistantPanel.tsx`: the AI assistant's button and chat window — see [docs/04-ai-assistant.md](./docs/04-ai-assistant.md)
- `ui/`: **the WorkEasy360 design system** — see [docs/design-system.md](./docs/design-system.md)
  - `tokens.css`: every `--we-*` colour, size, radius, shadow and motion value, light and dark
  - `admin.css`: the `c-*` component classes (`c-btn-primary`, `c-input`, `c-table`, `c-badge`, `c-menu`…)
  - `tokens.ts`: typed `var(--we-*)` references for JS (chart series, inline SVG)
  - `components/`: Button, Page, PageHeader, Card, StatCard, EmptyState, Badge, Alert, Progress, Skeleton, ErrorBanner, BrandMark/Lockup, ThemeToggle
  - pages import all of it from `@/ui`
  - **never hardcode a colour, size or radius in a page.** If a token is missing, add it to `tokens.css`
- `components/`
  - `feedback.tsx`: `useFeedback()` for `toast.*` and `confirm()`
  - `format.ts`: `formatDate`, `formatMoney` (₹) and friends
  - `StatusBadge.tsx`, `CommandPalette.tsx`, `AuthShell.tsx`, `PasswordInput.tsx`, `AccessNotice.tsx`
  - `DocumentsPanel.tsx`, `ChecklistPanel.tsx`: reused by My Details and the employee profile
  - `settings/`: one component per Settings tab (company rules, roles, shared links, audit, automation, integrations, account)
  - `globals.css` (in `app/`) imports the token and component CSS and maps Tailwind's theme onto the tokens, so `bg-surface`, `text-secondary` and `border-line` resolve to `var(--we-*)`
- `components/phone/`: **the phone screens** (welcome, Home, my attendance, employee list, payslip) from the Android app design. Pages switch to them with `useIsPhone()` (`lib/use-phone.ts`, below the 60rem `shell` breakpoint). The phone app bar and the role-based bottom bar are in `app/(app)/layout.tsx`; their items in `lib/navigation.ts` (`mobileNav`, `phoneTitle`).
- `lib/native.ts`: `isNativeApp()` and `saveFile()` — downloads go through the share sheet inside the Android app, where `<a download>` does nothing. Use `saveFile` for every download.
- `lib/payslip-pdf.ts`: the payslip PDF, written without a library.

### Android app (`mobile/`)

A Capacitor shell that opens the live site, so web deploys update it without a new APK. Built and signed by `.github/workflows/android.yml` (run it from Actions; needs three signing secrets). See [mobile/README.md](./mobile/README.md).

## Rules the code follows (keep them)

**Security and data**
- **Every query is scoped to the organization.** Use `findFirst({ where: { id, organizationId } })`, never a bare `findUnique({ where: { id } })` on data from a request. Any id taken from a request body (managerId, departmentId…) must pass `assertInOrg(...)`.
- **Validate input with zod** using `safeParse`, and return `400 { error: parsed.error.flatten() }`. Give every string a `.max()`. Money gets `.finite().max(...)`. The frontend turns these errors into readable messages automatically.
- **Guard routes with `requirePermission(PERMISSIONS.X)`.** Self-service routes use `req.user.employeeId`. Approvals go through `assertCanDecide`, which blocks approving your own request.
- **Change state atomically:** `updateMany({ where: { id, status: "PENDING" } })` and check `count`. This prevents double approvals and double payroll.
- **Throw `HttpError(status, "Human sentence")`** for expected failures; the error handler turns it into JSON.

**The production database is far away (~150 ms per query)**
- Avoid queries inside loops. Load what you need up front (`findMany({ where: { id: { in: ids } } })`) and write in bulk (`createMany`, `createManyAndReturn`). See `payroll.routes.ts` (process run) and `loadUserContext.ts`.
- Run independent queries in parallel with `Promise.all`.
- Deeply nested `include`s cost one round trip per level.
- Transactions may take up to 30 s (`DB_TRANSACTION_TIMEOUT_MS`), but keep them short.

**Emails and side effects**
- Send notifications after the response, with `void notifyX(id)` from `utils/notifications.ts`. They never throw and never block the request.
- If `SES_REGION` isn't set, email is off: the app shows HR temporary passwords instead of sending invites. Code must work in both modes (see `createEmployee.ts`).

**Frontend**
- Use the UI kit (`PageHeader`, `Button`, `EmptyState`, `LoadingRows`, `.input`, `.table-wrap`) and `useFeedback()`: a toast on success and `confirm({ destructive: true })` before anything irreversible.
- Show a page to the people who can use it: add or adjust it in `lib/navigation.ts` with `anyOf: [permissions]`. The layout then hides it from the menu and shows "no access" to everyone else.
- Next.js 16 differs from older versions. Check `frontend/node_modules/next/dist/docs/` before using a Next API you haven't used here.
- Lint rule `react-hooks/set-state-in-effect` is on. For fetch-on-mount, follow the existing `// eslint-disable-next-line … -- initial data fetch on mount` pattern.

## Adding a feature: checklist

1. **Schema change?** Edit `backend/prisma/schema.prisma`, then run `npx prisma migrate dev --name <what_changed>` **locally**. Commit the new folder in `prisma/migrations/`. Stop the backend first on Windows, because Prisma's engine file is locked while it runs.
   - Migrations must only touch this app's tables. Run `bash deploy/scripts/check-migrations.sh backend/prisma/migrations`; the deploy runs it too and refuses `public.`, `helpdesk`, extensions, roles and grants.
   - Prefer additive changes: new tables, nullable columns or columns with defaults. Migrations only go forward in production; rollback means shipping a new migration.
2. **New permission?** Add it to `PERMISSIONS` and the right `SYSTEM_ROLES` in `utils/permissions.ts`. The catalog is seeded on boot. Existing organizations' roles don't get new permissions automatically, so an admin must grant them.
3. **API:** a new router in `modules/<feature>/`, mounted in `index.ts` under `/api/<feature>`.
4. **Frontend:** a page in `app/(app)/<feature>/page.tsx`, a nav entry in `lib/navigation.ts`, and types in `lib/types.ts`.
5. **Check before pushing:**
   ```bash
   cd backend  && npx tsc --noEmit
   cd frontend && npx tsc --noEmit && npx eslint src && npx next build
   ```
6. Commit and push to `main`. Watch **Actions → Deploy**. The run applies migrations, then swaps containers, then smoke-tests the site.

## Deployment

How it works (details: [deploy/README.md](./deploy/README.md), "Deploying from GitHub"):
1. `.github/workflows/deploy.yml` runs on every push to `main`, except pushes that only change Markdown (or `mobile/`). You can also start it by hand: Actions → Deploy → Run workflow.
2. It type-checks and lints, then builds the `api` and `web` images for `linux/amd64` **on GitHub** and pushes them to ECR `workeasy360/hrms/{api,web}`. It uses the OIDC role `we360-hrms-ci-push`; no AWS keys are stored in GitHub.
3. It runs SSM `WE360-Deploy-hrms` on the shared host with the images pinned by digest. It uses the OIDC role `we360-hrms-deploy` and GitHub environment `production`. The platform takes a backup, runs the `migrate` service (`prisma migrate deploy`), swaps the release, health-checks it, and rolls back automatically on failure.
4. Smoke test: `https://hrms.workeasy360.com/api/health` and `/login`.

The product manifest (services, routes, database, health checks) is on the host: `/srv/workeasy360/platform/product-manifests/hrms.yaml`. The platform team owns it, and the AWS roles are managed by Terraform in `WorkEasy360/workeasy360-infrastructure`.

**Rollback:** SSM `WE360-Rollback-hrms`, or Actions → Deploy → an older successful run → Re-run all jobs. The platform keeps the previous releases (`rollback-project.sh --project hrms --list`). Migrations are never reverted.

**Changing a production setting:** set it in SSM Parameter Store, region `ap-south-1`, as a SecureString under `/we360/prod/hrms/app/<NAME>`. A multi-line value (a key) goes under `/we360/prod/hrms/files/<name>`, mounted at `/run/we360-secrets/<name>`, with a `*_FILE` variable pointing at it. Then redeploy (re-run the Deploy workflow). Every deploy re-renders the settings from Parameter Store, so edits made on the host are lost. Settings it holds include:
- `DATABASE_URL`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`
- `APP_URL`, `CORS_ORIGIN` (`https://hrms.workeasy360.com`)
- `WORKEASY360_*`: sign-in with WorkEasy360 ([docs/workeasy360-sso.md](./docs/workeasy360-sso.md))
- `APP_TIMEZONE`, `AI_PROVIDER` / `AI_MODEL` / `GEMINI_API_KEY`

A new environment variable needs three changes: read it in the backend, document it in `backend/.env.example`, and add it to Parameter Store.

**Checking production** (read-only, through SSM): `verify-deployment.sh --project hrms --public` on the host reports containers, health checks and the public URL. The deploy log is `/var/log/we360/deployments.jsonl`.

**Changing the domain:** update `PUBLIC_DOMAIN` in `deploy.yml` (it is baked into the web bundle), `mobile/capacitor.config.json` (then a new APK), the manifest's routes (platform team), `APP_URL` / `CORS_ORIGIN` / `WORKEASY360_*_URI` in Parameter Store, and the HRMS registration in WorkEasy360 Super Admin.

### Never do this in production

- Don't run `prisma migrate dev`, `migrate reset`, `db push`, or any seed against the production database. Releases only run `prisma migrate deploy`, and migrations must stay backward compatible (expand, then contract).
- Don't run `WE360-Platform-Update`. It replaces the whole platform with a stored bundle and can roll other products back.
- Don't touch another product's containers, parameters, roles or routes on the shared host.
- Don't build images on the server, and don't upload images from a PC. Let GitHub Actions build them.
- Don't commit `.env` files or keys. `.gitignore` already covers `.env*` (except `*.example`).

The old single-server setup (EC2 `52.66.103.213`, `deploy/docker-compose.prod.yml`, `deploy/scripts/deploy.sh`) no longer serves HRMS. It is kept in `deploy/` for reference only.

## Gotchas we hit

- **Windows + OneDrive:** `docker build` from this folder fails with `unknown file mode`, because OneDrive turns untouched files into online-only placeholders. Build from a copy outside OneDrive, or just let GitHub build.
- **Windows:** killed dev servers can leave orphan `node` processes holding ports 3000/4000. Find the owner with `Get-NetTCPConnection -LocalPort 4000` and stop it.
- **Prisma on Windows:** `migrate dev` fails with a locked `query_engine-windows.dll.node` while the backend is running; stop it first.
- **Dates:** `@db.Date` columns are stored as UTC midnight. Use `today()` and `monthRange()` from `utils/date.ts`, and `localIsoDate()` from `components/format.ts` on the frontend. The API container runs with `TZ=Asia/Kolkata` (from `APP_TIMEZONE`).
- **Rate limits:** 10 sign-in and password requests per minute per IP. Test scripts that sign in repeatedly will hit HTTP 429. That's intended.
- **Fresh checkouts and `tsc`:** `next-env.d.ts` and `.next/types` are generated and git-ignored. On a clean checkout, run `npx next typegen` in `frontend/` before `npx tsc --noEmit` (CI does).

## Scope: the essential release

The product follows the Essential Development Note v9. Performance reviews, goals,
assets, expenses, loans, shift rostering, timesheets, the standalone Reports menu
and the generic automation-rule builder were **removed**, together with their
tables, in migration `20261113090000_essential_scope_v9`. Don't reintroduce them
without a scope decision.

Things that are easy to get wrong, and are deliberate:

- **Not checked in is not absent.** A working day only becomes `ABSENT` after the
  configured end time in the organization's time zone (`utils/workSchedule.ts`).
- **Nobody approves their own request**, whatever their role. Requests route to
  the assigned manager holding the approval permission, otherwise to authorized
  HR; with neither, the request stays pending and carries a `routingNote`.
- **Payroll is review-and-confirm**: prepare → adjust → finalize → publish. A
  finalized payslip is corrected by a revision that keeps the original row.
  Publishing a payslip is not payment, and no statutory deduction is applied
  automatically.
- **Payroll eligibility comes from joining/exit dates**, not today's status: an
  exited employee may still be owed the final period.
- **A candidate is a person; an application is one job.** The same person can
  apply to several jobs without a duplicate record, and Selected is not Joined.
- **An exit revokes HRMS access for this organization only.** No history is
  deleted and the shared WorkEasy360 identity is untouched.
- **Integrations are a shell.** WorkEasy Connect owns credentials, delivery,
  retries and logs; HRMS records authorized connections and supported
  event/action keys, and has no retry endpoint on purpose.

## Open items

- Email: verify `workeasy360.com` in SES (ap-south-1) and get production access, then set `SES_REGION` and `MAIL_FROM` in Parameter Store.
- The OIDC trust fix on `we360-hrms-ci-push` / `we360-hrms-deploy` (the immutable subject `repo:WorkEasy360@330422517/WorkEasy360-HRMS@1383552218:...`, 2026-11-30) must also go into `workeasy360-infrastructure`, or the next Terraform apply reverts it and deploys fail.
- GitHub: restrict the `production` environment to `main`, and delete the obsolete `EC2_HOST`, `EC2_USER`, `EC2_SSH_KEY` secrets and the `DOMAIN` variable.
- WorkEasy360 sign-in keeps its refresh token in an httpOnly cookie and the access token in memory; password sign-in still uses `localStorage` (later: move it to the cookie too). Redis-backed rate limiting if the API ever runs on more than one host.
- WorkEasy360 sign-in is live and the only way in (2026-12-05). Still to do: a real-browser acceptance run (Start Free Trial → Open HRMS → signed in with the mapped role), on the web and in the Android app 1.0.7.
