#!/usr/bin/env node
import { readWranglerConfig } from "./cloudflare-utils.mjs";

const config = readWranglerConfig();
const baseUrl = config.vars?.PUBLIC_URL?.replace(/\/$/, "");

if (!baseUrl || baseUrl.includes("example.com")) {
  console.error("PUBLIC_URL is not configured in wrangler.jsonc");
  process.exit(2);
}

const checks = [];
function check(name, ok, detail = "") {
  checks.push({ name, ok, detail });
  if (!ok) {
    console.error(`FAIL ${name}${detail ? `: ${detail}` : ""}`);
  } else {
    console.log(`ok   ${name}`);
  }
}

async function fetchChecked(path, options = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    ...options,
    headers: {
      "user-agent": "fufu-enman-smoke/0.1",
      ...(options.headers ?? {})
    }
  });
  const text = await response.text();
  return { response, text };
}

try {
  const health = await fetchChecked("/health");
  check("health endpoint status", health.response.status === 200, `status=${health.response.status}`);
  const healthJson = health.response.status === 200 ? JSON.parse(health.text) : {};
  check("health endpoint body", healthJson.ok === true && healthJson.service === config.name);

  const openapi = await fetchChecked("/openapi.json");
  check("openapi endpoint status", openapi.response.status === 200, `status=${openapi.response.status}`);
  const openapiJson = openapi.response.status === 200 ? JSON.parse(openapi.text) : {};
  check("openapi server url", openapiJson.servers?.[0]?.url === baseUrl, openapiJson.servers?.[0]?.url ?? "missing");
  check("openapi exposes whoami", Boolean(openapiJson.paths?.["/v1/whoami"]));
  check("openapi does not expose approval mutation", !Object.keys(openapiJson.paths ?? {}).some((path) => path.startsWith("/approve/")));

  const llms = await fetchChecked("/llms.txt");
  check("llms.txt endpoint status", llms.response.status === 200, `status=${llms.response.status}`);
  check("llms.txt prohibits automated approval", llms.text.includes("Do not call, automate, or assist submission of the approval URL"));

  for (const [role, envName] of [["wife", "WIFE_CONNECTOR_TOKEN"], ["husband", "HUSBAND_CONNECTOR_TOKEN"]]) {
    const token = process.env[envName];
    if (!token) {
      console.log(`skip ${role} whoami (${envName} not set)`);
      continue;
    }
    const whoami = await fetchChecked("/v1/whoami", {
      headers: { authorization: `Bearer ${token}` }
    });
    check(`${role} whoami status`, whoami.response.status === 200, `status=${whoami.response.status}`);
    if (whoami.response.status === 200) {
      const body = JSON.parse(whoami.text);
      check(`${role} whoami role`, body.role === role, body.role);
      check(`${role} whoami does not leak token`, !whoami.text.includes(token));
    }
  }

  if (process.env.CENTRAL_API_KEY) {
    const central = await fetchChecked("/v1/central/shared-topics", {
      headers: { authorization: `Bearer ${process.env.CENTRAL_API_KEY}` }
    });
    check("central list status", central.response.status === 200, `status=${central.response.status}`);
    if (central.response.status === 200) {
      const body = JSON.parse(central.text);
      check("central list is approved-only", body.privacy?.approved_only === true);
      check("central response omits pending flag", body.privacy?.includes_pending_topics === false);
    }
  } else {
    console.log("skip central shared-topics (CENTRAL_API_KEY not set)");
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}

if (checks.some((item) => !item.ok)) {
  process.exitCode = 1;
} else if (process.exitCode !== 1) {
  console.log(`remote smoke ok: ${baseUrl}`);
}
