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
if (!centralKey) {
  fail("CENTRAL_API_KEY がありません。環境変数または .dev.vars に設定してください。値は出力しないでください。");
}

const [command, ...args] = process.argv.slice(2);
function option(name) {
  const index = args.indexOf(name);
  if (index === -1) return undefined;
  return args[index + 1];
}

function maskTargetId(value) {
  if (!value || value.length <= 10) return value;
  return `${value.slice(0, 4)}…${value.slice(-4)}`;
}

async function request(path, init = {}) {
  let response;
  try {
    response = await fetch(`${publicUrl}${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${centralKey}`,
        ...(init.body ? { "content-type": "application/json" } : {}),
        ...(init.headers ?? {})
      }
    });
  } catch (error) {
    fail(`request to ${publicUrl}${path} failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  const text = await response.text();
  let body;
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = { raw: text };
  }
  return { response, body };
}

async function listTargets() {
  const { response, body } = await request("/v1/central/line/targets");
  if (!response.ok) fail(`target list failed: HTTP ${response.status} ${JSON.stringify(body)}`);
  return body.targets ?? [];
}

function printTargets(targets) {
  if (!targets.length) {
    console.log("LINE group targets はまだありません。Botを夫婦グループへ追加し、グループで任意のメッセージを送ってください。");
    return;
  }
  for (const target of targets) {
    console.log(`${target.active ? "[active]" : "[inactive]"} ${target.id} target=${maskTargetId(target.target_id)} last_seen=${target.last_seen_at}`);
  }
}

function selectTarget(targets, { activeOnly = false } = {}) {
  const id = option("--id");
  if (id) {
    const target = targets.find((item) => item.id === id);
    if (!target) fail(`target not found: ${id}`);
    return target;
  }
  const candidates = activeOnly ? targets.filter((item) => item.active) : targets;
  if (candidates.length === 1) return candidates[0];
  fail("--id を指定してください。`npm run line:admin -- list` で対象を確認できます。");
}

if (!command || ["help", "--help", "-h"].includes(command)) {
  console.log(`Usage:
  npm run line:admin -- list
  npm run line:admin -- activate [--id linetarget_...]
  npm run line:admin -- deactivate [--id linetarget_...]
  npm run line:admin -- test [--text "メッセージ"]
`);
  process.exit(0);
}

if (command === "list") {
  printTargets(await listTargets());
} else if (command === "activate" || command === "deactivate") {
  const targets = await listTargets();
  const target = selectTarget(targets, { activeOnly: command === "deactivate" });
  const { response, body } = await request(`/v1/central/line/targets/${target.id}/${command}`, { method: "POST" });
  if (!response.ok) fail(`${command} failed: HTTP ${response.status} ${JSON.stringify(body)}`);
  console.log(`${command}d: ${target.id} target=${maskTargetId(target.target_id)}`);
} else if (command === "test") {
  const text = option("--text") || "LINE通知テストです。夫婦共有Botからの投稿設定ができました。";
  const { response, body } = await request("/v1/central/line/test", {
    method: "POST",
    body: JSON.stringify({ text })
  });
  if (!response.ok) fail(`test push failed: HTTP ${response.status} ${JSON.stringify(body)}`);
  console.log("LINE test push sent.");
} else {
  fail(`unknown command: ${command}`);
}
