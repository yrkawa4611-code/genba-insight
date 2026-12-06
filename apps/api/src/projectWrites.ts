import { HTTPException } from "hono/http-exception";
import { Prisma, type PrismaClient, type Project } from "./generated/prisma/client.js";
import { auditedBusinessClient, type Actor } from "./audit.js";

export function rejectProjectWrite(status: 400 | 401 | 403 | 404 | 409, message: string): never {
  throw new HTTPException(status, { res: Response.json({ message }, { status }) });
}

const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" ? value as Record<string, unknown> : {};
export function isTransactionConflict(error: unknown): boolean {
  const problem = record(error);
  if (problem.code === "P2034") return true;
  if (problem.code !== "P2010") return false;
  const meta = record(problem.meta);
  const cause = record(record(meta.driverAdapterError).cause);
  return ["40001", "40P01"].includes(String(meta.code ?? cause.originalCode));
}

export async function projectTransaction<T>(prisma: PrismaClient, work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(work, { isolationLevel: "Serializable" });
    } catch (error) {
      if (!isTransactionConflict(error)) throw error;
      if (attempt >= 2) rejectProjectWrite(409, "同時に更新されています。最新の情報を読み込み直して再試行してください。");
    }
  }
}

export async function lockProject(tx: Prisma.TransactionClient, id: number, companyId: number, allowFinalized = false): Promise<Project> {
  // Every mutation (including costs and finalization) locks the same parent row first.
  await tx.$queryRaw`SELECT "id" FROM "Project" WHERE "id" = ${id} AND "companyId" = ${companyId} FOR UPDATE`;
  const project = await tx.project.findFirst({ where: { id, companyId } });
  if (!project) rejectProjectWrite(404, "現場が見つかりません");
  if (project.profitFinalizedAt && !allowFinalized) rejectProjectWrite(409, "採算確定済みです。先に確定を解除してください。");
  return project;
}

export async function lockActor(tx: Prisma.TransactionClient, actor: Actor, admin = false): Promise<Actor> {
  await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${actor.id} AND "companyId" = ${actor.companyId} FOR UPDATE`;
  const user = await tx.user.findFirst({ where: { id: actor.id, companyId: actor.companyId, status: "ACTIVE" } });
  if (!user || !user.passwordHash) rejectProjectWrite(401, "利用が停止されているか、再ログインが必要です。");
  if (actor.sessionId) {
    const session = await tx.authSession.findUnique({ where: { id: actor.sessionId } });
    if (!session || session.userId !== user.id || session.companyId !== user.companyId || session.expiresAt <= new Date() || session.passwordFingerprint !== actor.sessionFingerprint) rejectProjectWrite(401, "再ログインしてください。");
  }
  if (admin && user.role !== "ADMIN") rejectProjectWrite(403, "管理者だけが操作できます。");
  return { id: user.id, companyId: user.companyId, displayName: user.displayName, role: user.role };
}

export function actorTransaction<T>(prisma: PrismaClient, actor: Actor, work: (tx: Prisma.TransactionClient, current: Actor) => Promise<T>, admin = false) {
  return projectTransaction(prisma, async tx => work(tx, await lockActor(tx, actor, admin)));
}

export function businessTransaction<T>(prisma: PrismaClient, actor: Actor, work: (tx: Prisma.TransactionClient) => Promise<T>, admin = false) {
  return actorTransaction(prisma, actor, (tx, current) => work(auditedBusinessClient(tx, current)), admin);
}

export function withProjectLock<T>(prisma: PrismaClient, id: number, actor: Actor, work: (tx: Prisma.TransactionClient, project: Project) => Promise<T>, allowFinalized = false, admin = false): Promise<T> {
  return businessTransaction(prisma, actor, async tx => work(tx, await lockProject(tx, id, actor.companyId, allowFinalized)), admin);
}
