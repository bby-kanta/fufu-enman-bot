import { beforeEach, describe, expect, it } from "vitest";
import { SELF, env } from "cloudflare:test";
import { sha256Hex } from "../src/crypto.js";

const WIFE_TOKEN = "feb_test_wife_token";
const HUSBAND_TOKEN = "feb_test_husband_token";
const testEnv = env as unknown as { DB: D1Database; CENTRAL_API_KEY: string };

function auth(token: string) {
  return { authorization: `Bearer ${token}` };
}

async function json(response: Response) {
  return response.json() as Promise<any>;
}

const validTopic = {
  title: "家事分担について",
  situation: "負担に偏りがある",
  feelings_or_impact: "疲れている",
  request: "分担を相談したい",
  desired_outcome: "納得できる分担"
};

async function seedUsers() {
  const now = Math.floor(Date.now() / 1000);
  await testEnv.DB.batch([
    testEnv.DB.prepare("INSERT INTO users (id, role, display_name, created_at, updated_at) VALUES ('user_wife', 'wife', '妻', ?, ?)").bind(now, now),
    testEnv.DB.prepare("INSERT INTO users (id, role, display_name, created_at, updated_at) VALUES ('user_husband', 'husband', '夫', ?, ?)").bind(now, now),
    testEnv.DB.prepare("INSERT INTO connector_tokens (id, user_id, token_hash, label, created_at) VALUES ('token_wife', 'user_wife', ?, 'test wife', ?)").bind(await sha256Hex(WIFE_TOKEN), now),
    testEnv.DB.prepare("INSERT INTO connector_tokens (id, user_id, token_hash, label, created_at) VALUES ('token_husband', 'user_husband', ?, 'test husband', ?)").bind(await sha256Hex(HUSBAND_TOKEN), now)
  ]);
}

async function createApprovedTopic(token: string, idem: string): Promise<string> {
  const res = await SELF.fetch("https://test.example.com/v1/share-topics", {
    method: "POST",
    headers: { ...auth(token), "content-type": "application/json", "idempotency-key": idem },
    body: JSON.stringify(validTopic)
  });
  const created = await json(res);
  const path = new URL(created.approval_url).pathname;
  const page = await SELF.fetch(`https://test.example.com${path}`);
  const html = await page.text();
  const hash = /name="content_hash" value="([a-f0-9]+)"/.exec(html)?.[1];
  const form = new URLSearchParams();
  form.set("action", "approve");
  form.set("content_hash", hash!);
  form.set("confirm_share", "yes");
  await SELF.fetch(`https://test.example.com${path}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: form.toString()
  });
  return created.topic.id;
}

async function setLifecycle(token: string, topicId: string, lifecycle: string) {
  return SELF.fetch(`https://test.example.com/v1/share-topics/${topicId}/lifecycle`, {
    method: "PUT",
    headers: { ...auth(token), "content-type": "application/json" },
    body: JSON.stringify({ lifecycle })
  });
}

async function addProgress(token: string, topicId: string, conclusion: string, date?: string) {
  return SELF.fetch(`https://test.example.com/v1/share-topics/${topicId}/progress`, {
    method: "POST",
    headers: { ...auth(token), "content-type": "application/json" },
    body: JSON.stringify(date ? { date, conclusion } : { conclusion })
  });
}

async function addActionItem(token: string, topicId: string, decision: string, assignee: string) {
  return SELF.fetch(`https://test.example.com/v1/share-topics/${topicId}/action-items`, {
    method: "POST",
    headers: { ...auth(token), "content-type": "application/json" },
    body: JSON.stringify({ decision, assignee_role: assignee })
  });
}

beforeEach(async () => {
  await testEnv.DB.batch([
    testEnv.DB.prepare("DELETE FROM topic_progress"),
    testEnv.DB.prepare("DELETE FROM action_items"),
    testEnv.DB.prepare("DELETE FROM share_topics"),
    testEnv.DB.prepare("DELETE FROM connector_tokens"),
    testEnv.DB.prepare("DELETE FROM users")
  ]);
  await seedUsers();
});

describe("topic lifecycle", () => {
  it("transitions lifecycle and is idempotent for same-value writes", async () => {
    const topicId = await createApprovedTopic(WIFE_TOKEN, "lc-idem-1");

    const first = await json(await setLifecycle(WIFE_TOKEN, topicId, "monitoring"));
    expect(first.changed).toBe(true);
    expect(first.lifecycle).toBe("monitoring");

    const same = await json(await setLifecycle(WIFE_TOKEN, topicId, "monitoring"));
    expect(same.changed).toBe(false);

    const byPartner = await json(await setLifecycle(HUSBAND_TOKEN, topicId, "done"));
    expect(byPartner.changed).toBe(true);
  });

  it("warns when completing with open action items but does not block", async () => {
    const topicId = await createApprovedTopic(WIFE_TOKEN, "lc-warn-1");
    await addActionItem(WIFE_TOKEN, topicId, "ゴミ出し曜日を決める", "wife");

    const result = await json(await setLifecycle(HUSBAND_TOKEN, topicId, "done"));
    expect(result.changed).toBe(true);
    expect(result.open_action_items).toBe(1);
    expect(result.warning).toContain("1 open action item");

    const items = await json(await SELF.fetch("https://test.example.com/v1/action-items", { headers: auth(WIFE_TOKEN) }));
    expect(items.action_items).toHaveLength(1);
  });

  it("excludes done and dropped topics from the active shared pool", async () => {
    const activeId = await createApprovedTopic(WIFE_TOKEN, "lc-pool-1");
    const doneId = await createApprovedTopic(HUSBAND_TOKEN, "lc-pool-2");
    await setLifecycle(WIFE_TOKEN, doneId, "done");

    const shared = await json(await SELF.fetch("https://test.example.com/v1/shared-topics", { headers: auth(WIFE_TOKEN) }));
    const ids = shared.topics.map((t: any) => t.id);
    expect(ids).toContain(activeId);
    expect(ids).not.toContain(doneId);

    const dropped = await setLifecycle(HUSBAND_TOKEN, activeId, "dropped");
    expect(dropped.status).toBe(200);
    const sharedAfter = await json(await SELF.fetch("https://test.example.com/v1/shared-topics", { headers: auth(WIFE_TOKEN) }));
    expect(sharedAfter.topics.map((t: any) => t.id)).not.toContain(activeId);
  });

  it("rejects lifecycle updates on pending topics and hides them from the partner", async () => {
    const res = await SELF.fetch("https://test.example.com/v1/share-topics", {
      method: "POST",
      headers: { ...auth(WIFE_TOKEN), "content-type": "application/json", "idempotency-key": "lc-pending-1" },
      body: JSON.stringify(validTopic)
    });
    const created = await json(res);
    const topicId = created.topic.id;

    const own = await setLifecycle(WIFE_TOKEN, topicId, "monitoring");
    expect(own.status).toBe(409);
    const partner = await setLifecycle(HUSBAND_TOKEN, topicId, "monitoring");
    expect(partner.status).toBe(404);
  });

  it("rejects invalid lifecycle values", async () => {
    const topicId = await createApprovedTopic(WIFE_TOKEN, "lc-invalid-1");
    const res = await setLifecycle(WIFE_TOKEN, topicId, "finished");
    expect(res.status).toBe(400);
  });
});

describe("topic progress", () => {
  it("records conclusions and upserts per date", async () => {
    const topicId = await createApprovedTopic(WIFE_TOKEN, "prog-1");

    const first = await addProgress(WIFE_TOKEN, topicId, "洗濯は夫担当で合意", "2026-01-15");
    expect(first.status).toBe(201);
    expect((await json(first)).created).toBe(true);

    const corrected = await addProgress(HUSBAND_TOKEN, topicId, "洗濯は夫、食器は妻で合意", "2026-01-15");
    expect((await json(corrected)).created).toBe(false);

    const otherDay = await addProgress(WIFE_TOKEN, topicId, "1ヶ月試してみる", "2026-02-15");
    expect(otherDay.status).toBe(201);

    const shared = await json(await SELF.fetch("https://test.example.com/v1/shared-topics", { headers: auth(HUSBAND_TOKEN) }));
    const topic = shared.topics.find((t: any) => t.id === topicId);
    expect(topic.progress).toHaveLength(2);
    expect(topic.progress[0].conclusion).toBe("洗濯は夫、食器は妻で合意");
    expect(topic.progress[0].author_role).toBe("husband");
    expect(JSON.stringify(topic.progress)).not.toContain("user_wife");
  });

  it("defaults the date to today when omitted", async () => {
    const topicId = await createApprovedTopic(WIFE_TOKEN, "prog-2");
    const res = await json(await addProgress(WIFE_TOKEN, topicId, "今日の結論"));
    const today = new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
    expect(res.progress.date).toBe(today);
  });
});

describe("topic action items", () => {
  it("creates linked items, dedupes identical ones, and embeds them in topic reads", async () => {
    const topicId = await createApprovedTopic(WIFE_TOKEN, "ai-1");

    const created = await addActionItem(WIFE_TOKEN, topicId, "買い物リストを共有する", "both");
    expect(created.status).toBe(201);
    const item = (await json(created)).action_item;
    expect(item.topic_id).toBe(topicId);
    expect(item.status).toBe("open");

    const replay = await json(await addActionItem(WIFE_TOKEN, topicId, "買い物リストを共有する", "both"));
    expect(replay.idempotent_replay).toBe(true);

    const shared = await json(await SELF.fetch("https://test.example.com/v1/shared-topics", { headers: auth(HUSBAND_TOKEN) }));
    const topic = shared.topics.find((t: any) => t.id === topicId);
    expect(topic.action_items).toHaveLength(1);
    expect(topic.action_items[0].assignee_role).toBe("both");

    const complete = await SELF.fetch(`https://test.example.com/v1/action-items/${item.id}/complete`, {
      method: "POST",
      headers: auth(HUSBAND_TOKEN)
    });
    expect(complete.status).toBe(200);
  });

  it("caps generation payload: open TODOs only and latest 3 progress entries", async () => {
    const topicId = await createApprovedTopic(WIFE_TOKEN, "cap-1");
    for (const [month, day] of [[1, 5], [1, 12], [1, 19], [1, 26]]) {
      const date = `2026-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      await testEnv.DB.prepare("INSERT INTO topic_progress (id, topic_id, progress_date, conclusion, author_user_id, created_at, updated_at) VALUES (?, ?, ?, ?, 'user_wife', 1, 1)")
        .bind(`prog_${date}`, topicId, date, `結論${date}`)
        .run();
    }
    const openItem = await json(await addActionItem(WIFE_TOKEN, topicId, "openなTODO", "wife"));
    const doneItem = await json(await addActionItem(WIFE_TOKEN, topicId, "doneなTODO", "wife"));
    await SELF.fetch(`https://test.example.com/v1/action-items/${doneItem.action_item.id}/complete`, {
      method: "POST",
      headers: auth(WIFE_TOKEN)
    });

    const central = await json(
      await SELF.fetch("https://test.example.com/v1/central/shared-topics", { headers: auth(testEnv.CENTRAL_API_KEY) })
    );
    const topic = central.topics.find((t: any) => t.id === topicId);
    expect(topic.progress).toHaveLength(3);
    expect(topic.progress[0].date).toBe("2026-01-12");
    expect(topic.action_items).toHaveLength(1);
    expect(topic.action_items[0].decision).toBe("openなTODO");

    const museRead = await json(await SELF.fetch("https://test.example.com/v1/shared-topics", { headers: auth(WIFE_TOKEN) }));
    const museTopic = museRead.topics.find((t: any) => t.id === topicId);
    expect(museTopic.progress).toHaveLength(4);
    expect(museTopic.action_items).toHaveLength(2);
  });

  it("central read for agenda generation carries lifecycle, progress and action items", async () => {
    const topicId = await createApprovedTopic(WIFE_TOKEN, "ai-central-1");
    await setLifecycle(WIFE_TOKEN, topicId, "monitoring");
    await addProgress(WIFE_TOKEN, topicId, "方針合意", "2026-01-15");
    await addActionItem(HUSBAND_TOKEN, topicId, "実行する", "husband");

    const central = await json(
      await SELF.fetch("https://test.example.com/v1/central/shared-topics", { headers: auth(testEnv.CENTRAL_API_KEY) })
    );
    const topic = central.topics.find((t: any) => t.id === topicId);
    expect(topic.lifecycle).toBe("monitoring");
    expect(topic.progress).toHaveLength(1);
    expect(topic.action_items).toHaveLength(1);
  });
});
