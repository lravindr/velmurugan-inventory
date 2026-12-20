import { useState } from 'react';
import { api, fmtDate, fmtDateTime, money, num, qs, useLoad, pack, packaging, packLine } from '../api';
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
                    <td>{r.manufacturer}</td><td>{r.item_group}</td><td>{r.item} <span className="muted">{packLine(r)}</span></td>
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
        <span className="muted">Goods are labelled and in the warehouse as they are unloaded. Approving the prices releases them for reps to order.</span>
      </div>
      <Loading loading={loading && !data} error={error} />
      {data && (data.length === 0 ? <Empty>{status === 'PENDING' ? 'No receipts waiting' : 'No decided receipts yet'}</Empty> : (
        <div className="table-wrap">
          <table className="grid">
            <thead><tr><th>Entered</th><th>By</th><th>Receipt</th><th>Manufacturer</th><th>Vehicle</th><th>Items</th><th className="n">Lines</th><th className="n">Qty</th>
              {status === 'DECIDED' ? <th>Decision</th> : <th />}</tr></thead>
            <tbody>
              {data.map((r: any) => (
                <tr key={r.id}>
                  <td>{fmtDateTime(r.requested_at)}</td><td>{r.requested_by}</td><td>{r.receipt_no}</td><td>{r.manufacturer}</td><td>{r.payload.vehicle_no}</td>
                  <td>{[...new Set(r.payload.lines.map((l: any) => l.item?.name ?? l.new_item?.name))].join(', ')}</td>
                  <td className="n">{r.payload.lines.length}</td>
                  <td className="n">{num(r.payload.lines.reduce((s: number, l: any) => s + l.qty, 0))}</td>
                  {status === 'DECIDED' ? (
                    <td><span className={'tag ' + STATUS_TAG[r.status]}>{r.status.toLowerCase()}</span>{' '}
                      {r.receipt_no && <b>{r.receipt_no} </b>}{r.decided_by} · {fmtDateTime(r.decided_at)}
                      {r.reject_reason && <div className="muted">{r.reject_reason}</div>}</td>
                  ) : <td><button className="small" onClick={() => setOpen(r)}>Approve prices</button></td>}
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

/**
 * Approve the prices of a receipt (R11b). The goods are already in stock and labelled; the Super Admin confirms or
 * changes R1/R2/R3 (required where the item + MRP has none yet), which releases the boxes for reservation.
 */
function ReviewReceipt({ r, onClose, onDone }: { r: any; onClose: () => void; onDone: () => void }) {
  const p = r.payload;
  const str = (v: any) => (v === null || v === undefined ? '' : String(Number(v)));
  const [rates, setRates] = useState<Record<number, { r1: string; r2: string; r3: string }>>(() => Object.fromEntries(
    p.lines.map((l: any, n: number) => [n, { r1: str(l.current?.r1), r2: str(l.current?.r2), r3: str(l.current?.r3) }])));
  const changed = (n: number) => {
    const x = rates[n]; const c = p.lines[n].current ?? {};
    return !!(x.r1 && x.r2 && x.r3) && (x.r1 !== str(c.r1) || x.r2 !== str(c.r2) || x.r3 !== str(c.r3));
  };
  const missing = p.lines.some((l: any, n: number) => l.current?.r1 == null && !(rates[n].r1 && rates[n].r2 && rates[n].r3));
  const setRate = (n: number, k: 'r1' | 'r2' | 'r3', v: string) => setRates({ ...rates, [n]: { ...rates[n], [k]: v } });
  const { busy, error, run } = useAction();
  const approve = async () => {
    const lines = p.lines.map((_: any, n: number) => (changed(n)
      ? { index: n, rates: { r1: Number(rates[n].r1), r2: Number(rates[n].r2), r3: Number(rates[n].r3) } } : null)).filter(Boolean);
    if (await run(() => api(`/receipt-requests/${r.id}/approve`, { body: { lines } }))) onDone();
  };
  return (
    <Modal title={`Approve prices · ${r.receipt_no ?? ''} · ${r.manufacturer} · ${p.vehicle_no}${r.part_no ? ` · part ${r.part_no}` : ''}`} onClose={onClose} wide
      actions={<><span className="muted" style={{ marginRight: 'auto' }}>{missing ? 'Set R1/R2/R3 for the new MRPs to approve.' : ''}</span>
        <button className="secondary" onClick={onClose}>Cancel</button>
        <button disabled={busy || missing} onClick={approve}>{busy ? 'Approving…' : 'Approve prices'}</button></>}>
      <ErrorBox error={error} />
      <p style={{ marginTop: 0 }}>Entered by <b>{r.requested_by}</b> on {fmtDateTime(r.requested_at)} · the units are in the warehouse and labelled.
        Approving releases them for reservation; reps book all future orders of each item + MRP at these rates.</p>
      <div className="table-wrap">
        <table className="grid">
          <thead><tr><th>#</th><th>Item</th><th>Packaging</th><th>Item pack</th><th className="n">MRP</th><th>Expiry</th><th className="n">Qty</th>
            <th className="n">Cost / unit</th><th>R1 / R2 / R3</th></tr></thead>
          <tbody>
            {p.lines.map((l: any, n: number) => {
              const last = l.current?.last_cost;
              const moved = last !== null && last !== undefined && Number(last) !== Number(l.cost_per_box);
              return (
                <tr key={n} className={l.current?.r1 == null ? 'pending' : ''}>
                  <td>{n + 1}</td><td>{l.item?.name}{!l.item?.item_group && <span className="muted"> · no group yet</span>}</td>
                  <td>{l.item && packaging(l.item)}</td><td>{l.item && pack(l.item)}</td><td className="n">{num(l.mrp)}</td><td>{l.expiry}</td><td className="n">{num(l.qty)}</td>
                  <td className="n"><b>{money(l.cost_per_box)}</b>
                    {moved && <div className={'tag ' + (Number(l.cost_per_box) > Number(last) ? 'bad' : 'ok')}>was {money(last)}</div>}</td>
                  <td><span className="row">
                    {(['r1', 'r2', 'r3'] as const).map((k) => <NumberInput key={k} decimals={2} value={rates[n][k]} onChange={(v) => setRate(n, k, v)}
                      placeholder={k.toUpperCase()} style={{ width: 80 }} />)}
                    {l.current?.r1 == null ? <span className="tag warn">new MRP</span> : changed(n) && <span className="tag warn">changed</span>}
                  </span></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Modal>
  );
}
