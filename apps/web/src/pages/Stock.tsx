import { useState, type FormEvent } from 'react';
import { api, fmtDate, fmtDateTime, money, num, qs, useLoad, pack, packaging } from '../api';
import { Empty, ErrorBox, GroupSelect, Loading, Modal, NumberInput, Section, useAction, useAuth, useCan } from '../components';

export function Stock() {
  // A Sales Rep sees only what they can order now (free boxes of active items), without the stock-keeping detail.
  const { me } = useAuth();
  const repView = me.user.role === 'SALES_REP';
  const [manufacturerId, setManufacturerId] = useState('');
  const [group, setGroup] = useState('');
  const [q, setQ] = useState('');
  const [inStock, setInStock] = useState(true);
  const [skuId, setSkuId] = useState<number | null>(null);
  const [ledgerBatchId, setLedgerBatchId] = useState<number | null>(null);
  const [barcode, setBarcode] = useState('');
  const lookup = useAction();

  const { data: manufacturers } = useLoad(() => api('/manufacturers'), []);
  const { data: stock, loading, error } = useLoad(
    () => api(`/stock${qs({ manufacturer_id: manufacturerId, item_group: group, q, in_stock: inStock })}`), [manufacturerId, group, q, inStock]);

  const findBarcode = async (e: FormEvent) => {
    e.preventDefault();
    const b = await lookup.run(() => api(`/batches/lookup${qs({ barcode })}`));
    if (b) { setLedgerBatchId(b.id); setBarcode(''); }
  };

  return (
    <>
      <Section title="Stock by item and MRP" actions={
        <form onSubmit={findBarcode} className="row">
          <input placeholder="Scan / type barcode" value={barcode} onChange={(e) => setBarcode(e.target.value)} />
          <button type="submit" disabled={!barcode}>Find</button>
        </form>}>
        <ErrorBox error={lookup.error} />
        <div className="toolbar">
          <select value={manufacturerId} onChange={(e) => setManufacturerId(e.target.value)}>
            <option value="">All manufacturers</option>
            {manufacturers?.map((m: any) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
          <GroupSelect manufacturerId={manufacturerId} value={group} onChange={setGroup} />
          <input placeholder="Search item" value={q} onChange={(e) => setQ(e.target.value)} />
          {!repView && <label className="row"><input type="checkbox" checked={inStock} onChange={(e) => setInStock(e.target.checked)} /> Only with stock</label>}
          <span className="grow" />
          <span className="muted">{repView ? 'Items you can order now: units free to reserve.' : 'Available = Physical − Reserved. Physical leaves out expired units and units waiting for price approval.'}</span>
        </div>
        <Loading loading={loading && !stock} error={error} />
        {stock && (stock.length === 0 ? <Empty /> : (
          <div className="table-wrap">
            <table className="grid">
              <thead><tr>
                <th>Company</th><th>Group</th><th>Item</th><th>Unit</th><th className="n">MRP</th>
                {!repView && <><th>Rates</th><th className="n">Physical</th><th className="n">Reserved</th></>}<th className="n">Available</th>
                {!repView && <th className="n" title="Received and labelled, waiting for the Super Admin to approve the prices">Waiting approval</th>}
                {!repView && <th className="n">Expired</th>}
              </tr></thead>
              <tbody>
                {stock.map((s: any) => (
                  <tr key={s.sku_id} className={repView ? '' : 'click' + (s.low_stock ? ' pending' : '')} onClick={() => !repView && setSkuId(s.sku_id)}>
                    <td>{s.manufacturer}</td><td>{s.item_group}</td><td>{s.item}</td><td>{packaging(s)}</td><td>{pack(s)}</td><td className="n">{num(s.mrp)}</td>
                    {!repView && <><td>{s.rated ? <span className="tag ok">set</span> : <span className="tag warn">not set</span>}</td>
                    <td className="n">{num(s.physical_qty)}</td><td className="n">{num(s.reserved_qty)}</td></>}
                    <td className="n"><b>{num(s.available_qty)}</b>{!repView && s.low_stock && <span className="tag warn" style={{ marginLeft: 4 }}>low</span>}</td>
                    {!repView && <td className="n">{s.pending_qty ? <span className="tag warn">{num(s.pending_qty)}</span> : ''}</td>}
                    {!repView && <td className="n">{s.expired_qty ? num(s.expired_qty) : ''}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      </Section>
      {skuId && <SkuBatches skuId={skuId} onClose={() => setSkuId(null)} onLedger={setLedgerBatchId} />}
      {ledgerBatchId && <BatchLedger batchId={ledgerBatchId} onClose={() => setLedgerBatchId(null)} />}
    </>
  );
}

function SkuBatches({ skuId, onClose, onLedger }: { skuId: number; onClose: () => void; onLedger: (id: number) => void }) {
  const can = useCan();
  const { data, loading, error, reload } = useLoad(() => api(`/stock/skus/${skuId}`), [skuId]);
  const [editCost, setEditCost] = useState<any>(null);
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
                {can('cost.view') && <th className="n">Cost/unit</th>}<th />
              </tr></thead>
              <tbody>
                {data.batches.map((b: any) => (
                  <tr key={b.id} className={b.expired ? 'pending' : b.sellable_qty > 0 ? 'ok' : 'inactive'}>
                    <td>{b.barcode}</td><td>{b.expiry} {b.expired && <span className="tag bad">expired</span>}</td>
                    <td>{b.receipt_no}</td><td>{fmtDate(b.receipt_date)}</td><td>{b.vehicle_no}</td>
                    <td className="n">{num(b.received_qty)}</td><td className="n">{num(b.sellable_qty)}</td>
                    {can('cost.view') && <td className="n">
                      {b.cost_per_box === null ? <span className="tag warn">none</span> : money(b.cost_per_box)}{' '}
                      <button className="small secondary" onClick={() => setEditCost(b)}>Edit</button>
                    </td>}
                    <td><button className="small secondary" onClick={() => onLedger(b.id)}>Ledger</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {editCost && <EditCost batch={editCost} onClose={() => setEditCost(null)} onSaved={() => { setEditCost(null); reload(); }} />}
    </Modal>
  );
}

function EditCost({ batch, onClose, onSaved }: { batch: any; onClose: () => void; onSaved: () => void }) {
  const [cost, setCost] = useState(batch.cost_per_box ?? '');
  const { busy, error, run } = useAction();
  const save = async () => {
    const ok = await run(() => api(`/batches/${batch.id}/cost`, { method: 'PUT', body: { cost_per_box: Number(cost) } }));
    if (ok) onSaved();
  };
  return (
    <Modal title={`Cost per unit · batch ${batch.barcode}`} onClose={onClose}
      actions={<><button className="secondary" onClick={onClose}>Cancel</button><button disabled={busy || cost === ''} onClick={save}>Save</button></>}>
      <ErrorBox error={error} />
      <div className="form"><label>Cost per unit (₹)</label>
        <NumberInput className="" decimals={2} value={String(cost)} onChange={setCost} autoFocus /></div>
    </Modal>
  );
}

const REASON_LABEL: Record<string, string> = {
  RECEIPT: 'Received', OPENING: 'Opening stock', LOAD_OUT: 'Loaded on truck', RETURN_GOOD: 'Returned (good)',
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
