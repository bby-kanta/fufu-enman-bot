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
  title: "旅行先どうする",
  situation: "そろそろ旅行に行きたい",
  feelings_or_impact: "リフレッシュしたい",
  request: "行き先を一緒に決めたい",
  desired_outcome: "双方が行きたい場所が決まる"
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

async function createTopic(token: string, idem: string) {
  const res = await SELF.fetch("https://test.example.com/v1/share-topics", {
    method: "POST",
    headers: { ...auth(token), "content-type": "application/json", "idempotency-key": idem },
    body: JSON.stringify(validTopic)
  });
  return json(res);
}

async function approveTopic(approvalUrl: string) {
  const path = new URL(approvalUrl).pathname;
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
}

async function suggest(token: string, topicId: string, body = "沖縄案: 3月なら直行便がある") {
  return SELF.fetch(`https://test.example.com/v1/share-topics/${topicId}/suggestions`, {
    method: "POST",
    headers: { ...auth(token), "content-type": "application/json" },
    body: JSON.stringify({ body })
  });
}

beforeEach(async () => {
  await testEnv.DB.batch([
    testEnv.DB.prepare("DELETE FROM topic_suggestions"),
    testEnv.DB.prepare("DELETE FROM share_topics"),
    testEnv.DB.prepare("DELETE FROM connector_tokens"),
    testEnv.DB.prepare("DELETE FROM users")
  ]);
  await seedUsers();
});

describe("topic suggestions", () => {
  it("allows suggestions on own pending and approved topics", async () => {
    const created = await createTopic(WIFE_TOKEN, "idem-own-1");
    const topicId = created.topic.id;

    const onPending = await suggest(WIFE_TOKEN, topicId);
    expect(onPending.status).toBe(201);
    expect((await json(onPending)).shared).toBe(false);

    await approveTopic(created.approval_url);
    const onApproved = await suggest(WIFE_TOKEN, topicId, "北海道案もあり");
    expect(onApproved.status).toBe(201);
    expect((await json(onApproved)).shared).toBe(true);

    const mine = await json(await SELF.fetch("https://test.example.com/v1/share-topics", { headers: auth(WIFE_TOKEN) }));
    expect(mine.topics[0].suggestions).toHaveLength(2);
    expect(mine.topics[0].suggestions[0].author_role).toBe("wife");
  });

  it("lets the partner suggest on approved topics but hides pending ones entirely", async () => {
    const created = await createTopic(WIFE_TOKEN, "idem-partner-1");
    const topicId = created.topic.id;

    const beforeApproval = await suggest(HUSBAND_TOKEN, topicId);
    expect(beforeApproval.status).toBe(404);

    await approveTopic(created.approval_url);
    const afterApproval = await suggest(HUSBAND_TOKEN, topicId, "夫からの提案: 温泉地もいい");
    expect(afterApproval.status).toBe(201);
    const body = await json(afterApproval);
    expect(body.suggestion.author_role).toBe("husband");
  });

  it("listSharedTopics returns only approved topics from both partners with suggestions", async () => {
    const wifeTopic = await createTopic(WIFE_TOKEN, "idem-list-w");
    const husbandTopic = await createTopic(HUSBAND_TOKEN, "idem-list-h");
    await approveTopic(wifeTopic.approval_url);
    await suggest(WIFE_TOKEN, wifeTopic.topic.id, "妻の提案");
    await suggest(HUSBAND_TOKEN, wifeTopic.topic.id, "夫の提案");

    const shared = await json(await SELF.fetch("https://test.example.com/v1/shared-topics", { headers: auth(HUSBAND_TOKEN) }));
    expect(shared.topics).toHaveLength(1);
    expect(shared.topics[0].id).toBe(wifeTopic.topic.id);
    expect(shared.topics[0].suggestions.map((s: any) => s.author_role)).toEqual(["wife", "husband"]);

    await approveTopic(husbandTopic.approval_url);
    const sharedAfter = await json(await SELF.fetch("https://test.example.com/v1/shared-topics", { headers: auth(WIFE_TOKEN) }));
    expect(sharedAfter.topics).toHaveLength(2);
  });

  it("rejects suggestions on cancelled topics with 409", async () => {
    const created = await createTopic(WIFE_TOKEN, "idem-cancel-1");
    const page = await SELF.fetch(`https://test.example.com${new URL(created.approval_url).pathname}`);
    const html = await page.text();
    const hash = /name="content_hash" value="([a-f0-9]+)"/.exec(html)?.[1];
    const form = new URLSearchParams();
    form.set("action", "cancel");
    form.set("content_hash", hash!);
    await SELF.fetch(`https://test.example.com${new URL(created.approval_url).pathname}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: form.toString()
    });

    const res = await suggest(WIFE_TOKEN, created.topic.id);
    expect(res.status).toBe(409);
  });

  it("only the author can delete a suggestion", async () => {
    const created = await createTopic(WIFE_TOKEN, "idem-del-1");
    await approveTopic(created.approval_url);
    const created2 = await json(await suggest(HUSBAND_TOKEN, created.topic.id, "夫の提案"));
    const sid = created2.suggestion.id;

    const byOther = await SELF.fetch(`https://test.example.com/v1/share-topics/${created.topic.id}/suggestions/${sid}`, {
      method: "DELETE",
      headers: auth(WIFE_TOKEN)
    });
    expect(byOther.status).toBe(404);

    const byAuthor = await SELF.fetch(`https://test.example.com/v1/share-topics/${created.topic.id}/suggestions/${sid}`, {
      method: "DELETE",
      headers: auth(HUSBAND_TOKEN)
    });
    expect(byAuthor.status).toBe(200);
  });

  it("includes suggestions in the central read used for agenda generation", async () => {
    const created = await createTopic(WIFE_TOKEN, "idem-central-1");
    await approveTopic(created.approval_url);
    await suggest(WIFE_TOKEN, created.topic.id, "沖縄案");
    await suggest(HUSBAND_TOKEN, created.topic.id, "北海道案");

    const central = await json(
      await SELF.fetch("https://test.example.com/v1/central/shared-topics", { headers: auth(testEnv.CENTRAL_API_KEY) })
    );
    const topic = central.topics.find((t: any) => t.id === created.topic.id);
    expect(topic.suggestions).toHaveLength(2);
    expect(topic.suggestions.map((s: any) => s.body)).toEqual(["沖縄案", "北海道案"]);
    expect(JSON.stringify(topic.suggestions)).not.toContain("user_wife");
  });

  it("validates input and caps suggestions per topic", async () => {
    const created = await createTopic(WIFE_TOKEN, "idem-valid-1");
    const empty = await SELF.fetch(`https://test.example.com/v1/share-topics/${created.topic.id}/suggestions`, {
      method: "POST",
      headers: { ...auth(WIFE_TOKEN), "content-type": "application/json" },
      body: JSON.stringify({ body: "" })
    });
    expect(empty.status).toBe(400);

    const now = Math.floor(Date.now() / 1000);
    const seeds = [];
    for (let i = 0; i < 19; i++) {
      seeds.push(
        testEnv.DB.prepare("INSERT INTO topic_suggestions (id, topic_id, author_user_id, body, created_at, updated_at) VALUES (?, ?, 'user_wife', ?, ?, ?)")
          .bind(`seed_sug_${i}`, created.topic.id, `提案${i}`, now, now)
      );
    }
    await testEnv.DB.batch(seeds);

    const twentieth = await suggest(WIFE_TOKEN, created.topic.id, "20件目");
    expect(twentieth.status).toBe(201);
    const overflow = await suggest(WIFE_TOKEN, created.topic.id, "21件目");
    expect(overflow.status).toBe(409);
  });
});
