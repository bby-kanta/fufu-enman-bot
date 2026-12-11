#!/usr/bin/env node
import { execFileSync } from "node:child_process";

function usage() {
  console.error(`Usage:
  node scripts/revoke-connector-token.mjs --role wife [--local|--remote] [--db fufu-enman-db]

Revokes all active connector tokens for the user role. Issue a replacement token first if needed.`);
  process.exit(2);
}

function argValue(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const role = argValue("--role");
const db = argValue("--db") ?? "fufu-enman-db";
const local = process.argv.includes("--local");
const remote = process.argv.includes("--remote");
if (!["wife", "husband"].includes(role ?? "")) usage();
if (local && remote) usage();

const now = Math.floor(Date.now() / 1000);
const sql = `UPDATE connector_tokens SET revoked_at = ${now} WHERE user_id = 'user_${role}' AND revoked_at IS NULL;`;

if (local || remote) {
  const mode = local ? "--local" : "--remote";
  execFileSync("npx", ["wrangler", "d1", "execute", db, mode, "--command", sql], { stdio: "inherit" });
  console.log(`\nRevoked active ${role} connector tokens in ${db} (${mode}).`);
} else {
  console.log(`\nSQL to revoke manually:\n\n${sql}\n`);
}
