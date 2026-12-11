import { isoFromUnix } from "./time.js";

export interface UserRow {
  id: string;
  role: "wife" | "husband";
  display_name: string;
}

export interface AuthUser extends UserRow {
  token_id: string;
  token_label: string;
}

export interface ShareTopicRow {
  id: string;
  user_id: string;
  role: "wife" | "husband";
  month_key: string;
  title: string;
  situation: string;
  feelings_or_impact: string;
  request: string;
  desired_outcome: string;
  content_hash: string;
  approval_token_hash: string;
  status: "pending" | "approved" | "cancelled" | "withdrawn";
  idempotency_key: string | null;
  created_at: number;
  updated_at: number;
  expires_at: number;
  approved_at: number | null;
  cancelled_at: number | null;
  withdrawn_at: number | null;
}

export function effectiveStatus(row: Pick<ShareTopicRow, "status" | "expires_at">, now: number): string {
  if (row.status === "pending" && row.expires_at <= now) return "expired";
  return row.status;
}

export function publicTopic(row: ShareTopicRow, now: number) {
  return {
    id: row.id,
    role: row.role,
    month_key: row.month_key,
    title: row.title,
    situation: row.situation,
    feelings_or_impact: row.feelings_or_impact,
    request: row.request,
    desired_outcome: row.desired_outcome,
    status: effectiveStatus(row, now),
    created_at: isoFromUnix(row.created_at),
    updated_at: isoFromUnix(row.updated_at),
    approval_expires_at: isoFromUnix(row.expires_at),
    approved_at: isoFromUnix(row.approved_at),
    cancelled_at: isoFromUnix(row.cancelled_at),
    withdrawn_at: isoFromUnix(row.withdrawn_at)
  };
}

export function centralTopic(row: ShareTopicRow, now: number) {
  const topic = publicTopic(row, now);
  return {
    id: topic.id,
    proposer_role: row.role,
    month_key: row.month_key,
    title: row.title,
    situation: row.situation,
    feelings_or_impact: row.feelings_or_impact,
    request: row.request,
    desired_outcome: row.desired_outcome,
    approved_at: topic.approved_at
  };
}
