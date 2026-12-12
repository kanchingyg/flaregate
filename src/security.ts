import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseSync } from "oxc-parser";
import type { FlaregateConfig } from "./config.ts";
import { listFiles } from "./git.ts";
import { lineOf } from "./graph.ts";
import { globToRegExp, matchesAny, parseJsonc, type StepResult } from "./util.ts";

/**
 * Deterministic, dependency-free static checks for Cloudflare Workers repos (no CVE tables).
 * Each finding is one `file:line:col message` line, so it flows through the same compact output.
 */

type Node = { type?: string; start?: number; [k: string]: unknown };

const isConstName = (n: Node): boolean =>
  n.type === "Identifier" && /^[A-Z][A-Z0-9_]*$/.test(String(n.name));

/** True when a SQL argument is built from non-constant values (template `${}` or `+`). */
function isDynamicSql(arg: Node | undefined): boolean {
  if (!arg) return false;
  if (arg.type === "TemplateLiteral") {
    const exprs = arg.expressions as Node[];
    // `${TABLE}`-style module constants are a common, safe pattern; anything else is suspect.
    return exprs.some((e) => !isConstName(e));
  }
  if (arg.type === "BinaryExpression" && arg.operator === "+") {
    const sides = [arg.left as Node, arg.right as Node];
    const isText = (n: Node): boolean =>
      (n.type === "Literal" && typeof n.value === "string") ||
      (n.type === "TemplateLiteral" && (n.expressions as Node[]).length === 0);
    return sides.some(
      (s) => isDynamicSql(s) || (!isText(s) && !isConstName(s) && s.type !== "BinaryExpression"),
    );
  }
  return false;
}

function walk(node: unknown, visit: (n: Node) => void): void {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const c of node) walk(c, visit);
    return;
  }
  const n = node as Node;
  if (typeof n.type === "string") visit(n);
  for (const [k, v] of Object.entries(n)) {
    if (k !== "parent" && v && typeof v === "object") walk(v, visit);
  }
}

const colOf = (text: string, offset: number): number => offset - text.lastIndexOf("\n", offset - 1);

/** D1 `.prepare()` with SQL built by interpolation or concatenation instead of `.bind()`. */
export function findUnboundPrepare(path: string, text: string): string[] {
  let program: unknown;
  try {
    program = parseSync(path, text).program;
  } catch {
    return [];
  }
  // `.prepare(…).bind(…)`: parameters are in use, so interpolation is query *structure*
  // (e.g. `IN (${placeholders})`), not values. Collect those prepare calls first and skip them.
  const bound = new Set<unknown>();
  walk(program, (n) => {
    if (n.type !== "CallExpression") return;
    const callee = n.callee as Node;
    if (
      callee.type === "MemberExpression" &&
      (callee.property as Node | undefined)?.name === "bind"
    ) {
      bound.add(callee.object);
    }
  });
  const out: string[] = [];
  walk(program, (n) => {
    if (n.type !== "CallExpression" || bound.has(n)) return;
    const callee = n.callee as Node;
    if (callee.type !== "MemberExpression") return;
    if ((callee.property as Node | undefined)?.name !== "prepare") return;
    const arg = (n.arguments as Node[])[0];
    if (!isDynamicSql(arg)) return;
    const at = arg?.start ?? n.start ?? 0;
    out.push(
      `${path}:${lineOf(text, at)}:${colOf(text, at)} D1 prepare() builds SQL from values; use ? placeholders + .bind()`,
    );
  });
  return out;
}

const SECRET_KEY =
  /(secret|token|passw(or)?d|api[_-]?key|private[_-]?key|credential|auth[_-]?key)/i;
const PLACEHOLDER = /^(|x+|changeme|todo|placeholder|<.*>|\$\{.*\}|example.*|dummy|test|dev)$/i;

/** Plaintext secrets in wrangler `vars` (top level and per env). */
export function findWranglerSecrets(name: string, text: string): string[] {
  const out: string[] = [];
  const flag = (key: string, value: unknown, line: number): void => {
    if (typeof value !== "string" || PLACEHOLDER.test(value.trim())) return;
    if (!SECRET_KEY.test(key)) return;
    out.push(
      `${name}:${line}:1 vars.${key} looks like a plaintext secret; use \`wrangler secret put ${key}\``,
    );
  };
  const lineOfKey = (key: string): number => {
    const i = text.search(
      new RegExp(`["']?${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["']?\\s*[:=]`),
    );
    return i === -1 ? 1 : lineOf(text, i);
  };
  if (name.endsWith(".toml")) {
    let inVars = false;
    text.split(/\r?\n/).forEach((raw, i) => {
      const line = raw.trim();
      const section = /^\[([^\]]+)\]$/.exec(line);
      if (section) {
        inVars = /(^|\.)vars$/.test((section[1] ?? "").trim());
        return;
      }
      const kv = /^([A-Za-z0-9_-]+)\s*=\s*["']([^"']*)["']/.exec(line);
      if (inVars && kv) flag(kv[1] as string, kv[2], i + 1);
    });
    return out;
  }
  let cfg: {
    vars?: Record<string, unknown>;
    env?: Record<string, { vars?: Record<string, unknown> }>;
  };
  try {
    cfg = parseJsonc(text);
  } catch {
    return out;
  }
  const scopes = [cfg.vars, ...Object.values(cfg.env ?? {}).map((e) => e?.vars)];
  for (const vars of scopes) {
    for (const [k, v] of Object.entries(vars ?? {})) flag(k, v, lineOfKey(k));
  }
  return out;
}

const LOCKFILES = ["package-lock.json", "bun.lock", "bun.lockb", "pnpm-lock.yaml", "yarn.lock"];
const DEV_VARS = /(^|\/)\.dev\.vars(\.[^/]*)?$/;
const DEV_VARS_SAFE = /\.(example|sample|template)$/;

export interface SecurityReport {
  findings: string[];
}

export function runSecurityScan(
  root: string,
  config: FlaregateConfig,
  tracked?: string[],
): SecurityReport {
  const files = tracked ?? listFiles(root);
  const findings: string[] = [];

  // 1. Tracked .dev.vars* (real local secrets committed to git).
  for (const f of files) {
    if (DEV_VARS.test(f) && !DEV_VARS_SAFE.test(f)) {
      findings.push(
        `${f}:1:1 .dev.vars file is tracked by git; remove it (git rm --cached) and gitignore it`,
      );
    }
  }

  // 2. Missing committed lockfile (npm ci / Workers Builds need one for reproducible installs).
  if (!files.some((f) => LOCKFILES.includes(f))) {
    findings.push(
      `package.json:1:1 no committed lockfile (${LOCKFILES.slice(0, 2).join(" / ")} …)`,
    );
  }

  // 3. Plaintext secrets in wrangler vars (any wrangler config in the repo).
  for (const f of files) {
    const base = f.split("/").pop() ?? "";
    if (!/^wrangler\.(jsonc?|toml)$/.test(base) || !existsSync(join(root, f))) continue;
    findings.push(...findWranglerSecrets(f, readFileSync(join(root, f), "utf8")));
  }

  // 4. D1 prepare() with interpolated SQL, in non-test sources.
  const src = config.sources.map(globToRegExp);
  const tests = config.tests.map(globToRegExp);
  for (const f of files) {
    if (!matchesAny(f, src) || matchesAny(f, tests) || f.endsWith(".d.ts")) continue;
    if (f.split("/").some((s) => s === "node_modules" || s.startsWith("."))) continue;
    let text: string;
    try {
      text = readFileSync(join(root, f), "utf8");
    } catch {
      continue;
    }
    if (!text.includes("prepare(")) continue; // cheap pre-filter before parsing
    findings.push(...findUnboundPrepare(f, text));
  }
  return { findings };
}

export type SecurityMode = "off" | "warn" | "error";

export function securityMode(config: FlaregateConfig): SecurityMode {
  const v = config.security;
  return v === false ? "off" : v === true || v === "error" ? "error" : "warn";
}

/** The `security` step for ship: warn-only by default (never blocks), blocking with `security: true`. */
export function securityStep(root: string, config: FlaregateConfig): StepResult {
  const mode = securityMode(config);
  if (mode === "off")
    return { name: "security", ok: true, skipped: true, ms: 0, output: "disabled" };
  const start = performance.now();
  const { findings } = runSecurityScan(root, config);
  const ms = performance.now() - start;
  if (findings.length === 0) return { name: "security", ok: true, ms, output: "" };
  const output = findings.join("\n");
  return mode === "error"
    ? { name: "security", ok: false, ms, output }
    : { name: "security", ok: true, warn: true, ms, output };
}
