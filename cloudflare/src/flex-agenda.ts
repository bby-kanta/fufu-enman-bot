// Converts the couple-agent agenda markdown into a LINE Flex Message carousel.
// Parsing is intentionally tolerant: the LLM output follows a fixed template
// but field wording drifts, so structure is derived only from `##` headings
// and fully-bold bullet lines treated as field labels. Anything unparseable
// must return null so callers can fall back to plain text.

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
const MUTED_COLOR = "#999999";
const PANEL_BG = "#F4F2FA";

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

function plainText(spans: FlexComponent[]): string {
  return spans.map((s) => s.text).join("");
}

function textComponent(spans: FlexComponent[], opts: { size?: string; color?: string } = {}): FlexComponent {
  return {
    type: "text",
    wrap: true,
    size: opts.size ?? "sm",
    color: opts.color ?? BODY_COLOR,
    text: plainText(spans),
    contents: spans
  };
}

// A line is a field label when it is a top-level bullet whose entire content
// is a single bold span plus an optional fullwidth-parenthesized suffix, e.g.
// `- **背景**` or `- **アクションアイテム**（open）`. Indented bold bullets are
// content items (action items themselves are bold), never labels.
function matchFieldLabel(line: string): { label: string; suffix: string } | null {
  if (/^\s+/u.test(line)) return null;
  const trimmed = line.trim();
  const match = trimmed.match(/^(?:-\s+)?\*\*([^*]+)\*\*\s*(（[^）]*）)?$/u);
  if (!match?.[1]) return null;
  return { label: match[1].trim(), suffix: match[2] ?? "" };
}

interface Field {
  label: string | null;
  suffix: string;
  rows: string[];
}

function segmentFields(lines: string[]): Field[] {
  const fields: Field[] = [];
  let current: Field = { label: null, suffix: "", rows: [] };
  const push = () => {
    if (current.label !== null || current.rows.some((r) => r.trim())) fields.push(current);
  };
  for (const line of lines) {
    if (!line.trim()) continue;
    const label = matchFieldLabel(line);
    if (label) {
      push();
      current = { label: label.label, suffix: label.suffix, rows: [] };
      continue;
    }
    // Every top-level bullet starts a new field: section content is always
    // nested underneath its label, so a column-0 bullet can never belong to
    // the preceding field (e.g. 推奨時間 must not merge into アクションアイテム).
    const topLevelBullet = /^-\s+/u.test(line);
    if (topLevelBullet && (current.label !== null || current.rows.length > 0)) {
      push();
      current = { label: null, suffix: "", rows: [] };
    }
    current.rows.push(line);
  }
  push();
  return fields;
}

function isActionField(label: string | null): boolean {
  return !!label && (label.includes("アクションアイテム") || label.includes("TODO"));
}

// Renders one content line as a horizontal row so wrapped text aligns under
// the text column (hanging indent) instead of returning to the bullet.
function contentRow(rawLine: string, opts: { checkbox: boolean }): FlexComponent | null {
  const line = normalizeLine(rawLine);
  if (!line.trim()) return null;
  if (/^-{3,}\s*$/u.test(line.trim())) return { type: "separator", margin: "md" };

  const subHeading = line.trim().match(/^#{1,4}\s+(.+)$/u);
  if (subHeading?.[1]) {
    return textComponent([{ type: "span", text: subHeading[1].replace(/\*+/g, ""), weight: "bold" }], { color: LABEL_COLOR });
  }

  const indentMatch = line.match(/^(\s*)/u);
  const indentLevel = Math.min(Math.floor((indentMatch?.[1]?.length ?? 0) / 2), 2);
  let body = line.trim();
  let marker: string | null = null;
  if (body.startsWith("- ")) {
    body = body.slice(2).trim();
    marker = opts.checkbox ? "□" : "•";
  } else {
    const numbered = body.match(/^(\d{1,2})[.、．)]\s+(.+)$/u);
    if (numbered?.[1] && numbered[2]) {
      marker = `${numbered[1]}.`;
      body = numbered[2];
    }
  }

  const spans = splitInlineSpans(body);
  if (spans.length === 0) return null;
  const size = indentLevel > 0 ? "xs" : "sm";

  if (!marker) return textComponent(spans, { size });

  return {
    type: "box",
    layout: "horizontal",
    spacing: "sm",
    paddingStart: indentLevel > 0 ? `${indentLevel * 10}px` : undefined,
    contents: [
      { type: "text", text: marker, size, color: LABEL_COLOR, flex: 0 },
      { ...textComponent(spans, { size }), flex: 1 }
    ]
  };
}

function fieldComponents(field: Field, first: boolean): FlexComponent[] {
  const components: FlexComponent[] = [];
  if (field.label !== null) {
    const labelSpans: FlexComponent[] = [{ type: "span", text: field.label, weight: "bold" }];
    if (field.suffix) labelSpans.push({ type: "span", text: ` ${field.suffix}`, color: MUTED_COLOR, size: "xs" });
    components.push({
      type: "text",
      wrap: true,
      size: "sm",
      color: LABEL_COLOR,
      margin: first ? "none" : "lg",
      text: plainText(labelSpans),
      contents: labelSpans
    });
  }
  const checkbox = isActionField(field.label);
  for (const row of field.rows) {
    const component = contentRow(row, { checkbox });
    if (component) components.push(component);
  }
  return components;
}

// Groups fields into visual blocks. Action-item fields get a tinted panel so
// the TODO list reads as a distinct, scannable unit.
function topicBodyComponents(lines: string[]): FlexComponent[] {
  const fields = segmentFields(lines);
  const components: FlexComponent[] = [];
  fields.forEach((field, i) => {
    const inner = fieldComponents(field, i === 0);
    if (isActionField(field.label) && inner.length > 1) {
      components.push({
        type: "box",
        layout: "vertical",
        spacing: "sm",
        backgroundColor: PANEL_BG,
        paddingAll: "10px",
        margin: i === 0 ? "none" : "md",
        contents: inner
      });
    } else {
      components.push(...inner);
    }
  });
  return components;
}

function linesToComponents(lines: string[]): FlexComponent[] {
  const components: FlexComponent[] = [];
  for (const line of lines) {
    const component = contentRow(line, { checkbox: false });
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
    color: MUTED_COLOR,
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
      body: bodyBox(topicBodyComponents(topic.lines))
    });
  });

  if (parsed.notesLines.length > 0) {
    bubbles.push({
      type: "bubble",
      size: "mega",
      header: headerBox("補足", "進行について"),
      body: bodyBox(topicBodyComponents(parsed.notesLines))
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
