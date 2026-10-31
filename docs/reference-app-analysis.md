# Reference App Analysis — "VelMurugan Agency" ERP

Source: `~/Downloads/Screen Recording 2026-10-24 at 11.45.32 AM.mov` (~70 min Google Meet
recording, 24 Oct 2026; app demo runs ~0:10 → ~65:00). Audio narration was not transcribed.

## What it is

A distribution-agency ERP for **Velmurugan Agencies** ("A Distribution So Desirable"),
Kadathur, Dharmapuri, Tamil Nadu. Wholesale distributor of confectionery/snacks
(brands like HARSH, ZUDIO, CINTU, LULU, OK BIRANI, CHATRUM, HOPPIN, NEO…) to retail shops
across Tamil Nadu districts, using sales reps who take orders and delivery staff.

- **Tech**: Qt desktop app (Windows), MDI layout (child windows inside one main window).
- **DB**: PostgreSQL (views like `stock_view`, `sale_items_view`; functions like
  `verify_order_stocks()`, `rep_orders(month_start_date(...), month_end_date(...))`).
- **Look**: black section headers with gold text, yellow buttons in a black bottom bar,
  dense grids; row colours: green = completed/billed/rate-updated, gold = pending/flagged,
  blue = selected, orange = selected in admin/report screens.
- **Chrome**: menu `1 Operations | 2 Reports | 3 Masters | 4 Windows | Exit`, icon toolbar
  (₹, edit, truck, box, cart, package, users, settings, green sheet, refresh, red X close).
- Splash/idle screen shows the company logo.

## Core workflow

```
Purchase (vehicle unload, barcoded batches) → Rate Update (set R1/R2/R3)
   → Sales Order (rep takes order per customer) → Invoice (order → sale bill)
   → Delivery (delivery note, barcode scan) → Returns
```

Pricing: every item batch has **MRP** plus three rate tiers **R1/R2/R3**; each customer is
assigned a **Rate tier (1/2/3)** which picks the price on orders/sales.

## Screens

### 1. Rate Update  (Operations)
Three panes: **Purchases** (Company, Vehicle no., User — e.g. NEO / TG07W5177 / Shanmugam)
→ **Purchase Items** (ItemName, Barcode, MRP, RcdQty, Unit, Content) → **Rates** panel
(Company, ItemName, Unit "BOX (8 CAN)", MRP, Stock, In.Qty, editable R1/R2/R3).
Date picker filter. Buttons: Report, Barcode (print labels), Clear Rate Flag, Rate Update, Close.
Rows turn green once rates are updated, gold when pending.

### 2. Orders  (Operations)
Filters: District, Area (drop-downs), refresh.
- Left **orders list**: Date, Value, Place, Customer, Mobile, User (sales rep), District.
- Right **Order Items**: Company, ItemName, Pack, MRP, Qty, Rate, Amount, **2BILL** (qty still to bill).
- Buttons: Invoice (convert order → sale), Search, New Order, Delete Order, New Item, Delete Item, Close.
- **New Item flow** (touch-friendly):
  1. *Group/Item Selection* popup — grid of big buttons: first manufacturers, then that
     manufacturer's items (gold = has stock / featured). "Back" button.
  2. *Qty/MRP Dialog* — company, unit "BOX (12 JAR)", item name; table of available
     **MRP / Stock / Rate** batches; enter Qty → Amt computed; Save/Cancel.
- Error seen: "Error in creating Sales record" when invoicing (stock/validation failure).

### 3. Sales  (Operations)
Filters: District, Area, Date (checkbox + picker), Search; **Print Bill**, refresh.
- Left **sales list**: SlNo, BillAmt, Customer, Place, User, District, Mobile, Time, #ID.
  Green = delivered.
- Right **Sale Items**: Company, ItemName, Pack, MRP, Qty, Rate, Amount, **Dely** (delivered qty).
- Bottom-right **barcode/batch** grid for selected item: MRP, Barcode, Expiry (MM/YY), Qty, Dely.
- Side buttons: **Return**, **Change BC** (change barcode/batch), **Delivery**.
- Buttons: New Sale, Delete Sale, New Item, Delete Item, Print Dely Note, Close.

### 4. Sales Returns  (window titled "MainWindow")
Grid: RetID, Date, BillDate, SlNo, Customer, Place, District, Company, ItemName, Pack,
BarCode, MRP, Qty, Rate, Amount, SaleID. Filters District/Area/Date/Search. Report, Delete, Close.

### 5. Item Master  (Masters)
Filter: Manufacturer drop-down (or All), search box, ✓Pending, **Ord/Sales** toggle.
- Items grid: Manufact., ItemName, D.Unit (BOX/BAG), Content ("12 JAR", "140 P.C"), Group, #ID.
- **MRP/Stock/Rates** grid per item: MRP, Phy.Stock, Ord.Stock, Rate1, Rate2, Rate3
  (one row per MRP variant).
- **Barcodes Available** grid: item expiry, Date, Vehicle, Barcode, Rct.Qty, Stock,
  pur_user (bay/location: Bay1, Bay2…), rate_entry flag, RateUpdated.
- Buttons: Stock (report), Sales (report), Search, Group, New Item, Delete Item, Close.
- Reports opened from here as PDFs (Stock List, Product Sales, Item Orders and Sales).

### 6. Customers  (Masters)
Left **Districts** list (all TN districts; New Dist., Del Dist).
Right **Customers**: Name, Address, Place, PIN, Mobile, GSTIN, Distance (NEAR/FAR).
*New Customer* dialog: District, NEAR/FAR, Name, Address, Place, PIN, **Rate (1/2/3)**, Mobile, GSTIN.
Search by Name; Report; New; Delete.

### 7. Admin  (Masters)
- **System Users**: UserFullName (role label), UserName, permission flags
  **Admin, Sales, Purchase, SalesOrder, Delivery, Inward**.
  Roles seen: Management/SuperAdmin, Office/admin, Unload, ULDely, Delivery (×4), SalesRep (×4).
- **Configuration** key/value: Name, Address1/2, Place, PIN, GSTIN, Contact, Greetings1,
  LastDate, LastDayID, BarcodePrinter (LP46TRIO), DelyBCReplace.

### 8. Define Reports  (Reports) — generic SQL report builder
- **Reports** grid: RepName, Size (A4/A5/A6), P/L (portrait/landscape), Margin, RowHeight,
  OutputFile, Title, SubTitle, Tables (view/function), Filter (SQL WHERE), GroupBy, Order.
- **Report Columns**: DBField (SQL expression), Heading, Width, Align (L/C/R),
  Format (decimals; -1 text, -9 date), Summary (sum Yes/No).
- Dialogs: *Report Edit* (Name, File, Size, P/L, Margin, Col.Ht, Grp.Tot, GrndTot, Title,
  SubTit, Tables, Filter, Group, Order) and *Report Column Edit*.
- **Generate Report** → PDF with company logo header, title, grouped table, timestamp.
- Defined reports: ItemList/PriceList, StockList, OrderReport, DeliveryNote, SaleBill
  (Quotation), PendingOrders, PurchaseList (Unloading), ItemOrderSales, CustomerOrderSales,
  CustomerList, OrderStockCheck ("Less Stock for Billing"), RepOrders, RepItemOrders,
  RepBulkOrders, SaleReturns, CustomerSales, ProductSales.

### Sales-rep reporting (no commission feature seen)
No commission/incentive screen, field or rate exists in the visible UI (Admin users have
only permission flags). Three rep reports exist:
- **RepOrders** — `rep_orders(month_start, month_end)`: Sales Rep, Date, Bill, Customer,
  Place, Cnt (distinct item groups per bill).
- **RepItemOrders** ("Rep-wise Order Items") — `rep_item_orders(month_start, month_end)`:
  Rep, Company, ItemGroup, **Near** order value, **Far** order value, Qty; subtotals per
  company and grand totals (27-page PDF). Near/Far follows the customer's Distance field.
- **RepBulkOrders** — `sales, item_group_sales(sale_id), customers`.
The month-wise rep value split by Near/Far looks like the input to an incentive
calculation done outside the app — confirm with the client.

## Inferred data model

| Entity | Key fields |
|---|---|
| district / area | name |
| customer | name, address, place, pin, mobile, gstin, district, area, distance (NEAR/FAR), rate_tier |
| manufacturer | name |
| item | manufacturer, name, d_unit (BOX/BAG), content ("12 JAR"), group |
| item_batch (barcode) | item, barcode, mrp, expiry, purchase, rcd_qty, stock, bay, rate1/2/3, rate_updated |
| purchase | date, company, vehicle, user |
| purchase_item | purchase, item, barcode, mrp, rcd_qty |
| sale_order / order_item | date, customer, user(rep), value / item, mrp, qty, rate, amount, to_bill |
| sale / sale_item | sl_no, date, customer, user, amount / item, mrp, qty, rate, amount, delivered |
| sale_item_barcode | sale_item, barcode, qty, delivered |
| sale_return | date, sale, item, barcode, qty, rate, amount |
| user | full_name, username, flags: admin, sales, purchase, sales_order, delivery, inward |
| config | key, value |
| report / report_column | as described above |

## Not visible in the recording
Menu contents (never opened), purchase/inward entry screen, delivery-staff mobile/scanner
flow, login screen, bill print layout, GST/tax handling, payments/outstanding/ledger.
