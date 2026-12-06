import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { Hono, type MiddlewareHandler } from "hono";
import { jwt, sign } from "hono/jwt";
import { deleteCookie, setCookie } from "hono/cookie";
import { zValidator } from "@hono/zod-validator";
import type { PrismaClient } from "./generated/prisma/client.js";
import type { AppEnv } from "./env.js";
import { accountAttemptKeys, fingerprint, loginIdSchema, loginSchema, passwordSchema, sessionCookie, sessionSeconds } from "./security.js";
import { replaceUserPassword } from "./passwords.js";
import { adminTransaction, activationHash, guardLastAdmin, issueActivation, lockCompany, lockTargetUser, userSelect } from "./accounts.js";
import { appendAudit } from "./audit.js";
import { projectTransaction, rejectProjectWrite } from "./projectWrites.js";

type Options = {
  secret: string; origin: string; production: boolean; dummyHash: string;
  reserveAttempt: (key: string, limit: number) => Promise<{ allowed: boolean; retryAfter: number }>;
};

export function configureIdentity(app: Hono<AppEnv>, prisma: PrismaClient, options: Options) {
  const { secret, origin, reserveAttempt } = options;
  const cookies = { httpOnly: true, secure: options.production, sameSite: "Lax" as const, path: "/" };
  const requireAuth = jwt({ secret, alg: "HS256", cookie: sessionCookie });
  const requireIdentity: MiddlewareHandler<AppEnv> = async (c, next) => {
    const payload = c.get("jwtPayload");
    if (typeof payload.sub !== "string" || typeof payload.jti !== "string") return c.json({ message: "再ログインしてください。" }, 401);
    const session = await prisma.authSession.findUnique({ where: { id: payload.jti } });
    if (!session || session.userId !== payload.sub || session.expiresAt <= new Date()) return c.json({ message: "再ログインしてください。" }, 401);
    const user = await prisma.user.findFirst({ where: { id: payload.sub, companyId: session.companyId, status: "ACTIVE" }, include: { company: true } });
    if (!user?.passwordHash || session.passwordFingerprint !== fingerprint(user.passwordHash, secret)) return c.json({ message: "利用が停止されているか、再ログインが必要です。" }, 401);
    c.set("authenticatedCompany", { id: user.company.id, code: user.company.code, name: user.company.name });
    c.set("authenticatedUser", { id: user.id, companyId: user.companyId, loginId: user.loginId, displayName: user.displayName, role: user.role, sessionId: session.id, sessionFingerprint: session.passwordFingerprint });
    await next();
  };
  const requireAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
    if (c.get("authenticatedUser").role !== "ADMIN") return c.json({ message: "管理者だけが操作できます。" }, 403);
    await next();
  };
  app.post("/auth/login", zValidator("json", loginSchema, (result, c) => {
    if (!result.success) return c.json({ message: "会社ID・個人IDは半角英数字・ハイフン・アンダースコア、パスワードは半角英数字・記号で8〜72文字を入力してください（空白不可）。" }, 400);
  }), async c => {
    const input = c.req.valid("json");
    const attemptKey = accountAttemptKeys(input.companyCode, input.loginId, "", secret)[0];
    const attempt = await reserveAttempt(attemptKey, 5);
    if (!attempt.allowed) { c.header("Retry-After", String(attempt.retryAfter)); return c.json({ message: "ログインの試行回数が上限に達しました。15分ほど待ってください。" }, 429); }
    const company = await prisma.company.findUnique({ where: { code: input.companyCode }, select: { id: true, code: true, name: true } });
    const user = company ? await prisma.user.findUnique({ where: { companyId_loginId: { companyId: company.id, loginId: input.loginId } } }) : null;
    const valid = await bcrypt.compare(input.password, user?.passwordHash ?? options.dummyHash);
    if (!company || !user || user.status !== "ACTIVE" || !user.passwordHash || !valid) return c.json({ message: "会社ID・個人IDまたはパスワードが違います。" }, 401);
    const id = randomUUID(), issued = Math.floor(Date.now() / 1000);
    const token = await sign({ sub: user.id, jti: id, iat: issued, exp: issued + sessionSeconds }, secret, "HS256");
    await prisma.authSession.deleteMany({ where: { expiresAt: { lte: new Date() } } });
    await projectTransaction(prisma, async tx => {
      const current = await lockTargetUser(tx, user.id, company.id);
      if (current.status !== "ACTIVE" || current.passwordHash !== user.passwordHash) rejectProjectWrite(401, "再ログインしてください。");
      await tx.authSession.create({ data: { id, userId: user.id, companyId: company.id, passwordFingerprint: fingerprint(current.passwordHash!, secret), expiresAt: new Date((issued + sessionSeconds) * 1000) } });
    });
    await prisma.loginAttempt.deleteMany({ where: { key: attemptKey } });
    setCookie(c, sessionCookie, token, { ...cookies, maxAge: sessionSeconds });
    return c.json({ company, user: { id: user.id, loginId: user.loginId, displayName: user.displayName, role: user.role } });
  });

  for (const path of ["/auth/me", "/auth/logout", "/auth/password", "/users", "/users/*", "/audit-logs"]) {
    app.use(path, requireAuth); app.use(path, requireIdentity);
  }
  for (const path of ["/users", "/users/*", "/audit-logs"]) app.use(path, requireAdmin);
  app.get("/auth/me", c => c.json({ company: c.get("authenticatedCompany"), user: (({ id, loginId, displayName, role }) => ({ id, loginId, displayName, role }))(c.get("authenticatedUser")) }));
  app.post("/auth/logout", async c => {
    await prisma.authSession.deleteMany({ where: { id: String(c.get("jwtPayload").jti), userId: c.get("authenticatedUser").id } });
    deleteCookie(c, sessionCookie, cookies); return c.body(null, 204);
  });
  app.put("/auth/password", zValidator("json", z.object({ currentPassword: passwordSchema, newPassword: passwordSchema }), (result, c) => {
    if (!result.success) return c.json({ message: "パスワードは半角英数字・記号で8〜72文字を入力してください（空白不可）。" }, 400);
  }), async c => {
    const actor = c.get("authenticatedUser"), company = c.get("authenticatedCompany");
    const attempt = await reserveAttempt(accountAttemptKeys(company.code, actor.loginId, actor.id, secret)[1], 5);
    if (!attempt.allowed) { c.header("Retry-After", String(attempt.retryAfter)); return c.json({ message: "変更の試行回数が上限に達しました。15分ほど待ってください。" }, 429); }
    const user = await prisma.user.findFirst({ where: { id: actor.id, companyId: actor.companyId, status: "ACTIVE" } });
    const input = c.req.valid("json");
    if (!user?.passwordHash || !await bcrypt.compare(input.currentPassword, user.passwordHash)) return c.json({ message: "現在のパスワードが違います。" }, 400);
    const result = await replaceUserPassword(prisma, user, company.code, input.newPassword, secret, actor);
    if (result === "unchanged") return c.json({ message: "現在と異なる新しいパスワードを入力してください。" }, 400);
    if (result === "conflict") return c.json({ message: "パスワードが更新されています。再ログインしてからやり直してください。" }, 409);
    deleteCookie(c, sessionCookie, cookies); return c.body(null, 204);
  });

  app.post("/auth/activate", zValidator("json", z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/), password: passwordSchema }), (result, c) => {
    if (!result.success) return c.json({ message: "設定リンクとパスワードを確認してください。" }, 400);
  }), async c => {
    const input = c.req.valid("json"), hash = activationHash(input.token);
    const passwordHash = await bcrypt.hash(input.password, 12);
    const result = await projectTransaction(prisma, async tx => {
      const activation = await tx.userActivation.findUnique({ where: { tokenHash: hash } });
      if (!activation || activation.usedAt || activation.expiresAt <= new Date()) rejectProjectWrite(400, "設定リンクは期限切れ・使用済み・無効です。管理者に再発行を依頼してください。");
      await lockCompany(tx, activation.companyId);
      const user = await lockTargetUser(tx, activation.userId, activation.companyId);
      if (user.status !== "INVITED") rejectProjectWrite(400, "この設定リンクは利用できません。管理者に確認してください。");
      const used = await tx.userActivation.updateMany({ where: { tokenHash: hash, usedAt: null, expiresAt: { gt: new Date() } }, data: { usedAt: new Date() } });
      if (used.count !== 1) rejectProjectWrite(400, "設定リンクは期限切れ・使用済み・無効です。");
      const saved = await tx.user.update({ where: { id: user.id }, data: { passwordHash, status: "ACTIVE" } });
      await tx.authSession.deleteMany({ where: { userId: user.id } });
      const company = await tx.company.findUniqueOrThrow({ where: { id: user.companyId }, select: { code: true } });
      await tx.loginAttempt.deleteMany({ where: { key: { in: accountAttemptKeys(company.code, user.loginId, user.id, secret) } } });
      await appendAudit(tx, { id: user.id, companyId: user.companyId, displayName: user.displayName, role: user.role }, user.companyId, "user", user.id, activation.purpose === "RESET" ? "PASSWORD_RESET_COMPLETE" : "ACTIVATE", user, saved);
      return { companyCode: company.code, loginId: user.loginId };
    });
    return c.json(result);
  });

  app.get("/users", async c => c.json(await prisma.user.findMany({ where: { companyId: c.get("authenticatedCompany").id }, select: userSelect, orderBy: [{ createdAt: "asc" }, { id: "asc" }] })));
  app.post("/users", zValidator("json", z.object({ loginId: loginIdSchema, displayName: z.string().trim().min(1).max(100), role: z.enum(["ADMIN", "MEMBER"]) })), async c => {
    const actor = c.get("authenticatedUser");
    try {
      const result = await adminTransaction(prisma, actor, async (tx, current) => {
        const user = await tx.user.create({ data: { ...c.req.valid("json"), companyId: current.companyId } });
        await appendAudit(tx, current, current.companyId, "user", user.id, "CREATE", null, user);
        return issueActivation(tx, current, user, "INVITE", origin);
      });
      return c.json(result, 201);
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "P2002") return c.json({ message: "その個人IDは登録済みです。停止済みのIDも再利用できません。" }, 409);
      throw error;
    }
  });
  app.put("/users/:id", zValidator("json", z.object({ displayName: z.string().trim().min(1).max(100).optional(), role: z.enum(["ADMIN", "MEMBER"]).optional(), status: z.enum(["ACTIVE", "DISABLED"]).optional() }).refine(value => Object.keys(value).length > 0)), async c => {
    const actor = c.get("authenticatedUser"), id = c.req.param("id"), input = c.req.valid("json");
    const result = await adminTransaction(prisma, actor, async (tx, current) => {
      const user = await lockTargetUser(tx, id, current.companyId);
      if (id === current.id && ((input.role && input.role !== user.role) || input.status === "DISABLED")) rejectProjectWrite(409, "自分自身の停止・権限変更はできません。他の管理者に依頼してください。");
      const data = { ...input, ...(input.status === "ACTIVE" && !user.passwordHash ? { status: "INVITED" as const } : {}) };
      await guardLastAdmin(tx, user, data);
      const saved = await tx.user.update({ where: { id }, data });
      if (saved.status !== "ACTIVE" || saved.role !== user.role) {
        await tx.authSession.deleteMany({ where: { userId: id } });
        await tx.userActivation.deleteMany({ where: { userId: id } });
      }
      await appendAudit(tx, current, current.companyId, "user", id, input.status === "DISABLED" ? "DISABLE" : user.status === "DISABLED" && input.status === "ACTIVE" ? "ENABLE" : "UPDATE", user, saved);
      return Object.fromEntries(Object.keys(userSelect).map(key => [key, saved[key as keyof typeof saved]]));
    });
    return c.json(result);
  });
  app.post("/users/:id/activation", async c => {
    const actor = c.get("authenticatedUser"), id = c.req.param("id");
    const result = await adminTransaction(prisma, actor, async (tx, current) => {
      const user = await lockTargetUser(tx, id, current.companyId);
      if (id === current.id) rejectProjectWrite(409, "自分のパスワードはパスワード変更画面から変更してください。");
      if (user.status === "DISABLED") rejectProjectWrite(409, "停止中の社員は、先に利用を再開してください。");
      await guardLastAdmin(tx, user, { status: "INVITED" });
      return issueActivation(tx, current, user, user.status === "INVITED" ? "INVITE" : "RESET", origin);
    });
    return c.json(result);
  });

  app.get("/audit-logs", async c => {
    const companyId = c.get("authenticatedCompany").id;
    const entity = c.req.query("entityType");
    if (entity && !["project", "costEntry", "calendarEntry", "user"].includes(entity)) return c.json({ message: "対象の種類が正しくありません。" }, 400);
    const cursor = c.req.query("cursor");
    if (cursor && !await prisma.auditLog.findFirst({ where: { id: cursor, companyId }, select: { id: true } })) return c.json({ message: "履歴の位置が正しくありません。" }, 400);
    const rows = await prisma.auditLog.findMany({ where: { companyId, ...(entity ? { entityType: entity } : {}) }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 51, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}) });
    return c.json({ entries: rows.slice(0, 50), nextCursor: rows.length > 50 ? rows[49].id : null });
  });
  return { requireAuth, requireIdentity, requireAdmin };
}
