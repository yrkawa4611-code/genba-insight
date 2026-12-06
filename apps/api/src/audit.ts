import type { Prisma } from "./generated/prisma/client.js";

export type Actor = { id: string; companyId: number; displayName: string; role: "ADMIN" | "MEMBER"; sessionId?: string; sessionFingerprint?: string };
export type Change = { field: string; before: Prisma.JsonValue; after: Prisma.JsonValue };
type Row = Record<string, unknown>;
type Query = Record<string, unknown>;
type Delegate = { findMany(args: Query): Promise<Row[]> };

const fields = {
  project: ["name", "address", "structure", "areaTsubo", "contractPrice", "startDate", "plannedEndDate", "originalPlannedEndDate", "completedDate", "laborUnitPrice", "hasAdditionalWork", "targetProfitMargin", "taxBasisConfirmed", "profitFinalizedAt"],
  costEntry: ["projectId", "category", "detail", "amount", "disposalQuantity", "disposalUnit", "disposalUnitPrice", "disposalTaxRate", "disposalSubtotal", "disposalTaxAmount", "laborCount", "laborUnitPrice", "occurredAt", "memo"],
  calendarEntry: ["projectId", "title", "recorderName", "startDate", "plannedEndDate", "memo"],
  user: ["loginId", "displayName", "role", "status"],
} as const;
export type AuditedEntity = keyof typeof fields;

function jsonValue(value: unknown): Prisma.JsonValue {
  if (value == null) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "object" && "toNumber" in value && typeof value.toNumber === "function") return value.toNumber();
  return JSON.parse(JSON.stringify(value)) as Prisma.JsonValue;
}

export function auditSnapshot(entity: AuditedEntity, row: Row | null): Record<string, Prisma.JsonValue> {
  return Object.fromEntries(fields[entity].filter(field => row && field in row).map(field => [field, jsonValue(row![field])]));
}

export async function appendAudit(tx: Prisma.TransactionClient, actor: Actor | null, companyId: number, entity: AuditedEntity, id: string | number, action: string, before: Row | null, after: Row | null, projectId?: number) {
  const previous = auditSnapshot(entity, before), next = auditSnapshot(entity, after);
  const changes: Change[] = [...new Set([...Object.keys(previous), ...Object.keys(next)])].map(field => ({ field, before: previous[field] ?? null, after: next[field] ?? null }))
    .filter(change => JSON.stringify(change.before) !== JSON.stringify(change.after));
  if (action === "UPDATE" && changes.length === 0) return;
  await tx.auditLog.create({ data: {
    companyId, actorUserId: actor?.id ?? null, actorName: actor?.displayName ?? "システム管理者", actorType: actor ? "USER" : "SYSTEM",
    entityType: entity, entityId: String(id), projectId: projectId ?? null, action, changes: changes as unknown as Prisma.InputJsonValue,
  } });
}

// A transaction-bound client records every business write, including schedule syncs
// and project-delete cascades. No audit writes run on a separate connection.
export function auditedBusinessClient(tx: Prisma.TransactionClient, actor: Actor): Prisma.TransactionClient {
  const owners = new Set<number>();
  const assertOwner = async (entity: AuditedEntity, row: Row) => {
    if (entity !== "costEntry") {
      if (row.companyId !== actor.companyId) throw new Error("Audit tenant mismatch");
    } else if (!owners.has(Number(row.projectId))) {
      const project = await tx.project.findFirst({ where: { id: Number(row.projectId), companyId: actor.companyId }, select: { id: true } });
      if (!project) throw new Error("Audit tenant mismatch");
      owners.add(project.id);
    }
  };
  const wrapped = new Map<string, unknown>();
  return new Proxy(tx, { get(target, property, receiver) {
    if (!(property === "project" || property === "costEntry" || property === "calendarEntry")) return Reflect.get(target, property, receiver);
    if (wrapped.has(property)) return wrapped.get(property);
    const entity = property;
    const delegate = Reflect.get(target, property) as Delegate;
    const proxy = new Proxy(delegate, { get(model, operation, modelReceiver) {
      const original = Reflect.get(model, operation, modelReceiver);
      if (typeof original !== "function") return original;
      if (!["create", "update", "updateMany", "delete", "deleteMany"].includes(String(operation))) {
        if (["upsert", "createMany", "createManyAndReturn", "updateManyAndReturn"].includes(String(operation))) throw new Error("Unsupported audited operation");
        return original.bind(model);
      }
      return async (args: Query) => {
        const beforeRows = operation === "create" ? [] : await model.findMany({ where: args.where });
        for (const row of beforeRows) await assertOwner(entity, row);
        const before = beforeRows.map(row => ({ ...row, ...auditSnapshot(entity, row) }));
        const cascadingCosts = entity === "project" && operation === "delete" ? await tx.costEntry.findMany({ where: { projectId: Number(before[0]?.id) } }) : [];
        const unlinkedEntries = entity === "project" && operation === "delete" ? await tx.calendarEntry.findMany({ where: { projectId: Number(before[0]?.id) } }) : [];
        const result = await original.call(model, args) as Row;
        const after = operation === "create" ? await model.findMany({ where: { id: result.id } })
          : operation === "delete" || operation === "deleteMany" ? [] : await model.findMany({ where: { id: { in: before.map(row => row.id) } } });
        for (const row of after) await assertOwner(entity, row);
        for (const row of operation === "create" ? after : before) {
          const saved = after.find(item => item.id === row.id) ?? null;
          const old = operation === "create" ? null : row;
          const action = !old ? "CREATE" : !saved ? "DELETE" : entity === "project" && !old.profitFinalizedAt && saved.profitFinalizedAt ? "FINALIZE" : entity === "project" && old.profitFinalizedAt && !saved.profitFinalizedAt ? "REOPEN" : "UPDATE";
          await appendAudit(tx, actor, actor.companyId, entity, String(row.id), action, old, saved, entity === "project" ? Number(row.id) : row.projectId == null ? undefined : Number(row.projectId));
        }
        for (const row of cascadingCosts) await appendAudit(tx, actor, actor.companyId, "costEntry", row.id, "DELETE", row, null, row.projectId);
        for (const row of unlinkedEntries) await appendAudit(tx, actor, actor.companyId, "calendarEntry", row.id, "UPDATE", row, { ...row, projectId: null }, Number(before[0]?.id));
        return result;
      };
    } });
    wrapped.set(property, proxy); return proxy;
  } });
}
