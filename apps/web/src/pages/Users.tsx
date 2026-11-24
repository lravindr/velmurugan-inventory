import { useState } from 'react';
import { api, fmtDate, useLoad } from '../api';
import { ErrorBox, Loading, Modal, Section, roleText, useAction, useAuth } from '../components';

export function Users() {
  const { data, loading, error, reload } = useLoad(() => api('/users'), []);
  const [editing, setEditing] = useState<any>(null);
  return (
    <Section title="Users" actions={<button className="small" onClick={() => setEditing({
      full_name: '', username: '', phone: '', role: 'EMPLOYEE', is_sales_rep: false, is_warehouse: true, active: true })}>+ New user</button>}>
      <Loading loading={loading && !data} error={error} />
      {data && (
        <div className="table-wrap">
          <table className="grid">
            <thead><tr><th>Name</th><th>Username</th><th>Phone</th><th>Role</th><th>Since</th><th>Status</th><th /></tr></thead>
            <tbody>
              {data.map((u: any) => (
                <tr key={u.id} className={u.active ? '' : 'inactive'}>
                  <td>{u.full_name}</td><td>{u.username}</td><td>{u.phone}</td><td>{roleText(u)}</td>
                  <td>{fmtDate(u.created_at)}</td>
                  <td>{u.active ? <span className="tag ok">active</span> : <span className="tag grey">deactivated</span>}</td>
                  <td><button className="small secondary" onClick={() => setEditing(u)}>Edit</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && <UserForm user={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}
    </Section>
  );
}

function UserForm({ user, onClose, onSaved }: { user: any; onClose: () => void; onSaved: () => void }) {
  const { me } = useAuth();
  const [f, setF] = useState({ ...user, username: user.username ?? '', phone: user.phone ?? '', password: '' });
  const { busy, error, run } = useAction();
  const save = async () => {
    const body = {
      full_name: f.full_name, role: f.role, active: f.active,
      is_sales_rep: f.role === 'EMPLOYEE' && f.is_sales_rep, is_warehouse: f.role === 'EMPLOYEE' && f.is_warehouse,
      username: f.username || null, phone: f.phone || null,
      password: f.password ? f.password : undefined,
    };
    const ok = await run(() => user.id ? api(`/users/${user.id}`, { method: 'PUT', body }) : api('/users', { body }));
    if (ok) onSaved();
  };
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  return (
    <Modal title={user.id ? 'Edit user' : 'New user'} onClose={onClose}
      actions={<><button className="secondary" onClick={onClose}>Cancel</button><button disabled={busy || !f.full_name} onClick={save}>Save</button></>}>
      <ErrorBox error={error} />
      <div className="form">
        <label>Full name</label><input value={f.full_name} onChange={set('full_name')} autoFocus />
        <label>Role</label>
        <select value={f.role} onChange={set('role')} disabled={user.id === me.user.id}>
          <option value="SUPER_ADMIN">Super Admin</option><option value="SALES_ADMIN">Sales Admin</option><option value="EMPLOYEE">Employee</option>
        </select>
        {f.role === 'EMPLOYEE' && <>
          <label>Responsibilities</label>
          <div className="row">
            <label className="row"><input type="checkbox" checked={f.is_sales_rep} onChange={set('is_sales_rep')} /> Sales Rep</label>
            <label className="row"><input type="checkbox" checked={f.is_warehouse} onChange={set('is_warehouse')} /> Warehouse</label>
          </div>
        </>}
        <label>Phone</label><input value={f.phone} onChange={set('phone')} placeholder="optional" inputMode="numeric" maxLength={10} />
        <label>Username</label><input value={f.username} onChange={set('username')} autoComplete="off" />
        <label>{user.id ? 'New password' : 'Password'}</label>
        <input type="password" value={f.password} onChange={set('password')} placeholder={user.id ? 'leave empty to keep' : 'at least 6 characters'} autoComplete="new-password" />
        {user.id && user.id !== me.user.id && <>
          <label>Active</label><input type="checkbox" checked={f.active} onChange={set('active')} style={{ justifySelf: 'start' }} />
        </>}
      </div>
    </Modal>
  );
}
