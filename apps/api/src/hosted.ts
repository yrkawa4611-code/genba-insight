import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { join } from "node:path";
import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { secureHeaders } from "hono/secure-headers";
import server from "./server.js";
import { prisma } from "./index.js";
import type { AppEnv } from "./env.js";

async function databaseReady() {
  // A plain SELECT 1 would also succeed before the identity migration exists.
  await prisma.$queryRaw`SELECT "id" FROM "User" LIMIT 1`;
}

export function createHostedApp(assetsRoot: string, readiness: () => Promise<unknown> = databaseReady) {
  const html = readFileSync(join(assetsRoot, "index.html"), "utf8");
  const host = new Hono<AppEnv>();
  host.use("*", secureHeaders());
  host.use("*", async (c, next) => {
    await next();
    // Includes / and /index.html served directly by the static middleware.
    if (c.res.headers.get("Content-Type")?.startsWith("text/html")) c.header("Cache-Control", "no-store");
  });
  host.get("/healthz", async c => {
    c.header("Cache-Control", "no-store");
    try { await readiness(); return c.json({ status: "ok" }); }
    catch { return c.json({ status: "unavailable" }, 503); }
  });
  host.route("/", server);
  // Unknown API paths must not fall through to the SPA or static files.
  host.all("/api/*", c => c.json({ message: "見つかりません。" }, 404));
  host.all("/api", c => c.json({ message: "見つかりません。" }, 404));
  host.use("*", serveStatic({ root: assetsRoot }));
  host.get("*", c => {
    if (!c.req.header("Accept")?.includes("text/html") || /\.[^/]+$/.test(c.req.path)) return c.notFound();
    c.header("Cache-Control", "no-store");
    return c.html(html);
  });
  return host;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? "3000");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("PORTが正しくありません。");
  const host = createHostedApp(fileURLToPath(new URL("../../ui/dist/", import.meta.url)));
  const listener = serve({ fetch: host.fetch, port, hostname: "0.0.0.0" });
  const stop = () => {
    const timer = setTimeout(() => process.exit(1), 25000).unref();
    listener.close(() => { void prisma.$disconnect().finally(() => { clearTimeout(timer); process.exit(0); }); });
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}
