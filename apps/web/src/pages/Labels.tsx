import { useEffect, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import JsBarcode from 'jsbarcode';
import '@fontsource/atkinson-hyperlegible-next/700.css';   // label text: bundled, so every computer prints the same
import { api, fmtDate, num, useLoad, pack } from '../api';
import { Loading, Section } from '../components';

type Paper = 'roll2' | 'roll' | 'a4';
const PAPER_KEY = 'label-paper';
// The warehouse's TVS roll is two 50 × 25 mm labels across, so that is the default.
const readPaper = (): Paper => {
  try { const p = localStorage.getItem(PAPER_KEY); return p === 'a4' || p === 'roll' ? p : 'roll2'; } catch { return 'roll2'; }
};

/**
 * Page setup per paper. Two across: each printed page is one row of the roll, two 50 × 25 mm labels with a 2 mm gap
 * (102 × 25 mm). Roll: each label is its own 50 × 30 mm page with no margins, for a
 * thermal label printer whose driver is set to that paper size. A4: labels flow in a grid on
 * sticker sheets.
 */
const PRINT_CSS: Record<Paper, string> = {
  roll2: `@page { size: 102mm 25mm; margin: 0; }
          @media print { .labels { display: block; } .label-row { margin: 0; break-after: page; page-break-after: always; } }`,
  roll: `@page { size: 50mm 30mm; margin: 0; }
         @media print { .labels { display: block; } .label { margin: 0; break-after: page; page-break-after: always; } }`,
  a4: `@page { size: A4; margin: 10mm; }`,
};

/** One label per unit, all carrying the batch barcode (R29a), 50 × 30 mm, printed from Chrome on a label roll or A4 sticker sheets. */
export function Labels() {
  const { id } = useParams();
  const { data: r, loading, error } = useLoad(() => api(`/receipts/${id}`), [id]);
  const [onePerBatch, setOnePerBatch] = useState(false);
  // Re-labelling stock already in the warehouse: print only the boxes still on the shelf.
  const [inStockOnly, setInStockOnly] = useState(false);
  // A truck received in parts (R11e): print one part's boxes, or the whole receipt.
  const [search, setSearch] = useSearchParams();
  const partId = search.get('part') ?? '';
  const [paper, setPaperState] = useState<Paper>(readPaper);
  const setPaper = (p: Paper) => { setPaperState(p); try { localStorage.setItem(PAPER_KEY, p); } catch { /* remembered for this visit only */ } };
  if (!r) return <Loading loading={loading} error={error} />;

  const part = r.parts?.find((p: any) => String(p.id) === partId);
  // One label per unit, every one with the batch barcode (R29a). A part prints just the units it added to each batch.
  const inPart = (b: any, box: any) => !part || part.posted.some((x: any) => x.batch_id === b.id
    && box.seq >= (x.first_box ?? 1) && box.seq < (x.first_box ?? 1) + x.qty);
  const labels = r.batches.flatMap((b: any) => {
    const boxes = (b.boxes ?? []).filter((x: any) => inPart(b, x) && (!inStockOnly || x.status === 'IN_STOCK'));
    return (onePerBatch ? boxes.slice(0, 1) : boxes).map((x: any) => ({ ...b, box: x, of: b.boxes.length, key: x.code }));
  });
  // Two across: each batch starts a new row, so an odd count leaves the last right-hand label blank.
  const rows: any[][] = [];
  if (paper === 'roll2') {
    let cur: any[] = [];
    for (const l of labels) {
      if (cur.length && (cur.length === 2 || cur[0].id !== l.id)) { rows.push(cur); cur = []; }
      cur.push(l);
    }
    if (cur.length) rows.push(cur);
  }

  return (
    <>
      <div className="no-print">
        <Section title={`Labels · ${r.receipt_no}`} actions={<Link className="btn" to="/receive">Back</Link>}>
          <div className="toolbar">
            <span>{r.manufacturer ?? 'Opening stock'} · {fmtDate(r.receipt_date)} · vehicle {r.vehicle_no} · <b>{labels.length}</b> labels</span>
            {r.parts?.length > 1 && <select value={partId} onChange={(e) => setSearch(e.target.value ? { part: e.target.value } : {})}>
              <option value="">All units on this receipt</option>
              {r.parts.map((p: any, i: number) => <option key={p.id} value={p.id}>
                Part {i + 1} · {num(p.posted.reduce((t: number, x: any) => t + x.qty, 0))} units</option>)}
            </select>}
            <label className="row"><input type="checkbox" checked={inStockOnly} onChange={(e) => setInStockOnly(e.target.checked)} /> Only units in the warehouse</label>
            <label className="row"><input type="checkbox" checked={onePerBatch} onChange={(e) => setOnePerBatch(e.target.checked)} /> One label per batch (test print)</label>
            <select value={paper} onChange={(e) => setPaper(e.target.value as Paper)}>
              <option value="roll2">Label printer roll · two across, 50 × 25 mm each</option>
              <option value="roll">Label printer roll · 50 × 30 mm, one per label</option>
              <option value="a4">A4 sticker sheet · 50 × 30 mm labels</option>
            </select>
            <span className="grow" />
            <button onClick={() => window.print()}>Print</button>
          </div>
          <p className="muted" style={{ margin: 0 }}>{paper === 'roll2'
            ? 'In the print dialog choose the label printer, paper size 102 × 25 mm (the two labels and the gap), margins "None", scale 100%.'
            : paper === 'roll'
            ? 'In the print dialog choose the label printer, paper size 50 × 30 mm, margins "None", scale 100%.'
            : 'In the print dialog choose your normal printer, A4, margins "Default", scale 100%.'}</p>
        </Section>
      </div>
      <style>{PRINT_CSS[paper]}</style>
      {paper === 'roll2' ? (
        <div className="labels two">
          {rows.map((row) => (
            <div key={row[0].key} className="label-row">
              {row.map((b: any) => <Label key={b.key} b={b} />)}
              {row.length === 1 && <div className="label blank" />}
            </div>
          ))}
        </div>
      ) : (
        <div className="labels">
          {labels.map((b: any) => <Label key={b.key} b={b} />)}
        </div>
      )}
    </>
  );
}

/** 08/2027 or 2027-08 → 08/27, so MRP, expiry and unit fit on one line. */
const shortExpiry = (e: string) => {
  const m = /^(\d{2})\/(\d{4})$/.exec(e) ?? /^(\d{4})-(\d{2})$/.exec(e);
  if (!m) return e;
  return m[1].length === 2 ? `${m[1]}/${m[2].slice(2)}` : `${m[2]}/${m[1].slice(2)}`;
};

function Label({ b }: { b: any }) {
  const ref = useRef<SVGSVGElement>(null);
  useEffect(() => {
    if (ref.current) JsBarcode(ref.current, b.barcode, { format: 'CODE128', height: 28, fontSize: 13, margin: 0, width: 2 });
  }, [b.barcode]);
  return (
    <div className="label">
      <div className="t">{b.manufacturer} · {b.item}</div>
      <div className="m one">₹{num(b.mrp)} - {shortExpiry(b.expiry)} - {pack(b)}</div>
      <svg ref={ref} />
    </div>
  );
}
