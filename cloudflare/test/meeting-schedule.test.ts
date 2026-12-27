import { beforeEach, describe, expect, it } from "vitest";
import { SELF, env } from "cloudflare:test";
import { sha256Hex } from "../src/crypto.js";
import { computeLineSignature, extractLineCommandEvents, whenReplyText } from "../src/line.js";
import { nextMonthKey } from "../src/time.js";

const WIFE_TOKEN = "feb_test_wife_token";
const HUSBAND_TOKEN = "feb_test_husband_token";
const testEnv = env as unknown as { DB: D1Database; CENTRAL_API_KEY: string; LINE_CHANNEL_SECRET: string };

function auth(token: string) {
  return { authorization: `Bearer ${token}` };
}

async function json(response: Response) {
  return response.json() as Promise<any>;
}

async function seedUsers() {
  const now = Math.floor(Date.now() / 1000);
  await testEnv.DB.batch([
    testEnv.DB.prepare("INSERT INTO users (id, role, display_name, created_at, updated_at) VALUES ('user_wife', 'wife', '妻', ?, ?)").bind(now, now),
    testEnv.DB.prepare("INSERT INTO users (id, role, display_name, created_at, updated_at) VALUES ('user_husband', 'husband', '夫', ?, ?)").bind(now, now),
    testEnv.DB.prepare("INSERT INTO connector_tokens (id, user_id, token_hash, label, created_at) VALUES ('token_wife', 'user_wife', ?, 'test wife', ?)").bind(await sha256Hex(WIFE_TOKEN), now),
    testEnv.DB.prepare("INSERT INTO connector_tokens (id, user_id, token_hash, label, created_at) VALUES ('token_husband', 'user_husband', ?, 'test husband', ?)").bind(await sha256Hex(HUSBAND_TOKEN), now)
  ]);
}

async function activateGroup(targetId = "Cschedgroup") {
  const now = Math.floor(Date.now() / 1000);
  await testEnv.DB
    .prepare("INSERT INTO line_targets (id, target_type, target_id, active, first_seen_at, last_seen_at, created_at, updated_at) VALUES ('linetarget_sched', 'group', ?, 1, ?, ?, ?, ?)")
    .bind(targetId, now, now, now, now)
    .run();
}

async function postWebhook(payload: unknown) {
  const body = JSON.stringify(payload);
  const signature = await computeLineSignature(testEnv.LINE_CHANNEL_SECRET, body);
  return SELF.fetch("https://test.example.com/line/webhook", {
    method: "POST",
    headers: { "content-type": "application/json", "x-line-signature": signature },
    body
  });
}

function whenEvent(id: string, targetId = "Cschedgroup") {
  return {
    type: "message",
    webhookEventId: id,
    source: { type: "group", groupId: targetId },
    message: { type: "text", text: "/when" }
  };
}

beforeEach(async () => {
  await testEnv.DB.batch([
    testEnv.DB.prepare("DELETE FROM meeting_schedules"),
    testEnv.DB.prepare("DELETE FROM line_command_events"),
    testEnv.DB.prepare("DELETE FROM line_targets"),
    testEnv.DB.prepare("DELETE FROM connector_tokens"),
    testEnv.DB.prepare("DELETE FROM users")
  ]);
  await seedUsers();
});

describe("meeting schedule API", () => {
  it("creates, reads, updates, and treats same-value writes as no-ops", async () => {
    const created = await SELF.fetch("https://test.example.com/v1/meeting-schedule", {
      method: "PUT",
      headers: { ...auth(WIFE_TOKEN), "content-type": "application/json" },
      body: JSON.stringify({ month: "2026-01", date: "2026-01-17", note: "20時から" })
    });
    expect(created.status).toBe(201);
    const createdBody = await json(created);
    expect(createdBody.changed).toBe(true);
    expect(createdBody.schedule.date).toBe("2026-01-17");
    expect(createdBody.schedule.note).toBe("20時から");

    const read = await json(await SELF.fetch("https://test.example.com/v1/meeting-schedule?month=2026-01", { headers: auth(HUSBAND_TOKEN) }));
    expect(read.schedule.date).toBe("2026-01-17");

    const replay = await SELF.fetch("https://test.example.com/v1/meeting-schedule", {
      method: "PUT",
      headers: { ...auth(WIFE_TOKEN), "content-type": "application/json" },
      body: JSON.stringify({ month: "2026-01", date: "2026-01-17", note: "20時から" })
    });
    expect((await json(replay)).changed).toBe(false);

    const updated = await SELF.fetch("https://test.example.com/v1/meeting-schedule", {
      method: "PUT",
      headers: { ...auth(HUSBAND_TOKEN), "content-type": "application/json" },
      body: JSON.stringify({ month: "2026-01", date: "2026-01-24" })
    });
    expect(updated.status).toBe(200);
    const updatedBody = await json(updated);
    expect(updatedBody.changed).toBe(true);
    expect(updatedBody.schedule.date).toBe("2026-01-24");
    expect(updatedBody.schedule.note).toBeNull();

    const count = await testEnv.DB.prepare("SELECT COUNT(*) AS n FROM meeting_schedules WHERE month_key = '2026-01'").first<{ n: number }>();
    expect(count?.n).toBe(1);
  });

  it("returns null schedule for undecided months and rejects invalid input", async () => {
    const empty = await json(await SELF.fetch("https://test.example.com/v1/meeting-schedule?month=2026-03", { headers: auth(WIFE_TOKEN) }));
    expect(empty.schedule).toBeNull();

    const badMonth = await SELF.fetch("https://test.example.com/v1/meeting-schedule?month=January", { headers: auth(WIFE_TOKEN) });
    expect(badMonth.status).toBe(400);

    const badDate = await SELF.fetch("https://test.example.com/v1/meeting-schedule", {
      method: "PUT",
      headers: { ...auth(WIFE_TOKEN), "content-type": "application/json" },
      body: JSON.stringify({ month: "2026-01", date: "17日" })
    });
    expect(badDate.status).toBe(400);

    const unauthenticated = await SELF.fetch("https://test.example.com/v1/meeting-schedule?month=2026-01", { headers: auth("wrong") });
    expect(unauthenticated.status).toBe(401);
  });

  it("does not expose who decided the date", async () => {
    await SELF.fetch("https://test.example.com/v1/meeting-schedule", {
      method: "PUT",
      headers: { ...auth(WIFE_TOKEN), "content-type": "application/json" },
      body: JSON.stringify({ month: "2026-01", date: "2026-01-17" })
    });
    const read = await json(await SELF.fetch("https://test.example.com/v1/meeting-schedule?month=2026-01", { headers: auth(HUSBAND_TOKEN) }));
    expect(JSON.stringify(read.schedule)).not.toContain("user_wife");
    expect(read.schedule).not.toHaveProperty("decided_by_user_id");
  });
});

describe("/when command", () => {
  it("recognizes exact /when forms and rejects lookalikes", () => {
    const eventFor = (text: string, id: string) => ({
      type: "message",
      webhookEventId: id,
      source: { type: "group", groupId: "Cgroup" },
      message: { type: "text", text }
    });
    const commands = extractLineCommandEvents([
      eventFor("/when", "yes-1"),
      eventFor(" ／when ", "yes-2"),
      eventFor("/when@夫婦円満Bot", "yes-3"),
      eventFor("/whenever", "no-1"),
      eventFor("いつ /when", "no-2"),
      eventFor("/agenda", "agenda-1")
    ]);
    expect(commands.filter((c) => c.kind === "when").map((c) => c.webhookEventId)).toEqual(["yes-1", "yes-2", "yes-3"]);
    expect(commands.filter((c) => c.kind === "agenda")).toHaveLength(1);
  });

  it("composes replies that pick the nearest upcoming date only", () => {
    expect(whenReplyText([], "2026-01-10")).toContain("まだ決まっていません");
    const futureOnly = whenReplyText([{ meeting_date: "2026-01-17", note: null }], "2026-01-10");
    expect(futureOnly).toContain("1月17日");
    const pastFiltered = whenReplyText([{ meeting_date: "2026-01-05", note: null }], "2026-01-10");
    expect(pastFiltered).toContain("まだ決まっていません");
    const nextMonth = whenReplyText(
      [
        { meeting_date: "2026-01-05", note: null },
        { meeting_date: "2026-02-07", note: "20時から" }
      ],
      "2026-01-10"
    );
    expect(nextMonth).toContain("2月7日");
    expect(nextMonth).toContain("メモ: 20時から");
    const sameDay = whenReplyText([{ meeting_date: "2026-01-10", note: null }], "2026-01-10");
    expect(sameDay).toContain("1月10日");
  });

  it("increments month keys across year boundaries", () => {
    expect(nextMonthKey("2026-01")).toBe("2026-02");
    expect(nextMonthKey("2025-12")).toBe("2026-01");
  });

  it("accepts a signed /when webhook without duplicate processing", async () => {
    await activateGroup();
    await SELF.fetch("https://test.example.com/v1/meeting-schedule", {
      method: "PUT",
      headers: { ...auth(WIFE_TOKEN), "content-type": "application/json" },
      body: JSON.stringify({ month: "2099-01", date: "2099-01-17" })
    });

    const first = await json(await postWebhook({ destination: "Ubot", events: [whenEvent("when-evt-1")] }));
    expect(first.ok).toBe(true);

    const repeat = await json(await postWebhook({ destination: "Ubot", events: [whenEvent("when-evt-1")] }));
    expect(repeat.ok).toBe(true);

    const dedupeCount = await testEnv.DB.prepare("SELECT COUNT(*) AS n FROM line_command_events WHERE command = 'when'").first<{ n: number }>();
    expect(dedupeCount?.n).toBe(1);
  });
});
