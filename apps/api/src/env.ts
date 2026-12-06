import type { JwtVariables } from "hono/jwt";
import type { Actor } from "./audit.js";

export type AppEnv = { Variables: JwtVariables & {
  authenticatedCompany: { id: number; code: string; name: string };
  authenticatedUser: Actor & { loginId: string };
} };
