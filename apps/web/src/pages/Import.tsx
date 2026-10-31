import { useState } from 'react';
import { api, useLoad } from '../api';
import { ErrorBox, Section, useAction } from '../components';

const KINDS = [
  { kind: 'stores', title: '1. Stores', help: 'Districts and areas are created automatically. Stores that already exist in the same area are skipped. rate_tier is 1, 2 or 3; distance is NEAR or FAR.' },
  { kind: 'items', title: '2. Items and rates', help: 'One row per item + MRP. Manufacturers and items are created or updated. Leave r1–r3 empty if rates are not known yet.' },
  { kind: 'opening-stock', title: '3. Opening stock', help: 'Import items first. Each row becomes a batch with its own barcode; print labels afterwards from Receive → Recent receipts. Expiry like 06/2027.' },
] as const;

/** One-time migration from the old system's Excel/CSV exports. Every file is all-or-nothing. */
export function Import() {
  const { data: templates } = useLoad(() => api<Record<string, string[]>>('/import/templates'), []);
  return (
    <>
      <p className="muted" style={{ marginTop: 0 }}>Import in this order. If any row has a problem, nothing from that file is imported and every problem is listed.</p>
      {KINDS.map((k) => <ImportCard key={k.kind} {...k} columns={templates?.[k.kind] ?? []} />)}
    </>
  );
}

function ImportCard({ kind, title, help, columns }: { kind: string; title: string; help: string; columns: string[] }) {
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<any>(null);
  const { busy, error, run } = useAction();

  const templateHref = 'data:text/csv;charset=utf-8,' + encodeURIComponent(columns.join(',') + '\n');
  const upload = async () => {
    setResult(null);
    const text = await file!.text();
    const r = await run(() => api(`/import/${kind}`, { csv: text }));
    if (r) setResult(r);
  };

  return (
    <Section title={title}>
      <p style={{ marginTop: 0 }}>{help}</p>
      <p className="muted">Columns: <code>{columns.join(', ')}</code>{' '}
        {columns.length > 0 && <a href={templateHref} download={`${kind}-template.csv`}>Download template</a>}</p>
      <div className="toolbar">
        <input type="file" accept=".csv,text/csv" onChange={(e) => { setFile(e.target.files?.[0] ?? null); setResult(null); }} />
        <button disabled={!file || busy} onClick={upload}>{busy ? 'Importing…' : 'Import'}</button>
      </div>
      <ErrorBox error={error} />
      {result && (
        <div className="notice">
          Imported {result.rows} rows:{' '}
          {Object.entries(result).filter(([k]) => k !== 'rows' && k !== 'receipt_id').map(([k, v]) => `${k.replace(/_/g, ' ')} ${v}`).join(' · ')}
        </div>
      )}
    </Section>
  );
}
