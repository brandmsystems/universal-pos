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

**Status (2026-11-28, later):** Phase 1 is complete. **Phase 2 is approved with a limited scope** (section 15):
the foundation only. Optical, route and nginx changes, till pairing and destructive migrations are excluded and
stay pending. Approval statuses are in section 16.3.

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
| Create-business wizard (5 steps) | `frontend/src/features/tenants/platform/NewRestaurantModal.tsx` | Complete |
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

> **Approved decision (section 16, item 3):** the manager registers tills at
> **`/{slug}/admin/tills`**, and **POS access requires a registered till**. This replaces both
> the removed `/{slug}?to=pos` entry and today's behaviour, where a correct staff PIN on a
> browser that is not yet a till registers it automatically within the plan's device limit
> (`authentication/deviceAuth.ts`, CLAUDE.md "Identity and sign-in"). **Not built yet:** today
> the manager screens live at `/{slug}/<section>` (for example `/{slug}/tablets`), not under
> `/{slug}/admin/`. Implementing this changes the admin address scheme, the sign-in rules and
> their tests; it is scheduled in Phase 4. Until then CLAUDE.md describes what runs.

### 3.1 Restaurant Admin (`/{slug}`)

| Requirement | Status | Source |
|---|---|---|
| Dashboard | Complete | `features/dashboard/admin/Dashboard.tsx` |
| Branding | **Partial**: shown; edited only by Sales/Super Admin (colours, logo, address), not by the manager | `features/tenants/admin/RestaurantPage.tsx`, platform `tenantAdmin.ts` |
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

> **Approved scope (section 16, item 5):** customers, prescriptions, frames, lenses,
> sunglasses, inventory, barcode, orders, delivery tracking, advance payments, billing,
> taxes, returns and refunds. The table below is the fuller proposal; rows or details that
> go beyond that list (contact lenses and accessories as catalogue classes, the dashboard
> widgets, prescription attachments) remain **proposed and need owner confirmation**.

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

### 4.3a Reuse vs new

Reused: product/stock ledger, brands, suppliers and purchase orders (when built), payment
and bill engine, printing, tax, audit. New: customers, prescriptions, optical orders and
their screens.

### 4.4 Questions for the Optical Shop owner

**Status of all 36 questions: Pending Owner Confirmation.** The "recommended default" is a suggestion so work can start if
the owner has no preference; it is **not** a confirmed requirement and nothing is built on it
until the owner answers. Anything the owner does not need is marked "not needed" and left out.
**F1 and F2 also need accountant confirmation** (tax rates, tax point, advance as receipt or invoice).
**No Optical functionality is implemented until the owner confirms the requirements.**

**A. Business workflow and shop configuration**

| # | Question | Recommended default | Status |
|---|---|---|---|
| A1 | Is it one shop or several branches? Do branches share customers and stock? | One branch at start; customers shared tenant-wide; stock per branch | Pending Owner Confirmation |
| A2 | Are lenses cut in your own workshop, sent to a lab, or both? Do you want lab orders tracked? | Track a lab/supplier order per optical order, status only | Pending Owner Confirmation |
| A3 | Do you run eye tests or only enter prescriptions brought by customers? | Enter prescriptions only (no eye-test booking) | Pending Owner Confirmation |
| A4 | Business hours, holidays and a business-day cut-off for day-end? | Same day-end rule as restaurants (branch timezone, configurable start) | Pending Owner Confirmation |
| A5 | Which languages and currency? | English, shop's local currency | Pending Owner Confirmation |

**B. Products, frames, lenses and inventory**

| # | Question | Recommended default | Status |
|---|---|---|---|
| B1 | Which product classes do you sell: frames, sunglasses, optical lenses, contact lenses, accessories, services (eye test, repair)? | Frames, sunglasses, optical lenses first; contact lenses and accessories next | Pending Owner Confirmation |
| B2 | Frame details to record (brand, model, colour, size, material, gender)? | Brand, model, colour, size, material | Pending Owner Confirmation |
| B3 | Lens details (type single vision/bifocal/progressive, index, material, coating, tint, photochromic)? | Type, index, material, coating, tint | Pending Owner Confirmation |
| B4 | Do you price lenses by a fixed list or by power range? | Fixed price per lens product plus add-ons for coating/tint | Pending Owner Confirmation |
| B5 | Barcode: do your products already carry barcodes, or should the system print labels? | Scan existing barcodes; print labels later | Pending Owner Confirmation |
| B6 | Does every frame/lens need its own stock count, or only some? | Frames and sunglasses counted per piece; lenses counted per product | Pending Owner Confirmation |
| B7 | Low-stock level: one global number or per item? | Per item reorder level (already supported by the stock foundation) | Pending Owner Confirmation |
| B8 | Suppliers and purchase orders: do you want purchase records and receiving? | Yes — suppliers, purchase orders, goods receipt | Pending Owner Confirmation |
| B9 | Batch/expiry tracking (mainly for contact lenses and solutions)? | Optional per item, off by default | Pending Owner Confirmation |
| B10 | Stock transfers between branches? | Only if more than one branch (A1) | Pending Owner Confirmation |

**C. Prescription fields and measurements**

| # | Question | Recommended default | Status |
|---|---|---|---|
| C1 | Fields per eye: SPH, CYL, Axis, ADD, near/distance details, prism? | SPH, CYL, Axis, ADD per eye; prism and base only if the owner uses them | Pending Owner Confirmation |
| C2 | Pupillary distance: single PD, or right/left PD, near PD? | Distance PD (single) plus optional right/left | Pending Owner Confirmation |
| C3 | Frame/fitting measurements (segment height, vertex distance, pantoscopic tilt)? | Segment height only | Pending Owner Confirmation |
| C4 | Prescription date, prescribing doctor/clinic, validity period, source (own test or outside)? | Date, doctor name, source; validity flag after 2 years *(owner to confirm)* | Pending Owner Confirmation |
| C5 | Attach a photo/PDF of the prescription? | Yes, optional, size- and type-limited, private storage | Pending Owner Confirmation |
| C6 | May staff edit a saved prescription, or must it be superseded by a new one? | New record supersedes; old kept (history) | Pending Owner Confirmation |

**D. Customer management**

| # | Question | Recommended default | Status |
|---|---|---|---|
| D1 | Which details are required: name, phone, date of birth, address, email? | Name and phone required; others optional | Pending Owner Confirmation |
| D2 | Do you need consent for storing health data, and how long do you keep it? | Record consent at creation; retention period set by the owner | Pending Owner Confirmation |
| D3 | Customer lookup by phone, name, or barcode card? | Phone and name | Pending Owner Confirmation |
| D4 | Family/linked profiles under one phone number? | Yes, simple link | Pending Owner Confirmation |
| D5 | Loyalty or membership discounts? | Not needed at start | Pending Owner Confirmation |
| D6 | Who may view or export customer data? | Owner and manager only; every view audited | Pending Owner Confirmation |

**E. Orders, delivery and payments**

| # | Question | Recommended default | Status |
|---|---|---|---|
| E1 | Order stages you use: quotation → confirmed → at lab → received → ready → delivered? | Those six, plus cancelled | Pending Owner Confirmation |
| E2 | Is a quotation a saved document with its own number? | Yes, numbered, convertible to an order | Pending Owner Confirmation |
| E3 | Advance payment: any minimum percentage? Refundable if cancelled? | Any amount; refundable by credit note before lab work starts *(owner to confirm)* | Pending Owner Confirmation |
| E4 | How is expected delivery set (fixed days per lens type, or typed)? | Typed per order with a default per lens type | Pending Owner Confirmation |
| E5 | Notify customers when ready (SMS/WhatsApp/call)? | Show "ready" list at the counter first; messaging later (needs a provider) | Pending Owner Confirmation |
| E6 | Payment methods: cash, card, UPI, other? Mixed and part payments? | Same as the restaurant till | Pending Owner Confirmation |
| E7 | Home delivery or counter pickup only? | Counter pickup only | Pending Owner Confirmation |

**F. Billing, taxes, returns and refunds**

| # | Question | Recommended default | Status |
|---|---|---|---|
| F1 | Tax rates per class (frames, lenses, contact lenses, services) and country rules? | Tax class per item, as today; rates from the shop's accountant | Pending Owner Confirmation + **accountant confirmation** |
| F2 | Is the advance a tax invoice, or is the tax invoice issued at delivery? | Tax invoice at delivery; advance is a receipt *(needs an accountant's answer)* | Pending Owner Confirmation + **accountant confirmation** |
| F3 | Discounts: who may give them, and up to what limit? | Per-role cap, as the restaurant till does | Pending Owner Confirmation |
| F4 | Returns and exchanges: window, condition, and custom-made lenses (usually non-returnable)? | Standard items returnable within a set window; custom lenses not returnable | Pending Owner Confirmation |
| F5 | Refunds: back to the original method, store credit, or both? | Original method; credit note recorded | Pending Owner Confirmation |
| F6 | Warranty on frames and lenses, and free adjustments/repairs? | Record a warranty period per product | Pending Owner Confirmation |
| F7 | Receipt/invoice layout, logo, GST number? | Same printing system as the restaurant, optical wording | Pending Owner Confirmation |

**G. Reports and user permissions**

| # | Question | Recommended default | Status |
|---|---|---|---|
| G1 | Reports wanted: daily sales, pending orders, outstanding payments, stock value, low stock, brand-wise sales? | Those six | Pending Owner Confirmation |
| G2 | Who may see reports and cost prices? | Owner and manager only | Pending Owner Confirmation |
| G3 | Staff roles: optician, counter/cashier, lab technician, manager? | Cashier, optician (prescriptions and orders, no cost prices), manager, owner | Pending Owner Confirmation |
| G4 | Who may edit a bill, refund, or change a delivered order? | Manager only, with a reason (as restaurant bill edits) | Pending Owner Confirmation |
| G5 | Which plans include Optical, and at what price? | Decided by the platform owner, not the shop | Pending Owner Confirmation |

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

**Approved address scheme (section 16, item 1):**

| Address | Application |
|---|---|
| `/superadmin` | Super Admin |
| `/platform` | Platform staff console for **Sales Person, Support, Billing and Read-only** (and later **Sales Manager**): one sign-in, role-based landing pages (section 5.1, pending approval) |
| `/{slug}` | Business Admin (restaurant or optical, chosen by the business type) |
| `/{slug}/pos` | Business POS (restaurant or optical) |

Today `/platform` does not exist as a path: the console is served at `/superadmin` for every
platform role. Applications 1–4 share the platform identity (`platform_user` with different
platform roles) and one authentication system; 5–8 share the tenant identity. A platform user
is never a tenant user; support reaches a tenant only through audited impersonation.


### 5.1 Platform role routing — APPROVED (2026-11-28)

**Today (verified):** `/superadmin` and `/superadmin/{section}` serve Super Admin; every other
platform role shares one entry, `/platform.html` (`frontend/src/lib/platformPath.ts`,
`app/platform/App.tsx`). One document serves all roles; the screens each role sees are drawn
from a client copy of the role's permissions (`ROLE_SHAPES`) and **the server re-checks every
call** against the token's role (`backend/src/modules/authz/platformRoles.ts`). A non-Super-Admin
who opens `/superadmin` is sent to the shared entry; a Super Admin opened on the shared entry is
sent to `/superadmin`. `platform` is already a reserved slug.

**Recommendation:** keep `/superadmin` for Super Admin **only**, and serve **Sales Person,
Support, Billing and Read-only** (and later **Sales Manager**) at **`/platform`** (and
`/platform/{section}`), replacing the `.html` address while keeping `/platform.html` working as
an alias. One document, one sign-in, role-based layout and landing page.

| Role | Landing page | Sections | Keys it holds (server truth) | Must not reach |
|---|---|---|---|---|
| Sales Person | My dashboard (own clients) | My clients, Create client, Plans (view) | `platform.tenant.provision`, `.edit`, `.staff`, `.country`, `platform.subscription.create/change`, `platform.plan.create` + read-only set | Other people's clients (answered *unknown*), staff, billing, impersonation, audit |
| Support Staff | Support dashboard (client lookup, recent activity) | Clients (view, limited edit), Plans (view), Billing (view), Audit, Tickets (when built) | `platform.tenant.edit`, `platform.audit.view`, `platform.impersonation.start/revoke`, `platform.entitlement.republish`, `platform.dunning.outreach` + read-only set | Money changes, plan changes, platform staff, provisioning |
| Billing Staff | Billing dashboard (invoices, dunning, MRR) | Invoices, Dunning, Subscriptions, Plans (publish/retire), Audit | `platform.subscription.change/cancel/credit`, `platform.refund.issue`, `platform.tenant.suspend/export`, `platform.plan.version/retire`, `platform.audit.view` + read-only set | Provisioning, impersonation, platform staff |
| Read-only Staff | Estate dashboard (read only) | Dashboard, Clients, Plans, Billing (all view) | read-only set only | Every write and every button that would write |
| Super Admin (`/superadmin` only) | Estate dashboard | Everything, including Platform staff, Countries, settings | all platform keys | — |

**Route protection (defence in depth):**
1. **Server (the authority):** every platform route declares a permission key; the token's
   role decides; a tenant outside a Sales Person's book answers *unknown*, never *forbidden*;
   tenant tokens are refused on platform routes. Nothing below replaces this.
2. **Document routing (nginx and Vite dev):** `/superadmin(/section)` and `/platform(/section)`
   map to the control-plane document, placed **before** the slug-shaped rules (today a
   single-segment `/platform` would be matched as a restaurant slug and served the restaurant
   app).
3. **Client redirect:** role at the wrong prefix is replaced (history replace, no back-button
   loop) with its own prefix; a section the role does not have shows the role's landing page.
4. **No dead menu items:** a section appears only if the role holds the key to use it (the
   current rule); the client copy of the permissions is kept in step by a test against
   `platformRoles.ts` (a drift test does not exist yet — to add).
5. **Bundle:** one control-plane document is shared by all platform roles today, so
   Super-Admin-only code is delivered to every platform role. Splitting the Super-Admin-only
   screens into a lazily loaded chunk is a later hardening step; the server check is what
   protects the data.
6. **Audit:** sign-ins, impersonation and every write are in the platform audit log.

**Approved conditions and where they stand**

| Condition | Status |
|---|---|
| `/superadmin` exclusively for Super Admin; `/platform` for Sales Person, Support, Billing, Read-only and the future Sales Manager | Approved; **not implemented** (route changes are excluded from Phase 2) |
| Permissions enforced on the server for every protected operation | Already true; stays the rule. **Client-side redirects, hidden menus and role shapes are never authorization.** |
| Role-specific landing pages and navigation | Approved; built with the route change (Phase 3) |
| Automated test that frontend role definitions match backend permissions | **Done:** `frontend/src/lib/platformRoleShapes.ts` (the client copy, now a pure-data file) is held to `backend/src/modules/authz/platformRoles.ts` by `backend/tests/authz/platformRoleShapes.test.ts` (15 tests: a shape per role and none extra, no phantom permission key, write buttons drawn exactly when the key is held, view entries never shown without their key, unknown role fully restricted, a synthetic drift is caught). Adding a role (the Sales Manager) now fails the test until its shape and keys are declared. |
| Review and document nginx rule ordering before changing routes | **Done:** `frontend/tests/nginxRouting.test.ts` (21 tests) reads `deploy/web.nginx.conf`, simulates nginx's choice (longest prefix, `^~` stops, first regex wins) and records what each address serves today, in the order the rules require: `/superadmin` before the slug rules, POS pages before the admin sections, `/api/` as a `^~` prefix above every regex. It records two gaps that a route change must close first: **GAP 1** `/{slug}/admin/menu` (three segments) falls through to the POS document; **GAP 2** `/platform` matches the business-slug rule and serves the Business Admin document. |

**Temporary limitation, documented on purpose — shared bundle and code exposure.** All platform
roles load one control-plane document (`platform.html`), so the code for Super-Admin-only screens
(platform staff, countries, plan publishing) is delivered to every platform role. That exposes
**code and screen structure, not data**: every call is still authorised on the server against the
token's role, and the Sales Person's book scoping is a server query. It is acceptable temporarily.
Hiding menus or redirecting in the browser protects nothing and must never be relied on. The
remedy (a separately loaded chunk or document per role, with the server refusing the file to
other roles) is a later hardening step, scheduled with Phase 8.

### 5.2 Business Admin and POS routes, and migration — APPROVED IN PRINCIPLE (2026-11-28; not implemented)

**Today (verified from `deploy/web.nginx.conf`, `frontend/src/lib/restaurantPath.ts`,
`app/admin/App.tsx`, `modules/platform/posApp.ts`, `public/pos-sw.js`):**
`/{slug}` is the restaurant's own address (sign-in and Business Admin dashboard);
`/{slug}/{section}` is one admin screen (the parser accepts at most two segments);
`/{slug}/pos` is the POS, with `/{slug}/kot` and `/{slug}/billing` as older aliases that open
the same document so bookmarked tills keep working. Owner setup links are
`/admin.html#invite=<token>` (a fragment, so the token never reaches a server log).
Manager and platform sessions live in browser storage under keys prefixed `kk.`; a till's
identity is stored per restaurant (`pos:{slug}`), not per path.

**Installed POS app (verified in code; not tested on a physical phone):** the manifest
(`GET /api/public/restaurants/:slug/manifest`) sets `id`, `start_url` and `scope` to
`/{slug}/pos`; the service worker `/pos-sw.js` is registered with scope `/{slug}/pos`, caches
nothing and answers only page loads when offline; the install link is `/{slug}/pos?install=1`.
**None of these paths changes** in the recommended scheme, so installed apps, their icon, the
till identity and the install links keep working with no migration. Only the *admin* addresses
move.

**Recommended route structure (restaurant and optical)**

| Address | Restaurant | Optical |
|---|---|---|
| `/{slug}` | Entry: signed out → sign-in; signed in as manager → redirect (replace) to `/{slug}/admin`. Keeps serving the Business Admin document so invite and sign-in flows work | same |
| `/{slug}/admin` | Dashboard | Dashboard (daily sales, pending prescriptions, pending and ready orders, outstanding, stock alerts) |
| `/{slug}/admin/menu` | Menu items, categories, add-ons, combos | — (optical has no menu) |
| `/{slug}/admin/products` | — | Frames, sunglasses, lenses, accessories, brands, SKU/barcode |
| `/{slug}/admin/customers` | — | Customers |
| `/{slug}/admin/prescriptions` | — | Prescriptions |
| `/{slug}/admin/orders` | Open orders | Optical orders (quotation → delivery) |
| `/{slug}/admin/inventory` | — (restaurant stock is not offered) | Stock, adjustments, low stock, suppliers, purchase orders |
| `/{slug}/admin/bills` | Bills, revisions, day end | Bills, returns, refunds, day end |
| `/{slug}/admin/staff` | POS staff listing (read only; Sales sets sign-ins) | Staff listing |
| `/{slug}/admin/tills` | Till management | Till management |
| `/{slug}/admin/settings` | Settings hub | Settings hub |
| `/{slug}/admin/settings/tax` · `printed-bill` · `printers` · `branches` · `roles` | Tax rates, receipt layout, printers, branches, roles | same |
| `/{slug}/admin/settings/kitchens` · `setup` | Kitchens; first-time setup | — |
| `/{slug}/admin/reports` | (when reports ship) | Reports |
| `/{slug}/pos` (aliases `/kot`, `/billing`) | Restaurant POS | Optical POS (the business type picks the module) |

**Old → new mapping and redirects**

| Old address | New address | Redirect |
|---|---|---|
| `/{slug}` (signed in) | `/{slug}/admin` | Client replace after the session is known; `/{slug}` itself keeps working |
| `/{slug}/menu` | `/{slug}/admin/menu` | Server 302, then client |
| `/{slug}/access` | `/{slug}/admin/staff` | 302 |
| `/{slug}/tablets` | `/{slug}/admin/tills` | 302 |
| `/{slug}/orders`, `/bills`, `/setup` | `/{slug}/admin/orders`, `/bills`, `/settings/setup` | 302 |
| `/{slug}/tax`, `/printed-bill`, `/printers`, `/branches`, `/roles`, `/kitchens` | `/{slug}/admin/settings/<same>` | 302 |
| `/{slug}/pos`, `/kot`, `/billing` | unchanged | none |
| `/admin.html#invite=…` | unchanged | none (links already issued must keep working) |
| `/superadmin/…` | unchanged | none |
| `/platform.html` | `/platform` | alias kept; redirect once the new address is live |

Use **302 first**, move to 301 after a full release cycle (a cached 301 cannot be recalled).
Redirects keep the query string and the fragment. An unknown old section lands on the
dashboard, as today.

**Sessions:** tokens are in same-origin browser storage, not in the path, so the address change
does not sign anyone out. Do **not** rename the `kk.` storage keys in the same change; when the
legacy prefix is cleaned up, read the old key, write the new one, then delete the old (otherwise
every manager and till is signed out at once).

**Till registration** is **not approved**; see section 5.3 for the security design that must be
approved first. Until then nothing about how a till registers changes.

**Required before any implementation of these routes (each is a gate, none is done)**

| # | Gate | Status |
|---|---|---|
| 1 | Complete old-to-new route mapping (the table above, reviewed against every link the product generates, including emails, QR codes, the Install card and docs) | Drafted; **review pending** |
| 2 | nginx routing verified, with rules for the new paths added before the generic rules and the Vite dev middleware kept in step | Current behaviour recorded and tested (5.1); **no rule changed** |
| 3 | Client path parser extended beyond two segments (`adminLocationFromPath`, `restaurantPath.ts`) | **Not started** |
| 4 | Query strings and fragments preserved through every redirect (invite links use a fragment) | **Test to write with the change** |
| 5 | **Temporary 302** redirects only. **No permanent (301/308) redirect** until the migration has been tested on a real release | Rule recorded |
| 6 | Existing sessions preserved; any `kk.` storage-key change planned separately (below) | Plan recorded |
| 7 | Installed POS apps verified on Android and iPhone (below) | **Not verified** |

**Storage keys (`kk.` prefix) — migration plan, not to be done inside the route change.** Browser
storage keys such as `kk.session.v1` and `kk.platform.session.v1` carry the legacy prefix
(`frontend/src/services/storage.ts`). Renaming them signs every manager and platform user out.
Plan: (1) change nothing in the route migration; (2) later, add a storage adapter that **reads the
new key first, falls back to the old key, writes the new key, and removes the old key only after
a successful read of the new one**; (3) keep the fallback for at least one release; (4) test with a
seeded old-key session; (5) tills keep `pos:{slug}` identities, which have no legacy prefix and are
not touched. Rollback: the fallback means a rolled-back client still finds its session.

**Installed POS applications — current configuration stays unchanged initially (approved).**
The manifest (`id`, `start_url`, `scope` = `/{slug}/pos`), the service worker
(`/pos-sw.js`, scope `/{slug}/pos`, caches nothing), the install link
(`/{slug}/pos?install=1`) and `/{slug}/kot|billing` aliases are **not touched**. The code
and the nginx behaviour were read and are covered by existing tests (`posApp.test.tsx`,
`nginxRouting.test.ts`); that is **not** device verification. **Mobile compatibility is not
verified and must not be claimed** until the matrix below is run on physical devices.

| # | Check (Android Chrome, installed; iPhone Safari Home Screen, installed) | Android | iPhone |
|---|---|---|---|
| 1 | Manifest loads from `/api/public/restaurants/:slug/manifest`; `id`, `start_url`, `scope` equal `/{slug}/pos` | Not tested | n/a |
| 2 | Installed app opens `/{slug}/pos` from the home-screen icon | Not tested | Not tested |
| 3 | Service worker registered with scope `/{slug}/pos`; `Cache Storage` empty | Not tested | n/a (iOS support differs) |
| 4 | App updates on next launch after a deploy (no stale bundle) | Not tested | Not tested |
| 5 | Offline launch shows the "No connection" page, never stale data | Not tested | Not tested |
| 6 | Till identity (`pos:{slug}`) and staff PIN sign-in survive the route change | Not tested | Not tested |
| 7 | Old install link `/{slug}/pos?install=1` still shows the install help | Not tested | Not tested |
| 8 | Old bookmarks `/{slug}/kot` and `/{slug}/billing` still open the POS | Not tested | Not tested |
| 9 | Owner invitation link `/admin.html#invite=<token>` still opens the setup page (token in the fragment) | Not tested | Not tested |
| 10 | The Install card (QR and link) on the new `/{slug}/admin` dashboard still points at `/{slug}/pos` | Not tested | Not tested |
| 11 | iPhone: setting up inside the Home Screen app keeps its own storage (a documented iOS behaviour) | n/a | Not tested |

Any required migration that this testing reveals is documented in its own section, not folded
into the route change. Until the matrix is filled in on devices, the status is **Not verified**.

**Potential breaking changes and migration risks**

| # | Risk | Impact | Mitigation |
|---|---|---|---|
| 1 | nginx has no rule for three-segment paths: `/{slug}/admin/menu` would fall through to `/index.html` — **the POS** | Admin links open the till | Add `^/{slug}/admin(/…)*/?$ → admin.html` and `^/platform(/…)?/?$ → platform.html` **before** the generic rules; mirror in the Vite dev middleware; ship server rules first |
| 2 | Client parser accepts ≤ 2 segments (`adminLocationFromPath`) | New paths unknown | Extend to nested sections; keep a table-driven old→new map |
| 3 | Tests and docs reference old paths (`adminNavigation`, `businessTypes`, `posApp`, `slugMove`, `slugRules`, README, `docs/frontend/FRONTEND.md`, Postman) | Failing tests | Update with the change; add a test that every old path redirects to a working new one |
| 4 | Permanent redirect cached by browsers | Cannot be undone | 302 until stable |
| 5 | Invite and setup links (`/admin.html#invite=`) | Owner activation breaks | Leave `admin.html` and the fragment form untouched; test it |
| 6 | Till enforcement blocks browsers that never registered | A till stops working at 8 pm | Ship `/admin/tills` and pairing first; keep PIN registration until a per-business switch flips; list unregistered devices before flipping |
| 7 | `/platform` collides with the slug rule in nginx | Platform staff see the restaurant app | Rule order (item 1); `platform` is already a reserved slug, so no tenant can claim it |
| 8 | Renaming storage keys signs everyone out | Mass sign-out | Dual-read migration, separate change |
| 9 | Optical POS and restaurant POS share `/{slug}/pos` | Wrong module for a mis-typed business | The business type (server truth) selects the module; a type change after the first order is already refused |
| 10 | Installed PWA | Should be unaffected (paths unchanged) | Verify manifest, `start_url`, `scope`, service-worker scope and install link in a browser and on a real phone before release *(not verified on a device)* |
| 11 | Back-button loops from redirects | Poor UX | Use history replace for client redirects |
| 12 | Old bookmarks inside admin | 404-like dashboard fallback | Redirect table above; unknown section → dashboard |

### 5.3 Till registration — security design (NOT APPROVED; design only; nothing implemented)

**Boundary:** the retired setup-code type (migration 0077: a short code a manager typed into a
staff box) is **not restored**. This design is for a manager-initiated till enrolment. It needs
its own approval and a security review before any code, migration or route is written. Today's
behaviour is unchanged: a till registers when the manager signs in on the device
(`POST /api/auth/:slug/till`) or when a correct staff PIN is entered on an unregistered browser
within the plan's device limit (`authentication/deviceAuth.ts`).

**What already exists:** `app.device` (a registered till: tenant, branch, fingerprint, status
`active|revoked`, who registered it) and `app.device_enrolment` (migration 0017: a pending
enrolment with `token_hash`, `expires_at`, `status pending|consumed|revoked|expired`, single use
enforced by a CHECK, issued-by user, branch). Both are tenant-scoped with RLS. Whether to reuse
`device_enrolment` or add a new table is a **decision for the review**; reusing it keeps one
place for the rule.

| Concern | Design |
|---|---|
| **Token generation** | 32 random bytes from the system CSPRNG, shown once as a URL/QR (`/{slug}/pos#enrol=<token>`) — **not** a short typed code, so it cannot be guessed or read aloud. Only `SHA-256(token)` is stored (as for invite tokens). The raw token is never logged, never in a query string (a fragment is not sent to servers), and never returned again. |
| **Who may issue** | An authenticated manager session holding `device.register`, at `/{slug}/admin/tills`. The token is bound to that tenant and to one branch, taken from the verified session — never from the request body. |
| **Expiry** | Short: 10 minutes (configurable down, not up beyond 30). An expired token is refused and its row marked `expired` by a job or on read. |
| **Single use** | Redeemed by one atomic statement: `UPDATE … SET status = 'consumed' … WHERE token_hash = $1 AND status = 'pending' AND expires_at > now() RETURNING …`. Zero rows = refuse. The existing CHECK (`consumed` ⇔ consumed device set) stays. Two devices racing: exactly one wins. |
| **Validation (server side)** | The redeeming request names only the token and the device fingerprint. The server resolves tenant and branch **from the token row**, re-checks the tenant status allowlist, the plan's device limit **under the advisory lock** used for limits (so two enrolments cannot exceed it), and that the branch is active. No tenant or branch is accepted from the client. |
| **Tenant and user authorisation** | Issue and revoke need `device.register`; redeeming needs no session (the token is the credential) but yields only a till identity, never a user session. The issuing manager's id is recorded; a token issued by a user later disabled is refused at redemption. RLS applies to both tables; a token from tenant A cannot enrol a device in tenant B (hash lookup is tenant-scoped after the token row resolves the tenant). |
| **Replay protection** | Single use plus expiry; a consumed or expired token answers the same generic refusal as an unknown token (no oracle). The fingerprint is bound at redemption and stored on the device row; reuse of the token from another device fails (already consumed). Rate limit on the redemption route per IP and per tenant, with a lockout counter on repeated unknown tokens. |
| **Revocation** | The manager can revoke a pending token (status `revoked`) and revoke a registered till (existing, immediate: a refresh re-reads `device.status`). |
| **Audit** | `till.enrolment.issued`, `.redeemed`, `.refused` (reason class, never the token), `.revoked`, `till.registered`, `till.revoked`, each in the tenant audit log in the same transaction as the change, with the actor, branch and device id. Refused redemptions also go to `platform.auth_attempt` (security telemetry). |
| **POS access requires a registered till** | The PIN endpoint stops creating tills; it refuses a browser with no active `app.device` row (`till_not_registered`). Rollout is gated by a **per-business switch**: existing tills stay registered; the switch stays off until the manager has listed and registered every device. |
| **Threat checks** | Stolen QR (10-minute life, single use, shown only to the manager); shoulder-surfing (token not human-typed, hidden after use); enumeration (256-bit token, constant-time hash compare, generic refusal); a compromised manager account (needs the manager's session; every issue is audited and the owner is notified through the outbox); denial by token flooding (cap of pending tokens per branch); cross-tenant use (RLS and token-resolved tenant). |
| **Tests required** | expired, reused, revoked and wrong-tenant tokens refused identically; two concurrent redemptions yield one till; device limit enforced under concurrency; token never appears in logs, audit rows or responses after issue; unregistered PIN sign-in refused when the switch is on; existing tills unaffected; cross-tenant attempts fail. |
| **Open for review** | reuse `device_enrolment` vs a new table; a manager-password fallback on the device (current behaviour) kept or removed; the per-business switch's default; whether a QR is acceptable for the shops' devices (camera-less tills need the link typed or pasted). |

**Status: design only. Not approved. Not implemented. Wait for separate approval.**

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
| `src/features/tenants/platform/*` | `apps/superadmin` (businesses) and `apps/sales` (my clients) | One screen set, two role views |
| `src/features/dashboard/platform/*` | `apps/superadmin` | |
| `src/features/billing/platform/*`, `features/users/platform/*`, `features/settings/platform/*` | `apps/superadmin` | |
| `src/features/auth/platform/*` | `packages/auth` + app sign-in pages | |
| `src/features/dashboard/admin/*` | `business-modules/restaurant/admin` (+ shared widgets to `packages/ui`) | Business-specific cards stay in the module |
| `src/features/settings/admin/*` (menu, setup, tax, tables) | `business-modules/restaurant/admin` | Tax stays shared |
| `src/features/billing/admin/*`, `features/billing/history/*` | `business-modules/restaurant/admin` | Bills, printed bill |
| `src/features/orders/admin/*`, `features/access/admin/*`, `features/tenants/admin/*` | `business-modules/restaurant/admin` | |
| `src/features/billing/billing/*`, `features/orders/pos/*`, `features/auth/pos/*`, `features/tenants/pos/*` | `business-modules/restaurant/pos` | Counter-sale variant stays for retail |
| `src/features/billing/print/*` | `packages/print` (shared) | Used by every POS |
| `src/components/ui/*`, `components/common/*` | `packages/ui` | Direct move |
| `src/components/platform/*`, `components/admin/*`, `components/pos/*` | `packages/forms`, app-local | Split by use |
| `src/services/{api,platformApi,storage,lease}.ts` | `packages/api-client`, `packages/auth` | Merge the two clients |
| `src/lib/{business,businessContext,money,remote,plans}.ts*` | `packages/business-registry`, `packages/ui`, `packages/api-client` | |
| `src/styles/*`, `app/*/tokens.ts`, `business-themes.css` | `packages/design-tokens` | |
| `app/admin/viz.ts` and chart code | `packages/charts` | |
| `shared/src/constants/businessTypes.ts` | stays in `shared`, exposed as `business-registry` | |

**Approved decision (section 16, item 2):** **one React + Vite application** with shared
components, **separate role-based layouts** and **business-specific modules and themes**. The
`apps/` and `packages/` workspace split is **not** adopted. The matrix above still lists
every move; read its targets as folders inside the single application:

| Matrix target | Folder in the single app |
|---|---|
| `apps/superadmin`, `apps/sales`, `apps/support` | `src/layouts/` + `src/app/<superadmin|platform>/` role layouts |
| `apps/business-admin`, `apps/pos` | `src/app/admin/`, `src/app/pos/` (load the business module) |
| `packages/ui`, `design-tokens`, `forms`, `charts` | `src/components/{ui,common,forms,charts}`, `src/styles/` |
| `packages/auth`, `api-client` | `src/services/` |
| `packages/business-registry` | `shared/` (registry) + `src/lib/` |
| `business-modules/<type>/{admin,pos,…}` | `src/business-modules/<type>/{admin,pos,components,pages,hooks,services,types}` |

Navigation stays permission- and module-driven (`visibleSections`, `sectionHasModule`).
Restaurant and Optical load different modules and themes; there is no shared generic POS page.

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

**Approved decision (section 16, item 4):** rename everything to **`universalpos`**; remove
the old branding, credentials and project-specific references; keep reusable functionality
and the database history; use **reviewed migrations** and never delete data blindly. Nothing is
renamed in this phase.

1. Applied migrations are checksummed and name the roles in `GRANT`/`OWNER` statements, so
   they are **never edited**. History is preserved: the 92 existing migrations stay as they
   are, and every rename is a **new, reviewed** step with a `down`.
2. **Database roles and name** (`katkitchen_owner|app|platform_readonly`, `katkitchen`,
   `katkitchen_test`): rename with `ALTER ROLE … RENAME` and `ALTER DATABASE … RENAME`
   (privileges follow the role id) after a verified backup, in a maintenance window, then
   update `.env`/secret store, compose healthcheck, bootstrap scripts and pooler config, and
   run the startup probe and full tests. Rollback: rename back. **Pending infrastructure
   check:** managed Postgres may not let the application's admin user rename roles; this
   must be confirmed with the provider before the plan is final (section 16.2).
3. **Credentials:** old role passwords and any reused secrets are rotated through the secret
   store; no secret is written to a file or document. Real values are never read or copied
   into this repository.
4. **Docker and files:** volume key `katkitchen_pgdata` (copy data to the new volume first),
   compose names, `render*.yaml` service names (`katkitchen-*`; URLs change, plan redirects),
   frontend brand assets (`katkitchen-mark`, `katkitchen-wordmark`), comments, scripts, docs
   and test fixtures.
5. **New environments** bootstrap the legacy names (the migrations require them), then run
   the reviewed rename step as part of provisioning, so no new environment shows the old name.
6. **Order:** documentation and comments → brand assets → Docker volume and compose →
   Render service names → roles and database. Each step is its own tested change.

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
| S13 | **Low** | The local stack carries a **shared literal signing key** and role passwords (`change_me` placeholders in `docker-compose.yml`, `.env.example`). Declared local-only; production gets a platform-generated key (`generateValue` in `render*.yaml`), verified by `backend/tests/config/envAndSecrets.test.ts` | `docker-compose.yml` | Read the key from `.env` in compose so no two checkouts share one; keep the test |
| S14 | **Info** | Client role definitions could drift from the server's | `frontend/src/lib/platformRoleShapes.ts` | **Closed for drawing** by `platformRoleShapes.test.ts`; server remains the authority |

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

### 15.0 Master roadmap — 8 phases (adopted 2026-11-30; replaces the table below as the sequence)

| # | Phase | Contents | Old-plan items folded in |
|---|---|---|---|
| 1 | Audit and restructuring | Audit, restaurant-specific vs reusable, database review, final structure, branding removal after approval | **Done:** audit, folder structure, `business-modules/restaurant`, `features/tenants`. **Pending approval:** old section 11 steps 5+ (role and database rename) |
| 2 | Platform Super Admin | Super Admin UI, platform users, business categories, tenants, plans and subscriptions, analytics and audit | Slices A-H in 15.3 (**no Sales Manager role here**) |
| 3 | Sales Management | Sales Manager dashboard, Sales Person creation, salesperson role and permissions, salesperson dashboard, create-client wizard (reuse the existing wizard), assignment and tracking, commission and sales reports | **The `sales_manager` role and its migration**, teams, targets, follow-ups, commissions |
| 4 | Business registry and tenant onboarding | Dynamic registry, per-type configuration, modules and entitlements, branch creation, owner invitation and activation | 0091 modules (done); the categories overrides table (slice D); owner-invite email transport. `/{slug}/admin` routes and till registration stay **not approved** until separately approved |
| 5 | Universal shared POS engine | Billing, customers, inventory foundation, payments, tax, reports, printing | Phase 3a-3f stock work (0092 done; stock screen, low-stock widget, purchasing, recipes); revive customers for Optical |
| 6 | Individual business POS applications | Restaurant, Optical, Clothing, Supermarket, Mobile, Salon/Spa, Gym, others | Restaurant device verification and GST review sign-off. **Optical stays pending the owner's 36 answers (and an accountant for F1/F2); no Optical code until confirmed** |
| 7 | Security and quality assurance | Tenant isolation, role/permission and API security tests, UI and responsive tests, backup and recovery, performance and load tests | **MFA, refresh-token rotation, rate limiting, CSRF, security headers (old S1-S5)**; PWA device matrix; restore drill |
| 8 | SaaS deployment | Production infrastructure, monitoring, subscription payment integration, domain and SSL, automated backups, production readiness review | Gateway adapter and scheduled invoicing; TLS/backup facts (16.2); role and database rename |

The table that follows is the **previous plan, kept as history**; where it disagrees with 15.0, 15.0 wins.

Already done in this repository (mapped to the new sequence): rebrand and credential
clean-up, folder restructure, registry and counter-sale checkout, tenant modules, create
wizard, dashboards, product/stock foundation (partial). They count toward Phases 2–3.

| Phase | Features | Affected files | Database | Depends on | Security | Tests | Acceptance |
|---|---|---|---|---|---|---|---|
| **1 Audit** | This document and the approved decisions (section 16) | `universal.pos.md` and the related notes | none | — | none | none | Decisions recorded; you approve implementation |
| **2 Foundation** | Finish the product/stock foundation; KatKitchen rename steps 1–4 of section 11 (docs, comments, brand assets, Docker names); single-app layouts and `src/business-modules/` folders; backend `security/` folder (empty scaffold only) | frontend `src/layouts`, `src/business-modules`; compose, docs, brand assets; backend `modules/inventory` | none new | Phase 1 | no behaviour change | existing suites green after each move | Old names gone from docs, assets and Docker; apps build and run unchanged |
| **3 Platform Management** | Sales Manager role and tables; teams, assignments, targets, follow-ups, commissions; Sales Manager, Sales Person, Support shells; Super Admin expansion (categories, analytics, security centre, notifications) | `modules/platform`, new `modules/sales`, `app/superadmin|sales|support`, `features/*/platform` | control-plane tables in 9.3 | Phase 2 | scoping matrix (section 10); every route audited | scoping tests (own book, team, cross-team); permission matrix test | A Sales Person cannot read another's client; manager sees team only |
| **4 Restaurant** | Move restaurant code into `business-modules/restaurant/{admin,pos}`; manager-editable branding; split-bill UI; till registration at `/{slug}/admin/tills` with POS access only from a registered till (admin addresses move under `/{slug}/admin/`); email transport for invites; reports review; physical printer verification; GST review sign-off | `features/*`, `modules/orders|payments|businesses`, `print-agent/` | none or small | Phase 2 | invite token delivery handling | existing restaurant suites unchanged and green; split-bill tests | Restaurant checklist in 3.1–3.2 verified on real devices |
| **5 Optical** | Customers, prescriptions, optical orders, quotation/advance/balance, billing, returns/refunds, inventory, dashboard; Optical Admin and POS | `modules/business-modules/optical`, `business-modules/optical/*`, registry | tables in 4.3 | Phase 3, owner answers | health-data privacy, consent, attachment security | prescription validation, order lifecycle, advance/balance arithmetic, isolation | A full optical sale from prescription to delivery in tests and a manual run |
| **6 SaaS Billing and Reports** | Scheduled invoicing and renewal; gateway adapter; Enterprise plan, discounts, storage and employee limits; commissions; revenue and platform analytics | `modules/billing`, `jobs/registry.ts` | plan data, discount tables, `commission_entry` | Phase 3 | webhook verification kept, idempotent payments | job postconditions, gateway sandbox tests, commission reversal | A subscription renews and invoices without a person; commission posts |
| **7 Additional Businesses** | Clothing, Supermarket (barcode, weight), Mobile (IMEI, warranty), Salon, Gym, Pharmacy, Electronics, Hardware — one at a time | one folder per type | per-type tables | Phase 5 pattern | per-type data rules | per-type suites | Each type loads its own admin and POS |
| **8 Security, Testing and Deployment** | **Security hardening (S1–S5):** MFA, refresh-token rotation, rate limiting, security headers, CI scanning; generated cross-tenant matrix test; database TLS and encrypted backups with a tested restore (section 16.2); monitoring and alerts; load test; role/database rename; production deploy | `server/app.ts`, `middleware/`, `authentication/`, `deploy/`, `database/`, `docs/deployment`, CI file | `session_family`, `mfa_credential`, rename procedure | all | S1–S6, S11, S12 closed | full regression, restore drill | Restore drill passes; no High risks open; MFA enforced for every platform role |

### 15.1 Phase 2 — approved with LIMITED scope (2026-11-28)

**In scope (foundation only):** clean frontend/backend structure; common React foundation; shared
design system and business-type architecture; platform and tenant authentication foundations;
database architecture and tenant isolation; role and permission foundations; environment
configuration and secret management; updated technical documentation and tests.

**Excluded (stay pending, not to be started without a new approval):**
- Optical business features (and any Restaurant or Optical production workflow changes).
- New admin route migrations or **nginx changes** (`/{slug}/admin/...`, `/platform`).
- Till pairing or enrolment codes (design only, section 5.3).
- Destructive database migrations; removal of existing functionality or historical data;
  deletion of applied migrations or credentials without an approved migration and security plan.

**Delivered so far in Phase 2** (see `docs/development/universalpos.md` for the change record):

| Area | Delivered | Evidence |
|---|---|---|
| Role and permission foundations | Client role shapes extracted to one pure-data file and held to the server definitions | `backend/tests/authz/platformRoleShapes.test.ts` (15) |
| Route/nginx review (no change) | Current routing recorded and ordered; two gaps recorded | `frontend/tests/nginxRouting.test.ts` (21) |
| Environment and secrets | Required variables derived from code and documented; no default for secrets; production secrets generated by the platform; no private key or cloud credential in any tracked file | `backend/tests/config/envAndSecrets.test.ts` (10) |
| Database architecture / tenant isolation | Existing gates kept green after the product/stock migration (0092): route inventory, SQL-layer, tenant-predicate and money-column classification; `menu_item.purchase_price_minor` is now converted on a currency change (found by the gate) | `routeInventory`, `rawSqlGate`, `countryChange`, `stockFoundation` tests |
| Documentation | Approval statuses, till security design, PWA verification plan, storage-key migration plan | this file |

**Remaining approved Phase 2 work (done 2026-11-30, see 15.2 H; the paragraph below is the original plan wording):** moving restaurant-only frontend code into
`src/business-modules/restaurant/` with per-type themes, consolidating the design tokens, and the
backend `security/` folder scaffold. They are in scope but are large file moves; per the working
agreement a file-by-file plan (the matrix in section 7, narrowed to the restaurant files that are
not shared with the counter-sale POS) comes first, then the moves are done with the import-rewriting
tool and the full test suites as the check.

### 15.2 Remaining Phase 2 work — file-by-file migration PLAN (2026-11-30; **NOT APPROVED, nothing moved**)

Status: plan only. No file has been moved, renamed, deleted or rewritten. Routes, API contracts,
database behaviour, nginx and the PWA are untouched by every step below. Written from the import
graph of the current tree (importers counted over `frontend/src` and `frontend/tests`).

#### A. Findings that change the plan (read these first)

1. **Very little of the frontend is restaurant-only.** The registry says `general_retail` (a
   *preview*, runnable type) shows every admin section except `orders` and `kitchens`
   (`NO_TABLE_SECTIONS`), and its POS runs the same `NewOrder`/`Desk` with `workflow: counter_sale`.
   So Setup, Menu, Tax, Bills, Printed bill, Access, Dashboard, `NewOrder`, `Desk`, `PaymentPanel`,
   `OrdersBoard`, `MyTakings`, `Shift`, `board.ts`, `refusals.ts`, `BillHistory` and all of
   `billing/print/*` are **shared**. Moving them under `business-modules/restaurant/` would make
   General retail (and later Optical) import from the restaurant folder, which breaks the rule in
   section 6 ("a type never depends on another type's folder"). The narrowed move list below is
   therefore short: the restaurant-only files are `OpenOrders` (section `orders`) and `KitchensStep`
   (section `kitchens`), plus the restaurant composition of the till and manager screens.
2. **The folder name `features/restaurants/*` was misleading.** `platform/*` is the control-plane
   tenant manager (any business type); `admin/RestaurantPage` is the tenant record page and
   `pos/{RestaurantGate,InstallHelp}` the POS gate used by every type. They are *shared*, so they were
   renamed to `features/tenants/*` (done, step 4 of section H) rather than moved into the restaurant module.
3. **Backend `src/middleware/security/` already exists** (`planeGuards`, `impersonationGuard`,
   `platformAuthz`, 317 lines, imported by `server/app.ts`, `routes/handlers/platform.ts`,
   `authentication/session.ts` and ~15 tests, and named in `thinHandlers.test.ts`). The target
   `backend/src/security/` is for the *Phase 8 hardening* concerns (rate limit, MFA, refresh
   rotation, security headers). Moving the existing guards would churn ~20 files for no behaviour
   gain and is **not proposed**; the scaffold is additive and empty.
4. **Design tokens are duplicated on purpose.** Three Tailwind `@theme` stylesheets
   (`admin.css` 32 variables, `platform.css` 31, `pos.css` 22; 19 names in all three, 29 in admin and
   platform) carry *different values* for the same names (e.g. `--color-primary` is `#FA5C00` in admin
   and `#199e70` in the platform console; `--radius` 4px vs 10px). `admin.css` says its hex values
   are a deliberate copy of `app/admin/tokens.ts` because a CSS variable and a TS const cannot be
   generated from each other without a build step. `tokens.ts` also holds server-checked
   vocabulary (`FIELD_CHOICES`, `CHOICE_HELP`) that `adminSurface.test.ts` asserts against a live
   CHECK. So consolidation must **not** merge values (that would recolour screens); it can only share
   the *names* and generate the copies.
5. **Test coupling:** 46 web test files import source paths (e.g. `../src/features/billing/print/receipt.js`
   ×5, `.../billing/NewOrder.js` ×3). Any move edits those import lines (paths only; no assertion,
   skip or deletion). `moneyGate.test.ts` and the backend `thinHandlers.test.ts`/`rawSqlGate` walk
   `src/` recursively, so new folders are scanned by default (good: an allowlist-by-exemption).

#### B. Task 1 — `src/business-modules/restaurant/` (frontend)

Scope decision requested (see section D): move only restaurant-only code now (Option 1, recommended),
or also relocate shared code under a neutral `business-modules/common/` (Option 2).

**Wave 1 — create the structure (no moves).** `src/business-modules/README.md` and
`src/business-modules/restaurant/{admin,pos,components,pages,hooks,services,types}/` each holding a
one-line README. Empty folders do not exist in git, so the READMEs are the scaffold. Build/test
impact: none.

**Wave 2 — the restaurant-only files (the only real moves).**

| Current path | Target path | Purpose | Dependencies / importers | Import changes | Class |
|---|---|---|---|---|---|
| `features/orders/admin/OpenOrders.tsx` | `business-modules/restaurant/admin/OpenOrders.tsx` | Manager's open-orders list (section `orders`) | imported by `app/admin/App.tsx`; test `phase2Navigation` | 1 import in `App.tsx`, 1 in the test; its own relative imports re-pointed (`../../../services/api.js` etc.) | Restaurant |
| `features/settings/admin/setup/KitchensStep.tsx` | `business-modules/restaurant/admin/KitchensStep.tsx` | Kitchen stations step (section `kitchens`) | imported by `Setup.tsx` and `ItemsStep.tsx` (item routing picks a station) | 2 imports; **`ItemsStep` (shared) would import a restaurant file** — see risk R1 | Restaurant (but referenced by shared) |
| `features/access/admin/pos-kds-access/*` (3 files) | **stay** (shared: it is `access`, in every type's nav) | — | — | — | Shared |

Everything else is **Shared and stays** in `features/` for now: `billing/billing/*`, `orders/pos/*`,
`billing/print/*`, `billing/{admin,history}/*`, `settings/admin/*` (Setup, Table, Create, TaxRates,
TaxSplit, `setup/*`), `dashboard/admin/*`, `auth/*`, `restaurants/*`, `components/*`, `lib/*`,
`services/*`, `hooks/*`, `types/*`. Counter-sale screens are not restaurant screens.

R1 resolution: `ItemsStep` renders `KitchensStep` only for the kitchen workflow. Rather than a shared
file importing a restaurant file, `Setup.tsx` gets the kitchen step through a **slot prop** supplied by
the admin shell (`App.tsx`), which already knows the type. This is a behaviour-neutral wiring change
and is the one place the plan touches logic; it needs its own test (counter-sale setup shows no
kitchen step; restaurant shows it).

**Wave 3 — composition.** `app/admin/App.tsx` and `app/pos/App.tsx` stay where they are (the approved
single-app decision keeps `src/app/<shell>/`), importing the moved files from their new paths. Choosing a
module *by registry key at runtime* (a `loadModule(type)` map) is **not** part of this plan: it changes
how code loads and belongs with the first second module (Optical, Phase 5).

**Per-type themes.** `business-themes.css` (24 lines, radius by `data-radius`) stays as is: the
registry already drives accent and radius with no type name in the code. No theme file moves.

**Wave 4 — documentation.** Update `docs/frontend/frontend-guide.md`, `docs/business-modules/business-module-guide.md`,
section 7 matrix and `CLAUDE.md` code layout with the new folders and the shared/restaurant rule.

**Wave 5 (optional, separate approval) — rename the misleading `features/tenants/*`** (e.g. to
`features/tenants/*`). ~15 importers plus 8 tests. Only worth doing with Optical; deferred.

#### C. Task 2 — design tokens

Target (additive, no value changes):

| Step | Current | Target | Notes |
|---|---|---|---|
| T1 | — | `src/styles/tokens/names.ts`: the one list of semantic token names (`--color-primary`, `--radius`, …) | Pure data |
| T2 | three `@theme` blocks | unchanged values; a **generated check**, not a generated file: a test reads the three CSS files and asserts each defines the same required names (floor: the 19 common ones) and that any value difference is listed as a deliberate per-app difference | Catches a missing/renamed token without recolouring anything |
| T3 | `admin.css` header says "values are a copy of `tokens.ts`" | test asserts the admin `@theme` hex values equal `app/admin/tokens.ts` `a` / `viz.ts` `status` (today only a comment promises it) | Turns the comment into a gate |
| T4 | `app/{admin,platform}/tokens.ts` | **stay**; `FIELD_CHOICES`/`CHOICE_HELP` are server-checked data and not design tokens. Re-export from `src/styles/tokens/` only if a later change needs it | Avoids moving server-checked vocabulary |
| T5 | `business-themes.css` | unchanged; per-type palette later reads registry `theme` | No change |

Not proposed: a merged palette, a build step generating CSS from TS, or moving the three
stylesheets (each shell's `@import` order matters; `business-themes.css` is deliberately unlayered).
Those would change rendering and need visual verification on devices, which is not available here.

#### D. Task 3 — backend `security/` scaffold (additive only)

| Current path | Target path | Purpose | Notes |
|---|---|---|---|
| — | `backend/src/security/README.md` | States the folder's scope: rate limiting, MFA, refresh-token rotation, security headers (Phase 8 items S1–S5) and that today's guards stay in `middleware/security/` | Documentation only |
| — | `backend/src/security/index.ts` | **Not created.** A `.ts` file with no importer is "code that is never reached" (CLAUDE.md review question) and would be scanned by the thin-handler gate | Add files only when a feature is built |
| `middleware/security/*` (3 files) | **stay** | existing guards | No import changes |

Dependencies, import changes, breaking changes: none. Verification: `tsc --noEmit`, API suite
unchanged (`thinHandlers`/`rawSqlGate` scan `src/` by default: a README does not affect them).

#### E. Potential breaking changes and mitigations

| # | Risk | Mitigation |
|---|---|---|
| R1 | Shared file importing a restaurant file | Slot prop from the shell (Wave 2); a test that a counter-sale setup renders no kitchen step |
| R2 | Relative-import breakage after `git mv` | Move one file per commit-able step with an import rewriter (`tsc` then reports any miss; Vite resolves `.js` suffixes) |
| R3 | 46 test files import old paths | Edit import lines only; never an assertion; run the full web suite after each wave |
| R4 | `moneyGate`/path-scanning tests miss new folders | Confirm each walks `src/` recursively before Wave 2 (it does: `readdirSync` recursion); keep minimum counts |
| R5 | Vite entry/lazy-chunk names change | `build:web` before/after: compare the chunk list; no entry (`admin.html`, `platform.html`, `index.html`) changes |
| R6 | A token value drifts | T2/T3 tests fail on mismatch; no value edits in this plan |
| R7 | Docs/comments cite old paths | Grep for old paths in `docs/`, `CLAUDE.md`, code comments; update in Wave 4 |
| R8 | Installed POS apps / service worker | No change to `public/`, manifest, nginx or `pos-sw.js`; device verification stays pending |

No API contract, route, database migration, permission key or nginx rule changes in any step.

#### F. Safe order, verification and rollback

Order: (0) baseline — API 1370 / web 402 green, `tsc` 0 errors, `pnpm build:web` chunk list saved →
Wave 1 scaffold → T1–T3 tests (tokens, additive) → backend README → Wave 2 (`OpenOrders`, then the
`KitchensStep` slot) → Wave 4 docs. After **each** step: `tsc --noEmit` (frontend + backend),
`pnpm test:web`, `pnpm test` (API, if backend touched), `pnpm build:web`.
Rollback: each step is a separate working-tree change set (nothing is committed without your word);
a failed step is undone by reverting that step's files (`git checkout -- <files>` for edits,
`git mv` back for moves). No step touches the database, so no data rollback exists to consider.
Wave 5 and any module-loading map are separate approvals.

#### G. Decisions needed

1. **Scope of the restaurant move:** Option 1 (recommended): only restaurant-only files
   (`OpenOrders`, `KitchensStep` + the slot) now; shared code stays until Optical exists. Option 2:
   also relocate shared POS/admin code into `business-modules/common/` now (≈40 files, ≈45 test edits,
   no user-visible gain).
2. Approve T1–T3 (tests/names only; no value or file moves) as the token consolidation.
3. Approve the empty `backend/src/security/` README-only scaffold and leaving `middleware/security/` in place.
4. Wave 5 rename of `features/restaurants/*` to `features/tenants/*`: now, with Optical, or never. **Decided: now.**

#### H. Implementation record (2026-11-30; all four decisions approved and done)

| Step | Result |
|---|---|
| 0 Baseline | `tsc` 0 errors (frontend, backend); web 46 files / 402 tests; API 74 / 1370; build 31 assets |
| 1 Scaffold | `frontend/src/business-modules/README.md`, `.../restaurant/README.md`, `backend/src/security/README.md` (documentation only; no `.ts`) |
| 2 Restaurant move (Option 1) | `OpenOrders.tsx` and `KitchensStep.tsx` moved (`git mv`) to `business-modules/restaurant/admin/`. `KitchenRow` and the new `KitchensStepProps`/`KitchensStepSlot` types now live in shared `setup/common.tsx`; `Setup`, `StepScreen` and `SetupStep` take an optional `kitchensStep` slot and `app/admin/App.tsx` supplies `KitchensStep`. Without a slot the step renders nothing and reads nothing. Behaviour for a restaurant is unchanged (the shell always passes it) |
| 3 Token tests | `frontend/tests/designTokens.test.ts` (12): required names in all three `@theme` blocks, the exact admin/platform name divergences, each shell's primary colour, background and radius pinned, and `admin.css` equals `tokens.ts`/`viz.ts` (proven to fail when a value is changed). No stylesheet, token value or token file changed. Finding: the amber status is `--color-status-warning` in admin but `--color-status-warn` in platform (recorded, not renamed) |
| 4 Rename | `features/restaurants/*` -> `features/tenants/*` (9 files, whole folder, since all three subfolders were shared). Imports in 3 shells, `PinLogin`, `SalesDashboard` and 9 tests updated; one backend test reads `features/tenants/platform/subscription.ts`. File names inside are unchanged |
| Boundary test | `frontend/tests/businessModules.test.tsx` (5): no file outside `app/` and the type's own folder imports `business-modules/<type>` (proven against a synthetic violation); the Kitchens slot renders what the shell gives it |

Verification after all steps: `tsc --noEmit` 0 errors (frontend, backend); web **48 files / 419 tests**
(402 + 5 + 12); API **74 files / 1370 tests** (unchanged); `build:web` succeeds with the **same 31 assets**.
Chunk comparison: JS differs by <1 KB in `admin`/`platform`/`pos` (the slot code and moved paths); the three
CSS bundles grew by 36 to 119 bytes. Investigated: with the new test and README files moved away the CSS is
byte-identical to the baseline, so the growth is Tailwind reading class-like words from those new files
(unused rules; no source stylesheet changed). Routes, API contracts, migrations, nginx and PWA files untouched.
Not verified: nothing here was run on a device. The `api` and `web` Docker images were rebuilt afterwards (2026-11-30) and the containers are healthy.


### 15.3 Platform Super Admin brief (received 2026-11-30) — gap analysis and PLAN (**APPROVED 2026-11-30 and built: see 15.4**)

The brief is called "Phase 2"; the approved sequence calls this work **Phase 3 Platform Management**
(Phase 2, the limited foundation, is finished). The plan below treats it as one body of work in slices.
Findings are from the code (`routes/index.ts`, migrations 0002-0092, `frontend/src/app/platform/App.tsx`).

**What already exists (reused, not rebuilt):** the `/superadmin` console (Dashboard, Restaurants, Sales
persons, Plans, Billing, Platform staff, Countries); tenant create wizard, edit, deactivate/reactivate,
slug, country, owner invite, modules, logo; platform users (`GET/POST /users`, `PATCH /users/:id`,
`POST /users/:id/status|password`); plans (`GET /plans`, `POST /plans/:id/versions|status`); subscriptions
(`renew`, `change`, pending change); invoices (`GET /invoices`), dunning, impersonation; settings
(`countries`, `system/jobs`, `system/health`); append-only partitioned `platform_audit_log` (it records
`ip` and `user_agent`); `auth_attempt` login telemetry.

**Gaps against the brief**

| Brief section | Gap (verified) |
|---|---|
| 2 Dashboard | No analytics endpoint: no category distribution, monthly registrations, plan distribution, upcoming renewals or MRR. **There is no "pending activation" tenant status** (statuses: active, past_due, soft_lock, hard_lock, retention, purge_pending, purged, deactivated), so that card cannot be real. |
| 3 Platform users | `platform_user` has no mobile, employee code, joining date or manager. **No `sales_manager` role** (roles: super_admin, sales, support, billing, read_only). No session revocation route, no login-activity route, no invite flow (an admin sets the password). No MFA anywhere. |
| 4 Categories | The registry is code (`shared/.../businessTypes.ts`); no table. A category table that *creates* types would be a second registry (CLAUDE.md: "a table copy of the registry is not built"). |
| 5 Tenants | Mostly built. Missing: a tenant detail view (config, modules, usage summary, per-tenant audit history). |
| 6 Subscriptions | No subscription list or detail/history screen; no extend, cancel or suspend. A subscription suspend/cancel interacts with the suspension ladder ("a billing job must never take a restaurant offline"), so its meaning must be decided, not guessed. Plans: Basic sold; Standard/Pro retired; no Enterprise. |
| 7 Billing | Invoice list and dunning exist. Missing: invoice detail, payment history (`gateway_payment`), date and business filters, a derived overdue status. No gateway is connected, so no payment success may be shown that did not happen. |
| 8 Analytics | Nothing beyond the dashboard widgets. Control plane may read only its own tables and usage aggregates, never orders. |
| 9 Audit | Only `GET /audit/recent` (last 50). No history page, filters or paging. The table has no `result` column (an audit row exists only for a committed action), so "Result" would be derived, not stored. |
| 10 Notifications | The notifications module is the **outbox** (delivery queue). No user-facing notification store or read state exists. |
| 11 Settings | Only countries and system health. |
| 13 Security | **None of MFA, rate limiting, CSRF tokens or refresh-token rotation exists**; the approved plan puts them in Phase 8 (S1-S5). |

**Proposed slices** (each ends with `tsc`, API suite, web suite, `build:web`, docs; nothing is committed):

| Slice | Content | Migration |
|---|---|---|
| A Audit Logs | `GET /api/platform/audit` (filters: date range, actor, action, target type, tenant; keyset paging; before/after not returned, only an allowlisted safe summary), `platform.audit.view`; Audit Logs page | none |
| B Analytics and dashboard | `GET /api/platform/analytics/overview` from `tenant`, `platform_user`, `subscription`, `invoice`, `usage_counter` (category distribution, monthly registrations, plan distribution, upcoming renewals, MRR **only** from issued/paid invoices, else "unavailable"); date/type/plan/status filters; client-side CSV of the shown figures | none |
| C Platform users | Migration: mobile, employee code, joining date, manager; `sales_manager` role (keys decided with you; no sales dashboards); login activity from `auth_attempt`; session revocation (mechanism to confirm in `authentication/session.ts`); one-time setup link instead of a typed password. Role-shape sync test extended | 0093 |
| D Business categories | `platform.business_category` holding **only overrides keyed by registry key** (enabled flag, description, icon, allowlisted default config). Selectable = registry status `available`/`preview` AND enabled; a `planned` type (Optical) cannot be enabled. "Create category" = a registry entry in code, explained on the page | 0094 |
| E Tenants and subscriptions | Tenant detail view; subscription list/detail/history; plan screen shows Basic as sold, Standard/Pro retired and not selectable, Enterprise absent until configured. Extend/cancel/suspend only after you define them | maybe none |
| F Billing | Invoice detail, payments, filters, derived overdue; honest empty states | none |
| G Notifications centre | `platform.platform_notification` (+ read state) fed from outbox consumers; bell and page | 0095 |
| H Settings | Read-only view of what exists (countries, health, security policy values); nothing that bypasses guards | none |

**Decisions needed (recommendation first):**
1. Treat this as Phase 3, in slices A, B first (read-only, no migration), then C-H. *Recommended.*
2. Sales Manager: add the role in slice C with view-only team keys; operational sales screens stay for later. *Recommended.*
3. Business categories: overrides-only table (slice D). The alternative, fully database-managed types, needs a CLAUDE.md change and is not recommended.
4. Security: MFA, CSRF and refresh rotation stay in Phase 8; do **only** login rate limiting for platform sign-in now? *Recommended: none in this phase, unless you want rate limiting alone.*
5. Subscription extend/cancel/suspend: define semantics, or defer.
6. Notifications centre (slice G): now, or after slices A-F.
7. "Pending activations" card: omit (no such state), or add a status through a migration.

### 15.4 Phase 2 Platform Super Admin — implementation record (2026-11-30; slices A-H built; nothing committed)

Approved on 2026-11-30 (decisions 1-7 of 15.3, all recommendations). Delivered in order A to H, each with tests; the
Sales Manager role, MFA, CSRF and rate limiting were **not** built (Phase 3 and Phase 7). No Optical code, nginx or route-address change.

| Slice | Built | Where |
|---|---|---|
| A Audit logs | `GET /audit` filtered, keyset-paged, field **names** only; Audit logs page | `modules/platform/auditLog.ts`, `features/audit/platform/AuditLogs.tsx` |
| B Analytics + dashboard | `GET /analytics/overview`: tenant, subscription, plan, platform-user counts, registrations by month, billing totals per currency from issued/paid invoices; filters; client-side CSV. **No MRR (not derivable from invoices honestly) and no "pending activations" (no such state)** | `modules/platform/analytics.ts`, `features/dashboard/platform/Analytics.tsx` |
| C Platform users | Employee ID, joining date, server-generated one-time password, role change, session revocation (registrar + refresh), login activity, user detail with role responsibilities; Manage dialog | migration 0093, `modules/platform/staff.ts`, `PlatformUserDialog.tsx` |
| D Business categories | Overrides-only table (`enabled`, description, icon, starting modules); four planned categories added to the registry; wizard and edit modal honour it | migration 0094, `modules/platform/businessCategories.ts`, `BusinessCategories.tsx` |
| E Tenants + subscriptions | `GET /tenants/:id/detail`, `GET /subscriptions` (price = the version sold), Subscriptions page, platform record in a business's detail dialog; **a subscription can no longer be moved onto a retired plan** (a gap found while building) | `modules/platform/subscriptionsView.ts`, `Subscriptions.tsx`, `TenantRecord.tsx` |
| F Billing | `GET /invoices/:id` (lines, tax by head, parties as recorded, payments; token never returned), issue-date filters, derived `paymentState`, CSV | `billing/invoiceLedger.ts`, `InvoiceDialog.tsx`, `Billing.tsx` |
| G Notifications | A feed **derived** from existing records (new/restricted businesses, subscriptions ending/past due/expired, failed payments, overdue invoices, failed jobs, locked accounts, repeated failed sign-ins, account changes); bell + page; unread kept per browser. **Deviation from the 15.3 plan: no `platform_notification` table and no migration 0095**, because a derived feed cannot go out of step with the records and needs no mutating route | `modules/platform/notificationFeed.ts`, `Notifications.tsx` |
| H Platform settings | Read-only page: security policy read from the enforcing code, ladder days, countries, business types, health, jobs, notifications, and a "not available" list | `modules/platform/settingsOverview.ts`, `PlatformSettings.tsx` |

Also added: a desktop top bar with breadcrumb and the notification bell (the mobile bar carries the bell too), sidebar entries
for each screen (gated by the role-shape flags, held to the server's roles by `platformRoleShapes.test.ts`).

**Migrations:** 0093 `platform_user_directory`, 0094 `business_categories` (both reversible; the reversibility test ran them on a database with data).
**New API endpoints (13):** see `docs/api/api-guide.md`. Route count 198 to 211.
**New permission key:** `platform.analytics.view` (super_admin, support, billing, read_only; never sales). `platform.role.assign` is now routed.

**Permission matrix (control plane, this phase)**

| Capability | super_admin | support | billing | read_only | sales |
|---|---|---|---|---|---|
| Audit logs (`platform.audit.view`) | yes | yes | yes | no | no |
| Analytics (`platform.analytics.view`) | yes | yes | yes | yes | no |
| Platform users: read / create / edit / role / sessions | yes | no | no | no | no |
| Business categories: read / change (`settings.view` / `settings.edit`) | yes / yes | read | read | read | read (not drawn) |
| Subscriptions, business detail, invoice detail | yes | yes | yes | yes | own book only |
| Payments inside an invoice (`platform.payment.view`) | yes | yes | yes | yes | yes |
| Notifications (sections follow the keys held) | all | audit-based and business items | same | business items | none |
| Platform settings page | yes | yes | yes | yes | not drawn |

**Verification (executed, 2026-11-30):** `tsc --noEmit` 0 errors (backend, frontend, shared); `pnpm test` **80 files / 1455 tests**;
`pnpm test:web` **56 files / 493 tests**; `pnpm build` and `pnpm build:web` succeed; the web build has the same 31 assets as the baseline
(`platform.js` +76 KB for the new screens; the three CSS bundles +1.1 to 1.3 KB each, from Tailwind reading the new files). Security tests added: a tenant
token and an anonymous caller are refused on every new route; each role outside a key is refused (403) with nothing written; Salesperson scoping
(404 for another rep's business, subscription, invoice); a revoked session is refused at the next request and at refresh; the last Super Admin cannot be
demoted; no new module names an `app.*` table (asserted); the gateway token never leaves the database.

**Remaining limitations and pending items**
- No MFA, CSRF tokens, request rate limiting or refresh-token rotation (Phase 7); no invite link or email for platform users (a generated password is shown once); no manager assignment (Phase 3).
- No MRR, no draft or partially-paid invoice states beyond what the records support, no subscription extend/cancel/suspend (semantics not defined), no payment gateway (Phase 8).
- No Enterprise plan (absent until configured); Basic is the only plan sold, Standard and Pro are retired and cannot be moved onto.
- No global search in the top bar. Responsive layout and the new screens were **not** checked on real devices or in a browser here.
- Docker images were rebuilt after this work; the local database has migrations 0093 and 0094 applied.

---

## 16. Approved decisions and pending items

### 16.1 Approved decisions (2026-11-28)

| # | Decision | Effect on this plan | Where it is applied |
|---|---|---|---|
| 1 | **App hierarchy:** `/superadmin`, `/platform`, `/{slug}`, `/{slug}/pos` | `/platform` serves Sales Person, Support, Billing, Read-only (and later Sales Manager); `/superadmin` stays Super Admin only (section 5.1, pending approval). Today non-Super-Admin roles use `/platform.html` | section 5 |
| 2 | **Frontend:** one React + Vite application, shared components, separate role-based layouts, business-specific modules and themes | `apps/` + `packages/` split dropped; matrix targets map to folders in the single app | section 7 |
| 3 | **Till registration:** the manager registers tills at `/{slug}/admin/tills`; POS access requires a registered till | Replaces `?to=pos` and today's automatic registration by staff PIN; admin addresses move under `/{slug}/admin/` | section 3 |
| 4 | **KatKitchen removal:** rename everything to `universalpos`; remove old branding, credentials and project references; keep reusable functionality and database history; reviewed migrations, never blind deletes | Staged rename plan with backup, rollback and credential rotation | section 11 |
| 5 | **Optical scope:** customers, prescriptions, frames, lenses, sunglasses, inventory, barcode, orders, delivery tracking, advance payments, billing, taxes, returns, refunds | Scope fixed to this list; extras stay proposals | section 4 |
| 6 | **Phase order:** 1 Audit → 2 Foundation → 3 Platform Management → 4 Restaurant → 5 Optical → 6 SaaS Billing and Reports → 7 Additional Businesses → 8 Security, Testing and Deployment | Phase table renamed and reordered; security hardening moves to Phase 8 | section 15 |

> **Consequence of decision 6:** the three High security risks (S1 no MFA, S2 stateless
> refresh tokens, S3 no API rate limiting) are closed in **Phase 8**, after Phase 3 introduces
> Sales Manager and Support roles and Phase 4 changes till registration. Until then those
> roles would exist without MFA. This is recorded as an accepted risk of the approved order,
> not a recommendation; pulling S1–S3 forward is a one-line change to the plan if wanted.

### 16.2 Hosting and data-protection verification

What was checked (repository only; there is no access to the hosting account from here):

| Topic | What the repository shows | Verified? |
|---|---|---|
| Provider and region | `render.yaml` / `render.free.yaml`: Render, Singapore, PostgreSQL 16, `connectionPool: pgbouncer` on the paid plan `0.1c-256mb`; the free blueprint uses `plan: free` | Yes (configuration only) |
| **Database TLS** | `sslmode=require` is used only in the one-time external commands (bootstrap and first migration, `docs/deployment/deploy-render.md`). The API's runtime connection strings come from Render's connection string through the blueprint (`fromDatabase`, internal host); **no TLS option is set in the application code** (`backend/src` has no `ssl` setting) | **Cannot verify** whether Render enforces TLS on that connection |
| **Backup encryption** | No backup configuration, script or document in the repository | **Cannot verify** |
| **Backup retention / schedule** | None configured here; the only backup instruction is a manual `pg_dump -Fc` before one risky step (`docs/deployment/deploy-render.md`) | **Cannot verify**; likely plan-dependent |
| **Access controls** | Redis is private (`ipAllowList: []`); **no IP allow list is declared for the database** in either blueprint; the admin user is used once and never given to the app | Partly (config); provider-side access rules not verified |
| **Restore procedure** | No runbook, no restore drill | **Cannot verify** — not documented, never rehearsed |
| Role rename on managed Postgres | Unknown whether the provider's admin user may rename roles | **Cannot verify** |

**Pending infrastructure decisions (no assumption made):**
1. Confirm in the Render account whether database TLS is enforced, and set the application to
   require it (`sslmode=verify-full`) once confirmed.
2. Confirm backup type, schedule, retention, encryption at rest and who may download or
   restore them, for the paid plan actually used; the free plan must not hold production data.
3. Decide an IP allow list or private-network-only access for the database.
4. Write and rehearse a restore runbook (`docs/deployment`), including a restore into a clean
   database and a role/name check.
5. Confirm whether roles and the database can be renamed on the managed instance.
Closed by Phase 8 acceptance; none of these is assumed true today.

### 16.3 Decisions and approval statuses (updated 2026-11-28)

| # | Issue | Decision | Where | Approval status |
|---|---|---|---|---|
| 7 | Optical owner questions (36, each with a recommended default) | Kept as written; defaults are suggestions, not requirements. F1 and F2 also need an accountant. **No Optical functionality until the owner confirms.** | 4.4 | **Pending Owner Confirmation** |
| 8 | Platform role routing | `/superadmin` for Super Admin only; `/platform` for Sales Person, Support, Billing, Read-only and the future Sales Manager; server enforcement for every protected operation; role-specific landing pages; frontend/backend role-sync test; nginx order documented before any change | 5.1 | **APPROVED.** Sync test and nginx review done; route change not implemented |
| 8a | Shared control-plane bundle | Acceptable temporarily; security and code-exposure limitation documented; client redirects are never authorization | 5.1 | **Approved as temporary** |
| 9 | Admin routes `/{slug}/admin`, `/menu`, `/staff`, `/tills`, `/settings`, business-specific modules; `/{slug}/pos` | Standard structure approved; gates before implementation: route mapping, nginx and parser verified, query strings and fragments kept, temporary 302 only, no permanent redirects until tested, sessions preserved, `kk.` migration planned | 5.2 | **APPROVED IN PRINCIPLE.** Not implemented; gates open |
| 10 | Installed POS applications | Current PWA configuration unchanged; compatibility **not verified** until physical Android and iPhone tests are done | 5.2 | **Approved (unchanged). Verification pending devices** |
| 11 | Till registration | The retired 0077 pairing-code type is not restored; security design prepared | 5.3 | **NOT APPROVED.** Design only; wait for separate approval |
| 12 | `/platform` serving the Sales Manager | Yes, when the role exists | 5.1 | **Approved** (with 8) |
| 13 | Phase 2 (foundation) | Limited foundation scope; exclusions recorded | 15.1 | **APPROVED WITH LIMITED SCOPE** |
| 14 | Master roadmap, 8 phases | Replaces the old sequence; Sales Manager moved to Phase 3, MFA/CSRF/rate limiting to Phase 7 | 15.0 | **Adopted 2026-11-30** |
| 15 | Phase 2 Platform Super Admin, slices A-H | All recommendations of 15.3 approved; built | 15.4 | **Approved and implemented** (not committed); device checks pending |

### 16.4 Unresolved questions and pending decisions (kept separate)

**Owner-dependent (pending the Optical Shop owner and an accountant)**
- All of section 4.4 (A1–G5), and the tax point and advance treatment (F1, F2).

**Security-dependent (pending your approval and a security review)**
- Till enrolment (5.3): reuse of `app.device_enrolment` or a new table; fate of the manager-password
  fallback; the per-business enforcement switch; QR versus link for camera-less devices.
- MFA, refresh-token rotation and API rate limiting remain scheduled for Phase 8 (accepted risk).

**Route-dependent (pending the gates in 5.2)**
- Settings hub shape (nested `settings/<page>` recommended) and a router for four segments.
- How long the 302s stay before any permanent redirect.
- Device test results for installed POS apps; any migration they reveal.

**Infrastructure-dependent (pending the hosting account, 16.2)**
- Database TLS enforcement, backup encryption/retention/access, restore runbook, IP allow list,
  whether roles can be renamed on the managed instance.

**Remaining Phase 2 work, plan first** (in scope; pure moves, no behaviour change): restaurant frontend
code into `src/business-modules/restaurant/`, design-token consolidation, backend `security/` scaffold.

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
