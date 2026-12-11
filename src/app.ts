import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { authenticateCentral, authenticateUser } from "./auth.js";
import { canonicalContentHash, randomId, randomToken, sha256Hex } from "./crypto.js";
import { centralTopic, effectiveStatus, publicTopic, type AuthUser, type ShareTopicRow } from "./db.js";
import { llmsTxt, openapiDocument } from "./openapi.js";
import { problem } from "./problem.js";
import { clientIp, takeRateLimit } from "./ratelimit.js";
import { currentJapanMonthKey, unixNow } from "./time.js";
import { monthQuerySchema, shareTopicInputSchema } from "./validation.js";
import { renderApprovalPage, renderInvalidPage, renderStatusPage } from "./approval.js";

export interface Env {
  DB: D1Database;
  PUBLIC_URL: string;
  CENTRAL_API_KEY: string;
}

const APP_NAME = "fufu-enman-api";
const APPROVAL_TTL_SECONDS = 24 * 60 * 60;
const MAX_TOPICS_PER_USER = 50;

function htmlResponse(html: string, status = 200): Response {
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store"
    }
  });
}

async function requireUser(c: Context, db: D1Database): Promise<AuthUser | Response> {
  const user = await authenticateUser(c, db);
  if (!user) return problem(c, 401, "valid person-specific bearer token required");
  return user;
}

function isUser(value: AuthUser | Response): value is AuthUser {
  return !(value instanceof Response);
}

async function insertAudit(
  db: D1Database,
  input: {
    actorType: "user" | "central" | "approval_page" | "system";
    actorId: string | null;
    action: string;
    targetId: string;
    targetType?: string;
    metadata?: Record<string, unknown>;
  }
) {
  await db
    .prepare(
      `INSERT INTO audit_logs (id, actor_type, actor_id, action, target_type, target_id, metadata_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      randomId("audit"),
      input.actorType,
      input.actorId,
      input.action,
      input.targetType ?? "share_topic",
      input.targetId,
      JSON.stringify(input.metadata ?? {}),
      unixNow()
    )
    .run();
}

async function transitionOwnedTopic(
  db: D1Database,
  input: {
    topicId: string;
    userId: string;
    fromStatus: "pending" | "approved";
    toStatus: "cancelled" | "withdrawn";
    timeColumn: "cancelled_at" | "withdrawn_at";
    action: string;
    actorType: "user" | "approval_page";
    actorId: string | null;
    metadata?: Record<string, unknown>;
  }
): Promise<boolean> {
  const now = unixNow();
  const update = db
    .prepare(
      `UPDATE share_topics
       SET status = ?, ${input.timeColumn} = ?, updated_at = ?
       WHERE id = ? AND user_id = ? AND status = ?`
    )
    .bind(input.toStatus, now, now, input.topicId, input.userId, input.fromStatus);

  const audit = db
    .prepare(
      `INSERT INTO audit_logs (id, actor_type, actor_id, action, target_type, target_id, metadata_json, created_at)
       SELECT ?, ?, ?, ?, 'share_topic', ?, ?, ?
       WHERE EXISTS (SELECT 1 FROM share_topics WHERE id = ? AND status = ? AND updated_at = ?)`
    )
    .bind(
      randomId("audit"),
      input.actorType,
      input.actorId,
      input.action,
      input.topicId,
      JSON.stringify(input.metadata ?? {}),
      now,
      input.topicId,
      input.toStatus,
      now
    );

  const results = await db.batch([update, audit]);
  return (results[0]?.meta?.changes ?? 0) === 1;
}

async function transitionApprovalToken(
  db: D1Database,
  input: {
    approvalTokenHash: string;
    action: "approve" | "cancel";
  }
): Promise<boolean> {
  const now = unixNow();
  const approve = input.action === "approve";
  const update = approve
    ? db
        .prepare(
          `UPDATE share_topics
           SET status = 'approved', approved_at = ?, updated_at = ?
           WHERE approval_token_hash = ? AND status = 'pending' AND expires_at > ?`
        )
        .bind(now, now, input.approvalTokenHash, now)
    : db
        .prepare(
          `UPDATE share_topics
           SET status = 'cancelled', cancelled_at = ?, updated_at = ?
           WHERE approval_token_hash = ? AND status = 'pending'`
        )
        .bind(now, now, input.approvalTokenHash);

  const action = approve ? "share_topic_approved" : "share_topic_cancelled";
  const status = approve ? "approved" : "cancelled";
  const audit = db
    .prepare(
      `INSERT INTO audit_logs (id, actor_type, actor_id, action, target_type, target_id, metadata_json, created_at)
       SELECT ?, 'approval_page', NULL, ?, 'share_topic', id, ?, ?
       FROM share_topics
       WHERE approval_token_hash = ? AND status = ? AND updated_at = ?`
    )
    .bind(randomId("audit"), action, JSON.stringify({ surface: "browser_confirmation" }), now, input.approvalTokenHash, status, now);

  const results = await db.batch([update, audit]);
  return (results[0]?.meta?.changes ?? 0) === 1;
}

function validateIdempotencyKey(value: string | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > 128 || !/^[A-Za-z0-9_-]+$/.test(trimmed)) {
    throw new Error("Idempotency-Key must be 1-128 characters using only letters, numbers, underscore, or hyphen");
  }
  return trimmed;
}

export function createApp() {
  const app = new Hono<{ Bindings: Env }>();

  app.use("*", async (c, next) => {
    await next();
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
    c.header("X-Frame-Options", "DENY");
    c.header("Cross-Origin-Opener-Policy", "same-origin");
    c.header(
      "Content-Security-Policy",
      "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"
    );
    if (c.req.path.startsWith("/v1/") || c.req.path.startsWith("/approve/")) {
      c.header("Cache-Control", "no-store");
    }
  });

  app.use(
    "/v1/*",
    bodyLimit({
      maxSize: 32 * 1024,
      onError: (c) => problem(c, 413, "request body too large")
    })
  );

  app.use("/v1/*", async (c, next) => {
    const ip = clientIp(c.req.header("cf-connecting-ip"));
    if (!takeRateLimit(`ip:${ip}`, 120, 60_000)) {
      return problem(c, 429, "too many requests from this address; slow down");
    }
    return next();
  });

  app.get("/health", (c) => c.json({ ok: true, service: APP_NAME }));
  app.get("/healthz", (c) => c.json({ ok: true, service: APP_NAME }));
  app.get("/openapi.json", (c) => c.json(openapiDocument(c.env.PUBLIC_URL)));
  app.get("/llms.txt", (c) => c.text(llmsTxt(c.env.PUBLIC_URL)));
  app.get("/", (c) => c.text(llmsTxt(c.env.PUBLIC_URL)));

  app.get("/v1/whoami", async (c) => {
    const user = await requireUser(c, c.env.DB);
    if (!isUser(user)) return user;
    return c.json({
      role: user.role,
      display_name: user.display_name,
      operations: ["whoami", "createShareTopic", "listMyTopics", "revokeMyTopic"],
      privacy: {
        can_read_partner_topics: false,
        central_bot_reads_only_approved_topics: true
      }
    });
  });

  app.post("/v1/share-topics", async (c) => {
    const user = await requireUser(c, c.env.DB);
    if (!isUser(user)) return user;
    if (!takeRateLimit(`user:${user.id}:create`, 20, 60_000)) {
      return problem(c, 429, "too many draft creation requests; slow down");
    }

    let idempotencyKey: string | null;
    try {
      idempotencyKey = validateIdempotencyKey(c.req.header("idempotency-key"));
    } catch (error) {
      return problem(c, 400, error instanceof Error ? error.message : "invalid Idempotency-Key");
    }

    const raw = await c.req.json().catch(() => undefined);
    const parsed = shareTopicInputSchema.safeParse(raw);
    if (!parsed.success) {
      const detail = parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
        .join("; ");
      return problem(c, 400, detail || "invalid request body");
    }

    const now = unixNow();
    const contentHash = await canonicalContentHash(parsed.data);

    if (idempotencyKey) {
      const existing = await c.env.DB
        .prepare("SELECT * FROM share_topics WHERE user_id = ? AND idempotency_key = ?")
        .bind(user.id, idempotencyKey)
        .first<ShareTopicRow>();
      if (existing) {
        if (existing.content_hash !== contentHash) {
          return problem(c, 409, "this Idempotency-Key was already used with different content");
        }
        return c.json({
          status: effectiveStatus(existing, now) === "pending" ? "pending_approval" : effectiveStatus(existing, now),
          shared: existing.status === "approved",
          idempotent_replay: true,
          topic: { ...publicTopic(existing, now), visible_to_central_bot: existing.status === "approved" },
          approval_url: null,
          instruction_for_muse:
            "This is an idempotent replay. For security, the approval URL is only returned once. If the person cannot find it, cancel this draft and create a new draft with a fresh Idempotency-Key."
        });
      }
    }

    const topicId = randomId("topic");
    const approvalToken = randomToken("approval");
    const approvalTokenHash = await sha256Hex(approvalToken);
    const approvalUrl = `${c.env.PUBLIC_URL.replace(/\/$/, "")}/approve/${approvalToken}`;
    const monthKey = currentJapanMonthKey();
    const expiresAt = now + APPROVAL_TTL_SECONDS;

    const insertTopic = c.env.DB
      .prepare(
        `INSERT INTO share_topics (
          id, user_id, role, month_key, title, situation, feelings_or_impact, request, desired_outcome,
          content_hash, approval_token_hash, status, idempotency_key, created_at, updated_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)`
      )
      .bind(
        topicId,
        user.id,
        user.role,
        monthKey,
        parsed.data.title,
        parsed.data.situation,
        parsed.data.feelings_or_impact,
        parsed.data.request,
        parsed.data.desired_outcome,
        contentHash,
        approvalTokenHash,
        idempotencyKey,
        now,
        now,
        expiresAt
      );
    const insertCreateAudit = c.env.DB
      .prepare(
        `INSERT INTO audit_logs (id, actor_type, actor_id, action, target_type, target_id, metadata_json, created_at)
         VALUES (?, 'user', ?, 'share_topic_pending_created', 'share_topic', ?, ?, ?)`
      )
      .bind(randomId("audit"), user.id, topicId, JSON.stringify({ role: user.role }), now);

    try {
      await c.env.DB.batch([insertTopic, insertCreateAudit]);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (idempotencyKey && message.includes("UNIQUE constraint failed")) {
        const existing = await c.env.DB
          .prepare("SELECT * FROM share_topics WHERE user_id = ? AND idempotency_key = ?")
          .bind(user.id, idempotencyKey)
          .first<ShareTopicRow>();
        if (existing && existing.content_hash === contentHash) {
          return c.json({
            status: effectiveStatus(existing, now) === "pending" ? "pending_approval" : effectiveStatus(existing, now),
            shared: existing.status === "approved",
            idempotent_replay: true,
            topic: { ...publicTopic(existing, now), visible_to_central_bot: existing.status === "approved" },
            approval_url: null,
            instruction_for_muse:
              "This is an idempotent replay. For security, the approval URL is only returned once. If the person cannot find it, cancel this draft and create a new draft with a fresh Idempotency-Key."
          });
        }
        return problem(c, 409, "this Idempotency-Key was already used with different content");
      }
      throw error;
    }

    const row = await c.env.DB.prepare("SELECT * FROM share_topics WHERE id = ?").bind(topicId).first<ShareTopicRow>();
    if (!row) return problem(c, 500, "failed to create topic");

    return c.json(
      {
        status: "pending_approval",
        shared: false,
        topic: { ...publicTopic(row, now), visible_to_central_bot: false },
        approval_url: approvalUrl,
        approval_expires_at: new Date(expiresAt * 1000).toISOString(),
        instruction_for_muse:
          "Nothing has been shared yet. Show the person the exact content and approval_url, then stop. The person must open the approval_url in a browser and press the approval button. Do not call or automate that approval URL."
      },
      201
    );
  });

  app.get("/v1/share-topics", async (c) => {
    const user = await requireUser(c, c.env.DB);
    if (!isUser(user)) return user;
    const now = unixNow();
    const result = await c.env.DB
      .prepare("SELECT * FROM share_topics WHERE user_id = ? ORDER BY created_at DESC LIMIT ?")
      .bind(user.id, MAX_TOPICS_PER_USER)
      .all<ShareTopicRow>();
    return c.json({
      topics: (result.results ?? []).map((row) => ({
        ...publicTopic(row, now),
        visible_to_central_bot: row.status === "approved"
      }))
    });
  });

  app.post("/v1/share-topics/:id/revoke", async (c) => {
    const user = await requireUser(c, c.env.DB);
    if (!isUser(user)) return user;
    const topicId = c.req.param("id");
    const row = await c.env.DB
      .prepare("SELECT * FROM share_topics WHERE id = ? AND user_id = ?")
      .bind(topicId, user.id)
      .first<ShareTopicRow>();
    if (!row) return problem(c, 404, "topic not found");

    const now = unixNow();
    if (row.status !== "pending" && row.status !== "approved") {
      return problem(c, 409, `topic is already ${effectiveStatus(row, now)}`);
    }

    const cancellingPending = row.status === "pending";
    const changed = await transitionOwnedTopic(c.env.DB, {
      topicId,
      userId: user.id,
      fromStatus: row.status,
      toStatus: cancellingPending ? "cancelled" : "withdrawn",
      timeColumn: cancellingPending ? "cancelled_at" : "withdrawn_at",
      action: cancellingPending ? "share_topic_cancelled_by_owner" : "share_topic_withdrawn_by_owner",
      actorType: "user",
      actorId: user.id,
      metadata: { role: user.role }
    });
    if (!changed) return problem(c, 409, "topic state changed; refresh and try again");

    const updated = await c.env.DB.prepare("SELECT * FROM share_topics WHERE id = ?").bind(topicId).first<ShareTopicRow>();
    if (!updated) return problem(c, 404, "topic not found");
    return c.json({
      topic: { ...publicTopic(updated, unixNow()), visible_to_central_bot: updated.status === "approved" }
    });
  });

  app.get("/v1/central/shared-topics", async (c) => {
    if (!(await authenticateCentral(c, c.env.CENTRAL_API_KEY))) {
      return problem(c, 401, "valid shared-couple-bot bearer token required");
    }
    const month = c.req.query("month");
    if (month && !monthQuerySchema.safeParse(month).success) {
      return problem(c, 400, "month must be YYYY-MM");
    }
    const limit = Math.min(Math.max(Number(c.req.query("limit") ?? "50") || 50, 1), 100);
    const params: unknown[] = [];
    let sql = "SELECT * FROM share_topics WHERE status = 'approved'";
    if (month) {
      sql += " AND month_key = ?";
      params.push(month);
    }
    sql += " ORDER BY month_key DESC, created_at ASC LIMIT ?";
    params.push(limit);

    const result = await c.env.DB.prepare(sql).bind(...params).all<ShareTopicRow>();
    const now = unixNow();
    await insertAudit(c.env.DB, {
      actorType: "central",
      actorId: "central-bot",
      action: "central_shared_topics_listed",
      targetId: month ?? "all",
      targetType: "central_query",
      metadata: { count: result.results?.length ?? 0 }
    });
    return c.json({
      topics: (result.results ?? []).map((row) => centralTopic(row, now)),
      privacy: {
        approved_only: true,
        includes_pending_topics: false,
        includes_personal_bot_conversations: false
      }
    });
  });

  app.get("/approve/:token", async (c) => {
    const tokenHash = await sha256Hex(c.req.param("token"));
    const row = await c.env.DB
      .prepare("SELECT * FROM share_topics WHERE approval_token_hash = ?")
      .bind(tokenHash)
      .first<ShareTopicRow>();
    if (!row) return htmlResponse(renderInvalidPage(), 404);
    return htmlResponse(renderApprovalPage(row, unixNow()));
  });

  app.post("/approve/:token", async (c) => {
    const tokenHash = await sha256Hex(c.req.param("token"));
    const row = await c.env.DB
      .prepare("SELECT * FROM share_topics WHERE approval_token_hash = ?")
      .bind(tokenHash)
      .first<ShareTopicRow>();
    if (!row) return htmlResponse(renderInvalidPage(), 404);

    const now = unixNow();
    if (effectiveStatus(row, now) !== "pending") {
      return htmlResponse(renderStatusPage(effectiveStatus(row, now)));
    }

    const form = await c.req.formData().catch(() => null);
    if (!form) return htmlResponse(renderApprovalPage(row, now, "フォームを読み取れませんでした。"), 400);
    const action = form.get("action");
    const contentHash = form.get("content_hash");

    if (contentHash !== row.content_hash) {
      return htmlResponse(renderApprovalPage(row, now, "確認対象の内容が一致しません。新しい下書きを作成してください。"), 409);
    }

    if (action === "cancel") {
      const changed = await transitionApprovalToken(c.env.DB, { approvalTokenHash: tokenHash, action: "cancel" });
      return htmlResponse(renderStatusPage(changed ? "cancelled" : effectiveStatus(row, now)));
    }

    if (action !== "approve") {
      return htmlResponse(renderApprovalPage(row, now, "操作を選択してください。"), 400);
    }
    if (form.get("confirm_share") !== "yes") {
      return htmlResponse(renderApprovalPage(row, now, "共有するには、同意チェックボックスをオンにしてください。"), 400);
    }

    const changed = await transitionApprovalToken(c.env.DB, { approvalTokenHash: tokenHash, action: "approve" });
    return htmlResponse(renderStatusPage(changed ? "approved" : effectiveStatus(row, now)));
  });

  app.notFound((c) => problem(c, 404, "not found"));
  app.onError((error, c) => {
    console.error(`[${APP_NAME}] unhandled error`, error);
    return problem(c, 500, "internal server error");
  });

  return app;
}
