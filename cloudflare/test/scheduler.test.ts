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
