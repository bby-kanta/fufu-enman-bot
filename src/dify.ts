export interface DifyChatInput {
  apiKey: string | undefined;
  baseUrl?: string;
  task: "agenda" | "facilitate" | "summarize_agreements";
  month: string;
  topicsJson: string;
  query: string;
  conversationId?: string;
}

export interface DifyChatResult {
  answer: string;
  conversationId: string;
  messageId: string | null;
}

export class DifyNotConfiguredError extends Error {
  constructor() {
    super("DIFY_API_KEY is not configured");
  }
}

export class DifyApiError extends Error {
  status: number;

  constructor(status: number) {
    super(`Dify API returned HTTP ${status}`);
    this.status = status;
  }
}

export function stripThinkTags(text: string): string {
  let result = text.replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, "");
  const unclosed = result.search(/<think(?:ing)?>/i);
  if (unclosed >= 0) result = result.slice(0, unclosed);
  return result.trim();
}

export async function callDifyChat(input: DifyChatInput): Promise<DifyChatResult> {
  if (!input.apiKey) throw new DifyNotConfiguredError();
  const baseUrl = (input.baseUrl ?? "https://api.dify.ai/v1").replace(/\/$/, "");
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 300_000);
  try {
    const response = await fetch(`${baseUrl}/chat-messages`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${input.apiKey}`,
        "content-type": "application/json"
      },
      body: JSON.stringify({
        inputs: {
          task: input.task,
          month: input.month,
          topics_json: input.topicsJson
        },
        query: input.query,
        response_mode: "blocking",
        conversation_id: input.conversationId ?? "",
        user: "fufu-enman-couple"
      }),
      signal: controller.signal
    });
    if (!response.ok) throw new DifyApiError(response.status);
    const body = (await response.json()) as Record<string, unknown>;
    const rawAnswer = typeof body.answer === "string" ? body.answer : null;
    const conversationId = typeof body.conversation_id === "string" ? body.conversation_id : null;
    if (!rawAnswer || !conversationId) throw new Error("Dify API response did not include answer and conversation_id");
    const answer = stripThinkTags(rawAnswer);
    if (!answer) throw new Error("Dify API answer was empty after removing think blocks");
    return {
      answer,
      conversationId,
      messageId: typeof body.message_id === "string" ? body.message_id : null
    };
  } finally {
    clearTimeout(timeout);
  }
}

export function extractJsonObject(text: string): unknown {
  const trimmed = text.trim();
  const withoutFence = trimmed
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  try {
    return JSON.parse(withoutFence);
  } catch {
    const start = withoutFence.indexOf("{");
    const end = withoutFence.lastIndexOf("}");
    if (start === -1 || end === -1 || end <= start) throw new Error("response did not contain a JSON object");
    return JSON.parse(withoutFence.slice(start, end + 1));
  }
}
