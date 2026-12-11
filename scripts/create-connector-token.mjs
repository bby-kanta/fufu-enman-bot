#!/usr/bin/env node
import { createHash, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";

function usage() {
  console.error(`Usage:
  node scripts/create-connector-token.mjs --role wife --name 妻 [--local|--remote] [--db fufu-enman-db]

Without --local/--remote this only prints SQL. With one of them, it inserts/updates the user and token hash through wrangler.
The plaintext token is printed once and must be pasted only into Muse's Secure Credentials Store.`);
  process.exit(2);
}

function argValue(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function sqlString(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

const role = argValue("--role");
const displayName = argValue("--name") ?? (role === "wife" ? "妻" : "夫");
const db = argValue("--db") ?? "fufu-enman-db";
const local = process.argv.includes("--local");
const remote = process.argv.includes("--remote");
if (!["wife", "husband"].includes(role ?? "")) usage();
if (local && remote) usage();

const token = `feb_${randomBytes(32).toString("base64url")}`;
const tokenHash = createHash("sha256").update(token).digest("hex");
const tokenId = `ctoken_${randomBytes(12).toString("base64url")}`;
const userId = `user_${role}`;
const now = Math.floor(Date.now() / 1000);

const sql = `
INSERT INTO users (id, role, display_name, created_at, updated_at)
VALUES (${sqlString(userId)}, ${sqlString(role)}, ${sqlString(displayName)}, ${now}, ${now})
ON CONFLICT(role) DO UPDATE SET display_name = excluded.display_name, updated_at = excluded.updated_at;
INSERT INTO connector_tokens (id, user_id, token_hash, label, created_at)
VALUES (${sqlString(tokenId)}, ${sqlString(userId)}, ${sqlString(tokenHash)}, ${sqlString(`Muse ${displayName}`)}, ${now});
`.trim();

if (local || remote) {
  const mode = local ? "--local" : "--remote";
  execFileSync("npx", ["wrangler", "d1", "execute", db, mode, "--command", sql], { stdio: "inherit" });
  console.error(`\nInserted token hash into ${db} (${mode}).`);
} else {
  console.error("\nSQL to insert manually:\n");
  console.error(sql);
}

console.log(`\n${role} connector token (copy once, then store only in Muse Secure Credentials Store):\n${token}\n`);
