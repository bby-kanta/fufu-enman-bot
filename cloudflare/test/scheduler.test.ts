import { beforeEach, describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import { evaluateMeetingNag, meetingNagText, runMeetingNagCheck, MEETING_NAG_STATE_KEY } from "../src/scheduler.js";

const NOW = 1800000000;
const DAY = 24 * 60 * 60;

function topic(approvedAt: number | null, lifecycle: string) {
  return { approved_at: approvedAt, lifecycle };
}

describe("evaluateMeetingNag", () => {
  const matured = [topic(NOW - 20 * DAY, "undiscussed")];

  it("nags when matured undiscussed topics exist and no meeting is set", () => {
    const d = evaluateMeetingNag({ topics: matured, futureMeetingExists: false, lastNagAt: null, now: NOW });
    expect(d.shouldNag).toBe(true);
    expect(d.undiscussedCount).toBe(1);
  });

  it("does not nag without undiscussed topics", () => {
    expect(evaluateMeetingNag({ topics: [], futureMeetingExists: false, lastNagAt: null, now: NOW }).shouldNag).toBe(false);
    expect(evaluateMeetingNag({ topics: [topic(NOW - 20 * DAY, "monitoring")], futureMeetingExists: false, lastNagAt: null, now: NOW }).shouldNag).toBe(false);
    expect(evaluateMeetingNag({ topics: [topic(NOW - 20 * DAY, "done")], futureMeetingExists: false, lastNagAt: null, now: NOW }).shouldNag).toBe(false);
  });

  it("does not nag when a future meeting is already scheduled", () => {
    const d = evaluateMeetingNag({ topics: matured, futureMeetingExists: true, lastNagAt: null, now: NOW });
    expect(d.shouldNag).toBe(false);
    expect(d.reason).toBe("meeting_already_scheduled");
  });

  it("does not nag when the oldest undiscussed topic is fresher than 14 days", () => {
    const d = evaluateMeetingNag({ topics: [topic(NOW - 10 * DAY, "undiscussed")], futureMeetingExists: false, lastNagAt: null, now: NOW });
    expect(d.shouldNag).toBe(false);
    expect(d.reason).toBe("topics_not_matured");
  });

  it("anchors maturity on the oldest undiscussed topic", () => {
    const topics = [topic(NOW - 10 * DAY, "undiscussed"), topic(NOW - 30 * DAY, "undiscussed")];
    expect(evaluateMeetingNag({ topics, futureMeetingExists: false, lastNagAt: null, now: NOW }).shouldNag).toBe(true);
  });

  it("does not re-nag within 7 days of the previous nag", () => {
    const d = evaluateMeetingNag({ topics: matured, futureMeetingExists: false, lastNagAt: NOW - 3 * DAY, now: NOW });
    expect(d.shouldNag).toBe(false);
    expect(d.reason).toBe("nag_recently_sent");
  });

  it("re-nags once 7 days have passed", () => {
    expect(evaluateMeetingNag({ topics: matured, futureMeetingExists: false, lastNagAt: NOW - 8 * DAY, now: NOW }).shouldNag).toBe(true);
  });
});

describe("meetingNagText", () => {
  it("mentions counts without exposing topic contents", () => {
    const text = meetingNagText({ undiscussedCount: 2, activeCount: 3 });
    expect(text).toContain("2件");
    expect(text).toContain("経過観察中の議題が1件");
  });
});

describe("runMeetingNagCheck", () => {
  const testEnv = env as unknown as { DB: D1Database };

  async function seed(options: { topicApprovedAt?: number; lifecycle?: string; meetingDate?: string }) {
    const now = NOW;
    if (options.topicApprovedAt) {
      await testEnv.DB
        .prepare(
          "INSERT INTO share_topics (id, user_id, role, month_key, title, situation, feelings_or_impact, request, desired_outcome, status, lifecycle, content_hash, approval_token_hash, expires_at, approved_at, created_at, updated_at) VALUES ('topic_nag', 'user_wife', 'wife', '2026-12', 't', 's', 'f', 'r', 'd', 'approved', ?, 'h', 'ath', 0, ?, ?, ?)"
        )
        .bind(options.lifecycle ?? "undiscussed", options.topicApprovedAt, now, now)
        .run();
    }
    if (options.meetingDate) {
      await testEnv.DB
        .prepare("INSERT INTO meeting_schedules (id, month_key, meeting_date, note, decided_by_user_id, created_at, updated_at) VALUES ('ms_nag', '2027-01', ?, NULL, 'user_wife', ?, ?)")
        .bind(options.meetingDate, now, now)
        .run();
    }
  }

  function deps(pushResult: { sent: boolean }) {
    const calls: { pushed: string[]; audited: string[] } = { pushed: [], audited: [] };
    return {
      calls,
      push: async ({ text }: { kind: string; text: string }) => {
        calls.pushed.push(text);
        return pushResult;
      },
      audit: async (action: string) => {
        calls.audited.push(action);
      }
    };
  }

  beforeEach(async () => {
    await testEnv.DB.prepare("DELETE FROM share_topics").run();
    await testEnv.DB.prepare("DELETE FROM meeting_schedules").run();
    await testEnv.DB.prepare("DELETE FROM scheduler_state").run();
    await testEnv.DB.prepare("DELETE FROM users").run();
    await testEnv.DB.prepare("INSERT INTO users (id, role, display_name, created_at, updated_at) VALUES ('user_wife', 'wife', '妻', 1, 1)").run();
  });

  it("pushes a nag and records state when due", async () => {
    await seed({ topicApprovedAt: NOW - 20 * DAY });
    const d = deps({ sent: true });
    const result = await runMeetingNagCheck(testEnv, { ...d, now: NOW });
    expect(result.notified).toBe(true);
    expect(d.calls.pushed).toHaveLength(1);
    const state = await testEnv.DB.prepare("SELECT value FROM scheduler_state WHERE key = ?").bind(MEETING_NAG_STATE_KEY).first<{ value: string }>();
    expect(Number(state?.value)).toBe(NOW);
  });

  it("does not push when a future meeting exists", async () => {
    await seed({ topicApprovedAt: NOW - 20 * DAY, meetingDate: "2099-01-20" });
    const d = deps({ sent: true });
    const result = await runMeetingNagCheck(testEnv, { ...d, now: NOW });
    expect(result.notified).toBe(false);
    expect(d.calls.pushed).toHaveLength(0);
  });

  it("ignores past meeting dates when checking for future meetings", async () => {
    await seed({ topicApprovedAt: NOW - 20 * DAY, meetingDate: "2020-01-20" });
    const d = deps({ sent: true });
    const result = await runMeetingNagCheck(testEnv, { ...d, now: NOW });
    expect(result.shouldNag).toBe(true);
  });

  it("does not write state when the push fails", async () => {
    await seed({ topicApprovedAt: NOW - 20 * DAY });
    const d = deps({ sent: false });
    const result = await runMeetingNagCheck(testEnv, { ...d, now: NOW });
    expect(result.notified).toBe(false);
    const state = await testEnv.DB.prepare("SELECT value FROM scheduler_state WHERE key = ?").bind(MEETING_NAG_STATE_KEY).first();
    expect(state).toBeNull();
  });

  it("always audits the check outcome", async () => {
    const d = deps({ sent: true });
    await runMeetingNagCheck(testEnv, { ...d, now: NOW });
    expect(d.calls.audited).toEqual(["meeting_nag_check"]);
  });
});

describe("runMeetingReminderCheck", () => {
  const testEnv = env as unknown as { DB: D1Database };

  async function seedAll(options: { meetingDate?: string; note?: string; topicLifecycle?: string }) {
    await testEnv.DB.prepare("DELETE FROM share_topics").run();
    await testEnv.DB.prepare("DELETE FROM meeting_schedules").run();
    await testEnv.DB.prepare("DELETE FROM scheduler_state").run();
    await testEnv.DB.prepare("DELETE FROM users").run();
    await testEnv.DB.prepare("INSERT INTO users (id, role, display_name, created_at, updated_at) VALUES ('user_wife', 'wife', '妻', 1, 1)").run();
    if (options.meetingDate) {
      await testEnv.DB
        .prepare("INSERT INTO meeting_schedules (id, month_key, meeting_date, note, decided_by_user_id, created_at, updated_at) VALUES ('ms_r', '2027-01', ?, ?, 'user_wife', 1, 1)")
        .bind(options.meetingDate, options.note ?? null)
        .run();
    }
    if (options.topicLifecycle) {
      await testEnv.DB
        .prepare(
          "INSERT INTO share_topics (id, user_id, role, month_key, title, situation, feelings_or_impact, request, desired_outcome, status, lifecycle, content_hash, approval_token_hash, expires_at, approved_at, created_at, updated_at) VALUES ('topic_r', 'user_wife', 'wife', '2026-12', 't', 's', 'f', 'r', 'd', 'approved', ?, 'h', 'ath2', 0, ?, 1, 1)"
        )
        .bind(options.topicLifecycle, NOW - 20 * DAY)
        .run();
    }
  }

  function reminderDeps() {
    const calls = { pushed: [] as string[], enqueued: [] as string[], audited: [] as string[] };
    return {
      calls,
      push: async ({ text }: { kind: string; text: string }) => {
        calls.pushed.push(text);
        return { sent: true };
      },
      audit: async (action: string) => {
        calls.audited.push(action);
      },
      enqueueAgenda: async ({ month }: { month: string }) => {
        calls.enqueued.push(month);
        return { id: "job_x" };
      }
    };
  }

  // NOW is fixed; compute tomorrow in JST relative to it for deterministic seeds
  const tomorrowJst = new Date(NOW * 1000 + (9 + 24) * 60 * 60 * 1000).toISOString().slice(0, 10);

  it("sends a reminder and enqueues the agenda for the meeting month", async () => {
    const { runMeetingReminderCheck } = await import("../src/scheduler.js");
    await seedAll({ meetingDate: tomorrowJst, topicLifecycle: "undiscussed" });
    const d = reminderDeps();
    const result = await runMeetingReminderCheck(testEnv, { ...d, now: NOW });
    expect(result.reminded).toBe(true);
    expect(result.agendaJobId).toBe("job_x");
    expect(d.calls.enqueued).toEqual(["2027-01"]);
    expect(d.calls.pushed[0]).toContain("明日はミーティングの日");
    expect(d.calls.pushed[0]).toContain("1件");
  });

  it("does nothing when no meeting is scheduled for tomorrow", async () => {
    const { runMeetingReminderCheck } = await import("../src/scheduler.js");
    await seedAll({ meetingDate: "1999-01-01", topicLifecycle: "undiscussed" });
    const d = reminderDeps();
    const result = await runMeetingReminderCheck(testEnv, { ...d, now: NOW });
    expect(result.reminded).toBe(false);
    expect(result.reason).toBe("no_meeting_tomorrow");
    expect(d.calls.pushed).toHaveLength(0);
  });

  it("does not resend for the same meeting date", async () => {
    const { runMeetingReminderCheck } = await import("../src/scheduler.js");
    await seedAll({ meetingDate: tomorrowJst, topicLifecycle: "undiscussed" });
    await testEnv.DB.prepare("INSERT INTO scheduler_state (key, value, updated_at) VALUES ('meeting_reminder_sent_for', ?, ?)").bind(tomorrowJst, NOW).run();
    const d = reminderDeps();
    const result = await runMeetingReminderCheck(testEnv, { ...d, now: NOW });
    expect(result.reminded).toBe(false);
    expect(result.reason).toBe("already_sent_for_date");
  });

  it("sends again when the meeting was rescheduled to a new date", async () => {
    const { runMeetingReminderCheck } = await import("../src/scheduler.js");
    await seedAll({ meetingDate: tomorrowJst, topicLifecycle: "undiscussed" });
    await testEnv.DB.prepare("INSERT INTO scheduler_state (key, value, updated_at) VALUES ('meeting_reminder_sent_for', '2020-01-01', ?)").bind(NOW).run();
    const d = reminderDeps();
    const result = await runMeetingReminderCheck(testEnv, { ...d, now: NOW });
    expect(result.reminded).toBe(true);
  });

  it("skips the agenda enqueue when no active topics exist", async () => {
    const { runMeetingReminderCheck } = await import("../src/scheduler.js");
    await seedAll({ meetingDate: tomorrowJst });
    const d = reminderDeps();
    const result = await runMeetingReminderCheck(testEnv, { ...d, now: NOW });
    expect(result.reminded).toBe(true);
    expect(result.agendaJobId).toBeNull();
    expect(d.calls.enqueued).toHaveLength(0);
    expect(d.calls.pushed[0]).not.toContain("アジェンダを生成");
  });

  it("includes the note in the reminder text", async () => {
    const { meetingReminderText } = await import("../src/scheduler.js");
    const text = meetingReminderText({ dateKey: "2027-01-17", note: "20時から", activeCount: 2 });
    expect(text).toContain("1月17日 20時から");
    expect(text).toContain("2件");
  });

  it("does not write state when the push fails", async () => {
    const { runMeetingReminderCheck } = await import("../src/scheduler.js");
    await seedAll({ meetingDate: tomorrowJst, topicLifecycle: "undiscussed" });
    const d = reminderDeps();
    d.push = async () => ({ sent: false, reason: "line_push_failed" });
    const result = await runMeetingReminderCheck(testEnv, { ...d, now: NOW });
    expect(result.reminded).toBe(false);
    expect(result.reason).toBe("push_failed");
    const state = await testEnv.DB.prepare("SELECT value FROM scheduler_state WHERE key = 'meeting_reminder_sent_for'").first();
    expect(state).toBeNull();
  });
});
