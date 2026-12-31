# Salesync

A single-team sales CRM on AWS serverless, written in TypeScript end to end. See "Sales CRM development plan.pdf" for the requirements.

```
client/                    Next.js static export (S3 + CloudFront)
server/infrastructure/     CDK stacks only
server/lambdas/            Lambda source only; Zod schemas in src/shared/types (imported by the client as @shared/*)
.github/workflows/         pr-check, deploy-server, deploy-client
postman/                   Collection for users and roles
```

Modules: Contacts, Leads, Deals (Kanban, dynamic pipelines), Insights, Projects (board and credential vault), Canvas, Calendar, Sales Inbox.

## Local checks

```bash
docker run -d --name salesync-ddb-test -p 8000:8000 amazon/dynamodb-local
(cd server/lambdas && npm ci && npm run typecheck && npm test)
(cd server/infrastructure && npm ci && npx tsc --noEmit && npx cdk synth --quiet)
(cd client && npm ci && npm run typecheck && NEXT_PUBLIC_USER_POOL_ID=x NEXT_PUBLIC_USER_POOL_CLIENT_ID=x NEXT_PUBLIC_COGNITO_DOMAIN=x npm run build)
docker rm -f salesync-ddb-test
```

Node 22 is the target runtime. The client builds against the shared schemas, so run `npm ci` in `server/lambdas` first.

## First deployment

1. `cd server/infrastructure && npx cdk bootstrap aws://<account>/<region>` (once). The region is never hard-coded: it comes from `AWS_REGION` (`us-east-2` for this project), set in `server/infrastructure/.env` locally and in the repository variable `AWS_REGION` in GitHub. Use the same value here. With a custom domain, also set `SALESYNC_CERTIFICATE_REGION` (CloudFront only accepts certificates from one region, `us-east-1`) and bootstrap that region too.
2. Create an IAM role GitHub can assume through OIDC (trust `token.actions.githubusercontent.com`, restricted to this repo and the `prod` environment). Store its ARN as the repository variable `AWS_DEPLOY_ROLE_ARN`. Required variable: `AWS_REGION`. Optional variables: `SALESYNC_PLATFORM_ADMIN_EMAIL` (see step 5), `SALESYNC_PLATFORM_ADMIN_NAME`, `SALESYNC_COMPANY_NAME`, `SALESYNC_CERTIFICATE_REGION` (needed with a domain), `SALESYNC_DOMAIN`, `SALESYNC_HOSTED_ZONE_ID`, `SALESYNC_HOSTED_ZONE_NAME`, `SALESYNC_ALARM_EMAIL`. Without a domain the site is served from the CloudFront domain.
3. Run `deploy-server`, then `deploy-client`. To deploy from your own machine instead:
   - First time only: in `server/infrastructure`, run `npx cdk deploy --all`, then copy `UserPoolId` and `UserPoolClientId` from the `Salesync-Cognito` outputs into `client/.env.production.local`.
   - In `client`, run `npm run build` from a new terminal.
   - In `server/infrastructure`, run `npx cdk deploy Salesync-CloudFront Salesync-Site --exclusively` (without `--exclusively`, the server stacks they depend on are deployed too). It uploads `client/out` and clears the CloudFront cache, and stops if the build has the wrong sign-in ids. `cdk deploy --all` also includes it whenever `client/out` exists.
4. In Secrets Manager, enter the Google and Microsoft OAuth client id and secret by hand (the secrets are created empty; they never enter the repository). Register `https://<site>/integrations/callback/` as the redirect URI with both providers.
5. Salesync's own company is set up by the deploy itself; there is no script to run. Set `SALESYNC_PLATFORM_ADMIN_EMAIL` (in `server/infrastructure/.env` locally, or as a repository variable for GitHub) before deploying. Every `deploy-server` then:
   - gives that person a login if they don't have one (Cognito emails a temporary password; they choose their own at first sign-in),
   - sets up their company: the four system roles (admin, manager, rep, viewer), channels, the LinkedIn/Upwork pipelines and dropdown lists,
   - marks it as the platform company, so its admins see **Companies** and can create customer companies from the app.
   It skips what already exists, so redeploying is harmless. The Upwork stage names are placeholders: edit them in Settings → Pipelines.
6. Roles have no UI by design. Use `postman/salesync-users-roles.postman_collection.json` (set `baseUrl` and `accessToken`).

## Notes

- Detail pages (`/deals/<id>/` and so on) are one static shell each. A CloudFront Function rewrites the URL to the shell and the browser reads the id. When serving `client/out` any other way, add the same rewrite.
- Secrets in the Projects vault are encrypted with KMS. Revealing one needs `projects:credentials` and writes a `credential_revealed` event.
- Insights read only the stats table, which a stream-triggered Lambda fills from the events table.

## Not in this version

IMAP/SMTP and CalDAV accounts (the provider interfaces exist; the adapters return `not_implemented`), the public booking page, email open/click tracking, sequences, the merge-duplicates screen, and everything the plan lists as out of scope for v1.

## Local UI preview (no AWS)

`NEXT_PUBLIC_DEV_BYPASS_AUTH=1 npm run dev` (in `client/`) skips Cognito sign-in and serves canned data from `src/lib/api/devMock.ts`. It is for looking at the UI only. Never set it in a deployment. Under `next dev`, detail URLs such as `/deals/<id>/` are redirected to `/deals/_/?id=<id>`; in production CloudFront does the equivalent rewrite.
