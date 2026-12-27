/** One-shot Claude Code call. No session, no daemon. stdout is the result; stderr is diagnostics. */

/** modelUsage in JSON output is documented from this CLI release. Older builds warn and still run. */
const MIN_CLAUDE_VERSION: readonly [number, number, number] = [2, 1, 182];
/** Opus 5.5. High reasoning is the effort level below, not a separate model id. */
const MODEL = "claude-opus-5-5";
const EFFORT = "high";

const EXIT_OK = 0;
const EXIT_RUN = 1;
const EXIT_INPUT = 2;
const EXIT_PIN = 4;

type Capture = { stdout: string; stderr: string; code: number };

function capture(cmd: string[]): Capture {
  let proc;
  try {
    proc = Bun.spawnSync({ cmd, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  } catch (error) {
    const message = error instanceof Error ? error.message : "spawn failed";
    return { stdout: "", stderr: message, code: EXIT_PIN };
  }
  const decode = (bytes: Uint8Array | null) => new TextDecoder().decode(bytes ?? new Uint8Array());
  return {
    stdout: decode(proc.stdout),
    stderr: decode(proc.stderr),
    code: proc.exitCode ?? EXIT_RUN,
  };
}

function parseArgs(argv: string[]): { model: string; prompt: string } | null {
  let model = "";
  let prompt = "";
  let sawModel = false;
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = argv[i + 1];
    if ((flag === "--model" || flag === "--prompt") && (value === undefined || value.startsWith("--"))) return null;
    if (flag === "--model") {
      model = value ?? "";
      sawModel = true;
      i += 1;
    } else if (flag === "--prompt") {
      prompt = value ?? "";
      i += 1;
    } else return null;
  }
  if (prompt === "") return null;
  if (sawModel && (model === "" || /\s/.test(model))) return null;
  if (!sawModel) model = MODEL;
  return { model, prompt };
}

function parseVersion(text: string): [number, number, number] | null {
  const match = text.match(/(\d+)\.(\d+)\.(\d+)/);
  if (match === null) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function versionBelowMinimum(version: [number, number, number]): boolean {
  for (let i = 0; i < MIN_CLAUDE_VERSION.length; i += 1) {
    const floor = MIN_CLAUDE_VERSION[i] ?? 0;
    if (version[i] === floor) continue;
    return version[i] < floor;
  }
  return false;
}

function effortFlagRejected(stderr: string, code: number): boolean {
  if (code === 0) return false;
  return /unknown option[^\n]*--effort|unexpected argument[^\n]*--effort|--effort[^\n]*(not supported|invalid)/i.test(stderr);
}

function servedModels(payload: Record<string, unknown>): string[] | null {
  const usage = payload.modelUsage;
  if (usage === null || typeof usage !== "object" || Array.isArray(usage)) return null;
  return Object.keys(usage);
}

function fail(code: number, message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(code);
}

function readPayload(stdout: string): Record<string, unknown> | null {
  try {
    const payload = JSON.parse(stdout) as unknown;
    if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return null;
    return payload as Record<string, unknown>;
  } catch {
    return null;
  }
}

const args = parseArgs(process.argv.slice(2));
if (args === null) {
  fail(EXIT_INPUT, "usage: bun scripts/claude-oneshot.ts [--model <id>] --prompt <text>");
}

if ((process.env.CLAUDECODE ?? "").length > 0) {
  fail(EXIT_RUN, "claude-oneshot must run outside a Claude Code session");
}

const version = capture(["claude", "--version"]);
if (version.code !== 0) {
  fail(EXIT_RUN, `claude --version failed: ${(version.stdout || version.stderr).trim()}`);
}
const installed = parseVersion(`${version.stdout}\n${version.stderr}`);
const minimum = MIN_CLAUDE_VERSION.join(".");
if (installed === null) {
  process.stderr.write(`claude version was not parsed; minimum ${minimum} not enforced\n`);
} else if (versionBelowMinimum(installed)) {
  process.stderr.write(`claude ${installed.join(".")} is below minimum ${minimum}; continuing\n`);
}

const base = ["--bare", "-p", args.prompt, "--model", args.model, "--output-format", "json"];
let run = capture(["claude", ...base, "--effort", EFFORT]);
if (effortFlagRejected(run.stderr, run.code)) {
  process.stderr.write("effort flag rejected; continued without it\n");
  run = capture(["claude", ...base]);
}

if (run.stderr.trim() !== "") process.stderr.write(run.stderr.endsWith("\n") ? run.stderr : `${run.stderr}\n`);

if (run.code !== 0) fail(EXIT_RUN, `claude exited ${run.code}`);

const payload = readPayload(run.stdout);
if (payload === null) fail(EXIT_INPUT, "claude stdout was not a JSON object");
if (payload.is_error === true) fail(EXIT_RUN, "claude reported is_error");

const served = servedModels(payload);
if (served === null || served.length !== 1 || served[0] !== args.model) {
  fail(EXIT_PIN, `model pin failed: requested ${args.model}, served ${served?.join(",") || "none"}`);
}

if (!("result" in payload)) fail(EXIT_INPUT, "claude JSON has no result");
const result = payload.result;
const text = typeof result === "string" ? result : JSON.stringify(result);
process.stdout.write(text.endsWith("\n") ? text : `${text}\n`);
process.exit(EXIT_OK);
