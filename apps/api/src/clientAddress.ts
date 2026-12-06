import { isIP } from "node:net";
import type { Context } from "hono";
import { getConnInfo } from "@hono/node-server/conninfo";

export function clientAddress(c: Context): string {
  // Trust this header only inside Vercel's runtime, where the platform sets it.
  // Outside Vercel, client-supplied forwarding headers never determine limits.
  if (process.env.VERCEL === "1") {
    const address = c.req.header("x-vercel-forwarded-for")?.trim();
    return address && isIP(address) ? address : "unknown";
  }
  // Render's public ingress passes through Cloudflare. Validate the single
  // edge-provided IP instead of trusting an arbitrary X-Forwarded-For chain.
  if (process.env.RENDER === "true") {
    const address = c.req.header("cf-connecting-ip")?.trim();
    return address && isIP(address) ? address : "unknown";
  }
  try { return getConnInfo(c).remote.address ?? "unknown"; }
  catch { return "unknown"; }
}
