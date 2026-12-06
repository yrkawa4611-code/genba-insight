import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, basename, resolve } from 'node:path';
import { memoryDatabase } from './helpers/memory-db.mts';

process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/test';
process.env.JWT_SECRET = 'hosted-test-secret';
const { createHostedApp } = await import('../apps/api/src/hosted.ts');
const { prisma } = await import('../apps/api/src/index.ts');

function assets(t) {
  const root = mkdtempSync(join(tmpdir(), 'genba-hosted-'));
  mkdirSync(join(root, 'assets'));
  writeFileSync(join(root, 'index.html'), '<!doctype html><title>Genba test</title>');
  writeFileSync(join(root, 'assets/app.js'), 'console.log("Genba test")');
  t.after(() => { assert.equal(dirname(resolve(root)), resolve(tmpdir())); assert.ok(basename(root).startsWith('genba-hosted-')); rmSync(root, { recursive: true, force: true }); });
  return root;
}

test('always-on host serves the UI and deep links while missing APIs and assets stay 404', async t => {
  const host = createHostedApp(assets(t), async () => {});
  for (const path of ['/', '/index.html', '/projects/1', '/account/users', '/activate']) {
    const response = await host.request(path, { headers: { Accept: 'text/html' } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.match(await response.text(), /Genba test/);
  }
  const script = await host.request('/assets/app.js');
  assert.equal(script.status, 200);
  assert.match(script.headers.get('Content-Type'), /javascript/);
  for (const path of ['/api/missing', '/api/projects/0/missing', '/assets/missing.js', '/.env']) {
    const response = await host.request(path, { headers: { Accept: 'text/html' } });
    assert.equal(response.status, path === '/api/projects/0/missing' ? 401 : 404);
    assert.doesNotMatch(await response.text(), /Genba test/);
  }
  assert.equal((await host.request('/projects/1', { method: 'POST', headers: { Accept: 'text/html' } })).status, 404);
});

test('health checks report database readiness without revealing database errors', async t => {
  let ready = false;
  const host = createHostedApp(assets(t), async () => { if (!ready) throw new Error('private database connection'); });
  let response = await host.request('/healthz');
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal(await response.text(), '{"status":"unavailable"}');
  ready = true;
  response = await host.request('/healthz');
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: 'ok' });
});

test('hosted UI does not bypass business authentication, authorization or audits', async t => {
  const host = createHostedApp(assets(t), async () => {});
  const f = memoryDatabase(t, prisma, { app: host });
  const member = f.addUser({ role: 'MEMBER' });
  const cookie = await f.cookieFor(member);
  assert.equal((await f.request('/api/projects')).status, 401);
  assert.equal((await f.request('/api/projects', undefined, 'GET', cookie)).status, 200);
  assert.equal((await f.request('/api/users', undefined, 'GET', cookie)).status, 403);
  assert.equal((await f.request('/api/projects/1', undefined, 'DELETE', cookie)).status, 403);
  const response = await f.request('/api/projects', { companyId: 2, address: '試用現場', structure: '木造', areaTsubo: 30, contractPrice: 1000000, startDate: '2026-10-01', taxBasisConfirmed: true }, 'POST', cookie);
  assert.equal(response.status, 201);
  assert.equal(f.db.project[0].companyId, member.companyId);
  assert.equal(f.db.auditLog[0].actorUserId, member.id);
});

test('Render ingress limits use separate edge IPs and local clients cannot choose a bucket with headers', async t => {
  const host = createHostedApp(assets(t), async () => {});
  memoryDatabase(t, prisma, { app: host });
  const render = process.env.RENDER, vercel = process.env.VERCEL;
  t.after(() => {
    if (render === undefined) delete process.env.RENDER; else process.env.RENDER = render;
    if (vercel === undefined) delete process.env.VERCEL; else process.env.VERCEL = vercel;
  });
  process.env.VERCEL = '0'; process.env.RENDER = 'true';
  const attempt = ip => host.request('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': ip }, body: '{}' });
  for (let i = 0; i < 50; i++) assert.equal((await attempt('203.0.113.1')).status, 400);
  assert.equal((await attempt('203.0.113.1')).status, 429);
  assert.equal((await attempt('203.0.113.2')).status, 400);
  process.env.RENDER = 'false';
  for (let i = 0; i < 50; i++) assert.equal((await attempt(`198.51.100.${i + 1}`)).status, 400);
  assert.equal((await attempt('198.51.100.250')).status, 429);
});
