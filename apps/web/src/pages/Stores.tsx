import { useState } from 'react';
import { api, fmtDate, num, qs, useLoad } from '../api';
import { Empty, ErrorBox, Loading, Modal, Section, useAction, useCan } from '../components';

export function Stores() {
  const can = useCan();
  const [districtId, setDistrictId] = useState<number | null>(null);
  const [areaId, setAreaId] = useState<number | null>(null);
  const [q, setQ] = useState('');

  const [editing, setEditing] = useState<any>(null);
  const [naming, setNaming] = useState<{ kind: 'district' | 'area'; id?: number; district_id?: number; name: string; active: boolean } | null>(null);

  const districts = useLoad(() => api('/districts'), []);
  const stores = useLoad(() => api(`/stores${qs({ district_id: districtId, area_id: areaId, q })}`),
    [districtId, areaId, q]);
  const reloadAll = () => { districts.reload(); stores.reload(); };
  const selectDistrict = (id: number | null) => { setDistrictId(id); setAreaId(null); };

  return (
    <div className="grid2">
      <Section title="Districts & areas" flush actions={can('stores.manage') &&
        <button className="small" onClick={() => setNaming({ kind: 'district', name: '', active: true })}>+ District</button>}>
        <div className="table-wrap">
          <table className="grid">
            <tbody>
              <tr className={'click' + (districtId === null ? ' selected' : '')} onClick={() => selectDistrict(null)}><td colSpan={2}><b>All districts</b></td></tr>
              {districts.data?.map((d: any) => (
                <DistrictRows key={d.id} d={d} districtId={districtId} areaId={areaId} canManage={can('stores.manage')}
                  onDistrict={selectDistrict} onArea={(a) => { setDistrictId(d.id); setAreaId(a); }}
                  onRename={setNaming} />
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Section title="Stores" actions={(can('stores.manage') || can('stores.add')) &&
        <button className="small" onClick={() => setEditing({ name: '', address: '', pin: '', district_id: districtId ?? '',
          area_id: areaId ?? '', mobile: '', gstin: '', rate_tier: 1, distance: 'NEAR' })}>+ New store</button>}>
        <div className="toolbar">
          <input placeholder="Search name, place or mobile" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 260 }} />
          <span className="grow" />
          {stores.data && <span className="muted">{stores.data.length} stores</span>}
        </div>
        <Loading loading={stores.loading && !stores.data} error={stores.error} />
        {stores.data && (stores.data.length === 0 ? <Empty /> : (
          <div className="table-wrap">
            <table className="grid">
              <thead><tr><th>Name</th><th>Area</th><th>District</th><th>Mobile</th><th>GSTIN</th><th>Rate</th><th>Distance</th>{can('stores.manage') && <th />}</tr></thead>
              <tbody>
                {stores.data.map((s: any) => (
                  <tr key={s.id}>
                    <td>{s.name}</td><td>{s.area}</td><td>{s.district}</td><td>{s.mobile}</td>
                    <td>{s.gstin}</td><td>R{s.rate_tier}</td><td>{s.distance}</td>
                    {can('stores.manage') && <td><button className="small secondary" onClick={() => setEditing(s)}>Edit</button></td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      </Section>

      {editing && <StoreForm store={editing} districts={districts.data ?? []} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reloadAll(); }} />}
      {naming && <NameForm n={naming} onClose={() => setNaming(null)} onSaved={() => { setNaming(null); reloadAll(); }} />}
    </div>
  );
}

function DistrictRows({ d, districtId, areaId, canManage, onDistrict, onArea, onRename }: {
  d: any; districtId: number | null; areaId: number | null; canManage: boolean;
  onDistrict: (id: number) => void; onArea: (id: number) => void; onRename: (n: any) => void;
}) {
  const open = districtId === d.id;
  return (
    <>
      <tr className={'click' + (open && areaId === null ? ' selected' : '') + (d.active ? '' : ' inactive')} onClick={() => onDistrict(d.id)}>
        <td><b>{open ? '▾' : '▸'} {d.name}</b></td>
        <td className="n">{num(d.store_count)}{canManage && <button className="small link" style={{ marginLeft: 6 }}
          onClick={(e) => { e.stopPropagation(); onRename({ kind: 'district', id: d.id, name: d.name, active: d.active }); }}>edit</button>}</td>
      </tr>
      {open && d.areas.map((a: any) => (
        <tr key={a.id} className={'click' + (areaId === a.id ? ' selected' : '') + (a.active ? '' : ' inactive')} onClick={() => onArea(a.id)}>
          <td style={{ paddingLeft: 28 }}>{a.name}</td>
          <td className="n">{num(a.store_count)}{canManage && <button className="small link" style={{ marginLeft: 6 }}
            onClick={(e) => { e.stopPropagation(); onRename({ kind: 'area', id: a.id, name: a.name, active: a.active }); }}>edit</button>}</td>
        </tr>
      ))}
      {open && canManage && (
        <tr><td colSpan={2} style={{ paddingLeft: 28 }}>
          <button className="small secondary" onClick={() => onRename({ kind: 'area', district_id: d.id, name: '', active: true })}>+ Area in {d.name}</button>
        </td></tr>
      )}
    </>
  );
}

function NameForm({ n, onClose, onSaved }: { n: any; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(n.name);
  const [active, setActive] = useState(n.active);
  const { busy, error, run } = useAction();
  const path = n.kind === 'district' ? '/districts' : '/areas';
  const save = async () => {
    const ok = await run(() => n.id
      ? api(`${path}/${n.id}`, { method: 'PUT', body: { name, active } })
      : api(path, { body: n.kind === 'area' ? { name, district_id: n.district_id } : { name } }));
    if (ok) onSaved();
  };
  return (
    <Modal title={`${n.id ? 'Edit' : 'New'} ${n.kind}`} onClose={onClose}
      actions={<><button className="secondary" onClick={onClose}>Cancel</button><button disabled={busy || !name} onClick={save}>Save</button></>}>
      <ErrorBox error={error} />
      <div className="form">
        <label>Name</label><input value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        {n.id && <><label>Active</label><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} style={{ justifySelf: 'start' }} /></>}
      </div>
    </Modal>
  );
}

const NEW_AREA = 'new';
const NEW_DISTRICT = 'new-district';

function StoreForm({ store, districts, onClose, onSaved }: { store: any; districts: any[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ ...store });
  const { busy, error, run } = useAction();
  // A Sales Rep adds stores but doesn't set prices: a rep's new store pays R1 until an Admin changes it (R41).
  const canTier = useCan()('stores.manage');
  // Archiving lives in Edit (R41a): rarely needed, and once archived the store disappears from every view.
  const [archiving, setArchiving] = useState(false);
  const [reason, setReason] = useState('CLOSED');
  const [note, setNote] = useState('');
  const archive = async () => { if (await run(() => api(`/stores/${store.id}/archive`, { body: { reason, note } }))) onSaved(); };
  // Retired areas aren't offered, except the one an existing store is already in.
  const areas = (districts.find((d) => d.id === Number(f.district_id))?.areas ?? [])
    .filter((a: any) => a.active || a.id === Number(store.area_id));
  // A district with no areas yet, or "+ New area…" chosen: type the area here instead.
  // A district not listed yet can be typed too (+ New district); its area is then typed as well.
  const [newDistrict, setNewDistrict] = useState<string | null>(null);
  const typingArea = !!f.district_id && (f.area_id === NEW_AREA || areas.length === 0);
  const [newArea, setNewArea] = useState('');
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const save = async () => {
    const ok = await run(async () => {
      // A new district first (if typed), then a new area in it (if typed), then the store.
      let districtId = Number(f.district_id);
      if (newDistrict !== null) {
        const name = newDistrict.trim().toUpperCase();
        const existing = districts.find((d: any) => d.name === name);
        districtId = existing ? existing.id : (await api<any>('/districts', { body: { name } })).id;
      }
      let areaId = Number(f.area_id);
      if (typingArea) {
        const name = newArea.trim().toUpperCase();
        const existing = areas.find((a: any) => a.name === name);
        areaId = existing ? existing.id : (await api<any>('/areas', { body: { name, district_id: districtId } })).id;
      }
      const body = { name: f.name, address: f.address, pin: f.pin, area_id: areaId, mobile: f.mobile,
        gstin: f.gstin, rate_tier: Number(f.rate_tier), distance: f.distance };
      return store.id ? api(`/stores/${store.id}`, { method: 'PUT', body }) : api('/stores', { body });
    });
    if (ok) onSaved();
  };
  return (
    <Modal title={store.id ? 'Edit store' : 'New store'} onClose={onClose}
      actions={archiving ? <>
        <button className="secondary" onClick={() => setArchiving(false)}>Back</button>
        <button className="danger" disabled={busy || (reason === 'OTHER' && !note.trim())} onClick={archive}>Archive store</button>
      </> : <>
        {store.id && <button className="secondary" style={{ marginRight: 'auto' }} onClick={() => setArchiving(true)}>Archive…</button>}
        <button className="secondary" onClick={onClose}>Cancel</button><button disabled={busy || !f.name || (newDistrict !== null && !newDistrict.trim()) || !(typingArea ? newArea.trim() : f.area_id)} onClick={save}>Save</button>
      </>}>
      <ErrorBox error={error} />
      {archiving ? (
        <>
          <p style={{ marginTop: 0 }}>Archive <b>{store.name}</b>? It will disappear from every list, order screen, invoice list and report.
            Not allowed while it has orders waiting for a truck or returns waiting to be received.</p>
          <div className="form">
            <label>Reason</label>
            <div>{Object.entries(ARCHIVE_REASON).map(([v, l]) => (
              <label key={v} className="row"><input type="radio" checked={reason === v} onChange={() => setReason(v)} /> {l}</label>
            ))}</div>
            <label>Note</label><input value={note} onChange={(e) => setNote(e.target.value)} placeholder={reason === 'OTHER' ? 'required' : 'optional'} />
          </div>
        </>
      ) : (
      <div className="form">
        <label>District</label>
        <div className="row">
          {newDistrict !== null ? (
            <span className="row">
              <input value={newDistrict} onChange={(e) => setNewDistrict(e.target.value.toUpperCase())} placeholder="New district name" autoFocus />
              <span className="tag warn">new</span>
              <button className="small link" onClick={() => { setNewDistrict(null); setF({ ...f, district_id: '', area_id: '' }); }}>pick existing</button>
            </span>
          ) : (
            <span className="row">
              <select value={f.district_id} onChange={(e) => setF({ ...f, district_id: e.target.value, area_id: '' })}>
                <option value="">Choose…</option>
                {districts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
              {!store.id && <button className="small secondary" onClick={() => { setNewDistrict(''); setF({ ...f, district_id: NEW_DISTRICT, area_id: '' }); }}>+ New district</button>}
            </span>
          )}
          <label>Area</label>
          {typingArea ? (
            <>
              <input value={newArea} onChange={(e) => setNewArea(e.target.value)} placeholder="New area name" />
              {areas.length > 0 && <button className="small link" onClick={() => setF({ ...f, area_id: '' })}>pick existing</button>}
            </>
          ) : (
            <select value={f.area_id} onChange={set('area_id')} disabled={!f.district_id}>
              <option value="">{f.district_id ? 'Choose…' : 'Choose a district first'}</option>
              {areas.map((a: any) => <option key={a.id} value={a.id}>{a.name}</option>)}
              {f.district_id && <option value={NEW_AREA}>+ New area…</option>}
            </select>
          )}
        </div>
        {typingArea && areas.length === 0 && <><span /><span className="muted">No areas in this district yet. The one you type is added when you save.</span></>}
        <label>Name</label><input value={f.name} onChange={set('name')} autoFocus />
        <label>Address</label><input value={f.address} onChange={set('address')} />
        <label>PIN</label><input value={f.pin} onChange={set('pin')} maxLength={6} inputMode="numeric" />
        <label>Mobile</label><input value={f.mobile} onChange={set('mobile')} />
        <label>GSTIN</label><input value={f.gstin} onChange={set('gstin')} placeholder="optional" />
        <label>Rate tier</label>
        <div className="row">
          {canTier ? <select value={f.rate_tier} onChange={set('rate_tier')}>
            <option value={1}>R1</option><option value={2}>R2</option><option value={3}>R3</option>
          </select> : <span className="muted"><b>R1</b> · an Admin can change it</span>}
          <label>Distance</label>
          <select value={f.distance} onChange={set('distance')}><option>NEAR</option><option>FAR</option></select>
        </div>
      </div>
      )}
    </Modal>
  );
}

const ARCHIVE_REASON: Record<string, string> = { CLOSED: 'Store closed', NOT_ORDERING: 'Not ordering', OTHER: 'Other' };
