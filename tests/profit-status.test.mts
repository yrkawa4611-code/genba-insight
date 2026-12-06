import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import { readFileSync } from 'node:fs';
import { sign } from 'hono/jwt';
import { fingerprint } from '../apps/api/src/security.ts';
import { emptyDisposal } from '../apps/api/src/disposal.ts';
import { profitPresentation, summarizeProfit } from '../apps/ui/src/profit.ts';
import { projectTransaction } from '../apps/api/src/projectWrites.ts';

process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/test';
process.env.JWT_SECRET = 'profit-test-secret';
const { app, prisma } = await import('../apps/api/src/index.ts');
const token = await sign({ sub: '1', jti: 'profit-test', exp: Math.floor(Date.now()/1000)+3600 }, process.env.JWT_SECRET);
const request = (path, body = undefined, method = 'POST') => app.request(path, {
  method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  ...(body === undefined ? {} : { body: JSON.stringify(body, (key, value) => method === 'POST' && path.endsWith('/costs') && ['detail', 'memo'].includes(key) && value === null ? undefined : value) }),
});
const input = { address: 'テスト現場', name: null, targetProfitMargin: null, hasAdditionalWork: null, structure: '木造', areaTsubo: 30, contractPrice: 3300000, laborUnitPrice: 20000, startDate: '2026-10-01', plannedEndDate: '2026-10-10', completedDate: '2026-10-10', taxBasisConfirmed: true };
let projects, costs, calendars, writes, rowLocks, transactionCalls;
let pauseCostCreate;
const decimal = value => value == null ? null : { toNumber: () => value };
const costResult = entry => ({ ...entry, laborCount: decimal(entry.laborCount), disposalQuantity: decimal(entry.disposalQuantity), disposalTaxRate: decimal(entry.disposalTaxRate) });
function patch(t, object, name, fn) {
  const original = object[name];
  object[name] = fn;
  t.after(() => { object[name] = original; });
}
beforeEach(t => {
  projects = [{ ...input, id: 1, companyId: 1, originalPlannedEndDate: new Date('2026-10-10'), startDate: new Date('2026-10-01'), completedDate: new Date('2026-10-10'), profitFinalizedAt: null }, { ...input, id: 2, companyId: 2, profitFinalizedAt: null }];
  costs = [{ id: 1, projectId: 1, category: 'SUBCONTRACT', detail: null, amount: 2200000, ...emptyDisposal, laborCount: null, laborUnitPrice: null, occurredAt: new Date('2026-10-01'), memo: null }];
  calendars = [{ id: 1, companyId: 1, projectId: 1, title: '予定', recorderName: '担当', startDate: new Date('2026-10-01'), plannedEndDate: new Date('2026-10-10'), memo: null }];
  writes = []; rowLocks = []; transactionCalls = []; pauseCostCreate = undefined;
  patch(t, prisma.authSession, 'findUnique', async () => ({ id: 'profit-test', userId: '1', companyId: 1, passwordFingerprint: fingerprint('hash', process.env.JWT_SECRET), expiresAt: new Date(Date.now()+3600000) }));
  patch(t, prisma.user, 'findFirst', async () => ({ id: '1', companyId: 1, loginId: 'test', displayName: 'test', role: 'ADMIN', status: 'ACTIVE', passwordHash: 'hash', company: { id: 1, code: 'test', name: 'Test' } }));
  patch(t, prisma.auditLog, 'create', async ({data}) => data);
  const match = (row, where = {}) => Object.entries(where).every(([key, value]) => value === undefined || (value && typeof value === 'object' && 'in' in value ? value.in.includes(row[key]) : row[key] === value));
  patch(t, prisma.project, 'findMany', async ({where}) => projects.filter(p => match(p,where)).map(p => ({...p})));
  patch(t, prisma.costEntry, 'findMany', async ({where}) => costs.filter(p => match(p,where)).map(costResult));
  patch(t, prisma.calendarEntry, 'findMany', async ({where}) => calendars.filter(p => match(p,where)).map(p => ({...p})));
  patch(t, prisma.company, 'findUnique', async () => ({ id: 1, passwordHash: 'hash' }));
  patch(t, prisma.project, 'findFirst', async ({ where, include }) => {
    const project = projects.find(p => p.id === where.id && p.companyId === where.companyId);
    return project ? { ...project, ...(include?.costs ? { costs: costs.filter(c => c.projectId === project.id).map(costResult) } : {}) } : null;
  });
  patch(t, prisma.project, 'update', async ({ where, data, include }) => {
    assert.ok(rowLocks.some(lock => lock[0] === where.id && lock[1] === 1), 'parent locked before write');
    writes.push('project.update');
    const project = projects.find(p => p.id === where.id);
    Object.assign(project, data);
    return { ...project, ...(include?.costs ? { costs: costs.filter(c => c.projectId === project.id) } : {}) };
  });
  patch(t, prisma.project, 'delete', async ({ where }) => { writes.push('project.delete'); projects = projects.filter(p => p.id !== where.id); });
  patch(t, prisma.project, 'create', async ({ data }) => { writes.push('project.create'); const project = { ...data, id: 3, profitFinalizedAt: null }; projects.push(project); return project; });
  patch(t, prisma.costEntry, 'findFirst', async ({ where }) => {
    const entry = costs.find(c => c.id === where.id && c.projectId === where.projectId);
    const project = projects.find(p => p.id === where.projectId && p.companyId === where.project?.is?.companyId);
    return entry && project ? { ...entry, project: { laborUnitPrice: project.laborUnitPrice } } : null;
  });
  patch(t, prisma.costEntry, 'create', async ({ data }) => {
    assert.ok(rowLocks.some(lock => lock[0] === data.projectId && lock[1] === 1));
    if (pauseCostCreate) await pauseCostCreate();
    writes.push('cost.create'); const entry = { ...data, id: costs.length + 1 }; costs.push(entry); return costResult(entry);
  });
  patch(t, prisma.costEntry, 'update', async ({ where, data }) => { writes.push('cost.update'); const entry = costs.find(c => c.id === where.id); Object.assign(entry, data); return costResult(entry); });
  patch(t, prisma.costEntry, 'delete', async ({ where }) => { writes.push('cost.delete'); costs = costs.filter(c => c.id !== where.id); });
  patch(t, prisma.calendarEntry, 'findFirst', async ({ where }) => calendars.find(c => (where.companyId === undefined || c.companyId === where.companyId) && (typeof where.id === 'number' ? c.id === where.id : where.id?.not ? c.id !== where.id.not : true) && (where.projectId === undefined || c.projectId === where.projectId)) || null);
  patch(t, prisma.calendarEntry, 'update', async ({ where, data }) => { writes.push('calendar.update'); const entry = calendars.find(c => c.id === where.id); Object.assign(entry, data); return entry; });
  patch(t, prisma.calendarEntry, 'updateMany', async ({ where, data }) => {
    let count = 0;
    for (const entry of calendars) if ((where.id === undefined || entry.id === where.id) && entry.companyId === where.companyId && entry.projectId === where.projectId) { Object.assign(entry, data); count++; }
    return { count };
  });
  patch(t, prisma.calendarEntry, 'deleteMany', async ({ where }) => {
    const previous = calendars.length;
    calendars = calendars.filter(entry => !(entry.id === where.id && entry.companyId === where.companyId && entry.projectId === where.projectId));
    if (previous !== calendars.length) writes.push('calendar.delete');
    return { count: previous - calendars.length };
  });
  patch(t, prisma.calendarEntry, 'create', async ({ data }) => { writes.push('calendar.create'); const entry = { ...data, id: 3 }; calendars.push(entry); return entry; });
  patch(t, prisma, '$queryRaw', async (strings, id, companyId) => {
    if (strings.join('?').includes('FROM "User"')) return [{id:'1'}];
    assert.match(strings.join('?'), /SELECT "id" FROM "Project".*"companyId".*FOR UPDATE/s);
    rowLocks.push([id, companyId]); return projects.filter(p => p.id === id && p.companyId === companyId).map(p => ({ id: p.id }));
  });
  // Deterministic transaction double: no connection to the configured or existing database.
  // Transactions queue like contending parent locks; database-level MVCC is verified separately if an isolated DB is available.
  let tail = Promise.resolve();
  patch(t, prisma, '$transaction', (callback, options) => {
    transactionCalls.push(options);
    assert.equal(options.isolationLevel, 'Serializable');
    const run = tail.then(async () => {
      const snapshot = structuredClone({ projects, costs, calendars });
      try { return await callback(prisma); }
      catch (error) { ({ projects, costs, calendars } = snapshot); throw error; }
    });
    tail = run.catch(() => undefined); return run;
  });
});

test('zero costs never classify unfinished or provisional sites as profitable; all three labels switch', () => {
  const base = { contractPrice: 3300000, cost: 0, saleIncome: 0, completedDate: null, profitFinalizedAt: null, taxBasisConfirmed: true };
  assert.deepEqual([profitPresentation(base).label, profitPresentation(base).badge], ['現時点の差額', null]);
  const completed = { ...base, completedDate: '2026-10-10' };
  assert.deepEqual([profitPresentation(completed).label, profitPresentation(completed).badge], ['暫定粗利', null]);
  assert.deepEqual([profitPresentation({ ...completed, profitFinalizedAt: '2026-10-13' }).label, profitPresentation({ ...completed, profitFinalizedAt: '2026-10-13' }).badge], ['確定粗利', '黒字']);
  assert.equal(profitPresentation({ ...base, cost: 3400000 }).warning, '入力済み原価が収入を超過');
});

test('inclusive amounts are unchanged: 3.3m minus 2.2m = 1.1m; confirmed-only company totals', () => {
  const base = { contractPrice: 3300000, cost: 2200000, saleIncome: 0, completedDate: null, profitFinalizedAt: null, taxBasisConfirmed: false };
  assert.equal(profitPresentation(base).amount, 1100000);
  assert.equal(profitPresentation(base).margin, 1100000 / 3300000 * 100);
  assert.equal(profitPresentation({ ...base, saleIncome: 100000 }).amount, 1200000);
  const summary = summarizeProfit([base, { ...base, cost: 4400000 }, { ...base, taxBasisConfirmed: true, profitFinalizedAt: '2026-10-13', cost: 3400000 }]);
  assert.equal(summary.confirmedProfit, -100000);
  assert.equal(summary.lossCount, 1); assert.equal(summary.finalizedCount, 1); assert.equal(summary.unconfirmedCount, 2);
});

test('unfinished and unreviewed projects cannot finalize; marking complete never auto-finalizes', async () => {
  projects[0].completedDate = null;
  assert.equal((await request('/projects/1/finalize')).status, 409);
  assert.equal((await request('/projects/1', { ...input, taxBasisConfirmed: false }, 'PUT')).status, 200);
  assert.equal(projects[0].profitFinalizedAt, null);
  assert.equal((await request('/projects/1/finalize')).status, 409);
  assert.equal((await request('/projects/1/tax-basis', { taxBasisConfirmed: true }, 'PUT')).status, 200);
  assert.equal((await request('/projects/1/finalize')).status, 200);
});

test('finalized APIs reject edits, deletion, all cost/sale mutations, basis changes and calendar bypasses', async () => {
  assert.equal((await request('/projects/1/finalize')).status, 200);
  const timestamp = projects[0].profitFinalizedAt;
  assert.equal((await request('/projects/1/finalize')).status, 200);
  assert.equal(projects[0].profitFinalizedAt.getTime(), timestamp.getTime());
  writes = [];
  const cost = { category: 'DISPOSAL', detail: '金属', amount: 100000, occurredAt: '2026-10-10', memo: null };
  const calendar = { title: '変更', recorderName: '担当', startDate: '2026-10-02', plannedEndDate: '2026-10-10', memo: null, projectId: 1 };
  for (const [path, body, method] of [
    ['/projects/1', input, 'PUT'], ['/projects/1', undefined, 'DELETE'],
    ['/projects/1/costs', cost, 'POST'], ['/projects/1/costs/1', cost, 'PUT'], ['/projects/1/costs/1', undefined, 'DELETE'],
    ['/projects/1/tax-basis', { taxBasisConfirmed: false }, 'PUT'],
    ['/calendar', calendar, 'POST'], ['/calendar/1', calendar, 'PUT'], ['/calendar/1', { ...calendar, projectId: null }, 'PUT'],
  ]) assert.equal((await request(path, body, method)).status, 409, path + ' ' + method);
  assert.deepEqual(writes, []); assert.equal(costs[0].amount, 2200000);
});

test('reopening permits cost and sale edits/deletion and re-finalization, project deletion after reopen', async () => {
  assert.equal((await request('/projects/1/finalize')).status, 200);
  assert.equal((await request('/projects/1/reopen')).status, 200);
  assert.equal(projects[0].profitFinalizedAt, null);
  const sale = { category: 'DISPOSAL', detail: '金属', amount: 100000, occurredAt: '2026-10-10', memo: null };
  assert.equal((await request('/projects/1/costs', sale)).status, 201);
  assert.equal((await request('/projects/1/costs/2', { ...sale, amount: 120000 }, 'PUT')).status, 200);
  assert.equal((await request('/projects/1/costs/2', undefined, 'DELETE')).status, 204);
  assert.equal((await request('/projects/1', input, 'PUT')).status, 200);
  assert.equal((await request('/projects/1/finalize')).status, 200);
  assert.equal((await request('/projects/1/reopen')).status, 200);
  assert.equal((await request('/projects/1', undefined, 'DELETE')).status, 204);
});

test('another company cannot finalize, reopen, edit, delete, change basis, costs or calendar', async () => {
  const cost = { category: 'MISC', amount: 100, detail: null, memo: null, occurredAt: '2026-10-10' };
  for (const [path, body, method] of [
    ['/projects/2/finalize', undefined, 'POST'], ['/projects/2/reopen', undefined, 'POST'],
    ['/projects/2', input, 'PUT'], ['/projects/2', undefined, 'DELETE'], ['/projects/2/tax-basis', { taxBasisConfirmed: true }, 'PUT'],
    ['/projects/2/costs', cost, 'POST'], ['/projects/2/costs/1', cost, 'PUT'], ['/projects/2/costs/1', undefined, 'DELETE'],
    ['/calendar', { title: '予定', recorderName: '担当', startDate: '2026-10-01', projectId: 2 }, 'POST'],
  ]) assert.equal((await request(path, body, method)).status, 404, path);
  assert.deepEqual(writes, []);
  assert.ok(rowLocks.every(lock => lock[1] === 1));
});

test('calendar relinking cannot attach to a finalized destination or touch another company schedule', async () => {
  projects.push({ ...projects[0], id: 3, companyId: 1, profitFinalizedAt: new Date() });
  const calendar = { title: '変更', recorderName: '担当', startDate: '2026-10-02', plannedEndDate: '2026-10-10', projectId: 3 };
  assert.equal((await request('/calendar/1', calendar, 'PUT')).status, 409);
  assert.equal(calendars[0].projectId, 1);
  assert.deepEqual(rowLocks, [[1, 1], [3, 1]]);
  calendars.push({ ...calendars[0], id: 2, companyId: 2, projectId: 2 });
  assert.equal((await request('/calendar/2', { ...calendar, projectId: null }, 'PUT')).status, 404);
  assert.deepEqual(writes, []);
});

test('failure syncing project calendar rolls back the whole project update', async t => {
  patch(t, prisma.calendarEntry, 'updateMany', async () => { throw new Error('fixture sync failure'); });
  const previous = structuredClone(projects[0]);
  // Suppress expected server-error logging in this single failure-injection test.
  const originalError = console.error;
  console.error = () => {};
  try {
    assert.equal((await request('/projects/1', { ...input, contractPrice: 1230000, startDate: '2026-10-02' }, 'PUT')).status, 500);
    assert.deepEqual(projects[0], previous);
  } finally { console.error = originalError; }
});

test('API disposal inclusive total is counted once; labor and existing stored rates do not add VAT', async () => {
  costs = [];
  const date = { occurredAt: '2026-10-10' };
  const disposal = await request('/projects/1/costs', { ...date, category: 'DISPOSAL', detail: '木くず', disposalQuantity: 2.5, disposalUnit: 't', disposalUnitPrice: 12000, disposalTaxRate: 10 });
  assert.equal(disposal.status, 201); assert.equal((await disposal.json()).amount, 33000);
  const labor = await request('/projects/1/costs', { ...date, category: 'LABOR', laborCount: 1.5 });
  assert.equal(labor.status, 201); assert.equal((await labor.json()).amount, 30000);
  const sale = await request('/projects/1/costs', { ...date, category: 'DISPOSAL', detail: '金属', amount: 110000 });
  assert.equal(sale.status, 201);
  projects[0].laborUnitPrice = 25000;
  assert.equal((await request('/projects/1/costs/2', { ...date, category: 'LABOR', detail: null, memo: null, laborCount: 2 }, 'PUT')).status, 200);
  assert.equal(costs[1].amount, 40000);
  const detail = await (await request('/projects/1', undefined, 'GET')).json();
  assert.equal(detail.cost, 73000); assert.equal(detail.saleIncome, 110000);
});

test('new direct/calendar registration requires explicit inclusive-basis confirmation, preserving original amounts', async () => {
  assert.equal((await request('/projects', { ...input, taxBasisConfirmed: false })).status, 400);
  const { taxBasisConfirmed, ...unconfirmed } = input;
  assert.equal(taxBasisConfirmed, true);
  assert.equal((await request('/projects', unconfirmed)).status, 400);
  assert.equal((await request('/projects', input)).status, 201);
  assert.equal(projects.at(-1).contractPrice, 3300000); assert.equal(projects.at(-1).profitFinalizedAt, null);
  calendars[0].projectId = null;
  assert.equal((await request('/calendar/1/register', unconfirmed)).status, 400);
  assert.equal((await request('/calendar/1/register', input)).status, 201);
  assert.equal(calendars[0].projectId, 3);
});

test('deterministic concurrent cost-first/finalize-first operations respect the common transaction boundary', async () => {
  let entered;
  const enteredPromise = new Promise(resolve => { entered = resolve; });
  let release;
  pauseCostCreate = () => { entered(); return new Promise(resolve => { release = resolve; }); };
  const pendingCost = request('/projects/1/costs', { category: 'MISC', amount: 123, occurredAt: '2026-10-10' });
  await enteredPromise;
  const pendingFinalize = request('/projects/1/finalize');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(projects[0].profitFinalizedAt, null);
  release();
  assert.equal((await pendingCost).status, 201); assert.equal((await pendingFinalize).status, 200);
  assert.deepEqual(writes.slice(-2), ['cost.create', 'project.update']);
  pauseCostCreate = undefined;
  assert.equal((await request('/projects/1/reopen')).status, 200);
  const [finalize, cost] = await Promise.all([request('/projects/1/finalize'), request('/projects/1/costs', { category: 'MISC', amount: 456, occurredAt: '2026-10-10' })]);
  assert.equal(finalize.status, 200); assert.equal(cost.status, 409);
  assert.ok(!costs.some(c => c.amount === 456));
});

test('serialization conflicts retry, exhausting retries returns a useful 409 and ordinary errors propagate', async () => {
  let attempts = 0;
  const client = { $transaction: async work => { if (++attempts < 3) throw { code: 'P2034' }; return work({}); } };
  assert.equal(await projectTransaction(client, async () => 7), 7); assert.equal(attempts, 3);
  await assert.rejects(projectTransaction({ $transaction: async () => { throw { code: 'P2034' }; } }, async () => 7), error => error.status === 409);
  const failure = new Error('unexpected');
  await assert.rejects(projectTransaction({ $transaction: async () => { throw failure; } }, async () => 7), failure);
});

test('migration only adds nullable status and false-default review flag; no monetary data conversion or deletion', () => {
  const sql = readFileSync('apps/api/prisma/migrations/20261013010000_project_profit_status/migration.sql', 'utf8');
  const statements = sql.replace(/--.*$/gm, '').trim().split(';').filter(x => x.trim());
  assert.equal(statements.length, 1);
  assert.match(statements[0], /^ALTER TABLE "Project"\s+ADD COLUMN "profitFinalizedAt" TIMESTAMP\(3\),\s+ADD COLUMN "taxBasisConfirmed" BOOLEAN NOT NULL DEFAULT false$/);
  assert.doesNotMatch(sql, /\b(?:UPDATE|DELETE|DROP|TRUNCATE|contractPrice|amount)\b/);
});


test('only owned unregistered calendar entries can be deleted, without deleting projects or costs', async () => {
  calendars.push({ ...calendars[0], id: 3, projectId: null }, { ...calendars[0], id: 4, companyId: 2, projectId: null });
  assert.equal((await app.request('/calendar/3', { method: 'DELETE' })).status, 401);
  assert.equal((await request('/calendar/1', undefined, 'DELETE')).status, 409);
  projects[0].profitFinalizedAt = new Date();
  assert.equal((await request('/calendar/1', undefined, 'DELETE')).status, 409);
  assert.equal((await request('/calendar/4', undefined, 'DELETE')).status, 404);
  assert.equal((await request('/calendar/999', undefined, 'DELETE')).status, 404);
  assert.equal((await request('/calendar/invalid', undefined, 'DELETE')).status, 400);
  assert.equal((await request('/calendar/3', undefined, 'DELETE')).status, 204);
  assert.equal((await request('/calendar/3', undefined, 'DELETE')).status, 404);
  assert.equal(projects.length, 2);
  assert.equal(costs.length, 1);
  assert.equal(calendars.length, 2);
  assert.deepEqual(writes, ['calendar.delete']);
});

test('calendar deletion refuses a concurrent registration instead of removing its entry', async t => {
  calendars[0].projectId = null;
  patch(t, prisma.calendarEntry, 'deleteMany', async ({ where }) => {
    assert.deepEqual(where, { id: 1, companyId: 1, projectId: null });
    return { count: 0 };
  });
  assert.equal((await request('/calendar/1', undefined, 'DELETE')).status, 409);
  assert.equal(calendars.length, 1);
  assert.equal(projects.length, 2);
  assert.deepEqual(writes, []);
});


test('raw PostgreSQL serialization and deadlock errors retry with either Prisma metadata format', async () => {
 for(const error of [{code:'P2010',meta:{code:'40001'}},{code:'P2010',meta:{driverAdapterError:{cause:{originalCode:'40001'}}}},{code:'P2010',meta:{driverAdapterError:{cause:{originalCode:'40P01'}}}}]){
  let attempts=0;
  assert.equal(await projectTransaction({$transaction:async work=>{if(++attempts<2)throw error;return work({})}},async()=>7),7);
  assert.equal(attempts,2);
 }
 await assert.rejects(projectTransaction({$transaction:async()=>{throw {code:'P2010',meta:{code:'23505'}}}},async()=>7),error=>error.code==='P2010');
});
