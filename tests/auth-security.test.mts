import assert from 'node:assert/strict';
import test from 'node:test';
import bcrypt from 'bcryptjs';
import { memoryDatabase } from './helpers/memory-db.mts';
import { sign } from 'hono/jwt';
import { replaceUserPassword } from '../apps/api/src/passwords.ts';
import { loginSchema, fingerprint, accountAttemptKeys } from '../apps/api/src/security.ts';

process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/test';
process.env.JWT_SECRET = 'security-test-secret';
const { app, prisma } = await import('../apps/api/src/index.ts');
const password = 'testPassword123!';
const passwordHash = await bcrypt.hash(password, 4);

function fixture(t) {
  const f = memoryDatabase(t, prisma, { app });
  const company = f.db.company[0];
  const user = f.addUser({ passwordHash, code: company.code, loginId: 'test-user' });
  const collection = model => ({
    get size() { return f.db[model].length; },
    get: key => f.db[model].find(row => (row.key ?? row.id) === key),
    has: key => f.db[model].some(row => (row.key ?? row.id) === key),
    set: (key, row) => { f.db[model].push({ id: key, key, ...row }); },
    delete: key => { f.db[model] = f.db[model].filter(row => (row.key ?? row.id) !== key); },
    clear: () => { f.db[model] = []; },
    values: () => f.db[model].values(),
  });
  const login = (body = { companyCode: company.code, loginId: user.loginId, password }, origin = 'http://localhost:5173') => f.request('/auth/login', body, 'POST', '', origin);
  const request = (cookie, path = '/auth/me', method = 'GET', origin = 'http://localhost:5173') => f.request(path, undefined, method, cookie, origin);
  const changePassword = (cookie, body, origin = 'http://localhost:5173') => f.request('/auth/password', body, 'PUT', cookie, origin);
  return { ...f, company, get user() { return f.db.user.find(row=>row.id===user.id); }, sessions: collection('authSession'), counters: collection('loginAttempt'), login, request, changePassword, mock: (object,key,fn) => f.patch(object,key,fn) };
}

test('credentials reject full-width characters, whitespace and invalid lengths without normalizing passwords', () => {
  for (const companyCode of ['ＡBC', '会社', 'abc def', 'abc ', '', 'a'.repeat(51)]) {
    assert.equal(loginSchema.safeParse({ companyCode, password }).success, false);
  }
  for (const value of ['ｐassword123', 'password１２３', 'password 123', 'password\n123', 'short', 'a'.repeat(73)]) {
    assert.equal(loginSchema.safeParse({ companyCode: 'valid_ID-1', loginId: 'test-user', password: value }).success, false);
  }
  assert.equal(loginSchema.safeParse({ companyCode: 'valid_ID-1', loginId: 'test-user', password: 'abc!@#$%^&*()123' }).success, true);
});

test('login sends an HttpOnly SameSite cookie, hides credentials, and logout revokes copied cookies', async t => {
  const f = fixture(t);
  const response = await f.login();
  assert.equal(response.status, 200);
  const header = response.headers.get('Set-Cookie');
  assert.match(header, /HttpOnly/i); assert.match(header, /SameSite=Lax/i);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  const body = await response.json();
  assert.equal(body.token, undefined); assert.equal(body.company.passwordHash, undefined);
  const cookie = header.split(';')[0];
  assert.equal((await f.request(cookie)).status, 200);
  assert.equal((await f.request(cookie, '/auth/logout', 'POST')).status, 204);
  assert.equal((await f.request(cookie)).status, 401);
});

test('password changes invalidate existing sessions and old stateless tokens are rejected', async t => {
  const f = fixture(t);
  const cookie = (await f.login()).headers.get('Set-Cookie').split(';')[0];
  f.user.passwordHash = 'changed-hash';
  assert.equal((await f.request(cookie)).status, 401);
  const old = await sign({ sub: '1', exp: Math.floor(Date.now()/1000)+1000 }, process.env.JWT_SECRET);
  assert.equal((await app.request('/auth/me', { headers: { Authorization: `Bearer ${old}` } })).status, 401);
});

test('five failed attempts block further attempts; expiration allows login and success resets the account counter', async t => {
  const f = fixture(t);
  for (let i=0; i<5; i++) assert.equal((await f.login({ companyCode: f.company.code, loginId: f.user.loginId, password: 'wrongPassword123' })).status, 401);
  const blocked = await f.login();
  assert.equal(blocked.status, 429); assert.ok(Number(blocked.headers.get('Retry-After')) > 0);
  const key = accountAttemptKeys(f.company.code,f.user.loginId,f.user.id,process.env.JWT_SECRET)[0];
  f.counters.get(key).expiresAt = new Date(Date.now()-1);
  assert.equal((await f.login()).status, 200);
  assert.equal(f.counters.has(key), false);
});

test('concurrent failures share the account budget and invalid requests share the connection budget', async t => {
  const f = fixture(t);
  const responses = await Promise.all(Array.from({length:6}, () => f.login({ companyCode: f.company.code, loginId: f.user.loginId, password: 'wrongPassword123' })));
  assert.equal(responses.filter(r => r.status === 401).length, 5);
  assert.equal(responses.filter(r => r.status === 429).length, 1);
  f.counters.clear();
  for (let i=0; i<50; i++) assert.equal((await f.login({ companyCode:'全角',password })).status, 400);
  assert.equal((await f.login()).status, 429);
});

test('untrusted origins and originless cookie writes are rejected; oversized requests are refused', async t => {
  const f = fixture(t);
  assert.equal((await f.login(undefined,'https://evil.example')).status, 403);
  const cookie = (await f.login()).headers.get('Set-Cookie').split(';')[0];
  assert.equal((await f.request(cookie, '/auth/logout', 'POST', 'https://evil.example')).status, 403);
  assert.equal((await app.request('/auth/logout', { method:'POST',headers:{Cookie:cookie} })).status, 403);
  assert.equal((await f.request(cookie)).status, 200);
  const oversized = await app.request('/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({companyCode:'x',password:'a'.repeat(20000)})});
  assert.equal(oversized.status, 413);
});

test('a session cannot be reused as another company and expired sessions are rejected', async t => {
  const f = fixture(t);
  const cookie = (await f.login()).headers.get('Set-Cookie').split(';')[0];
  const row = [...f.sessions.values()][0];
  row.companyId = 2;
  assert.equal((await f.request(cookie)).status,401);
  row.companyId = 1; row.expiresAt = new Date(Date.now()-1);
  assert.equal((await f.request(cookie)).status,401);
});


test('authenticated password change updates only that person, revokes all their sessions and accepts only the new password', async t => {
  const f = fixture(t);
  const first = (await f.login()).headers.get('Set-Cookie').split(';')[0];
  const second = (await f.login()).headers.get('Set-Cookie').split(';')[0];
  f.sessions.set('other-company-session', { id: 'other-company-session', companyId: 2, userId: 'other-user', expiresAt: new Date(Date.now()+100000) });
  const changed = await f.changePassword(first, { currentPassword: password, newPassword: 'newTestPassword456!', companyId: 2 });
  assert.equal(changed.status, 204);
  assert.match(changed.headers.get('Set-Cookie'), /Max-Age=0/);
  assert.equal(await bcrypt.compare('newTestPassword456!', f.user.passwordHash), true);
  assert.equal(f.sessions.has('other-company-session'), true);
  assert.equal(f.sessions.size, 1);
  assert.equal((await f.request(first)).status, 401);
  assert.equal((await f.request(second)).status, 401);
  assert.equal((await f.login()).status, 401);
  assert.equal((await f.login({ companyCode: f.company.code, loginId: f.user.loginId, password: 'newTestPassword456!' })).status, 200);
});


test('password change rejects invalid credentials, reused passwords, missing sessions and foreign origins without changing data', async t => {
  const f=fixture(t);
  const cookie=(await f.login()).headers.get('Set-Cookie').split(';')[0];
  const input={ currentPassword: password, newPassword: 'newTestPassword456!' };
  assert.equal((await f.changePassword('',input)).status,401);
  assert.equal((await f.changePassword(cookie,input,'https://evil.example')).status,403);
  assert.equal((await app.request('/auth/password',{method:'PUT',headers:{Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify(input)})).status,403);
  for(const value of ['short','a'.repeat(73),'password 123','ｐassword123']) {
    const response=await f.changePassword(cookie,{...input,newPassword:value});
    assert.equal(response.status,400);assert.ok(!(await response.text()).includes(value));
  }
  assert.equal((await f.changePassword(cookie,{...input,currentPassword:'wrongPassword123'})).status,400);
  assert.equal((await f.changePassword(cookie,{...input,newPassword:password})).status,400);
  assert.equal(f.user.passwordHash,passwordHash);
  assert.equal((await f.request(cookie)).status,200);
});

test('wrong current passwords share a five-attempt personal budget and expiration allows changing again', async t => {
  const f=fixture(t);
  const first=(await f.login()).headers.get('Set-Cookie').split(';')[0];
  const second=(await f.login()).headers.get('Set-Cookie').split(';')[0];
  const input={currentPassword:'wrongPassword123',newPassword:'newTestPassword456!'};
  for(let i=0;i<5;i++)assert.equal((await f.changePassword(i%2?first:second,input)).status,400);
  const blocked=await f.changePassword(first,{...input,currentPassword:password});
  assert.equal(blocked.status,429);assert.ok(Number(blocked.headers.get('Retry-After'))>0);
  assert.equal(f.user.passwordHash,passwordHash);
  const key=accountAttemptKeys(f.company.code,f.user.loginId,f.user.id,process.env.JWT_SECRET)[1];
  f.counters.get(key).expiresAt=new Date(Date.now()-1);
  assert.equal((await f.changePassword(first,{...input,currentPassword:password})).status,204);
  assert.equal(f.counters.has(key),false);
});

test('failure to revoke sessions rolls the entire password change back', async t => {
  const f=fixture(t);
  const cookie=(await f.login()).headers.get('Set-Cookie').split(';')[0];
  f.mock(prisma.authSession,'deleteMany',async()=>{throw new Error('fixture revocation failure')});
  const originalError=console.error;console.error=()=>{};
  try {
    assert.equal((await f.changePassword(cookie,{currentPassword:password,newPassword:'newTestPassword456!'})).status,500);
  } finally {console.error=originalError;}
  assert.equal(f.user.passwordHash,passwordHash);
  assert.equal((await f.request(cookie)).status,200);
});


test('administrator recovery reuses atomic replacement, clears personal lockouts and revokes copied sessions', async t => {
  const f=fixture(t);
  const cookie=(await f.login()).headers.get('Set-Cookie').split(';')[0];
  const keys=accountAttemptKeys(f.company.code,f.user.loginId,f.user.id,process.env.JWT_SECRET);
  for(const key of keys)f.counters.set(key,{count:6,expiresAt:new Date(Date.now()+900000)});
  assert.equal(await replaceUserPassword(prisma,{...f.user},f.company.code,'recoveredPassword456!',process.env.JWT_SECRET),'updated');
  assert.equal((await f.request(cookie)).status,401);
  for(const key of keys)assert.equal(f.counters.has(key),false);
  assert.equal((await f.login({companyCode:f.company.code,loginId:f.user.loginId,password:'recoveredPassword456!'})).status,200);
});

test('a concurrent password replacement is not overwritten and keeps the current sessions untouched', async t => {
  const f=fixture(t);
  const cookie=(await f.login()).headers.get('Set-Cookie').split(';')[0];
  f.mock(prisma.user,'updateMany',async({where})=>{assert.equal(where.id,f.user.id);assert.equal(where.passwordHash,passwordHash);return {count:0}});
  assert.equal((await f.changePassword(cookie,{currentPassword:password,newPassword:'newTestPassword456!'})).status,409);
  assert.equal(f.user.passwordHash,passwordHash);
  assert.equal((await f.request(cookie)).status,200);
});
