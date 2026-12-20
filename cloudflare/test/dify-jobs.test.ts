import { beforeEach, describe, expect, it } from "vitest";
import { SELF, env } from "cloudflare:test";

const testEnv = env as unknown as { DB: D1Database; CENTRAL_API_KEY: string };
const CENTRAL_TOKEN = testEnv.CENTRAL_API_KEY;

beforeEach(async () => {
  await testEnv.DB.prepare("DELETE FROM dify_jobs").run();
  await testEnv.DB.prepare("DELETE FROM action_items").run();
});

function auth(token: string) {
  return { authorization: `Bearer ${token}`, "content-type": "application/json" };
}

async function json(response: Response) {
  return response.json() as Promise<any>;
}

async function insertJob(id = "job_test_1", options: { task?: string; conversationId?: string } = {}) {
  const now = Math.floor(Date.now() / 1000);
  await testEnv.DB.prepare(
    `INSERT INTO dify_jobs (id, task, month_key, status, topics_json, query, conversation_id, topic_count, created_at)
     VALUES (?, ?, '2026-12', 'pending', '[]', 'テスト指示', ?, 0, ?)`
  )
    .bind(id, options.task ?? "agenda", options.conversationId ?? null, now)
    .run();
  return id;
}

async function jobRow(id: string) {
  return testEnv.DB.prepare("SELECT * FROM dify_jobs WHERE id = ?").bind(id).first<any>();
}

describe("dify job queue", () => {
  it("requires central auth for claim", async () => {
    const response = await SELF.fetch("https://test.example.com/v1/central/jobs/claim", { method: "POST" });
    expect(response.status).toBe(401);
  });

  it("returns null job when queue is empty", async () => {
    const response = await SELF.fetch("https://test.example.com/v1/central/jobs/claim", {
      method: "POST",
      headers: auth(CENTRAL_TOKEN)
    });
    expect(response.status).toBe(200);
    expect((await json(response)).job).toBeNull();
  });

  it("claims a pending job exactly once", async () => {
    const id = await insertJob("job_claim_once");
    const first = await json(
      await SELF.fetch("https://test.example.com/v1/central/jobs/claim", { method: "POST", headers: auth(CENTRAL_TOKEN) })
    );
    expect(first.job.id).toBe(id);
    expect(first.job.attempts).toBe(1);
    expect(first.job.query).toBe("テスト指示");

    const second = await json(
      await SELF.fetch("https://test.example.com/v1/central/jobs/claim", { method: "POST", headers: auth(CENTRAL_TOKEN) })
    );
    expect(second.job).toBeNull();
  });

  it("completes a claimed job and strips think tags from the answer", async () => {
    const id = await insertJob("job_complete");
    await SELF.fetch("https://test.example.com/v1/central/jobs/claim", { method: "POST", headers: auth(CENTRAL_TOKEN) });
    const response = await SELF.fetch(`https://test.example.com/v1/central/jobs/${id}/complete`, {
      method: "POST",
      headers: auth(CENTRAL_TOKEN),
      body: JSON.stringify({ answer: "<think>secret reasoning</think>\nアジェンダ本文", conversation_id: "conv-1" })
    });
    expect(response.status).toBe(200);

    const row = await jobRow(id);
    expect(row.status).toBe("completed");
    expect(row.result_text).toBe("アジェンダ本文");
    expect(row.conversation_id).toBe("conv-1");
  });

  it("rejects completion for a job that is not claimed", async () => {
    const id = await insertJob("job_not_claimed");
    const response = await SELF.fetch(`https://test.example.com/v1/central/jobs/${id}/complete`, {
      method: "POST",
      headers: auth(CENTRAL_TOKEN),
      body: JSON.stringify({ answer: "x" })
    });
    expect(response.status).toBe(409);
  });

  it("requeues on failure while attempts remain, then fails permanently", async () => {
    const id = await insertJob("job_retries");
    for (const expectedStatus of ["pending", "pending", "failed"]) {
      await SELF.fetch("https://test.example.com/v1/central/jobs/claim", { method: "POST", headers: auth(CENTRAL_TOKEN) });
      const failResponse = await SELF.fetch(`https://test.example.com/v1/central/jobs/${id}/fail`, {
        method: "POST",
        headers: auth(CENTRAL_TOKEN),
        body: JSON.stringify({ error: "local dify unreachable" })
      });
      expect(failResponse.status).toBe(200);
      expect((await jobRow(id)).status).toBe(expectedStatus);
    }
    const row = await jobRow(id);
    expect(row.error).toBe("local dify unreachable");
    expect(row.attempts).toBe(3);
  });

  it("enqueues a job via the central endpoint with defaults", async () => {
    const response = await SELF.fetch("https://test.example.com/v1/central/jobs", {
      method: "POST",
      headers: auth(CENTRAL_TOKEN),
      body: JSON.stringify({ task: "agenda", month: "2026-12" })
    });
    expect(response.status).toBe(201);
    const body = await json(response);
    expect(body.status).toBe("pending");
    expect(body.task).toBe("agenda");

    const row = await jobRow(body.job_id);
    expect(row.query).toContain("アジェンダ");
    expect(row.status).toBe("pending");
  });

  it("requires conversation_id for summarize_agreements and query for facilitate", async () => {
    const missingConversation = await SELF.fetch("https://test.example.com/v1/central/jobs", {
      method: "POST",
      headers: auth(CENTRAL_TOKEN),
      body: JSON.stringify({ task: "summarize_agreements" })
    });
    expect(missingConversation.status).toBe(400);

    const missingQuery = await SELF.fetch("https://test.example.com/v1/central/jobs", {
      method: "POST",
      headers: auth(CENTRAL_TOKEN),
      body: JSON.stringify({ task: "facilitate" })
    });
    expect(missingQuery.status).toBe(400);
  });

  it("returns job status without leaking topics_json", async () => {
    const id = await insertJob("job_status");
    const response = await SELF.fetch(`https://test.example.com/v1/central/jobs/${id}`, {
      headers: auth(CENTRAL_TOKEN)
    });
    expect(response.status).toBe(200);
    const body = await json(response);
    expect(body.id).toBe(id);
    expect(body.status).toBe("pending");
    expect(body.answer).toBeNull();
    expect(JSON.stringify(body)).not.toContain("topics_json");
  });

  it("returns 404 for unknown job status", async () => {
    const response = await SELF.fetch("https://test.example.com/v1/central/jobs/job_missing", {
      headers: auth(CENTRAL_TOKEN)
    });
    expect(response.status).toBe(404);
  });

  it("imports action items when a summarize job completes", async () => {
    const id = await insertJob("job_summarize", { task: "summarize_agreements", conversationId: "conv-sum" });
    await SELF.fetch("https://test.example.com/v1/central/jobs/claim", { method: "POST", headers: auth(CENTRAL_TOKEN) });

    const summary = {
      agreements: [
        { topic: "家事分担", decision: "平日の夕食は夫が担当する", owner: "husband", due: "2027-01-31", check_next_month: true },
        { topic: "送迎", decision: "土曜は交互制にする", owner: "both", due: "", check_next_month: true }
      ],
      deferred: [{ topic: "夏休みの旅行", reason: "繁忙期が終わってから決める" }]
    };
    const response = await SELF.fetch(`https://test.example.com/v1/central/jobs/${id}/complete`, {
      method: "POST",
      headers: auth(CENTRAL_TOKEN),
      body: JSON.stringify({ answer: JSON.stringify(summary), conversation_id: "conv-sum", message_id: "msg-1" })
    });
    expect(response.status).toBe(200);

    const row = await jobRow(id);
    expect(row.status).toBe("completed");
    const postprocess = JSON.parse(row.postprocess_json);
    expect(postprocess.error).toBeNull();
    expect(postprocess.imported_count).toBe(2);
    expect(postprocess.action_items[0].topic).toBe("家事分担");
    expect(postprocess.action_items[0].assignee_role).toBe("husband");
    expect(postprocess.deferred).toHaveLength(1);

    const items = await testEnv.DB.prepare("SELECT * FROM action_items").all<any>();
    expect(items.results).toHaveLength(2);

    const status = await json(await SELF.fetch(`https://test.example.com/v1/central/jobs/${id}`, { headers: auth(CENTRAL_TOKEN) }));
    expect(status.postprocess.imported_count).toBe(2);
  });

  it("records a postprocess error when the summary JSON is invalid", async () => {
    const id = await insertJob("job_bad_summary", { task: "summarize_agreements", conversationId: "conv-bad" });
    await SELF.fetch("https://test.example.com/v1/central/jobs/claim", { method: "POST", headers: auth(CENTRAL_TOKEN) });
    const response = await SELF.fetch(`https://test.example.com/v1/central/jobs/${id}/complete`, {
      method: "POST",
      headers: auth(CENTRAL_TOKEN),
      body: JSON.stringify({ answer: "JSONではない普通の回答文です" })
    });
    expect(response.status).toBe(200);

    const row = await jobRow(id);
    expect(row.status).toBe("completed");
    expect(JSON.parse(row.postprocess_json).error).toBe("summary_json_invalid");
    const items = await testEnv.DB.prepare("SELECT * FROM action_items").all<any>();
    expect(items.results).toHaveLength(0);
  });
});
