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

/**
 * Loading one Delivery Note (R3c): scan every unit, reduce or remove an item if it can't all be found (released back to
 * stock at once), then confirm. The rep generates the invoice from the confirmed note. The agent can't cancel the order.
 */
export function Load() {
  const { id } = useParams();
  const can = useCan();
  const { data: load, loading, error, reload } = useLoad(() => api(`/loads/${id}`), [id]);
  const [editLine, setEditLine] = useState<any>(null);
  const action = useAction();

  if (!load) return <Loading loading={loading} error={error} />;
  const open = load.status === 'OPEN';
  const agent = can('dispatch.scan');
  const planned = load.lines.reduce((s: number, l: any) => s + l.planned_qty, 0);
  const scanned = load.lines.reduce((s: number, l: any) => s + l.scanned_qty, 0);
  const done = planned === scanned;
  const store = load.lines[0];
  const confirm = async () => {
    if (await action.run(() => api(`/loads/${id}/confirm`, { method: 'POST' }))) reload();
  };

  return (
    <>
      <Section title={`${load.load_no}${store ? ` · ${store.store}` : ''}`} actions={<>
        <Link className="btn secondary" to="/dispatch">All Delivery Notes</Link>
        <Link className="btn" to={`/loads/${id}/sheet`}>Print Delivery Note</Link>
        {open && agent && <button disabled={!done || action.busy} title={done ? '' : 'Scan everything, or reduce items to what was scanned'} onClick={confirm}>Confirm loaded</button>}
      </>}>
        <div className="row" style={{ gap: 20 }}>
          {store && <span>{store.area} · order <b>{store.order_no}</b></span>}
          <span>Generated <b>{fmtDate(load.load_date)}</b> by {load.created_by_name}</span>
          <span>Scanned <b>{num(scanned)} / {num(planned)}</b> units</span>
          <span className={'tag ' + (open ? 'warn' : load.status === 'CANCELLED' ? 'grey' : 'ok')}>
            {open ? 'loading' : load.status === 'LOADED' ? 'loaded — the rep generates the invoice' : load.status === 'CLOSED' ? 'invoiced' : 'nothing loaded'}</span>
        </div>
        <ErrorBox error={action.error} />
        {load.invoices.length > 0 && can('invoices.view') && (
          <p>Invoice: {load.invoices.map((v: any) => <Link key={v.id} to={`/invoices/${v.id}`} style={{ marginRight: 12 }}>{v.invoice_no} (₹{money(v.total)})</Link>)}</p>
        )}
      </Section>

      {open && agent && <Scanner loadId={Number(id)} onScanned={reload} />}

      <Section title="Items on this Delivery Note" flush>
        {load.lines.length === 0 ? <Empty>Every item was removed. Confirm to close the Delivery Note; the order ends with nothing to invoice.</Empty> : (
          <div className="table-wrap" style={{ maxHeight: 'none' }}>
            <table className="grid">
              <thead><tr><th>Company</th><th>Item</th><th>Packaging</th><th>Unit</th><th className="n">MRP</th>
                <th className="n">To load</th><th className="n">Scanned</th>{open && agent && <th />}</tr></thead>
              <tbody>
                {load.lines.map((l: any) => (
                  <tr key={l.id} className={l.scanned_qty === l.planned_qty ? 'ok' : l.scanned_qty > 0 ? 'pending' : ''}>
                    <td>{l.manufacturer}</td><td>{l.item}</td><td>{l.unit}</td><td>{l.content}</td><td className="n">{num(l.mrp)}</td>
                    <td className="n">{num(l.planned_qty)}</td><td className="n"><b>{num(l.scanned_qty)}</b></td>
                    {open && agent && <td><button className="small secondary" onClick={() => setEditLine(l)}>Reduce / remove</button></td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      {load.scans.length > 0 && (
        <Section title="Recent scans" flush>
          <div className="table-wrap" style={{ maxHeight: 300 }}>
            <table className="grid">
              <thead><tr><th>When</th><th>Barcode</th><th>Item</th><th className="n">MRP</th><th className="n">Qty</th><th>By</th>{open && agent && <th />}</tr></thead>
              <tbody>
                {load.scans.map((sc: any) => (
                  <tr key={sc.id}>
                    <td>{fmtDateTime(sc.scanned_at)}</td><td>{sc.barcode}{sc.swapped_from && <div className="tag warn">swap for {sc.swapped_from}</div>}</td><td>{sc.item}</td><td className="n">{num(sc.mrp)}</td>
                    <td className="n">{num(sc.qty)}</td><td>{sc.scanned_by}</td>
                    {open && agent && <td><UndoScan loadId={Number(id)} scanId={sc.id} onDone={reload} /></td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>
      )}

      {editLine && <ReduceLine loadId={Number(id)} line={editLine} onClose={() => setEditLine(null)} onSaved={() => { setEditLine(null); reload(); }} />}
    </>
  );
}

/** Text box that a USB/Bluetooth scanner types into (it sends the barcode followed by Enter). */
function Scanner({ loadId, onScanned }: { loadId: number; onScanned: () => void }) {
  const [code, setCode] = useState('');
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
      // One scan is one unit (R29a): the batch barcode on the label, e.g. 1000123.
      const r = await api(`/loads/${loadId}/scan`, { body: { barcode } });
      beep(true);
      setLast({ ok: true, text: `✓ ${r.box} · ${r.item} (MRP ${num(r.mrp)}) · ${num(r.scanned)}/${num(r.planned)} of this item`
        + (r.swapped_for ? ` · swapped for ${r.swapped_for} (older stock on the delivery note)` : '') });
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
    <Section title="Scan each unit">
      <form onSubmit={submit} className="toolbar" style={{ marginBottom: 6 }}>
        <input ref={input} value={code} onChange={(e) => setCode(e.target.value)} placeholder="Scan a label…" autoFocus
          style={{ fontSize: 20, width: 320 }} />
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

/** Reduce an item to what was found, or remove it (0): the rest is released back to stock (R3c). */
function ReduceLine({ loadId, line, onClose, onSaved }: { loadId: number; line: any; onClose: () => void; onSaved: () => void }) {
  const [qty, setQty] = useState(String(line.scanned_qty || line.planned_qty));
  const { busy, error, run } = useAction();
  const save = async () => {
    if (await run(() => api(`/loads/${loadId}/lines/${line.id}`, { method: 'PUT', body: { planned_qty: Number(qty) } }))) onSaved();
  };
  return (
    <Modal title={`Reduce / remove · ${line.item}`} onClose={onClose}
      actions={<><button className="secondary" onClick={onClose}>Cancel</button><button disabled={busy || qty === ''} onClick={save}>Save</button></>}>
      <ErrorBox error={error} />
      <p style={{ marginTop: 0 }}>To load {num(line.planned_qty)}, scanned {num(line.scanned_qty)}. What you take off is released back to stock and
        comes off the order. Set 0 to remove the item. (Undo scans first to go below what's scanned.)</p>
      <div className="form"><label>Qty to load</label><NumberInput className="" value={qty} onChange={setQty} autoFocus /></div>
    </Modal>
  );
}
