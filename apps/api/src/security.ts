import { createHmac } from "node:crypto";
import { z } from "zod";

export const passwordSchema = z.string().min(8).max(72).regex(/^[\x21-\x7e]+$/, "パスワードは半角英数字・記号で入力してください（空白不可）");
export const loginIdSchema = z.string().min(1).max(50).regex(/^[A-Za-z0-9_-]+$/);

export const loginSchema = z.object({
  companyCode: loginIdSchema,
  loginId: loginIdSchema,
  password: passwordSchema,
});

export const fingerprint = (value: string, secret: string) => createHmac("sha256", secret).update(value).digest("hex");
export const accountAttemptKeys = (companyCode: string, loginId: string, userId: string, secret: string) => ["account:" + fingerprint(JSON.stringify([companyCode, loginId]), secret), "password:" + fingerprint(userId, secret)];
export const sessionCookie = "genba_session";
export const sessionSeconds = 8 * 60 * 60;
