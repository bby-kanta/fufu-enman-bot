import { describe, expect, it } from "vitest";
import { buildAgendaFlexMessages, parseAgendaMarkdown } from "../src/flex-agenda.js";

const SAMPLE = `# 今月の夫婦ミーティング アジェンダ

## 目的
- 2026年12月に承認された3つの共有議題について、認識合わせと合意形成を行う
- 各議題の背景・感情・要望を整理する

---

## 議題1
**たまにハグしてほしいな**

- **提案者**：妻
- **背景**
  - 日常の中で、くっつく時間がもう少しあったら嬉しい
- **推奨時間**：10分
- **合意形成に向けた質問**
  1. 「どんなシチュエーションが好きですか？」

---

## 議題2
**夫婦旅行の行き先について認識を合わせたい**

- **提案者**：妻
- **事前の提案**（husband）
  - **候補**
    1. **リクルートカード**（年会費無料・還元率1.2%）
    2. **JCBカード W**（年会費永年無料）

---

## 進行上の注意
- 一方が長く話しすぎないようにする
`;

describe("parseAgendaMarkdown", () => {
  it("parses purpose, topics and notes from a template-shaped agenda", () => {
    const parsed = parseAgendaMarkdown(SAMPLE);
    expect(parsed).not.toBeNull();
    expect(parsed?.topics).toHaveLength(2);
    expect(parsed?.topics[0]?.title).toBe("たまにハグしてほしいな");
    expect(parsed?.topics[1]?.title).toBe("夫婦旅行の行き先について認識を合わせたい");
    expect(parsed?.purposeLines.some((l) => l.includes("認識合わせ"))).toBe(true);
    expect(parsed?.notesLines.some((l) => l.includes("長く話しすぎない"))).toBe(true);
  });

  it("supports inline topic titles after the heading", () => {
    const parsed = parseAgendaMarkdown("## 議題1: 直接タイトル\n\n- **提案者**：妻\n");
    expect(parsed?.topics[0]?.title).toBe("直接タイトル");
  });

  it("returns null when no topic sections exist", () => {
    expect(parseAgendaMarkdown("ただの文章です")).toBeNull();
    expect(parseAgendaMarkdown("## 目的\n- だけ")).toBeNull();
  });
});

describe("buildAgendaFlexMessages", () => {
  it("builds a carousel with intro, per-topic and notes bubbles", () => {
    const messages = buildAgendaFlexMessages({ answer: SAMPLE, month: "2026-12", topicCount: 3 });
    expect(messages).not.toBeNull();
    const flex = messages?.[0] as any;
    expect(flex.type).toBe("flex");
    expect(flex.altText).toContain("2026-12");
    const bubbles = flex.contents.contents;
    expect(flex.contents.type).toBe("carousel");
    expect(bubbles).toHaveLength(4);
    const topicBubble = bubbles[1];
    const headerTexts = JSON.stringify(topicBubble.header);
    expect(headerTexts).toContain("たまにハグしてほしいな");
    expect(headerTexts).toContain("議題1 / 2");
  });

  it("renders bold spans and strips markdown markers from body lines", () => {
    const messages = buildAgendaFlexMessages({ answer: SAMPLE, month: "2026-12", topicCount: 3 });
    const bodyJson = JSON.stringify((messages?.[0] as any).contents.contents[1].body);
    expect(bodyJson).not.toContain("**");
    expect(bodyJson).toContain('"weight":"bold"');
    expect(bodyJson).toContain("提案者");
  });

  it("renders bullet rows as horizontal boxes for hanging indents", () => {
    const messages = buildAgendaFlexMessages({ answer: SAMPLE, month: "2026-12", topicCount: 3 });
    const bodyJson = JSON.stringify((messages?.[0] as any).contents.contents[1].body);
    expect(bodyJson).toContain('"layout":"horizontal"');
    expect(bodyJson).toContain('"flex":0');
  });

  it("renders field labels without bullet prefixes", () => {
    const messages = buildAgendaFlexMessages({ answer: SAMPLE, month: "2026-12", topicCount: 3 });
    const bodyJson = JSON.stringify((messages?.[0] as any).contents.contents[1].body);
    expect(bodyJson).toContain("背景");
    expect(bodyJson).not.toContain("・ 背景");
  });

  it("renders action item fields as a tinted panel with checkbox markers", () => {
    const withItems = `## 議題1
**テスト議題**

- **提案者**：妻
- **アクションアイテム**（open）
  - **ゴミ出しをする**（担当：husband、期限：未定）
- **推奨時間**：10分
`;
    const messages = buildAgendaFlexMessages({ answer: withItems, month: "2026-12", topicCount: 1 });
    const bodyJson = JSON.stringify((messages?.[0] as any).contents.contents[1].body);
    expect(bodyJson).toContain("□");
    expect(bodyJson).toContain('"backgroundColor":"#F4F2FA"');
    expect(bodyJson).toContain("ゴミ出しをする");
  });

  it("keeps numbered list content inside topic bubbles", () => {
    const messages = buildAgendaFlexMessages({ answer: SAMPLE, month: "2026-12", topicCount: 3 });
    const bodyJson = JSON.stringify((messages?.[0] as any).contents.contents[2].body);
    expect(bodyJson).toContain("リクルートカード");
  });

  it("returns null for unparseable output so callers fall back to text", () => {
    expect(buildAgendaFlexMessages({ answer: "生成に失敗したときの散文", month: "2026-12", topicCount: 3 })).toBeNull();
  });

  it("returns null when bubbles would exceed the carousel cap", () => {
    const manyTopics = Array.from({ length: 11 }, (_, i) => `## 議題${i + 1}\n**議題${i + 1}のタイトル**\n\n- 内容\n`).join("\n");
    expect(buildAgendaFlexMessages({ answer: `## 目的\n- x\n\n${manyTopics}`, month: "2026-12", topicCount: 11 })).toBeNull();
  });
});
