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
  lifecycle: "undiscussed" | "monitoring" | "done" | "dropped";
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
    lifecycle: row.lifecycle,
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

export interface ActionItemRow {
  id: string;
  month_key: string;
  topic: string;
  decision: string;
  assignee_role: "wife" | "husband" | "both";
  due_date: string | null;
  check_next_month: number;
  status: "open" | "done";
  dedupe_key: string;
  dify_conversation_id: string | null;
  dify_message_id: string | null;
  created_by: string;
  topic_id: string | null;
  created_at: number;
  updated_at: number;
  completed_at: number | null;
  completed_by_user_id: string | null;
}

export function publicActionItem(row: ActionItemRow) {
  return {
    id: row.id,
    month_key: row.month_key,
    topic: row.topic,
    decision: row.decision,
    assignee_role: row.assignee_role,
    topic_id: row.topic_id,
    due_date: row.due_date,
    check_next_month: row.check_next_month === 1,
    status: row.status,
    created_at: isoFromUnix(row.created_at),
    updated_at: isoFromUnix(row.updated_at),
    completed_at: isoFromUnix(row.completed_at)
  };
}

export interface CycleRecordRow {
  id: string;
  user_id: string;
  start_date: string;
  end_date: string | null;
  created_at: number;
  updated_at: number;
}

export function publicCycleRecord(row: CycleRecordRow) {
  return {
    id: row.id,
    start_date: row.start_date,
    end_date: row.end_date,
    created_at: isoFromUnix(row.created_at)
  };
}

export interface MeetingScheduleRow {
  id: string;
  month_key: string;
  meeting_date: string;
  note: string | null;
  decided_by_user_id: string;
  created_at: number;
  updated_at: number;
}

export function publicMeetingSchedule(row: MeetingScheduleRow) {
  return {
    month: row.month_key,
    date: row.meeting_date,
    note: row.note,
    updated_at: isoFromUnix(row.updated_at)
  };
}

export interface TopicSuggestionRow {
  id: string;
  topic_id: string;
  author_user_id: string;
  body: string;
  created_at: number;
  updated_at: number;
}

export function publicTopicSuggestion(row: TopicSuggestionRow, authorRole: "wife" | "husband") {
  return {
    id: row.id,
    author_role: authorRole,
    body: row.body,
    created_at: isoFromUnix(row.created_at)
  };
}

export interface TopicProgressRow {
  id: string;
  topic_id: string;
  progress_date: string;
  conclusion: string;
  author_user_id: string;
  created_at: number;
  updated_at: number;
}

export function publicTopicProgress(row: TopicProgressRow, authorRole: "wife" | "husband") {
  return {
    date: row.progress_date,
    conclusion: row.conclusion,
    author_role: authorRole,
    updated_at: isoFromUnix(row.updated_at)
  };
}
