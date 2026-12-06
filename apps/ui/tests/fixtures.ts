export const project = {
  id: 1, name: "田中邸", address: "東京都", structure: "木造", areaTsubo: 30,
  contractPrice: 3300000, cost: 0, saleIncome: 0, taxBasisConfirmed: true,
  hasAdditionalWork: false, targetProfitMargin: null, laborUnitPrice: 20000,
  startDate: "2026-10-03T00:00:00.000Z", plannedEndDate: "2026-10-15T00:00:00.000Z",
  completedDate: null, originalPlannedEndDate: "2026-10-10T00:00:00.000Z", profitFinalizedAt: null,
  costs: [],
};

export const entry = {
  id: 10, projectId: null, title: "仮予定", recorderName: "田中",
  startDate: "2026-10-03", plannedEndDate: "2026-10-15", memo: null,
};

export const json = (data: unknown, status = 200) => Response.json(data, { status });

export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

export const adminIdentity = { company: { id: 1, code: "test-company", name: "Test" }, user: { id: "admin", loginId: "admin", displayName: "管理者", role: "ADMIN" as const } };
