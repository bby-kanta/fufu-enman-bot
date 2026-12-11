#!/usr/bin/env node
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";

const users = [
  ["wife", "妻", "feb_dev_wife_token"],
  ["husband", "夫", "feb_dev_husband_token"]
];
const now = Math.floor(Date.now() / 1000);
const statements = [];

for (const [role, name, token] of users) {
  const hash = createHash("sha256").update(token).digest("hex");
  statements.push(`INSERT INTO users (id, role, display_name, created_at, updated_at) VALUES ('user_${role}', '${role}', '${name}', ${now}, ${now}) ON CONFLICT(role) DO UPDATE SET display_name = excluded.display_name, updated_at = excluded.updated_at;`);
  statements.push(`INSERT OR IGNORE INTO connector_tokens (id, user_id, token_hash, label, created_at) VALUES ('ctoken_dev_${role}', 'user_${role}', '${hash}', 'local dev ${name}', ${now});`);
}

const sql = statements.join("\n");
execFileSync("npx", ["wrangler", "d1", "migrations", "apply", "fufu-enman-db", "--local", "--force"], { stdio: "inherit" });
execFileSync("npx", ["wrangler", "d1", "execute", "fufu-enman-db", "--local", "--command", sql], { stdio: "inherit" });
console.log("\nLocal development tokens:");
for (const [role, , token] of users) console.log(`${role}: ${token}`);
