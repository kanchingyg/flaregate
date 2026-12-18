import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { parseSync } from "oxc-parser";
import type { FlaregateConfig } from "./config.ts";
import { listFiles } from "./git.ts";
import { buildGraph, closure, type Graph, lineOf } from "./graph.ts";
import { globToRegExp, matchesAny, parseJsonc, type StepResult } from "./util.ts";

/**
 * Deterministic, dependency-free static checks for Cloudflare Workers repos (no CVE tables).
 * Each finding is one `file:line:col message` line plus an agent-facing fix that would pass ship.
 */

type Node = { type?: string; start?: number; [k: string]: unknown };

export interface SecurityFinding {
  /** `file:line:col message` */
  message: string;
  /** Concrete patch sketch for an agent to apply. */
  fix: string;
  /** How to prove with @cloudflare/vitest-plugin / Miniflare. */
  prove: string;
}

const PROVE_VITEST =
  "Prove with @cloudflare/vitest-plugin: cloudflareTest({ wrangler: { configPath: './wrangler.jsonc' }, remoteBindings: false, miniflare: { bindings: { /* synthetic */ } } }) and exports.default.fetch / env + createExecutionContext; keep D1 parameterized.";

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
export function findUnboundPrepare(path: string, text: string): SecurityFinding[] {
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
  const out: SecurityFinding[] = [];
  walk(program, (n) => {
    if (n.type !== "CallExpression" || bound.has(n)) return;
    const callee = n.callee as Node;
    if (callee.type !== "MemberExpression") return;
    if ((callee.property as Node | undefined)?.name !== "prepare") return;
    const arg = (n.arguments as Node[])[0];
    if (!isDynamicSql(arg)) return;
    const at = arg?.start ?? n.start ?? 0;
    out.push({
      message: `${path}:${lineOf(text, at)}:${colOf(text, at)} D1 prepare() builds SQL from values; use ? placeholders + .bind()`,
      fix: `Replace interpolated SQL with placeholders, e.g. db.prepare('SELECT * FROM t WHERE id = ?').bind(id). Never concatenate user input into the SQL string.`,
      prove: PROVE_VITEST,
    });
  });
  return out;
}

const SECRET_KEY =
  /(secret|token|passw(or)?d|api[_-]?key|private[_-]?key|credential|auth[_-]?key)/i;
const PLACEHOLDER = /^(|x+|changeme|todo|placeholder|<.*>|\$\{.*\}|example.*|dummy|test|dev)$/i;

/** Plaintext secrets in wrangler `vars` (top level and per env). */
export function findWranglerSecrets(name: string, text: string): SecurityFinding[] {
  const out: SecurityFinding[] = [];
  const flag = (key: string, value: unknown, line: number): void => {
    if (typeof value !== "string" || PLACEHOLDER.test(value.trim())) return;
    if (!SECRET_KEY.test(key)) return;
    out.push({
      message: `${name}:${line}:1 vars.${key} looks like a plaintext secret; use \`wrangler secret put ${key}\``,
      fix: `Remove vars.${key} from ${name}. Run \`wrangler secret put ${key}\` (and set it in Workers Builds secrets). Keep only non-secret config in vars.`,
      prove: PROVE_VITEST,
    });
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

/** Module-level `let`/`var` that looks like per-request mutable isolate state. */
export function findModuleMutableState(path: string, text: string): SecurityFinding[] {
  let program: unknown;
  try {
    program = parseSync(path, text).program;
  } catch {
    return [];
  }
  const out: SecurityFinding[] = [];
  const body = (program as { body?: Node[] }).body ?? [];
  for (const stmt of body) {
    if (stmt.type !== "VariableDeclaration") continue;
    if (stmt.kind !== "let" && stmt.kind !== "var") continue;
    for (const d of stmt.declarations as Node[]) {
      const id = d.id as Node | undefined;
      const name = id?.type === "Identifier" ? String(id.name) : "";
      if (!name || /^[A-Z0-9_]+$/.test(name)) continue; // CONST-like skipped
      // Skip obvious module caches that are Maps/Sets initialized empty — still warn on object/array
      // holding request-ish names.
      if (!/(cache|session|user|request|state|ctx|context|auth)/i.test(name)) continue;
      const at = (stmt.start as number | undefined) ?? 0;
      out.push({
        message: `${path}:${lineOf(text, at)}:${colOf(text, at)} module-level mutable '${name}' may leak across requests in a Worker isolate`,
        fix: `Move '${name}' inside the request handler (or into a Durable Object / per-request context). Do not keep user/session state in module scope.`,
        prove: PROVE_VITEST,
      });
    }
  }
  return out;
}

/** `fetch(variable)` where the URL is clearly request-derived (req.url, searchParams, etc.). */
export function findUserControlledFetch(path: string, text: string): SecurityFinding[] {
  let program: unknown;
  try {
    program = parseSync(path, text).program;
  } catch {
    return [];
  }
  const out: SecurityFinding[] = [];
  walk(program, (n) => {
    if (n.type !== "CallExpression") return;
    const callee = n.callee as Node;
    if (callee.type !== "Identifier" || callee.name !== "fetch") return;
    const arg = (n.arguments as Node[])[0];
    if (!arg) return;
    const snippet = text.slice(arg.start ?? 0, (arg.start ?? 0) + 80);
    if (
      !/(request\.url|req\.url|url\.searchParams|new URL\([^)]*request|headers\.get\()/i.test(
        snippet,
      )
    )
      return;
    const at = arg.start ?? n.start ?? 0;
    out.push({
      message: `${path}:${lineOf(text, at)}:${colOf(text, at)} fetch() URL looks request-derived (SSRF risk); allowlist hosts or use a fixed origin`,
      fix: `Do not pass request.url / user query strings straight to fetch(). Parse, allowlist the hostname (or use a fixed API base), then build the outbound URL.`,
      prove: PROVE_VITEST,
    });
  });
  return out;
}

const NODE_IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*)["']node:[\w/]+["']/;

/** `main` and `compatibility_flags` of one wrangler config (json/jsonc/toml). */
function wranglerCompat(rel: string, text: string): { main?: string; flags: string[] } {
  const at = (m: string): string => posix.normalize(posix.join(posix.dirname(rel), m));
  if (rel.endsWith(".toml")) {
    const main = /^\s*main\s*=\s*["']([^"']+)["']/m.exec(text)?.[1];
    const raw = /^\s*compatibility_flags\s*=\s*\[([^\]]*)\]/m.exec(text)?.[1] ?? "";
    return {
      ...(main ? { main: at(main) } : {}),
      flags: [...raw.matchAll(/["']([^"']+)["']/g)].map((m) => m[1] as string),
    };
  }
  try {
    const cfg = parseJsonc<{ main?: string; compatibility_flags?: string[] }>(text);
    return { ...(cfg.main ? { main: at(cfg.main) } : {}), flags: cfg.compatibility_flags ?? [] };
  } catch {
    return { flags: [] };
  }
}

/**
 * The Workers Vitest plugin injects `nodejs_compat` during tests, so code that imports `node:*`
 * passes tests and then fails on deploy when the wrangler config lacks the flag.
 * Looks only at files reachable from the Worker's `main`.
 */
export function findMissingNodeCompat(
  rel: string,
  text: string,
  graph: Graph,
  read: (f: string) => string,
): SecurityFinding[] {
  const { main, flags } = wranglerCompat(rel, text);
  if (!main || flags.some((f) => f === "nodejs_compat" || f === "nodejs_compat_v2")) return [];
  for (const f of [...closure([main], graph.forward)].sort((a, b) => a.localeCompare(b))) {
    if (!graph.files.has(f)) continue;
    const src = read(f);
    const m = NODE_IMPORT.exec(src);
    if (!m) continue;
    return [
      {
        message: `${f}:${lineOf(src, m.index)}:1 imports a node: module but ${rel} has no "nodejs_compat" compatibility flag`,
        fix: `Add "compatibility_flags": ["nodejs_compat"] to ${rel}, or drop the node: import. Tests will not catch this: the Workers Vitest plugin injects the flag.`,
        prove:
          "`wrangler deploy --dry-run` and a Workers Builds run; the Vitest plugin alone passes either way.",
      },
    ];
  }
  return [];
}

const LOCKFILES = ["package-lock.json", "bun.lock", "bun.lockb", "pnpm-lock.yaml", "yarn.lock"];
const DEV_VARS = /(^|\/)\.dev\.vars(\.[^/]*)?$/;
const DEV_VARS_SAFE = /\.(example|sample|template)$/;

export interface SecurityReport {
  /** Tracked secrets / lockfile / wrangler vars — block default ship. */
  hard: SecurityFinding[];
  /** D1 / isolate / SSRF heuristics — warn unless security mode is off. */
  soft: SecurityFinding[];
}

export function formatFinding(f: SecurityFinding): string {
  return `${f.message}\n  → fix: ${f.fix}\n  → prove: ${f.prove}`;
}

export function runSecurityScan(
  root: string,
  config: FlaregateConfig,
  tracked?: string[],
): SecurityReport {
  const files = tracked ?? listFiles(root);
  const hard: SecurityFinding[] = [];
  const soft: SecurityFinding[] = [];

  // Hard: tracked .dev.vars*, missing lockfile, plaintext wrangler secrets.
  for (const f of files) {
    if (DEV_VARS.test(f) && !DEV_VARS_SAFE.test(f)) {
      hard.push({
        message: `${f}:1:1 .dev.vars file is tracked by git; remove it (git rm --cached) and gitignore it`,
        fix: `Run \`git rm --cached ${f}\`, add \`.dev.vars*\` to .gitignore (keep \`.dev.vars.example\`), and rotate any secrets that were committed.`,
        prove: PROVE_VITEST,
      });
    }
  }
  if (!files.some((f) => LOCKFILES.includes(f))) {
    hard.push({
      message: `package.json:1:1 no committed lockfile (${LOCKFILES.slice(0, 2).join(" / ")} …)`,
      fix: `Run your package manager install and commit the lockfile (package-lock.json / bun.lock / …) so Workers Builds can \`npm ci\` / frozen installs.`,
      prove:
        "Push and confirm Workers Builds install uses the lockfile; `flaregate verify` should see a green check run.",
    });
  }
  for (const f of files) {
    const base = f.split("/").pop() ?? "";
    if (!/^wrangler\.(jsonc?|toml)$/.test(base) || !existsSync(join(root, f))) continue;
    hard.push(...findWranglerSecrets(f, readFileSync(join(root, f), "utf8")));
  }

  // Soft: a node: import in a Worker whose config lacks nodejs_compat (built lazily: needs the graph).
  let compatGraph: Graph | undefined;
  for (const f of files) {
    const base = f.split("/").pop() ?? "";
    if (!/^wrangler\.(jsonc?|toml)$/.test(base) || !existsSync(join(root, f))) continue;
    const text = readFileSync(join(root, f), "utf8");
    const { main, flags } = wranglerCompat(f, text);
    if (!main || flags.some((x) => x === "nodejs_compat" || x === "nodejs_compat_v2")) continue;
    compatGraph ??= buildGraph(root, config).graph;
    soft.push(
      ...findMissingNodeCompat(f, text, compatGraph, (p) => {
        try {
          return readFileSync(join(root, p), "utf8");
        } catch {
          return "";
        }
      }),
    );
  }

  // Soft: AST heuristics (D1, isolate state, SSRF-ish fetch).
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
    if (text.includes("prepare(")) soft.push(...findUnboundPrepare(f, text));
    soft.push(...findModuleMutableState(f, text));
    if (text.includes("fetch(")) soft.push(...findUserControlledFetch(f, text));
  }
  return { hard, soft };
}

export type SecurityMode = "off" | "warn" | "error";

export function securityMode(config: FlaregateConfig): SecurityMode {
  const v = config.security;
  return v === false ? "off" : v === true || v === "error" ? "error" : "warn";
}

/**
 * The `security` step for ship.
 * - `"error"` (default): hard findings fail; soft findings warn.
 * - `"warn"`: every finding is non-blocking (`!`).
 * - `false`: skipped.
 */
export function securityStep(root: string, config: FlaregateConfig): StepResult {
  const mode = securityMode(config);
  if (mode === "off")
    return { name: "security", ok: true, skipped: true, ms: 0, output: "disabled" };
  const start = performance.now();
  const { hard, soft } = runSecurityScan(root, config);
  const ms = performance.now() - start;
  const findings = [...hard, ...soft];
  if (findings.length === 0) return { name: "security", ok: true, ms, output: "" };
  const output = findings.map(formatFinding).join("\n");
  const fixes = findings.map((f) => f.fix);
  if (mode === "error" && hard.length > 0)
    return { name: "security", ok: false, ms, output, fixes };
  return { name: "security", ok: true, warn: true, ms, output, fixes };
}
