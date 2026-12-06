import "dotenv/config";
import { parseArgs } from "node:util";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client.js";
import { loginIdSchema } from "../src/security.js";
import { projectTransaction } from "../src/projectWrites.js";
import { appendAudit } from "../src/audit.js";
import { issueActivation, lockCompany, lockTargetUser } from "../src/accounts.js";

class InputError extends Error {}
async function main() {
  const { values } = parseArgs({ options: { company: { type: "string" }, "login-id": { type: "string" }, name: { type: "string" }, bootstrap: { type: "boolean" }, list: { type: "boolean" }, help: { type: "boolean", short: "h" } } });
  if (values.help) {
    console.log("ローカル管理専用。個人ID一覧: npm run accounts:list --workspace apps/api");
    console.log("初期管理者: npm run admin:bootstrap --workspace apps/api -- --company <会社ID> --login-id <個人ID> --name <氏名>");
    console.log("本人用リンク再発行: npm run password:reset --workspace apps/api -- --company <会社ID> --login-id <個人ID>");
    console.log("パスワードは引数で受け付けません。本人が24時間有効の一度限りのリンクで設定します。");
    return;
  }
  if (values.list && (values.company || values['login-id'] || values.bootstrap || values.name)) throw new InputError("--listは他の操作と併用できません。");
  if (!values.list && (!loginIdSchema.safeParse(values.company).success || !loginIdSchema.safeParse(values['login-id']).success)) throw new InputError("--companyと--login-idを指定してください。");
  if (values.bootstrap && (!values.name?.trim() || values.name.trim().length > 100)) throw new InputError("--nameで氏名を指定してください。");
  if (!values.bootstrap && values.name) throw new InputError("--nameは初期管理者登録時だけ指定できます。");
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new InputError("DATABASE_URLを設定してください。");
  const target = new URL(connectionString);
  if (process.env.NODE_ENV === "production" || !["localhost", "127.0.0.1", "[::1]"].includes(target.hostname)) throw new InputError("ローカル専用です。本番・共有DBには実行できません。");
  const origin = new URL(process.env.UI_ORIGIN || "http://localhost:5173");
  if (!["http:", "https:"].includes(origin.protocol)) throw new InputError("UI_ORIGINが正しくありません。");
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
  try {
    if (values.list) {
      console.table(await prisma.company.findMany({ select: { code: true, name: true }, orderBy: { code: "asc" } }));
      console.table(await prisma.user.findMany({ select: { companyId: true, loginId: true, displayName: true, role: true, status: true }, orderBy: [{ companyId: "asc" }, { loginId: "asc" }] }));
      return;
    }
    const company = await prisma.company.findUnique({ where: { code: values.company } });
    if (!company) throw new InputError("会社が見つかりません。");
    const result = await projectTransaction(prisma, async tx => {
      await lockCompany(tx, company.id);
      if (values.bootstrap) {
        if (await tx.user.count({ where: { companyId: company.id } })) throw new InputError("社員は登録済みです。既存の管理者を確認し、必要ならリンクを再発行してください。");
        const user = await tx.user.create({ data: { companyId: company.id, loginId: values['login-id']!, displayName: values.name!.trim(), role: "ADMIN" } });
        await appendAudit(tx, null, company.id, "user", user.id, "CREATE", null, user);
        return issueActivation(tx, null, user, "INVITE", origin.origin);
      }
      const found = await tx.user.findUnique({ where: { companyId_loginId: { companyId: company.id, loginId: values['login-id']! } } });
      if (!found) throw new InputError("個人IDが見つかりません。");
      const user = await lockTargetUser(tx, found.id, company.id);
      if (user.status === "DISABLED") throw new InputError("停止中です。管理者が利用再開してから実行してください。");
      return issueActivation(tx, null, user, user.status === "INVITED" ? "INVITE" : "RESET", origin.origin);
    });
    console.log("会社ID: " + company.code + " / 個人ID: " + result.user.loginId);
    console.log("本人だけに渡す設定リンク（24時間・一度限り）: " + result.activationUrl);
    console.log("有効期限: " + result.expiresAt.toISOString());
  } finally { await prisma.$disconnect(); }
}
main().catch(error => { console.error(error instanceof InputError ? error.message : "処理に失敗しました。引数・DB接続と管理手順を確認してください。"); process.exitCode = 1; });
