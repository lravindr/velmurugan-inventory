import { useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, fmtDate, fmtDateTime, money, num, useLoad } from '../api';
import { Empty, ErrorBox, Loading, Modal, NumberInput, Section, useAction, useCan } from '../components';

/** Short beep for scan feedback: high = OK, low = refused. */
function beep(ok: boolean) {
  try {
    const ctx = new AudioContext();
    const o = ctx.createOscillator();
    o.frequency.value = ok ? 880 : 220;
    o.connect(ctx.destination);
    o.start();
    o.stop(ctx.currentTime + (ok ? 0.08 : 0.3));
  } catch { /* no audio available */ }
}

export function Load() {
  const { id } = useParams();
  const can = useCan();
  const { data: load, loading, error, reload } = useLoad(() => api(`/loads/${id}`), [id]);
  const [planning, setPlanning] = useState(false);
  const [closing, setClosing] = useState(false);
  const [editLine, setEditLine] = useState<any>(null);
  const action = useAction();

  // Group lines by store for the planning view.
  const byStore = useMemo(() => {
    const m = new Map<number, any[]>();
    for (const l of load?.lines ?? []) m.set(l.store_id, [...(m.get(l.store_id) ?? []), l]);
    return [...m.values()];
  }, [load]);

  if (!load) return <Loading loading={loading} error={error} />;
  const open = load.status === 'OPEN';
  const planned = load.lines.reduce((s: number, l: any) => s + l.planned_qty, 0);
  const scanned = load.lines.reduce((s: number, l: any) => s + l.scanned_qty, 0);
  const done = planned > 0 && planned === scanned;

  const removeOrder = async (orderId: number) => {
    if (await action.run(() => api(`/loads/${id}/orders/${orderId}`, { method: 'DELETE' }))) reload();
  };
  const cancelLoad = async () => {
    if (await action.run(() => api(`/loads/${id}/cancel`, { method: 'POST' }))) reload();
  };

  return (
    <>
      <Section title={`${load.load_no} · ${load.district}`} actions={<>
        <Link className="btn" to={`/loads/${id}/sheet`}>Delivery note</Link>
        {open && can('dispatch.plan') && <button onClick={() => setPlanning(true)}>+ Add stores</button>}
        {open && can('dispatch.plan') && <button disabled={!done} title={done ? '' : 'Scan every planned box first'} onClick={() => setClosing(true)}>Close & invoice</button>}
      </>}>
        <div className="row" style={{ gap: 20 }}>
          <span>Vehicle <b>{load.vehicle_no}</b></span><span>Driver <b>{load.driver_name}</b></span>
          <span>Date <b>{fmtDate(load.load_date)}</b></span>
          <span>Scanned <b>{num(scanned)} / {num(planned)}</b> boxes</span>
          <span className={'tag ' + (open ? 'warn' : load.status === 'CLOSED' ? 'ok' : 'grey')}>{load.status.toLowerCase()}</span>
          <span className="grow" />
          {open && can('dispatch.plan') && <CancelLoad onConfirm={cancelLoad} busy={action.busy} />}
        </div>
        <ErrorBox error={action.error} />
        {load.invoices.length > 0 && (
          <p>Invoices: {load.invoices.map((v: any) => <Link key={v.id} to={`/invoices/${v.id}`} style={{ marginRight: 12 }}>{v.invoice_no} ({v.store_name}, ₹{money(v.total)})</Link>)}</p>
        )}
      </Section>

      {open && <Scanner loadId={Number(id)} onScanned={reload} />}

      <Section title="Planned for this truck" flush>
        {load.lines.length === 0 ? <Empty>No orders on this truck yet{can('dispatch.plan') ? ' — use “Add orders”' : ''}</Empty> : (
          <div className="table-wrap" style={{ maxHeight: 'none' }}>
            <table className="grid">
              <thead><tr><th>Store</th><th>Order</th><th>Company</th><th>Item</th><th className="n">MRP</th>
                <th className="n">Planned</th><th className="n">Scanned</th>{open && can('dispatch.plan') && <th />}</tr></thead>
              <tbody>
                {byStore.map((lines) => lines.map((l: any, n: number) => (
                  <tr key={l.id} className={l.scanned_qty === l.planned_qty ? 'ok' : l.scanned_qty > 0 ? 'pending' : ''}>
                    <td>{n === 0 && <><b>{l.store}</b><div className="muted">{l.area}</div></>}</td>
                    <td>{l.order_no}{open && can('dispatch.plan') && n === 0 && (
                      <div><button className="small link" onClick={() => removeOrder(l.order_id)}>remove order</button></div>)}</td>
                    <td>{l.manufacturer}</td><td>{l.item}</td><td className="n">{num(l.mrp)}</td>
                    <td className="n">{num(l.planned_qty)}</td><td className="n"><b>{num(l.scanned_qty)}</b></td>
                    {open && can('dispatch.plan') && <td><button className="small secondary" onClick={() => setEditLine(l)}>Reduce</button></td>}
                  </tr>
                )))}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      {load.scans.length > 0 && (
        <Section title="Recent scans" flush>
          <div className="table-wrap" style={{ maxHeight: 300 }}>
            <table className="grid">
              <thead><tr><th>When</th><th>Barcode</th><th>Item</th><th className="n">MRP</th><th>Store</th><th className="n">Boxes</th><th>By</th>{open && <th />}</tr></thead>
              <tbody>
                {load.scans.map((sc: any) => (
                  <tr key={sc.id}>
                    <td>{fmtDateTime(sc.scanned_at)}</td><td>{sc.barcode}{sc.swapped_from && <div className="tag warn">swap for {sc.swapped_from}</div>}</td><td>{sc.item}</td><td className="n">{num(sc.mrp)}</td>
                    <td>{sc.store}</td><td className="n">{num(sc.qty)}</td><td>{sc.scanned_by}</td>
                    {open && <td><UndoScan loadId={Number(id)} scanId={sc.id} onDone={reload} /></td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>
      )}

      {planning && <AddOrders loadId={Number(id)} onClose={() => setPlanning(false)} onAdded={() => { setPlanning(false); reload(); }} />}
      {editLine && <ReduceLine loadId={Number(id)} line={editLine} onClose={() => setEditLine(null)} onSaved={() => { setEditLine(null); reload(); }} />}
      {closing && <CloseLoad load={load} stores={byStore} onClose={() => setClosing(false)} onClosed={() => { setClosing(false); reload(); }} />}
    </>
  );
}

/** Text box that a USB/Bluetooth scanner types into (it sends the barcode followed by Enter). */
function Scanner({ loadId, onScanned }: { loadId: number; onScanned: () => void }) {
  const [code, setCode] = useState('');
  const [qty, setQty] = useState('1');
  const [last, setLast] = useState<{ ok: boolean; text: string } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const busy = useRef(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const barcode = code.trim();
    if (!barcode || busy.current) return;
    busy.current = true;
    setCode('');
    try {
      const r = await api(`/loads/${loadId}/scan`, { body: { barcode, qty: Number(qty) || 1 } });
      beep(true);
      setLast({ ok: true, text: `✓ ${r.item} (MRP ${num(r.mrp)}) → ${r.given.map((g: any) => `${g.store} ×${num(g.qty)}`).join(', ')} · ${num(r.scanned)}/${num(r.planned)} of this item`
        + (r.swapped_for ? ` · swapped for ${r.swapped_for} (older box on the delivery note)` : '') });
      setQty('1');
      onScanned();
    } catch (err: any) {
      beep(false);
      setLast({ ok: false, text: `✗ ${barcode}: ${err.message}` });
    } finally {
      busy.current = false;
      input.current?.focus();
    }
  };

  return (
    <Section title="Scan boxes onto the truck">
      <form onSubmit={submit} className="toolbar" style={{ marginBottom: 6 }}>
        <input ref={input} value={code} onChange={(e) => setCode(e.target.value)} placeholder="Scan a box label…" autoFocus
          style={{ fontSize: 20, width: 320 }} />
        <label className="row">Boxes <NumberInput value={qty} onChange={setQty} style={{ width: 60 }} /></label>
        <button type="submit" disabled={!code.trim()}>Add</button>
      </form>
      {last && <div className={last.ok ? 'notice' : 'error'} style={{ fontSize: 16, marginBottom: 0 }}>{last.text}</div>}
    </Section>
  );
}

function UndoScan({ loadId, scanId, onDone }: { loadId: number; scanId: number; onDone: () => void }) {
  const { busy, run } = useAction();
  return <button className="small link" disabled={busy} onClick={async () => {
    if (await run(() => api(`/loads/${loadId}/scans/${scanId}`, { method: 'DELETE' }))) onDone();
  }}>undo</button>;
}

function CancelLoad({ onConfirm, busy }: { onConfirm: () => void; busy: boolean }) {
  const [sure, setSure] = useState(false);
  if (!sure) return <button className="small danger" onClick={() => setSure(true)}>Cancel load</button>;
  return <span className="row">Cancel this truck? Scans are discarded; orders stay reserved.
    <button className="small danger" disabled={busy} onClick={onConfirm}>Yes</button>
    <button className="small secondary" onClick={() => setSure(false)}>No</button></span>;
}

/** Choose the stores this truck visits (R4a): each store's waiting orders go on the truck together. */
function AddOrders({ loadId, onClose, onAdded }: { loadId: number; onClose: () => void; onAdded: () => void }) {
  const { data, loading, error } = useLoad(() => api(`/loads/${loadId}/candidates`), [loadId]);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const save = useAction();
  // One row per store, with all its orders waiting in this district.
  const stores = useMemo(() => {
    const m = new Map<number, any>();
    for (const c of data ?? []) {
      const s = m.get(c.store_id) ?? { store_id: c.store_id, store: c.store, area: c.area, orders: [], boxes: 0, value: 0, reps: new Set<string>() };
      s.orders.push(c); s.boxes += c.boxes; s.value += Number(c.value); s.reps.add(c.rep);
      m.set(c.store_id, s);
    }
    return [...m.values()];
  }, [data]);
  const toggle = (id: number) => setPicked((p) => { const n = new Set(p); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const chosen = stores.filter((s) => picked.has(s.store_id));
  const add = async () => {
    const order_ids = chosen.flatMap((s) => s.orders.map((o: any) => o.order_id));
    if (await save.run(() => api(`/loads/${loadId}/orders`, { body: { order_ids } }))) onAdded();
  };
  return (
    <Modal wide title="Choose the stores for this truck" onClose={onClose}
      actions={<>
        <span className="muted" style={{ marginRight: 'auto' }}>{num(chosen.length)} stores · {num(chosen.reduce((t, s) => t + s.boxes, 0))} boxes</span>
        <button className="secondary" onClick={() => setPicked(new Set(stores.map((s) => s.store_id)))}>Select all</button>
        <button disabled={save.busy || picked.size === 0} onClick={add}>Add to truck</button>
      </>}>
      <ErrorBox error={save.error} />
      <Loading loading={loading} error={error} />
      {data && (stores.length === 0 ? <Empty>No orders waiting in this district</Empty> : (
        <div className="table-wrap">
          <table className="grid">
            <thead><tr><th /><th>Area</th><th>Store</th><th>Orders</th><th>Rep</th><th className="n">Boxes</th><th className="n">Value ₹</th></tr></thead>
            <tbody>
              {stores.map((s) => (
                <tr key={s.store_id} className={'click' + (picked.has(s.store_id) ? ' ok' : '')} onClick={() => toggle(s.store_id)}>
                  <td><input type="checkbox" readOnly checked={picked.has(s.store_id)} /></td>
                  <td>{s.area}</td><td><b>{s.store}</b></td>
                  <td>{s.orders.map((o: any) => o.order_no).join(', ')}<div className="muted">oldest {fmtDateTime(s.orders[0].submitted_at)}</div></td>
                  <td>{[...s.reps].join(', ')}</td>
                  <td className="n">{num(s.boxes)}</td><td className="n">{money(s.value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </Modal>
  );
}

/** Truck full: reduce a line to what fits. The rest stays reserved for another truck (R4). */
function ReduceLine({ loadId, line, onClose, onSaved }: { loadId: number; line: any; onClose: () => void; onSaved: () => void }) {
  const [qty, setQty] = useState(String(line.scanned_qty || line.planned_qty));
  const { busy, error, run } = useAction();
  const save = async () => {
    if (await run(() => api(`/loads/${loadId}/lines/${line.id}`, { method: 'PUT', body: { planned_qty: Number(qty) } }))) onSaved();
  };
  return (
    <Modal title={`${line.item} · ${line.store}`} onClose={onClose}
      actions={<><button className="secondary" onClick={onClose}>Cancel</button><button disabled={busy || qty === ''} onClick={save}>Save</button></>}>
      <ErrorBox error={error} />
      <p style={{ marginTop: 0 }}>Planned {num(line.planned_qty)}, scanned {num(line.scanned_qty)}. Boxes taken off this truck stay reserved for the next one. Set 0 to take the item off.</p>
      <div className="form"><label>Boxes on this truck</label><NumberInput className="" value={qty} onChange={setQty} autoFocus /></div>
    </Modal>
  );
}

/** One combined invoice per store by default; tick a store to invoice each of its orders separately (R17). */
function CloseLoad({ load, stores, onClose, onClosed }: { load: any; stores: any[][]; onClose: () => void; onClosed: () => void }) {
  const [separate, setSeparate] = useState<Set<number>>(new Set());
  const [result, setResult] = useState<any>(null);
  const { busy, error, run } = useAction();
  const close = async () => {
    const r = await run(() => api(`/loads/${load.id}/close`, { body: { separate: [...separate] } }));
    if (r) setResult(r);
  };
  return (
    <Modal wide title={`Close ${load.load_no} and create invoices`} onClose={result ? onClosed : onClose}
      actions={result ? <button onClick={onClosed}>Done</button>
        : <><button className="secondary" onClick={onClose}>Cancel</button><button disabled={busy} onClick={close}>Close load & create invoices</button></>}>
      <ErrorBox error={error} />
      {result ? (
        <div className="notice">Load closed. Stock has left the warehouse. Invoices:
          <ul>{result.invoices.map((v: any) => <li key={v.id}><Link to={`/invoices/${v.id}`}>{v.invoice_no}</Link> · {v.store} · ₹{money(v.total)}</li>)}</ul>
        </div>
      ) : (
        <>
          <p style={{ marginTop: 0 }}>Closing takes the scanned boxes out of stock, releases the reservations and creates invoices that can't be edited afterwards.</p>
          <table className="grid">
            <thead><tr><th>Store</th><th className="n">Orders</th><th className="n">Boxes</th><th className="n">Amount ₹</th><th>Invoice</th></tr></thead>
            <tbody>
              {stores.map((lines) => {
                const s = lines[0];
                const orders = new Set(lines.map((l) => l.order_id)).size;
                return (
                  <tr key={s.store_id}>
                    <td>{s.store}</td><td className="n">{orders}</td>
                    <td className="n">{num(lines.reduce((t, l) => t + l.planned_qty, 0))}</td>
                    <td className="n">{money(lines.reduce((t, l) => t + l.planned_qty * l.rate, 0))}</td>
                    <td>{orders > 1 ? <label className="row"><input type="checkbox" checked={separate.has(s.store_id)}
                      onChange={(e) => setSeparate((p) => { const n = new Set(p); e.target.checked ? n.add(s.store_id) : n.delete(s.store_id); return n; })} />
                      one per order</label> : 'one'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </>
      )}
    </Modal>
  );
}
