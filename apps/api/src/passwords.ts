import bcrypt from "bcryptjs";
import type { PrismaClient, User } from "./generated/prisma/client.js";
import { accountAttemptKeys, passwordSchema } from "./security.js";
import { actorTransaction } from "./projectWrites.js";
import type { Actor } from "./audit.js";
import { appendAudit } from "./audit.js";

export async function replaceUserPassword(prisma: PrismaClient, user: User, companyCode: string, newPassword: string, secret: string, sessionActor?: Actor): Promise<"updated" | "unchanged" | "conflict"> {
  passwordSchema.parse(newPassword);
  if (!user.passwordHash) return "conflict";
  if (await bcrypt.compare(newPassword, user.passwordHash)) return "unchanged";
  const passwordHash = await bcrypt.hash(newPassword, 12);
  return actorTransaction(prisma, sessionActor ?? user, async (tx, actor) => {
    const changed = await tx.user.updateMany({ where: { id: user.id, companyId: user.companyId, status: "ACTIVE", passwordHash: user.passwordHash }, data: { passwordHash } });
    if (changed.count !== 1) return "conflict";
    await tx.authSession.deleteMany({ where: { userId: user.id } });
    await tx.loginAttempt.deleteMany({ where: { key: { in: accountAttemptKeys(companyCode, user.loginId, user.id, secret) } } });
    await appendAudit(tx, actor, user.companyId, "user", user.id, "PASSWORD_CHANGE", user, user);
    return "updated";
  });
}
