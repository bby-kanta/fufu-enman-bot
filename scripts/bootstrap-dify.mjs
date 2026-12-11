#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { writeDifyDsl } from "./build-dify-dsl.mjs";

const appName = "夫婦共有Bot";
const appDescription =
  "夫婦の月次ミーティングを支援する共有Bot。approved議題だけを使い、個人Botの会話履歴は参照しない。";
const workspaceIdOverride = process.env.DIFY_WORKSPACE_ID;
const webappEnabled = process.env.DIFY_WEBAPP_ENABLED === "true";

function difyctlPath() {
  const local = resolve(homedir(), ".local/bin/difyctl");
  return process.env.DIFYCTL_PATH ?? local;
}

function runDify(args, input) {
  const commandArgs = [...args];
  const options = { encoding: "utf8" };
  if (input !== undefined) {
    commandArgs.push("--input", "@-");
    options.input = JSON.stringify(input);
  }
  commandArgs.push("--json");
  const result = spawnSync(difyctlPath(), commandArgs, options);
  const stdout = result.stdout?.trim() ?? "";
  const stderr = result.stderr?.trim() ?? "";
  if (result.status !== 0) {
    throw new Error(
      `difyctl ${args.join(" ")} failed\n${stderr || stdout || `exit status ${result.status}`}`,
    );
  }
  if (!stdout) return {};
  try {
    return JSON.parse(stdout);
  } catch (error) {
    throw new Error(`difyctl ${args.join(" ")} returned non-JSON output: ${stdout.slice(0, 500)}`);
  }
}

function listApps() {
  const result = runDify(["get", "console_app"]);
  return result.data ?? [];
}

function createApp(workspaceId) {
  const result = runDify(["create", "console_app", "advanced_chat"], {
    workspace_id: workspaceId,
    name: appName,
    description: appDescription,
    icon: "🤝",
    icon_background: "#E0F2FE",
    icon_type: "emoji",
  });
  const id = result.id ?? result.app_id ?? result.data?.id;
  if (!id) throw new Error(`create app response did not include an id: ${JSON.stringify(result)}`);
  return id;
}

function exportDraft(appId) {
  return runDify(["export", "console_app", "dsl"], { app_id: appId });
}

function newestNamedVersion(appId) {
  const result = runDify(["get", "console_app", "version"], {
    app_id: appId,
    limit: 1,
    named_only: true,
  });
  const rows = result.data ?? result.items ?? result.versions ?? [];
  return rows[0];
}

function main() {
  const dslPath = writeDifyDsl();
  const yaml = readFileSync(dslPath, "utf8");
  const digest = createHash("sha256").update(yaml).digest("hex");
  const versionName = `dsl-${digest.slice(0, 8)}`;

  const account = runDify(["describe", "account"]);
  const workspaceId = workspaceIdOverride ?? account.default_workspace_id ?? account.workspaces?.[0]?.id;
  if (!workspaceId) throw new Error("No Dify workspace found for the logged-in account");

  let apps = listApps();
  let matches = apps.filter((app) => app.name === appName);
  if (matches.length > 1) {
    throw new Error(`Multiple Dify apps named ${appName}; refusing to choose one`);
  }

  let appId = matches[0]?.id;
  let created = false;
  if (!appId) {
    appId = createApp(workspaceId);
    created = true;
  }

  const beforeExport = exportDraft(appId);
  if (!beforeExport.draft_hash) throw new Error("Dify draft export did not include draft_hash");

  const check = runDify(["check", "console_app", "dsl"], {
    app_id: appId,
    yaml_content: yaml,
  });
  if (!check.valid) {
    throw new Error(`Dify DSL check failed: ${JSON.stringify(check.issues ?? check)}`);
  }

  const imported = runDify(["import", "console_app", "dsl"], {
    app_id: appId,
    mode: "yaml-content",
    yaml_content: yaml,
    draft_hash: beforeExport.draft_hash,
  });
  if (imported.status !== "completed") {
    throw new Error(`Dify DSL import did not complete: ${JSON.stringify(imported)}`);
  }

  const latest = newestNamedVersion(appId);
  let publishAction = "skipped";
  let publishResult = null;
  if (latest?.marked_name !== versionName) {
    publishResult = runDify(["publish", "console_app"], {
      app_id: appId,
      marked_name: versionName,
      marked_comment: `sha256:${digest}`,
    });
    publishAction = "published";
  }

  const serviceApi = runDify(["set", "service_api"], {
    app_id: appId,
    enabled: true,
  });
  const webapp = runDify(["set", "webapp", "advanced_chat"], {
    app_id: appId,
    enabled: webappEnabled,
  });
  const serviceApiState = runDify(["describe", "service_api"], { app_id: appId });
  const webappState = runDify(["describe", "webapp", "advanced_chat"], { app_id: appId });

  console.log(
    JSON.stringify(
      {
        ok: true,
        app: {
          id: appId,
          name: appName,
          created,
        },
        dsl: {
          path: dslPath,
          sha256: digest,
          version_name: versionName,
          check: "valid",
          import: imported.status,
        },
        publish: {
          action: publishAction,
          result: publishResult,
        },
        service_api: serviceApiState.enabled ? serviceApiState : serviceApi,
        webapp: {
          enabled: webappState.enabled ?? webapp.enabled ?? webappEnabled,
        },
        manual_next_step:
          "Dify Cloud server 1.20 does not expose Service API key management through difyctl. Create/copy the app API key once in the Dify console, then store it as the Workers DIFY_API_KEY secret.",
      },
      null,
      2,
    ),
  );
}

main();
