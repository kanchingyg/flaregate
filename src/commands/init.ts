import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../config.ts";
import { isClean } from "../git.ts";
import { buildPlan, WRANGLER_NAMES } from "../plan.ts";
import { parseJsonc, resolveBin, run, sh, trySh } from "../util.ts";

export interface InitOpts {
  install: boolean;
  reformat: boolean;
  yes: boolean;
}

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

const SCRIPTS: Record<string, string> = {
  check: "flaregate check",
  ship: "flaregate ship",
  verify: "flaregate verify",
  typecheck: "tsc --noEmit",
  lint: "biome check .",
  "test:worker": "vitest run .worker.",
};

const DEV_DEPS = [
  { name: "typescript", spec: "typescript@7" },
  { name: "@biomejs/biome", spec: "@biomejs/biome@2.6.10" },
  { name: "wrangler", spec: "wrangler" },
  { name: "vitest", spec: "vitest@^5" },
  { name: "@cloudflare/vitest-plugin", spec: "@cloudflare/vitest-plugin" },
  { name: "flaregate", spec: "flaregate" },
];

export const CLAUDE_STOP = "npx --no-install flaregate hook stop";
export const CLAUDE_POST_EDIT = "npx --no-install flaregate hook post-edit";
const HOOK_MARKER = "flaregate ship";

function hooksDir(root: string): string {
  const configured = trySh("git", ["config", "core.hooksPath"], root)?.trim();
  if (configured) return isAbsolute(configured) ? configured : resolve(root, configured);
  const p = sh("git", ["rev-parse", "--git-path", "hooks"], root).trim();
  return isAbsolute(p) ? p : resolve(root, p);
}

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

export async function runInit(root: string, opts: InitOpts): Promise<InitItem[]> {
  const items: InitItem[] = [];
  const add = (status: InitItem["status"], text: string): void => {
    items.push({ status, text });
  };
  const pkgPath = join(root, "package.json");
  if (!existsSync(pkgPath)) throw new Error("flaregate init: no package.json in the repo root");
  if (opts.reformat && !isClean(root)) {
    throw new Error(
      "flaregate init --reformat requires a clean working tree. Commit or stash first.",
    );
  }
  const initDirtyBefore = new Set<string>();

  // 1. package.json scripts
  {
    const text = readFileSync(pkgPath, "utf8");
    const pkg = JSON.parse(text) as Record<string, unknown>;
    const before = JSON.parse(text) as unknown;
    const scripts = isObj(pkg.scripts) ? pkg.scripts : {};
    const added: string[] = [];
    const kept: string[] = [];
    for (const [k, v] of Object.entries(SCRIPTS)) {
      if (k in scripts) {
        if (scripts[k] !== v) kept.push(k);
      } else {
        scripts[k] = v;
        added.push(k);
      }
    }
    pkg.scripts = scripts;
    writeJsonIfChanged(pkgPath, before, pkg, detectIndent(text));
    add(
      added.length ? "done" : "skipped",
      added.length
        ? `package.json scripts added: ${added.join(", ")}`
        : "package.json scripts already present",
    );
    if (kept.length)
      add("skipped", `package.json scripts kept (already defined): ${kept.join(", ")}`);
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
    const missing = DEV_DEPS.filter(
      (d) => !have(d.name) && !(d.name === "flaregate" && pkg.name === "flaregate"),
    );
    if (!opts.install)
      add(
        "skipped",
        `npm install skipped (--no-install). Needed: ${missing.map((m) => m.spec).join(" ") || "nothing"}`,
      );
    else if (missing.length === 0) add("skipped", "devDependencies already installed");
    else {
      const r = spawnSync("npm", ["install", "-D", ...missing.map((m) => m.spec)], {
        cwd: root,
        stdio: "inherit",
        shell: process.platform === "win32",
      });
      add(
        r.status === 0 ? "done" : "note",
        r.status === 0
          ? `installed: ${missing.map((m) => m.spec).join(", ")}`
          : "npm install failed; install the devDependencies manually",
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

  // 3. biome.json
  {
    const file = join(root, "biome.json");
    const tpl = readTemplate("biome.json");
    if (!existsSync(file)) {
      writeFileSync(file, tpl);
      add("done", "biome.json created from template");
    } else {
      const text = readFileSync(file, "utf8");
      const cur = parseJsonc<Record<string, unknown>>(text);
      const next = structuredClone(cur);
      mergeMissing(next, parseJsonc<Record<string, unknown>>(tpl));
      const linter = ensureObj(next, "linter");
      const rules = ensureObj(linter, "rules");
      const nursery = ensureObj(rules, "nursery");
      nursery.noFloatingPromises = "error";
      const domains = ensureObj(linter, "domains");
      domains.types = "all";
      // `wrangler types` output is generated and full of `any`: never lint it.
      const files = ensureObj(next, "files");
      const includes = Array.isArray(files.includes) ? (files.includes as string[]) : ["**"];
      if (!includes.some((g) => g.includes("worker-configuration.d.ts"))) {
        files.includes = [...includes, "!**/worker-configuration.d.ts"];
      }
      const changed = writeJsonIfChanged(file, cur, next, detectIndent(text));
      add(
        changed ? "done" : "skipped",
        changed ? "biome.json merged (backup: biome.json.bak)" : "biome.json already up to date",
      );
    }
  }

  // 4. vitest.config.ts
  {
    const wr = WRANGLER_NAMES.find((n) => existsSync(join(root, n)));
    const hasVitest = ["ts", "mts", "js", "mjs"].some((e) =>
      existsSync(join(root, `vitest.config.${e}`)),
    );
    if (hasVitest) add("skipped", "vitest.config already exists (not modified)");
    else if (!wr) add("skipped", "vitest.config.ts not written (no wrangler config found)");
    else if (
      buildPlan({ root, config: loadConfig(root), write: false }).allTests.worker.length === 0
    )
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

  // 5. git pre-push hook
  {
    const dir = hooksDir(root);
    const file = join(dir, "pre-push");
    const ours = "#!/bin/sh\nexec npx --no-install flaregate ship\n";
    mkdirSync(dir, { recursive: true });
    if (!existsSync(file)) {
      writeFileSync(file, ours);
      add("done", "git pre-push hook installed");
    } else if (readFileSync(file, "utf8").includes(HOOK_MARKER)) {
      add("skipped", "git pre-push hook already installed");
    } else {
      const bak = backup(file);
      const bakName = bak.slice(dir.length + 1);
      writeFileSync(
        file,
        `#!/bin/sh\n"$(dirname "$0")/${bakName}" "$@" || exit $?\nexec npx --no-install flaregate ship\n`,
      );
      add("done", `git pre-push hook installed (previous hook chained: ${bakName})`);
    }
    try {
      chmodSync(file, 0o755);
    } catch {
      /* windows */
    }
  }

  // 6. Claude hooks
  {
    const file = join(root, ".claude", "settings.json");
    const text = existsSync(file) ? readFileSync(file, "utf8") : "{}";
    const cur = parseJsonc<Record<string, unknown>>(text);
    const next = structuredClone(cur);
    const hooks = ensureObj(next, "hooks");
    const stop = Array.isArray(hooks.Stop) ? hooks.Stop : [];
    const post = Array.isArray(hooks.PostToolUse) ? hooks.PostToolUse : [];
    if (!hasHook(stop, CLAUDE_STOP))
      // Claude's default hook timeout is 60s; a cold full tsc + tests can exceed that.
      stop.push({ hooks: [{ type: "command", command: CLAUDE_STOP, timeout: 600 }] });
    if (!hasHook(post, CLAUDE_POST_EDIT)) {
      post.push({
        matcher: "Edit|Write|MultiEdit",
        hooks: [{ type: "command", command: CLAUDE_POST_EDIT, timeout: 30 }],
      });
    }
    hooks.Stop = stop;
    hooks.PostToolUse = post;
    const changed = writeJsonIfChanged(file, cur, next, detectIndent(text));
    add(
      changed ? "done" : "skipped",
      changed
        ? ".claude/settings.json hooks merged"
        : ".claude/settings.json hooks already present",
    );
  }

  // 7. ci-gate
  {
    const gate = join(root, "scripts", "ci-gate.mjs");
    if (existsSync(gate) && !readFileSync(gate, "utf8").includes("flaregate")) {
      // The repo already has its own Workers Builds gate: never replace it.
      add(
        "note",
        "scripts/ci-gate.mjs exists and isn't flaregate's: left as is. Add `npx --no-install flaregate ship` to it.",
      );
    } else {
      const r = writeSafe(gate, readTemplate("ci-gate.mjs"));
      add(r === "unchanged" ? "skipped" : "done", `scripts/ci-gate.mjs ${r}`);
    }
    add(
      "note",
      "Set the Workers Builds build command to: node scripts/ci-gate.mjs (or chain it before your deploy command).",
    );
  }

  // 8. Agent docs
  {
    const r = writeSafe(
      join(root, ".claude", "skills", "flaregate", "SKILL.md"),
      readTemplate("SKILL.md"),
    );
    add(r === "unchanged" ? "skipped" : "done", `.claude/skills/flaregate/SKILL.md ${r}`);
    const snippet = readTemplate("AGENTS-SNIPPET.md");
    const a = upsertBlock(join(root, "AGENTS.md"), snippet, true);
    add(a === "unchanged" ? "skipped" : "done", `AGENTS.md ${a}`);
    const c = upsertBlock(join(root, "CLAUDE.md"), snippet, false);
    if (c !== "absent") add(c === "unchanged" ? "skipped" : "done", `CLAUDE.md ${c}`);
  }

  // 9. .gitignore: append-only (never rewrites a line), so no .bak is needed.
  //    `*.bak` keeps init's own backups out of commits.
  {
    const file = join(root, ".gitignore");
    const text = existsSync(file) ? readFileSync(file, "utf8") : "";
    const have = new Set(text.split(/\r?\n/).map((l) => l.trim()));
    const want = [".cache/", "*.bak"].filter(
      (l) => !have.has(l) && !(l === ".cache/" && have.has(".cache")),
    );
    if (want.length === 0) add("skipped", ".gitignore already ignores .cache/ and *.bak");
    else {
      appendFileSync(file, `${text && !text.endsWith("\n") ? "\n" : ""}${want.join("\n")}\n`);
      add("done", `.gitignore: added ${want.join(", ")}`);
    }
  }

  // 10. --reformat
  if (opts.reformat) {
    for (const l of sh("git", ["status", "--porcelain"], root).split("\n").filter(Boolean)) {
      initDirtyBefore.add(l.slice(3).replace(/^"|"$/g, ""));
    }
    const bin = resolveBin(root, "@biomejs/biome", "biome");
    if (!bin) add("note", "--reformat skipped: @biomejs/biome is not installed");
    else {
      await run("reformat", "node", [bin, "check", "--write", "."], { cwd: root });
      const touched = sh("git", ["status", "--porcelain"], root)
        .split("\n")
        .filter((l) => l && !l.startsWith("??"))
        .map((l) => l.slice(3).replace(/^"|"$/g, ""))
        .filter((p) => !initDirtyBefore.has(p));
      if (touched.length === 0) add("skipped", "--reformat: nothing to reformat");
      else {
        sh("git", ["add", "--", ...touched], root);
        sh(
          "git",
          ["commit", "-m", "style: adopt biome formatting (flaregate)", "--", ...touched],
          root,
        );
        const sha = sh("git", ["rev-parse", "HEAD"], root).trim();
        const ignoreFile = join(root, ".git-blame-ignore-revs");
        const prev = existsSync(ignoreFile) ? readFileSync(ignoreFile, "utf8") : "";
        writeSafe(
          ignoreFile,
          `${prev}${prev && !prev.endsWith("\n") ? "\n" : ""}# style: adopt biome formatting (flaregate)\n${sha}\n`,
        );
        sh("git", ["add", ".git-blame-ignore-revs"], root);
        sh(
          "git",
          [
            "commit",
            "-m",
            "chore: ignore biome reformat in git blame",
            "--",
            ".git-blame-ignore-revs",
          ],
          root,
        );
        sh("git", ["config", "blame.ignoreRevsFile", ".git-blame-ignore-revs"], root);
        add(
          "done",
          `reformatted ${touched.length} file(s) in commit ${sha.slice(0, 7)} and added it to .git-blame-ignore-revs`,
        );
      }
    }
  }
  return items;
}

export async function initCommand(root: string, opts: InitOpts): Promise<number> {
  try {
    const items = await runInit(root, opts);
    const icon = { done: "✓", skipped: "–", note: "!" } as const;
    console.log("flaregate init:");
    for (const i of items) console.log(`  ${icon[i.status]} ${i.text}`);
    return 0;
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    return 1;
  }
}
