// Pure helpers for handling Dify LLM output. The Workers API never talks to
// Dify directly anymore: all generation runs through the pull worker on the
// operator's Mac, and these functions post-process what comes back.

export function stripThinkTags(text: string): string {
  let result = text.replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, "");
  const unclosed = result.search(/<think(?:ing)?>/i);
  if (unclosed >= 0) result = result.slice(0, unclosed);
  return result.trim();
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
