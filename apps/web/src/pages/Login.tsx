import { useState, type FormEvent } from 'react';
import { api } from '../api';
import { ErrorBox, useAction } from '../components';

export function Login({ onLogin }: { onLogin: () => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const { busy, error, run } = useAction();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const ok = await run(() => api('/auth/login', { body: { username, password } }));
    if (ok) onLogin();
  };

  return (
    <div className="login">
      <div className="logo"><b>VELMURUGAN AGENCIES</b><div>A Distribution So Desirable</div></div>
      <form className="section" onSubmit={submit} style={{ borderRadius: '0 0 6px 6px' }}>
        <div className="body">
          <ErrorBox error={error} />
          <div className="form">
            <label htmlFor="u">Username</label>
            <input id="u" value={username} onChange={(e) => setUsername(e.target.value)} autoFocus autoComplete="username" />
            <label htmlFor="p">Password</label>
            <input id="p" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
            <span />
            <button type="submit" disabled={busy || !username || !password}>{busy ? 'Signing in…' : 'Sign in'}</button>
          </div>
          <p className="muted" style={{ fontSize: 12, marginBottom: 0 }}>Sales reps will sign in with a phone OTP (coming in Milestone 2).</p>
        </div>
      </form>
    </div>
  );
}
