# VelMurugan Inventory

Warehouse inventory and distribution system. Design: [docs/design.md](docs/design.md) ·
Agreed rules: [docs/business-rules.md](docs/business-rules.md).

**Status: Milestone 1 (inventory foundation)** — users & roles, stores, items & rates,
CSV import, receiving with barcode labels, stock & batch ledger, adjustments, expiry,
inspection queue, alerts.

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
| `npm run db:reset` | **Deletes all data**, recreates the schema and the superadmin user |

`DATABASE_URL` (default `postgres:///vinv`) and `PORT` (default `3001`) configure the API.

## Android app (Sales Reps & Warehouse)

React Native + Expo (SDK 54) in `apps/mobile` — its own `node_modules`, not part of the
npm workspaces. Screens: sign-in, home alerts, stock search → batches → ledger, barcode
scanner (camera or typed), store directory with call buttons, account.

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
  src/routes/   one file per area (stores, items, receipts, stock, imports, …)
apps/web      React + Vite front end
  src/pages/    one file per screen
docs/         requirements, design, analysis of the old app
```

## Where the stock rules live

- Every stock movement goes through `moveStock()` in `apps/api/src/routes/stock.ts`:
  it writes a `stock_ledger` row and moves the batch's cached balance in one statement.
- Receiving (and opening-stock import) goes through `createReceipt()` in
  `apps/api/src/receiving.ts`.
- Physical / reserved / available per item + MRP come from the `sku_stock` view.
  Reserved is 0 until orders arrive in Milestone 2.
- `GET /api/integrity` lists any batch whose cached balance differs from its ledger.
