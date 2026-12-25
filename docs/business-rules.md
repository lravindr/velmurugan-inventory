# Business Rules (agreed with product owner)

## Stores (customers)
0. **Store master.** Each store has: name, address, PIN, **district**,
   **area** (the town/place within the district; there is no separate place field), mobile, GSTIN (optional), **rate tier**
   (1/2/3 → which of R1/R2/R3 it is billed at) and **distance** (Near/Far, used in rep
   reports). Districts and their areas are maintained as lists; every store belongs to
   exactly one district and one area. Orders, loads and reports filter by district → area.
   No GPS/map location. Managed by Super Admin and Admin; reps can view and add new ones (R41)
   (product owner, Dec 2026).

## Stock & reservation
1. **No over-ordering.** An order line can only be accepted if the quantity is available
   (Available = Physical − Reserved). Otherwise it is denied. Reservations are always
   backed by physical stock in the warehouse.
2. **Reserved the moment it's added** (product owner, Dec 2026). Reps often take orders for
   several customers at once and an order can stay open for hours, so there is no draft:
   each line is reserved as soon as the rep adds it, and everyone sees the lower
   availability at once. A line (or a quantity increase) that isn't fully available is
   refused, so stock can never be promised twice or go below zero.
2a. **Taking an order** (product owner, Dec 2026), on phones and computers alike: the rep picks
   the store, then a company (required), then taps or clicks an item to enter its quantity in a
   panel with − / +. The panel won't add more than is available. Change quantities works the
   same way, with the order's items listed first.

## Invoicing & delivery
3. **One order → one Delivery Note → one invoice; there are no trucks** (product owner, Dec
   2026: grouping orders onto trucks was too hard to run). The flow is:
   a. **Sales Rep — order:** picks the store and adds items, each reserved at once (R2).
      While the order is open the rep can change quantities (0 removes a line) and can
      **cancel** it, which releases everything it reserved.
   b. **Sales Rep — Delivery Note:** generating it hands the order to the Delivery Agents.
      From then on the rep can't change or cancel it.
   c. **Delivery Agent — load:** any Delivery Agent picks up a waiting Delivery Note; the
      first to scan it takes it. They scan every unit (oldest batches suggested, another
      batch of the same item + MRP allowed, R7), may **reduce** a quantity or **remove** an
      item (released back to stock at once), but can't cancel the order. **Confirm loaded**
      fixes the quantities at what was scanned.
   d. **Sales Rep — invoice:** generates the invoice for exactly what was confirmed. Stock
      leaves the warehouse then and the reservation ends. A customer with several orders
      gets several invoices.
4. **No vehicle or driver** is recorded; delivery itself and payment are outside the
   system: its job ends when the order is loaded and invoiced.
5. **Loaded = delivered.** Any exception after invoicing is handled as a return (R16).
6. **An unfinished order stays reserved** until the rep hands it off, changes or cancels it;
   old open orders are flagged to the Admin (stale orders, R22).
7. **Same item + MRP = same product.** Reservations are held at item + MRP level, not per
   batch, and reps see one product. The **Delivery Note** lists the barcodes to load for
   each item + MRP, **oldest expiry first**. If a listed barcode can't be found, the
   Delivery Agent scans another box of the same item + MRP; the system checks it (same
   item + MRP, not expired, enough boxes not already on a truck) and records the swap.
   Stock is deducted from the batch actually scanned. (R36a)

## Warehouse
8. **Single warehouse, no bay/location tracking.**
9. **No manual stock adjustments** (product owner, Dec 2026). Stock changes only through
   approved receipts, truck loading, returns (good back to stock, damaged written off) and
   the Super Admin's write-off of expired batches. Every change is a stock-ledger entry
   with user and timestamp.

## Users & roles
10. **Five personas, one per user:** Super Admin, Admin, Sales Rep, Receiving Agent,
    Delivery Agent (product owner, Dec 2026). A user has exactly one.
    - **Super Admin:** everything — users, settings, rates;
      sets R1/R2/R3 when approving every receipt (Approvals, the only place rates are set);
      Items (inactive items, fixes);
      Near expiry and write-offs; the commission report.
    - **Admin:** Dashboard; everyone's orders; stores and areas; R1/R2/R3 to view (on Inventory,
      R11a); **item grouping**; invoices; reports (sales, stock).
    - **Sales Rep** (sometimes called "Sales Admin"): talks to customers, takes orders and adds new stores (R41);
      sees only their own orders. Generates each order's **Delivery Note** and, once the
      Delivery Agent confirms it, its **invoice** (R3). No Dashboard, Approvals or Reports —
      they start on Orders, and see their own orders' invoices. Their Inventory page lists only what they can order now: free units of
      rated, active items (company, group, item, packaging, unit, MRP, **R1/R2/R3** — the rates they quote to stores by tier; MRP is the store's selling price — and available). Paid commission on volume — worked out outside the system from the
      Super Admin's commission report (R38a).
    - **Receiving Agent:** receives and labels trucks; every receipt's prices wait for a
      Super Admin (R11b). Handles **returns end to end** (R16). Sees
      only their own receipts (waiting, posted, labels); no Dashboard, Stock, Stores,
      Invoices or Reports screens — they start on Receive.
    - **Delivery Agent:** picks up waiting Delivery Notes (any agent; the first to scan
      takes it), loads each by barcode, reduces or removes items if needed and confirms it
      (R3, R7). No invoicing, no cancelling. Only Dispatch: no Dashboard, Inventory or Stores
      screens. They see the waiting Delivery Notes and the ones they took.
11. **Rates are Super Admin only, and set only on Approvals.** The Admin and the Sales Rep see
    them (R1/R2/R3 columns on Inventory) but cannot change them. There is no Rate Update screen.
11a. **No price proposals** (product owner, Dec 2026). Rates are set when goods arrive: the
    Super Admin gives a new item or new MRP its R1/R2/R3 while approving the receipt (R11b).
    Rates change only when the next receipt of that item + MRP is approved — a mistake
    waits for the next truck (product owner, Dec 2026). Every change is in the activity log.
11b. **Goods are labelled as they are unloaded; the Super Admin approves the prices**
    (product owner, Dec 2026). The Receiving Agent enters each line (product and manufacturer,
    MRP, expiry, quantity; no cost, R19) — new items and manufacturers are created there — and
    the units go into stock at once with their batch barcode, so labels are
    printed straight away. They are in the warehouse but **not available**: reps can't order
    them and they can't be loaded. The Super Admin's approval **keeps each line's previous
    R1/R2/R3 or sets new ones** (required where the item + MRP has no rates yet; no item is
    ever sold without rates) and releases the boxes for reservation. Rates belong to the
    item + MRP, not the truck: new rates apply to all its unsold stock, old trucks included,
    for every order placed afterwards (orders already placed keep their price, R21). There
    is no rejecting and no editing of the goods at approval. **A Super Admin's own receipts
    wait on Approvals too.**
11e. **A truck can be received in parts** (product owner, Dec 2026). A delivery is identified
    by **vehicle number + date** (a truck never delivers twice in one day). The Receiving
    Agent enters the truck once, then sends lines as they unload — e.g. the 10 boxes a
    customer is waiting for first — while the rest is still coming off. Each part is in stock
    and labelled at once; its prices are approved on its own (R11b). The truck has **one
    receipt number**, given with its first part; later parts add to it, and boxes of the same
    item + MRP + expiry join the same batch and barcode.
    Labels can be printed part by part. **Truck done** sends any remaining lines and closes
    the truck; entering the same vehicle and date again continues an open truck and is
    refused once it is done. A new manufacturer or new item created by one part is reused by
    the truck's later parts. Only the person who entered the truck (or a Super Admin) adds to
    it; a Super Admin's own parts are available at once.
11c. **Fixed once created.** A manufacturer's name can't be changed (it can be made
    inactive), and an item's manufacturer can't change. An MRP exists only once stock with
    that MRP has been received; it can't be added ahead of stock. Item name, unit, content,
    minimum stock and active are edited by the Super Admin on the Inventory page (Edit on the product row).
11d. **Item grouping is the Admins' job.** Admins and Super Admins set, change or clear an
    item's group at any time, for one item or many at once (Inventory page: tick the rows, then Set group), with no approval.
    Nobody else can: a new item from Receive arrives without a group. Groups are optional.
    The 1,065 automatic word-based groups were cleared on 12 Dec 2026 (backup kept) so
    Admins group everything themselves.
12. **Sales Reps** can order for any customer but see only the orders they took themselves.
    Admins and Super Admins see everyone's orders.
12a. **Any number of users per persona.** There can be several of each (no district
    ownership). Concurrent work is safe: an order line can be on
    only one open load at a time, stock changes are transactional, and every action
    records the user who did it.
12b. **Pending by area** (product owner, Dec 2026). Admins and Super Admins see every order not
    invoiced yet grouped by area: stores, orders, units, value, the oldest order, and how many
    have no Delivery Note, wait for pickup, are being loaded, or are loaded and to be invoiced.
    It is a view only; it doesn't decide what goes out on a day.
13. **Orders change only while open** (product owner, Dec 2026): the rep changes quantities
    or cancels until the Delivery Note is generated; after that only the Delivery Agent
    can reduce or remove items. A change simply changes the quantity — no history of
    changes is shown (kept simple). (Automatic reductions when stock falls short, R14, still
    apply to open orders.)

| Capability | Super Admin | Admin | Sales Rep | Receiving Agent | Delivery Agent |
|---|---|---|---|---|---|
| Users, personas, company settings | ✓ | | | | |
| Items (edit, inactive), retire manufacturers | ✓ | | | | |
| Item grouping | ✓ | ✓ | | | |
| R1/R2/R3: set when approving receipts | ✓ | view on Inventory (R11a) | | | |
| Approvals: receipt prices (releases the stock) | ✓ | | | | |
| Near expiry and expired write-offs (dashboard) | ✓ | | | | |
| Stores, areas, districts | ✓ | ✓ | add (stores at R1) | | |
| Receive and label stock (orderable after price approval) | ✓ | | | ✓ | |
| Dashboard | ✓ | ✓ | | | |
| View available stock (Inventory screen) | ✓ | ✓ | ✓ | | |
| Stores screen (view) | ✓ | ✓ | ✓ | | |
| Pending by area (orders not invoiced yet) | ✓ | ✓ | | | |
| Create & submit orders | ✓ | ✓ | ✓ own | | |
| Change or cancel orders until the Delivery Note (R13) | ✓ | ✓ | ✓ own | | |
| Generate Delivery Note and invoice (own orders) | ✓ | | ✓ | | |
| Load a Delivery Note: scan, reduce/remove, confirm | ✓ | | | | ✓ |
| View invoices (Invoices screen) | ✓ | ✓ | | | ✓ |
| Take returns (typed quantities; print that Return invoice the same day) | ✓ | | | ✓ | |
| Return invoices list (see, print, pay) | ✓ | ✓ | | | |
| Reports | all | all but commission | | | |
| Commission report | ✓ | | | | |

All cells confirmed by the product owner (Dec 2026).

## Loads, returns & exceptions
14. **Adjustment below reserved stock is allowed.** If an adjustment drops physical stock
    below what is reserved for that item + MRP, the system automatically reduces the
    newest reserved orders (not yet loaded) until reservations fit, and notifies the rep
    who took the order and the Admins of the reductions.
15. **Each load records vehicle number and driver name** (typed when the load is
    created; printed on the load sheet and invoices).
16. **Returns are simple: returned goods are always bad** (product owner, Dec 2026). The
    Receiving Agent handles them in one step, with no admin sign-off: find the store's invoice
    on the Returns page (they have no Invoices screen), **type how many units of each item came
    back** — returns are never scanned — up to what was invoiced less earlier returns, and
    confirm. Returned goods are **written off** — nothing goes back to stock — and a
    numbered **Return invoice** (R24) is created at once at the invoice rates. The agent prints
    it and hands it to the **Admin, who pays** the store in cash (outside the system). Only the
    Admin and Super Admin see the list of Return invoices; the agent can open just the one they
    took, on the day they took it — whoever takes the goods doesn't control the payout. A return lowers the sales rep's figures in
    the commission report in the month of the return (R38a).
17. **One invoice per order**, generated by the rep from the confirmed Delivery Note (R3).

## Units, cost & pricing
18. **Whole units only, with two item units.** Stock, orders, loads and invoices are counted in
    whole units of the item's **packaging** (e.g. BOX) — what is received, labelled and scanned.
    Each item also has its **unit**, what one packaging holds (e.g. 60 PAK). Screens, documents
    and reports show both side by side as **Packaging** and **Unit**; labels show the unit only.
    Quantities are headed **Qty**. Both are picked from dropdowns of the units in use plus common
    ones (unit = a count plus a unit, PAK by default for a new item); there is no free-text
    "Other". No loose sales or unit conversion. Every label of a batch carries the batch barcode
    (R29a). (Product owner, Dec 2026.)
18a. **A product is packaging + item name + unit + MRP** (product owner, Dec 2026). On Receive
    the agent picks a product — the list shows each item at each MRP, e.g. "Gulkand pkt · 60 PAK ·
    ₹50" — and its MRP is fixed, not typed. A new MRP, or a new item, is entered with **+** (new
    item: name, packaging, unit, MRP). The same name with another packaging or unit is a separate
    item; the same name, packaging and unit at a new MRP becomes a new product of that item; the
    exact same product is refused ("choose it from the list"). Names are compared ignoring capitals.
19. **Purchase cost is not recorded** (product owner, Dec 2026): it is handled outside this
    system. Receive doesn't ask for it, no screen shows it, and there are no stock-value or
    margin reports. Costs entered before this change were cleared (migration 016).
20. **Rates live at item + MRP level** — one R1/R2/R3 per item + MRP, never per batch (same
    item + MRP = same product, R7). Approved new stock of an item + MRP that already has
    rates inherits them and is orderable at once; the Super Admin can change the rates while
    approving the receipt. A new MRP is not orderable until it has
    rates.
20a. **Rate order: R1 ≥ R2 ≥ R3**. Enforced by the database,
    receipt approval and the CSV import. The 42 imported old-system rates that broke
    it were sorted high-to-low on 31 Oct 2026; each change is in the activity log.
21. **Price locked at order time.** Each order line stores the rate at submission; the
    invoice uses that locked rate even if rates change before loading.

## Order ageing & invoice numbers
22. **Stale orders:** reserved orders not loaded within 7 days are flagged (stale-orders
    report, for Admins). Nothing is released automatically: they stay reserved until loaded.
23. **Invoice numbers:** prefix + financial year + gap-free sequence, restarting every
    1 April, e.g. `VA/2026-27/00001`.

24. **Returns are return invoices with their own series** — prefix + `RET` + financial year +
    gap-free sequence, e.g. `VA/RET/2026-27/00001`, numbered in the FY of the return. Each
    references its original invoice and is priced at that invoice's locked rate. The original
    invoice is never edited. (Returns made before Dec 2026 keep their `CN` numbers.)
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
    (item + MRP + expiry + receipt) and prints a label for each unit.
29a. **All labels of a batch carry the batch barcode** (product owner, Dec 2026, replacing
    per-unit codes). A batch of 40 units prints 40 identical labels — item, MRP, expiry,
    packaging and item pack, and the batch barcode (e.g. **1000123**) — with no "7 of 40"
    counter. Units of the same item + MRP + expiry joining from a later part of the same
    truck get the same barcode. **One scan is one unit, and every read counts**: loading
    takes one more of that batch's units off the shelf per scan, up to what is planned (returns
    are typed in, not scanned, R16). The system still
    tracks each unit internally (in the warehouse, on a truck, delivered, written off).
    **Old labels** printed with per-unit codes (e.g. 1000123-07) are refused when loading; the Super Admin scans them under **Dashboard › Write off old stock**,
    and each scan writes that one unit off.
30. **Expiry (month/year) is mandatory** for every batch, picked from a list of this month
    up to 24 months ahead: food products don't keep longer, so a later month is refused as a
    typing mistake (opening stock loaded at go-live is exempt).

## Expiry, alerts & stock counts
31. **Expired batches become unsellable automatically** — removed from available stock,
    refused at loading scan. The Super Admin's **dashboard** has the near-expiry list:
    batches expiring within the near-expiry setting (or a chosen number of days), soonest
    first, with already-expired batches at the top for write-off. There is no separate
    Near expiry tab. Other users see a read-only near-expiry list on their dashboard.
    If expiry pushes reservations above sellable stock, rule 14 applies (newest unloaded
    orders are reduced).
32. **Alerts:** near-expiry (default 60 days), low stock (optional minimum per item),
    stale orders (7 days).
33. **No stock-take mode in v1**, and no manual adjustments (rule 9).

## Orders & loading
34. **No discounts or schemes** — stores pay their R1/R2/R3 rate only.
35. **No minimum order value.**
36. **Loading controls:** wrong item/MRP or over-scan is refused; a Delivery Note can't be
    confirmed until every line is scanned or reduced to what was scanned; invoices are
    locked once generated.
36a. **Delivery Note** (per order, generated by the rep): for each item + MRP, the barcodes
    to load, oldest expiry first. Its format stays the same once loading starts and after
    it (product owner, Dec 2026): no ticks, loaded counts or swap notes. The barcodes listed
    are those loaded plus those still to load; swaps are recorded (R7) and shown on the
    loading screen.
37. **Returns with unknown/missing barcode:** counted against the invoice by item + MRP,
    with no batch, and written off like every returned unit.

## Reports & access
38. **Reports in v1:** fixed set of stock, order, sales and rep reports, each exportable
    to CSV/Excel, for **Admins and Super Admins only** (product owner, Dec 2026); Sales
    Reps, Receiving Agents and Delivery Agents have no Reports screen. Configurable report
    builder deferred.
38a. **Commission report (Super Admin only):** for any period, each rep's items with boxes
    ordered, invoiced and returned, and net boxes and value. Commission itself is
    calculated outside the system.
39. **Login:** everyone, Sales Reps included, logs in with username + password. No SMS
    OTP (dropped by the product owner, Nov 2026). Leavers are deactivated, never deleted.
40. **Online only.** Reps need mobile signal; no offline drafts.
41. **Admins and Sales Reps add stores** (product owner, Dec 2026). A rep can add a new store,
    with a new district and/or area for it if they aren't listed. A rep's new store pays **R1**
    (the full rate); only an Admin can change its tier, edit or archive it, or rename and
    retire districts and areas.
41a. **Archiving a store** (Admin, from the store's Edit form): reason *Store closed*, *Not
    ordering* or *Other* (with a note). Once archived, nobody sees the store in any view —
    store lists, order screens, orders, invoices, returns, dispatch or reports (report
    totals then leave out its history). Not allowed while it has orders waiting for a truck
    or returns waiting to be received; its unsubmitted drafts are cancelled. Nothing is
    deleted. A store archived by mistake can be restored by a Super Admin on request (no
    screen offers it).

## Technical decisions
- **Devices:** Sales Reps use phone browsers (the web app has a phone layout; the
  native Android app is Milestone 3); Warehouse uses a PC/tablet with a USB or
  Bluetooth barcode scanner (keyboard-style input); admins use desktop Chrome.
- **Hosting:** DigitalOcean Bangalore (BLR1): 2 app servers behind a load balancer,
  one managed PostgreSQL node (no standby) with daily backups + point-in-time restore,
  and a second backup copy in Spaces, also in Bangalore (data stays in India).
  App updates roll out one server at a time with no downtime; database maintenance runs
  in a weekly off-hours window and causes a brief interruption.
- **Data migration:** old data arrives as Excel/CSV exports (customers/districts,
  items/manufacturers, rates, opening stock by batch). There is no Import screen in the
  app (product owner, Dec 2026): the one-time load is done by the technical team at go-live.
- **Printing:** A4 PDF invoices and load sheets; barcode labels printed on the label
  printer when stock is received.
- **Stack:** React + TypeScript (frontend), Node + TypeScript (backend), PostgreSQL.

## Open questions
None currently.
