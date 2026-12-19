#!/usr/bin/env node
// Quality-test harness for local Ollama models against the real couple-agent prompt.
// Usage: node scripts/test-ollama-quality.mjs [model] [--out result-file]
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const model = process.argv[2] ?? "qwen3:8b";
const outIndex = process.argv.indexOf("--out");
const outFile = outIndex >= 0 ? process.argv[outIndex + 1] : null;

const baseSystemPrompt = readFileSync(join(root, "prompts/shared-couple-agent.md"), "utf8");
const antiConfab = process.argv.includes("--anti-confab");
const systemPrompt = antiConfab
  ? baseSystemPrompt +
    `

## 出力の根拠に関する厳格なルール

- 各議題に記述があるのは提案者本人の視点だけです
- 提案者ではない配偶者の意見・気持ち・立場を創作してはいけません
- 相手の立場を書く必要がある場合は「相手の考えは未確認。ミーティングで確認する」と明記してください
- 共有議題JSONに存在しない事実・発言・感情を一切書かないでください
`
  : baseSystemPrompt;

const sampleTopics = [
  {
    id: "topic_w01",
    proposer_role: "wife",
    month_key: "2026-12",
    title: "平日の家事負担の見直し",
    situation: "平日の夕食準備・片付け・子どもの風呂入れを妻がほぼ一人で担当している。夫は残業で帰宅が21時過ぎになる日が多い。",
    feelings_or_impact: "疲労がたまっていて、自分の時間が取れずイライラしてしまう。夫に言いたいが、仕事で疲れているのも分かっており言い出しにくい。",
    request: "平日の家事分担の仕組みを見直したい。完璧でなくてよいので、妻一人に集中しない形にしたい。",
    desired_outcome: "曜日ごと・作業ごとの担当が決まり、妻の負担が減ること。",
    approved_at: "2026-12-10T12:00:00.000Z"
  },
  {
    id: "topic_h01",
    proposer_role: "husband",
    month_key: "2026-12",
    title: "仕事繁忙期の家庭での役割について",
    situation: "12月〜2月は仕事の繁忙期で、終電に近い帰宅になる日もある。家事をやりたい気持ちはあるが体力が残らない。",
    feelings_or_impact: "妻の負担が増えていることに罪悪感がある。一方で、家事を増やす約束をすると破約しそうで不安。",
    request: "繁忙期の間だけ役割を調整し、繁忙期後に元に戻す期限付きのルールにしたい。",
    desired_outcome: "無理のない範囲で分担し、繁忙期後の見直し時期を明確にすること。",
    approved_at: "2026-12-11T12:00:00.000Z"
  },
  {
    id: "topic_w02",
    proposer_role: "wife",
    month_key: "2026-12",
    title: "子どもの習い事の送迎",
    situation: "土曜午前のスイミング教室の送迎をいつも妻がしている。妻もたまには土曜午前を自分の予定に使いたい。",
    feelings_or_impact: "送迎がデフォルトで妻の仕事になっていることにモヤモヤしている。",
    request: "送迎を月ごと交互制にするか、夫が担当する土曜を決めたい。",
    desired_outcome: "送迎の担当が明確になり、妻にも自由な土曜午前ができること。",
    approved_at: "2026-12-10T13:00:00.000Z"
  },
  {
    id: "topic_h02",
    proposer_role: "husband",
    month_key: "2026-12",
    title: "来年の夏休みの旅行計画",
    situation: "来年の夏に家族旅行に行きたい。行き先候補を早めに決めたい。",
    feelings_or_impact: "楽しみなので早く決めたい気持ちがある。",
    request: "行き先の候補を絞りたい。",
    desired_outcome: "行き先の方向性が決まること。",
    approved_at: "2026-12-12T09:00:00.000Z"
  }
];

const queryPromptTemplate = `次の入力に基づいて応答してください。

タスク: agenda
対象月: 2026-12

承認済み共有議題JSON:
<approved_topics_json>
${JSON.stringify(sampleTopics, null, 2)}
</approved_topics_json>

利用者からの今回の指示:
<current_user_request>
承認済み共有議題から、今月の夫婦ミーティングアジェンダを作成してください。共有されていない情報は使わないでください。
</current_user_request>`;

const startedAt = Date.now();
const response = await fetch("http://localhost:11434/v1/chat/completions", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    model,
    temperature: 0.2,
    ...(process.argv.includes("--no-think") ? { think: false } : {}),
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: queryPromptTemplate }
    ],
    stream: false
  })
});

if (!response.ok) {
  console.error(`HTTP ${response.status}: ${await response.text()}`);
  process.exit(1);
}

const body = await response.json();
const elapsedMs = Date.now() - startedAt;
const answer = body.choices?.[0]?.message?.content ?? "";
const usage = body.usage ?? {};

console.log("=== answer ===");
console.log(answer);
console.log("=== stats ===");
console.log(`model: ${model}`);
console.log(`elapsed: ${(elapsedMs / 1000).toFixed(1)}s`);
console.log(`prompt_tokens: ${usage.prompt_tokens ?? "?"} completion_tokens: ${usage.completion_tokens ?? "?"}`);
if (usage.completion_tokens) {
  console.log(`approx speed: ${(usage.completion_tokens / (elapsedMs / 1000)).toFixed(1)} tok/s`);
}

if (outFile) {
  writeFileSync(outFile, `# model: ${model}\n# elapsed: ${(elapsedMs / 1000).toFixed(1)}s\n\n${answer}\n`);
  console.log(`saved: ${outFile}`);
}
