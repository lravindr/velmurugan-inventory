import { useState, type FormEvent } from 'react';
import { api, fmtDate, fmtDateTime, money, num, qs, useLoad, pack, packaging } from '../api';
import { Empty, ErrorBox, GroupSelect, Loading, Modal, NumberInput, Section, useAction, useAuth, useCan } from '../components';
import { ItemForm, Manufacturers, SetGroup } from './Items';

export function Stock() {
  // One Inventory tab, shown per persona. A Sales Rep sees only what they can order now (free units of active items),
  // without the stock-keeping detail. An Admin / Super Admin also keeps the products here: group, min stock, edit,
  // tick-to-group and the manufacturers list.
  const { me } = useAuth();
  const can = useCan();
  const repView = me.user.role === 'SALES_REP';
  const grouping = !repView && can('items.group');
  const editable = !repView && can('items.manage');
  // R1/R2/R3 are set only on Approvals (when goods arrive); Inventory shows them to the Admin and Super Admin.
  // A Sales Rep sees them too: R1/R2/R3 is what they quote to the store; the MRP is the store's selling price.
  const showRates = repView || can('rates.view');
  const [ungrouped, setUngrouped] = useState(false);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [editing, setEditing] = useState<any>(null);
  const [showMfs, setShowMfs] = useState(false);
  const [manufacturerId, setManufacturerId] = useState('');
  const [group, setGroup] = useState('');
  const [q, setQ] = useState('');
  const [inStock, setInStock] = useState(true);
  const [skuId, setSkuId] = useState<number | null>(null);
  const [ledgerBatchId, setLedgerBatchId] = useState<number | null>(null);
  const [barcode, setBarcode] = useState('');
  const lookup = useAction();

  const { data: manufacturers } = useLoad(() => api('/manufacturers'), []);
  const { data: stock, loading, error, reload } = useLoad(
    () => api(`/stock${qs({ manufacturer_id: manufacturerId, item_group: ungrouped ? '' : group, q, in_stock: inStock, ungrouped })}`),
    [manufacturerId, group, q, inStock, ungrouped]);
  const reloadAll = () => { reload(); setPicked(new Set()); };
  // Groups belong to items, so ticking any MRP of an item ticks the item.
  const itemIds: number[] = [...new Set<number>((stock ?? []).map((s: any) => s.item_id))];
  const allPicked = itemIds.length > 0 && itemIds.every((id) => picked.has(id));
  const toggle = (id: number) => setPicked((p) => { const n = new Set(p); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const stop = (e: any) => e.stopPropagation();

  const findBarcode = async (e: FormEvent) => {
    e.preventDefault();
    const b = await lookup.run(() => api(`/batches/lookup${qs({ barcode })}`));
    if (b) { setLedgerBatchId(b.id); setBarcode(''); }
  };

  return (
    <>
      <Section title="Inventory · by product (item + MRP)" actions={
        <div className="row">
          {grouping && <button type="button" className="small secondary" onClick={() => setShowMfs(true)}>Manufacturers</button>}
          <form onSubmit={findBarcode} className="row">
            <input placeholder="Scan / type barcode" value={barcode} onChange={(e) => setBarcode(e.target.value)} />
            <button type="submit" disabled={!barcode}>Find</button>
          </form>
        </div>}>
        <ErrorBox error={lookup.error} />
        <div className="toolbar">
          <select value={manufacturerId} onChange={(e) => setManufacturerId(e.target.value)}>
            <option value="">All manufacturers</option>
            {manufacturers?.map((m: any) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
          {!ungrouped && <GroupSelect manufacturerId={manufacturerId} value={group} onChange={setGroup} />}
          <input placeholder="Search item" value={q} onChange={(e) => setQ(e.target.value)} />
          {!repView && <label className="row"><input type="checkbox" checked={inStock} onChange={(e) => setInStock(e.target.checked)} /> Only with stock</label>}
          {grouping && <label className="row"><input type="checkbox" checked={ungrouped} onChange={(e) => { setUngrouped(e.target.checked); setPicked(new Set()); }} /> Ungrouped only</label>}
          <span className="grow" />
          <span className="muted">{repView ? "Items you can order now. Quote R1, R2 or R3 by the store's tier; MRP is the store's selling price." : 'Available = Physical − Reserved. Physical leaves out expired units and units waiting for price approval.'}</span>
        </div>
        {grouping && <SetGroup ids={[...picked]} manufacturerId={manufacturerId ? Number(manufacturerId) : null} onDone={reloadAll} />}
        <Loading loading={loading && !stock} error={error} />
        {stock && (stock.length === 0 ? <Empty /> : (
          <div className="table-wrap">
            <table className="grid">
              <thead><tr>
                {grouping && <th><input type="checkbox" checked={allPicked} aria-label="Select all"
                  onChange={() => setPicked(allPicked ? new Set() : new Set(itemIds))} /></th>}
                <th>Company</th><th>Group</th><th>Item</th><th>Packaging</th><th>Unit</th><th className="n">MRP</th>
                {showRates ? <><th className="n">R1</th><th className="n">R2</th><th className="n">R3</th></> : !repView && <th>Rates</th>}
                {!repView && <><th className="n">Physical</th><th className="n">Reserved</th></>}<th className="n">Available</th>
                {!repView && <th className="n" title="Received and labelled, waiting for the Super Admin to approve the prices">Waiting approval</th>}
                {!repView && <th className="n">Expired</th>}
                {!repView && <th className="n">Min stock</th>}
                {editable && <th />}
              </tr></thead>
              <tbody>
                {stock.map((s: any) => (
                  <tr key={s.sku_id} className={repView ? '' : 'click' + (s.low_stock ? ' pending' : '') + (picked.has(s.item_id) ? ' ok' : '')
                    + (s.active && s.manufacturer_active ? '' : ' inactive')} onClick={() => !repView && setSkuId(s.sku_id)}>
                    {grouping && <td onClick={stop}><input type="checkbox" checked={picked.has(s.item_id)} onChange={() => toggle(s.item_id)} aria-label={`Select ${s.item}`} /></td>}
                    <td>{s.manufacturer}</td><td>{s.item_group}</td><td>{s.item}</td><td>{packaging(s)}</td><td>{pack(s)}</td><td className="n">{num(s.mrp)}</td>
                    {showRates
                      ? s.rated ? <><td className="n">{money(s.r1)}</td><td className="n">{money(s.r2)}</td><td className="n">{money(s.r3)}</td></>
                        : <td colSpan={3}><span className="tag warn">set on Approvals</span></td>
                      : !repView && <td>{s.rated ? <span className="tag ok">set</span> : <span className="tag warn">not set</span>}</td>}
                    {!repView && <>
                    <td className="n">{num(s.physical_qty)}</td><td className="n">{num(s.reserved_qty)}</td></>}
                    <td className="n"><b>{num(s.available_qty)}</b>{!repView && s.low_stock && <span className="tag warn" style={{ marginLeft: 4 }}>low</span>}</td>
                    {!repView && <td className="n">{s.pending_qty ? <span className="tag warn">{num(s.pending_qty)}</span> : ''}</td>}
                    {!repView && <td className="n">{s.expired_qty ? num(s.expired_qty) : ''}</td>}
                    {!repView && <td className="n">{s.min_stock ?? ''}</td>}
                    {editable && <td onClick={stop}><button className="small secondary"
                      onClick={() => setEditing({ id: s.item_id, manufacturer_id: s.manufacturer_id, name: s.item, unit: s.unit, content: s.content,
                        item_group: s.item_group ?? '', min_stock: s.min_stock, active: s.active })}>Edit</button></td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      </Section>
      {editing && <ItemForm item={editing} manufacturers={[{ id: editing.manufacturer_id, name: stock?.find((x: any) => x.item_id === editing.id)?.manufacturer }]}
        onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reloadAll(); }} />}
      {showMfs && <Manufacturers onClose={() => setShowMfs(false)} onChanged={reloadAll} />}
      {skuId && <SkuBatches skuId={skuId} onClose={() => setSkuId(null)} onLedger={setLedgerBatchId} />}
      {ledgerBatchId && <BatchLedger batchId={ledgerBatchId} onClose={() => setLedgerBatchId(null)} />}
    </>
  );
}

function SkuBatches({ skuId, onClose, onLedger }: { skuId: number; onClose: () => void; onLedger: (id: number) => void }) {
  const can = useCan();
  const { data, loading, error, reload } = useLoad(() => api(`/stock/skus/${skuId}`), [skuId]);
  return (
    <Modal wide title={data ? `${data.manufacturer} · ${data.item} · MRP ${num(data.mrp)}` : 'Batches'} onClose={onClose}>
      <Loading loading={loading} error={error} />
      {data && (
        <>
          <div className="row" style={{ marginBottom: 10 }}>
            <span>Physical <b>{num(data.physical_qty)}</b></span>·<span>Reserved <b>{num(data.reserved_qty)}</b></span>·
            <span>Available <b>{num(data.available_qty)}</b></span>·<span>Expired <b>{num(data.expired_qty)}</b></span>
          </div>
          <div className="table-wrap">
            <table className="grid">
              <thead><tr>
                <th>Barcode</th><th>Expiry</th><th>Receipt</th><th>Date</th><th>Vehicle</th>
                <th className="n">Received</th><th className="n">Sellable</th>
                <th />
              </tr></thead>
              <tbody>
                {data.batches.map((b: any) => (
                  <tr key={b.id} className={b.expired ? 'pending' : b.sellable_qty > 0 ? 'ok' : 'inactive'}>
                    <td>{b.barcode}</td><td>{b.expiry} {b.expired && <span className="tag bad">expired</span>}</td>
                    <td>{b.receipt_no}</td><td>{fmtDate(b.receipt_date)}</td><td>{b.vehicle_no}</td>
                    <td className="n">{num(b.received_qty)}</td><td className="n">{num(b.sellable_qty)}</td>
                    <td><button className="small secondary" onClick={() => onLedger(b.id)}>Ledger</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Modal>
  );
}

const REASON_LABEL: Record<string, string> = {
  RECEIPT: 'Received', OPENING: 'Opening stock', LOAD_OUT: 'Loaded and invoiced', RETURN_GOOD: 'Returned (good)',
  RETURN_INSPECTION: 'Returned (inspection)', ADJUSTMENT: 'Adjustment', WRITE_OFF: 'Written off', RESTORE: 'Restored',
};

export function BatchLedger({ batchId, onClose }: { batchId: number; onClose: () => void }) {
  const { data, loading, error } = useLoad(() => api(`/batches/${batchId}/ledger`), [batchId]);
  const b = data?.batch;
  return (
    <Modal wide title={b ? `Ledger · ${b.barcode} · ${b.item} · MRP ${num(b.mrp)} · exp ${b.expiry}` : 'Ledger'} onClose={onClose}>
      <Loading loading={loading} error={error} />
      {data && (
        <>
          <p className="muted" style={{ marginTop: 0 }}>{b.manufacturer} · {b.receipt_no} · vehicle {b.vehicle_no} · sellable now <b>{num(b.sellable_qty)}</b>
            {b.inspection_qty > 0 && <> · inspection <b>{num(b.inspection_qty)}</b></>}{b.expired && <> · <span className="tag bad">expired</span></>}</p>
          <div className="table-wrap">
            <table className="grid">
              <thead><tr><th>When</th><th>Movement</th><th>Bucket</th><th className="n">Change</th><th className="n">Sellable after</th><th>Note</th><th>By</th></tr></thead>
              <tbody>
                {data.entries.map((e: any) => (
                  <tr key={e.id}>
                    <td>{fmtDateTime(e.created_at)}</td><td>{REASON_LABEL[e.reason] ?? e.reason}</td>
                    <td>{e.bucket === 'SELLABLE' ? 'Sellable' : 'Inspection'}</td>
                    <td className="n" style={{ color: e.qty_change < 0 ? '#c62828' : '#2e7d32' }}>{e.qty_change > 0 ? '+' : ''}{num(e.qty_change)}</td>
                    <td className="n">{e.bucket === 'SELLABLE' ? num(e.sellable_after) : ''}</td><td>{e.note}</td><td>{e.user_name}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Modal>
  );
}
