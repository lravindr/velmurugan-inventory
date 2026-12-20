# VelMurugan Inventory

Warehouse inventory and distribution system. Design: [docs/design.md](docs/design.md) ·
Agreed rules: [docs/business-rules.md](docs/business-rules.md).

**Status: Milestone 2 built, awaiting end-to-end testing.** Orders, dispatch, invoicing,
the rep phone layout, returns/credit notes and reports are in. Everyone, reps included,
signs in with username + password (SMS OTP dropped).

- **Milestone 1 — inventory foundation:** users & roles, stores, items & rates,
  receiving with barcode labels, stock & batch ledger, expiry, alerts. (The Import and
  Adjustments screens were later removed; old-system data is loaded once at go-live.)
- **Milestone 2 — orders, dispatch & invoicing:** draft orders, all-or-nothing submit that
  reserves stock, edit/cancel, price locked at submit, automatic reduction when stock
  falls short (plus a nightly check), stale-order flags; district overview, load
  planning, Delivery Note, scan screen, split lines, close load → A4 invoices with
  financial-year numbering; phone layout of the web app for reps (collapsible menu, order
  cards, company → group → item with − / + box steppers); **returns** — recorded against an
  invoice and received box by box by the Receiving Agent (good → back to the batch,
  damaged/expired/no barcode → written off by the receiver, no admin review), credit notes `VA/CN/2026-27/00001` at invoice
  rates; **18 fixed reports** with CSV export (stock, orders, dispatch, sales net of returns,
  margin, rep Near/Far), shown per role.
- **Since:** **five personas, one per user** (rule 10): Super Admin, Admin, Sales Rep,
  Receiving Agent, Delivery Agent. **Every receipt** is entered with cost by the Receiving
  Agent and approved by a Super Admin, who can set rates while approving (rule 11b); new
  items and manufacturers are added on Receive. **Item groups** are set and changed by
  Admins, many at once (rule 11d). Only the Super Admin
  sets R1/R2/R3, only when approving a receipt (Approvals); there is no Rate Update screen and no price proposals (rule 11a). The **Sales Rep** generates each order's
  **Delivery Note**; any **Delivery Agent** picks it up, loads it by barcode and confirms it, and the
  rep generates the invoice (rules 4a, 7, 36a). **Returns** are handled end to end by the Receiving Agent
  (rule 16). **Commission report** for the Super Admin (rule 38a). Store *place* removed;
  near-expiry list with write-off on the Super Admin's dashboard.
- **Milestone 3 — Android app & go-live:** the native Android app (already started, below),
  dashboard, go-live cutover.

## Run locally

Requires Node 20+ and PostgreSQL 16 (installed via `brew install postgresql@16`,
running with `brew services start postgresql@16`).

```sh
npm install
createdb vinv                 # once (/opt/homebrew/opt/postgresql@16/bin/createdb)
npm run db:migrate
npm run db:seed               # creates superadmin / admin123 — change it after first login

npm run dev:api               # API on http://127.0.0.1:3001
npm run dev:web               # open http://127.0.0.1:5173 in Chrome
```

Other commands:

| Command | What it does |
|---|---|
| `npm run typecheck` | Type-checks API and web |
| `npm test` | API integration tests (153 tests, ~6 s). Each test file gets a fresh `vinv_test` database; your `vinv` data is never touched |
| `npm run db:reset` | **Deletes all data**, recreates the schema and the superadmin user |

`DATABASE_URL` (default `postgres:///vinv`) and `PORT` (default `3001`) configure the API.

## Android app (Sales Reps & agents) — Milestone 3

React Native + Expo (SDK 54) in `apps/mobile` — its own `node_modules`, not part of the
npm workspaces. Screens: sign-in, home alerts, rep orders (pick store → company → group →
item + MRP → quantity, save draft / submit, edit or cancel until loaded), stock search →
batches → ledger, barcode lookup (camera or typed), store directory with call buttons,
account. Loading trucks is done on the web Load page with a USB/Bluetooth scanner.

One-time setup on this Mac (already done): `brew install openjdk@17`,
`brew install --cask android-commandlinetools`, then the SDK in `~/Library/Android/sdk`
with an emulator named `pixel` (Android 15, arm64).

```sh
export JAVA_HOME=/opt/homebrew/opt/openjdk@17 ANDROID_HOME=$HOME/Library/Android/sdk
$ANDROID_HOME/emulator/emulator -avd pixel &      # start the phone emulator
cd apps/mobile && npx expo start --android         # installs Expo Go on it and opens the app
```

The emulator reaches the API on this Mac at `http://10.0.2.2:3001/api`. For a real phone or
the cloud server, start Expo with `EXPO_PUBLIC_API_URL=https://…/api`.

The app signs in with a Bearer token (`mobile: true` on `/auth/login`, kept in the phone's
secure storage, valid 7 days); the browser keeps using its httpOnly cookie.

## Layout

```
apps/api      Fastify + PostgreSQL API (TypeScript)
  migrations/   SQL migrations, applied in name order
  src/routes/   one file per area (stores, items, receipts, stock, orders, dispatch, invoices, returns, reports, …)
  src/orders.ts reservation rules shared by orders and dispatch
apps/web      React + Vite front end
  src/pages/    one file per screen
docs/         requirements, design, analysis of the old app
```

## Tests

`apps/api/test/` drives the real API (in-process, via `app.inject`) against a real
PostgreSQL database, so locks, constraints and transactions are exercised for real.
One file per area: `auth`, `permissions` (the role table, checked server-side),
`masters` (users, settings, stores, items, rates), `receiving` (numbering, barcodes,
expiry), `stock` (figures, write-offs, rep view,
ledger integrity), `receipt-approvals` (approval, trucks in parts), `alerts`, `orders` (submit,
reservation, edit/cancel, auto-reduction), `dispatch` (planning, scanning, closing,
invoices), `returns` (recording limits, receiving, write-offs, credit-note numbers),
`reports` (every report runs; role access; sales net of returns, margin, Near/Far).

Fixtures live in `test/helpers.ts` (`makeUser`, `makeItem`, `receive`, `stockedItem`,
`month(offset)` for expiry dates relative to today). CI runs the same suite with a
PostgreSQL 16 service on every pull request.

## Where the stock rules live

- Every stock movement goes through `moveStock()` in `apps/api/src/routes/stock.ts`:
  it writes a `stock_ledger` row and moves the batch's cached balance in one statement.
- Receiving goes through `createReceipt()` in
  `apps/api/src/receiving.ts`.
- Physical / reserved / available per item + MRP come from the `sku_stock` view.
  Reserved = ordered − invoiced − cancelled on submitted orders (`sku_reserved` view).
- Submitting, editing and cancelling orders, and cutting reservations back when stock
  falls short, live in `apps/api/src/orders.ts`. `reconcileReservations()` also runs
  nightly (and at API start-up) from `apps/api/src/index.ts`.
- Loading is checked in `POST /loads/:id/scan` (`apps/api/src/routes/dispatch.ts`):
  unknown or expired batches, items not on the load and over-scans are refused.
- `GET /api/integrity` lists any batch whose cached balance differs from its ledger.
