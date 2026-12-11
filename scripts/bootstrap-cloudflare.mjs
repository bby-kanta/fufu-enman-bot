#!/usr/bin/env node
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  parseJsonOutput,
  readWranglerConfig,
  replaceConfigStringValue,
  runCommand,
  runWrangler,
  tail
} from "./cloudflare-utils.mjs";

function step(message) {
  console.log(`\n==> ${message}`);
}

function fail(message) {
  console.error(`\nERROR: ${message}`);
  process.exit(1);
}

function printTail(result, lineCount = 10) {
  const text = tail(result.output, lineCount);
  if (text) console.log(text);
}

let config = readWranglerConfig();
const workerName = config.name;
const accountId = config.account_id;
const d1Bindings = config.d1_databases ?? [];

if (!workerName) fail("wrangler.jsonc に name がありません。");
if (!accountId) fail("wrangler.jsonc に account_id がありません。意図しないアカウントへのデプロイを防ぐため必須にしています。");
if (d1Bindings.length !== 1) fail("wrangler.jsonc の d1_databases は1件だけを想定しています。");

const dbName = d1Bindings[0].database_name;
if (!dbName) fail("wrangler.jsonc の d1_databases[0].database_name がありません。");

step("Wranglerログインとアカウント確認");
const whoami = runWrangler(["whoami"], { allowFailure: true });
if (whoami.status !== 0) {
  fail("Wranglerにログインできません。先に `npx wrangler login` を実行してください。");
}
if (!whoami.output.includes(accountId)) {
  fail(`wrangler.jsonc の account_id (${accountId}) とログイン中のアカウントが一致しません。`);
}
console.log(`account_id ok: ${accountId}`);

step("D1データベース確認");
const listResult = runWrangler(["d1", "list", "--json"]);
const databases = parseJsonOutput(listResult.stdout);
if (!Array.isArray(databases)) fail("`wrangler d1 list --json` の出力を配列として解釈できませんでした。");
let database = databases.find((item) => item.name === dbName);
let databaseId = database?.uuid ?? database?.id ?? database?.database_id;

if (!database) {
  console.log(`${dbName} がないため APAC に作成します。`);
  const createResult = runWrangler(["d1", "create", dbName, "--location", "apac"]);
  printTail(createResult, 16);
  const output = `${createResult.stdout}\n${createResult.stderr}`;
  const match = output.match(/database_id\s*=\s*"([0-9a-f-]+)"/i) ?? output.match(/"database_id"\s*:\s*"([0-9a-f-]+)"/i);
  if (!match) fail("D1作成出力から database_id を取得できませんでした。wrangler.jsonc を手動確認してください。");
  databaseId = match[1];
  replaceConfigStringValue("database_id", databaseId);
  console.log(`wrangler.jsonc database_id updated: ${databaseId}`);
} else {
  console.log(`${dbName} exists: ${databaseId}`);
  if (d1Bindings[0].database_id !== databaseId) {
    replaceConfigStringValue("database_id", databaseId);
    console.log(`wrangler.jsonc database_id updated: ${databaseId}`);
  }
}

config = readWranglerConfig();

step("D1マイグレーション適用");
const migrationResult = runWrangler(["d1", "migrations", "apply", dbName, "--remote", "--force"]);
printTail(migrationResult, 10);

step("Workers secrets確認");
const requiredSecrets = config.secrets?.required ?? [];
const secretsToUpload = {};
if (!requiredSecrets.length) {
  console.log("required secrets はありません。");
} else {
  const secretListResult = runWrangler(["secret", "list"], { allowFailure: true });
  let existingNames = new Set();
  if (secretListResult.status === 0) {
    const existingSecrets = parseJsonOutput(secretListResult.stdout);
    existingNames = new Set(Array.isArray(existingSecrets) ? existingSecrets.map((item) => item.name) : []);
  } else {
    const lowerOutput = secretListResult.output.toLowerCase();
    const workerMissing = lowerOutput.includes("worker") && lowerOutput.includes("not found");
    if (!workerMissing) {
      fail(`Workers secrets一覧を取得できませんでした。\n${secretListResult.output}`);
    }
    console.log("Workerがまだ存在しないため、required secretsは初回deploy時に --secrets-file で登録します。");
  }

  for (const secretName of requiredSecrets) {
    if (existingNames.has(secretName)) {
      console.log(`${secretName}: exists`);
      continue;
    }
    if (secretName !== "CENTRAL_API_KEY") {
      if (!process.env[secretName]) {
        fail(`${secretName} がありません。値の生成方法を自動判断できません。環境変数 ${secretName} に値を設定して bootstrap を再実行するか、deploy済みWorkerでは wrangler secret put で登録してください。`);
      }
      secretsToUpload[secretName] = process.env[secretName];
      console.log(`${secretName}: read from environment; the value will not be printed`);
      continue;
    }
    secretsToUpload[secretName] = randomBytes(48).toString("base64url");
    console.log(`${secretName}: generated in memory; the value will not be printed`);
  }
}

step("Workerデプロイ");
const deployArgs = ["deploy"];
let secretsDirectory = null;
if (Object.keys(secretsToUpload).length) {
  secretsDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "fufu-enman-secrets-"));
  const secretsFile = path.join(secretsDirectory, "secrets.json");
  fs.writeFileSync(secretsFile, JSON.stringify(secretsToUpload), { mode: 0o600 });
  deployArgs.push("--secrets-file", secretsFile);
}
try {
  const deployResult = runWrangler(deployArgs);
  printTail(deployResult, 14);
} finally {
  if (secretsDirectory) fs.rmSync(secretsDirectory, { recursive: true, force: true });
}

if (requiredSecrets.length) {
  const verifySecretsResult = runWrangler(["secret", "list"], { allowFailure: true });
  if (verifySecretsResult.status !== 0) {
    fail(`デプロイ後のWorkers secrets確認に失敗しました。\n${verifySecretsResult.output}`);
  }
  const verifiedSecrets = parseJsonOutput(verifySecretsResult.stdout);
  const verifiedNames = new Set(Array.isArray(verifiedSecrets) ? verifiedSecrets.map((item) => item.name) : []);
  const missingAfterDeploy = requiredSecrets.filter((secretName) => !verifiedNames.has(secretName));
  if (missingAfterDeploy.length) {
    fail(`デプロイ後もrequired secretsが不足しています: ${missingAfterDeploy.join(", ")}`);
  }
  console.log("required secrets verified");
}

step("公開API smoke test");
const smokeResult = runCommand(process.execPath, ["scripts/smoke-remote.mjs"], { allowFailure: true });
console.log(smokeResult.output);
if (smokeResult.status !== 0) {
  fail("smoke test に失敗しました。公開URL・デプロイ状態・Cloudflare側遮断を確認してください。");
}

step("connector token登録状態の確認");
const tokenStatusSql = `
SELECT u.role, COUNT(ct.id) AS active_tokens
FROM users u
LEFT JOIN connector_tokens ct ON ct.user_id = u.id AND ct.revoked_at IS NULL
GROUP BY u.role
ORDER BY u.role;
`.trim();
const tokenStatusResult = runWrangler(
  ["d1", "execute", dbName, "--remote", "--json", "--command", tokenStatusSql],
  { allowFailure: true }
);
const missingTokenRoles = [];
if (tokenStatusResult.status === 0) {
  try {
    const rows = parseJsonOutput(tokenStatusResult.stdout)?.[0]?.results ?? [];
    const counts = new Map(rows.map((row) => [row.role, row.active_tokens]));
    for (const role of ["wife", "husband"]) {
      const count = counts.get(role) ?? 0;
      console.log(`${role}: active connector tokens=${count}`);
      if (count === 0) missingTokenRoles.push(role);
    }
  } catch (error) {
    console.log(`token status query was successful but output could not be parsed: ${error instanceof Error ? error.message : error}`);
  }
} else {
  console.log("token status query failed; skipping this non-critical check");
}

console.log("\nBootstrap complete.");
console.log(`Worker: ${config.vars?.PUBLIC_URL ?? "(PUBLIC_URL missing)"}`);
if (missingTokenRoles.length) {
  console.log("\n次にconnector tokenを発行してください。平文トークンはGitにも docs にも保存しません。");
  for (const role of missingTokenRoles) {
    const displayName = role === "wife" ? "妻" : "夫";
    console.log(`  npm run token:create -- --role ${role} --name ${displayName} --remote`);
  }
} else {
  console.log("妻・夫のconnector tokenは登録済みです。平文トークンが必要な場合はMuseのSecure Credentials Storeを確認するか、失効後に再発行してください。");
}
