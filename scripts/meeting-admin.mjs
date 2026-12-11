#!/usr/bin/env node
import fs from "node:fs";
import { readWranglerConfig } from "./cloudflare-utils.mjs";

function fail(message) {
  console.error(`ERROR: ${message}`);
  process.exit(1);
}

function readDevVars() {
  if (!fs.existsSync(".dev.vars")) return {};
  const values = {};
  for (const line of fs.readFileSync(".dev.vars", "utf8").split(/\r?\n/)) {
    if (!line || line.trim().startsWith("#")) continue;
    const index = line.indexOf("=");
    if (index <= 0) continue;
    values[line.slice(0, index).trim()] = line.slice(index + 1).trim();
  }
  return values;
}

function readWranglerPublicUrl() {
  try {
    return readWranglerConfig().vars?.PUBLIC_URL;
  } catch {
    return undefined;
  }
}

const devVars = readDevVars();
const publicUrl = (process.env.PUBLIC_URL || readWranglerPublicUrl() || "https://fufu-enman-api.kan-kan19980928.workers.dev").replace(/\/$/, "");
const centralKey = process.env.CENTRAL_API_KEY || devVars.CENTRAL_API_KEY;
if (!centralKey) fail("CENTRAL_API_KEY がありません。環境変数または .dev.vars に設定してください。");

const [command, ...args] = process.argv.slice(2);
function option(name) {
  const index = args.indexOf(name);
  if (index === -1) return undefined;
  return args[index + 1];
}

async function post(path, body) {
  let response;
  try {
    response = await fetch(`${publicUrl}${path}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${centralKey}`,
        "content-type": "application/json"
      },
      body: JSON.stringify(body)
    });
  } catch (error) {
    fail(`request to ${publicUrl}${path} failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  const text = await response.text();
  let parsed;
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    parsed = { raw: text };
  }
  if (!response.ok) fail(`request failed: HTTP ${response.status} ${JSON.stringify(parsed)}`);
  return parsed;
}

function printLineNotification(value) {
  if (!value) return;
  console.log(`LINE notification: ${value.sent ? "sent" : `not sent (${value.reason ?? "unknown"})`}`);
}

if (!command || ["help", "--help", "-h"].includes(command)) {
  console.log(`Usage:
  npm run meeting:admin -- agenda [--month YYYY-MM] [--query "追加指示"]
  npm run meeting:admin -- chat --task facilitate --query "メッセージ" [--month YYYY-MM] [--conversation-id id]
  npm run meeting:admin -- summarize --conversation-id id [--month YYYY-MM]
`);
  process.exit(0);
}

if (command === "agenda") {
  const query = option("--query") || "今月の承認済み議題から、夫婦ミーティングのアジェンダを日本語で作ってください。";
  const result = await post("/v1/central/dify/chat", {
    task: "agenda",
    query,
    ...(option("--month") ? { month: option("--month") } : {})
  });
  console.log(result.answer ?? "");
  console.log(`conversation_id: ${result.conversation_id}`);
  console.log(`topic_count: ${result.topic_count}`);
  printLineNotification(result.line_notification);
} else if (command === "chat") {
  const task = option("--task");
  const query = option("--query");
  if (!["agenda", "facilitate", "summarize_agreements"].includes(task ?? "")) fail("--task must be agenda, facilitate, or summarize_agreements");
  if (!query) fail("--query is required");
  const result = await post("/v1/central/dify/chat", {
    task,
    query,
    ...(option("--month") ? { month: option("--month") } : {}),
    ...(option("--conversation-id") ? { conversation_id: option("--conversation-id") } : {})
  });
  console.log(result.answer ?? "");
  console.log(`conversation_id: ${result.conversation_id}`);
  console.log(`topic_count: ${result.topic_count}`);
  printLineNotification(result.line_notification);
} else if (command === "summarize") {
  const conversationId = option("--conversation-id");
  if (!conversationId) fail("--conversation-id is required");
  const result = await post("/v1/central/meetings/summarize", {
    conversation_id: conversationId,
    ...(option("--month") ? { month: option("--month") } : {})
  });
  console.log(`imported_count: ${result.imported_count}`);
  console.log(`deferred_count: ${result.deferred?.length ?? 0}`);
  for (const item of result.action_items ?? []) {
    console.log(`- [${item.assignee_role}] ${item.topic}: ${item.decision}${item.due_date ? ` (due ${item.due_date})` : ""}`);
  }
  printLineNotification(result.line_notification);
} else {
  fail(`unknown command: ${command}`);
}
