import { Hono } from "hono";
import type { AppEnv } from "./env.js";
import { app } from "./index.js";

// Vercel Services preserves /api in the incoming URL. Local index.ts keeps
// its existing unprefixed routes for Vite's development proxy.
const server = new Hono<AppEnv>().route("/api", app);
export default server;
