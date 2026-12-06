import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client.js";
import { loginIdSchema } from "../src/security.js";
const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("DATABASE_URLが設定されていません");
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
try {
  const code = loginIdSchema.parse(process.env.SEED_COMPANY_CODE);
  const name = process.env.SEED_COMPANY_NAME?.trim();
  if (!name) throw new Error("SEED_COMPANY_NAMEが設定されていません");
  await prisma.company.upsert({ where: { code }, update: {}, create: { code, name } });
  console.log("会社を作成・確認しました。admin:bootstrapで初期管理者を登録してください。");
} catch { console.error("会社作成に失敗しました。環境変数と接続先を確認してください。"); process.exitCode = 1; }
finally { await prisma.$disconnect(); }
