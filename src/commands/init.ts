import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../config.ts";
import { buildPlan, findWranglerConfigs, findWranglerTemplates, WRANGLER_NAMES } from "../plan.ts";
import { parseJsonc } from "../util.ts";
import {
  detectLinter,
  detectTestRunner,
  monorepoPackageDirs,
  workspaceDirs,
} from "../workspace.ts";

/** Generated / build paths biome must never lint (template + init merge). */
export const BIOME_DENY_INCLUDES = [
  "!**/worker-configuration.d.ts",
  "!**/.wrangler",
  "!**/.react-router",
  "!**/.react-router/**",
  "!**/dist",
  "!**/dist/**",
] as const;

export interface InitOpts {
  install: boolean;
  /** Git ref (commit SHA recommended) flaregate is pinned to in scripts and the hook. */
  ref?: string;
}

export const REPO_SPEC = "github:kanchingyg/flaregate";
const TARBALL = "https://codeload.github.com/kanchingyg/flaregate/tar.gz/";
/**
 * flaregate is never a dependency: it runs through a pinned github package, so deploy builds never
 * fetch it. Bun 1.4's `bunx github:…` cannot resolve the package bin, so the launcher uses
 * `npx --package=github:… flaregate` (agents still only type `bun run check` / `bun run ship`).
 * A full 40-char SHA is cut to 12: github fetchers choke on a bare 40-char sha in the URL fragment.
 */
export const runner = (ref = "main"): string => {
  const pin = /^[0-9a-f]{40}$/.test(ref) ? ref.slice(0, 12) : ref;
  return `npx -y --package=${REPO_SPEC}#${pin} flaregate`;
};
const isRunner = (s: string): boolean =>
  (s.includes(REPO_SPEC) || s.includes(TARBALL)) &&
  (/^(?:bunx|npx) -y /.test(s) || s.includes("--package="));

export interface InitItem {
  status: "done" | "skipped" | "note";
  text: string;
}

export function templatesDir(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 5; i++) {
    const cand = join(dir, "templates");
    if (existsSync(join(cand, "biome.json"))) return cand;
    dir = dirname(dir);
  }
  throw new Error("flaregate: templates directory not found");
}

const readTemplate = (name: string): string => readFileSync(join(templatesDir(), name), "utf8");

/** Copies `file` to `file.bak` (or `.bak.N` if one exists). Returns the backup path. */
function backup(file: string): string {
  let target = `${file}.bak`;
  for (let n = 1; existsSync(target); n++) target = `${file}.bak.${n}`;
  copyFileSync(file, target);
  return target;
}

/** Writes `content`; backs up an existing file whose content would change. Returns what happened. */
function writeSafe(file: string, content: string): "created" | "updated" | "unchanged" {
  const exists = existsSync(file);
  if (exists && readFileSync(file, "utf8") === content) return "unchanged";
  if (exists) backup(file);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
  return exists ? "updated" : "created";
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Adds only keys missing from `target`; never overwrites. */
function mergeMissing(target: Record<string, unknown>, extra: Record<string, unknown>): void {
  for (const [k, v] of Object.entries(extra)) {
    if (!(k in target)) target[k] = v;
    else if (isObj(target[k]) && isObj(v)) mergeMissing(target[k], v);
  }
}

function ensureObj(parent: Record<string, unknown>, key: string): Record<string, unknown> {
  const cur = parent[key];
  if (isObj(cur)) return cur;
  const fresh: Record<string, unknown> = {};
  parent[key] = fresh;
  return fresh;
}

function detectIndent(text: string): string | number {
  return /^(\s+)"/m.exec(text)?.[1] ?? 2;
}

function writeJsonIfChanged(
  file: string,
  before: unknown,
  after: unknown,
  indent: string | number,
): boolean {
  if (JSON.stringify(before) === JSON.stringify(after)) return false;
  writeSafe(file, `${JSON.stringify(after, null, indent)}\n`);
  return true;
}

/** Matches flaregate-owned scripts (including legacy `bun run -s` from older inits). */
const GATE_SCRIPT = /^(?:flaregate |(?:bun|npm) run (?:-s|--silent) flaregate -- )/;

const scriptsFor = (ref?: string): Record<string, string> => ({
  flaregate: runner(ref),
  check: "bun run --silent flaregate -- check",
  ship: "bun run --silent flaregate -- ship",
  verify: "bun run --silent flaregate -- verify",
  typecheck: "tsc --noEmit",
  lint: "biome check .",
  "test:worker": "vitest run .worker.",
});

const DEV_DEPS = [
  { name: "typescript", spec: "typescript@7" },
  { name: "@biomejs/biome", spec: "@biomejs/biome@2.6.10" },
  { name: "wrangler", spec: "wrangler" },
  { name: "vitest", spec: "vitest@5" },
  { name: "@cloudflare/vitest-plugin", spec: "@cloudflare/vitest-plugin" },
];

export type PackageManager = "bun" | "pnpm" | "yarn" | "npm";

const INSTALL_CMD: Record<PackageManager, string[]> = {
  bun: ["bun", "add", "-d"],
  pnpm: ["pnpm", "add", "-D"],
  yarn: ["yarn", "add", "-D"],
  npm: ["npm", "install", "-D"],
};

/** True when this root is a pnpm/npm/yarn workspace that needs root-scoped adds (`-w`). */
export function isWorkspaceRoot(root: string): boolean {
  if (existsSync(join(root, "pnpm-workspace.yaml"))) return true;
  try {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
      workspaces?: unknown;
    };
    return pkg.workspaces != null;
  } catch {
    return false;
  }
}

/** Argv for installing the listed package specs with the repo's package manager. */
export function installDevArgs(pm: PackageManager, root: string, specs: string[]): string[] {
  if (pm === "pnpm" && isWorkspaceRoot(root)) return ["pnpm", "add", "-Dw", ...specs];
  const base = INSTALL_CMD[pm];
  return [...base, ...specs];
}

/** The repo's package manager: `packageManager` in package.json, else its lockfile, else npm. */
export function detectPackageManager(root: string): PackageManager {
  try {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
      packageManager?: string;
    };
    const name = pkg.packageManager?.split("@")[0];
    if (name === "bun" || name === "pnpm" || name === "yarn" || name === "npm") return name;
  } catch {
    /* fall through to lockfiles */
  }
  const has = (f: string): boolean => existsSync(join(root, f));
  if (has("bun.lock") || has("bun.lockb")) return "bun";
  if (has("pnpm-lock.yaml")) return "pnpm";
  if (has("yarn.lock")) return "yarn";
  return "npm";
}

export const CLAUDE_STOP = "bun run --silent flaregate -- hook stop";
/** Hook commands written by older inits; replaced on re-run. */
const LEGACY_STOP = [
  "npx --no-install flaregate hook stop",
  "npm run -s flaregate -- hook stop",
  "bun run -s flaregate -- hook stop",
];

function hasHook(list: unknown, command: string): boolean {
  if (!Array.isArray(list)) return false;
  return list.some(
    (e) =>
      isObj(e) && Array.isArray(e.hooks) && e.hooks.some((h) => isObj(h) && h.command === command),
  );
}

export const BLOCK_BEGIN = "<!-- flaregate:begin -->";
export const BLOCK_END = "<!-- flaregate:end -->";
// Every flaregate block, including the v0.1 `flaregate:start` marker, so re-runs replace it.
const BLOCK_RE = /<!-- flaregate:(?:begin|start) -->[\s\S]*?<!-- flaregate:end -->\n?/g;

/** Replace the flaregate block in place (first position), dropping stale duplicates. */
export function upsertBlock(
  file: string,
  snippet: string,
  create: boolean,
): "created" | "updated" | "unchanged" | "absent" {
  const block = `${BLOCK_BEGIN}\n${snippet.trim()}\n${BLOCK_END}\n`;
  if (!existsSync(file)) {
    if (!create) return "absent";
    writeFileSync(file, block);
    return "created";
  }
  const text = readFileSync(file, "utf8");
  let placed = false;
  let next = text.replace(BLOCK_RE, () => {
    if (placed) return "";
    placed = true;
    return block;
  });
  if (!placed) next = `${text.replace(/\s*$/, "")}\n\n${block}`;
  return writeSafe(file, next);
}

export interface Baseline {
  format: boolean;
  rules: string[];
}

/** Error categories `biome check` reports on the repo as it is, or null if Biome isn't installed or all is clean. */
export function biomeBaseline(root: string): Baseline | null {
  const bin = join(root, "node_modules", "@biomejs", "biome", "bin", "biome");
  if (!existsSync(bin)) return null;
  const r = spawnSync(
    process.execPath,
    [bin, "check", "--reporter=json", "--max-diagnostics=none", "."],
    { cwd: root, encoding: "utf8", maxBuffer: 512 * 1024 * 1024 },
  );
  let diags: { severity?: string; category?: string }[];
  try {
    diags = (JSON.parse(r.stdout) as { diagnostics: typeof diags }).diagnostics;
  } catch {
    return null;
  }
  const errs = new Set(diags.filter((d) => d.severity === "error").map((d) => d.category ?? ""));
  const format = errs.has("format") || [...errs].some((c) => c.startsWith("assist/"));
  const rules = [...errs]
    .filter((c) => /^lint\/\w+\/\w+$/.test(c))
    .sort((a, b) => a.localeCompare(b));
  return format || rules.length ? { format, rules } : null;
}

const BUG_GROUPS = new Set(["correctness", "suspicious", "security"]);

export function applyBaseline(
  cfg: Record<string, unknown>,
  base: Baseline,
): Record<string, unknown> {
  if (base.format) {
    ensureObj(cfg, "formatter").enabled = false;
    ensureObj(cfg, "assist").enabled = false;
  }
  const rules = ensureObj(ensureObj(cfg, "linter"), "rules");
  for (const cat of base.rules) {
    const [, group, rule] = cat.split("/") as [string, string, string];
    // Likely-bug groups stay visible as warnings (they never fail `biome ci`); style-ish rules go off.
    ensureObj(rules, group)[rule] = BUG_GROUPS.has(group) ? "warn" : "off";
  }
  return cfg;
}

/** Nested package dirs (repo-relative) when the git root has no package.json of its own. */
export function findNestedPackageDirs(root: string): string[] {
  const out = new Set(monorepoPackageDirs(root));
  for (const w of findWranglerConfigs(root)) {
    const d = dirname(w).replace(/\\/g, "/");
    if (d !== "." && existsSync(join(root, d, "package.json"))) out.add(d);
  }
  return [...out].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export function runInit(root: string, opts: InitOpts): InitItem[] {
  const items: InitItem[] = [];
  const add = (status: InitItem["status"], text: string): void => {
    items.push({ status, text });
  };
  const pkgPath = join(root, "package.json");
  if (!existsSync(pkgPath)) {
    const nested = findNestedPackageDirs(root);
    if (!nested.length)
      throw new Error(
        "flaregate init: no package.json in the repo root (and no nested Worker package found)",
      );
    const name = root.replace(/\\/g, "/").split("/").filter(Boolean).pop() || "app";
    writeFileSync(
      pkgPath,
      `${JSON.stringify({ name, private: true, workspaces: nested }, null, 2)}\n`,
    );
    add(
      "done",
      `scaffolded root package.json (repo had none) with workspaces: ${nested.join(", ")}`,
    );
  }

  const gateNames = { check: "check", ship: "ship", verify: "verify" };
  // 1. package.json scripts
  {
    const text = readFileSync(pkgPath, "utf8");
    const pkg = JSON.parse(text) as Record<string, unknown>;
    const before = JSON.parse(text) as unknown;
    const scripts = isObj(pkg.scripts) ? pkg.scripts : {};
    const added: string[] = [];
    const kept: string[] = [];
    const linter = detectLinter(root, loadConfig(root));
    const testRunner = detectTestRunner(root, loadConfig(root));
    const wanted = scriptsFor(opts.ref);
    // The repo's own lint / test setup stays in charge: no Biome or Bun-split helper scripts.
    if (linter !== "biome") delete wanted.lint;
    // Same rule as the vitest.config.ts step: no worker tests yet, no worker test script.
    if (testRunner === "vitest" || !hasWorkerTests(root)) delete wanted["test:worker"];
    // A gate command whose name the repo already uses for something else gets an `fg:` name.
    for (const k of ["check", "ship", "verify"]) {
      const cur = scripts[k];
      if (typeof cur === "string" && !GATE_SCRIPT.test(cur)) {
        wanted[`fg:${k}`] = wanted[k] as string;
        delete wanted[k];
      }
    }
    for (const k of ["check", "ship", "verify"] as const)
      gateNames[k] = k in wanted ? k : `fg:${k}`;
    for (const [k, v] of Object.entries(wanted)) {
      // Re-pin and migrate scripts flaregate itself wrote (`flaregate …` / npm→bun wrappers).
      const ours =
        k in scripts &&
        typeof scripts[k] === "string" &&
        (k === "flaregate"
          ? isRunner(scripts[k] as string)
          : GATE_SCRIPT.test(scripts[k] as string));
      if (ours && scripts[k] !== v) {
        scripts[k] = v;
        added.push(k);
      } else if (k in scripts) {
        if (scripts[k] !== v) kept.push(k);
      } else {
        scripts[k] = v;
        added.push(k);
      }
    }
    pkg.scripts = scripts;
    // Older inits made flaregate a devDependency: drop it so `npm ci` in a deploy build never fetches it.
    let dropped = false;
    for (const key of ["devDependencies", "dependencies"]) {
      const deps = pkg[key];
      if (isObj(deps) && "flaregate" in deps && pkg.name !== "flaregate") {
        delete deps.flaregate;
        dropped = true;
      }
    }
    const trusted = pkg.trustedDependencies;
    if (Array.isArray(trusted) && trusted.includes("flaregate")) {
      const rest = trusted.filter((d) => d !== "flaregate");
      if (rest.length) pkg.trustedDependencies = rest;
      else delete pkg.trustedDependencies;
      dropped = true;
    }
    writeJsonIfChanged(pkgPath, before, pkg, detectIndent(text));
    add(
      added.length ? "done" : "skipped",
      added.length
        ? `package.json scripts added: ${added.join(", ")}`
        : "package.json scripts already present",
    );
    if (dropped)
      add("done", "package.json: removed the flaregate dependency (it now runs via bunx)");
    if (kept.length)
      add("skipped", `package.json scripts kept (already defined): ${kept.join(", ")}`);
    if (gateNames.check.startsWith("fg:"))
      add(
        "note",
        `EXISTING "check" script kept — agents must run \`bun run ${gateNames.check}\` (and \`bun run ${gateNames.ship}\`), never the legacy check`,
      );
    if (
      isObj(pkg.overrides) ||
      isObj(pkg.resolutions) ||
      (isObj(pkg.pnpm) && isObj((pkg.pnpm as Record<string, unknown>).overrides))
    )
      add(
        "note",
        "package overrides detected: use `bun run flaregate` (not bare `npx`/`bunx`) — overrides can make npx fail with EOVERRIDE",
      );
  }

  // 2. devDependencies
  {
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as Record<
      string,
      Record<string, string> | string
    >;
    const have = (n: string): boolean =>
      (isObj(pkg.dependencies) && n in pkg.dependencies) ||
      (isObj(pkg.devDependencies) && n in pkg.devDependencies);
    const haveTypescriptAnywhere = (): boolean => {
      if (have("typescript")) return true;
      for (const d of workspaceDirs(root)) {
        try {
          const w = JSON.parse(readFileSync(join(root, d, "package.json"), "utf8")) as Record<
            string,
            unknown
          >;
          if (
            (isObj(w.dependencies) && "typescript" in w.dependencies) ||
            (isObj(w.devDependencies) && "typescript" in w.devDependencies)
          )
            return true;
        } catch {
          /* skip */
        }
      }
      return false;
    };
    const cfg = loadConfig(root);
    const skip = new Set<string>();
    if (detectLinter(root, cfg) !== "biome") skip.add("@biomejs/biome");
    if (detectTestRunner(root, cfg) === "vitest" || have("@cloudflare/vitest-pool-workers"))
      skip.add("@cloudflare/vitest-plugin");
    // Never force typescript@7 onto a monorepo that already pins TS elsewhere.
    if (haveTypescriptAnywhere()) skip.add("typescript");
    const missing = DEV_DEPS.filter((d) => !have(d.name) && !skip.has(d.name));
    if (!opts.install)
      add(
        "skipped",
        `install skipped (--no-install). Needed: ${missing.map((m) => m.spec).join(" ") || "nothing"}`,
      );
    else if (missing.length === 0) add("skipped", "devDependencies already installed");
    else {
      const pm = detectPackageManager(root);
      const argv = installDevArgs(
        pm,
        root,
        missing.map((m) => m.spec),
      );
      const [cmd, ...pmArgs] = argv as [string, ...string[]];
      // Windows needs the shell for the .cmd shim; no spec contains a cmd metacharacter.
      const r = spawnSync(cmd, pmArgs, {
        cwd: root,
        stdio: "inherit",
        shell: process.platform === "win32",
      });
      add(
        r.status === 0 ? "done" : "note",
        r.status === 0
          ? `installed with ${pm}: ${missing.map((m) => m.spec).join(", ")}`
          : `${pm} install failed; install the devDependencies manually`,
      );
    }
    const nm = (n: string): boolean => existsSync(join(root, "node_modules", n)) || have(n);
    add(
      "note",
      nm("wrangler-doctor")
        ? "wrangler-doctor detected; ship will run it"
        : "wrangler-doctor not installed (optional)",
    );
    if (nm("@cloudflare/vitest-pool-workers")) {
      add(
        "note",
        "@cloudflare/vitest-pool-workers found. Migrate with: npx @cloudflare/codemods vitest:pool-workers-to-vitest-plugin",
      );
    }
  }

  // 3. biome.json (only when Biome is the linter: never alongside an ESLint setup)
  if (detectLinter(root, loadConfig(root)) !== "biome")
    add("skipped", "biome.json not written (the repo lints with ESLint, or lint is off)");
  else {
    const file = join(root, "biome.json");
    // Template keeps `"root": false` so flaregate's own Biome does not see a nested root;
    // consumer installs are the project root, so strip that flag when writing.
    const consumerBiome = (raw: string): string => {
      const o = parseJsonc<Record<string, unknown>>(raw);
      delete o.root;
      return `${JSON.stringify(o, null, 2)}\n`;
    };
    const tpl = consumerBiome(readTemplate("biome.json"));
    if (!existsSync(file)) {
      writeFileSync(file, tpl);
      add("done", "biome.json created from template");
      // A repo that never used Biome: baseline it so `ship` passes and `check` never rewrites whole files.
      const base = biomeBaseline(root);
      if (base) {
        writeFileSync(file, `${JSON.stringify(applyBaseline(parseJsonc(tpl), base), null, 2)}\n`);
        add(
          "done",
          `biome.json baseline for existing code: ${base.format ? "formatter and import sorting off, " : ""}${base.rules.length} violated lint rule(s) off (correctness/suspicious/security as warnings)`,
        );
      }
    } else {
      const text = readFileSync(file, "utf8");
      const cur = parseJsonc<Record<string, unknown>>(text);
      const next = structuredClone(cur);
      mergeMissing(next, parseJsonc<Record<string, unknown>>(tpl));
      delete next.root;
      const linter = ensureObj(next, "linter");
      const rules = ensureObj(linter, "rules");
      const nursery = ensureObj(rules, "nursery");
      nursery.noFloatingPromises = "error";
      const domains = ensureObj(linter, "domains");
      domains.types = "all";
      // Generated / build output: never lint it.
      const files = ensureObj(next, "files");
      const includes = Array.isArray(files.includes) ? (files.includes as string[]) : ["**"];
      const extra = BIOME_DENY_INCLUDES.filter((g) => !includes.includes(g));
      if (extra.length) files.includes = [...includes, ...extra];
      const changed = writeJsonIfChanged(file, cur, next, detectIndent(text));
      add(
        changed ? "done" : "skipped",
        changed ? "biome.json merged (backup: biome.json.bak)" : "biome.json already up to date",
      );
    }
  }

  // 4. vitest.config.ts
  {
    const found = findWranglerConfigs(root);
    const wr = found[0] ?? WRANGLER_NAMES.find((n) => existsSync(join(root, n)));
    const templates = findWranglerTemplates(root);
    if (!wr && templates.length)
      add(
        "note",
        `wrangler config only as template (${templates.join(", ")}): copy to wrangler.toml/json before ship dry-run`,
      );
    const hasVitest = ["ts", "mts", "js", "mjs"].some((e) =>
      existsSync(join(root, `vitest.config.${e}`)),
    );
    if (hasVitest) add("skipped", "vitest.config already exists (not modified)");
    else if (!wr) add("skipped", "vitest.config.ts not written (no wrangler config found)");
    else if (!hasWorkerTests(root))
      // A pure-Bun repo (like most early Workers repos) doesn't need it yet.
      add(
        "skipped",
        "vitest.config.ts not written (no worker tests yet; re-run init after adding *.worker.test.ts)",
      );
    else {
      writeFileSync(
        join(root, "vitest.config.ts"),
        readTemplate("vitest.config.ts").replaceAll("wrangler.jsonc", wr),
      );
      add("done", `vitest.config.ts created (wrangler config: ${wr})`);
    }
  }

  // 5. Claude Stop hook (portable `hook check` is documented for Cursor/OpenCode/shell agents)
  {
    const file = join(root, ".claude", "settings.json");
    const text = existsSync(file) ? readFileSync(file, "utf8") : "{}";
    const cur = parseJsonc<Record<string, unknown>>(text);
    const next = structuredClone(cur);
    const hooks = ensureObj(next, "hooks");
    const stop = (Array.isArray(hooks.Stop) ? hooks.Stop : []).filter(
      (e) => !LEGACY_STOP.some((c) => hasHook([e], c)),
    );
    if (!hasHook(stop, CLAUDE_STOP))
      // Claude's default hook timeout is 60s; a cold full tsc + tests can exceed that.
      stop.push({ hooks: [{ type: "command", command: CLAUDE_STOP, timeout: 600 }] });
    hooks.Stop = stop;
    const changed = writeJsonIfChanged(file, cur, next, detectIndent(text));
    add(
      changed ? "done" : "skipped",
      changed
        ? ".claude/settings.json hooks merged"
        : ".claude/settings.json hooks already present",
    );
    add(
      "note",
      `Other agents (Cursor, OpenCode, OpenRouter tools): run \`bun run flaregate -- hook check\` after edits (exit 0/1); follow AGENTS.md for check/ship/verify`,
    );
  }

  // 6. No GitHub Actions workflow: flaregate is local/dev-only; remote truth is Workers Builds
  //    (verify polls those check runs). Never install or run flaregate under WORKERS_CI=1.
  {
    const wf = join(root, ".github", "workflows", "flaregate.yml");
    if (existsSync(wf))
      add(
        "note",
        `.github/workflows/flaregate.yml is obsolete (ship is local-only): delete it; use \`bun run ${gateNames.ship}\` locally and \`bun run ${gateNames.verify}\` after push`,
      );
    const gate = join(root, "scripts", "ci-gate.mjs");
    if (existsSync(gate) && readFileSync(gate, "utf8").includes("flaregate"))
      add(
        "note",
        "scripts/ci-gate.mjs runs flaregate inside Workers Builds: delete it and remove it from the build command (flaregate is dev-side only)",
      );
  }

  if (spawnSync("git", ["check-ignore", "-q", ".claude/settings.json"], { cwd: root }).status === 0)
    add(
      "note",
      ".claude/settings.json is gitignored, so the stop hook stays local: un-ignore it (e.g. `.claude/*` + `!.claude/settings.json`) to share it",
    );

  // 7. Agent docs: one copy, in AGENTS.md (CLAUDE.md files usually `@AGENTS.md` it).
  {
    const a = upsertBlock(
      join(root, "AGENTS.md"),
      readTemplate("AGENTS-SNIPPET.md")
        .replaceAll("{{check}}", gateNames.check)
        .replaceAll("{{ship}}", gateNames.ship)
        .replaceAll("{{verify}}", gateNames.verify),
      true,
    );
    add(a === "unchanged" ? "skipped" : "done", `AGENTS.md ${a}`);
    if (
      existsSync(join(root, "CLAUDE.md")) &&
      !readFileSync(join(root, "CLAUDE.md"), "utf8").includes("AGENTS.md")
    ) {
      add(
        "note",
        "CLAUDE.md does not reference AGENTS.md: add `@AGENTS.md` to it so Claude Code reads the flaregate rules",
      );
    }
  }

  // 8. .gitignore: append-only (never rewrites a line), so no .bak is needed.
  //    `*.bak` keeps init's own backups out of commits.
  {
    const file = join(root, ".gitignore");
    const text = existsSync(file) ? readFileSync(file, "utf8") : "";
    const have = new Set(text.split(/\r?\n/).map((l) => l.trim()));
    const want = [".cache/", "*.bak", "*.bak.*"].filter(
      (l) => !have.has(l) && !(l === ".cache/" && have.has(".cache")),
    );
    if (want.length === 0) add("skipped", ".gitignore already ignores .cache/ and *.bak");
    else {
      appendFileSync(file, `${text && !text.endsWith("\n") ? "\n" : ""}${want.join("\n")}\n`);
      add("done", `.gitignore: added ${want.join(", ")}`);
    }
  }

  return items;
}

export function initCommand(root: string, opts: InitOpts): number {
  try {
    const items = runInit(root, opts);
    const icon = { done: "✓", skipped: "–", note: "!" } as const;
    console.log("flaregate init:");
    for (const i of items) console.log(`  ${icon[i.status]} ${i.text}`);
    return 0;
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    return 1;
  }
}

function hasWorkerTests(root: string): boolean {
  return buildPlan({ root, config: loadConfig(root), write: false }).allTests.worker.length > 0;
}
