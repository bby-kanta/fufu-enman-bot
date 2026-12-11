import { beforeEach, describe, expect, it } from "vitest";
import { SELF, env } from "cloudflare:test";
import { sha256Hex } from "../src/crypto.js";

const WIFE_TOKEN = "feb_test_wife_token";
const HUSBAND_TOKEN = "feb_test_husband_token";
const testEnv = env as unknown as { DB: D1Database; CENTRAL_API_KEY: string };
const CENTRAL_TOKEN = testEnv.CENTRAL_API_KEY;

const validTopic = {
  title: "家事分担について",
  situation: "最近、家事の負担に偏りを感じている",
  feelings_or_impact: "自分ばかり負担しているように感じて疲れている",
  request: "家事の分担について改めて相談したい",
  desired_outcome: "双方が納得できる家事分担を決めたい"
};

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

async function createTopic(token = WIFE_TOKEN, idempotencyKey = "idem-test-1", body: unknown = validTopic) {
  const headers: Record<string, string> = {
    ...auth(token),
    "content-type": "application/json"
  };
  if (idempotencyKey) headers["idempotency-key"] = idempotencyKey;
  return SELF.fetch("https://test.example.com/v1/share-topics", {
    method: "POST",
    headers,
    body: JSON.stringify(body)
  });
}

async function approve(approvalUrl: string, includeCheckbox = true) {
  const path = new URL(approvalUrl).pathname;
  const form = new URLSearchParams();
  form.set("action", "approve");
  const page = await SELF.fetch(`https://test.example.com${path}`);
  const html = await page.text();
  const hash = /name="content_hash" value="([a-f0-9]+)"/.exec(html)?.[1];
  expect(hash).toBeTruthy();
  form.set("content_hash", hash!);
  if (includeCheckbox) form.set("confirm_share", "yes");
  return SELF.fetch(`https://test.example.com${path}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: form.toString()
  });
}


async function insertActionItem(input: {
  id: string;
  assigneeRole: "wife" | "husband" | "both";
  topic?: string;
  decision?: string;
  status?: "open" | "done";
  dueDate?: string | null;
}) {
  const now = Math.floor(Date.now() / 1000);
  await testEnv.DB
    .prepare(
      `INSERT INTO action_items (
        id, month_key, topic, decision, assignee_role, due_date, check_next_month, status,
        dedupe_key, created_by, created_at, updated_at
      ) VALUES (?, '2026-05', ?, ?, ?, ?, 1, ?, ?, 'test', ?, ?)`
    )
    .bind(
      input.id,
      input.topic ?? `${input.id} topic`,
      input.decision ?? `${input.id} decision`,
      input.assigneeRole,
      input.dueDate ?? null,
      input.status ?? "open",
      `dedupe-${input.id}`,
      now,
      now
    )
    .run();
}

describe("share topic API", () => {
  beforeEach(async () => {
    await testEnv.DB.batch([
      testEnv.DB.prepare("DELETE FROM audit_logs"),
      testEnv.DB.prepare("DELETE FROM action_items"),
      testEnv.DB.prepare("DELETE FROM share_topics"),
      testEnv.DB.prepare("DELETE FROM connector_tokens"),
      testEnv.DB.prepare("DELETE FROM users")
    ]);
    await seedUsers();
  });

  it("serves connector discovery without exposing central endpoints", async () => {
    const openapiResponse = await SELF.fetch("https://test.example.com/openapi.json");
    expect(openapiResponse.status).toBe(200);
    const openapi = await json(openapiResponse);
    expect(Object.keys(openapi.paths)).toEqual([
      "/v1/whoami",
      "/v1/share-topics",
      "/v1/share-topics/{id}/revoke",
      "/v1/action-items",
      "/v1/action-items/{id}/complete"
    ]);

    const llms = await (await SELF.fetch("https://test.example.com/llms.txt")).text();
    expect(llms).toContain("does not share anything");
    expect(llms).toContain("Secure Credentials Store");
  });

  it("identifies each person from their bearer token rather than request user_id", async () => {
    const wife = await json(await SELF.fetch("https://test.example.com/v1/whoami", { headers: auth(WIFE_TOKEN) }));
    const husband = await json(await SELF.fetch("https://test.example.com/v1/whoami", { headers: auth(HUSBAND_TOKEN) }));
    expect(wife.role).toBe("wife");
    expect(husband.role).toBe("husband");
    expect(wife.privacy.can_read_partner_topics).toBe(false);

    const invalid = await SELF.fetch("https://test.example.com/v1/whoami", { headers: auth("wrong") });
    expect(invalid.status).toBe(401);
  });

  it("keeps a created topic pending and invisible to the shared couple bot until browser approval", async () => {
    const created = await createTopic();
    expect(created.status).toBe(201);
    const createdBody = await json(created);
    expect(createdBody.shared).toBe(false);
    expect(createdBody.topic.status).toBe("pending");
    expect(createdBody.approval_url).toContain("/approve/approval_");

    const centralBefore = await json(await SELF.fetch("https://test.example.com/v1/central/shared-topics", { headers: auth(CENTRAL_TOKEN) }));
    expect(centralBefore.topics).toHaveLength(0);

    const approved = await approve(createdBody.approval_url);
    expect(approved.status).toBe(200);
    expect(await approved.text()).toContain("共有が完了しました");

    const centralAfter = await json(await SELF.fetch("https://test.example.com/v1/central/shared-topics", { headers: auth(CENTRAL_TOKEN) }));
    expect(centralAfter.topics).toHaveLength(1);
    expect(centralAfter.topics[0].title).toBe(validTopic.title);
    expect(centralAfter.topics[0].proposer_role).toBe("wife");
  });

  it("does not treat the approval POST as valid unless the explicit checkbox is present", async () => {
    const createdBody = await json(await createTopic());
    const response = await approve(createdBody.approval_url, false);
    expect(response.status).toBe(400);

    const central = await json(await SELF.fetch("https://test.example.com/v1/central/shared-topics", { headers: auth(CENTRAL_TOKEN) }));
    expect(central.topics).toHaveLength(0);
  });

  it("isolates topics by owner and returns 404 for cross-partner revoke", async () => {
    const wifeCreated = await json(await createTopic(WIFE_TOKEN, "idem-wife"));
    const wifeList = await json(await SELF.fetch("https://test.example.com/v1/share-topics", { headers: auth(WIFE_TOKEN) }));
    const husbandList = await json(await SELF.fetch("https://test.example.com/v1/share-topics", { headers: auth(HUSBAND_TOKEN) }));
    expect(wifeList.topics).toHaveLength(1);
    expect(husbandList.topics).toHaveLength(0);

    const crossRevoke = await SELF.fetch(`https://test.example.com/v1/share-topics/${wifeCreated.topic.id}/revoke`, {
      method: "POST",
      headers: auth(HUSBAND_TOKEN)
    });
    expect(crossRevoke.status).toBe(404);
  });

  it("withdraws an approved topic so the shared couple bot can no longer read it", async () => {
    const createdBody = await json(await createTopic());
    await approve(createdBody.approval_url);

    const revoke = await SELF.fetch(`https://test.example.com/v1/share-topics/${createdBody.topic.id}/revoke`, {
      method: "POST",
      headers: auth(WIFE_TOKEN)
    });
    expect(revoke.status).toBe(200);
    expect((await json(revoke)).topic.status).toBe("withdrawn");

    const central = await json(await SELF.fetch("https://test.example.com/v1/central/shared-topics", { headers: auth(CENTRAL_TOKEN) }));
    expect(central.topics).toHaveLength(0);
  });

  it("prevents duplicate registration with Idempotency-Key and detects key reuse with different content", async () => {
    const first = await createTopic(WIFE_TOKEN, "idem-same");
    expect(first.status).toBe(201);
    const replay = await createTopic(WIFE_TOKEN, "idem-same");
    expect(replay.status).toBe(200);
    expect((await json(replay)).idempotent_replay).toBe(true);

    const count = await testEnv.DB.prepare("SELECT COUNT(*) AS count FROM share_topics").first<{ count: number }>();
    expect(count?.count).toBe(1);

    const different = await createTopic(WIFE_TOKEN, "idem-same", { ...validTopic, title: "別の内容" });
    expect(different.status).toBe(409);
  });

  it("rejects unexpected fields such as privacy_confirmation", async () => {
    const response = await createTopic(WIFE_TOKEN, "idem-extra", {
      ...validTopic,
      privacy_confirmation: true
    });
    expect(response.status).toBe(400);
  });

  it("does not allow a personal token to read shared couple topics", async () => {
    const response = await SELF.fetch("https://test.example.com/v1/central/shared-topics", { headers: auth(WIFE_TOKEN) });
    expect(response.status).toBe(401);
  });

  it("cancels a pending topic from the approval page and never shares it", async () => {
    const createdBody = await json(await createTopic());
    const path = new URL(createdBody.approval_url).pathname;
    const page = await SELF.fetch(`https://test.example.com${path}`);
    const html = await page.text();
    const hash = /name="content_hash" value="([a-f0-9]+)"/.exec(html)?.[1];
    const form = new URLSearchParams({ action: "cancel", content_hash: hash! });
    const response = await SELF.fetch(`https://test.example.com${path}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: form.toString()
    });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("共有は取り消されました");

    const central = await json(await SELF.fetch("https://test.example.com/v1/central/shared-topics", { headers: auth(CENTRAL_TOKEN) }));
    expect(central.topics).toHaveLength(0);
  });

  it("writes audit logs for privacy-relevant operations", async () => {
    const createdBody = await json(await createTopic());
    await approve(createdBody.approval_url);
    await SELF.fetch("https://test.example.com/v1/central/shared-topics", { headers: auth(CENTRAL_TOKEN) });

    const rows = await testEnv.DB.prepare("SELECT action FROM audit_logs ORDER BY created_at, action").all<{ action: string }>();
    const actions = (rows.results ?? []).map((row) => row.action);
    expect(actions).toContain("share_topic_pending_created");
    expect(actions).toContain("share_topic_approved");
    expect(actions).toContain("central_shared_topics_listed");
  });

  it("lists only my open action items by default and all shared items only when requested", async () => {
    await insertActionItem({ id: "action_wife", assigneeRole: "wife", dueDate: "2026-05-20" });
    await insertActionItem({ id: "action_husband", assigneeRole: "husband", dueDate: "2026-05-21" });
    await insertActionItem({ id: "action_both", assigneeRole: "both", dueDate: "2026-05-22" });

    const mine = await json(await SELF.fetch("https://test.example.com/v1/action-items", { headers: auth(WIFE_TOKEN) }));
    expect(mine.action_items.map((item: any) => item.id)).toEqual(["action_wife", "action_both"]);
    expect(mine.action_items.map((item: any) => item.id)).not.toContain("action_husband");

    const all = await json(
      await SELF.fetch("https://test.example.com/v1/action-items?scope=all", { headers: auth(WIFE_TOKEN) })
    );
    expect(all.action_items.map((item: any) => item.id)).toEqual(["action_wife", "action_husband", "action_both"]);
  });

  it("completes only own or shared action items and makes repeat completion idempotent", async () => {
    await insertActionItem({ id: "action_wife", assigneeRole: "wife" });
    await insertActionItem({ id: "action_husband", assigneeRole: "husband" });
    await insertActionItem({ id: "action_both", assigneeRole: "both" });

    const partnerComplete = await SELF.fetch("https://test.example.com/v1/action-items/action_husband/complete", {
      method: "POST",
      headers: auth(WIFE_TOKEN)
    });
    expect(partnerComplete.status).toBe(403);

    const ownComplete = await SELF.fetch("https://test.example.com/v1/action-items/action_wife/complete", {
      method: "POST",
      headers: auth(WIFE_TOKEN)
    });
    expect(ownComplete.status).toBe(200);
    const ownBody = await json(ownComplete);
    expect(ownBody.already_completed).toBe(false);
    expect(ownBody.action_item.status).toBe("done");
    expect(ownBody.action_item.completed_at).toBeTruthy();

    const repeatComplete = await SELF.fetch("https://test.example.com/v1/action-items/action_wife/complete", {
      method: "POST",
      headers: auth(WIFE_TOKEN)
    });
    expect(repeatComplete.status).toBe(200);
    expect((await json(repeatComplete)).already_completed).toBe(true);

    const bothComplete = await SELF.fetch("https://test.example.com/v1/action-items/action_both/complete", {
      method: "POST",
      headers: auth(HUSBAND_TOKEN)
    });
    expect(bothComplete.status).toBe(200);

    const openItems = await json(await SELF.fetch("https://test.example.com/v1/action-items", { headers: auth(WIFE_TOKEN) }));
    expect(openItems.action_items).toHaveLength(0);
  });

  it("returns 503 for central Dify calls until DIFY_API_KEY is configured", async () => {
    const response = await SELF.fetch("https://test.example.com/v1/central/dify/chat", {
      method: "POST",
      headers: { ...auth(CENTRAL_TOKEN), "content-type": "application/json" },
      body: JSON.stringify({
        task: "agenda",
        month: "2026-05",
        query: "今月のアジェンダを作ってください"
      })
    });
    expect(response.status).toBe(503);
    expect((await json(response)).detail).toContain("Dify API key");

    const personal = await SELF.fetch("https://test.example.com/v1/central/dify/chat", {
      method: "POST",
      headers: { ...auth(WIFE_TOKEN), "content-type": "application/json" },
      body: JSON.stringify({ task: "agenda", query: "test" })
    });
    expect(personal.status).toBe(401);
  });

});
