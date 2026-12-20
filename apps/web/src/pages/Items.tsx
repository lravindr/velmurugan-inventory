import { Link } from 'react-router-dom';
import { useState } from 'react';
import { api, num, qs, useLoad } from '../api';
import { Empty, ErrorBox, GroupSelect, Loading, Modal, NumberInput, Section, useAction, useCan, ItemPackInput, PackagingSelect, useItemUnits } from '../components';

export function Items() {
  const can = useCan();
  const [manufacturerId, setManufacturerId] = useState<number | null>(null);
  const [group, setGroup] = useState('');
  const [q, setQ] = useState('');
  const [showInactive, setShowInactive] = useState(false);
  const [editing, setEditing] = useState<any>(null);
  const [editingMf, setEditingMf] = useState<any>(null);
  const [ungrouped, setUngrouped] = useState(false);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const grouping = can('items.group');

  const mfs = useLoad(() => api('/manufacturers'), []);
  const items = useLoad(() => api(`/items${qs({ manufacturer_id: manufacturerId, item_group: ungrouped ? '' : group, q, include_inactive: showInactive, ungrouped })}`),
    [manufacturerId, group, q, showInactive, ungrouped]);
  const reloadAll = () => { mfs.reload(); items.reload(); setPicked(new Set()); };
  const list: any[] = items.data ?? [];
  const allPicked = list.length > 0 && list.every((i) => picked.has(i.id));
  const toggle = (id: number) => setPicked((p) => { const n = new Set(p); n.has(id) ? n.delete(id) : n.add(id); return n; });

  return (
    <div className="grid2">
      <Section title="Manufacturers" flush>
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

      <Section title="Items" actions={can('stock.receive') && <span className="muted">New manufacturers, items and MRPs are added on <Link to="/receive">Receive</Link>.</span>}>
        <div className="toolbar">
          {!ungrouped && <GroupSelect manufacturerId={manufacturerId} value={group} onChange={setGroup} />}
          <input placeholder="Search item" value={q} onChange={(e) => setQ(e.target.value)} />
          <label className="row"><input type="checkbox" checked={ungrouped} onChange={(e) => { setUngrouped(e.target.checked); setPicked(new Set()); }} /> Ungrouped only</label>
          <label className="row"><input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} /> Show inactive</label>
          <span className="grow" />
          {can('items.manage') && <span className="muted">Double-click a manufacturer to retire or restore it.</span>}
        </div>
        {grouping && <SetGroup ids={[...picked]} manufacturerId={manufacturerId} onDone={reloadAll} />}
        <Loading loading={items.loading && !items.data} error={items.error} />
        {items.data && (items.data.length === 0 ? <Empty /> : (
          <div className="table-wrap">
            <table className="grid">
              <thead><tr>{grouping && <th><input type="checkbox" checked={allPicked} aria-label="Select all"
                onChange={() => setPicked(allPicked ? new Set() : new Set(list.map((i) => i.id)))} /></th>}<th>Company</th><th>Item</th><th>Packaging</th><th>Item pack</th><th>Group</th><th className="n">Min stock</th><th>MRPs</th>{can('items.manage') && <th />}</tr></thead>
              <tbody>
                {items.data.map((i: any) => (
                  <tr key={i.id} className={(i.active ? '' : 'inactive') + (picked.has(i.id) ? ' ok' : '')}>
                    {grouping && <td><input type="checkbox" checked={picked.has(i.id)} onChange={() => toggle(i.id)} aria-label={`Select ${i.name}`} /></td>}
                    <td>{i.manufacturer}</td><td>{i.name}</td><td>{i.unit}</td><td>{i.content}</td><td>{i.item_group || <span className="muted">—</span>}</td>
                    <td className="n">{i.min_stock ?? ''}</td>
                    <td>{i.skus.map((s: any) => (
                      <span key={s.id} className={'tag ' + (s.rated ? 'ok' : 'warn')} style={{ marginRight: 4 }} title={s.rated ? 'Rates set' : 'Rates not set'}>₹{num(s.mrp)}</span>
                    ))}</td>
                    {can('items.manage') && <td className="row">
                      <button className="small secondary" onClick={() => setEditing(i)}>Edit</button>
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
    </div>
  );
}

/** Grouping (R11d): give the ticked items a group, change it, or clear it. Suggests the company's existing groups. */
function SetGroup({ ids, manufacturerId, onDone }: { ids: number[]; manufacturerId: number | null; onDone: () => void }) {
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

function ItemForm({ item, manufacturers, onClose, onSaved }: { item: any; manufacturers: any[]; onClose: () => void; onSaved: () => void }) {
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
    <Modal title="Edit item" onClose={onClose}
      actions={<><button className="secondary" onClick={onClose}>Cancel</button><button disabled={busy || !f.name || !f.manufacturer_id} onClick={save}>Save</button></>}>
      <ErrorBox error={error} />
      <div className="form">
        <label>Manufacturer</label><b>{manufacturers.find((m) => m.id === Number(f.manufacturer_id))?.name}</b>
        <label>Item name</label><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus />
        <label>Packaging</label><span><PackagingSelect value={f.unit} units={units} onChange={(v) => setF({ ...f, unit: v })} /></span>
        <label>Item pack</label><span><ItemPackInput value={f.content} units={units} onChange={(v) => setF({ ...f, content: v })} /></span>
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
