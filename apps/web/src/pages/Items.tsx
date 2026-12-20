import { useState } from 'react';
import { api, num, qs, useLoad } from '../api';
import { ErrorBox, Loading, Modal, NumberInput, useAction, useCan, ItemPackInput, PackagingSelect, useItemUnits } from '../components';

/** The manufacturers list (Inventory → Manufacturers): a Super Admin retires or restores one. */
export function Manufacturers({ onClose, onChanged }: { onClose: () => void; onChanged: () => void }) {
  const can = useCan();
  const mfs = useLoad(() => api('/manufacturers'), []);
  const [editing, setEditing] = useState<any>(null);
  return (
    <Modal title="Manufacturers" onClose={onClose}>
      <p className="muted" style={{ marginTop: 0 }}>New manufacturers, items and MRPs are added on Receive.
        {can('items.manage') && ' Click a manufacturer to retire or restore it.'}</p>
      <Loading loading={mfs.loading && !mfs.data} error={mfs.error} />
      <div className="table-wrap" style={{ maxHeight: '60vh' }}>
        <table className="grid">
          <thead><tr><th>Manufacturer</th><th className="n">Items</th><th /></tr></thead>
          <tbody>
            {mfs.data?.map((m: any) => (
              <tr key={m.id} className={(can('items.manage') ? 'click' : '') + (m.active ? '' : ' inactive')}
                onClick={() => can('items.manage') && setEditing(m)}>
                <td>{m.name}</td><td className="n">{num(m.item_count)}</td><td>{m.active ? '' : <span className="tag warn">retired</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {editing && <ManufacturerForm m={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); mfs.reload(); onChanged(); }} />}
    </Modal>
  );
}

/** Grouping (R11d): give the ticked items a group, change it, or clear it. Suggests the company's existing groups. */
export function SetGroup({ ids, manufacturerId, onDone }: { ids: number[]; manufacturerId: number | null; onDone: () => void }) {
  const [name, setName] = useState('');
  const { busy, error, run } = useAction();
  const groups = useLoad(() => api(`/item-groups${qs({ manufacturer_id: manufacturerId })}`), [manufacturerId]);
  const apply = async (item_group: string) => {
    if (await run(() => api('/items/group', { method: 'PUT', body: { item_ids: ids, item_group } }))) { setName(''); onDone(); }
  };
  return (
    <>
      <ErrorBox error={error} />
      <div className="toolbar" style={{ background: 'var(--soft, #f6f6f6)', padding: 8, borderRadius: 6 }}>
        <b>{ids.length === 0 ? 'Tick items to group them' : `${num(ids.length)} item(s) ticked`}</b>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Group name, e.g. Double Egg" list="set-groups" disabled={ids.length === 0} style={{ width: 240 }} />
        <datalist id="set-groups">{[...new Set<string>((groups.data ?? []).map((g: any) => g.name))].map((g) => <option key={g} value={g} />)}</datalist>
        <button className="small" disabled={busy || ids.length === 0 || !name.trim()} onClick={() => apply(name.trim())}>Set group</button>
        <button className="small secondary" disabled={busy || ids.length === 0} onClick={() => apply('')}>Clear group</button>
      </div>
    </>
  );
}

export function ItemForm({ item, manufacturers, onClose, onSaved }: { item: any; manufacturers: any[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ ...item, min_stock: item.min_stock ?? '' });
  const { busy, error, run } = useAction();
  const units = useItemUnits();
  // Admins and Super Admins can change the group at any time (R11d).
  // Suggest the manufacturer's existing groups so "Double Egg" isn't retyped as "Double egg".
  const groups = useLoad(() => (f.manufacturer_id ? api(`/item-groups${qs({ manufacturer_id: f.manufacturer_id })}`) : Promise.resolve([])),
    [f.manufacturer_id]);
  const save = async () => {
    const body = { manufacturer_id: Number(f.manufacturer_id), name: f.name, unit: f.unit, content: f.content,
      item_group: f.item_group, min_stock: f.min_stock === '' ? null : Number(f.min_stock), active: f.active };
    const ok = await run(() => item.id ? api(`/items/${item.id}`, { method: 'PUT', body }) : api('/items', { body }));
    if (ok) onSaved();
  };
  return (
    <Modal title="Edit product" onClose={onClose}
      actions={<><button className="secondary" onClick={onClose}>Cancel</button><button disabled={busy || !f.name || !f.manufacturer_id} onClick={save}>Save</button></>}>
      <ErrorBox error={error} />
      <div className="form">
        <label>Manufacturer</label><b>{manufacturers.find((m) => m.id === Number(f.manufacturer_id))?.name}</b>
        <label>Item name</label><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus />
        <label>Packaging</label><span><PackagingSelect value={f.unit} units={units} onChange={(v) => setF({ ...f, unit: v })} /></span>
        <label>Unit</label><span><ItemPackInput value={f.content} units={units} onChange={(v) => setF({ ...f, content: v })} /></span>
        <label>Group</label>
        <input value={f.item_group} onChange={(e) => setF({ ...f, item_group: e.target.value })} placeholder="e.g. Double Egg" list="item-groups" />
        <datalist id="item-groups">{groups.data?.map((g: any) => <option key={g.name} value={g.name} />)}</datalist>
        <label>Minimum stock</label><NumberInput className="" value={f.min_stock} onChange={(v) => setF({ ...f, min_stock: v })} placeholder="units, optional" />
        <label>Active</label><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} style={{ justifySelf: 'start' }} />
      </div>
    </Modal>
  );
}

function ManufacturerForm({ m, onClose, onSaved }: { m: any; onClose: () => void; onSaved: () => void }) {
  const [active, setActive] = useState(m.active);
  const { busy, error, run } = useAction();
  const save = async () => {
    const ok = await run(() => api(`/manufacturers/${m.id}`, { method: 'PUT', body: { active } }));
    if (ok) onSaved();
  };
  return (
    <Modal title={m.name} onClose={onClose}
      actions={<><button className="secondary" onClick={onClose}>Cancel</button><button disabled={busy} onClick={save}>Save</button></>}>
      <ErrorBox error={error} />
      <div className="form">
        <label>Active</label><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} style={{ justifySelf: 'start' }} />
        <span /><span className="muted">An inactive manufacturer's items can't be ordered. Names can't be changed.</span>
      </div>
    </Modal>
  );
}
