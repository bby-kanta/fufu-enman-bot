import { describe, expect, it } from "vitest";
import { stripThinkTags } from "../src/dify.js";

describe("stripThinkTags", () => {
  it("removes a complete think block", () => {
    const input = "<think>\nreasoning in english\n</think>\n実際の回答です。";
    expect(stripThinkTags(input)).toBe("実際の回答です。");
  });

  it("removes multiple think blocks including thinking variant", () => {
    const input = "<think>a</think>前半<thinking>b</thinking>後半";
    expect(stripThinkTags(input)).toBe("前半後半");
  });

  it("strips an unclosed think block to the end", () => {
    const input = "<think>never closed reasoning";
    expect(stripThinkTags(input)).toBe("");
  });

  it("keeps normal Japanese answers unchanged", () => {
    const input = "今月の夫婦ミーティング アジェンダ\n\n## 目的\nテスト";
    expect(stripThinkTags(input)).toBe(input);
  });

  it("trims surrounding whitespace after removal", () => {
    const input = "  <think>x</think>  \n\n回答本文\n";
    expect(stripThinkTags(input)).toBe("回答本文");
  });
});
