import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, posix, relative } from "node:path";
import type { FlaregateConfig } from "./config.ts";
import { resolveBin, toPosix } from "./util.ts";

interface Pkg {
  scripts?: Record<string, string>;
  workspaces?: string[] | { packages?: string[] };
}

function readPkg(dir: string): Pkg {
  try {
    return JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as Pkg;
  } catch {
    return {};
  }
}

/** Workspace dirs (repo-relative, posix) from package.json `workspaces` or pnpm-workspace.yaml. */
export function workspaceDirs(root: string): string[] {
  const pkg = readPkg(root);
  let globs = Array.isArray(pkg.workspaces) ? pkg.workspaces : (pkg.workspaces?.packages ?? []);
  const pnpm = join(root, "pnpm-workspace.yaml");
  if (globs.length === 0 && existsSync(pnpm)) {
    globs = [...readFileSync(pnpm, "utf8").matchAll(/^\s*-\s*['"]?([^'"\n#]+?)['"]?\s*$/gm)].map(
      (m) => m[1] as string,
    );
  }
  const out = new Set<string>();
  for (const g of globs) {
    if (g.startsWith("!")) continue;
    const clean = g.replace(/^\.\//, "").replace(/\/$/, "");
    // Only `dir/*` and `dir/**` wildcards (what workspaces use in practice), else an exact dir.
    const m = /^(.*?)\/\*\*?$/.exec(clean);
    const dirs = m
      ? (() => {
          try {
            return readdirSync(join(root, m[1] as string), { withFileTypes: true })
              .filter((d) => d.isDirectory())
              .map((d) => posix.join(m[1] as string, d.name));
          } catch {
            return [];
          }
        })()
      : [clean];
    for (const d of dirs) if (existsSync(join(root, d, "package.json"))) out.add(d);
  }
  return [...out].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** The workspace (longest matching dir) that owns `file`, or null for the root. */
export function owningWorkspace(dirs: string[], file: string): string | null {
  let best: string | null = null;
  for (const d of dirs) if (file.startsWith(`${d}/`) && (!best || d.length > best.length)) best = d;
  return best;
}

const ESLINT_CONFIGS = [
  "eslint.config.js",
  "eslint.config.mjs",
  "eslint.config.cjs",
  "eslint.config.ts",
  "eslint.config.mts",
  "eslint.config.cts",
  ".eslintrc",
  ".eslintrc.js",
  ".eslintrc.cjs",
  ".eslintrc.json",
  ".eslintrc.yml",
  ".eslintrc.yaml",
];

export function hasEslintConfig(root: string): boolean {
  return ESLINT_CONFIGS.some((f) => existsSync(join(root, f)));
}

/**
 * Nested package dirs under packages/apps/worker(s) (repo-relative posix).
 * Shared by eslint detection and init's root package.json scaffold.
 */
export function monorepoPackageDirs(root: string): string[] {
  const out: string[] = [];
  for (const top of ["packages", "apps", "worker", "workers"]) {
    const base = join(root, top);
    if (!existsSync(base)) continue;
    if (top === "worker" || top === "workers") {
      if (existsSync(join(base, "package.json"))) out.push(top);
      continue;
    }
    try {
      for (const e of readdirSync(base, { withFileTypes: true })) {
        if (e.isDirectory() && existsSync(join(base, e.name, "package.json")))
          out.push(posix.join(top, e.name));
      }
    } catch {
      /* skip */
    }
  }
  return out.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** Absolute dirs to search for ESLint config: root + monorepo packages. */
function eslintSearchDirs(root: string): string[] {
  return [root, ...monorepoPackageDirs(root).map((d) => join(root, d))];
}

export function detectLinter(root: string, config: FlaregateConfig): "biome" | "eslint" | "none" {
  if (config.lint !== "auto") return config.lint;
  return eslintSearchDirs(root).some((d) => hasEslintConfig(d)) ? "eslint" : "biome";
}

export function detectTestRunner(root: string, config: FlaregateConfig): "split" | "vitest" {
  if (config.testRunner !== "auto") return config.testRunner;
  const scripts = Object.entries(readPkg(root).scripts ?? {}).filter(([k]) => /^test/.test(k));
  // flaregate's own `test:worker` helper (split mode) must not flip the detection.
  const cmds = scripts.map(([, v]) => v).filter((c) => c !== "vitest run .worker.");
  if (cmds.some((c) => /\bbun\s+test\b/.test(c))) return "split";
  return cmds.some((c) => /\bvitest\b/.test(c)) ? "vitest" : "split";
}

/**
 * Leading `KEY=value` tokens from the **root** package.json `test*` scripts
 * (e.g. `TZ=EST vitest run`). Root-only on purpose: merging every workspace's
 * env last-write-wins would leak conflicting TZ/NODE_ENV across packages.
 */
export function packageScriptEnv(root: string, scriptPrefix = "test"): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(readPkg(root).scripts ?? {})) {
    if (!k.startsWith(scriptPrefix) || typeof v !== "string") continue;
    const m = /^(?:(?:[A-Za-z_][A-Za-z0-9_]*=[^\s]+)\s+)+/.exec(v);
    if (!m) continue;
    for (const part of m[0].trim().split(/\s+/)) {
      const eq = part.indexOf("=");
      if (eq > 0) env[part.slice(0, eq)] = part.slice(eq + 1);
    }
  }
  return env;
}

/** Test files vitest itself would run, with their project name ("" without projects). */
export function vitestList(root: string): Map<string, string> | null {
  const bin = resolveBin(root, "vitest", "vitest");
  if (!bin) return null;
  const r = spawnSync("node", [bin, "list", "--filesOnly", "--json"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, FORCE_COLOR: "0" },
  });
  const start = r.stdout?.indexOf("[") ?? -1;
  if (r.status !== 0 || start < 0) return null;
  try {
    const rows = JSON.parse(r.stdout.slice(start)) as { file: string; projectName?: string }[];
    const out = new Map<string, string>();
    for (const row of rows) out.set(toPosix(relative(root, row.file)), row.projectName ?? "");
    return out;
  } catch {
    return null;
  }
}
