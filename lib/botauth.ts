import crypto from "node:crypto";

/**
 * Bot authentication for write/ops endpoints (receipts, stats, heartbeat).
 * Fails closed: if KINDER_BOT_SECRET is not set, every call is refused.
 * Accepts the secret in `x-kinder-bot-secret` or `Authorization: Bearer <secret>`.
 */
export function checkBotAuth(req: Request): { ok: true } | { ok: false; status: number; error: string } {
  const secret = process.env.KINDER_BOT_SECRET || "";
  if (!secret) {
    return { ok: false, status: 503, error: "Bot authentication is not configured. Set KINDER_BOT_SECRET." };
  }
  const header = req.headers.get("x-kinder-bot-secret");
  const bearer = req.headers.get("authorization");
  const provided = header || (bearer && bearer.toLowerCase().startsWith("bearer ") ? bearer.slice(7).trim() : "");
  if (!provided) {
    return { ok: false, status: 401, error: "Missing bot secret" };
  }
  const a = crypto.createHash("sha256").update(provided).digest();
  const b = crypto.createHash("sha256").update(secret).digest();
  if (!crypto.timingSafeEqual(a, b)) {
    return { ok: false, status: 401, error: "Invalid bot secret" };
  }
  return { ok: true };
}
