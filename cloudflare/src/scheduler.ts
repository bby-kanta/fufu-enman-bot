// Nightly check that nudges the couple when approved topics are waiting but
// no meeting date has been set. The decision logic is a pure function so the
// boundary conditions stay pinned by tests; the runner wires it to D1 and LINE.

import { currentJapanDateKey } from "./time.js";

export const MEETING_NAG_STATE_KEY = "meeting_nag_last_sent_at";
export const MEETING_NAG_MATURITY_SECONDS = 14 * 24 * 60 * 60;
export const MEETING_NAG_INTERVAL_SECONDS = 7 * 24 * 60 * 60;

export interface NagTopicRow {
  approved_at: number | null;
  lifecycle: string;
}

export interface NagDecision {
  shouldNag: boolean;
  reason: string;
  undiscussedCount: number;
  activeCount: number;
}

// A nag is due when all of these hold:
// - at least one approved topic is still undiscussed, and the oldest such
//   topic has been waiting at least MEETING_NAG_MATURITY_SECONDS
// - no meeting is scheduled for today or later (Japan time)
// - the previous nag is at least MEETING_NAG_INTERVAL_SECONDS old
export function evaluateMeetingNag(input: {
  topics: NagTopicRow[];
  futureMeetingExists: boolean;
  lastNagAt: number | null;
  now: number;
}): NagDecision {
  const active = input.topics.filter((t) => t.lifecycle === "undiscussed" || t.lifecycle === "monitoring");
  const undiscussed = input.topics.filter((t) => t.lifecycle === "undiscussed");
  const base = { undiscussedCount: undiscussed.length, activeCount: active.length };

  if (undiscussed.length === 0) return { shouldNag: false, reason: "no_undiscussed_topics", ...base };
  if (input.futureMeetingExists) return { shouldNag: false, reason: "meeting_already_scheduled", ...base };

  const approvalTimes = undiscussed.map((t) => t.approved_at).filter((v): v is number => typeof v === "number");
  if (approvalTimes.length === 0) return { shouldNag: false, reason: "no_approval_timestamps", ...base };
  const oldest = Math.min(...approvalTimes);
  if (input.now - oldest < MEETING_NAG_MATURITY_SECONDS) return { shouldNag: false, reason: "topics_not_matured", ...base };

  if (input.lastNagAt !== null && input.now - input.lastNagAt < MEETING_NAG_INTERVAL_SECONDS) {
    return { shouldNag: false, reason: "nag_recently_sent", ...base };
  }
  return { shouldNag: true, reason: "due", ...base };
}

export function meetingNagText(input: { undiscussedCount: number; activeCount: number }): string {
  const monitoringCount = input.activeCount - input.undiscussedCount;
  const parts = [`まだ話し合っていない議題が${input.undiscussedCount}件`];
  if (monitoringCount > 0) parts.push(`経過観察中の議題が${monitoringCount}件`);
  return `【夫婦共有Bot】

${parts.join("、")}ありますが、ミーティングの日程がまだ決まっていません。

どちらかのMuseで日程を決めると、このグループにお知らせします。当日までに /agenda でアジェンダも確認できます。`;
}

interface NagEnv {
  DB: D1Database;
  LINE_CHANNEL_ACCESS_TOKEN?: string;
}

export async function runMeetingNagCheck(env: NagEnv, deps: {
  push: (input: { kind: string; text: string }) => Promise<{ sent: boolean; reason?: string }>;
  audit: (action: string, metadata: Record<string, unknown>) => Promise<void>;
  now?: number;
}): Promise<NagDecision & { notified: boolean }> {
  const now = deps.now ?? Math.floor(Date.now() / 1000);
  const todayKey = currentJapanDateKey(new Date(now * 1000));

  const topicRows = await env.DB
    .prepare("SELECT approved_at, lifecycle FROM share_topics WHERE status = 'approved' AND lifecycle IN ('undiscussed', 'monitoring')")
    .all<NagTopicRow>();
  const futureMeeting = await env.DB
    .prepare("SELECT 1 AS x FROM meeting_schedules WHERE meeting_date >= ? ORDER BY meeting_date ASC LIMIT 1")
    .bind(todayKey)
    .first();
  const stateRow = await env.DB
    .prepare("SELECT value FROM scheduler_state WHERE key = ?")
    .bind(MEETING_NAG_STATE_KEY)
    .first<{ value: string }>();

  const decision = evaluateMeetingNag({
    topics: topicRows.results ?? [],
    futureMeetingExists: !!futureMeeting,
    lastNagAt: stateRow ? Number(stateRow.value) : null,
    now
  });

  let notified = false;
  if (decision.shouldNag) {
    const result = await deps.push({
      kind: "meeting_nag",
      text: meetingNagText({ undiscussedCount: decision.undiscussedCount, activeCount: decision.activeCount })
    });
    if (result.sent) {
      notified = true;
      await env.DB
        .prepare("INSERT INTO scheduler_state (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
        .bind(MEETING_NAG_STATE_KEY, String(now), now)
        .run();
    }
  }

  await deps.audit("meeting_nag_check", {
    should_nag: decision.shouldNag,
    reason: decision.reason,
    undiscussed: decision.undiscussedCount,
    active: decision.activeCount,
    notified,
    date: todayKey
  });
  return { ...decision, notified };
}
