import { beforeEach, describe, expect, it } from "vitest";
import { SELF, env } from "cloudflare:test";
import { sha256Hex } from "../src/crypto.js";
import { averageCycleLength, cycleWindows, meetingCandidates } from "../src/cycle.js";

const WIFE_TOKEN = "cyc_test_wife_token";
const HUSBAND_TOKEN = "cyc_test_husband_token";
const testEnv = env as unknown as { DB: D1Database };

function auth(token: string) {
  return { authorization: `Bearer ${token}`, "content-type": "application/json" };
}

async function json(response: Response) {
  return response.json() as Promise<any>;
}

async function seedUsers() {
  const now = Math.floor(Date.now() / 1000);
  await testEnv.DB.batch([
    testEnv.DB.prepare("INSERT OR IGNORE INTO users (id, role, display_name, created_at, updated_at) VALUES ('user_wife', 'wife', '妻', ?, ?)").bind(now, now),
    testEnv.DB.prepare("INSERT OR IGNORE INTO users (id, role, display_name, created_at, updated_at) VALUES ('user_husband', 'husband', '夫', ?, ?)").bind(now, now),
    testEnv.DB.prepare("INSERT OR IGNORE INTO connector_tokens (id, user_id, token_hash, label, created_at) VALUES ('token_wife', 'user_wife', ?, 'test wife', ?)").bind(await sha256Hex(WIFE_TOKEN), now),
    testEnv.DB.prepare("INSERT OR IGNORE INTO connector_tokens (id, user_id, token_hash, label, created_at) VALUES ('token_husband', 'user_husband', ?, 'test husband', ?)").bind(await sha256Hex(HUSBAND_TOKEN), now)
  ]);
}

beforeEach(async () => {
  await testEnv.DB.prepare("DELETE FROM cycle_records").run();
  await testEnv.DB.prepare("DELETE FROM connector_tokens").run();
  await testEnv.DB.prepare("DELETE FROM users").run();
  await seedUsers();
});

async function createRecord(token: string, body: unknown) {
  return SELF.fetch("https://test.example.com/v1/cycle-records", {
    method: "POST",
    headers: auth(token),
    body: JSON.stringify(body)
  });
}

describe("cycle computation", () => {
  it("averages only physiologically plausible gaps", () => {
    const records = [
      { startDate: "2026-09-01", endDate: null },
      { startDate: "2026-09-30", endDate: null },
      { startDate: "2026-10-29", endDate: null },
      // 62-day gap suggests a missed record and must be ignored
      { startDate: "2026-12-30", endDate: null }
    ];
    expect(averageCycleLength(records)).toBe(29);
  });

  it("returns null when no plausible gap exists", () => {
    expect(averageCycleLength([{ startDate: "2026-09-01", endDate: null }])).toBeNull();
    expect(averageCycleLength([])).toBeNull();
  });

  it("predicts period and pms windows forward from the last record", () => {
    const records = [
      { startDate: "2026-11-01", endDate: null },
      { startDate: "2026-11-29", endDate: null }
    ];
    const windows = cycleWindows(records, "2026-12");
    const period = windows.find((w) => w.kind === "period" && w.predicted);
    const pms = windows.find((w) => w.kind === "pms" && w.predicted);
    expect(period).toMatchObject({ start: "2026-12-27", end: "2026-12-31" });
    expect(pms).toMatchObject({ start: "2026-12-22", end: "2026-12-26" });
  });

  it("uses default 28-day cycle with no records and still yields candidates", () => {
    const result = meetingCandidates([], "2027-01", "2026-12-20");
    expect(result.reliability).toBe("insufficient_data");
    expect(result.candidates.length).toBeGreaterThan(20);
    expect(result.candidates).toContain("2027-01-10");
  });

  it("excludes window days and past days from candidates", () => {
    const records = [
      { startDate: "2026-11-01", endDate: null },
      { startDate: "2026-11-29", endDate: null }
    ];
    const result = meetingCandidates(records, "2026-12", "2026-12-01");
    expect(result.reliability).toBe("low");
    expect(result.candidates).not.toContain("2026-12-25");
    expect(result.candidates).toContain("2026-12-10");
    const past = meetingCandidates(records, "2026-12", "2026-12-15");
    expect(past.candidates.every((d) => d >= "2026-12-15")).toBe(true);
  });
});

describe("cycle-records API", () => {
  it("rejects unauthenticated requests", async () => {
    const res = await SELF.fetch("https://test.example.com/v1/cycle-records", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ start_date: "2026-12-05" })
    });
    expect(res.status).toBe(401);
  });

  it("creates, lists and deletes own records", async () => {
    const created = await createRecord(WIFE_TOKEN, { start_date: "2026-12-05", end_date: "2026-12-09" });
    expect(created.status).toBe(201);
    const body = await json(created);
    expect(body.record.start_date).toBe("2026-12-05");
    expect(body.record.end_date).toBe("2026-12-09");

    const list = await SELF.fetch("https://test.example.com/v1/cycle-records", { headers: auth(WIFE_TOKEN) });
    const listBody = await json(list);
    expect(listBody.records).toHaveLength(1);

    const del = await SELF.fetch(`https://test.example.com/v1/cycle-records/${body.record.id}`, {
      method: "DELETE",
      headers: auth(WIFE_TOKEN)
    });
    expect(del.status).toBe(200);
    const listAfter = await SELF.fetch("https://test.example.com/v1/cycle-records", { headers: auth(WIFE_TOKEN) });
    expect((await json(listAfter)).records).toHaveLength(0);
  });

  it("is idempotent on duplicate start_date", async () => {
    const first = await createRecord(WIFE_TOKEN, { start_date: "2026-12-05" });
    expect(first.status).toBe(201);
    const second = await createRecord(WIFE_TOKEN, { start_date: "2026-12-05" });
    expect(second.status).toBe(200);
    expect((await json(second)).idempotent_replay).toBe(true);
  });

  it("rejects end_date before start_date", async () => {
    const res = await createRecord(WIFE_TOKEN, { start_date: "2026-12-09", end_date: "2026-12-05" });
    expect(res.status).toBe(400);
  });

  it("never exposes one partner's records to the other", async () => {
    await createRecord(WIFE_TOKEN, { start_date: "2026-12-05" });

    const husbandList = await SELF.fetch("https://test.example.com/v1/cycle-records", { headers: auth(HUSBAND_TOKEN) });
    expect((await json(husbandList)).records).toHaveLength(0);

    const wifeList = await SELF.fetch("https://test.example.com/v1/cycle-records", { headers: auth(WIFE_TOKEN) });
    const wifeRecordId = (await json(wifeList)).records[0].id;
    const husbandDelete = await SELF.fetch(`https://test.example.com/v1/cycle-records/${wifeRecordId}`, {
      method: "DELETE",
      headers: auth(HUSBAND_TOKEN)
    });
    expect(husbandDelete.status).toBe(404);

    const stillThere = await SELF.fetch("https://test.example.com/v1/cycle-records", { headers: auth(WIFE_TOKEN) });
    expect((await json(stillThere)).records).toHaveLength(1);
  });
});

describe("cycle-candidates API", () => {
  it("requires a valid month parameter", async () => {
    const res = await SELF.fetch("https://test.example.com/v1/cycle-candidates", { headers: auth(WIFE_TOKEN) });
    expect(res.status).toBe(400);
    const bad = await SELF.fetch("https://test.example.com/v1/cycle-candidates?month=2026-13", { headers: auth(WIFE_TOKEN) });
    expect(bad.status).toBe(400);
  });

  it("returns candidates with muse instructions", async () => {
    await createRecord(WIFE_TOKEN, { start_date: "2026-11-01" });
    await createRecord(WIFE_TOKEN, { start_date: "2026-11-29" });
    const res = await SELF.fetch("https://test.example.com/v1/cycle-candidates?month=2027-02", { headers: auth(WIFE_TOKEN) });
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.candidates.length).toBeGreaterThan(10);
    expect(body.cycle_length_days).toBe(28);
    expect(typeof body.instruction_for_muse).toBe("string");
    expect(body.instruction_for_muse).toMatch(/never/i);
  });

  it("scopes candidates to the requesting user's own data", async () => {
    await createRecord(WIFE_TOKEN, { start_date: "2026-11-01" });
    await createRecord(WIFE_TOKEN, { start_date: "2026-11-29" });
    const husbandRes = await SELF.fetch("https://test.example.com/v1/cycle-candidates?month=2027-02", { headers: auth(HUSBAND_TOKEN) });
    const body = await json(husbandRes);
    expect(body.based_on_records).toBe(0);
    expect(body.reliability).toBe("insufficient_data");
  });
});
