# Setting up a new device for HRMS development

Written for: a developer setting up a fresh Windows, macOS or Linux machine to work on WorkEasy360
HRMS, the same way it runs on the main development PC.

Follow the steps in order. Steps 1-7 give you a working local copy (about 30 minutes). Steps 8-10
are only needed if you work on the Android app, ship to production, or look at the live servers.

**What you do not need:** a server. Production runs on the WorkEasy360 shared host and is deployed by
GitHub Actions when `main` changes ([deploy/README.md](../deploy/README.md)). Your machine only needs
to run the app locally and push code.

---

## 1. Access

| What | How |
|---|---|
| **GitHub repository** `WorkEasy360/WorkEasy360-HRMS` | Accept the collaborator invitation: it arrives by email, or at https://github.com/WorkEasy360/WorkEasy360-HRMS/invitations. Without accepting it, `git clone` and `git push` fail. |
| **Signing in to GitHub from git** | The first `git clone` or `git push` opens a browser window (Git Credential Manager, included with Git for Windows). Sign in with the GitHub account that was invited. |
| **AI assistant key** (optional) | `GEMINI_API_KEY` for the in-app assistant. Ask the team for a development key; it is never in git. Without it, the assistant just says it isn't set up. |
| **AWS** (optional, step 10 only) | Your own IAM user's access key, from the AWS account owner. Never reuse someone else's key. |
| **WorkEasy360 test account** (optional) | To try the real sign-in on https://hrms.workeasy360.com and in the app. |

## 2. Install the tools

| Tool | Version | Notes |
|---|---|---|
| **Git** | any recent | Windows: Git for Windows (includes Git Bash and Git Credential Manager) |
| **Node.js** | **22** (20 works; 22 is what CI uses) | Use a version manager: `nvm` (macOS/Linux) or `nvm-windows`. Check with `node --version`. |
| **Docker Desktop** | any recent | For the local PostgreSQL. Start it before working, every time. |
| **VS Code** | any | Optional. Recommended extensions: ESLint, Prisma. |
| JDK 21 + Android Studio | | **Only for the Android app** (step 8) |
| AWS CLI v2 | | **Only for production checks** (step 10) |

## 3. Get the code

Clone **outside** OneDrive, Dropbox or iCloud folders. Sync tools turn files into online-only
placeholders, which breaks Docker builds and slows `npm install`.

```bash
# Windows example: C:\dev ; macOS/Linux: ~/dev
mkdir -p ~/dev && cd ~/dev
git clone https://github.com/WorkEasy360/WorkEasy360-HRMS.git
cd WorkEasy360-HRMS
git config user.name  "Your Name"
git config user.email "you@example.com"
```

## 4. Local database (PostgreSQL in Docker)

The app uses its **own** PostgreSQL container on port **5433**. A PostgreSQL that may already be
installed on 5432 is not this project's database.

Create it once:

```bash
docker run -d --name workeasy-postgres \
  -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=workeasy360 \
  -p 5433:5432 -v workeasy-pgdata:/var/lib/postgresql/data \
  postgres:16
```

After that, each working session:

```bash
docker start workeasy-postgres     # Docker Desktop must be running
```

The data lives in the Docker volume `workeasy-pgdata`, so it survives container restarts. It is
local test data only: nothing is copied from production.

## 5. Backend (API on http://localhost:4000)

```bash
cd backend
npm install
cp .env.example .env
```

`.env.example` describes production. **Replace the contents of `backend/.env`** with these local
values:

```bash
DATABASE_URL="postgresql://postgres:postgres@localhost:5433/workeasy360?schema=public"
JWT_ACCESS_SECRET="<paste a generated value>"
JWT_REFRESH_SECRET="<paste a different generated value>"
PORT=4000
CORS_ORIGIN="http://localhost:3000"
APP_URL="http://localhost:3000"
NODE_ENV=development
# Prints invite / reset / notification emails to this console instead of sending them.
MAIL_TRANSPORT=log
# AI assistant: leave "disabled", or use gemini with a development key from the team.
AI_PROVIDER=disabled
# AI_PROVIDER=gemini
# GEMINI_API_KEY=
```

Generate each JWT secret with:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

Then create the tables and start the API:

```bash
npx prisma migrate dev     # LOCAL ONLY: applies every migration to your local database
npm run dev
```

Check it: http://localhost:4000/api/health should answer `{"status":"ok","database":"up"}`.

Locally, **WorkEasy360 sign-in is off** (no `WORKEASY360_*` variables), so you sign in with an email and
password. Production is the opposite: WorkEasy360 only. To run the WorkEasy360 sign-in locally, see
"Run it locally against a provider on 127.0.0.1:8031" in [workeasy360-sso.md](./workeasy360-sso.md).

## 6. Frontend (web app on http://localhost:3000)

In a second terminal:

```bash
cd frontend
npm install
cp .env.local.example .env.local    # NEXT_PUBLIC_API_URL=http://localhost:4000/api
npm run dev
```

Open http://localhost:3000/register, create a test organization, and you are signed in as its
Admin. Add employees under People to try the other roles (with `MAIL_TRANSPORT=log`, their set-password
links appear in the backend terminal).

## 7. Check that everything works (do this before every push)

```bash
# Backend: types
cd backend && npx tsc --noEmit

# Backend: the full test suite, including the WorkEasy360 end-to-end tests. It uses the local
# database (each test file creates and drops its own schema).
HRMS_TEST_DATABASE_URL="postgresql://postgres:postgres@localhost:5433/workeasy360" npm test
#   Windows PowerShell:  $env:HRMS_TEST_DATABASE_URL="postgresql://postgres:postgres@localhost:5433/workeasy360"; npm test

# Frontend: types and lint
cd ../frontend && npx tsc --noEmit && npx eslint src
```

All must pass. (CI runs the same checks, plus `npx next typegen` first on its fresh checkout.)

## 8. Android app (only if you work on `mobile/`)

The app is a thin shell that loads the **live** site https://hrms.workeasy360.com, so most changes are
web changes and need no new APK.

```bash
# Needs JDK 21 and the Android SDK (Android Studio installs both)
cd mobile
npm ci
npx cap sync android
npx cap open android                 # build and run from Android Studio, or:
cd android && ./gradlew assembleDebug
```

- A debug build is signed with a debug key, so it cannot **update** the released app on a phone.
  Uninstall the released app first, or test on an emulator.
- Release APKs are built and signed **only by GitHub Actions** (Actions → Android APK). The signing key
  is a repository secret; you never need it locally.
- Sign-in in the app goes through Chrome Custom Tabs and returns via `com.workeasy360.hrms://signed-in`
  ([workeasy360-sso.md](./workeasy360-sso.md), "The Android app").
- To point the app at your local server for an experiment, change `server.url` in
  `mobile/capacitor.config.json` and run `npx cap sync android`. **Never commit that change.**

## 9. Shipping changes

- **Pushing to `main` deploys to production** (https://hrms.workeasy360.com), usually in 5-10
  minutes. Only push to `main` when the change is ready and approved. For anything bigger, push a
  branch and open a pull request.
- What a push to `main` starts:
  - **Deploy:** for any change except Markdown-only and `mobile/`-only changes. It runs typecheck and
    lint, builds the images, pushes them to ECR, then runs `WE360-Deploy-hrms`: backup, migrations,
    release, health check, automatic rollback.
  - **Android APK:** for changes in `mobile/`. It builds a signed APK as a workflow artifact.
- Watch both in GitHub → **Actions**. A red Deploy run changes nothing in production unless it
  failed at the deploy step itself, and the platform rolls that back.
- Database changes: `npx prisma migrate dev --name <what_changed>` locally, commit the new folder in
  `backend/prisma/migrations/`, and keep migrations additive (new tables, new nullable columns).
  Production applies them automatically; it never reverts them.

## 10. Production access (optional, admins only)

You never need to log in to a server: there is no SSH. Read-only checks use the AWS CLI.

```bash
aws configure          # your own access key, region ap-south-1, output json
aws sts get-caller-identity
```

- **Settings** (database URL, secrets, `WORKEASY360_*`) live in AWS Systems Manager **Parameter Store**
  under `/we360/prod/hrms/app/*`. To change one, update it there, then re-run the Deploy workflow.
  Edits made on the server are lost at the next deploy.
- **Git Bash on Windows:** prefix AWS commands that contain `/we360/...` with `MSYS_NO_PATHCONV=1`, or
  Git Bash rewrites the path into a Windows path.
- **Never** run `WE360-Platform-Update`: it replaces the whole shared platform and can roll other products
  back. Never touch another product's containers, parameters or roles.
- Runbook: [deploy/README.md](../deploy/README.md) and the "Deployment" section of
  [DEVELOPMENT.md](../DEVELOPMENT.md).

## What is not in git (and where it is)

| Item | Needed for | Where it is |
|---|---|---|
| `backend/.env`, `frontend/.env.local` | local runs | You create them (steps 5 and 6). Never commit them; `.gitignore` covers them. |
| `GEMINI_API_KEY` | the AI assistant locally | Ask the team for a development key |
| Production settings and keys | production only | AWS Parameter Store `/we360/prod/hrms/*` (step 10) |
| Android release signing key | release APKs only | GitHub repository secrets, used by CI. The owner keeps an offline backup. |

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| Backend: `P1001 Can't reach database server` | Docker Desktop or the container is stopped: start Docker Desktop, then `docker start workeasy-postgres`. Don't change `DATABASE_URL` to port 5432. |
| `password authentication failed` | You are hitting another PostgreSQL on 5432. Use port **5433**. |
| Prisma (Windows): `EPERM ... query_engine-windows.dll.node` | The backend is running and locks the engine. Stop `npm run dev` before `prisma migrate dev` or `prisma generate`. |
| A frontend change "doesn't apply" | `npx next build` ran while `npm run dev` was running; both write `.next/`. Stop dev, delete `frontend/.next`, start dev again. |
| Port 3000 or 4000 already in use (Windows) | An old `node` process kept it. `Get-NetTCPConnection -LocalPort 4000` in PowerShell shows the owner; stop that process. |
| `tsc` on a fresh clone: `Cannot find name 'PageProps'` | Generated Next.js types are missing: run `npx next typegen` in `frontend/` once (`npm run dev` also generates them). |
| HTTP 429 when testing sign-in repeatedly | The sign-in rate limit (10 per minute per IP). Wait a minute. |
| `git push` refused (403) | The collaborator invitation isn't accepted yet, or git signed in as another GitHub account (Windows: Credential Manager → remove the `github.com` entry, then push again). |

Day-to-day rules (tenant scoping, zod validation, the UI kit, the feature checklist) are in
[DEVELOPMENT.md](../DEVELOPMENT.md); [CLAUDE.md](../CLAUDE.md) holds the non-negotiables that coding
assistants follow in this repository.
