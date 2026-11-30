# Backend development guide

`backend/` is `@universalpos/api`. Run from the repo root: `pnpm api`, `pnpm dev:api`,
`pnpm typecheck`, `pnpm test` (needs the Docker stack and `katkitchen_test`).

```
backend/src/
  app.ts, server.ts, config/, jobs/
  core/      database/ errors/ middleware/ (registrars) security/ (guards)
  modules/   the domain: auth authz billing inventory kitchen menu metering
             notifications offline orders payments platform privacy reporting
             restaurants tax users
  routes/    route tables and thin handlers
```

- Tenant isolation: the base repository refuses to query without the tenant GUC;
  RLS is the backstop. Raw SQL against a tenant table needs a `tenant_id` predicate
  (a test gates it).
- One audit middleware; the audit row is written in the same transaction.
- Tests use a real Postgres (`katkitchen_test`); a test of a rule runs a fixture
  built to violate it, and a denial pins which denial.
- After adding a permission key: `pnpm reconcile:roles`.

Business-specific behaviour goes behind the registry's `status`/`workflow` and the
catalogue `kind`, not into `if (type === ...)` branches.

## Control-plane modules added in Phase 2 (`backend/src/modules/platform/`)

`auditLog.ts` (filtered, keyset-paged audit read), `analytics.ts` (overview counts and billing totals),
`businessCategories.ts` (registry overrides; `categoryDisabled` and `defaultModulesForCategory` are used by
provisioning and tenant edit), `subscriptionsView.ts` (subscriptions list and a business's detail),
`notificationFeed.ts` (derived staff feed), `settingsOverview.ts` (policies read from their enforcing code), and in
`staff.ts` the role change, session revocation, user detail and login activity. `billing/invoiceLedger.ts` gained the
invoice detail and date filters. Every one reads `platform` tables only (a test asserts no `app.*` name and no import
of a tenant-plane module). The route layer stays thin; new SQL modules are justified in `rawSqlGate`'s `SQL_LAYER`.
