# Business Rules (agreed with product owner)

## Stores (customers)
0. **Store master.** Each store has: name, address, PIN, **district**,
   **area** (the town/place within the district; there is no separate place field), mobile, GSTIN (optional), **rate tier**
   (1/2/3 → which of R1/R2/R3 it is billed at) and **distance** (Near/Far, used in rep
   reports). Districts and their areas are maintained as lists; every store belongs to
   exactly one district and one area. Orders, loads and reports filter by district → area.
   No GPS/map location. Managed by Super Admin and Sales Admin; reps can only view
   (confirmed — reps cannot add stores).

## Stock & reservation
1. **No over-ordering.** An order line can only be accepted if the quantity is available
   (Available = Physical − Reserved). Otherwise it is denied. Reservations are always
   backed by physical stock in the warehouse.
2. **All-or-nothing orders.** If any line in an order exceeds available stock, the whole
   order is rejected. The rep builds the order as a draft (availability shown as guidance,
   nothing reserved), then submits; submission checks every line and reserves all of them
   in one transaction, or reserves nothing and reports which lines are short.

## Invoicing & delivery
3. **Invoice on delivery day, per truck load.** Accepted orders stay reserved until they
   are planned onto a truck. On delivery day, reserved orders are loaded onto trucks
   according to truck capacity, and invoices are generated for what goes on the load.
4. **Orders can be split across loads.** If an order doesn't fit, part of it is loaded and
   invoiced now; the remainder stays reserved and is invoiced on a later load. One order
   can therefore have several invoices.
4a. **Trucks are assigned by district.** A load is planned for a district and carries
    orders for that district's stores (a district has many stores). A truck carries only
    one district; a district can get several trucks on the same day. There is no fixed
    schedule: the office decides each day which districts get trucks, based on pending
    reserved orders.
5. **Truck capacity is judged by staff.** The system does not calculate fit; loading staff
   choose what goes on each truck and the system records it.
6. **Loaded = delivered.** Physical stock leaves (and the reservation is released) when
   goods are loaded and invoiced. No undelivered/re-delivery flow; any exception is
   handled as a normal sales return.
7. **Batch = whatever is scanned.** Reservations are held at item + MRP level, not per
   batch. At loading, staff scan any batch (barcode) of that item and MRP; stock is
   deducted from the scanned batch. No expiry-based suggestion.

## Warehouse
8. **Single warehouse, no bay/location tracking.**
9. **Stock adjustments with a reason.** Authorised users record +/- quantity per batch with
   a reason (Damaged, Expired, Count correction, …). Every adjustment is a stock-ledger
   entry with user and timestamp.

## Users & roles
10. **Three user types:** Super Admin, Sales Admin, Employee. Each Employee has one or both
    responsibilities: **Sales Rep** and **Warehouse**.
11. **Rates and stock adjustments are Super Admin only.** Others can see rates but not
    change them directly.
11a. **Price approvals.** A Sales Admin can *propose* R1/R2/R3 for an item + MRP from
    Rate Update; the proposal lands on the Super Admin's **Price approvals** page and
    nothing changes until a Super Admin approves it (rejecting needs a reason, which the
    proposer sees). This includes the first rates of a new MRP, which stays unorderable
    until approved. One pending proposal per item + MRP (a newer one replaces it); the
    proposer can withdraw it. A Super Admin's own edits and the price-list import apply
    directly. Every proposal, approval and rejection is in the activity log.
12. **Sales Reps** can order for any customer but see only their own orders and reports.
12a. **Any number of users per role.** There can be several Super Admins, Sales Admins,
    Sales Reps and Warehouse staff. Sales Admins all share everything (no district
    ownership). Concurrent work is safe: an order line can be on only one open load at a
    time, stock changes are transactional, and every action records the user who did it.
13. **Reps can edit or cancel their own submitted orders until any part is loaded.** An
    edit is re-checked like a new submission (all-or-nothing against available stock);
    cancelling releases the reservation. Once anything is loaded, only admins can change
    the remaining part.

| Capability | Super Admin | Sales Admin | Sales Rep | Warehouse |
|---|---|---|---|---|
| Users, roles, company settings | ✓ | | | |
| Item master (items, manufacturers) | ✓ | | | |
| Rate Update (R1/R2/R3) | ✓ | view, propose (R11a) | | |
| Approve price changes | ✓ | | | |
| Stock adjustments | ✓ | | | |
| Customers & districts | ✓ | ✓ | | |
| Receive stock (purchases, barcodes) | ✓ | | | ✓ |
| View available stock | ✓ | ✓ | ✓ | ✓ |
| Create & submit orders | ✓ | ✓ | ✓ own | |
| Edit / cancel submitted orders | ✓ | ✓ | ✓ own, until loaded | |
| Load planning & scanning | ✓ | ✓ | | ✓ |
| Generate invoices | ✓ | ✓ | | |
| Sales returns | ✓ | ✓ | | ✓ receive goods |
| Reports | all | sales & stock | own orders | stock |

All cells confirmed by the product owner.

## Loads, returns & exceptions
14. **Adjustment below reserved stock is allowed.** If an adjustment drops physical stock
    below what is reserved for that item + MRP, the system automatically reduces the
    newest reserved orders (not yet loaded) until reservations fit, and notifies the reps
    and Sales Admins of the reductions.
15. **Each load records vehicle number and driver name** (typed when the load is
    created; printed on the load sheet and invoices).
16. **Returns:** Warehouse staff receive returned goods. Good items go straight back to
    sellable stock (same batch). Anything damaged or expired is set aside as
    *pending inspection* (not sellable); only a Super Admin can write it off or restore it.
17. **Invoice grouping is flexible.** When closing a load, a store's loaded orders can be
    combined into one invoice or invoiced separately — staff choose (default: combined).

## Units, cost & pricing
18. **Whole boxes only.** Stock, orders, loads and invoices are all in boxes (the item's
    D.Unit, e.g. "BOX (12 JAR)"). No loose-unit sales or unit conversion.
19. **Purchase cost per batch** is recorded on receipt (cost per box). Visible to Super
    Admins and Sales Admins only; enables stock value and margin reports. Because
    Warehouse staff receive stock but must not see cost, cost is optional on a receipt:
    admins can enter it while receiving or add it to the batch later.
20. **Rates live at item + MRP level.** New stock of an item + MRP that already has
    R1/R2/R3 inherits them and is orderable immediately. A new MRP for an item is not
    orderable until a Super Admin sets its rates.
20a. **Rate order: R1 ≥ R2 ≥ R3**. Enforced by the database,
    the Rate Update screen and the CSV import. The 42 imported old-system rates that broke
    it were sorted high-to-low on 31 Oct 2026; each change is in the activity log.
21. **Price locked at order time.** Each order line stores the rate at submission; the
    invoice uses that locked rate even if rates change before loading.

## Order ageing & invoice numbers
22. **Stale orders:** reserved orders not loaded within 7 days are flagged for Sales
    Admins. Nothing is released automatically; an admin cancels or loads them.
23. **Invoice numbers:** prefix + financial year + gap-free sequence, restarting every
    1 April, e.g. `VA/2026-27/00001`.

24. **Returns are credit notes with their own series** — prefix + `CN` + financial year +
    gap-free sequence, e.g. `VA/CN/2026-27/00001`, numbered in the FY the return is
    recorded. Each return references its original invoice and is credited at that
    invoice's locked rate. The original invoice is never edited.
25. **Returns across financial years:** a return against a previous-FY invoice is
    recorded in the current FY; closed years' figures never change. Net sales for a
    period = invoices dated in the period − returns dated in the period. Invoice views
    show all returns against that invoice, whichever FY they fall in.
26. **No time limit on returns** — any invoice, any age, including previous financial
    years.

## Receiving
27. **Supplier invoice no. + date** fields on each receipt, optional.
28. **Only good stock is received.** Damaged or short boxes from the supplier are not
    entered; handled with the supplier outside the system.
29. **Own barcode per batch.** On receipt the system generates a barcode per batch
    (item + MRP + expiry + receipt) and prints a label for each box.
30. **Expiry (month/year) is mandatory** for every batch.

## Expiry, alerts & stock counts
31. **Expired batches become unsellable automatically** — removed from available stock,
    refused at loading scan, listed on an expired-stock report for Super Admin write-off.
    If expiry pushes reservations above sellable stock, rule 14 applies (newest unloaded
    orders are reduced).
32. **Alerts:** near-expiry (default 60 days), low stock (optional minimum per item),
    stale orders (7 days).
33. **No stock-take mode in v1** — ad-hoc adjustments only (rule 9).

## Orders & loading
34. **No discounts or schemes** — stores pay their R1/R2/R3 rate only.
35. **No minimum order value.**
36. **Loading controls:** wrong item/MRP or over-scan is refused; a load can't close until
    every planned line is scanned, removed or split; a load sheet is printed before
    loading; invoices are locked once the load closes.
37. **Returns with unknown/missing barcode:** recorded against the invoice by item + MRP
    with no batch, placed in pending inspection; Super Admin assigns it to a batch or
    writes it off.

## Reports & access
38. **Reports in v1:** fixed set of stock, order, sales and rep reports, each exportable
    to CSV/Excel. Configurable report builder deferred.
39. **Login:** everyone, Sales Reps included, logs in with username + password. No SMS
    OTP (dropped by the product owner, Nov 2026). Leavers are deactivated, never deleted.
40. **Online only.** Reps need mobile signal; no offline drafts.
41. **Only admins add stores.** Reps cannot create stores (see rule 0).

## Technical decisions
- **Devices:** Sales Reps use phone browsers (the web app has a phone layout; the
  native Android app is Milestone 3); Warehouse uses a PC/tablet with a USB or
  Bluetooth barcode scanner (keyboard-style input); admins use desktop Chrome.
- **Hosting:** DigitalOcean Bangalore (BLR1): 2 app servers behind a load balancer,
  one managed PostgreSQL node (no standby) with daily backups + point-in-time restore,
  and a second backup copy in Spaces, also in Bangalore (data stays in India).
  App updates roll out one server at a time with no downtime; database maintenance runs
  in a weekly off-hours window and causes a brief interruption.
- **Data migration:** old data arrives as Excel/CSV exports → build CSV import for
  customers/districts, items/manufacturers, rates, and opening stock by batch.
- **Printing:** A4 PDF invoices and load sheets; barcode labels printed on the label
  printer when stock is received.
- **Stack:** React + TypeScript (frontend), Node + TypeScript (backend), PostgreSQL.

## Open questions
None currently.
