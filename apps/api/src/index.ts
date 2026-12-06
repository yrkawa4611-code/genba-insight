import { calendarSchema } from "./calendar.js";
import { calculateDisposal, disposalFields, emptyDisposal, isDisposal, isLegacyDisposal } from "./disposal.js";
import { calculateCost, laborCountSchema, laborUnitPriceSchema } from "./labor.js";
import "dotenv/config";
import { serve } from "@hono/node-server";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { clientAddress } from "./clientAddress.js";
import { bodyLimit } from "hono/body-limit";
import { secureHeaders } from "hono/secure-headers";
import { getCookie } from "hono/cookie";
import { fingerprint, sessionCookie } from "./security.js";
import { configureIdentity } from "./identityRoutes.js";
import type { AppEnv } from "./env.js";
import { businessTransaction, lockProject, withProjectLock, rejectProjectWrite } from "./projectWrites.js";
import { Hono, type MiddlewareHandler } from "hono";
import { cors } from "hono/cors";
import { zValidator } from "@hono/zod-validator";
import { PrismaPg } from "@prisma/adapter-pg";
import { z } from "zod";
import { PrismaClient } from "./generated/prisma/client.js";
import bcrypt from "bcryptjs";
import { HTTPException } from "hono/http-exception";

const connectionString = process.env.DATABASE_URL;

const jwtSecret = process.env.JWT_SECRET;

if (!connectionString) {
  throw new Error("DATABASE_URLが設定されていません");
}

if (!jwtSecret) {
  throw new Error("JWT_SECRETが設定されていません");
}

const production = process.env.NODE_ENV === "production";
const uiOrigin = new URL(process.env.UI_ORIGIN ?? "http://localhost:5173").origin;
if (production && (jwtSecret.length < 32 || new URL(uiOrigin).protocol !== "https:")) {
  throw new Error("本番では32文字以上のJWT_SECRETとHTTPSのUI_ORIGINを設定してください");
}
const cookieOptions = { httpOnly: true, secure: production, sameSite: "Lax" as const, path: "/" };
const dummyPasswordHash = await bcrypt.hash(randomUUID(), 12);

const adapter = new PrismaPg({ connectionString });
export const prisma = new PrismaClient({ adapter });

export const app = new Hono<AppEnv>();

app.onError((error, c) => {
  if (error instanceof HTTPException) return error.getResponse();
  console.error("Request failed:", error.name, "code" in error && typeof error.code === "string" && /^P[0-9]{4}$/.test(error.code) ? error.code : "internal");
  return c.json({ message: "処理に失敗しました。時間をおいて再試行してください。" }, 500);
});
app.use("*", secureHeaders());
app.use("*", bodyLimit({ maxSize: 16 * 1024, onError: c => c.json({ message: "入力内容が大きすぎます" }, 413) }));
app.use("*", async (c, next) => {
  c.header("Cache-Control", "no-store");
  const mutation = !["GET", "HEAD", "OPTIONS"].includes(c.req.method);
  const origin = c.req.header("Origin");
  // Cookie-authenticated writes require an exact trusted origin; login is protected too.
  if (mutation && ((origin && origin !== uiOrigin) || (getCookie(c, sessionCookie) && !origin))) {
    return c.json({ message: "許可されていない接続元です" }, 403);
  }
  await next();
});

app.use(
  "*",
  cors({
    origin: uiOrigin,
    credentials: true,
    exposeHeaders: ["Retry-After"],
    allowMethods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allowHeaders: ["Content-Type", "Authorization"],
  }),
);

// Atomic database counters survive restarts and are shared by multiple API instances.
async function reserveLoginAttempt(key: string, limit: number) {
  const rows = await prisma.$queryRaw<{ count: number; expiresAt: Date }[]>`
    INSERT INTO "LoginAttempt" ("key", "count", "expiresAt")
    VALUES (${key}, 1, CURRENT_TIMESTAMP + INTERVAL '15 minutes')
    ON CONFLICT ("key") DO UPDATE SET
      "count" = CASE WHEN "LoginAttempt"."expiresAt" <= CURRENT_TIMESTAMP THEN 1 ELSE LEAST("LoginAttempt"."count" + 1, ${limit + 1}) END,
      "expiresAt" = CASE WHEN "LoginAttempt"."expiresAt" <= CURRENT_TIMESTAMP THEN CURRENT_TIMESTAMP + INTERVAL '15 minutes' ELSE "LoginAttempt"."expiresAt" END
    RETURNING "count", "expiresAt"
  `;
  return { allowed: rows[0].count <= limit, retryAfter: Math.max(1, Math.ceil((rows[0].expiresAt.getTime() - Date.now()) / 1000)) };
}

const authIpLimit: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.req.method !== "POST") return next();
  const address = clientAddress(c);
  await prisma.loginAttempt.deleteMany({ where: { expiresAt: { lte: new Date() } } });
  const attempt = await reserveLoginAttempt("ip:" + fingerprint(address, jwtSecret), 50);
  if (!attempt.allowed) {
    c.header("Retry-After", String(attempt.retryAfter));
    return c.json({ message: "ログイン試行が多すぎます。15分ほど待ってから再試行してください。" }, 429);
  }
  await next();
};
app.use("/auth/login", authIpLimit);
app.use("/auth/activate", authIpLimit);

const scheduleDate = z.iso.date().transform((value) => new Date(value + "T00:00:00.000Z"));
const optionalScheduleDate = scheduleDate.nullish().transform((value) => value ?? null);
const todayJapan = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo" }).format(new Date());

const createProjectSchema = z.object({
  taxBasisConfirmed: z.boolean().optional(),
  hasAdditionalWork: z.boolean().nullish(),
  laborUnitPrice: laborUnitPriceSchema.nullish().transform((value) => value ?? null),
  targetProfitMargin: z.number().int().min(0).max(100).nullish().transform((value) => value ?? null),
  name: z.string().trim().max(200).nullish().transform((value) => value || null),
  address: z.string().trim().min(1).max(500),
  structure: z.string().trim().min(1).max(100),
  areaTsubo: z.number().positive(),
  contractPrice: z.number().int().min(0).max(2_147_483_647),
  startDate: scheduleDate,
  plannedEndDate: optionalScheduleDate,
  completedDate: optionalScheduleDate,
}).superRefine((input, ctx) => {
  for (const field of ["plannedEndDate", "completedDate"] as const) {
    if (input[field] && input[field] < input.startDate) ctx.addIssue({ code: "custom", path: [field], message: "着工日より前の日付は登録できません" });
  }
  if (input.completedDate && input.completedDate.toISOString().slice(0, 10) > todayJapan()) ctx.addIssue({ code: "custom", path: ["completedDate"], message: "完工日に未来の日付は登録できません" });
});

const newProjectSchema = createProjectSchema.refine(input => input.taxBasisConfirmed === true, { path: ["taxBasisConfirmed"], message: "税込基準の金額であることを確認してください" });

const createCostEntrySchema = z.object({
  category: z.enum([
    "DISPOSAL",
    "LABOR",
    "VEHICLE",
    "MACHINERY",
    "ATTACHMENT",
    "LEASE",
    "SUBCONTRACT",
    "MISC",
  ]),
  detail: z.string().trim().max(100).optional(),
  amount: z.number().int().positive().optional(),
  laborCount: laborCountSchema.nullish(),
  disposalQuantity: disposalFields.disposalQuantity.nullish(),
  disposalUnit: disposalFields.disposalUnit.nullish(),
  disposalUnitPrice: disposalFields.disposalUnitPrice.nullish(),
  disposalTaxRate: disposalFields.disposalTaxRate.nullish(),
  occurredAt: z.string().trim().min(1).pipe(z.coerce.date()),
  memo: z.string().trim().max(200).optional(),
});

const updateCostEntrySchema = z.object({
  category: z.enum([
    "DISPOSAL",
    "LABOR",
    "VEHICLE",
    "MACHINERY",
    "ATTACHMENT",
    "LEASE",
    "SUBCONTRACT",
    "MISC",
  ]),
  detail: z.string().trim().max(100).nullable(),
  amount: z.number().int().positive().optional(),
  laborCount: laborCountSchema.nullish(),
  disposalQuantity: disposalFields.disposalQuantity.nullish(),
  disposalUnit: disposalFields.disposalUnit.nullish(),
  disposalUnitPrice: disposalFields.disposalUnitPrice.nullish(),
  disposalTaxRate: disposalFields.disposalTaxRate.nullish(),
  occurredAt: z.string().trim().min(1).pipe(z.coerce.date()),
  memo: z.string().trim().max(200).nullable(),
});

app.get("/", (c) => {
  return c.text("Hello Hono!");
});

const { requireAuth, requireIdentity: requireAuthenticatedCompany, requireAdmin } = configureIdentity(app, prisma, {
  secret: jwtSecret, origin: uiOrigin, production, dummyHash: dummyPasswordHash, reserveAttempt: reserveLoginAttempt,
});

app.use("/calendar", requireAuth);
app.use("/calendar/*", requireAuth);
app.use("/calendar", requireAuthenticatedCompany);
app.use("/calendar/*", requireAuthenticatedCompany);
app.use("/projects", requireAuth);
app.use("/projects/*", requireAuth);
app.use("/projects", requireAuthenticatedCompany);
app.use("/projects/*", requireAuthenticatedCompany);

app.use("/projects/*", async (c, next) => {
  if (c.req.method === "DELETE" || /\/(finalize|reopen)$/.test(c.req.path)) return requireAdmin(c, next);
  await next();
});
app.use("/calendar/*", async (c, next) => {
  if (c.req.method === "DELETE") return requireAdmin(c, next);
  await next();
});

app.use("/costs", requireAuth);
app.use("/costs", requireAuthenticatedCompany);

app.get("/costs", async (c) => {
  const company = c.get("authenticatedCompany");

  const costs = await prisma.costEntry.findMany({
    where: {
      project: {
        is: {
          companyId: company.id,
        },
      },
    },
    select: {
      id: true,
      category: true,
      detail: true,
      amount: true,
      occurredAt: true,
      memo: true,
      disposalQuantity: true,
      disposalUnit: true,
      disposalUnitPrice: true,
      disposalTaxRate: true,
      disposalSubtotal: true,
      disposalTaxAmount: true,
      laborCount: true,
      laborUnitPrice: true,
      project: {
        select: {
          id: true,
          address: true,
          name: true,
        },
      },
    },
    orderBy: [
      { occurredAt: "desc" },
      { id: "desc" },
    ],
  });

  return c.json(costs.map((entry) => ({ ...entry, laborCount: entry.laborCount?.toNumber() ?? null, disposalQuantity: entry.disposalQuantity?.toNumber() ?? null, disposalTaxRate: entry.disposalTaxRate?.toNumber() ?? null })));
});

const isMetalSale = (entry: { category: string; detail: string | null }) =>
  entry.category === "DISPOSAL" && entry.detail === "金属";

const summarizeCosts = (entries: { category: string; detail: string | null; amount: number }[]) =>
  entries.reduce(
    (totals, entry) => {
      if (isMetalSale(entry)) {
        totals.saleIncome += entry.amount;
      } else {
        totals.cost += entry.amount;
      }
      return totals;
    },
    { cost: 0, saleIncome: 0 },
  );


app.get("/calendar", async c => {
  return c.json(await prisma.calendarEntry.findMany({ where: { companyId: c.get("authenticatedCompany").id }, orderBy: { startDate: "asc" } }));
});

const calendarConflictMessage = "この現場には既に予定が紐づいています。既存の予定を編集してください。";
const handleCalendarConflict = (error: unknown) => {
  if (error && typeof error === "object" && "code" in error && error.code === "P2002") return null;
  throw error;
};

app.post("/calendar", zValidator("json", calendarSchema), async c => {
  const companyId = c.get("authenticatedCompany").id;
  const input = c.req.valid("json");
  const entry = await businessTransaction(prisma, c.get("authenticatedUser"), async tx => {
    const project = input.projectId ? await lockProject(tx, input.projectId, companyId) : null;
    if (project && await tx.calendarEntry.findFirst({ where: { projectId: project.id } })) rejectProjectWrite(409, calendarConflictMessage);
    if (project?.completedDate && input.startDate > project.completedDate) rejectProjectWrite(400, "着工日を実際の完工日より後にはできません");
    if (project) await tx.project.update({ where: { id: project.id }, data: { startDate: input.startDate, plannedEndDate: input.plannedEndDate, originalPlannedEndDate: project.originalPlannedEndDate ?? input.plannedEndDate } });
    return tx.calendarEntry.create({ data: { ...input, companyId } });
  }).catch(handleCalendarConflict);
  if (!entry) return c.json({ message: calendarConflictMessage }, 409);
  return c.json(entry, 201);
});

app.put("/calendar/:id", zValidator("json", calendarSchema), async c => {
  const companyId = c.get("authenticatedCompany").id;
  const id = Number(c.req.param("id"));
  if (!Number.isSafeInteger(id) || id <= 0) return c.json({ message: "予定IDが正しくありません" }, 400);
  const input = c.req.valid("json");
  const updated = await businessTransaction(prisma, c.get("authenticatedUser"), async tx => {
    const entry = await tx.calendarEntry.findFirst({ where: { id, companyId } });
    if (!entry) rejectProjectWrite(404, "予定が見つかりません");
    // Lock the original and destination projects in a fixed order, also preventing unlinking a finalized project.
    const ids = [...new Set([entry.projectId, input.projectId].filter((value): value is number => value != null))].sort((a, b) => a - b);
    const projects = [];
    for (const projectId of ids) projects.push(await lockProject(tx, projectId, companyId));
    const project = projects.find(project => project.id === input.projectId);
    if (project && await tx.calendarEntry.findFirst({ where: { projectId: project.id, id: { not: id } } })) rejectProjectWrite(409, calendarConflictMessage);
    if (project?.completedDate && input.startDate > project.completedDate) rejectProjectWrite(400, "着工日を実際の完工日より後にはできません");
    if (project) await tx.project.update({ where: { id: project.id }, data: { startDate: input.startDate, plannedEndDate: input.plannedEndDate, originalPlannedEndDate: project.originalPlannedEndDate ?? input.plannedEndDate } });
    return tx.calendarEntry.update({ where: { id }, data: input });
  }).catch(handleCalendarConflict);
  if (!updated) return c.json({ message: calendarConflictMessage }, 409);
  return c.json(updated);
});

app.delete("/calendar/:id", async c => {
  const companyId = c.get("authenticatedCompany").id;
  const id = Number(c.req.param("id"));
  if (!Number.isSafeInteger(id) || id <= 0) return c.json({ message: "予定IDが正しくありません" }, 400);
  await businessTransaction(prisma, c.get("authenticatedUser"), async tx => {
    const entry = await tx.calendarEntry.findFirst({ where: { id, companyId } });
    if (!entry) rejectProjectWrite(404, "予定が見つかりません");
    if (entry.projectId !== null) rejectProjectWrite(409, "現場登録済みの予定は削除できません。現場詳細から確認してください。");
    // Do not remove an entry that was linked by a concurrent registration.
    const deleted = await tx.calendarEntry.deleteMany({ where: { id, companyId, projectId: null } });
    if (!deleted.count) rejectProjectWrite(409, "予定が更新されています。最新の情報を読み込み直してください。");
  }, true);
  return c.body(null, 204);
});

app.post("/calendar/:id/register", zValidator("json", newProjectSchema), async c => {
  const companyId = c.get("authenticatedCompany").id;
  const id = Number(c.req.param("id"));
  if (!Number.isSafeInteger(id) || id <= 0) return c.json({ message: "予定IDが正しくありません" }, 400);
  const entry = await prisma.calendarEntry.findFirst({ where: { id, companyId } });
  if (!entry) return c.json({ message: "予定が見つかりません" }, 404);
  if (entry.projectId) return c.json({ message: "この予定は現場登録済みです" }, 409);
  const input = c.req.valid("json");
  const project = await businessTransaction(prisma, c.get("authenticatedUser"), async tx => {
    // Claim the entry before creating a project, preventing duplicate registrations.
    const claim = await tx.calendarEntry.updateMany({ where: { id, companyId, projectId: null }, data: { updatedAt: new Date() } });
    if (!claim.count) return null;
    const created = await tx.project.create({ data: { ...input, companyId, originalPlannedEndDate: input.plannedEndDate } });
    await tx.calendarEntry.update({ where: { id }, data: { projectId: created.id, startDate: input.startDate, plannedEndDate: input.plannedEndDate } });
    return created;
  });
  if (!project) return c.json({ message: "この予定は現場登録済みです" }, 409);
  return c.json({ ...project, cost: 0, saleIncome: 0 }, 201);
});

app.get("/projects", async (c) => {
  const company = c.get("authenticatedCompany");

  const projects = await prisma.project.findMany({
    where: {
      companyId: company.id,
    },
    include: {
      costs: {
        select: {
          amount: true,
          category: true,
          detail: true,
        },
      },
    },
    orderBy: {
      id: "asc",
    },
  });

  const projectsWithCost = projects.map(({ costs, ...project }) => ({
    ...project,
    targetProfitMargin: project.targetProfitMargin,
    ...summarizeCosts(costs),
  }));

  return c.json(projectsWithCost);
});

app.get("/projects/:id", async (c) => {
  const company = c.get("authenticatedCompany");

  const projectId = Number(c.req.param("id"));

  if (!Number.isInteger(projectId) || projectId <= 0) {
    return c.json({ message: "現場IDが正しくありません" }, 400);
  }

  const project = await prisma.project.findFirst({
    where: {
      id: projectId,
      companyId: company.id,
    },
    include: {
      costs: {
        orderBy: {
          occurredAt: "desc",
        },
      },
    },
  });

  if (!project) {
    return c.json({ message: "現場が見つかりません" }, 404);
  }

  const totals = summarizeCosts(project.costs);

  return c.json({
    ...project,
    costs: project.costs.map((entry) => ({ ...entry, laborCount: entry.laborCount?.toNumber() ?? null, disposalQuantity: entry.disposalQuantity?.toNumber() ?? null, disposalTaxRate: entry.disposalTaxRate?.toNumber() ?? null })),
    targetProfitMargin: project.targetProfitMargin,
    ...totals,
  });
});

app.post("/projects", zValidator("json", newProjectSchema), async (c) => {
  const company = c.get("authenticatedCompany");

  const project = await businessTransaction(prisma, c.get("authenticatedUser"), tx => tx.project.create({
    data: {
      ...c.req.valid("json"),
      companyId: company.id,
      originalPlannedEndDate: c.req.valid("json").plannedEndDate,
    },
  }));

  return c.json(
    {
      ...project,
      targetProfitMargin: project.targetProfitMargin,
      cost: 0,
      saleIncome: 0,
    },
    201,
  );
});

app.put("/projects/:id", zValidator("json", createProjectSchema), async (c) => {
  const company = c.get("authenticatedCompany");

  const projectId = Number(c.req.param("id"));

  if (!Number.isInteger(projectId) || projectId <= 0) {
    return c.json({ message: "現場IDが正しくありません" }, 400);
  }

  const updatedProject = await withProjectLock(prisma, projectId, c.get("authenticatedUser"), async (tx, existingProject) => {
    const updated = await tx.project.update({
      where: {
        id: projectId,
      },
      data: { ...c.req.valid("json"), originalPlannedEndDate: existingProject.originalPlannedEndDate ?? c.req.valid("json").plannedEndDate },
      include: {
        costs: {
          select: {
            amount: true,
            category: true,
            detail: true,
          },
        },
      },
    });

    await tx.calendarEntry.updateMany({
      where: { projectId, companyId: company.id },
      data: { startDate: updated.startDate, plannedEndDate: updated.plannedEndDate },
    });
    return updated;
  });

  const { costs, ...project } = updatedProject;

  const totals = summarizeCosts(costs);

  return c.json({
    ...project,
    targetProfitMargin: project.targetProfitMargin,
    ...totals,
  });
});

app.delete("/projects/:id", async (c) => {
  const company = c.get("authenticatedCompany");

  const projectId = Number(c.req.param("id"));

  if (!Number.isInteger(projectId) || projectId <= 0) {
    return c.json({ message: "現場IDが正しくありません" }, 400);
  }

  await withProjectLock(prisma, projectId, c.get("authenticatedUser"), tx => tx.project.delete({ where: { id: projectId } }), false, true);

  return c.body(null, 204);
});

app.post(
  "/projects/:id/costs",
  zValidator("json", createCostEntrySchema),
  async (c) => {
    const company = c.get("authenticatedCompany");

    const projectId = Number(c.req.param("id"));

    if (!Number.isInteger(projectId) || projectId <= 0) {
      return c.json({ message: "現場IDが正しくありません" }, 400);
    }

    return withProjectLock(prisma, projectId, c.get("authenticatedUser"), async (tx, project) => {
      let calculated;
      try {
        const input = c.req.valid("json");
        calculated = isDisposal(input)
          ? { ...calculateDisposal(input), laborCount: null, laborUnitPrice: null }
          : { ...calculateCost(input, project.laborUnitPrice), ...emptyDisposal };
      } catch {
        return c.json({ message: "数量・単位・単価・税率・人数・金額を確認してください。人工単価未設定の場合は現場編集で設定してください。" }, 400);
      }

      const costEntry = await tx.costEntry.create({
        data: {
          projectId,
          ...c.req.valid("json"),
          ...calculated,
        },
      });

      return c.json({ ...costEntry, laborCount: costEntry.laborCount?.toNumber() ?? null, disposalQuantity: costEntry.disposalQuantity?.toNumber() ?? null, disposalTaxRate: costEntry.disposalTaxRate?.toNumber() ?? null }, 201);
    });
  },
);

app.put(
  "/projects/:projectId/costs/:costId",
  zValidator("json", updateCostEntrySchema),
  async (c) => {
    const company = c.get("authenticatedCompany");

    const projectId = Number(c.req.param("projectId"));

    const costId = Number(c.req.param("costId"));

    if (
      !Number.isInteger(projectId) ||
      projectId <= 0 ||
      !Number.isInteger(costId) ||
      costId <= 0
    ) {
      return c.json({ message: "IDが正しくありません" }, 400);
    }

    return withProjectLock(prisma, projectId, c.get("authenticatedUser"), async tx => {
      const existingCostEntry = await tx.costEntry.findFirst({
        where: {
          id: costId,
          projectId,
          project: {
            is: {
              companyId: company.id,
            },
          },
        },
        select: {
          id: true,
          category: true,
          detail: true,
          disposalQuantity: true,
          disposalUnit: true,
          disposalUnitPrice: true,
          disposalTaxRate: true,
          disposalSubtotal: true,
          disposalTaxAmount: true,
          laborCount: true,
          laborUnitPrice: true,
          project: { select: { laborUnitPrice: true } },
        },
      });

      if (!existingCostEntry) {
        return c.json({ message: "工事原価が見つかりません" }, 404);
      }

      let calculated;
      try {
        const input = c.req.valid("json");
        const legacyDisposal = isLegacyDisposal(existingCostEntry);
        // Explicit calculation fields allow conversion even before a metal sale is saved.
        const hasDisposalInput = input.disposalQuantity != null || input.disposalUnit != null || input.disposalUnitPrice != null || input.disposalTaxRate != null;
        calculated = isDisposal(input) && (!legacyDisposal || hasDisposalInput)
          ? { ...calculateDisposal(input), laborCount: null, laborUnitPrice: null }
          : { ...calculateCost(input, existingCostEntry.project.laborUnitPrice, existingCostEntry), ...emptyDisposal };
      } catch {
        return c.json({ message: "数量・単位・単価・税率・人数・金額を確認してください。" }, 400);
      }

      const updatedCostEntry = await tx.costEntry.update({
        where: {
          id: costId,
        },
        data: { ...c.req.valid("json"), ...calculated },
      });

      return c.json({ ...updatedCostEntry, laborCount: updatedCostEntry.laborCount?.toNumber() ?? null, disposalQuantity: updatedCostEntry.disposalQuantity?.toNumber() ?? null, disposalTaxRate: updatedCostEntry.disposalTaxRate?.toNumber() ?? null });
    });
  },
);

app.delete("/projects/:projectId/costs/:costId", async (c) => {
  const company = c.get("authenticatedCompany");

  const projectId = Number(c.req.param("projectId"));

  const costId = Number(c.req.param("costId"));

  if (
    !Number.isInteger(projectId) ||
    projectId <= 0 ||
    !Number.isInteger(costId) ||
    costId <= 0
  ) {
    return c.json({ message: "IDが正しくありません" }, 400);
  }

  await withProjectLock(prisma, projectId, c.get("authenticatedUser"), async tx => {
    const existingCostEntry = await tx.costEntry.findFirst({
      where: {
        id: costId,
        projectId,
        project: {
          is: {
            companyId: company.id,
          },
        },
      },
      select: {
        id: true,
      },
    });

    if (!existingCostEntry) {
      rejectProjectWrite(404, "工事原価が見つかりません");
    }

    await tx.costEntry.delete({
      where: {
        id: costId,
      },
    });

  }, false, true);

  return c.body(null, 204);
});


app.post("/projects/:id/finalize", async c => {
  const id = Number(c.req.param("id"));
  if (!Number.isSafeInteger(id) || id <= 0) return c.json({ message: "現場IDが正しくありません" }, 400);
  const result = await withProjectLock(prisma, id, c.get("authenticatedUser"), async (tx, project) => {
    if (project.profitFinalizedAt) return project;
    if (!project.completedDate) rejectProjectWrite(409, "完工後に採算を確定できます。現場編集で実際の完工日を入力してください。");
    if (!project.taxBasisConfirmed) rejectProjectWrite(409, "請負金額・原価・売却収入の税込基準を確認してください。");
    return tx.project.update({ where: { id }, data: { profitFinalizedAt: new Date() } });
  }, true, true);
  return c.json(result);
});

app.post("/projects/:id/reopen", async c => {
  const id = Number(c.req.param("id"));
  if (!Number.isSafeInteger(id) || id <= 0) return c.json({ message: "現場IDが正しくありません" }, 400);
  const result = await withProjectLock(prisma, id, c.get("authenticatedUser"), (tx) => tx.project.update({ where: { id }, data: { profitFinalizedAt: null } }), true, true);
  return c.json(result);
});

app.put("/projects/:id/tax-basis", zValidator("json", z.object({ taxBasisConfirmed: z.boolean() })), async c => {
  const id = Number(c.req.param("id"));
  if (!Number.isSafeInteger(id) || id <= 0) return c.json({ message: "現場IDが正しくありません" }, 400);
  const result = await withProjectLock(prisma, id, c.get("authenticatedUser"), tx => tx.project.update({ where: { id }, data: c.req.valid("json") }));
  return c.json(result);
});

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) serve(
  {
    fetch: app.fetch,
    port: 3000,
  },
  (info) => {
    console.log(`Server is running on http://localhost:${info.port}`);
  },
);
