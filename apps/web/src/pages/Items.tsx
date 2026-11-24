import { useState } from 'react';
import { api, num, qs, useLoad } from '../api';
import { Empty, ErrorBox, GroupSelect, Loading, Modal, NumberInput, Section, useAction, useCan } from '../components';

export function Items() {
  const can = useCan();
  const [manufacturerId, setManufacturerId] = useState<number | null>(null);
  const [group, setGroup] = useState('');
  const [q, setQ] = useState('');
  const [showInactive, setShowInactive] = useState(false);
  const [editing, setEditing] = useState<any>(null);
  const [editingMf, setEditingMf] = useState<any>(null);
  const [addingMrp, setAddingMrp] = useState<any>(null);

  const mfs = useLoad(() => api('/manufacturers'), []);
  const items = useLoad(() => api(`/items${qs({ manufacturer_id: manufacturerId, item_group: group, q, include_inactive: showInactive })}`),
    [manufacturerId, group, q, showInactive]);
  const reloadAll = () => { mfs.reload(); items.reload(); };

  return (
    <div className="grid2">
      <Section title="Manufacturers" flush actions={can('items.manage') &&
        <button className="small" onClick={() => setEditingMf({ name: '', active: true })}>+ New</button>}>
        <div className="table-wrap">
          <table className="grid">
            <tbody>
              <tr className={'click' + (manufacturerId === null ? ' selected' : '')} onClick={() => setManufacturerId(null)}>
                <td><b>All</b></td><td />
              </tr>
              {mfs.data?.map((m: any) => (
                <tr key={m.id} className={'click' + (manufacturerId === m.id ? ' selected' : '') + (m.active ? '' : ' inactive')}
                  onClick={() => setManufacturerId(m.id)} onDoubleClick={() => can('items.manage') && setEditingMf(m)}>
                  <td>{m.name}</td><td className="n">{num(m.item_count)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Section title="Items" actions={can('items.manage') &&
        <button className="small" onClick={() => setEditing({ manufacturer_id: manufacturerId ?? '', name: '', unit: 'BOX', content: '',
          item_group: '', min_stock: null, active: true })}>+ New item</button>}>
        <div className="toolbar">
          <GroupSelect manufacturerId={manufacturerId} value={group} onChange={setGroup} />
          <input placeholder="Search item" value={q} onChange={(e) => setQ(e.target.value)} />
          <label className="row"><input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} /> Show inactive</label>
          <span className="grow" />
          {can('items.manage') && <span className="muted">Double-click a manufacturer to rename it.</span>}
        </div>
        <Loading loading={items.loading && !items.data} error={items.error} />
        {items.data && (items.data.length === 0 ? <Empty /> : (
          <div className="table-wrap">
            <table className="grid">
              <thead><tr><th>Company</th><th>Item</th><th>Unit</th><th>Content</th><th>Group</th><th className="n">Min stock</th><th>MRPs</th>{can('items.manage') && <th />}</tr></thead>
              <tbody>
                {items.data.map((i: any) => (
                  <tr key={i.id} className={i.active ? '' : 'inactive'}>
                    <td>{i.manufacturer}</td><td>{i.name}</td><td>{i.unit}</td><td>{i.content}</td><td>{i.item_group}</td>
                    <td className="n">{i.min_stock ?? ''}</td>
                    <td>{i.skus.map((s: any) => (
                      <span key={s.id} className={'tag ' + (s.rated ? 'ok' : 'warn')} style={{ marginRight: 4 }} title={s.rated ? 'Rates set' : 'Rates not set'}>₹{num(s.mrp)}</span>
                    ))}</td>
                    {can('items.manage') && <td className="row">
                      <button className="small secondary" onClick={() => setEditing(i)}>Edit</button>
                      <button className="small secondary" onClick={() => setAddingMrp(i)}>+ MRP</button>
                    </td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      </Section>

      {editing && <ItemForm item={editing} manufacturers={mfs.data ?? []} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reloadAll(); }} />}
      {editingMf && <ManufacturerForm m={editingMf} onClose={() => setEditingMf(null)} onSaved={() => { setEditingMf(null); reloadAll(); }} />}
      {addingMrp && <MrpForm item={addingMrp} onClose={() => setAddingMrp(null)} onSaved={() => { setAddingMrp(null); items.reload(); }} />}
    </div>
  );
}

function ItemForm({ item, manufacturers, onClose, onSaved }: { item: any; manufacturers: any[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ ...item, min_stock: item.min_stock ?? '' });
  const { busy, error, run } = useAction();
  // Group is required on new items; old imported items without one can still be edited (API enforces the same).
  const needsGroup = !f.item_group.trim() && (!item.id || !!item.item_group);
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
    <Modal title={item.id ? 'Edit item' : 'New item'} onClose={onClose}
      actions={<><button className="secondary" onClick={onClose}>Cancel</button><button disabled={busy || !f.name || !f.manufacturer_id || needsGroup} onClick={save}>Save</button></>}>
      <ErrorBox error={error} />
      <div className="form">
        <label>Manufacturer</label>
        <select value={f.manufacturer_id} onChange={(e) => setF({ ...f, manufacturer_id: e.target.value })}>
          <option value="">Choose…</option>
          {manufacturers.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
        </select>
        <label>Item name</label><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus />
        <label>Unit</label><input value={f.unit} onChange={(e) => setF({ ...f, unit: e.target.value })} placeholder="BOX" />
        <label>Content</label><input value={f.content} onChange={(e) => setF({ ...f, content: e.target.value })} placeholder="12 JAR" />
        <label>Group *</label><input value={f.item_group} onChange={(e) => setF({ ...f, item_group: e.target.value })} placeholder="e.g. Double Egg" list="item-groups" />
        <datalist id="item-groups">{groups.data?.map((g: any) => <option key={g.name} value={g.name} />)}</datalist>
        <label>Minimum stock</label><NumberInput className="" value={f.min_stock} onChange={(v) => setF({ ...f, min_stock: v })} placeholder="boxes, optional" />
        <label>Active</label><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} style={{ justifySelf: 'start' }} />
      </div>
    </Modal>
  );
}

function ManufacturerForm({ m, onClose, onSaved }: { m: any; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(m.name);
  const [active, setActive] = useState(m.active);
  const { busy, error, run } = useAction();
  const save = async () => {
    const ok = await run(() => m.id ? api(`/manufacturers/${m.id}`, { method: 'PUT', body: { name, active } }) : api('/manufacturers', { body: { name } }));
    if (ok) onSaved();
  };
  return (
    <Modal title={m.id ? 'Edit manufacturer' : 'New manufacturer'} onClose={onClose}
      actions={<><button className="secondary" onClick={onClose}>Cancel</button><button disabled={busy || !name} onClick={save}>Save</button></>}>
      <ErrorBox error={error} />
      <div className="form">
        <label>Name</label><input value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        {m.id && <><label>Active</label><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} style={{ justifySelf: 'start' }} /></>}
      </div>
    </Modal>
  );
}

function MrpForm({ item, onClose, onSaved }: { item: any; onClose: () => void; onSaved: () => void }) {
  const [mrp, setMrp] = useState('');
  const { busy, error, run } = useAction();
  const save = async () => {
    const ok = await run(() => api('/skus', { body: { item_id: item.id, mrp: Number(mrp) } }));
    if (ok) onSaved();
  };
  return (
    <Modal title={`Add MRP · ${item.name}`} onClose={onClose}
      actions={<><button className="secondary" onClick={onClose}>Cancel</button><button disabled={busy || !(Number(mrp) > 0)} onClick={save}>Add</button></>}>
      <ErrorBox error={error} />
      <p className="muted" style={{ marginTop: 0 }}>Optional: MRPs are also created automatically when stock is received. Set its rates in Rate Update.</p>
      <div className="form"><label>MRP (₹)</label><NumberInput className="" decimals={2} value={mrp} onChange={setMrp} autoFocus /></div>
    </Modal>
  );
}
