import { constantTimeEqual } from "./crypto.js";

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

export async function pushLineText(input: { accessToken: string; to: string; text: string }): Promise<void> {
  const response = await fetch(LINE_PUSH_ENDPOINT, {
    method: "POST",
    headers: {
      authorization: `Bearer ${input.accessToken}`,
      "content-type": "application/json"
    },
    body: JSON.stringify({
      to: input.to,
      messages: [{ type: "text", text: truncateLineText(input.text, LINE_TEXT_MAX_CHARS) }]
    })
  });
  if (!response.ok) {
    throw new LineApiError(response.status, `LINE push failed with HTTP ${response.status}`);
  }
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

export interface LineAgendaCommandEvent {
  targetId: string;
  webhookEventId: string | null;
}

function isAgendaCommandText(text: string): boolean {
  const normalized = text.trim().toLowerCase().replace(/^／/, "/");
  return normalized === "/agenda" || normalized.startsWith("/agenda@");
}

export function extractAgendaCommandEvents(events: unknown): LineAgendaCommandEvent[] {
  if (!Array.isArray(events)) return [];
  const commands: LineAgendaCommandEvent[] = [];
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
    if (!isAgendaCommandText(record.message.text)) continue;
    commands.push({
      targetId: record.source.groupId,
      webhookEventId: typeof record.webhookEventId === "string" && record.webhookEventId ? record.webhookEventId : null
    });
  }
  return commands;
}
