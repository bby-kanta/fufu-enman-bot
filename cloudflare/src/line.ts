import { constantTimeEqual } from "./crypto.js";
import { japaneseDateLabel } from "./time.js";

const LINE_PUSH_ENDPOINT = "https://api.line.me/v2/bot/message/push";
const LINE_TEXT_MAX_CHARS = 5000;

export interface LineTargetRow {
  id: string;
  target_type: "group" | "room" | "user";
  target_id: string;
  active: number;
  first_seen_at: number;
  last_seen_at: number;
  created_at: number;
  updated_at: number;
}

export function publicLineTarget(row: LineTargetRow) {
  return {
    id: row.id,
    target_type: row.target_type,
    target_id: row.target_id,
    active: row.active === 1,
    first_seen_at: new Date(row.first_seen_at * 1000).toISOString(),
    last_seen_at: new Date(row.last_seen_at * 1000).toISOString()
  };
}

function base64Encode(data: ArrayBuffer): string {
  const bytes = new Uint8Array(data);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export async function computeLineSignature(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const digest = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
  return base64Encode(digest);
}

export async function verifyLineSignature(secret: string, body: string, signature: string | undefined): Promise<boolean> {
  if (!signature) return false;
  const expected = await computeLineSignature(secret, body);
  return constantTimeEqual(expected, signature);
}

export function truncateLineText(text: string, maxChars = LINE_TEXT_MAX_CHARS - 120): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n\n…（長いため省略されました）`;
}

export class LineApiError extends Error {
  constructor(
    public readonly status: number,
    message: string
  ) {
    super(message);
    this.name = "LineApiError";
  }
}

export async function pushLineMessages(input: { accessToken: string; to: string; messages: Record<string, unknown>[] }): Promise<void> {
  const response = await fetch(LINE_PUSH_ENDPOINT, {
    method: "POST",
    headers: {
      authorization: `Bearer ${input.accessToken}`,
      "content-type": "application/json"
    },
    body: JSON.stringify({ to: input.to, messages: input.messages })
  });
  if (!response.ok) {
    throw new LineApiError(response.status, `LINE push failed with HTTP ${response.status}`);
  }
}

export async function pushLineText(input: { accessToken: string; to: string; text: string }): Promise<void> {
  await pushLineMessages({
    accessToken: input.accessToken,
    to: input.to,
    messages: [{ type: "text", text: truncateLineText(input.text, LINE_TEXT_MAX_CHARS) }]
  });
}

export function extractGroupTarget(events: unknown): { targetType: "group"; targetId: string; eventType: string }[] {
  if (!Array.isArray(events)) return [];
  const targets: { targetType: "group"; targetId: string; eventType: string }[] = [];
  for (const event of events) {
    if (!event || typeof event !== "object") continue;
    const record = event as {
      type?: unknown;
      source?: { type?: unknown; groupId?: unknown };
    };
    if (typeof record.type !== "string") continue;
    if (!["join", "leave", "message", "postback", "memberJoined"].includes(record.type)) continue;
    if (record.source?.type !== "group" || typeof record.source.groupId !== "string" || !record.source.groupId) continue;
    targets.push({ targetType: "group", targetId: record.source.groupId, eventType: record.type });
  }
  return targets;
}

export type LineCommandKind = "agenda" | "when";

export interface LineCommandEvent {
  kind: LineCommandKind;
  targetId: string;
  webhookEventId: string | null;
}

function commandKindForText(text: string): LineCommandKind | null {
  const normalized = text.trim().toLowerCase().replace(/^／/, "/");
  if (normalized === "/agenda" || normalized.startsWith("/agenda@")) return "agenda";
  if (normalized === "/when" || normalized.startsWith("/when@")) return "when";
  return null;
}

export function extractLineCommandEvents(events: unknown): LineCommandEvent[] {
  if (!Array.isArray(events)) return [];
  const commands: LineCommandEvent[] = [];
  for (const event of events) {
    if (!event || typeof event !== "object") continue;
    const record = event as {
      type?: unknown;
      webhookEventId?: unknown;
      source?: { type?: unknown; groupId?: unknown };
      message?: { type?: unknown; text?: unknown };
    };
    if (record.type !== "message") continue;
    if (record.source?.type !== "group" || typeof record.source.groupId !== "string" || !record.source.groupId) continue;
    if (record.message?.type !== "text" || typeof record.message.text !== "string") continue;
    const kind = commandKindForText(record.message.text);
    if (!kind) continue;
    commands.push({
      kind,
      targetId: record.source.groupId,
      webhookEventId: typeof record.webhookEventId === "string" && record.webhookEventId ? record.webhookEventId : null
    });
  }
  return commands;
}

export interface LineAgendaCommandEvent {
  targetId: string;
  webhookEventId: string | null;
}

export function extractAgendaCommandEvents(events: unknown): LineAgendaCommandEvent[] {
  return extractLineCommandEvents(events)
    .filter((command) => command.kind === "agenda")
    .map(({ targetId, webhookEventId }) => ({ targetId, webhookEventId }));
}

/** Pick the nearest upcoming schedule and compose the /when reply text. */
export function whenReplyText(
  schedules: { meeting_date: string; note: string | null }[],
  today: string
): string {
  const upcoming = [...schedules].sort((a, b) => a.meeting_date.localeCompare(b.meeting_date)).filter((row) => row.meeting_date >= today)[0];
  if (!upcoming) {
    return "【夫婦共有Bot】\n\n次回の夫婦ミーティングはまだ決まっていません。";
  }
  let text = `【夫婦共有Bot】\n\n次回の夫婦ミーティングは${japaneseDateLabel(upcoming.meeting_date)}に設定されています。`;
  if (upcoming.note) text += `\nメモ: ${upcoming.note}`;
  return text;
}
