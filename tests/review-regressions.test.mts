import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import { fingerprint } from '../apps/api/src/security.ts';
import { memoryDatabase } from './helpers/memory-db.mts';
import { sign } from 'hono/jwt';
import { isLegacyDisposal as apiLegacy, emptyDisposal } from '../apps/api/src/disposal.ts';
import { isLegacyDisposal as uiLegacy } from '../apps/ui/src/disposal.ts';
import { japanToday } from '../apps/ui/src/schedule.ts';
process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/test';
process.env.JWT_SECRET = 'regression-test-secret';
const { app, prisma } = await import('../apps/api/src/index.ts');
let f;
const token = await sign({ sub: '1', jti: 'regression-session', exp: Math.floor(Date.now()/1000)+3600 }, process.env.JWT_SECRET);
const request = (path, body, method = 'PUT') => app.request(path, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
const mockMethod = (t, object, name, implementation) => {
  const original = object[name];
  const mock = t.mock.fn(implementation);
  object[name] = mock;
  t.after(() => { object[name] = original; });
  return mock;
};
const base = { address: 'old', structure: '木造', areaTsubo: 30, contractPrice: 100000, startDate: '2026-10-01', plannedEndDate: '2026-10-10', completedDate: null, taxBasisConfirmed: true };
beforeEach(t => {
  f = memoryDatabase(t, prisma, {app});
  f.addUser({id:'1',passwordHash:'test-hash'});
  f.db.authSession.push({id:'regression-session',userId:'1',companyId:1,passwordFingerprint: fingerprint('test-hash',process.env.JWT_SECRET),expiresAt:new Date(Date.now()+3600000)});
});

test('authenticated project/calendar schedule flow preserves latest dates, metadata, original plan and company scope', async t => {
  const project = { ...base, id: 1, companyId: 1, profitFinalizedAt:null, originalPlannedEndDate: new Date('2026-10-10') };
  const entry = { id: 2, companyId: 1, projectId: 1, title: '予定名', recorderName: '担当者', memo: 'メモ', startDate: new Date(base.startDate), plannedEndDate: new Date(base.plannedEndDate) };
  f.db.project.push(project); f.db.calendarEntry.push(entry);
  let response = await request('/calendar/2', { ...entry, startDate: '2026-10-03', plannedEndDate: '2026-10-15' });
  assert.equal(response.status, 200);
  const latest = await (await request('/projects/1', null, 'GET')).json();
  response = await request('/projects/1', { ...latest, address: 'new address', startDate: latest.startDate.slice(0,10), plannedEndDate: latest.plannedEndDate.slice(0,10) });
  assert.equal(response.status, 200);
  assert.equal(project.startDate.toISOString().slice(0,10), '2026-10-03');
  assert.equal(project.plannedEndDate.toISOString().slice(0,10), '2026-10-15');
  response = await request('/projects/1', { ...base, startDate: '2026-10-04', plannedEndDate: '2026-10-16' });
  assert.equal(response.status, 200);
  assert.equal(entry.startDate.toISOString().slice(0,10), '2026-10-04');
  assert.equal(entry.plannedEndDate.toISOString().slice(0,10), '2026-10-16');
  assert.equal(project.originalPlannedEndDate.toISOString().slice(0,10), '2026-10-10');
  assert.deepEqual([entry.title, entry.recorderName, entry.memo], ['予定名','担当者','メモ']);
  response = await request('/calendar/2', { ...entry, projectId: null, startDate: '2026-10-04', plannedEndDate: '2026-10-16' });
  assert.equal(response.status, 200);
  assert.equal(entry.projectId, null);
  assert.equal(entry.plannedEndDate.toISOString().slice(0,10), '2026-10-16');
  const count = f.locks.length;
  assert.equal((await request('/projects/1', { ...base, plannedEndDate: '2026-09-30' })).status, 400);
  assert.equal((await request('/projects/1', { ...base, completedDate: '2099-01-01' })).status, 400);
  assert.equal(f.locks.length, count);
  mockMethod(t, prisma.project, 'findFirst', async () => null);
  assert.equal((await request('/projects/1', base)).status, 404);
  assert.ok(f.locks.length > count);
});

test('legacy disposal -> metal -> calculated disposal saves correct amounts and fields', async t => {
  let entry = { id: 3, projectId:1, category: 'DISPOSAL', detail: '木くず', amount: 5000, ...emptyDisposal, laborCount:null, laborUnitPrice:null };
  f.db.project.push({...base,id:1,companyId:1,laborUnitPrice:null,profitFinalizedAt:null});
  f.db.costEntry.push(entry);
  const common = { category: 'DISPOSAL', memo: null, occurredAt: '2026-10-07' };
  assert.equal(apiLegacy(entry), true); assert.equal(uiLegacy(entry), true);
  assert.equal((await request('/projects/1/costs/3', { ...common, detail: '木くず', amount: 6000 })).status, 200);
  assert.equal(entry.amount, 6000);
  assert.equal((await request('/projects/1/costs/3', { ...common, detail: '金属', amount: 7000 })).status, 200);
  assert.equal(apiLegacy(entry), false); assert.equal(uiLegacy(entry), false);
  assert.equal((await request('/projects/1/costs/3', { ...common, detail: '木くず', disposalQuantity: 2.5, disposalUnit: 't', disposalUnitPrice: 12000, disposalTaxRate: 10 })).status, 200);
  assert.deepEqual([entry.amount, entry.disposalQuantity, entry.disposalUnit, entry.disposalUnitPrice, entry.disposalTaxRate, entry.disposalSubtotal, entry.disposalTaxAmount], [33000,2.5,'t',12000,10,30000,3000]);
  Object.assign(entry, emptyDisposal);
  assert.equal((await request('/projects/1/costs/3', { ...common, detail: '木くず', disposalQuantity: 1, disposalUnit: 'kg', disposalUnitPrice: 100, disposalTaxRate: 0 })).status, 200);
  assert.equal(entry.amount, 100);
});

test('contract price validates before database access', async t => {
  assert.equal((await request('/projects', { ...base, contractPrice: 2147483647 }, 'POST')).status, 201);
  assert.equal((await request('/projects', { ...base, contractPrice: 0 }, 'POST')).status, 201);
  assert.equal((await request('/projects/1', { ...base, contractPrice: 2147483647 })).status, 200);
  for (const value of [2147483648, -1, 1.5]) {
    assert.equal((await request('/projects', { ...base, contractPrice: value }, 'POST')).status, 400);
    assert.equal((await request('/projects/1', { ...base, contractPrice: value })).status, 400);
  }
  assert.equal(f.writes.filter(w => w === 'project.create').length, 2);
});

test('Japan morning date and matching legacy disposal classification', t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-06T23:00:00Z') });
  assert.equal(japanToday(), '2026-10-07');
  // The persisted legacy classification must agree in both applications.
  for (const category of ['DISPOSAL', 'LABOR']) for (const detail of ['木くず', '金属']) for (const quantity of [null, 1]) {
    const entry = { ...emptyDisposal, category, detail, disposalQuantity: quantity };
    assert.equal(uiLegacy(entry), apiLegacy(entry));
  }
});
