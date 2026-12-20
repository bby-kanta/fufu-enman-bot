import { beforeEach, describe, expect, it } from "vitest";
import { SELF, env } from "cloudflare:test";

const testEnv = env as unknown as { DB: D1Database; CENTRAL_API_KEY: string };
const CENTRAL_TOKEN = testEnv.CENTRAL_API_KEY;

beforeEach(async () => {
  await testEnv.DB.prepare("DELETE FROM dify_jobs").run();
});

function auth(token: string) {
  return { authorization: `Bearer ${token}`, "content-type": "application/json" };
}

async function json(response: Response) {
  return response.json() as Promise<any>;
}

async function insertJob(id = "job_test_1") {
  const now = Math.floor(Date.now() / 1000);
  await testEnv.DB.prepare(
    `INSERT INTO dify_jobs (id, task, month_key, status, topics_json, query, topic_count, created_at)
     VALUES (?, 'agenda', '2026-12', 'pending', '[]', 'テスト指示', 0, ?)`
  )
    .bind(id, now)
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
});
