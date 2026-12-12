import { useState } from 'react';
import { api, fmtDate, fmtDateTime, money, num, qs, useLoad } from '../api';
import { Empty, ErrorBox, Loading, Modal, NumberInput, Section, useAction, useAuth, useCan } from '../components';

const STATUS_TAG: Record<string, string> = { PENDING: 'warn', APPROVED: 'ok', REJECTED: 'bad', WITHDRAWN: 'grey' };

/** Price approvals (R11a): Admins' proposed R1/R2/R3 changes, approved or rejected by a Super Admin. */
export function RateApprovals() {
  const can = useCan();
  return (
    <>
      {can('items.manage') && <ReceiptApprovals />}
      {can('rates.view') && <PriceApprovals />}
    </>
  );
}

function PriceApprovals() {
  const can = useCan();
  const { me } = useAuth();
  const [status, setStatus] = useState<'PENDING' | 'DECIDED'>('PENDING');
  const [rejecting, setRejecting] = useState<any>(null);
  const { data, loading, error, reload } = useLoad(() => api(`/rate-requests${qs({ status })}`), [status]);
  const action = useAction();
  const act = async (path: string) => { if (await action.run(() => api(path, { body: {} }))) reload(); };

  return (
    <Section title="Price approvals">
      <div className="toolbar">
        <label className="row"><input type="radio" checked={status === 'PENDING'} onChange={() => setStatus('PENDING')} /> Waiting for approval</label>
        <label className="row"><input type="radio" checked={status === 'DECIDED'} onChange={() => setStatus('DECIDED')} /> Decided</label>
        <span className="grow" />
        <span className="muted">{can('rates.manage')
          ? 'Approving applies the new rates at once; they affect only orders placed afterwards.'
          : 'Rates you propose on Rate Update wait here until a Super Admin approves them.'}</span>
      </div>
      <ErrorBox error={action.error} />
      <Loading loading={loading && !data} error={error} />
      {data && (data.length === 0 ? <Empty>{status === 'PENDING' ? 'Nothing waiting for approval' : 'No decided requests yet'}</Empty> : (
        <div className="table-wrap">
          <table className="grid">
            <thead><tr>
              <th>Proposed</th><th>By</th><th>Company</th><th>Group</th><th>Item</th><th className="n">MRP</th><th className="n">Available</th>
              <th className="n">Current R1 / R2 / R3</th><th className="n">Proposed R1 / R2 / R3</th>
              {status === 'DECIDED' ? <th>Decision</th> : <th />}
            </tr></thead>
            <tbody>
              {data.map((r: any) => {
                // Current rates moved on since the proposal (e.g. a Super Admin edited them): show what it was based on.
                const changed = r.status === 'PENDING' && (r.cur_r1 !== r.old_r1 || r.cur_r2 !== r.old_r2 || r.cur_r3 !== r.old_r3);
                return (
                  <tr key={r.id}>
                    <td>{fmtDateTime(r.requested_at)}</td><td>{r.requested_by}</td>
                    <td>{r.manufacturer}</td><td>{r.item_group}</td><td>{r.item} <span className="muted">{r.unit} ({r.content})</span></td>
                    <td className="n">{num(r.mrp)}</td><td className="n">{num(r.available_qty)}</td>
                    <td className="n">{rates(r.cur_r1, r.cur_r2, r.cur_r3)}
                      {changed && <div className="tag warn" title={`Proposed against ${rates(r.old_r1, r.old_r2, r.old_r3)}`}>changed since proposed</div>}</td>
                    <td className="n"><b>{rates(r.r1, r.r2, r.r3)}</b></td>
                    {status === 'DECIDED' ? (
                      <td><span className={'tag ' + STATUS_TAG[r.status]}>{r.status.toLowerCase()}</span>{' '}
                        {r.decided_by} · {fmtDateTime(r.decided_at)}{r.reject_reason && <div className="muted">{r.reject_reason}</div>}</td>
                    ) : (
                      <td className="row">
                        {can('rates.manage') && <>
                          <button className="small" disabled={action.busy} onClick={() => act(`/rate-requests/${r.id}/approve`)}>Approve</button>
                          <button className="small secondary" disabled={action.busy} onClick={() => setRejecting(r)}>Reject</button>
                        </>}
                        {!can('rates.manage') && r.requested_by_id === me.user.id &&
                          <button className="small secondary" disabled={action.busy} onClick={() => act(`/rate-requests/${r.id}/withdraw`)}>Withdraw</button>}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ))}
      {rejecting && <RejectForm r={rejecting} onClose={() => setRejecting(null)} onDone={() => { setRejecting(null); reload(); }} />}
    </Section>
  );
}

const rates = (r1: number | null, r2: number | null, r3: number | null) =>
  r1 === null ? 'not set' : `${money(r1)} / ${money(r2)} / ${money(r3)}`;

function RejectForm({ r, onClose, onDone }: { r: any; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const { busy, error, run } = useAction();
  const reject = async () => { if (await run(() => api(`/rate-requests/${r.id}/reject`, { body: { reason } }))) onDone(); };
  return (
    <Modal title={`Reject · ${r.item} · MRP ${num(r.mrp)}`} onClose={onClose}
      actions={<><button className="secondary" onClick={onClose}>Cancel</button><button disabled={busy || !reason.trim()} onClick={reject}>Reject</button></>}>
      <ErrorBox error={error} />
      <p style={{ marginTop: 0 }}>{r.requested_by} proposed <b>{rates(r.r1, r.r2, r.r3)}</b>. The reason is shown to them.</p>
      <div className="form">
        <label>Reason</label><input value={reason} onChange={(e) => setReason(e.target.value)} autoFocus placeholder="e.g. R1 too high for this MRP" />
      </div>
    </Modal>
  );
}

/** Receipts waiting for a Super Admin (R11b): check cost and rates, correct any new item, then approve. */
function ReceiptApprovals() {
  const [status, setStatus] = useState<'PENDING' | 'DECIDED'>('PENDING');
  const [open, setOpen] = useState<any>(null);
  const { data, loading, error, reload } = useLoad(() => api(`/receipt-requests${qs({ status })}`), [status]);
  return (
    <Section title="Receipts">
      <div className="toolbar">
        <label className="row"><input type="radio" checked={status === 'PENDING'} onChange={() => setStatus('PENDING')} /> Waiting for approval</label>
        <label className="row"><input type="radio" checked={status === 'DECIDED'} onChange={() => setStatus('DECIDED')} /> Decided</label>
        <span className="grow" />
        <span className="muted">Every receipt waits here. Nothing is in stock until you approve: then it gets its number and barcodes, and reps can order it.</span>
      </div>
      <Loading loading={loading && !data} error={error} />
      {data && (data.length === 0 ? <Empty>{status === 'PENDING' ? 'No receipts waiting' : 'No decided receipts yet'}</Empty> : (
        <div className="table-wrap">
          <table className="grid">
            <thead><tr><th>Entered</th><th>By</th><th>Manufacturer</th><th>Vehicle</th><th>New items</th><th className="n">Lines</th><th className="n">Boxes</th>
              {status === 'DECIDED' ? <th>Decision</th> : <th />}</tr></thead>
            <tbody>
              {data.map((r: any) => (
                <tr key={r.id}>
                  <td>{fmtDateTime(r.requested_at)}</td><td>{r.requested_by}</td><td>{r.manufacturer}</td><td>{r.payload.vehicle_no}</td>
                  <td>{r.new_manufacturer && <span className="tag warn">new company</span>} {r.payload.lines.filter((l: any) => l.new_item).map((l: any) => l.new_item.name).join(', ')}</td>
                  <td className="n">{r.payload.lines.length}</td>
                  <td className="n">{num(r.payload.lines.reduce((s: number, l: any) => s + l.qty, 0))}</td>
                  {status === 'DECIDED' ? (
                    <td><span className={'tag ' + STATUS_TAG[r.status]}>{r.status.toLowerCase()}</span>{' '}
                      {r.receipt_no && <b>{r.receipt_no} </b>}{r.decided_by} · {fmtDateTime(r.decided_at)}
                      {r.reject_reason && <div className="muted">{r.reject_reason}</div>}</td>
                  ) : <td><button className="small" onClick={() => setOpen(r)}>Review</button></td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
      {open && <ReviewReceipt r={open} onClose={() => setOpen(null)} onDone={() => { setOpen(null); reload(); }} />}
    </Section>
  );
}

function ReviewReceipt({ r, onClose, onDone }: { r: any; onClose: () => void; onDone: () => void }) {
  // A new manufacturer can be corrected, or mapped to one that already exists.
  const [mfrId, setMfrId] = useState<string>(r.manufacturer_id ? String(r.manufacturer_id) : '');
  const [mfrName, setMfrName] = useState<string>(r.payload.new_manufacturer?.name ?? '');
  const mfrs = useLoad(() => (r.new_manufacturer ? api('/manufacturers') : Promise.resolve([])), []);
  const groups = useLoad(() => (mfrId ? api(`/item-groups${qs({ manufacturer_id: mfrId })}`) : Promise.resolve([])), [mfrId]);
  // Per new-item line: either corrected details, or an existing item to use instead.
  const [fix, setFix] = useState<Record<number, { item_id: string; new_item: any }>>(() => Object.fromEntries(
    r.payload.lines.map((l: any, n: number) => [n, l.new_item ? { item_id: '', new_item: { ...l.new_item } } : null]).filter((x: any) => x[1])));
  // R1/R2/R3 for each line's item + MRP, starting from the current rates: change them here when the cost has moved.
  const str = (v: any) => (v === null || v === undefined ? '' : String(Number(v)));
  const [rates, setRates] = useState<Record<number, { r1: string; r2: string; r3: string }>>(() => Object.fromEntries(
    r.payload.lines.map((l: any, n: number) => [n, { r1: str(l.current?.r1), r2: str(l.current?.r2), r3: str(l.current?.r3) }])));
  const ratesChanged = (n: number) => {
    const x = rates[n]; const c = r.payload.lines[n].current ?? {};
    return !!(x.r1 && x.r2 && x.r3) && (x.r1 !== str(c.r1) || x.r2 !== str(c.r2) || x.r3 !== str(c.r3));
  };
  const setRate = (n: number, k: 'r1' | 'r2' | 'r3', v: string) => setRates({ ...rates, [n]: { ...rates[n], [k]: v } });
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const { busy, error, run } = useAction();
  const setNew = (n: number, k: string, v: string) => setFix({ ...fix, [n]: { ...fix[n], new_item: { ...fix[n].new_item, [k]: v } } });
  const incomplete = (r.new_manufacturer && !mfrId && !mfrName.trim())
    || Object.values(fix).some((f) => !f.item_id && !f.new_item.name.trim());
  const approve = async () => {
    const lines = r.payload.lines.map((_: any, n: number) => {
      const f = fix[n];
      const item = !f ? {} : f.item_id ? { item_id: Number(f.item_id) } : { new_item: f.new_item };
      const rr = ratesChanged(n) ? { rates: { r1: Number(rates[n].r1), r2: Number(rates[n].r2), r3: Number(rates[n].r3) } } : {};
      return { index: n, ...item, ...rr };
    }).filter((x: any) => Object.keys(x).length > 1);
    const mfr = !r.new_manufacturer ? {} : mfrId ? { manufacturer_id: Number(mfrId) } : { new_manufacturer: { name: mfrName } };
    if (await run(() => api(`/receipt-requests/${r.id}/approve`, { body: { ...mfr, lines } }))) onDone();
  };
  const reject = async () => { if (await run(() => api(`/receipt-requests/${r.id}/reject`, { body: { reason } }))) onDone(); };
  const p = r.payload;
  const costCell = (l: any) => {
    const last = l.current?.last_cost;
    const moved = last !== null && last !== undefined && Number(last) !== Number(l.cost_per_box);
    return <td className="n"><b>{money(l.cost_per_box)}</b>
      {moved && <div className={'tag ' + (Number(l.cost_per_box) > Number(last) ? 'bad' : 'ok')}>was {money(last)}</div>}</td>;
  };
  const rateCell = (n: number) => (
    <td><span className="row">
      {(['r1', 'r2', 'r3'] as const).map((k) => <NumberInput key={k} decimals={2} value={rates[n][k]} onChange={(v) => setRate(n, k, v)}
        placeholder={k.toUpperCase()} style={{ width: 80 }} />)}
      {ratesChanged(n) && <span className="tag warn">new</span>}
    </span></td>
  );
  return (
    <Modal title={`Receipt from ${r.manufacturer} · ${p.vehicle_no}${r.part_no ? ` · part ${r.part_no}${r.truck_status === 'OPEN' ? ' (still unloading)' : ''}` : ''}`} onClose={onClose} wide
      actions={rejecting ? <>
        <button className="secondary" onClick={() => setRejecting(false)}>Back</button>
        <button className="danger" disabled={busy || !reason.trim()} onClick={reject}>Reject</button>
      </> : <>
        <button className="secondary" onClick={() => setRejecting(true)}>Reject…</button>
        <button disabled={busy || incomplete} onClick={approve}>{busy ? 'Approving…' : 'Approve and post receipt'}</button>
      </>}>
      <ErrorBox error={error} />
      <p style={{ marginTop: 0 }}>Entered by <b>{r.requested_by}</b> on {fmtDateTime(r.requested_at)} · receipt date {fmtDate(p.receipt_date)}
        {p.supplier_invoice_no && <> · supplier invoice {p.supplier_invoice_no}</>}</p>
      {r.new_manufacturer && !rejecting && (
        <div className="form" style={{ marginBottom: 12 }}>
          <label>Manufacturer <span className="tag warn">new</span></label>
          <span className="row">
            <select value={mfrId} onChange={(e) => { setMfrId(e.target.value); setFix(Object.fromEntries(Object.entries(fix).map(([k, f]) => [k, { ...f, item_id: '' }]))); }}>
              <option value="">New manufacturer (as typed)</option>
              {mfrs.data?.filter((m: any) => m.active).map((m: any) => <option key={m.id} value={m.id}>Use existing: {m.name}</option>)}
            </select>
            {!mfrId && <input value={mfrName} onChange={(e) => setMfrName(e.target.value.toUpperCase())} />}
          </span>
        </div>
      )}
      {rejecting ? (
        <div className="form">
          <label>Reason</label><input value={reason} onChange={(e) => setReason(e.target.value)} autoFocus placeholder="Shown to the person who entered it" />
        </div>
      ) : (
        <div className="table-wrap">
          <table className="grid">
            <thead><tr><th>#</th><th>Item</th><th>Group</th><th>Unit / content</th><th className="n">MRP</th><th>Expiry</th><th className="n">Boxes</th>
              <th className="n">Cost / box</th><th>R1 / R2 / R3</th></tr></thead>
            <tbody>
              {p.lines.map((l: any, n: number) => {
                const f = fix[n];
                if (!f) return (
                  <tr key={n}><td>{n + 1}</td><td>{l.item?.name}</td><td>{l.item?.item_group}</td><td>{l.item && `${l.item.unit} (${l.item.content})`}</td>
                    <td className="n">{num(l.mrp)}</td><td>{l.expiry}</td><td className="n">{num(l.qty)}</td>{costCell(l)}{rateCell(n)}</tr>
                );
                return (
                  <tr key={n} className="pending">
                    <td>{n + 1}</td>
                    <td>
                      <span className="row"><input value={f.new_item.name} onChange={(e) => setNew(n, 'name', e.target.value)} style={{ width: 240 }} />
                        <span className="tag warn">new item</span></span>
                    </td>
                    <td>{!f.item_id && <input value={f.new_item.item_group} list="review-groups" onChange={(e) => setNew(n, 'item_group', e.target.value)} placeholder="Group (optional)" />}</td>
                    <td>{!f.item_id && <span className="row">
                      <input value={f.new_item.unit} onChange={(e) => setNew(n, 'unit', e.target.value)} style={{ width: 70 }} />
                      <input value={f.new_item.content} onChange={(e) => setNew(n, 'content', e.target.value)} style={{ width: 90 }} placeholder="12 JAR" />
                    </span>}</td>
                    <td className="n">{num(l.mrp)}</td><td>{l.expiry}</td><td className="n">{num(l.qty)}</td>{costCell(l)}{rateCell(n)}
                  </tr>
                );
              })}
            </tbody>
          </table>
          <datalist id="review-groups">{groups.data?.map((g: any) => <option key={g.name} value={g.name} />)}</datalist>
          <p className="muted">Check the cost on each line and, if it has changed, set new R1/R2/R3 (they apply to all stock of that item + MRP).
            Highlighted lines are new items; you can correct their name, group, unit and content before approving.
            A line left without rates can't be ordered until its rates are set.</p>
        </div>
      )}
    </Modal>
  );
}
