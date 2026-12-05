# WorkEasy360 HRMS

Read [DEVELOPMENT.md](./DEVELOPMENT.md) first: local setup, code map, conventions, feature checklist, deployment and gotchas. Production runbook: [deploy/README.md](./deploy/README.md).

Non-negotiables:
- Pushing to `main` deploys to production (https://hrms.workeasy360.com) through GitHub Actions. Only push when the user asks.
- Production runs on the WorkEasy360 shared host as platform product `hrms` (deploy/README.md, "Deploying from GitHub"): images go to ECR and are deployed with SSM `WE360-Deploy-hrms`; no SSH. Settings live in SSM Parameter Store `/we360/prod/hrms/{app,db,files}/*` and are applied by the next deploy (hand edits on the host are lost). Never run `WE360-Platform-Update`, and never touch another product's containers, parameters or roles.
- Production DB is the product's own PostgreSQL container on that host (database `hrms`, schema `hrms`). Never run `prisma migrate dev` / `migrate reset` / `db push` / seeds against it; releases only run `prisma migrate deploy`. Keep migrations backward compatible: a rollback never reverts them.
- Every query is scoped by `organizationId`; body-supplied ids go through `assertInOrg`. Validate input with zod `safeParse`.
- The DB is ~150 ms away in production: no queries in loops, prefer bulk reads/writes and `Promise.all`.
- Local DB is the Docker container `workeasy-postgres` on port 5433 (start Docker Desktop first).
- Before finishing a change: `npx tsc --noEmit` in backend; `npx tsc --noEmit && npx eslint src` in frontend.
