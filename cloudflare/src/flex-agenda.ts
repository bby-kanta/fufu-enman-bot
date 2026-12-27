// Converts the couple-agent agenda markdown into a LINE Flex Message carousel.
// Parsing is intentionally tolerant: the LLM output follows a fixed template
// but field wording drifts, so structure is derived only from `##` headings.
// Anything unparseable must return null so callers can fall back to plain text.

export interface AgendaSection {
  title: string;
  lines: string[];
}

export interface ParsedAgenda {
  purposeLines: string[];
  topics: AgendaSection[];
  notesLines: string[];
}

const MAX_CAROUSEL_BUBBLES = 10;
const HEADER_BG = "#6B5B95";
const HEADER_TEXT = "#FFFFFF";
const LABEL_COLOR = "#6B5B95";
const BODY_COLOR = "#333333";

type FlexComponent = Record<string, unknown>;

function normalizeLine(line: string): string {
  return line.replace(/[\s\\]+$/u, "");
}

function splitInlineSpans(text: string): FlexComponent[] {
  const spans: FlexComponent[] = [];
  let rest = text;
  while (rest.length > 0) {
    const open = rest.indexOf("**");
    if (open === -1) {
      spans.push({ type: "span", text: rest });
      break;
    }
    const close = rest.indexOf("**", open + 2);
    if (close === -1) {
      spans.push({ type: "span", text: rest });
      break;
    }
    if (open > 0) spans.push({ type: "span", text: rest.slice(0, open) });
    const boldText = rest.slice(open + 2, close);
    if (boldText) spans.push({ type: "span", text: boldText, weight: "bold" });
    rest = rest.slice(close + 2);
  }
  return spans.filter((s) => typeof s.text === "string" && s.text.length > 0);
}

function lineToComponent(rawLine: string): FlexComponent | null {
  const line = normalizeLine(rawLine);
  if (!line.trim()) return null;
  if (/^-{3,}\s*$/u.test(line.trim())) return { type: "separator", margin: "md" };

  const subHeading = line.trim().match(/^#{1,4}\s+(.+)$/u);
  if (subHeading?.[1]) {
    return {
      type: "text",
      wrap: true,
      size: "sm",
      color: LABEL_COLOR,
      text: subHeading[1].replace(/\*+/g, ""),
      contents: [{ type: "span", text: subHeading[1].replace(/\*+/g, ""), weight: "bold" }]
    };
  }

  const indentMatch = line.match(/^(\s*)/u);
  const indentLevel = Math.min(Math.floor((indentMatch?.[1]?.length ?? 0) / 2), 2);
  let body = line.trim();
  let bullet = false;
  if (body.startsWith("- ")) {
    bullet = true;
    body = body.slice(2).trim();
  }

  const contentSpans = splitInlineSpans(body);
  if (contentSpans.length === 0) return null;
  const wholeLineBold = contentSpans.every((s) => s.weight === "bold" || (typeof s.text === "string" && !s.text.trim()));

  const spans: FlexComponent[] = [];
  if (bullet) {
    spans.push({ type: "span", text: indentLevel > 0 ? "　・ " : "・ " });
  }
  spans.push(...contentSpans);
  return {
    type: "text",
    wrap: true,
    size: indentLevel > 0 ? "xs" : "sm",
    color: wholeLineBold ? LABEL_COLOR : BODY_COLOR,
    text: spans.map((span) => span.text).join(""),
    contents: spans
  };
}

function linesToComponents(lines: string[]): FlexComponent[] {
  const components: FlexComponent[] = [];
  for (const line of lines) {
    const component = lineToComponent(line);
    if (component) components.push(component);
  }
  return components;
}

function stripCodeFences(answer: string): string {
  const out: string[] = [];
  let inFence = false;
  for (const line of answer.split("\n")) {
    if (/^\s*```/u.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (!inFence) out.push(line);
  }
  return out.join("\n");
}

export function parseAgendaMarkdown(answer: string): ParsedAgenda | null {
  const lines = stripCodeFences(answer).split("\n").map(normalizeLine);
  const headingIndexes: { index: number; heading: string }[] = [];
  lines.forEach((line, index) => {
    const match = line.match(/^##\s+(.+?)\s*$/u);
    if (match?.[1]) headingIndexes.push({ index, heading: match[1] });
  });
  if (headingIndexes.length === 0) return null;

  const purposeLines: string[] = [];
  const topics: AgendaSection[] = [];
  const notesLines: string[] = [];

  for (let i = 0; i < headingIndexes.length; i++) {
    const current = headingIndexes[i];
    if (!current) continue;
    const { index, heading } = current;
    const next = headingIndexes[i + 1];
    const end = next ? next.index : lines.length;
    const body = lines.slice(index + 1, end).filter((l) => !/^-{3,}\s*$/u.test(l.trim()));

    const topicMatch = heading.match(/^議題\s*(\d+)\s*[:：]?\s*(.*)$/u);
    if (topicMatch) {
      const inlineTitle = (topicMatch[2] ?? "").replace(/\*+/g, "").trim();
      let title = inlineTitle;
      const contentLines = [...body];
      if (!title) {
        const titleIdx = contentLines.findIndex((l) => l.trim().length > 0);
        if (titleIdx !== -1) {
          title = (contentLines[titleIdx] ?? "").replace(/\*+/g, "").trim();
          contentLines.splice(titleIdx, 1);
        }
      }
      if (!title) return null;
      topics.push({ title, lines: contentLines });
    } else if (heading.includes("目的")) {
      purposeLines.push(...body);
    } else {
      notesLines.push(`**${heading}**`, ...body);
    }
  }

  if (topics.length === 0) return null;
  return { purposeLines, topics, notesLines };
}

function headerBox(topText: string, mainText: string): FlexComponent {
  return {
    type: "box",
    layout: "vertical",
    backgroundColor: HEADER_BG,
    paddingAll: "12px",
    contents: [
      { type: "text", text: topText, size: "xxs", color: HEADER_TEXT, weight: "bold" },
      { type: "text", text: mainText, size: "md", color: HEADER_TEXT, weight: "bold", wrap: true, margin: "sm" }
    ]
  };
}

function bodyBox(components: FlexComponent[]): FlexComponent {
  return {
    type: "box",
    layout: "vertical",
    spacing: "sm",
    paddingAll: "14px",
    contents: components.length > 0 ? components : [{ type: "text", text: "（内容なし）", size: "sm", color: BODY_COLOR }]
  };
}

export function buildAgendaFlexMessages(input: { answer: string; month: string; topicCount: number }): Record<string, unknown>[] | null {
  const parsed = parseAgendaMarkdown(input.answer);
  if (!parsed) return null;

  const bubbles: Record<string, unknown>[] = [];

  const introComponents: FlexComponent[] = [];
  if (parsed.purposeLines.length > 0) {
    introComponents.push({ type: "text", text: "目的", size: "sm", weight: "bold", color: LABEL_COLOR });
    introComponents.push(...linesToComponents(parsed.purposeLines));
    introComponents.push({ type: "separator", margin: "md" });
  }
  introComponents.push({
    type: "text",
    size: "xs",
    color: "#999999",
    wrap: true,
    margin: "md",
    text: `対象月: ${input.month}　承認済み議題: ${input.topicCount}件`,
    contents: [
      { type: "span", text: `対象月: ${input.month}　` },
      { type: "span", text: `承認済み議題: ${input.topicCount}件` }
    ]
  });

  bubbles.push({
    type: "bubble",
    size: "mega",
    header: headerBox("夫婦ミーティング", "今月のアジェンダ"),
    body: bodyBox(introComponents)
  });

  parsed.topics.forEach((topic, i) => {
    bubbles.push({
      type: "bubble",
      size: "mega",
      header: headerBox(`議題${i + 1} / ${parsed.topics.length}`, topic.title),
      body: bodyBox(linesToComponents(topic.lines))
    });
  });

  if (parsed.notesLines.length > 0) {
    bubbles.push({
      type: "bubble",
      size: "mega",
      header: headerBox("補足", "進行について"),
      body: bodyBox(linesToComponents(parsed.notesLines))
    });
  }

  if (bubbles.length > MAX_CAROUSEL_BUBBLES) return null;

  return [
    {
      type: "flex",
      altText: `今月の夫婦ミーティング アジェンダ（${input.month}）`,
      contents: {
        type: "carousel",
        contents: bubbles
      }
    }
  ];
}
