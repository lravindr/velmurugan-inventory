import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import JsBarcode from 'jsbarcode';
import { api, fmtDate, num, useLoad } from '../api';
import { Loading, Section } from '../components';

/** One label per box (R29). Printed from Chrome; label size set for 50 × 30 mm stock. */
export function Labels() {
  const { id } = useParams();
  const { data: r, loading, error } = useLoad(() => api(`/receipts/${id}`), [id]);
  const [onePerBatch, setOnePerBatch] = useState(false);
  if (!r) return <Loading loading={loading} error={error} />;

  const labels = r.batches.flatMap((b: any) =>
    Array.from({ length: onePerBatch ? 1 : b.received_qty }, (_, n) => ({ ...b, key: `${b.id}-${n}` })));

  return (
    <>
      <div className="no-print">
        <Section title={`Labels · ${r.receipt_no}`} actions={<Link className="btn" to="/receive">Back</Link>}>
          <div className="toolbar">
            <span>{r.manufacturer ?? 'Opening stock'} · {fmtDate(r.receipt_date)} · vehicle {r.vehicle_no} · <b>{labels.length}</b> labels</span>
            <label className="row"><input type="checkbox" checked={onePerBatch} onChange={(e) => setOnePerBatch(e.target.checked)} /> One label per batch (test print)</label>
            <span className="grow" />
            <button onClick={() => window.print()}>Print</button>
          </div>
        </Section>
      </div>
      <div className="labels">
        {labels.map((b: any) => <Label key={b.key} b={b} />)}
      </div>
    </>
  );
}

function Label({ b }: { b: any }) {
  const ref = useRef<SVGSVGElement>(null);
  useEffect(() => {
    if (ref.current) JsBarcode(ref.current, b.barcode, { format: 'CODE128', height: 34, fontSize: 13, margin: 0, width: 1.6 });
  }, [b.barcode]);
  return (
    <div className="label">
      <div className="t">{b.manufacturer} · {b.item}</div>
      <div className="m"><span>MRP ₹{num(b.mrp)}</span><span>{b.unit} ({b.content})</span><span>EXP {b.expiry}</span></div>
      <svg ref={ref} />
    </div>
  );
}
