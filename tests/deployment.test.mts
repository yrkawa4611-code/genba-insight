import assert from 'node:assert/strict';
import test from 'node:test';
import { memoryDatabase } from './helpers/memory-db.mts';

process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/test';
process.env.JWT_SECRET = 'deployment-test-secret';
const { default: server } = await import('../apps/api/src/server.ts');
const { prisma } = await import('../apps/api/src/index.ts');

test('deployment entry routes /api to protected business endpoints, preserving tenant and role checks', async t => {
  const f = memoryDatabase(t, prisma, { app: server });
  const member = f.addUser({ role: 'MEMBER' });
  const cookie = await f.cookieFor(member);
  assert.equal((await f.request('/api')).status, 200);
  assert.equal((await f.request('/api/projects')).status, 401);
  assert.equal((await f.request('/api/projects', undefined, 'GET', cookie)).status, 200);
  assert.equal((await f.request('/api/users', undefined, 'GET', cookie)).status, 403);
  assert.equal((await f.request('/api/projects/1', undefined, 'DELETE', cookie)).status, 403);
  assert.equal((await f.request('/api/projects/1/finalize', undefined, 'POST', cookie)).status, 403);
  assert.equal((await f.request('/api/does-not-exist', undefined, 'GET', cookie)).status, 404);
  assert.equal((await f.request('/projects', undefined, 'GET', cookie)).status, 404);
  const me = await f.request('/api/auth/me', undefined, 'GET', cookie);
  assert.equal(me.status, 200);
  assert.equal((await me.json()).user.id, member.id);
  assert.equal((await f.request('/api/auth/logout', undefined, 'POST', cookie, 'https://evil.example')).status, 403);
  assert.equal((await f.request('/api/auth/logout', undefined, 'POST', cookie)).status, 204);
  assert.equal((await f.request('/api/projects', undefined, 'GET', cookie)).status, 401);
});

test('deployment entry retains company scope and audits successful writes within the transaction', async t => {
  const f = memoryDatabase(t, prisma, { app: server });
  const user = f.addUser({ role: 'MEMBER' });
  const cookie = await f.cookieFor(user);
  const input = { address: '検証住所', structure: '木造', areaTsubo: 30, contractPrice: 1000000, startDate: '2026-10-01', plannedEndDate: '2026-10-10', completedDate: null, taxBasisConfirmed: true, companyId: 2 };
  const response = await f.request('/api/projects', input, 'POST', cookie);
  assert.equal(response.status, 201);
  assert.equal(f.db.project[0].companyId, user.companyId);
  assert.equal(f.db.auditLog[0].actorUserId, user.id);
  assert.equal(f.db.auditLog[0].companyId, user.companyId);
});

test('Vercel login limits are separated by the platform IP while local forwarding headers cannot bypass limits', async t => {
  memoryDatabase(t, prisma, { app: server });
  const previous = process.env.VERCEL;
  t.after(() => { if (previous === undefined) delete process.env.VERCEL; else process.env.VERCEL = previous; });
  const attempt = ip => server.request('/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-vercel-forwarded-for': ip }, body: '{}',
  });
  process.env.VERCEL = '1';
  for (let i = 0; i < 50; i++) assert.equal((await attempt('203.0.113.1')).status, 400);
  assert.equal((await attempt('203.0.113.1')).status, 429);
  assert.equal((await attempt('203.0.113.2')).status, 400);
  assert.equal((await attempt('2001:db8::1')).status, 400);
  // Malformed or missing platform information falls back to a shared, bounded bucket.
  assert.equal((await attempt('203.0.113.1, 203.0.113.2')).status, 400);
  process.env.VERCEL = '0';
  for (let i = 0; i < 49; i++) assert.equal((await attempt(`198.51.100.${i + 1}`)).status, 400);
  assert.equal((await attempt('198.51.100.250')).status, 429);
});
