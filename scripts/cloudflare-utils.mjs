import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const wranglerConfigPath = path.join(repoRoot, "wrangler.jsonc");

const npxCommand = process.platform === "win32" ? "npx.cmd" : "npx";

function stripJsoncComments(text) {
  let output = "";
  let inString = false;
  let escaped = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const next = text[index + 1];

    if (inLineComment) {
      if (char === "\n") {
        inLineComment = false;
        output += char;
      }
      continue;
    }
    if (inBlockComment) {
      if (char === "*" && next === "/") {
        inBlockComment = false;
        index += 1;
      }
      continue;
    }
    if (inString) {
      output += char;
      if (escaped) {
        escaped = false;
      } else if (char === "\\") {
        escaped = true;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }
    if (char === '"') {
      inString = true;
      output += char;
      continue;
    }
    if (char === "/" && next === "/") {
      inLineComment = true;
      index += 1;
      continue;
    }
    if (char === "/" && next === "*") {
      inBlockComment = true;
      index += 1;
      continue;
    }
    output += char;
  }

  return output.replaceAll(/,\s*([}\]])/g, "$1");
}

export function readWranglerConfig() {
  return JSON.parse(stripJsoncComments(fs.readFileSync(wranglerConfigPath, "utf8")));
}

export function replaceConfigStringValue(key, value) {
  const text = fs.readFileSync(wranglerConfigPath, "utf8");
  const pattern = new RegExp(`("${key}"\\s*:\\s*")([^"]*)(")`);
  if (!pattern.test(text)) {
    throw new Error(`Could not find string config value "${key}" in wrangler.jsonc`);
  }
  fs.writeFileSync(wranglerConfigPath, text.replace(pattern, `$1${value}$3`));
}

export function runCommand(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: repoRoot,
    input: options.input,
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"]
  });
  if (result.error) throw result.error;
  const status = result.status ?? 1;
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`.trim();
  if (status !== 0 && !options.allowFailure) {
    throw new Error(`Command failed: ${command} ${args.join(" ")}\n${output}`);
  }
  return { status, stdout: result.stdout ?? "", stderr: result.stderr ?? "", output };
}

export function runWrangler(args, options = {}) {
  return runCommand(npxCommand, ["wrangler", ...args], options);
}

export function parseJsonOutput(text) {
  const trimmed = text.trim();
  const arrayIndex = trimmed.indexOf("[");
  const objectIndex = trimmed.indexOf("{");
  const startCandidates = [arrayIndex, objectIndex].filter((index) => index >= 0);
  const start = startCandidates.length ? Math.min(...startCandidates) : -1;
  if (start < 0) throw new Error(`No JSON found in command output:\n${text}`);
  return JSON.parse(trimmed.slice(start));
}

export function tail(text, lineCount = 12) {
  const lines = text.trim().split(/\r?\n/).filter(Boolean);
  return lines.slice(-lineCount).join("\n");
}
