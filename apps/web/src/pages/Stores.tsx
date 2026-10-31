import { useState } from 'react';
import { api, num, qs, useLoad } from '../api';
import { Empty, ErrorBox, Loading, Modal, Section, useAction, useCan } from '../components';

export function Stores() {
  const can = useCan();
  const [districtId, setDistrictId] = useState<number | null>(null);
  const [areaId, setAreaId] = useState<number | null>(null);
  const [q, setQ] = useState('');
  const [showInactive, setShowInactive] = useState(false);
  const [editing, setEditing] = useState<any>(null);
  const [naming, setNaming] = useState<{ kind: 'district' | 'area'; id?: number; district_id?: number; name: string; active: boolean } | null>(null);

  const districts = useLoad(() => api('/districts'), []);
  const stores = useLoad(() => api(`/stores${qs({ district_id: districtId, area_id: areaId, q, include_inactive: showInactive })}`),
    [districtId, areaId, q, showInactive]);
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

      <Section title="Stores" actions={can('stores.manage') &&
        <button className="small" onClick={() => setEditing({ name: '', address: '', place: '', pin: '', district_id: districtId ?? '',
          area_id: areaId ?? '', mobile: '', gstin: '', rate_tier: 1, distance: 'NEAR', active: true })}>+ New store</button>}>
        <div className="toolbar">
          <input placeholder="Search name, place or mobile" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 260 }} />
          <label className="row"><input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} /> Show inactive</label>
          <span className="grow" />
          {stores.data && <span className="muted">{stores.data.length} stores</span>}
        </div>
        <Loading loading={stores.loading && !stores.data} error={stores.error} />
        {stores.data && (stores.data.length === 0 ? <Empty /> : (
          <div className="table-wrap">
            <table className="grid">
              <thead><tr><th>Name</th><th>Place</th><th>Area</th><th>District</th><th>Mobile</th><th>GSTIN</th><th>Rate</th><th>Distance</th>{can('stores.manage') && <th />}</tr></thead>
              <tbody>
                {stores.data.map((s: any) => (
                  <tr key={s.id} className={s.active ? '' : 'inactive'}>
                    <td>{s.name}</td><td>{s.place}</td><td>{s.area}</td><td>{s.district}</td><td>{s.mobile}</td><td>{s.gstin}</td>
                    <td>R{s.rate_tier}</td><td>{s.distance}</td>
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

function StoreForm({ store, districts, onClose, onSaved }: { store: any; districts: any[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ ...store });
  const { busy, error, run } = useAction();
  const areas = districts.find((d) => d.id === Number(f.district_id))?.areas ?? [];
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const save = async () => {
    const body = { name: f.name, address: f.address, place: f.place, pin: f.pin, area_id: Number(f.area_id), mobile: f.mobile,
      gstin: f.gstin, rate_tier: Number(f.rate_tier), distance: f.distance, active: f.active };
    const ok = await run(() => store.id ? api(`/stores/${store.id}`, { method: 'PUT', body }) : api('/stores', { body }));
    if (ok) onSaved();
  };
  return (
    <Modal title={store.id ? 'Edit store' : 'New store'} onClose={onClose}
      actions={<><button className="secondary" onClick={onClose}>Cancel</button><button disabled={busy || !f.name || !f.area_id} onClick={save}>Save</button></>}>
      <ErrorBox error={error} />
      <div className="form">
        <label>District</label>
        <div className="row">
          <select value={f.district_id} onChange={(e) => setF({ ...f, district_id: e.target.value, area_id: '' })}>
            <option value="">Choose…</option>
            {districts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
          <label>Area</label>
          <select value={f.area_id} onChange={set('area_id')} disabled={!f.district_id}>
            <option value="">Choose…</option>
            {areas.map((a: any) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </div>
        <label>Name</label><input value={f.name} onChange={set('name')} autoFocus />
        <label>Address</label><input value={f.address} onChange={set('address')} />
        <label>Place</label><input value={f.place} onChange={set('place')} />
        <label>PIN</label><input value={f.pin} onChange={set('pin')} maxLength={6} inputMode="numeric" />
        <label>Mobile</label><input value={f.mobile} onChange={set('mobile')} />
        <label>GSTIN</label><input value={f.gstin} onChange={set('gstin')} placeholder="optional" />
        <label>Rate tier</label>
        <div className="row">
          <select value={f.rate_tier} onChange={set('rate_tier')}>
            <option value={1}>R1</option><option value={2}>R2</option><option value={3}>R3</option>
          </select>
          <label>Distance</label>
          <select value={f.distance} onChange={set('distance')}><option>NEAR</option><option>FAR</option></select>
        </div>
        {store.id && <><label>Active</label><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} style={{ justifySelf: 'start' }} /></>}
      </div>
    </Modal>
  );
}
