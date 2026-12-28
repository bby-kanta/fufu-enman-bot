import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { authenticateCentral, authenticateUser } from "./auth.js";
import { canonicalContentHash, randomId, randomToken, sha256Hex } from "./crypto.js";
import {
  centralTopic,
  effectiveStatus,
  publicActionItem,
  publicCycleRecord,
  publicMeetingSchedule,
  publicTopic,
  publicTopicProgress,
  publicTopicSuggestion,
  type ActionItemRow,
  type CycleRecordRow,
  type MeetingScheduleRow,
  type TopicProgressRow,
  type TopicSuggestionRow,
  type AuthUser,
  type ShareTopicRow
} from "./db.js";
import { meetingCandidates } from "./cycle.js";
import { extractJsonObject, stripThinkTags } from "./dify.js";
import { buildAgendaFlexMessages } from "./flex-agenda.js";
import { runSchedulerChecks } from "./scheduler.js";
import {
  extractGroupTarget,
  extractLineCommandEvents,
  whenReplyText,
  LineApiError,
  publicLineTarget,
  pushLineMessages,
  pushLineText,
  truncateLineText,
  verifyLineSignature,
  type LineTargetRow
} from "./line.js";
import { llmsTxt, openapiDocument } from "./openapi.js";
import { problem } from "./problem.js";
import { clientIp, takeRateLimit } from "./ratelimit.js";
import { currentJapanDateKey, currentJapanMonthKey, japaneseDateLabel, nextMonthKey, unixNow } from "./time.js";
import {
  completeDifyJobInputSchema,
  cycleRecordInputSchema,
  enqueueDifyJobInputSchema,
  failDifyJobInputSchema,
  meetingScheduleInputSchema,
  meetingSummarySchema,
  monthQuerySchema,
  topicActionItemInputSchema,
  topicLifecycleInputSchema,
  topicProgressInputSchema,
  topicSuggestionInputSchema,
  shareTopicInputSchema
} from "./validation.js";
import { renderApprovalPage, renderInvalidPage, renderStatusPage } from "./approval.js";

export interface Env {
  DB: D1Database;
  PUBLIC_URL: string;
  CENTRAL_API_KEY: string;
  LINE_CHANNEL_SECRET?: string;
  LINE_CHANNEL_ACCESS_TOKEN?: string;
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

export async function insertAudit(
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

async function approvedTopicRows(db: D1Database, month: string | undefined, limit = 100): Promise<ShareTopicRow[]> {
  const params: unknown[] = [];
  let sql = "SELECT * FROM share_topics WHERE status = 'approved' AND lifecycle IN ('undiscussed', 'monitoring')";
  if (month) {
    sql += " AND month_key = ?";
    params.push(month);
  }
  sql += " ORDER BY month_key DESC, created_at ASC LIMIT ?";
  params.push(limit);
  const result = await db.prepare(sql).bind(...params).all<ShareTopicRow>();
  return result.results ?? [];
}

type SuggestionWithRole = TopicSuggestionRow & { author_role: "wife" | "husband" };

async function suggestionsByTopicIds(db: D1Database, topicIds: string[]): Promise<Map<string, ReturnType<typeof publicTopicSuggestion>[]>> {
  const grouped = new Map<string, ReturnType<typeof publicTopicSuggestion>[]>();
  if (topicIds.length === 0) return grouped;
  const placeholders = topicIds.map(() => "?").join(",");
  const result = await db
    .prepare(
      `SELECT s.*, u.role AS author_role FROM topic_suggestions s
       JOIN users u ON u.id = s.author_user_id
       WHERE s.topic_id IN (${placeholders})
       ORDER BY s.created_at ASC`
    )
    .bind(...topicIds)
    .all<SuggestionWithRole>();
  for (const row of result.results ?? []) {
    const list = grouped.get(row.topic_id) ?? [];
    list.push(publicTopicSuggestion(row, row.author_role));
    grouped.set(row.topic_id, list);
  }
  return grouped;
}

async function progressByTopicIds(db: D1Database, topicIds: string[]): Promise<Map<string, ReturnType<typeof publicTopicProgress>[]>> {
  const grouped = new Map<string, ReturnType<typeof publicTopicProgress>[]>();
  if (topicIds.length === 0) return grouped;
  const placeholders = topicIds.map(() => "?").join(",");
  const result = await db
    .prepare(
      `SELECT p.*, u.role AS author_role FROM topic_progress p
       JOIN users u ON u.id = p.author_user_id
       WHERE p.topic_id IN (${placeholders})
       ORDER BY p.progress_date ASC`
    )
    .bind(...topicIds)
    .all<TopicProgressRow & { author_role: "wife" | "husband" }>();
  for (const row of result.results ?? []) {
    const list = grouped.get(row.topic_id) ?? [];
    list.push(publicTopicProgress(row, row.author_role));
    grouped.set(row.topic_id, list);
  }
  return grouped;
}

async function actionItemsByTopicIds(db: D1Database, topicIds: string[]): Promise<Map<string, ReturnType<typeof publicActionItem>[]>> {
  const grouped = new Map<string, ReturnType<typeof publicActionItem>[]>();
  if (topicIds.length === 0) return grouped;
  const placeholders = topicIds.map(() => "?").join(",");
  const result = await db
    .prepare(`SELECT * FROM action_items WHERE topic_id IN (${placeholders}) ORDER BY created_at ASC`)
    .bind(...topicIds)
    .all<ActionItemRow>();
  for (const row of result.results ?? []) {
    if (!row.topic_id) continue;
    const list = grouped.get(row.topic_id) ?? [];
    list.push(publicActionItem(row));
    grouped.set(row.topic_id, list);
  }
  return grouped;
}

interface TopicDetailMaps {
  suggestions: Map<string, ReturnType<typeof publicTopicSuggestion>[]>;
  progress: Map<string, ReturnType<typeof publicTopicProgress>[]>;
  actionItems: Map<string, ReturnType<typeof publicActionItem>[]>;
}

async function topicDetailMaps(db: D1Database, topicIds: string[]): Promise<TopicDetailMaps> {
  const [suggestions, progress, actionItems] = await Promise.all([
    suggestionsByTopicIds(db, topicIds),
    progressByTopicIds(db, topicIds),
    actionItemsByTopicIds(db, topicIds)
  ]);
  return { suggestions, progress, actionItems };
}

async function centralTopicsWithDetails(db: D1Database, rows: ShareTopicRow[], now: number) {
  const topics = rows.map((row) => ({ ...centralTopic(row, now), lifecycle: row.lifecycle }));
  const details = await topicDetailMaps(db, rows.map((row) => row.id));
  return topics.map((topic) => ({
    ...topic,
    suggestions: details.suggestions.get(topic.id) ?? [],
    // Bounded for generation-time payload size: recent conclusions and open TODOs
    // are what the meeting needs; full history stays available in the Muse-facing reads.
    progress: (details.progress.get(topic.id) ?? []).slice(-3),
    action_items: (details.actionItems.get(topic.id) ?? []).filter((item) => item.status === "open")
  }));
}

function canViewShareTopic(user: AuthUser, row: ShareTopicRow, now: number): boolean {
  return row.user_id === user.id || effectiveStatus(row, now) === "approved";
}

function canAccessActionItem(row: ActionItemRow, role: "wife" | "husband"): boolean {
  return row.assignee_role === "both" || row.assignee_role === role;
}

interface LineNotificationResult {
  sent: boolean;
  reason?: string;
}

async function pushLineToTarget(env: Env, target: LineTargetRow, input: { kind: string; text: string; messages?: Record<string, unknown>[] }): Promise<LineNotificationResult> {
  if (!env.LINE_CHANNEL_ACCESS_TOKEN) {
    return { sent: false, reason: "line_not_configured" };
  }

  let format = "text";
  try {
    if (input.messages) {
      try {
        await pushLineMessages({ accessToken: env.LINE_CHANNEL_ACCESS_TOKEN, to: target.target_id, messages: input.messages });
        format = "flex";
      } catch {
        await pushLineText({ accessToken: env.LINE_CHANNEL_ACCESS_TOKEN, to: target.target_id, text: input.text });
        format = "text_fallback";
      }
    } else {
      await pushLineText({ accessToken: env.LINE_CHANNEL_ACCESS_TOKEN, to: target.target_id, text: input.text });
    }
  } catch (error) {
    const status = error instanceof LineApiError ? error.status : null;
    await insertAudit(env.DB, {
      actorType: "system",
      actorId: "line-notifier",
      action: "line_notification_failed",
      targetId: target.id,
      targetType: "line_target",
      metadata: { kind: input.kind, line_api_status: status }
    });
    return { sent: false, reason: status ? `line_api_http_${status}` : "line_push_failed" };
  }

  await insertAudit(env.DB, {
    actorType: "system",
    actorId: "line-notifier",
    action: "line_notification_sent",
    targetId: target.id,
    targetType: "line_target",
    metadata: { kind: input.kind, format }
  });
  return { sent: true };
}

export async function notifyActiveLineGroup(env: Env, input: { kind: string; text: string }): Promise<LineNotificationResult> {
  if (!env.LINE_CHANNEL_ACCESS_TOKEN) {
    return { sent: false, reason: "line_not_configured" };
  }
  const target = await (env.DB as D1Database)
    .prepare("SELECT * FROM line_targets WHERE target_type = 'group' AND active = 1 ORDER BY updated_at DESC LIMIT 1")
    .first<LineTargetRow>();
  if (!target) {
    return { sent: false, reason: "no_active_line_group" };
  }
  return pushLineToTarget(env, target, input);
}

function roleLabel(role: "wife" | "husband"): string {
  return role === "wife" ? "妻" : "夫";
}

const LIFECYCLE_LABELS: Record<string, string> = {
  undiscussed: "未討議",
  monitoring: "経過観察",
  done: "完了",
  dropped: "取り下げ"
};

function shortTitle(title: string): string {
  return title.length > 40 ? `${title.slice(0, 40)}…` : title;
}

function lineChatNotificationText(input: { task: string; answer: string; month: string; topicCount: number }): string {
  const label = input.task === "agenda" ? "アジェンダ" : input.task === "facilitate" ? "夫婦ミーティング" : "まとめ";
  return truncateLineText(`【夫婦共有Bot】${label}

${input.answer}

---
対象月: ${input.month}
承認済み議題: ${input.topicCount}件`);
}

function lineAgendaFailureText(): string {
  return truncateLineText(`【夫婦共有Bot】

アジェンダを生成できませんでした。時間をおいて、もう一度 /agenda を送ってください。繰り返し失敗する場合は管理者に確認してください。`);
}

const AGENDA_QUERY = "承認済み共有議題から、今月の夫婦ミーティングアジェンダを作成してください。共有されていない情報は使わないでください。";
const SUMMARIZE_QUERY =
  "これまでの会話内容から、合意事項と保留事項を抽出してください。必ず指定されたJSONオブジェクトだけを返し、Markdownコードフェンスや説明文は付けないでください。ownerはwife/husband/bothのいずれかにしてください。";
export async function enqueueDifyJob(
  env: Env,
  input: { task: "agenda" | "facilitate" | "summarize_agreements"; query: string; month?: string; conversationId?: string | null }
): Promise<{ id: string; month: string; topicCount: number }> {
  const month = input.month ?? currentJapanMonthKey();
  const rows = await approvedTopicRows(env.DB, undefined);
  const topicsJson = JSON.stringify(await centralTopicsWithDetails(env.DB, rows, unixNow()));
  const target = await env.DB
    .prepare("SELECT * FROM line_targets WHERE target_type = 'group' AND active = 1 ORDER BY updated_at DESC LIMIT 1")
    .first<LineTargetRow>();

  const jobId = randomId("job");
  await env.DB.prepare(
    `INSERT INTO dify_jobs (id, task, month_key, status, topics_json, query, conversation_id, line_target_id, topic_count, created_at)
     VALUES (?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?)`
  )
    .bind(jobId, input.task, month, topicsJson, input.query, input.conversationId ?? null, target?.id ?? null, rows.length, unixNow())
    .run();

  await insertAudit(env.DB, {
    actorType: "central",
    actorId: "central-bot",
    action: "dify_job_enqueued",
    targetId: jobId,
    targetType: "dify_job",
    metadata: { task: input.task, month, topic_count: rows.length, line_target_id: target?.id ?? null }
  });

  return { id: jobId, month, topicCount: rows.length };
}

export function schedulerDeps(env: Env): import("./scheduler.js").SchedulerDeps {
  return {
    push: (input) => notifyActiveLineGroup(env, input),
    audit: async (action, metadata) => {
      await insertAudit(env.DB, {
        actorType: "system",
        actorId: "scheduler",
        action,
        targetId: "meeting_nag",
        targetType: "scheduler",
        metadata
      });
    },
    enqueueAgenda: async ({ month }) => {
      const job = await enqueueDifyJob(env, { task: "agenda", query: AGENDA_QUERY, month });
      return { id: job.id };
    }
  };
}

const JOB_CLAIM_TIMEOUT_SECONDS = 15 * 60;
const JOB_MAX_ATTEMPTS = 3;

function lineSummarizeFailureText(): string {
  return truncateLineText(`【夫婦共有Bot】

ミーティングのまとめを処理できませんでした。AIの回答が期待するJSON形式ではありませんでした。fufu meeting summarize をもう一度試してください。`);
}

interface AgreementImport {
  items: ActionItemRow[];
  deferred: unknown[];
  error: "summary_json_invalid" | "summary_schema_invalid" | null;
}

async function importAgreementsFromSummary(
  env: Env,
  input: { month: string; answer: string; conversationId: string | null; messageId: string | null }
): Promise<AgreementImport> {
  let summaryRaw: unknown;
  try {
    summaryRaw = extractJsonObject(input.answer);
  } catch {
    return { items: [], deferred: [], error: "summary_json_invalid" };
  }
  const parsedSummary = meetingSummarySchema.safeParse(summaryRaw);
  if (!parsedSummary.success) {
    return { items: [], deferred: [], error: "summary_schema_invalid" };
  }

  const now = unixNow();
  const statements = [];
  const dedupeKeys: string[] = [];
  for (const agreement of parsedSummary.data.agreements) {
    const dueDate = agreement.due || null;
    const dedupeKey = await sha256Hex(
      JSON.stringify([input.month, agreement.topic, agreement.decision, agreement.owner, dueDate])
    );
    dedupeKeys.push(dedupeKey);
    statements.push(
      env.DB.prepare(
        `INSERT INTO action_items (
          id, month_key, topic, decision, assignee_role, due_date, check_next_month, status,
          dedupe_key, dify_conversation_id, dify_message_id, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, 'central-bot', ?, ?)
        ON CONFLICT(dedupe_key) DO UPDATE SET
          topic = excluded.topic,
          decision = excluded.decision,
          assignee_role = excluded.assignee_role,
          due_date = excluded.due_date,
          check_next_month = excluded.check_next_month,
          dify_conversation_id = excluded.dify_conversation_id,
          dify_message_id = excluded.dify_message_id,
          updated_at = excluded.updated_at`
      ).bind(
        randomId("action"),
        input.month,
        agreement.topic,
        agreement.decision,
        agreement.owner,
        dueDate,
        agreement.check_next_month ? 1 : 0,
        dedupeKey,
        input.conversationId,
        input.messageId,
        now,
        now
      )
    );
  }
  if (statements.length) await env.DB.batch(statements);

  let items: ActionItemRow[] = [];
  if (dedupeKeys.length) {
    const placeholders = dedupeKeys.map(() => "?").join(", ");
    const stored = await env.DB
      .prepare(`SELECT * FROM action_items WHERE dedupe_key IN (${placeholders}) ORDER BY created_at ASC`)
      .bind(...dedupeKeys)
      .all<ActionItemRow>();
    items = stored.results ?? [];
  }

  await insertAudit(env.DB, {
    actorType: "central",
    actorId: "pull-worker",
    action: "meeting_action_items_imported",
    targetId: input.conversationId ?? "unknown",
    targetType: "dify_conversation",
    metadata: {
      month: input.month,
      agreement_count: parsedSummary.data.agreements.length,
      deferred_count: parsedSummary.data.deferred.length
    }
  });

  return { items, deferred: parsedSummary.data.deferred, error: null };
}

interface DifyJobRow {
  id: string;
  task: "agenda" | "facilitate" | "summarize_agreements";
  month_key: string;
  status: "pending" | "claimed" | "completed" | "failed";
  topics_json: string;
  query: string;
  conversation_id: string | null;
  line_target_id: string | null;
  topic_count: number;
  result_text: string | null;
  postprocess_json: string | null;
  error: string | null;
  attempts: number;
  created_at: number;
  claimed_at: number | null;
  completed_at: number | null;
}

async function enqueueLineAgendaJob(env: Env, target: LineTargetRow): Promise<string> {
  const month = currentJapanMonthKey();
  const rows = await approvedTopicRows(env.DB, undefined);
  const topicsJson = JSON.stringify(await centralTopicsWithDetails(env.DB, rows, unixNow()));
  const jobId = randomId("job");
  const now = unixNow();
  await env.DB.prepare(
    `INSERT INTO dify_jobs (id, task, month_key, status, topics_json, query, line_target_id, topic_count, created_at)
     VALUES (?, 'agenda', ?, 'pending', ?, ?, ?, ?, ?)`
  )
    .bind(jobId, month, topicsJson, AGENDA_QUERY, target.id, rows.length, now)
    .run();
  await insertAudit(env.DB, {
    actorType: "system",
    actorId: "line-agenda-command",
    action: "line_agenda_job_enqueued",
    targetId: jobId,
    targetType: "dify_job",
    metadata: { month, topic_count: rows.length, line_target_id: target.id }
  });
  return jobId;
}

function ownerLabel(owner: ActionItemRow["assignee_role"]): string {
  if (owner === "wife") return "妻";
  if (owner === "husband") return "夫";
  return "双方";
}

function lineSummaryNotificationText(input: { month: string; items: ActionItemRow[]; deferredCount: number }): string {
  const lines = [`【夫婦ミーティングまとめ】`, `対象月: ${input.month}`, `TODO登録: ${input.items.length}件`, `保留: ${input.deferredCount}件`];
  input.items.slice(0, 8).forEach((item, index) => {
    const due = item.due_date ? ` / 期限:${item.due_date}` : "";
    lines.push(`${index + 1}. [${ownerLabel(item.assignee_role)}] ${item.topic}
${item.decision}${due}`);
  });
  if (input.items.length > 8) lines.push(`…ほか${input.items.length - 8}件`);
  return truncateLineText(lines.join("\n"));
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
    if (c.req.path.startsWith("/v1/") || c.req.path.startsWith("/approve/") || c.req.path.startsWith("/line/")) {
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

  app.post("/line/webhook", async (c) => {
    const ip = clientIp(c.req.header("cf-connecting-ip"));
    if (!takeRateLimit(`line-ip:${ip}`, 60, 60_000)) {
      return problem(c, 429, "too many LINE webhook requests from this address; slow down");
    }
    if (!c.env.LINE_CHANNEL_SECRET) {
      return problem(c, 503, "LINE channel secret is not configured on this Worker");
    }

    const body = await c.req.text();
    if (body.length > 32 * 1024) return problem(c, 413, "LINE webhook body too large");
    const validSignature = await verifyLineSignature(c.env.LINE_CHANNEL_SECRET, body, c.req.header("x-line-signature"));
    if (!validSignature) return problem(c, 401, "invalid LINE webhook signature");

    let payload: { events?: unknown };
    try {
      payload = JSON.parse(body) as { events?: unknown };
    } catch {
      return problem(c, 400, "LINE webhook body must be valid JSON");
    }

    const seenTargets = extractGroupTarget(payload.events);
    const lineCommands = extractLineCommandEvents(payload.events);
    const agendaCommands = lineCommands.filter((command) => command.kind === "agenda");
    const whenCommands = lineCommands.filter((command) => command.kind === "when");
    const now = unixNow();
    let registered = 0;
    for (const seen of seenTargets) {
      const existing = await c.env.DB
        .prepare("SELECT * FROM line_targets WHERE target_id = ?")
        .bind(seen.targetId)
        .first<LineTargetRow>();
      if (existing) {
        const deactivate = seen.eventType === "leave" ? ", active = 0" : "";
        await c.env.DB
          .prepare(`UPDATE line_targets SET last_seen_at = ?, updated_at = ?${deactivate} WHERE id = ?`)
          .bind(now, now, existing.id)
          .run();
        if (seen.eventType === "leave" && existing.active === 1) {
          await insertAudit(c.env.DB, {
            actorType: "system",
            actorId: "line-webhook",
            action: "line_group_target_deactivated_after_leave",
            targetId: existing.id,
            targetType: "line_target"
          });
        }
      } else {
        const internalId = randomId("linetarget");
        await c.env.DB
          .prepare(
            `INSERT INTO line_targets (id, target_type, target_id, active, first_seen_at, last_seen_at, created_at, updated_at)
             VALUES (?, ?, ?, 0, ?, ?, ?, ?)`
          )
          .bind(internalId, seen.targetType, seen.targetId, now, now, now, now)
          .run();
        await insertAudit(c.env.DB, {
          actorType: "system",
          actorId: "line-webhook",
          action: "line_group_target_discovered",
          targetId: internalId,
          targetType: "line_target",
          metadata: { event_type: seen.eventType }
        });
        registered += 1;
      }
    }

    let acceptedAgendaCommands = 0;
    for (const command of agendaCommands) {
      const target = await c.env.DB
        .prepare("SELECT * FROM line_targets WHERE target_id = ? AND target_type = 'group'")
        .bind(command.targetId)
        .first<LineTargetRow>();
      if (!target || target.active !== 1) continue;

      if (command.webhookEventId) {
        const inserted = await c.env.DB
          .prepare("INSERT OR IGNORE INTO line_command_events (webhook_event_id, line_target_id, command, created_at) VALUES (?, ?, 'agenda', ?)")
          .bind(command.webhookEventId, target.id, now)
          .run();
        if ((inserted.meta?.changes ?? 0) === 0) continue;
      }

      if (!takeRateLimit(`line-agenda-command:${target.target_id}`, 3, 5 * 60_000)) {
        await insertAudit(c.env.DB, {
          actorType: "system",
          actorId: "line-webhook",
          action: "line_agenda_command_rate_limited",
          targetId: target.id,
          targetType: "line_target"
        });
        continue;
      }

      await enqueueLineAgendaJob(c.env, target);
      acceptedAgendaCommands += 1;
    }

    let answeredWhenCommands = 0;
    for (const command of whenCommands) {
      const target = await c.env.DB
        .prepare("SELECT * FROM line_targets WHERE target_id = ? AND target_type = 'group'")
        .bind(command.targetId)
        .first<LineTargetRow>();
      if (!target || target.active !== 1) continue;

      if (command.webhookEventId) {
        const inserted = await c.env.DB
          .prepare("INSERT OR IGNORE INTO line_command_events (webhook_event_id, line_target_id, command, created_at) VALUES (?, ?, 'when', ?)")
          .bind(command.webhookEventId, target.id, now)
          .run();
        if ((inserted.meta?.changes ?? 0) === 0) continue;
      }

      if (!takeRateLimit(`line-when-command:${target.target_id}`, 5, 5 * 60_000)) {
        await insertAudit(c.env.DB, {
          actorType: "system",
          actorId: "line-webhook",
          action: "line_when_command_rate_limited",
          targetId: target.id,
          targetType: "line_target"
        });
        continue;
      }

      const monthKey = currentJapanMonthKey();
      const rows = await c.env.DB
        .prepare("SELECT * FROM meeting_schedules WHERE month_key IN (?, ?) ORDER BY meeting_date ASC")
        .bind(monthKey, nextMonthKey(monthKey))
        .all<MeetingScheduleRow>();
      const today = currentJapanDateKey();
      const text = whenReplyText(rows.results ?? [], today);
      const result = await pushLineToTarget(c.env, target, { kind: "when", text });
      if (result.sent) answeredWhenCommands += 1;
    }

    return c.json({
      ok: true,
      group_targets_seen: seenTargets.length,
      new_group_targets: registered,
      agenda_commands_accepted: acceptedAgendaCommands,
      when_commands_answered: answeredWhenCommands
    });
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
      operations: ["whoami", "createShareTopic", "listMyTopics", "revokeMyTopic", "listMyActionItems", "completeMyActionItem", "recordCycle", "listMyCycleRecords", "deleteMyCycleRecord", "getMeetingCandidates", "setMeetingDate", "getMeetingDate", "listSharedTopics", "createTopicSuggestion", "deleteTopicSuggestion", "updateTopicLifecycle", "recordTopicProgress", "createTopicActionItem"],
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
    const rows = result.results ?? [];
    const details = await topicDetailMaps(c.env.DB, rows.map((row) => row.id));
    return c.json({
      topics: rows.map((row) => ({
        ...publicTopic(row, now),
        visible_to_central_bot: row.status === "approved",
        suggestions: details.suggestions.get(row.id) ?? [],
        progress: details.progress.get(row.id) ?? [],
        action_items: details.actionItems.get(row.id) ?? []
      }))
    });
  });

  app.get("/v1/shared-topics", async (c) => {
    const user = await requireUser(c, c.env.DB);
    if (!isUser(user)) return user;
    const monthQuery = c.req.query("month");
    if (monthQuery !== undefined) {
      const parsedMonth = monthQuerySchema.safeParse(monthQuery);
      if (!parsedMonth.success) {
        return problem(c, 400, "month query parameter must be YYYY-MM when present");
      }
    }
    const rows = await approvedTopicRows(c.env.DB, monthQuery);
    const now = unixNow();
    const details = await topicDetailMaps(c.env.DB, rows.map((row) => row.id));
    return c.json({
      topics: rows.map((row) => ({
        ...publicTopic(row, now),
        suggestions: details.suggestions.get(row.id) ?? [],
        progress: details.progress.get(row.id) ?? [],
        action_items: details.actionItems.get(row.id) ?? []
      })),
      privacy: {
        approved_only: true,
        note: "Both partners can read approved topics and their suggestions. Pending drafts never appear here."
      }
    });
  });

  app.post("/v1/share-topics/:id/suggestions", async (c) => {
    const user = await requireUser(c, c.env.DB);
    if (!isUser(user)) return user;
    if (!takeRateLimit(`user:${user.id}:suggestion-write`, 20, 60_000)) {
      return problem(c, 429, "too many suggestion requests; slow down");
    }

    const now = unixNow();
    const topic = await c.env.DB
      .prepare("SELECT * FROM share_topics WHERE id = ?")
      .bind(c.req.param("id"))
      .first<ShareTopicRow>();
    if (!topic || !canViewShareTopic(user, topic, now)) {
      return problem(c, 404, "share topic not found");
    }
    if (!["pending", "approved"].includes(effectiveStatus(topic, now))) {
      return problem(c, 409, "suggestions can only be added to pending or approved topics");
    }

    const raw = await c.req.json().catch(() => undefined);
    const parsed = topicSuggestionInputSchema.safeParse(raw);
    if (!parsed.success) {
      const detail = parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
        .join("; ");
      return problem(c, 400, detail || "invalid request body");
    }

    const count = await c.env.DB
      .prepare("SELECT COUNT(*) AS n FROM topic_suggestions WHERE topic_id = ?")
      .bind(topic.id)
      .first<{ n: number }>();
    if ((count?.n ?? 0) >= 20) {
      return problem(c, 409, "this topic already has the maximum of 20 suggestions");
    }

    const suggestionId = randomId("suggestion");
    await c.env.DB
      .prepare("INSERT INTO topic_suggestions (id, topic_id, author_user_id, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(suggestionId, topic.id, user.id, parsed.data.body, now, now)
      .run();
    await insertAudit(c.env.DB, {
      actorType: "user",
      actorId: user.id,
      action: "topic_suggestion_created",
      targetId: suggestionId,
      targetType: "topic_suggestion",
      metadata: { topic_id: topic.id }
    });

    const approved = effectiveStatus(topic, now) === "approved";
    let suggestionNotified = false;
    if (approved) {
      const sugText = `【夫婦共有Bot】\n\n${roleLabel(user.role)}が議題「${shortTitle(topic.title)}」に提案を追加しました。\n\n${parsed.data.body}`;
      const sugNotify = await notifyActiveLineGroup(c.env, { kind: "topic_suggestion", text: sugText });
      suggestionNotified = sugNotify.sent;
    }
    return c.json(
      {
        suggestion: { id: suggestionId, author_role: user.role, body: parsed.data.body, created_at: new Date(now * 1000).toISOString() },
        shared: approved,
        line_notified: suggestionNotified
      },
      201
    );
  });

  app.delete("/v1/share-topics/:id/suggestions/:sid", async (c) => {
    const user = await requireUser(c, c.env.DB);
    if (!isUser(user)) return user;
    if (!takeRateLimit(`user:${user.id}:suggestion-write`, 20, 60_000)) {
      return problem(c, 429, "too many suggestion requests; slow down");
    }
    const result = await c.env.DB
      .prepare("DELETE FROM topic_suggestions WHERE id = ? AND topic_id = ? AND author_user_id = ?")
      .bind(c.req.param("sid"), c.req.param("id"), user.id)
      .run();
    if ((result.meta?.changes ?? 0) !== 1) {
      return problem(c, 404, "suggestion not found");
    }
    await insertAudit(c.env.DB, {
      actorType: "user",
      actorId: user.id,
      action: "topic_suggestion_deleted",
      targetId: c.req.param("sid"),
      targetType: "topic_suggestion"
    });
    return c.json({ deleted: true });
  });

  app.put("/v1/share-topics/:id/lifecycle", async (c) => {
    const user = await requireUser(c, c.env.DB);
    if (!isUser(user)) return user;
    if (!takeRateLimit(`user:${user.id}:lifecycle-write`, 20, 60_000)) {
      return problem(c, 429, "too many lifecycle requests; slow down");
    }

    const raw = await c.req.json().catch(() => undefined);
    const parsed = topicLifecycleInputSchema.safeParse(raw);
    if (!parsed.success) {
      const detail = parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
        .join("; ");
      return problem(c, 400, detail || "invalid request body");
    }

    const now = unixNow();
    const topic = await c.env.DB
      .prepare("SELECT * FROM share_topics WHERE id = ?")
      .bind(c.req.param("id"))
      .first<ShareTopicRow>();
    if (!topic || !canViewShareTopic(user, topic, now)) {
      return problem(c, 404, "share topic not found");
    }
    if (topic.status !== "approved") {
      return problem(c, 409, "lifecycle can only be updated on approved topics");
    }

    const next = parsed.data.lifecycle;
    if (topic.lifecycle === next) {
      return c.json({ changed: false, lifecycle: next, open_action_items: 0, warning: null });
    }

    await c.env.DB
      .prepare("UPDATE share_topics SET lifecycle = ?, updated_at = ? WHERE id = ?")
      .bind(next, now, topic.id)
      .run();
    await insertAudit(c.env.DB, {
      actorType: "user",
      actorId: user.id,
      action: "topic_lifecycle_updated",
      targetId: topic.id,
      targetType: "share_topic",
      metadata: { from: topic.lifecycle, to: next }
    });

    const lifecycleText = `【夫婦共有Bot】\n\n${roleLabel(user.role)}が議題「${shortTitle(topic.title)}」を「${LIFECYCLE_LABELS[next]}」にしました。`;
    const lifecycleNotify = await notifyActiveLineGroup(c.env, { kind: "topic_lifecycle", text: lifecycleText });

    let openCount = 0;
    let warning: string | null = null;
    if (next === "done" || next === "dropped") {
      const counted = await c.env.DB
        .prepare("SELECT COUNT(*) AS n FROM action_items WHERE topic_id = ? AND status = 'open'")
        .bind(topic.id)
        .first<{ n: number }>();
      openCount = counted?.n ?? 0;
      if (openCount > 0) {
        warning = `this topic still has ${openCount} open action item(s); they stay open until completed individually`;
      }
    }
    return c.json({ changed: true, lifecycle: next, open_action_items: openCount, warning, line_notified: lifecycleNotify.sent });
  });

  app.post("/v1/share-topics/:id/progress", async (c) => {
    const user = await requireUser(c, c.env.DB);
    if (!isUser(user)) return user;
    if (!takeRateLimit(`user:${user.id}:progress-write`, 20, 60_000)) {
      return problem(c, 429, "too many progress requests; slow down");
    }

    const raw = await c.req.json().catch(() => undefined);
    const parsed = topicProgressInputSchema.safeParse(raw);
    if (!parsed.success) {
      const detail = parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
        .join("; ");
      return problem(c, 400, detail || "invalid request body");
    }

    const now = unixNow();
    const topic = await c.env.DB
      .prepare("SELECT * FROM share_topics WHERE id = ?")
      .bind(c.req.param("id"))
      .first<ShareTopicRow>();
    if (!topic || !canViewShareTopic(user, topic, now)) {
      return problem(c, 404, "share topic not found");
    }
    if (topic.status !== "approved") {
      return problem(c, 409, "progress can only be recorded on approved topics");
    }

    const progressDate = parsed.data.date ?? currentJapanDateKey();
    const existing = await c.env.DB
      .prepare("SELECT * FROM topic_progress WHERE topic_id = ? AND progress_date = ?")
      .bind(topic.id, progressDate)
      .first<TopicProgressRow>();

    if (existing) {
      await c.env.DB
        .prepare("UPDATE topic_progress SET conclusion = ?, author_user_id = ?, updated_at = ? WHERE id = ?")
        .bind(parsed.data.conclusion, user.id, now, existing.id)
        .run();
      await insertAudit(c.env.DB, {
        actorType: "user",
        actorId: user.id,
        action: "topic_progress_updated",
        targetId: existing.id,
        targetType: "topic_progress",
        metadata: { topic_id: topic.id, date: progressDate }
      });
      const updateText = `【夫婦共有Bot】\n\n${roleLabel(user.role)}が議題「${shortTitle(topic.title)}」の進捗を更新しました。\n\n${progressDate}: ${parsed.data.conclusion}`;
      const updateNotify = await notifyActiveLineGroup(c.env, { kind: "topic_progress", text: updateText });
      return c.json({ created: false, line_notified: updateNotify.sent, progress: { date: progressDate, conclusion: parsed.data.conclusion, author_role: user.role, updated_at: new Date(now * 1000).toISOString() } });
    }

    const progressId = randomId("progress");
    await c.env.DB
      .prepare("INSERT INTO topic_progress (id, topic_id, progress_date, conclusion, author_user_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(progressId, topic.id, progressDate, parsed.data.conclusion, user.id, now, now)
      .run();
    await insertAudit(c.env.DB, {
      actorType: "user",
      actorId: user.id,
      action: "topic_progress_created",
      targetId: progressId,
      targetType: "topic_progress",
      metadata: { topic_id: topic.id, date: progressDate }
    });
    const createText = `【夫婦共有Bot】\n\n${roleLabel(user.role)}が議題「${shortTitle(topic.title)}」に進捗を記録しました。\n\n${progressDate}: ${parsed.data.conclusion}`;
    const createNotify = await notifyActiveLineGroup(c.env, { kind: "topic_progress", text: createText });
    return c.json({ created: true, line_notified: createNotify.sent, progress: { date: progressDate, conclusion: parsed.data.conclusion, author_role: user.role, updated_at: new Date(now * 1000).toISOString() } }, 201);
  });

  app.post("/v1/share-topics/:id/action-items", async (c) => {
    const user = await requireUser(c, c.env.DB);
    if (!isUser(user)) return user;
    if (!takeRateLimit(`user:${user.id}:topic-action-write`, 20, 60_000)) {
      return problem(c, 429, "too many action item requests; slow down");
    }

    const raw = await c.req.json().catch(() => undefined);
    const parsed = topicActionItemInputSchema.safeParse(raw);
    if (!parsed.success) {
      const detail = parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
        .join("; ");
      return problem(c, 400, detail || "invalid request body");
    }

    const now = unixNow();
    const topic = await c.env.DB
      .prepare("SELECT * FROM share_topics WHERE id = ?")
      .bind(c.req.param("id"))
      .first<ShareTopicRow>();
    if (!topic || !canViewShareTopic(user, topic, now)) {
      return problem(c, 404, "share topic not found");
    }
    if (topic.status !== "approved") {
      return problem(c, 409, "action items can only be added to approved topics");
    }

    const month = currentJapanMonthKey();
    const dueDate = parsed.data.due_date ?? null;
    const dedupeKey = await sha256Hex(
      JSON.stringify(["manual", topic.id, parsed.data.decision, parsed.data.assignee_role, dueDate])
    );
    const existingItem = await c.env.DB
      .prepare("SELECT * FROM action_items WHERE dedupe_key = ?")
      .bind(dedupeKey)
      .first<ActionItemRow>();
    if (existingItem) {
      return c.json({ idempotent_replay: true, action_item: publicActionItem(existingItem) });
    }

    const itemId = randomId("action");
    await c.env.DB
      .prepare(
        `INSERT INTO action_items (
          id, month_key, topic, decision, assignee_role, due_date, check_next_month, status,
          dedupe_key, created_by, topic_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 1, 'open', ?, ?, ?, ?, ?)`
      )
      .bind(itemId, month, topic.title, parsed.data.decision, parsed.data.assignee_role, dueDate, dedupeKey, `user:${user.role}`, topic.id, now, now)
      .run();
    await insertAudit(c.env.DB, {
      actorType: "user",
      actorId: user.id,
      action: "topic_action_item_created",
      targetId: itemId,
      targetType: "action_item",
      metadata: { topic_id: topic.id }
    });

    const ownerText = parsed.data.assignee_role === "both" ? "双方" : roleLabel(parsed.data.assignee_role);
    const todoText = `【夫婦共有Bot】\n\n${roleLabel(user.role)}が議題「${shortTitle(topic.title)}」にTODOを追加しました。\n\n[${ownerText}] ${parsed.data.decision}`;
    const todoNotify = await notifyActiveLineGroup(c.env, { kind: "topic_action_item", text: todoText });
    const row = await c.env.DB.prepare("SELECT * FROM action_items WHERE id = ?").bind(itemId).first<ActionItemRow>();
    return c.json({ idempotent_replay: false, line_notified: todoNotify.sent, action_item: publicActionItem(row!) }, 201);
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
      topics: await centralTopicsWithDetails(c.env.DB, result.results ?? [], now),
      privacy: {
        approved_only: true,
        includes_pending_topics: false,
        includes_personal_bot_conversations: false
      }
    });
  });

  app.get("/v1/central/line/targets", async (c) => {
    if (!(await authenticateCentral(c, c.env.CENTRAL_API_KEY))) {
      return problem(c, 401, "valid shared-couple-bot bearer token required");
    }
    const result = await c.env.DB
      .prepare("SELECT * FROM line_targets WHERE target_type = 'group' ORDER BY active DESC, last_seen_at DESC LIMIT 20")
      .all<LineTargetRow>();
    return c.json({
      targets: (result.results ?? []).map(publicLineTarget),
      note: "Targets are discovered only after the LINE bot is added to a group and LINE sends a webhook. No target is active until explicitly activated."
    });
  });

  app.post("/v1/central/line/targets/:id/activate", async (c) => {
    if (!(await authenticateCentral(c, c.env.CENTRAL_API_KEY))) {
      return problem(c, 401, "valid shared-couple-bot bearer token required");
    }
    const id = c.req.param("id");
    const existing = await c.env.DB
      .prepare("SELECT * FROM line_targets WHERE id = ? AND target_type = 'group'")
      .bind(id)
      .first<LineTargetRow>();
    if (!existing) return problem(c, 404, "LINE group target not found");

    const now = unixNow();
    await c.env.DB
      .prepare("UPDATE line_targets SET active = CASE WHEN id = ? THEN 1 ELSE 0 END, updated_at = ? WHERE target_type = 'group'")
      .bind(id, now)
      .run();
    await insertAudit(c.env.DB, {
      actorType: "central",
      actorId: "central-bot",
      action: "line_group_target_activated",
      targetId: id,
      targetType: "line_target"
    });
    const updated = await c.env.DB.prepare("SELECT * FROM line_targets WHERE id = ?").bind(id).first<LineTargetRow>();
    return c.json({ target: updated ? publicLineTarget(updated) : null });
  });

  app.post("/v1/central/line/targets/:id/deactivate", async (c) => {
    if (!(await authenticateCentral(c, c.env.CENTRAL_API_KEY))) {
      return problem(c, 401, "valid shared-couple-bot bearer token required");
    }
    const id = c.req.param("id");
    const existing = await c.env.DB
      .prepare("SELECT * FROM line_targets WHERE id = ? AND target_type = 'group'")
      .bind(id)
      .first<LineTargetRow>();
    if (!existing) return problem(c, 404, "LINE group target not found");

    const now = unixNow();
    await c.env.DB.prepare("UPDATE line_targets SET active = 0, updated_at = ? WHERE id = ?").bind(now, id).run();
    await insertAudit(c.env.DB, {
      actorType: "central",
      actorId: "central-bot",
      action: "line_group_target_deactivated",
      targetId: id,
      targetType: "line_target"
    });
    const updated = await c.env.DB.prepare("SELECT * FROM line_targets WHERE id = ?").bind(id).first<LineTargetRow>();
    return c.json({ target: updated ? publicLineTarget(updated) : null });
  });

  app.post("/v1/central/line/test", async (c) => {
    if (!(await authenticateCentral(c, c.env.CENTRAL_API_KEY))) {
      return problem(c, 401, "valid shared-couple-bot bearer token required");
    }
    const raw = await c.req.json().catch(() => ({}));
    const text = typeof raw?.text === "string" && raw.text.trim() ? raw.text.trim() : "LINE通知テストです。夫婦共有Botからの投稿設定ができました。";
    if (text.length > 400) return problem(c, 400, "text must be 400 characters or fewer");

    const result = await notifyActiveLineGroup(c.env, { kind: "test", text: `【夫婦共有Bot】\n\n${text}` });
    if (!result.sent) return c.json({ sent: false, reason: result.reason }, 503);
    return c.json({ sent: true });
  });

  app.post("/v1/central/scheduler/run-checks", async (c) => {
    if (!(await authenticateCentral(c, c.env.CENTRAL_API_KEY))) {
      return problem(c, 401, "valid shared-couple-bot bearer token required");
    }
    await runSchedulerChecks(c.env, schedulerDeps(c.env));
    return c.json({ ok: true });
  });

  app.post("/v1/central/jobs", async (c) => {
    if (!(await authenticateCentral(c, c.env.CENTRAL_API_KEY))) {
      return problem(c, 401, "valid shared-couple-bot bearer token required");
    }
    if (!takeRateLimit("central:jobs-enqueue", 30, 60_000)) {
      return problem(c, 429, "too many job enqueue requests; slow down");
    }

    const raw = await c.req.json().catch(() => undefined);
    const parsed = enqueueDifyJobInputSchema.safeParse(raw);
    if (!parsed.success) {
      const detail = parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
        .join("; ");
      return problem(c, 400, detail || "invalid request body");
    }

    const task = parsed.data.task;
    if (task === "summarize_agreements" && !parsed.data.conversation_id) {
      return problem(c, 400, "conversation_id is required for summarize_agreements");
    }
    if (task === "facilitate" && !parsed.data.query) {
      return problem(c, 400, "query is required for facilitate");
    }
    const query = parsed.data.query ?? (task === "agenda" ? AGENDA_QUERY : SUMMARIZE_QUERY);
    const job = await enqueueDifyJob(c.env, {
      task,
      query,
      month: parsed.data.month,
      conversationId: parsed.data.conversation_id ?? null
    });
    return c.json({ job_id: job.id, status: "pending", task, month: job.month, topic_count: job.topicCount }, 201);
  });

  app.get("/v1/central/jobs/:id", async (c) => {
    if (!(await authenticateCentral(c, c.env.CENTRAL_API_KEY))) {
      return problem(c, 401, "valid shared-couple-bot bearer token required");
    }
    if (!takeRateLimit("central:jobs-status", 120, 60_000)) {
      return problem(c, 429, "too many job status requests; slow down");
    }

    const job = await c.env.DB.prepare("SELECT * FROM dify_jobs WHERE id = ?").bind(c.req.param("id")).first<DifyJobRow>();
    if (!job) return problem(c, 404, "job not found");

    let postprocess: unknown = null;
    if (job.postprocess_json) {
      try {
        postprocess = JSON.parse(job.postprocess_json);
      } catch {
        postprocess = null;
      }
    }

    return c.json({
      id: job.id,
      task: job.task,
      status: job.status,
      month: job.month_key,
      topic_count: job.topic_count,
      conversation_id: job.conversation_id,
      attempts: job.attempts,
      created_at: job.created_at,
      claimed_at: job.claimed_at,
      completed_at: job.completed_at,
      error: job.error,
      answer: job.status === "completed" ? job.result_text : null,
      postprocess
    });
  });

  app.post("/v1/central/jobs/claim", async (c) => {
    if (!(await authenticateCentral(c, c.env.CENTRAL_API_KEY))) {
      return problem(c, 401, "valid shared-couple-bot bearer token required");
    }
    if (!takeRateLimit("central:jobs-claim", 240, 60_000)) {
      return problem(c, 429, "too many job claims; slow down");
    }

    const now = unixNow();
    const staleBefore = now - JOB_CLAIM_TIMEOUT_SECONDS;
    const candidate = await c.env.DB
      .prepare(
        `SELECT * FROM dify_jobs
         WHERE status = 'pending' OR (status = 'claimed' AND claimed_at < ?)
         ORDER BY created_at ASC LIMIT 1`
      )
      .bind(staleBefore)
      .first<DifyJobRow>();
    if (!candidate) return c.json({ job: null });

    const claimed = await c.env.DB
      .prepare(
        `UPDATE dify_jobs SET status = 'claimed', claimed_at = ?, attempts = attempts + 1
         WHERE id = ? AND (status = 'pending' OR (status = 'claimed' AND claimed_at < ?))`
      )
      .bind(now, candidate.id, staleBefore)
      .run();
    if ((claimed.meta?.changes ?? 0) === 0) return c.json({ job: null });

    return c.json({
      job: {
        id: candidate.id,
        task: candidate.task,
        month: candidate.month_key,
        topics_json: candidate.topics_json,
        query: candidate.query,
        conversation_id: candidate.conversation_id,
        attempts: candidate.attempts + 1
      }
    });
  });

  app.post("/v1/central/jobs/:id/complete", async (c) => {
    if (!(await authenticateCentral(c, c.env.CENTRAL_API_KEY))) {
      return problem(c, 401, "valid shared-couple-bot bearer token required");
    }
    const raw = await c.req.json().catch(() => undefined);
    const parsed = completeDifyJobInputSchema.safeParse(raw);
    if (!parsed.success) return problem(c, 400, "invalid request body");

    const job = await c.env.DB.prepare("SELECT * FROM dify_jobs WHERE id = ?").bind(c.req.param("id")).first<DifyJobRow>();
    if (!job) return problem(c, 404, "job not found");
    if (job.status !== "claimed") return problem(c, 409, "job is not in claimed state");

    const answer = stripThinkTags(parsed.data.answer);
    if (!answer) return problem(c, 400, "answer was empty after removing think blocks");
    const now = unixNow();
    await c.env.DB
      .prepare("UPDATE dify_jobs SET status = 'completed', result_text = ?, conversation_id = COALESCE(?, conversation_id), completed_at = ? WHERE id = ?")
      .bind(answer, parsed.data.conversation_id ?? null, now, job.id)
      .run();

    await insertAudit(c.env.DB, {
      actorType: "central",
      actorId: "pull-worker",
      action: "dify_job_completed",
      targetId: job.id,
      targetType: "dify_job",
      metadata: { task: job.task, month: job.month_key, attempts: job.attempts }
    });

    let notificationText = lineChatNotificationText({ task: job.task, answer, month: job.month_key, topicCount: job.topic_count });
    if (job.task === "summarize_agreements") {
      const imported = await importAgreementsFromSummary(c.env, {
        month: job.month_key,
        answer,
        conversationId: parsed.data.conversation_id ?? job.conversation_id,
        messageId: parsed.data.message_id ?? null
      });
      const postprocessJson = JSON.stringify({
        error: imported.error,
        imported_count: imported.items.length,
        deferred: imported.deferred,
        action_items: imported.items.map(publicActionItem)
      });
      await c.env.DB.prepare("UPDATE dify_jobs SET postprocess_json = ? WHERE id = ?").bind(postprocessJson, job.id).run();
      notificationText = imported.error
        ? lineSummarizeFailureText()
        : lineSummaryNotificationText({ month: job.month_key, items: imported.items, deferredCount: imported.deferred.length });
    }

    let lineNotification: { sent: boolean; reason?: string } = { sent: false, reason: "no_line_target" };
    if (job.line_target_id) {
      const target = await c.env.DB.prepare("SELECT * FROM line_targets WHERE id = ? AND active = 1").bind(job.line_target_id).first<LineTargetRow>();
      if (target) {
        const flexMessages = job.task === "agenda" ? buildAgendaFlexMessages({ answer, month: job.month_key, topicCount: job.topic_count }) : null;
        lineNotification = await pushLineToTarget(c.env, target, {
          kind: `job_${job.task}`,
          text: notificationText,
          ...(flexMessages ? { messages: flexMessages } : {})
        });
        if (!lineNotification.sent) {
          await insertAudit(c.env.DB, {
            actorType: "central",
            actorId: "pull-worker",
            action: "dify_job_line_notify_failed",
            targetId: job.id,
            targetType: "dify_job",
            metadata: { reason: lineNotification.reason ?? "line_push_failed" }
          });
        }
      }
    }

    return c.json({ ok: true, line_notification: lineNotification });
  });

  app.post("/v1/central/jobs/:id/fail", async (c) => {
    if (!(await authenticateCentral(c, c.env.CENTRAL_API_KEY))) {
      return problem(c, 401, "valid shared-couple-bot bearer token required");
    }
    const raw = await c.req.json().catch(() => undefined);
    const parsed = failDifyJobInputSchema.safeParse(raw);
    if (!parsed.success) return problem(c, 400, "invalid request body");

    const job = await c.env.DB.prepare("SELECT * FROM dify_jobs WHERE id = ?").bind(c.req.param("id")).first<DifyJobRow>();
    if (!job) return problem(c, 404, "job not found");
    if (job.status !== "claimed") return problem(c, 409, "job is not in claimed state");

    const retryable = job.attempts < JOB_MAX_ATTEMPTS;
    if (retryable) {
      await c.env.DB.prepare("UPDATE dify_jobs SET status = 'pending', claimed_at = NULL, error = ? WHERE id = ?").bind(parsed.data.error, job.id).run();
      await insertAudit(c.env.DB, {
        actorType: "central",
        actorId: "pull-worker",
        action: "dify_job_retry_scheduled",
        targetId: job.id,
        targetType: "dify_job",
        metadata: { task: job.task, attempts: job.attempts }
      });
      return c.json({ ok: true, retrying: true });
    }

    await c.env.DB.prepare("UPDATE dify_jobs SET status = 'failed', error = ?, completed_at = ? WHERE id = ?").bind(parsed.data.error, unixNow(), job.id).run();
    await insertAudit(c.env.DB, {
      actorType: "central",
      actorId: "pull-worker",
      action: "dify_job_failed",
      targetId: job.id,
      targetType: "dify_job",
      metadata: { task: job.task, attempts: job.attempts }
    });

    if (job.line_target_id) {
      const target = await c.env.DB.prepare("SELECT * FROM line_targets WHERE id = ? AND active = 1").bind(job.line_target_id).first<LineTargetRow>();
      if (target) {
        await pushLineToTarget(c.env, target, { kind: "job_failure", text: lineAgendaFailureText() }).catch(() => undefined);
      }
    }

    return c.json({ ok: true, retrying: false });
  });

  app.get("/v1/action-items", async (c) => {
    const user = await requireUser(c, c.env.DB);
    if (!isUser(user)) return user;

    const status = c.req.query("status") ?? "open";
    const scope = c.req.query("scope") ?? "mine";
    if (!["open", "done", "all"].includes(status)) {
      return problem(c, 400, "status must be open, done, or all");
    }
    if (!["mine", "all"].includes(scope)) {
      return problem(c, 400, "scope must be mine or all");
    }

    const params: unknown[] = [];
    const where: string[] = [];
    if (status !== "all") {
      where.push("status = ?");
      params.push(status);
    }
    if (scope === "mine") {
      where.push("(assignee_role = 'both' OR assignee_role = ?)");
      params.push(user.role);
    }
    const sql = `SELECT * FROM action_items${where.length ? ` WHERE ${where.join(" AND ")}` : ""}
      ORDER BY CASE WHEN due_date IS NULL THEN 1 ELSE 0 END, due_date ASC, created_at ASC LIMIT 100`;
    const result = await c.env.DB.prepare(sql).bind(...params).all<ActionItemRow>();

    await insertAudit(c.env.DB, {
      actorType: "user",
      actorId: user.id,
      action: "action_items_listed",
      targetId: user.role,
      targetType: "action_item_query",
      metadata: { count: result.results?.length ?? 0, status, scope }
    });

    return c.json({
      action_items: (result.results ?? []).map(publicActionItem),
      privacy: {
        scope,
        includes_only_shared_meeting_agreements: true,
        includes_personal_bot_conversations: false
      }
    });
  });

  app.post("/v1/action-items/:id/complete", async (c) => {
    const user = await requireUser(c, c.env.DB);
    if (!isUser(user)) return user;
    const itemId = c.req.param("id");
    const row = await c.env.DB.prepare("SELECT * FROM action_items WHERE id = ?").bind(itemId).first<ActionItemRow>();
    if (!row) return problem(c, 404, "action item not found");
    if (!canAccessActionItem(row, user.role)) {
      return problem(c, 403, "this action item is assigned to the partner");
    }
    if (row.status === "done") {
      return c.json({ already_completed: true, action_item: publicActionItem(row) });
    }

    const now = unixNow();
    const update = await c.env.DB
      .prepare(
        `UPDATE action_items
         SET status = 'done', completed_at = ?, completed_by_user_id = ?, updated_at = ?
         WHERE id = ? AND status = 'open'`
      )
      .bind(now, user.id, now, itemId)
      .run();
    if ((update.meta?.changes ?? 0) !== 1) {
      return problem(c, 409, "action item state changed; refresh and try again");
    }

    await insertAudit(c.env.DB, {
      actorType: "user",
      actorId: user.id,
      action: "action_item_completed",
      targetId: itemId,
      targetType: "action_item",
      metadata: { role: user.role, assignee_role: row.assignee_role }
    });

    const updated = await c.env.DB.prepare("SELECT * FROM action_items WHERE id = ?").bind(itemId).first<ActionItemRow>();
    if (!updated) return problem(c, 404, "action item not found");
    return c.json({ already_completed: false, action_item: publicActionItem(updated) });
  });

  app.post("/v1/cycle-records", async (c) => {
    const user = await requireUser(c, c.env.DB);
    if (!isUser(user)) return user;
    if (!takeRateLimit(`user:${user.id}:cycle-write`, 20, 60_000)) {
      return problem(c, 429, "too many cycle record requests; slow down");
    }

    const raw = await c.req.json().catch(() => undefined);
    const parsed = cycleRecordInputSchema.safeParse(raw);
    if (!parsed.success) {
      const detail = parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
        .join("; ");
      return problem(c, 400, detail || "invalid request body");
    }
    const endDate = parsed.data.end_date ?? null;
    if (endDate && endDate < parsed.data.start_date) {
      return problem(c, 400, "end_date must not be before start_date");
    }

    const existing = await c.env.DB
      .prepare("SELECT * FROM cycle_records WHERE user_id = ? AND start_date = ?")
      .bind(user.id, parsed.data.start_date)
      .first<CycleRecordRow>();
    if (existing) {
      return c.json({ idempotent_replay: true, record: publicCycleRecord(existing) });
    }

    const now = unixNow();
    const recordId = randomId("cycle");
    await c.env.DB
      .prepare("INSERT INTO cycle_records (id, user_id, start_date, end_date, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(recordId, user.id, parsed.data.start_date, endDate, now, now)
      .run();
    await insertAudit(c.env.DB, {
      actorType: "user",
      actorId: user.id,
      action: "cycle_record_created",
      targetId: recordId,
      targetType: "cycle_record"
    });

    const row = await c.env.DB.prepare("SELECT * FROM cycle_records WHERE id = ?").bind(recordId).first<CycleRecordRow>();
    return c.json({ idempotent_replay: false, record: publicCycleRecord(row!) }, 201);
  });

  app.get("/v1/cycle-records", async (c) => {
    const user = await requireUser(c, c.env.DB);
    if (!isUser(user)) return user;
    const rows = await c.env.DB
      .prepare("SELECT * FROM cycle_records WHERE user_id = ? ORDER BY start_date DESC LIMIT 24")
      .bind(user.id)
      .all<CycleRecordRow>();
    return c.json({ records: (rows.results ?? []).map(publicCycleRecord) });
  });

  app.delete("/v1/cycle-records/:id", async (c) => {
    const user = await requireUser(c, c.env.DB);
    if (!isUser(user)) return user;
    if (!takeRateLimit(`user:${user.id}:cycle-write`, 20, 60_000)) {
      return problem(c, 429, "too many cycle record requests; slow down");
    }
    const recordId = c.req.param("id");
    const result = await c.env.DB
      .prepare("DELETE FROM cycle_records WHERE id = ? AND user_id = ?")
      .bind(recordId, user.id)
      .run();
    if ((result.meta?.changes ?? 0) !== 1) {
      return problem(c, 404, "cycle record not found");
    }
    await insertAudit(c.env.DB, {
      actorType: "user",
      actorId: user.id,
      action: "cycle_record_deleted",
      targetId: recordId,
      targetType: "cycle_record"
    });
    return c.json({ deleted: true });
  });

  app.get("/v1/cycle-candidates", async (c) => {
    const user = await requireUser(c, c.env.DB);
    if (!isUser(user)) return user;
    const parsedMonth = monthQuerySchema.safeParse(c.req.query("month"));
    if (!parsedMonth.success) {
      return problem(c, 400, "month query parameter is required as YYYY-MM");
    }
    const rows = await c.env.DB
      .prepare("SELECT * FROM cycle_records WHERE user_id = ? ORDER BY start_date ASC LIMIT 24")
      .bind(user.id)
      .all<CycleRecordRow>();
    const records = (rows.results ?? []).map((row) => ({ startDate: row.start_date, endDate: row.end_date }));
    const result = meetingCandidates(records, parsedMonth.data, currentJapanDateKey());
    return c.json({
      month: parsedMonth.data,
      candidates: result.candidates,
      windows: result.windows,
      cycle_length_days: result.cycleLengthDays,
      based_on_records: rows.results?.length ?? 0,
      reliability: result.reliability,
      instruction_for_muse:
        "Present only the candidate dates to the person in this private conversation. The windows and any cycle data must never appear in shared topics, the shared couple bot, or LINE messages. When the person picks dates, share only the chosen dates themselves, never the reasons behind them."
    });
  });

  app.put("/v1/meeting-schedule", async (c) => {
    const user = await requireUser(c, c.env.DB);
    if (!isUser(user)) return user;
    if (!takeRateLimit(`user:${user.id}:schedule-write`, 20, 60_000)) {
      return problem(c, 429, "too many meeting schedule requests; slow down");
    }

    const raw = await c.req.json().catch(() => undefined);
    const parsed = meetingScheduleInputSchema.safeParse(raw);
    if (!parsed.success) {
      const detail = parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
        .join("; ");
      return problem(c, 400, detail || "invalid request body");
    }
    const note = parsed.data.note ?? null;

    const now = unixNow();
    const existing = await c.env.DB
      .prepare("SELECT * FROM meeting_schedules WHERE month_key = ?")
      .bind(parsed.data.month)
      .first<MeetingScheduleRow>();

    if (existing && existing.meeting_date === parsed.data.date && (existing.note ?? null) === note) {
      return c.json({ changed: false, line_notified: false, schedule: publicMeetingSchedule(existing) });
    }

    let row: MeetingScheduleRow;
    if (existing) {
      await c.env.DB
        .prepare("UPDATE meeting_schedules SET meeting_date = ?, note = ?, decided_by_user_id = ?, updated_at = ? WHERE id = ?")
        .bind(parsed.data.date, note, user.id, now, existing.id)
        .run();
      row = { ...existing, meeting_date: parsed.data.date, note, decided_by_user_id: user.id, updated_at: now };
    } else {
      const scheduleId = randomId("schedule");
      await c.env.DB
        .prepare("INSERT INTO meeting_schedules (id, month_key, meeting_date, note, decided_by_user_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .bind(scheduleId, parsed.data.month, parsed.data.date, note, user.id, now, now)
        .run();
      row = { id: scheduleId, month_key: parsed.data.month, meeting_date: parsed.data.date, note, decided_by_user_id: user.id, created_at: now, updated_at: now };
    }

    await insertAudit(c.env.DB, {
      actorType: "user",
      actorId: user.id,
      action: existing ? "meeting_schedule_updated" : "meeting_schedule_created",
      targetId: row.id,
      targetType: "meeting_schedule",
      metadata: { month: parsed.data.month }
    });

    const verb = existing ? "変更" : "設定";
    const monthLabel = `${Number(parsed.data.month.slice(0, 4))}年${Number(parsed.data.month.slice(5, 7))}月`;
    let text = `【夫婦共有Bot】\n\n${monthLabel}の夫婦ミーティングは${japaneseDateLabel(parsed.data.date)}に${verb}されました。`;
    if (note) text += `\nメモ: ${note}`;
    const notify = await notifyActiveLineGroup(c.env, { kind: "meeting_schedule", text });

    return c.json({ changed: true, line_notified: notify.sent, schedule: publicMeetingSchedule(row) }, existing ? 200 : 201);
  });

  app.get("/v1/meeting-schedule", async (c) => {
    const user = await requireUser(c, c.env.DB);
    if (!isUser(user)) return user;
    const parsedMonth = monthQuerySchema.safeParse(c.req.query("month"));
    if (!parsedMonth.success) {
      return problem(c, 400, "month query parameter is required as YYYY-MM");
    }
    const row = await c.env.DB
      .prepare("SELECT * FROM meeting_schedules WHERE month_key = ?")
      .bind(parsedMonth.data)
      .first<MeetingScheduleRow>();
    return c.json({ schedule: row ? publicMeetingSchedule(row) : null });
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
