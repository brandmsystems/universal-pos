# API guide

Fastify 5, TypeScript. Routes are tables (`backend/src/routes/*.ts`); handlers
(`backend/src/routes/handlers/`) read the request, call one domain function and
return its answer. A handler holds no SQL and no money arithmetic.

- **Planes:** `/api/platform/*` (control plane), `/api/t/*` (tenant), `/api/auth/*`,
  `/api/public/*` (unauthenticated, names only), `/api/agent/*` (print agent).
- **Every route declares** its plane, permission key (or none), audit posture
  (`audit: { action, target }` or `audit: 'none'`), and optionally a plan gate
  (`{ feature }`, `{ reports }`, `{ limit }`). A missing field refuses the boot.
- **Never accept `tenant_id`** from a body, query or header; it comes from the token
  or the path slug. A request body never names `branchId`, `sessionId`,
  `businessDate` or `...ByUserId`.
- **Errors:** every named code is mapped in `ERROR_CONTRACT`
  (`backend/src/utils/errors/errors.ts`) with status, retryable and a client action.
- **Idempotency:** every POS mutation carries an idempotency key.
- **Collection:** `docs/api/postman/` (generate with `pnpm postman`).

The route table is the source of truth; list it with the Postman generator rather
than copying it here.

## Control-plane endpoints added for the Super Admin console (Phase 2)

All under `/api/platform`, platform plane only (a tenant token is refused, a platform token is refused on
`/api/t`). The permission is enforced by the route registrar from the token's role; the console only decides
what to draw. `audit: none` is a read; every write names its audit action.

| Method and path | Permission key | Held by | Audit action | Purpose |
|---|---|---|---|---|
| `GET /audit` | `platform.audit.view` | super_admin, support, billing | none | Filtered, keyset-paged audit history (`from`, `to`, `actor`, `action`, `targetType`, `tenant`, `cursor`, `limit`). Returns changed field **names**, never before/after values |
| `GET /analytics/overview` | `platform.analytics.view` (new) | super_admin, support, billing, read_only | none | Counts and billing totals from control-plane tables; filters `from`, `to`, `businessType`, `status`, `plan`; no tenant data; money only from issued/paid invoices, grouped by currency |
| `GET /users/:id` | `platform.user.view` | super_admin | none | One platform user with the role's responsibilities by name |
| `GET /users/:id/activity` | `platform.user.view` | super_admin | none | Sign-in attempts (30-day telemetry), including refused ones matched by the typed email |
| `POST /users/:id/role` | `platform.role.assign` (now routed) | super_admin | `platform_user.role_changed` | Subset rule, never yourself, never the last active Super Admin; ends the person's sessions |
| `POST /users/:id/sessions/revoke` | `platform.user.suspend` | super_admin | `platform_user.sessions_revoked` | Sessions issued before now are refused at the next request and at refresh |
| `GET /business-categories` | `platform.settings.view` | every role | none | The registry's types with the Super Admin's overrides, `selectable`, business counts |
| `PATCH /business-categories/:key` | `platform.settings.edit` | super_admin | `business_category.changed` | `enabled`, `description`, `icon`, `defaultModules`; a planned type cannot be enabled; one type must stay available |
| `GET /tenants/:id/detail` | `platform.tenant.view` | all but scoped for sales | none | Modules, latest usage aggregate per metric, subscription history. A Salesperson reaches only their own book (not-yours is the same 404 as not-found) |
| `GET /subscriptions` | `platform.subscription.view` | all (sales scoped) | none | Every subscription with the plan version it was sold on and that version's price; filters `status`, `plan`, `businessType`, `endingWithinDays` |
| `GET /invoices/:id` | `platform.invoice.view` | all (sales scoped) | none | Invoice with lines, tax by head, parties as recorded and payments (payments need `platform.payment.view`, else `null`) |
| `GET /notifications` | `platform.self.view` | every role; sections follow the keys held; sales get `[]` | none | Staff feed derived from existing records; nothing stored |
| `GET /settings/overview` | `platform.settings.view` | every role | none | Policies read from the code that enforces them (token lifetimes, lockout curve, ladder days) and what is not available |

Changed existing endpoints: `POST /users` (password optional; `employeeCode`, `joinedOn`, `phone`; a server
generated password is returned **once** as `generatedPassword` and never audited), `PATCH /users/:id`
(`employeeCode`, `joinedOn`), `GET /users` (new fields), `GET /invoices` (`from`/`to` issue-date filters, `paymentState`),
`POST /subscriptions/:id/change` (refuses a move onto a retired plan: `plan_retired`).

New error codes (all in `ERROR_CONTRACT`): `audit_filter_invalid`, `analytics_filter_invalid`,
`platform_last_super_admin`, `business_category_unknown`, `business_category_invalid`, `subscription_filter_invalid`,
`tenant_unknown`, `invoice_filter_invalid`, `invoice_unknown`.
