# Design — Warehouse Inventory & Distribution System (v1)

Status: **Draft for review** · 31 Oct 2026

Inputs: [business-rules.md](business-rules.md) (rules referenced as R#),
[reference-app-analysis.md](reference-app-analysis.md).

---

## 1. Purpose and scope

Track every box from the moment it arrives at the warehouse until it leaves on a truck,
and make sure stores are only ever promised stock that physically exists.

**In scope (v1):** stores and districts/areas, items and rates, receiving with barcode
labels, stock and batches, stock adjustments and expiry, sales orders with reservation,
district-based truck loading with barcode scanning, invoices, returns (credit notes),
pending-inspection handling, alerts, fixed reports with CSV export, users and roles,
CSV import from the old system.

**Out of scope:** GST / e-invoice / e-way bill, accounting, payments and outstanding,
discounts and schemes, loose-unit sales, multiple warehouses, bay locations, stock-take
mode, configurable report builder, offline mode, rep commission calculation.

---

## 2. Architecture

```
 Phones (reps)          Warehouse PC + USB/BT scanner        Admin desktops
      │                           │                                │
      └──────────── HTTPS (Chrome, responsive React app) ──────────┘
                                  │
                        Node.js API (TypeScript)
                     auth · business rules · PDFs
                                  │
                       PostgreSQL 16 (managed)
                                  │
            daily jobs: expiry check, stale-order flags, alerts
            external:   SMS provider (rep OTP)
```

| Layer | Choice | Why |
|---|---|---|
| Frontend | React + TypeScript (Vite), React Router, plain styled tables | Dense grids like the old app without a heavy grid library; one codebase serves phone and desktop layouts |
| Backend | Node.js + TypeScript, Fastify, `pg` with hand-written SQL, Zod validation | Stock logic needs explicit SQL and row locks, so queries are written directly |
| Database | PostgreSQL 16, managed (India region), daily backups + point-in-time recovery | Transactions and row-level locking for reservations |
| PDFs | Server-side HTML → PDF (A4 invoices, load sheets, reports) | One template system for all documents |
| Labels | Server generates label print jobs per batch (Code 128 barcode) | Printer language confirmed once model is known (§10) |
| Auth | Password (staff) and SMS OTP (reps); session cookie (httpOnly) | R39 |
| Repo | Monorepo: `apps/web`, `apps/api`, `packages/shared` (types, validation) | Shared types between UI and API |

All dates and times are in IST. Financial year runs 1 April – 31 March.

---

## 3. Core concepts

**SKU = item + MRP.** Reservations, rates and availability are kept at this level (R7, R20).
An item ("10 Hippo pkt, BOX 10 PAK") can have several MRPs (₹120, ₹150), and each one is
a separate SKU with its own R1/R2/R3.

**Batch = one received lot of a SKU.** A batch has its own barcode, expiry, cost and
receipt. Physical stock lives on batches.

**Two stock buckets per batch:**
- *Sellable*: boxes that can be sold.
- *Pending inspection*: returned damaged/expired or unknown boxes awaiting a Super
  Admin decision (R16, R37).

**The numbers per SKU:**
```
Physical sellable = Σ sellable qty of the SKU's batches that are NOT expired
Reserved          = Σ (ordered − invoiced − cancelled) on submitted order lines
Available         = Physical sellable − Reserved        (never allowed below 0 by orders)
```

**Stock ledger.** Every stock movement is an append-only ledger row. Batch balances are a
cached sum of the ledger, updated in the same transaction, and can be verified against it
at any time.

---

## 4. Data model

```mermaid
erDiagram
  DISTRICT ||--o{ AREA : has
  AREA ||--o{ STORE : has
  MANUFACTURER ||--o{ ITEM : makes
  ITEM ||--o{ SKU : "priced per MRP"
  SKU ||--o{ BATCH : "received as"
  RECEIPT ||--o{ BATCH : creates
  BATCH ||--o{ STOCK_LEDGER : moves
  STORE ||--o{ SALES_ORDER : places
  USER ||--o{ SALES_ORDER : "rep"
  SALES_ORDER ||--o{ ORDER_LINE : contains
  SKU ||--o{ ORDER_LINE : reserves
  DISTRICT ||--o{ LOAD : "truck for"
  LOAD ||--o{ LOAD_LINE : plans
  ORDER_LINE ||--o{ LOAD_LINE : "loaded via"
  LOAD_LINE ||--o{ LOAD_SCAN : scanned
  BATCH ||--o{ LOAD_SCAN : picked
  LOAD ||--o{ INVOICE : produces
  INVOICE ||--o{ INVOICE_LINE : contains
  INVOICE_LINE ||--o{ INVOICE_LINE_BATCH : "from batch"
  INVOICE ||--o{ CREDIT_NOTE : "returned via"
  CREDIT_NOTE ||--o{ RETURN_LINE : contains
  RETURN_LINE ||--o{ INSPECTION_ITEM : "may create"
```

### 4.1 Masters

| Table | Key columns | Notes |
|---|---|---|
| `district` | id, name, active | |
| `area` | id, district_id, name, active | R0 |
| `store` | id, name, address, place, pin, district_id, area_id, mobile, gstin?, rate_tier (1/2/3), distance (NEAR/FAR), active | district derived from area; kept for fast filtering |
| `manufacturer` | id, name, active | |
| `item` | id, manufacturer_id, name, unit ("BOX"), content ("12 JAR"), item_group?, min_stock?, active | min_stock drives the low-stock alert (R32) |
| `sku` | id, item_id, mrp, r1?, r2?, r3?, rates_set_at?, rates_set_by? | unique (item_id, mrp). Orderable only when rates are set (R20) |
| `app_user` | id, full_name, username?, phone?, password_hash?, role (SUPER_ADMIN / SALES_ADMIN / EMPLOYEE), is_sales_rep, is_warehouse, active | reps log in by phone OTP; others by username/password (R39). Deactivated, never deleted |
| `setting` | key, value | company name/address/contact, invoice prefix "VA", near-expiry days (60), stale-order days (7) |

### 4.2 Receiving and stock

| Table | Key columns | Notes |
|---|---|---|
| `receipt` | id, receipt_no, date, manufacturer_id, vehicle_no, supplier_invoice_no?, supplier_invoice_date?, created_by | R27. Good stock only (R28) |
| `batch` | id, sku_id, receipt_id, barcode (unique), expiry_month (date = 1st of month), cost_per_box, received_qty, sellable_qty, inspection_qty | cached balances; expiry mandatory (R30). Cost visible to admins only (R19) |
| `stock_ledger` | id, batch_id, bucket (SELLABLE / INSPECTION), qty_change (+/−), reason, ref_type, ref_id, note?, user_id, created_at | reasons: RECEIPT, LOAD_OUT, RETURN_GOOD, RETURN_INSPECTION, ADJUSTMENT, WRITE_OFF, RESTORE |
| `adjustment` | id, batch_id, qty_change, reason (DAMAGED / EXPIRED / COUNT_CORRECTION / OTHER), note, user_id, created_at | Super Admin only (R9, R11) |
| `inspection_item` | id, sku_id, batch_id?, qty, source (RETURN / RETURN_UNKNOWN_BARCODE), source_ref, status (PENDING / RESTORED / WRITTEN_OFF), resolved_by?, resolved_at? | batch_id is null for unknown barcodes until a Super Admin assigns one (R37) |

**Expiry rule:** a batch with expiry month *M/YYYY* is sellable through the last day of
that month and becomes unsellable from the 1st of the next month (R31). *(Assumption,
see §10.)*

### 4.3 Orders and reservations

| Table | Key columns | Notes |
|---|---|---|
| `sales_order` | id, order_no, store_id, rep_id (creator), status (DRAFT / SUBMITTED / CLOSED / CANCELLED), submitted_at, closed_at | CLOSED = every line fully invoiced or cancelled |
| `order_line` | id, order_id, sku_id, qty_ordered, rate_tier, rate_locked, qty_invoiced, qty_cancelled, cancel_reason? | rate locked at submission (R21). Reserved = ordered − invoiced − cancelled |

The stale flag is computed, not stored: an order is stale if it was submitted more than
7 days ago and still has reserved quantity (R22).

### 4.4 Loads, invoices and returns

| Table | Key columns | Notes |
|---|---|---|
| `load` | id, load_no, date, district_id, vehicle_no, driver_name, status (PLANNING / LOADING / CLOSED / CANCELLED), created_by, closed_by, closed_at | one district per load; several loads per district per day allowed (R4a, R15) |
| `load_line` | id, load_id, order_line_id, planned_qty | partial unique index: an order line can be on only one *open* load (R12a) |
| `load_scan` | id, load_line_id, batch_id, qty, scanned_by, scanned_at | one row per scan (normally 1 box) |
| `invoice` | id, invoice_no, fy, date, load_id, store_id, store snapshot (name, address, place), vehicle_no, driver_name, total, created_by | locked after creation (R36) |
| `invoice_order` | invoice_id, order_id | which orders an invoice covers (combined or separate, R17) |
| `invoice_line` | id, invoice_id, order_line_id, sku_id, qty, rate, amount | |
| `invoice_line_batch` | invoice_line_id, batch_id, qty | traceability for returns |
| `credit_note` | id, cn_no?, fy?, invoice_id, store_id, status (RECORDED / RECEIVED / CANCELLED), recorded_by, received_by, received_at, total | number assigned when goods are received (keeps the series gap-free) (R24) |
| `return_line` | id, credit_note_id, invoice_line_id, qty, rate (= invoice rate), condition (GOOD / INSPECTION), batch_id? | batch null when the barcode is unknown |
| `number_series` | series (INV / CN / ORD / LOAD / RCPT), fy, last_no | row locked when a number is taken |
| `audit_log` | id, user_id, action, entity, entity_id, before?, after?, at | every stock-changing and admin action |

---

## 5. Key flows and how stock stays correct

**Concurrency rule used throughout:** any operation that changes reservations or
physical stock first locks the affected `sku` rows (`SELECT … FOR UPDATE`, in ascending
id order to avoid deadlocks). All availability checks and writes happen inside that one
transaction. Two people can never promise the same last box.

### 5.1 Receive stock (Warehouse / Super Admin)
1. Choose manufacturer, enter vehicle and (optionally) supplier invoice no./date.
2. For each line: item, MRP, expiry month, qty (boxes), cost per box.
3. Save, in one transaction:
   - find or create the SKU (a new MRP is created *without rates*, so it isn't orderable)
   - create the batch with a new barcode
   - add a RECEIPT ledger row (+qty sellable)
4. Print one label per box.

### 5.2 Set rates (Super Admin)
The Rate Update screen lists SKUs without rates first (new MRPs). Setting R1/R2/R3 makes
the SKU orderable. Changing rates later affects only orders submitted afterwards (R21).

### 5.3 Place an order (Rep / Sales Admin / Super Admin)
1. Pick the store (filter by district → area).
2. Build a **draft**: manufacturer grid → item grid → MRP/available/rate → qty. Each
   line shows *available now* as a guide, and the rate comes from the store's tier.
   Drafts are saved on the server; reps work online only (R40).
3. **Submit** (one transaction): lock all SKUs in the order; for every line check
   `qty ≤ available` and that rates are set.
   - All lines OK → lock rates, status SUBMITTED, stock reserved.
   - Any line short → nothing is reserved; the response lists the short lines with
     their current availability (R2).
4. **Edit or cancel by rep** (R13): allowed while no line of the order is on a load.
   An edit is re-validated like a submit (all or nothing); a cancel releases the
   reservation. Admins can edit or cancel any time, but only the part not yet on a load.

### 5.4 Plan and load a truck (Sales Admin / Super Admin plan; Warehouse scans)
1. **District overview:** each district with number of stores waiting, reserved boxes,
   reserved value, and oldest order age.
2. **Create load:** district, vehicle no., driver name. Add stores' reserved order
   lines; the planned qty defaults to the full reserved qty.
3. **Print load sheet** (A4): stores × items × planned boxes.
4. **Scan** (Warehouse, scanner screen): each scan identifies a batch. It is refused if:
   - the batch is expired or has no free sellable qty (sellable minus boxes already
     scanned onto open loads)
   - its SKU isn't on this load
   - the SKU's planned qty is already fully scanned

   Scanned boxes are allocated to that SKU's load lines in store order. The screen shows
   progress per store and SKU.
5. **Split:** if the truck is full, reduce a line's planned qty to what was scanned. The
   remainder stays reserved for a later load (R4).
6. **Close load** (one transaction; blocked unless every line is fully scanned, reduced
   or removed, R36):
   - for each store choose *combined* or *separate per order* (default combined, R17)
   - create invoices with gap-free numbers `VA/2026-27/00001` (R23), using the locked rates
   - add LOAD_OUT ledger rows per batch; increase `qty_invoiced`; close fully-invoiced orders
   - the load becomes CLOSED and its invoices are locked; print invoices (A4)

Loaded means delivered (R6): no delivery confirmation step.

### 5.5 Adjustment or expiry that leaves reservations uncovered (R14, R31)
After an adjustment, a write-off or the nightly expiry check, for each affected SKU: if
`reserved > physical sellable`, reduce the remaining reserved qty on order lines,
**newest submitted order first**, skipping lines that are on an open load, until it fits.
Each reduction is recorded as `qty_cancelled` with reason AUTO_REDUCED. The rep and Sales
Admins are notified in-app.

### 5.6 Returns (R16, R24–R26, R37)
1. **Sales Admin records** the return against an invoice: lines and quantities, each at
   most the invoiced qty minus anything already returned. Status RECORDED, no stock change
   yet. No time limit (R26).
2. **Warehouse receives** the goods: scan each box (or enter item + MRP if the barcode is
   unknown) and mark it Good or Damaged/Expired.
   - Good, known batch → RETURN_GOOD ledger row (+sellable). An expired batch can't be
     marked Good; it goes to inspection.
   - Damaged/Expired, or unknown barcode → `inspection_item` (PENDING).
3. On receipt the credit note gets its number `VA/CN/2026-27/00001` in the current FY
   (R25), credited at the invoice rate.
4. **Super Admin inspection queue:** restore to sellable (choosing a batch if unknown) or
   write off.

---

## 6. Screens

### 6.1 Rep phone screens
| Screen | Purpose |
|---|---|
| Login | Phone number → OTP |
| Stores | Search; filter district → area; view details (read-only, R41) |
| New order | Store → manufacturer grid → item grid → MRP/qty dialog (available + rate shown) → draft review → Submit; shows short lines on rejection |
| My orders | Own drafts and submitted orders; status, reserved vs invoiced; edit/cancel while not on a load; auto-reduction notices |
| My reports | Own orders/sales by period, Near/Far split |

### 6.2 Desktop screens (permissions per role table in business-rules.md)
| Area | Screens |
|---|---|
| Dashboard | Alerts (near-expiry, low stock, stale orders, inspection queue, SKUs without rates); reserved stock by district |
| Masters | Districts & areas · Stores · Manufacturers · Items & SKUs · Rate Update · Users · Settings · CSV import |
| Stock | Receive stock (+ labels) · Stock by SKU (physical / reserved / available, batches) · Batch detail and ledger · Adjustments · Inspection queue · Expired stock |
| Orders | All orders (filters, stale flag) · Order detail / edit / cancel · New order (desktop version of the rep flow) |
| Dispatch | District overview · Load planning · **Scan screen** (large text, scanner input, sounds for OK/refused) · Load sheet · Close load |
| Billing | Invoices (search, view, reprint) · Returns: record (Sales Admin), receive (Warehouse) · Credit notes |
| Reports | See §7 |

---

## 7. Reports (v1, all with CSV/Excel export, R38)

| Group | Reports |
|---|---|
| Stock | Stock summary by SKU · Batch-wise stock with expiry · Stock ledger (any SKU/batch, date range) · Near-expiry · Expired · Low stock · Stock value at cost (admins) |
| Orders | Pending reservations by district → area → store · Stale orders · Auto-reduced lines |
| Dispatch | Loads by date / district / vehicle · Load sheet reprint |
| Sales | Sales by store / item / manufacturer / district / date (net of returns by return date, R25) · Invoice register · Credit note register · Margin by item (admins) |
| Reps | Rep orders by month · Rep-wise item orders with Near/Far split (as in the old app) |

---

## 8. Security, audit and operations

- **Authorization is enforced on the API**, not just hidden in the UI. Reps only ever
  receive their own orders.
- **Cost and margin fields** are returned only to admins.
- **Audit log** on every stock, rate, order, load, invoice, return, user and settings change.
- **Backups:** managed daily backups + point-in-time recovery. A restore drill is done
  before go-live.
- **Daily jobs (00:05 IST):** expiry check with auto-reduction, stale-order flags, alert counts.
- **Integrity check:** nightly comparison of batch balances against the ledger; any
  mismatch is alerted.
- **Testing focus:** concurrency tests (parallel submits for the last boxes, parallel
  scans of one batch), the auto-reduction algorithm, invoice/CN numbering across FY
  boundaries.

---

## 9. Milestones

| # | Milestone | Delivers | Usable outcome | Needs from client before start |
|---|---|---|---|---|
| **1** | **Inventory foundation** | Project setup, cloud environments, CI, DB migrations, audit log · Password login, users & roles, settings · Districts/areas, stores, manufacturers, items, SKUs, Rate Update · CSV import (masters + opening stock) · Receiving, batches, barcode labels · Stock views (physical / reserved / available), batch ledger · Adjustments, expiry job, inspection queue (write-off/restore) · Stock alerts (near-expiry, low stock) | Warehouse stock is live and accurate in the new system; old data imported | Cloud account · label printer model · CSV exports of old data · company details for documents |
| **2** | **Orders, dispatch & invoicing** | Rep phone UI with SMS OTP login · Draft orders, all-or-nothing submit and reservation, edit/cancel, price lock · Auto-reduction, stale-order flags · District overview, load planning, load sheet · Warehouse scan screen, split lines, close load · A4 invoices with FY numbering | End to end: rep order → truck → invoice, against real stock | SMS provider + DLT sender-ID/template registration complete |
| **3** | **Returns, reports & go-live** | Record/receive returns, credit notes with FY numbering, unknown-barcode handling · Fixed reports with CSV export (stock, orders, dispatch, sales, rep Near/Far) · Dashboard · Cutover, training, backup restore drill | Full stock cycle closed; production launch | Go-live date and cutover day agreed; staff available for training |

Milestone 1 can be used on its own (receiving and stock tracking) while Milestone 2
is built, which also lets the warehouse validate stock figures before orders depend on
them.

**Go-live cutover:** freeze the old system at day end → export CSVs → import masters and
opening stock (one batch per item + MRP + expiry, with labels printed if boxes lack our
barcode) → physical spot-check of top items → switch over next morning.

---

## 10. Assumptions and items to confirm

| # | Item | Current assumption |
|---|---|---|
| A1 | Expiry month meaning | Sellable through the end of the printed month |
| A2 | When a rep can no longer edit an order | As soon as any line is added to a load (planning stage), not only once scanned. This stops edits from colliding with loading |
| A3 | Auto-reduction scope | Applies to the remaining reserved qty of any submitted order, newest first, excluding lines on an open load |
| A4 | Receipt per manufacturer | One receipt = one manufacturer + vehicle (as in the old Purchases screen) |
| A5 | Label printer | Model "LP46TRIO" from old config; exact printer language (e.g. TSPL/ZPL/EPL) to be confirmed with the device |
| A6 | SMS OTP | Provider (e.g. MSG91) and DLT sender-ID/template registration by the client before M3 |
| A7 | Opening stock without our barcodes | Labels are printed for existing boxes during cutover |
| A8 | Order / load / receipt numbers | Simple FY-based series like invoices (e.g. ORD/2026-27/00001); no legal requirement |
| A9 | Invoice content | Company header from settings, store details, vehicle and driver, lines (item, MRP, qty, rate, amount), total. No tax lines |
