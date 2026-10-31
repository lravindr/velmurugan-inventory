import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ADMIN, startTestApp, type TestApp } from './helpers.js';

let t: TestApp;
before(async () => { t = await startTestApp(); });
after(async () => { await t.close(); });

describe('sign-in', () => {
  it('rejects a wrong password and an unknown user with the same message', async () => {
    const wrong = await t.call('POST', '/auth/login', { body: { username: ADMIN.username, password: 'nope' } });
    const unknown = await t.call('POST', '/auth/login', { body: { username: 'ghost', password: 'nope' } });
    assert.equal(wrong.status, 401);
    assert.equal(unknown.status, 401);
    assert.equal(wrong.body.error, unknown.body.error, 'must not reveal which usernames exist');
  });

  it('treats the username case-insensitively', async () => {
    const r = await t.call('POST', '/auth/login', { body: { username: 'SuperAdmin', password: ADMIN.password, mobile: true } });
    assert.equal(r.status, 200);
  });

  it('gives the Android app a token and no cookie', async () => {
    const r = await t.call('POST', '/auth/login', { body: { ...ADMIN, mobile: true } });
    assert.equal(r.status, 200);
    assert.match(r.body.token, /^[0-9a-f]{64}$/);
    assert.equal(r.headers['set-cookie'], undefined);
    const me = await t.get('/auth/me', r.body.token);
    assert.equal(me.status, 200);
    assert.equal(me.body.user.username, ADMIN.username);
  });

  it('gives the browser an httpOnly cookie and never the token in the body', async () => {
    const r = await t.call('POST', '/auth/login', { body: ADMIN });
    assert.equal(r.status, 200);
    assert.equal(r.body.token, undefined);
    const cookie = String(r.headers['set-cookie']);
    assert.match(cookie, /sid=[0-9a-f]{64}/);
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /SameSite=Lax/i);
    const me = await t.call('GET', '/auth/me', { cookie: cookie.split(';')[0] });
    assert.equal(me.status, 200);
  });

  it('lists every capability for a Super Admin', async () => {
    const me = await t.get('/auth/me', t.adminToken);
    for (const cap of ['users.manage', 'rates.manage', 'stock.adjust', 'stock.receive', 'cost.view', 'import']) {
      assert.ok(me.body.caps.includes(cap), cap);
    }
  });
});

describe('sessions', () => {
  it('requires a session for private routes', async () => {
    assert.equal((await t.call('GET', '/auth/me')).status, 401);
    assert.equal((await t.get('/auth/me', 'f'.repeat(64))).status, 401);
    assert.equal((await t.get('/stock', 'not-a-token')).status, 401);
  });

  it('ends the session on sign-out', async () => {
    const token = await t.login(ADMIN.username, ADMIN.password);
    assert.equal((await t.post('/auth/logout', token)).status, 200);
    assert.equal((await t.get('/auth/me', token)).status, 401);
  });

  it('rejects an expired session', async () => {
    const token = await t.login(ADMIN.username, ADMIN.password);
    await t.sql("UPDATE user_session SET expires_at = now() - interval '1 minute' WHERE id = $1", [token]);
    assert.equal((await t.get('/auth/me', token)).status, 401);
  });

  it('keeps mobile sessions for 7 days and browser sessions for 12 hours', async () => {
    const token = await t.login(ADMIN.username, ADMIN.password);
    const [m] = await t.sql("SELECT extract(epoch FROM expires_at - created_at) / 3600 AS h FROM user_session WHERE id = $1", [token]);
    assert.equal(Math.round(m.h), 24 * 7);
    const r = await t.call('POST', '/auth/login', { body: ADMIN });
    const sid = String(r.headers['set-cookie']).match(/sid=([0-9a-f]+)/)![1];
    const [b] = await t.sql("SELECT extract(epoch FROM expires_at - created_at) / 3600 AS h FROM user_session WHERE id = $1", [sid]);
    assert.equal(Math.round(b.h), 12);
  });

  it('signs out and blocks a user when they are deactivated', async () => {
    const wh = await t.makeUser('WAREHOUSE');
    assert.equal((await t.get('/auth/me', wh.token)).status, 200);
    const r = await t.put(`/users/${wh.id}`, t.adminToken, {
      full_name: wh.username, username: wh.username, role: 'EMPLOYEE', is_warehouse: true, active: false,
    });
    assert.equal(r.status, 200);
    assert.equal((await t.get('/auth/me', wh.token)).status, 401, 'existing session must stop working');
    const again = await t.call('POST', '/auth/login', { body: { username: wh.username, password: wh.password } });
    assert.equal(again.status, 401);
  });

  it('does not let a sales rep sign in with a password (they use OTP)', async () => {
    const rep = await t.makeUser('REP');
    const [u] = await t.sql('SELECT username, password_hash FROM app_user WHERE id = $1', [rep.id]);
    assert.equal(u.username, null);
    assert.equal(u.password_hash, null);
  });

  it('records each sign-in in the activity log', async () => {
    const before = (await t.sql("SELECT count(*)::int AS n FROM audit_log WHERE action = 'LOGIN'"))[0].n;
    await t.login(ADMIN.username, ADMIN.password);
    const after = (await t.sql("SELECT count(*)::int AS n FROM audit_log WHERE action = 'LOGIN'"))[0].n;
    assert.equal(after, before + 1);
  });
});

describe('change password', () => {
  it('needs the current password, then only the new one works', async () => {
    const u = await t.makeUser('SALES_ADMIN');
    assert.equal((await t.post('/auth/password', u.token, { current: 'wrong', next: 'newpass1' })).status, 400);
    assert.equal((await t.post('/auth/password', u.token, { current: u.password, next: 'short' })).status, 400);
    assert.equal((await t.post('/auth/password', u.token, { current: u.password, next: 'newpass1' })).status, 200);
    assert.equal((await t.call('POST', '/auth/login', { body: { username: u.username, password: u.password } })).status, 401);
    assert.equal((await t.call('POST', '/auth/login', { body: { username: u.username, password: 'newpass1' } })).status, 200);
  });
});
