import { randomBytes, createHash } from "node:crypto";
import type { Prisma, PrismaClient, User } from "./generated/prisma/client.js";
import { appendAudit, type Actor } from "./audit.js";
import { lockActor, projectTransaction, rejectProjectWrite } from "./projectWrites.js";

export const userSelect = { id: true, loginId: true, displayName: true, role: true, status: true, createdAt: true, updatedAt: true } as const;
export const activationHash = (token: string) => createHash("sha256").update(token).digest("hex");

export async function lockCompany(tx: Prisma.TransactionClient, companyId: number) {
  // NO KEY UPDATE still permits FK checks made by business/audit inserts.
  await tx.$queryRaw`SELECT "id" FROM "Company" WHERE "id" = ${companyId} FOR NO KEY UPDATE`;
}

export function adminTransaction<T>(prisma: PrismaClient, actor: Actor, work: (tx: Prisma.TransactionClient, current: Actor) => Promise<T>) {
  return projectTransaction(prisma, async tx => {
    await lockCompany(tx, actor.companyId);
    return work(tx, await lockActor(tx, actor, true));
  });
}

export async function lockTargetUser(tx: Prisma.TransactionClient, id: string, companyId: number): Promise<User> {
  await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${id} AND "companyId" = ${companyId} FOR UPDATE`;
  const user = await tx.user.findFirst({ where: { id, companyId } });
  if (!user) rejectProjectWrite(404, "社員が見つかりません。");
  return user;
}

export async function issueActivation(tx: Prisma.TransactionClient, actor: Actor | null, user: User, purpose: "INVITE" | "RESET", origin: string) {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
  await tx.userActivation.deleteMany({ where: { userId: user.id } });
  await tx.authSession.deleteMany({ where: { userId: user.id } });
  const updated = await tx.user.update({ where: { id: user.id }, data: { passwordHash: null, status: "INVITED" } });
  await tx.userActivation.create({ data: { tokenHash: activationHash(token), companyId: user.companyId, userId: user.id, purpose, expiresAt } });
  await appendAudit(tx, actor, user.companyId, "user", user.id, purpose === "INVITE" ? "INVITE" : "PASSWORD_RESET", user, updated);
  return { user: Object.fromEntries(Object.keys(userSelect).map(key => [key, updated[key as keyof User]])), activationUrl: `${new URL(origin).origin}/activate#token=${token}`, expiresAt };
}

export async function guardLastAdmin(tx: Prisma.TransactionClient, user: User, next: { role?: "ADMIN" | "MEMBER"; status?: "INVITED" | "ACTIVE" | "DISABLED" }) {
  if (user.role !== "ADMIN" || user.status !== "ACTIVE" || !user.passwordHash) return;
  if ((next.role ?? user.role) === "ADMIN" && (next.status ?? user.status) === "ACTIVE") return;
  const remaining = await tx.user.count({ where: { companyId: user.companyId, id: { not: user.id }, role: "ADMIN", status: "ACTIVE", passwordHash: { not: null } } });
  if (!remaining) rejectProjectWrite(409, "最後の管理者を停止・降格・再設定することはできません。");
}
