# UniversalPOS — Phase 1: audit, requirements and architecture blueprint

One planning document for the whole product: current-state audit, application hierarchy,
Restaurant and Optical specifications, target frontend/backend/database structure,
security register, roles, workflow and the phased plan. It stands in for the separate
files listed in the brief (one file, by your earlier instruction); each section below can be
split into `docs/<area>/` on request. `CLAUDE.md` stays the binding rulebook and
`docs/development/universalpos.md` the change log.

**Scope of this phase:** audit and planning only. No code, database, Docker or file deletion
comes from this document; nothing is committed or pushed; no secret appears here. Facts
were checked against source, migrations and the running database on 2026-11-28; anything
not verified is marked *(not verified)*.

**Waiting for your approval** (section 16) before any implementation.

---

## 1. Product vision and priorities

UniversalPOS is an independent multi-tenant, multi-business POS SaaS. Priority order:
**1 Restaurant** (largely built), **2 Optical Shop** (not started), then Clothing, Supermarket,
Mobile, Salon, Gym, Pharmacy, Electronics, Hardware. Restaurant and Optical are
**independent business modules**: separate screens, workflows and data models, sharing only
the platform core (identity, tenants, plans, audit, billing engine, product/stock ledger).

**Numbering note:** earlier work in this repository used its own phase numbers. This brief
restarts at Phase 1; section 15 maps what is already done onto the new sequence.

---

## 2. Current-state audit (verified)

### 2.1 Facts

| Item | State |
|---|---|
| Database | PostgreSQL 16; 92 migrations (0001–0092, each with a `down`); `platform` 46 tables, `app` 112 tables; RLS on every `app` table |
| Backend | Node 22, Fastify 5, TypeScript, hand-written SQL (`pg`), ~190 routes, 15 scheduled jobs |
| Frontend | React 19, Vite, Tailwind 4, TanStack Query; three apps in one package (`app/platform`, `app/admin`, `app/pos`) |
| Shared | `shared/` (`@universalpos/shared`, built to `dist`): registry, plans, money, setup sheets, printer address |
| Print agent | `print-agent/universalpos-print-agent.mjs` (Node script, polls the API) |
| Tests | API ~1,340 and web ~380 vitest tests (live counts: `pnpm test`, `pnpm test:web`) |
| Docker | project `universal-pos`; web 9181, API 8081, PgBouncer 6442, Postgres 5443, Redis 6381 |
| Uncommitted | folder restructure follow-ups, dashboards, product/stock foundation (0092 applied locally), this document |

### 2.2 Architecture in one view

- **Two planes.** Control plane = `platform` schema, `/api/platform/*`. Tenant plane = `app`
  schema (RLS, tenant GUC per transaction), `/api/t/*`. Separate sessions and identity tables.
  Platform tokens are refused by tenant routes and the reverse.
- **Backend layout.** `backend/src/{server,database,middleware,utils,jobs,modules,routes}`;
  modules: authentication, authz, billing, businesses, inventory, metering, notifications,
  offline, orders, payments, platform, privacy, products, reports, tax, users,
  `business-types/restaurant/kitchen`. Routes are tables; handlers hold no SQL.
- **Registry.** `shared/src/constants/businessTypes.ts` (terms, nav, modules, theme, workflow,
  status). The database stores only the key (`platform.tenant.business_type`).
- **Entitlements.** Versioned document cached in Redis; plan gates and module gates are
  enforced in `middleware/routeRegistry.ts`.

### 2.3 Feature map (source file and real status)

| Area | Source | Status |
|---|---|---|
| Tenant provisioning, owner invite record, slug, logo, colours | `backend/src/modules/platform/{provisioning,tenantAdmin,branding}.ts` | Complete |
| Create-business wizard (5 steps) | `frontend/src/features/restaurants/platform/NewRestaurantModal.tsx` | Complete |
| Business type + modules per tenant | `shared/.../businessTypes.ts`, `platform/tenantModules.ts`, migrations 0089, 0091 | Complete (5 of 7 types are definitions) |
| Platform roles: super_admin, sales, support, billing, read_only | `modules/authz/platformRoles.ts`, `platformPermissions.ts` | Complete for these five; **no Sales Manager** |
| Sales Person scoping ("my book") | `platform/salesScope.ts`, `provisioning_request` | Partial: attribution only |
| Plans, versions, subscriptions, segments, trial, upgrade/downgrade | `modules/billing/*`, `platform/planCatalogue.ts` | Complete |
| Invoices, credit notes, dunning, suspension ladder | `modules/billing/{invoicing,invoiceLedger,dunning}.ts`, jobs | Complete engine; **not scheduled end to end** (see 3.4) |
| Super Admin dashboard | `features/dashboard/platform/*` | Partial: clients, plans, invoices, activity |
| Impersonation (time-boxed, reasoned) | `modules/platform/impersonation.ts` | Complete |
| Restaurant POS (order → KOT → bill → pay), day end, bill edits | `modules/{orders,payments}`, `features/billing/*`, `features/orders/pos` | Complete |
| Counter-sale POS (General Retail) | `features/billing/billing/NewOrder.tsx` | Complete (preview) |
| Kitchen printing, print agent | `modules/business-types/restaurant/kitchen/*`, `print-agent/` | Complete; physical printers unverified |
| Business Admin screens | `app/admin`, `features/*/admin` | Complete for restaurants |
| Stock ledger, suppliers, purchase orders, goods receipt | migrations 0031–0035 | Tables only; routes/screens retired 0064 |
| Product SKU, brand, cost, reorder, stock tracking, adjustments | migration 0092, `modules/inventory/stock.ts`, `routes/handlers/inventory.ts` | Partial: backend + tests; no stock screen |
| Customers, loyalty | tables and keys only | Retired (0064) |
| Offline sync | `modules/offline/*` | Complete for safe operations |
| Installable POS web app | `frontend/public/pos-sw.js`, manifest route | Complete (no APK) |
| Support tickets; Sales Manager; targets; commissions; follow-ups | — | **Missing** |
| MFA, API rate limiting, security headers | — | **Missing** |
| User-facing notifications; email delivery | `platform.outbox` only | **Missing** |
| Optical Shop | registry key only | **Not started** |

### 2.4 Unused, duplicate and restaurant-specific

- **Unused/retired:** inventory, purchasing, recipe, customer, loyalty tables and their
  permission keys (`KEYS_WITHOUT_ROUTES` in `routes/index.ts`); Standard/Pro plan versions;
  the `pgbouncer-statement` service (test only).
- **Duplicates:** no structural duplicates. Two section lists (`ADMIN_SECTION_KEYS` in
  `shared`, `SECTIONS` in `app/admin/App.tsx`) are kept equal by a test.
- **Restaurant dependencies still in shared code:** words in some screens, the POS checkout,
  bill headings, the `kot` and `tables` plan features, kitchen routes and tickets.
- **Security findings:** see section 12.

---

## 3. Restaurant functional specification

Routes (verified in `app/*` and CLAUDE.md): `/{slug}` Restaurant Admin, `/{slug}/pos`
Restaurant POS (also `/{slug}/kot` and `/{slug}/billing`), `/superadmin` platform console.

> **Conflict to resolve:** the brief lists `/{slug}?to=pos` for till registration. In this
> code that query **was removed on 2026-10-16**. A till is registered by the manager signing
> in on `/{slug}/pos` (first launch), then a staff PIN; the plan's device limit decides
> whether another till may register. Decide whether to restore `?to=pos` (a redirect to
> `/{slug}/pos`) or keep the current flow.

### 3.1 Restaurant Admin (`/{slug}`)

| Requirement | Status | Source |
|---|---|---|
| Dashboard | Complete | `features/dashboard/admin/Dashboard.tsx` |
| Branding | **Partial**: shown; edited only by Sales/Super Admin (colours, logo, address), not by the manager | `features/restaurants/admin/RestaurantPage.tsx`, platform `tenantAdmin.ts` |
| POS install + QR code | Complete | `features/dashboard/admin/InstallPosApp.tsx` |
| Menu categories, items, single + combo, add-ons, price, prep time | Complete | `modules/businesses/setup.ts`, `features/settings/admin/setup/*` |
| Tax configuration | Complete | `modules/tax/*`, `features/settings/admin/TaxRates.tsx` |
| Printer configuration | Complete | `adminResources.ts` (`printers`), print-agent routes |
| POS staff listing | Complete (read only; Sales sets sign-ins) | `routes/index.ts` (`users`) |
| Bills, revisions, day-end submit, reopen, "Allow POS Bill Editing" | Complete | `modules/payments/{billHistory,billRevision,dayEnd}.ts`, `features/billing/admin/Bills.tsx` |
| Receipt customisation (layout, headings, footer) | Complete | `features/billing/admin/PrintedBill.tsx`, migrations 0078, 0088 |

### 3.2 Staff and POS

| Requirement | Status | Source |
|---|---|---|
| Name-card login, 4-digit PIN, permission-based access | Complete | `GET /public/restaurants/:slug/till/staff`, `POST /auth/:slug/pin`, `authentication/` |
| Till registration within the plan limit | Complete (see conflict above) | `authentication/deviceAuth.ts` |
| New order, dine-in (`D-n`), parcel (`P-n`), customer/parcel name | Complete | `features/billing/billing/NewOrder.tsx`, `modules/orders/*` |
| Menu selection, quantities, item notes, confirm, kitchen info | Complete | same; `kot_line`, `orderTickets.ts` |
| Cash, card, UPI, other (wallet, voucher in engine); full, partial, mixed; outstanding; cash change | Complete | `features/billing/billing/PaymentPanel.tsx`, `payments/billing.ts` |
| Customer, kitchen and counter copies; reprints; payment history | Complete | `features/billing/print/*`, `routes/pos.ts` |
| Bill revisions with reasons, manager-controlled; day-end summary and reopen | Complete | `payments/billRevision.ts`, `dayEnd.ts` |
| USB, Bluetooth (Web Serial), network, Wi-Fi/Ethernet, print agent, paper sizes, logo/tax on paper | Complete in code | `features/billing/print/{serialPrinter,escpos,receipt}.ts`, `print-agent/` |

### 3.3 Basic plan (verified in `shared/src/constants/plans.ts`)

One branch, **two tills** (`devices: 2`), **four users including the owner** (`users: 4`),
KOT/kitchen printing on (`kot: true`), KDS off, staff tablets off, tables off, reports
`basic`. Standard and Pro stay as retired plan versions; existing subscriptions keep them.

### 3.4 Known incomplete functionality (not marked complete)

| Item | Real state |
|---|---|
| Manager invitation delivery | The invite is stored (hashed token) and an outbox event is written, but **no email transport exists** — the outbox consumer states "delivery is someone else's problem" (`modules/notifications/outboxConsumers.ts`). Today the Sales person gives the credentials in person. |
| Automatic invoice generation | `invoicing.ts` exists but **no scheduled job** creates invoices (`jobs/registry.ts` has usage, outbox, print, stock, partitions, ladder and checks only). |
| Automatic renewal billing | `billing/renewal.ts` exists; **not scheduled**. |
| Payment gateway integration | Webhook verification and event idempotency exist (`billing/webhooks.ts`, gateways `razorpay`/`stripe`/`manual` named); **no checkout or API adapter**. |
| Restaurant reports | Basic sales report, staff, exception and export routes exist; Basic plan gets the basic tier; advanced tier gated. |
| Split bills | Server supports `whole`, `by_line`, `by_guest`, `by_percentage` (`payments/billing.ts`); the till UI only sends `whole` (`features/billing/billing/Desk.tsx`). |
| GST review | **Pending qualified review** (`docs/backend/gst-review.md`); nothing is claimed compliant. |
| Physical printer verification | Not done on real devices; tests use fakes. |

---

## 4. Optical Shop functional architecture (proposed — needs owner confirmation)

The optical app is its own business module: its own admin, its own POS, its own data. It
reuses only platform services (identity, tenants, plans, audit, billing engine, product and
stock ledger, payments). No restaurant screen or workflow is reused.

### 4.1 Modules

| Module | Scope |
|---|---|
| **Dashboard** | Today's sales; pending prescriptions; pending customer orders; ready for delivery; outstanding payments; inventory alerts |
| **Customers** | Profile, contact details, history, prescription history, previous purchases |
| **Prescriptions** | Right and left eye: SPH, CYL, Axis, ADD, PD (and near/distance PD); near and distance details; date; prescribing doctor; attachment (image/PDF, size- and type-limited, re-encoded) |
| **Products** | Frames, sunglasses, contact lenses, optical lenses, accessories; brand, category, SKU, barcode, purchase and selling price, stock |
| **Optical orders** | Customer → prescription → frame → lens → coating/options → measurements → quotation → advance → balance → status → expected delivery |
| **Billing** | Full, partial and mixed payment; discount; tax; returns; refunds; receipt printing |
| **Inventory** | Frame and lens stock, brand-wise stock, suppliers, purchase records, adjustments, low-stock alerts |

### 4.2 Order lifecycle

`quotation → confirmed (advance taken) → in lab/ordered → received → ready for delivery →
delivered`, with `cancelled` allowed before delivery (advance refunded by a credit note).
Status changes are rows in an append-only history, as with bills.

### 4.3 Data model (new tenant-plane tables, all with `tenant_id`, RLS and composite FKs)

`customer`, `optical_prescription` (+ eye rows or typed columns per eye), `optical_order`,
`optical_order_line` (frame, lens, options, snapshotted price), `optical_order_status_event`,
`optical_attachment`. Frames, lenses and accessories are catalogue items on the shared
product foundation (`menu_item` kinds, brand, SKU, stock ledger); lens-specific fields
(index, coating, type, power range) are validated extension attributes defined by the
registry, never columns on a shared table.

### 4.3 Reuse vs new

Reused: product/stock ledger, brands, suppliers and purchase orders (when built), payment
and bill engine, printing, tax, audit. New: customers, prescriptions, optical orders and
their screens.

### 4.4 Questions the business owner must answer before building

1. Is the sale a **bill at delivery**, or is the **advance** also an invoice? (Tax point.)
2. Do lenses get **made in-house or sent to a lab**? Is a lab/supplier order tracked?
3. Which **lens attributes** are mandatory (index, coating, tint, progressive)? Any lens
   **power-range pricing** rules?
4. **Eye test / doctor** booking inside the product, or prescriptions entered only?
5. **Customer consent and data retention** for health data (prescriptions are sensitive).
6. **Returns/exchange** window and rules for custom-made lenses (usually non-returnable).
7. **Warranty** on frames and lenses, and service repairs.
8. Multi-branch: stock transfers and shared customers across branches?
9. SMS/WhatsApp readiness alerts (needs a messaging provider).
10. Insurance or corporate billing? Loyalty?
11. Which plans include Optical, and its pricing.

---

## 5. Application hierarchy (8 applications)

| # | Application | Plane | Users | Shell and navigation (summary) |
|---|---|---|---|---|
| 1 | **Super Admin** | control | super_admin | Dashboard, Businesses, Business Categories, Sales Management, Sales Managers, Sales Persons, Plans, Subscription Billing, Revenue/Platform Analytics, Support, Security Centre, Audit Logs, Notifications, Settings |
| 2 | **Sales Manager** | control | sales_manager | Dashboard, Sales Persons, Assignments, Targets, Clients, Performance, Commission reports, Follow-ups, Team analytics |
| 3 | **Sales Person** | control | sales | Dashboard, Create Client, My Clients, Category selection, Client details, Subscription, Branch configuration, Follow-ups, Performance, Commission, Notifications, Profile |
| 4 | **Support** | control | support | Dashboard, Tickets, Priority, Assignment, Issue tracking, History, audited tenant access |
| 5 | **Restaurant Admin** | tenant | owner/manager | Section 3.1 (`/{slug}`) |
| 6 | **Restaurant POS** | tenant | staff (PIN) | Section 3.2 (`/{slug}/pos`) |
| 7 | **Optical Admin** | tenant | owner/manager | Section 4 modules (dashboard, customers, prescriptions, products, orders, inventory, billing, settings) |
| 8 | **Optical POS** | tenant | staff | Customer, prescription, frame and lens selection, quotation, advance, billing, delivery |

Applications 1–4 share the platform identity (`platform_user` with different platform
roles) and one authentication system; 5–8 share the tenant identity. A platform user is
never a tenant user; support reaches a tenant only through audited impersonation.

---

## 6. Business module architecture (registry)

One registry entry per business type, today holding `key, label, status, workflow,
description, terms, nav, navLabels, modules, theme`. Target additions (optional, defaults
keep old entries valid): `adminApp`, `posApp` (which shell to load), `permissions`
(requirements), `defaultRoles`, `workflows`, `dataModels` (extension tables), `entitlements`
(compatible plans), `itemFields`, `activation`.

Rules: no code branches on a type's name; adding a type = one registry entry, one database
CHECK (a test already ties both), and its own `business-modules/<type>` folders; a type never
edits another type's folder. **Restaurant and Optical each load their own admin and POS
applications** — there is no shared generic POS page for both. The existing counter-sale
screen remains the base for simple retail types until each gets its own module.

---

## 7. Frontend structure

Target (from the brief):

```
frontend/
  apps/            superadmin  sales  support  business-admin  pos
  packages/        ui  design-tokens  auth  api-client  forms  charts  business-registry
  business-modules/
    restaurant/    admin  pos  components  pages  hooks  services  types
    optical/       admin  pos  components  pages  hooks  services  types
    clothing  supermarket  mobile-shop  salon  gym
```

Comparison with the repository and file-by-file matrix:

| Current file or folder | Target | Notes |
|---|---|---|
| `src/app/platform/{App,main,tokens}.tsx` | `apps/superadmin`, `apps/sales`, `apps/support` shells | Split one shell by role; reuse screens |
| `src/app/admin/{App,main,tokens,viz}` | `apps/business-admin` | Shell loads the type's admin module |
| `src/app/pos/{App,main}.tsx` | `apps/pos` | Shell loads the type's POS module |
| `src/features/restaurants/platform/*` | `apps/superadmin` (businesses) and `apps/sales` (my clients) | One screen set, two role views |
| `src/features/dashboard/platform/*` | `apps/superadmin` | |
| `src/features/billing/platform/*`, `features/users/platform/*`, `features/settings/platform/*` | `apps/superadmin` | |
| `src/features/auth/platform/*` | `packages/auth` + app sign-in pages | |
| `src/features/dashboard/admin/*` | `business-modules/restaurant/admin` (+ shared widgets to `packages/ui`) | Business-specific cards stay in the module |
| `src/features/settings/admin/*` (menu, setup, tax, tables) | `business-modules/restaurant/admin` | Tax stays shared |
| `src/features/billing/admin/*`, `features/billing/history/*` | `business-modules/restaurant/admin` | Bills, printed bill |
| `src/features/orders/admin/*`, `features/access/admin/*`, `features/restaurants/admin/*` | `business-modules/restaurant/admin` | |
| `src/features/billing/billing/*`, `features/orders/pos/*`, `features/auth/pos/*`, `features/restaurants/pos/*` | `business-modules/restaurant/pos` | Counter-sale variant stays for retail |
| `src/features/billing/print/*` | `packages/print` (shared) | Used by every POS |
| `src/components/ui/*`, `components/common/*` | `packages/ui` | Direct move |
| `src/components/platform/*`, `components/admin/*`, `components/pos/*` | `packages/forms`, app-local | Split by use |
| `src/services/{api,platformApi,storage,lease}.ts` | `packages/api-client`, `packages/auth` | Merge the two clients |
| `src/lib/{business,businessContext,money,remote,plans}.ts*` | `packages/business-registry`, `packages/ui`, `packages/api-client` | |
| `src/styles/*`, `app/*/tokens.ts`, `business-themes.css` | `packages/design-tokens` | |
| `app/admin/viz.ts` and chart code | `packages/charts` | |
| `shared/src/constants/businessTypes.ts` | stays in `shared`, exposed as `business-registry` | |

**Recommendation:** do the Super Admin/Sales/Support shell split and the module folders
first inside the existing Vite project; convert to a pnpm workspace with `apps/` and
`packages/` when a second app must be deployed independently. This avoids a very large file
move with no immediate user benefit; the matrix above is the complete move list either way.
Navigation stays permission- and module-driven (`visibleSections`, `sectionHasModule`).

---

## 8. Backend structure

Target:

```
backend/src/
  server  config  database  security  middleware  routes
  modules/
    authentication  authorization  platform  sales  tenants  business-types
    subscriptions  billing  payments  customers  inventory  products  orders
    reports  notifications  audit
    business-modules/  restaurant  optical
  tests/
```

| Target module | Current | Action |
|---|---|---|
| authentication, authorization | `authentication`, `authz` | Keep; optional rename |
| platform, tenants | `platform` | Keep; split `tenants/` when it grows |
| sales | `platform/salesScope.ts` | **New** (teams, assignments, targets, follow-ups, commissions) |
| business-types | registry in `shared` + `business-types/` | Keep registry shared; code per type below |
| subscriptions, billing, payments | `billing`, `payments` | Keep; add Enterprise data, discounts, scheduled invoicing |
| customers | retired tables | **Revive for Optical** (tenant customer + consent) |
| inventory, products | `inventory`, `products` | Continue (stock screens, purchasing) |
| orders, reports, notifications | exist; notifications = outbox | Add user-facing notification store and an email transport |
| audit | `middleware/` + `platform/activity.ts` | Keep; add a `security/` folder for rate limit, MFA |
| business-modules/restaurant | `business-types/restaurant/kitchen`, restaurant parts of `orders`, `payments`, `businesses/setup.ts` | Move restaurant-only logic here gradually; common order/bill engine stays shared |
| business-modules/optical | — | **New** |

Common logic (orders engine, bills, payments, tax, stock ledger, audit) stays in shared
modules; workflows that only one type uses live under `business-modules/<type>`. Handlers
stay thin; every route declares permission, audit and gates.

---

## 9. Database review and plan

### 9.1 Verified strengths
RLS (`USING` + `WITH CHECK`) on every `app` table, asserted by tests; the application role
cannot update or delete audit tables; no `platform → app` foreign keys; money as integer
minor units; statuses as `text` + `CHECK`; partial unique indexes for retained history;
append-only ledgers; every migration reversible and exercised on data.

### 9.2 Findings
| # | Finding | Kind |
|---|---|---|
| D1 | No tables for Sales Manager, teams, targets, assignments, follow-ups, commissions, support tickets, notifications | Gap |
| D2 | Sales attribution only in `provisioning_request.requested_by_platform_user_id`; no assignment history | Gap |
| D3 | Plan limits cover branches, devices, users only (no storage, discounts, Enterprise) | Gap |
| D4 | Retired inventory/purchasing/customer tables still present, empty in the dev database | Reusable |
| D5 | `stock_movement` deliberately unpartitioned (its idempotency needs one unique key) | Accepted; plan an archive |
| D6 | No optical, apparel, serial/IMEI, appointment or membership tables | Gap, by design |

### 9.3 Plan (additive only)
- **Control plane:** `sales_team`, `sales_team_member`, `sales_assignment` (history),
  `sales_target`, `sales_followup`, `commission_rule`, `commission_entry`, `support_ticket`,
  `support_ticket_event`, `platform_notification`, `mfa_credential`, `session_family`
  (refresh rotation), discount/coupon tables; plan data for Enterprise.
- **Tenant plane:** `customer`; **Optical:** section 4.3; **Restaurant:** no change (kitchen,
  tables, KOT, bills exist); other types add their own tables when approved. Variants are
  child menu items (decided); per-type attributes are validated extension data.
- Every new tenant table: `tenant_id NOT NULL`, RLS with `WITH CHECK`, composite FKs.

### 9.4 Migration risks
Additive migrations only; no drops, no edits to applied files. A `down` may drop
configuration tables but never recorded events (movements, bills, commissions paid). The
role/database rename is an operational procedure (section 11), not a migration.

---

## 10. Platform and Sales workflow

```
Super Admin
  → creates Sales Manager                 (platform_user, role sales_manager)
  → Sales Manager creates Sales Person    (role sales, member of the manager's team)
  → assigns Sales Person (team / region)  (sales_assignment, history kept)
  → Sales Person creates a client         (Restaurant or Optical; sees only own/assigned clients)
  → selects the subscription (plan version, trial or paid)
  → tenant is created (one transaction: tenant, subscription, roles, first branch, owner invite)
  → owner account is activated            (invite token, hashed; credentials set by Sales today)
  → Business Admin (/{slug})
  → business-specific POS (/{slug}/pos)
```

Rules: a Sales Person reaches only clients they created or were assigned (a client outside
their book answers as *unknown*, never *forbidden*); a Sales Manager sees their team's;
reassignment writes history; every step is audited in the platform log; the owner never sees
platform data; support reaches a tenant only by reasoned, time-boxed impersonation.

### Platform permission matrix (target)

| Capability | Super Admin | Sales Manager | Sales Person | Support | Billing | Read-only |
|---|---|---|---|---|---|---|
| Create/edit any business | ✔ | team's | own book | — | — | — |
| Assign clients | ✔ | team | — | — | — | — |
| Targets, commissions | ✔ | set for team | view own | — | view | — |
| Plans and prices | ✔ | — | view | — | ✔ | view |
| Invoices, payments, dunning | ✔ | — | — | — | ✔ | view |
| Tickets | ✔ | — | create | ✔ | — | — |
| Impersonate | ✔ | — | — | ✔ (reasoned, read-only default) | — | — |
| Staff and settings | ✔ | — | — | — | — | — |
| Audit log | ✔ | — | — | ✔ | ✔ | ✔ |

---

## 11. KatKitchen dependency inventory and removal plan

| Area | Where | Reference |
|---|---|---|
| Database roles | 27 migration files, bootstrap, compose healthcheck, deploy docs | `katkitchen_owner`, `katkitchen_app`, `katkitchen_platform_readonly` (~226 uses) |
| Database names | bootstrap, `.env.example`, compose, tests | `katkitchen`, `katkitchen_test`, `katkitchen_probe` |
| Docker | `docker-compose.yml` | volume key `katkitchen_pgdata` |
| Deployment | `render.yaml`, `render.free.yaml`, `deploy/` | service names `katkitchen-api/-web/-db/-scheduler/-redis` |
| Backend code, scripts, docs | 30 + 3 + 6 files | comments, examples |
| Frontend | 3 files | brand assets `katkitchen-mark`, `katkitchen-wordmark` |

Already independent: package names, Docker project, containers, images, ports, titles,
seeded demo credentials.

**Strategy (nothing renamed in this phase):**
1. Applied migrations are checksummed and name the roles in `GRANT`/`OWNER` statements, so
   they are never edited and a fresh database must still be bootstrapped with the legacy names.
2. **Stage A (default):** keep the names as hidden internal identifiers and document them.
3. **Stage B (optional):** after the schema exists, `ALTER ROLE … RENAME` and
   `ALTER DATABASE … RENAME` (privileges follow the role id), in a maintenance window with a
   verified backup; update `.env`/secret store, compose healthcheck, bootstrap scripts and
   pooler config; re-set role passwords through the secret store (never in the repo); run the
   startup probe and the full tests. Rollback: rename back.
4. **Stage C:** new environments bootstrap legacy names then run Stage B automatically.
5. Order after approval: docs/comments → brand assets → compose volume key (copy data first)
   → Render service names (URLs change; plan redirects) → roles/database.

---

## 12. Security audit and risk register

**Present:** separate platform/tenant auth; permission keys; RLS; argon2id; tenant GUC and
startup probe; append-only audit; time-boxed impersonation; credential lockout with capped
doubling delay; identical answers for unknown user and wrong password; POS idempotency keys;
webhook signature, event-id idempotency and monotonic guard; separation-of-duties rules;
Redis cache fails closed; no card numbers stored; no secrets in the repository.

| ID | Severity | Issue | Where | Fix |
|---|---|---|---|---|
| S1 | **High** | No MFA for privileged platform accounts | `authentication/platformAuth.ts` | TOTP + recovery codes, required for super_admin, billing, support, sales_manager |
| S2 | **High** | Refresh tokens are stateless: no rotation, no reuse detection, no session list | `authentication/jwt.ts`, `routes/handlers/auth.ts` | Session family table, rotate on refresh, revoke on reuse, "sign out everywhere" |
| S3 | **High** | No API-wide rate limiting (only credential lockout) | `server/app.ts` | Rate limit per IP and tenant; stricter on auth, public and webhook routes |
| S4 | **Medium** | No security headers (HSTS, CSP, frame, referrer) | `deploy/web.nginx.conf` | Add and test against POS and print flows |
| S5 | **Medium** | No dependency or secret scanning; no CI configuration in the repo | repo root | CI with audit/OSV and secret scan |
| S6 | **Medium** | Database TLS and encrypted backups unconfirmed *(not verified on hosting)* | `deploy/`, `database/` | `sslmode=verify-full` in production; encrypted backups; rehearsed restore |
| S7 | **Medium** | Image/file uploads: base64 JSON with size and type caps, no re-encoding; prescriptions will add sensitive attachments | `platform/branding.ts` | Re-encode, strip SVG scripts, private storage, access audit |
| S8 | **Medium** | Sales Manager/Support scoping rules not yet written | `authz/platformRoles.ts` | Matrix in section 10 before building |
| S9 | **Medium** | Health data (prescriptions) needs consent, retention and access logging | future optical tables | Privacy module (`modules/privacy`) extended |
| S10 | **Low** | Retired permission keys remain | `routes/index.ts` | Remove with a catalogue migration |
| S11 | **Low** | No single cross-tenant matrix test over every tenant route | `backend/tests` | Generated test: tenant B token on every tenant route → 403/404 |
| S12 | **Low** | No backup/disaster-recovery runbook | `docs/deployment` | Write and rehearse |

---

## 13. Subscriptions (changes required)

Today: plan versions, monthly and yearly periods, 14-day trial, segments, immediate upgrade
and boundary downgrade (over-limit downgrade fails and notifies), invoices and credit notes
with gapless numbers, dunning, suspension ladder (past_due → soft_lock → hard_lock →
retention → purge), reactivation, entitlement document, tenant modules. A billing job never
takes a restaurant offline by itself.

Needed: Enterprise plan data; employee and storage limits; discounts/coupons; modules allowed
per plan; commissions created on paid invoices and reversed by credit notes; **scheduled
invoicing and renewal jobs**; a real payment-gateway adapter; an email transport.

---

## 14. Folder structure (complete target)

```
universalpos/
  frontend/  apps/  packages/  business-modules/        (section 7)
  backend/   src/{server,config,database,security,middleware,routes,modules}  tests/
  shared/    registry, plans, money, setup sheets
  database/  bootstrap/  migrations/  pgbouncer/
  print-agent/
  deploy/    Dockerfiles, nginx, start scripts, crontab
  scripts/   database/ deployment/ development/ maintenance/
  docs/      architecture/ frontend/ backend/ database/ security/ business-modules/{restaurant,optical}/ development/
  universal.pos.md   CLAUDE.md   README.md
```

---

## 15. Phased implementation plan

Already done in this repository (mapped to the new sequence): rebrand and credential
clean-up, folder restructure, registry and counter-sale checkout, tenant modules, create
wizard, dashboards, product/stock foundation (partial). They count toward Phases 2–3.

| Phase | Features | Affected files | Database | Depends on | Security | Tests | Acceptance |
|---|---|---|---|---|---|---|---|
| **1 Audit and architecture** | This document; owner answers (4.4); decision on `?to=pos` | `universal.pos.md` | none | — | none | none | You approve sections 16 items |
| **2 Clean foundation** | Finish product/stock foundation; KatKitchen Stage A (docs, brand assets, comments); CI with scanning; rate limiting, security headers, refresh rotation, MFA; backend `security/` folder; legacy-name documentation | backend `server/`, `middleware/`, `authentication/`, `deploy/web.nginx.conf`, CI file | `session_family`, `mfa_credential` | Phase 1 | S1–S5 closed | each fix with a failing-then-passing test; full suites green | Scanners pass; auth tests prove rotation and MFA |
| **3 Super Admin and Sales apps** | Sales Manager role and tables; teams, assignments, targets, follow-ups, commissions; Sales Manager, Sales Person, Support shells; Super Admin expansion (categories, analytics, security centre, notifications) | `modules/platform`, new `modules/sales`, `app/superadmin|sales|support`, `features/*/platform` | control-plane tables in 9.3 | Phase 2 | scoping matrix (section 10); every route audited | scoping tests (own book, team, cross-team); permission matrix test | A Sales Person cannot read another's client; manager sees team only |
| **4 Complete Restaurant** | Move restaurant code into `business-modules/restaurant/{admin,pos}`; manager-editable branding; split-bill UI; restore `?to=pos` if chosen; email transport for invites; reports review; physical printer verification; GST review sign-off | `features/*`, `modules/orders|payments|businesses`, `print-agent/` | none or small | Phase 2 | invite token delivery handling | existing restaurant suites unchanged and green; split-bill tests | Restaurant checklist in 3.1–3.2 verified on real devices |
| **5 Complete Optical** | Customers, prescriptions, optical orders, quotation/advance/balance, billing, returns/refunds, inventory, dashboard; Optical Admin and POS | `modules/business-modules/optical`, `business-modules/optical/*`, registry | tables in 4.3 | Phase 3, owner answers | health-data privacy, consent, attachment security | prescription validation, order lifecycle, advance/balance arithmetic, isolation | A full optical sale from prescription to delivery in tests and a manual run |
| **6 SaaS billing and analytics** | Scheduled invoicing and renewal; gateway adapter; Enterprise plan, discounts, storage and employee limits; commissions; revenue and platform analytics | `modules/billing`, `jobs/registry.ts` | plan data, discount tables, `commission_entry` | Phase 3 | webhook verification kept, idempotent payments | job postconditions, gateway sandbox tests, commission reversal | A subscription renews and invoices without a person; commission posts |
| **7 More business modules** | Clothing, Supermarket (barcode, weight), Mobile (IMEI, warranty), Salon, Gym, Pharmacy, Electronics, Hardware — one at a time | one folder per type | per-type tables | Phase 5 pattern | per-type data rules | per-type suites | Each type loads its own admin and POS |
| **8 Security, testing, production** | Generated cross-tenant matrix test; TLS to the database; encrypted backups and tested restore; monitoring and alerts; load test; Stage B role rename; production deploy | `deploy/`, `database/`, `docs/deployment` | rename procedure | all | S6, S11, S12 closed | full regression, restore drill | Restore drill passes; no High risks open |

---

## 16. Decisions needed from you

1. Approve the **application hierarchy** (section 5) and the **Sales Manager** role.
2. Approve the **frontend approach** (section 7): keep one Vite project and add shells and
   module folders first, workspace split later — or do the full `apps/` + `packages/` split now.
3. Restaurant: restore `/{slug}?to=pos` or keep the current till-registration flow (section 3).
4. Choose the **KatKitchen strategy** (section 11): Stage A only, or A then B.
5. Answer the **optical owner questions** (section 4.4).
6. Confirm the **phase order** (section 15), in particular security work before the new apps.

Until you approve, nothing is implemented. The unfinished product/stock work (stock screen,
route-count and key ratchets) stays paused as you instructed.

---

## 17. Reference: running it

`docker compose up -d --wait` (project `universal-pos`; `pnpm stack:probe` for the pooling
test; `docker compose down` keeps data). Host ports: web 9181, API 8081, PgBouncer 6442,
Postgres 5443, Redis 6381, statement-mode pooler 6443. URLs: `/{slug}`, `/{slug}/pos`,
`/superadmin`, API `/healthz`. Commands: `pnpm typecheck` (also `npx tsc --noEmit` in each
package), `pnpm test`, `pnpm test:web`, `pnpm db:status|migrate|rollback`, `pnpm build`.
Environment variable **names** (values only in `.env`): `DATABASE_URL_OWNER`,
`DATABASE_URL_APP`, `DATABASE_URL_APP_DIRECT`, `DATABASE_URL_PLATFORM_READONLY`,
`DATABASE_URL_POOLED`, `DATABASE_URL_POOLED_STATEMENT`, `REDIS_URL`, `JWT_SIGNING_KEY`, `PORT`,
`AUDIT_PARTITION_MONTHS_AHEAD`, `COMPOSE_PROJECT_NAME`.
