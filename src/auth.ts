import type { Context } from "hono";
import { constantTimeEqual, sha256Hex } from "./crypto.js";
import type { AuthUser } from "./db.js";
import { unixNow } from "./time.js";

export function bearerToken(c: Context): string | null {
  const header = c.req.header("authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(header);
  return match?.[1]?.trim() || null;
}

export async function authenticateUser(c: Context, db: D1Database): Promise<AuthUser | null> {
  const token = bearerToken(c);
  if (!token) return null;
  const tokenHash = await sha256Hex(token);
  const row = await db
    .prepare(
      `SELECT u.id, u.role, u.display_name, t.id AS token_id, t.label AS token_label
       FROM connector_tokens t
       JOIN users u ON u.id = t.user_id
       WHERE t.token_hash = ? AND t.revoked_at IS NULL`
    )
    .bind(tokenHash)
    .first<AuthUser>();
  if (!row) return null;

  const now = unixNow();
  c.executionCtx?.waitUntil(
    db.prepare("UPDATE connector_tokens SET last_used_at = ? WHERE id = ?").bind(now, row.token_id).run()
  );
  return row;
}

export async function authenticateCentral(c: Context, centralApiKey: string): Promise<boolean> {
  const token = bearerToken(c);
  if (!token || !centralApiKey) return false;
  const [givenHash, expectedHash] = await Promise.all([sha256Hex(token), sha256Hex(centralApiKey)]);
  return constantTimeEqual(givenHash, expectedHash);
}
