import { existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { availableParallelism } from "node:os";
import { dirname, join, posix } from "node:path";
import { parseJsonc, resolveBin, run, type StepResult, skipped, toPosix } from "./util.ts";
import { packageScriptEnv } from "./workspace.ts";

/** A required tool is not installed: fails the command, but is not a real check failure. */
const fail = (name: string, output: string): StepResult => ({
  name,
  ok: false,
  missing: true,
  ms: 0,
  output,
});
const node = "node";

/** Keeps each command line short enough for Windows (cmd.exe caps it near 8k characters). */
const MAX_ARG_CHARS = 6000;

export function chunkArgs(files: string[], max = MAX_ARG_CHARS): string[][] {
  const chunks: string[][] = [];
  let cur: string[] = [];
  let len = 0;
  for (const f of files) {
    if (cur.length > 0 && len + f.length + 1 > max) {
      chunks.push(cur);
      cur = [];
      len = 0;
    }
    cur.push(f);
    len += f.length + 1;
  }
  if (cur.length > 0) chunks.push(cur);
  return chunks;
}

/** Runs `cmd args... <files>`, splitting a long file list over several sequential runs. */
async function runFiles(
  name: string,
  cmd: string,
  args: string[],
  files: string[],
  cwd: string,
  env?: Record<string, string>,
): Promise<StepResult> {
  const results: StepResult[] = [];
  for (const chunk of chunkArgs(files))
    results.push(await run(name, cmd, [...args, ...chunk], { cwd, ...(env ? { env } : {}) }));
  if (results.length === 1) return results[0] as StepResult;
  return {
    name,
    ok: results.every((r) => r.ok),
    ms: results.reduce((t, r) => t + r.ms, 0),
    output: results.map((r) => r.output).join("\n"),
  };
}

export function biomeCheck(
  root: string,
  files: string[],
  opts: { write: boolean },
): Promise<StepResult> {
  if (files.length === 0) return Promise.resolve(skipped("lint", "no files to lint"));
  const bin = resolveBin(root, "@biomejs/biome", "biome");
  if (!bin)
    return Promise.resolve(fail("lint", "@biomejs/biome is not installed (run: flaregate init)"));
  const args = [bin, "check"];
  if (opts.write) args.push("--write");
  args.push("--no-errors-on-unmatched", "--files-ignore-unknown=true", ...files);
  return run("lint", node, args, { cwd: root });
}

export function biomeCi(root: string): Promise<StepResult> {
  const bin = resolveBin(root, "@biomejs/biome", "biome");
  if (!bin)
    return Promise.resolve(fail("lint", "@biomejs/biome is not installed (run: flaregate init)"));
  return run("lint", node, [bin, "ci", "."], { cwd: root });
}

type RootTsKind = "missing" | "unreadable" | "solution" | "stub" | "project";

interface RootTsShape {
  kind: RootTsKind;
  /** Projects for `tsc -p` (solution expands references; stub may follow `extends`). */
  projects: string[];
}

/**
 * One parse of the root tsconfig: solution (`files: []` + references), stub (`{}` / extends-only),
 * or a normal project. Shared by `rootTsProjects` and `typecheck`'s `tsc -b` path.
 */
export function readRootTsShape(root: string): RootTsShape {
  const file = join(root, "tsconfig.json");
  if (!existsSync(file)) return { kind: "missing", projects: [] };
  let cfg: {
    files?: unknown[];
    include?: unknown[];
    references?: { path?: string }[];
    extends?: string;
  };
  try {
    cfg = parseJsonc(readFileSync(file, "utf8"));
  } catch {
    return { kind: "unreadable", projects: ["tsconfig.json"] };
  }
  const hasFiles = Array.isArray(cfg.files) && cfg.files.length > 0;
  const hasInclude = Array.isArray(cfg.include) && cfg.include.length > 0;
  const refs = cfg.references ?? [];
  const emptyList =
    (Array.isArray(cfg.files) && cfg.files.length === 0 && !cfg.include) ||
    (Array.isArray(cfg.include) && cfg.include.length === 0 && !cfg.files?.length);
  if (refs.length && (emptyList || (!hasFiles && !hasInclude))) {
    const out: string[] = [];
    for (const r of refs) {
      if (!r.path) continue;
      const rel = posix.normalize(toPosix(r.path).replace(/^\.\//, ""));
      out.push(rel.endsWith(".json") ? rel : posix.join(rel, "tsconfig.json"));
    }
    return {
      kind: "solution",
      projects: out.filter((p) => existsSync(join(root, p))),
    };
  }
  if (!hasFiles && !hasInclude && refs.length === 0) {
    const ext = cfg.extends;
    if (typeof ext === "string" && (ext.startsWith("./") || ext.startsWith("../"))) {
      const rel = posix.normalize(toPosix(ext).replace(/^\.\//, ""));
      const target = rel.endsWith(".json") ? rel : `${rel}.json`;
      if (existsSync(join(root, target))) return { kind: "stub", projects: [target] };
    }
    return { kind: "stub", projects: [] };
  }
  return { kind: "project", projects: ["tsconfig.json"] };
}

/** The tsconfig files `tsc --noEmit` must check for the root project. */
export function rootTsProjects(root: string): string[] {
  return readRootTsShape(root).projects;
}

/**
 * One `tsc -b --noEmit` for solution roots — typechecks the ref graph without a prior warm emit.
 * Falls back to per-project `-p` when references are not `composite` (common stub layouts).
 */
async function tscSolutionBuild(root: string): Promise<StepResult> {
  const bin = resolveTsc(root, root);
  if (!bin) return fail("tsc", "typescript is not installed (run: flaregate init)");
  const r = await run("tsc", node, [bin, "-b", "--pretty", "false", "--noEmit"], { cwd: root });
  if (!r.ok && /composite|referenced project must/i.test(r.output))
    return tscProjects(root, rootTsProjects(root), {});
  return r;
}

export function typecheck(root: string, opts: { incremental?: boolean } = {}): Promise<StepResult> {
  const shape = readRootTsShape(root);
  if (shape.kind === "missing") return Promise.resolve(skipped("tsc", "no tsconfig.json"));
  // Project references: prefer `tsc -b` so dependent .d.ts do not need a prior manual warm.
  if (shape.kind === "solution") return tscSolutionBuild(root);
  return tscProjects(root, shape.projects, opts);
}

export function bunTests(
  root: string,
  files: string[] | "all",
  allBunFiles: string[],
  opts: { shuffle?: boolean } = {},
): Promise<StepResult> {
  // Never a bare `bun test`: it would also pick up the worker tests.
  // `ship` runs everything, so the list is chunked rather than passed as one huge command line.
  const list = files === "all" ? allBunFiles : files;
  if (list.length === 0) return Promise.resolve(skipped("bun", "no bun tests"));
  // `bun test <path>` treats bare names as filters; force explicit relative paths.
  const args = list.map((f) => (f.startsWith("./") ? f : `./${f}`));
  const base = opts.shuffle ? ["test", "--randomize"] : ["test"];
  return runFiles("bun", "bun", base, args, root, packageScriptEnv(root));
}

export function workerTests(root: string, files: string[]): Promise<StepResult> {
  if (files.length === 0) return Promise.resolve(skipped("worker", "no worker tests"));
  const bin = resolveBin(root, "vitest", "vitest");
  if (!bin) {
    return Promise.resolve(
      fail(
        "worker",
        "vitest is not installed, but worker tests exist.\n" +
          "Install it: npm install -D vitest@5 @cloudflare/vitest-plugin (or run: flaregate init)",
      ),
    );
  }
  return runFiles("worker", node, [bin, "run"], files, root, packageScriptEnv(root));
}

function optionalBin(
  root: string,
  step: string,
  pkg: string,
  bin: string,
  args: string[],
): Promise<StepResult> {
  const path = resolveBin(root, pkg, bin);
  if (!path) return Promise.resolve(skipped(step, "not installed (optional)"));
  return run(step, node, [path, ...args], { cwd: root });
}

export const wranglerDoctor = (root: string): Promise<StepResult> =>
  optionalBin(root, "doctor", "wrangler-doctor", "wrangler-doctor", ["--strict"]);

export const exportsShadow = (root: string): Promise<StepResult> =>
  optionalBin(root, "shadow", "exports-shadow", "exports-shadow", []);

/** `wrangler deploy --dry-run` for every Worker config, one after another (each bundles). */
export async function wranglerDryRun(
  root: string,
  configs: string[],
  notRun: string[] = [],
): Promise<StepResult> {
  const note = notRun.length ? `not dry-run: ${notRun.join(", ")}` : "";
  if (configs.length === 0) return skipped("dry-run", note || "no wrangler config");
  const bin = resolveBin(root, "wrangler", "wrangler");
  if (!bin) return fail("dry-run", "wrangler is not installed (run: flaregate init)");
  const start = performance.now();
  const outs: string[] = [];
  let ok = true;
  for (const [i, cfg] of configs.entries()) {
    const out = join(root, ".cache/flaregate/dry-run", String(i));
    const r = await run("dry-run", node, [bin, "deploy", "--dry-run", "-c", cfg, "--outdir", out], {
      cwd: root,
    });
    if (!r.ok) ok = false;
    outs.push(configs.length > 1 ? `[${cfg}]\n${r.output}` : r.output);
  }
  if (note) outs.push(note);
  return {
    name: "dry-run",
    ok,
    ...(ok && note ? { warn: true } : {}),
    ms: performance.now() - start,
    output: outs.join("\n"),
  };
}

const ESLINT_EXT = /\.(?:[cm]?[jt]sx?)$/;

/** ESLint on the given files (`"all"`: the whole repo). Read-only: never `--fix`. */
export function eslintCheck(root: string, files: string[] | "all"): Promise<StepResult> {
  const list = files === "all" ? ["."] : files.filter((f) => ESLINT_EXT.test(f));
  if (list.length === 0) return Promise.resolve(skipped("lint", "no files to lint"));
  const bin = resolveBin(root, "eslint", "eslint");
  if (!bin) return Promise.resolve(fail("lint", "eslint is not installed"));
  // ESLint 9 warns (and with --max-warnings fails) on explicitly passed ignored files.
  return runFiles("lint", node, [bin, "--no-warn-ignored"], list, root);
}

/** Typechecks each workspace with a tsconfig.json (plus the root project when asked). */
export function typecheckWorkspaces(
  root: string,
  dirs: string[],
  opts: { includeRoot: boolean; incremental?: boolean },
): Promise<StepResult> {
  // Solution root + includeRoot: one `tsc -b` covers the ref graph (same path as typecheck()).
  if (opts.includeRoot && readRootTsShape(root).kind === "solution") return tscSolutionBuild(root);
  const targets = dirs
    .map((d) => posix.join(d, "tsconfig.json"))
    .filter((p) => existsSync(join(root, p)));
  if (opts.includeRoot)
    for (const p of rootTsProjects(root)) if (!targets.includes(p)) targets.unshift(p);
  return tscProjects(root, targets, opts);
}

/** `tsc --noEmit -p <tsconfig>` for each project, a few at a time, with repo-relative paths. */
async function tscProjects(
  root: string,
  projects: string[],
  opts: { incremental?: boolean } = {},
): Promise<StepResult> {
  if (projects.length === 0) return skipped("tsc", "no affected project with a tsconfig.json");
  const bin = resolveTsc(root, root);
  if (!bin) return fail("tsc", "typescript is not installed (run: flaregate init)");
  const cacheDir = join(root, ".cache/flaregate/tsc");
  if (opts.incremental) mkdirSync(cacheDir, { recursive: true });
  const start = performance.now();
  const results: StepResult[] = [];
  const queue = [...projects];
  const width = Math.max(1, Math.min(availableParallelism() - 1, 6));
  await Promise.all(
    Array.from({ length: width }, async () => {
      for (let p = queue.shift(); p !== undefined; p = queue.shift()) {
        const dir = posix.dirname(p);
        const cwd = join(root, dir);
        const wsBin = resolveTsc(cwd, root) ?? bin;
        const args = [wsBin, "--noEmit", "--pretty", "false", "-p", posix.basename(p)];
        if (opts.incremental) {
          // Stable per-project cache so `check` remembers the last run; `ship` skips this.
          const id = p.replace(/[^A-Za-z0-9._-]+/g, "__");
          args.push(
            "--incremental",
            "true",
            "--tsBuildInfoFile",
            join(cacheDir, `${id}.tsbuildinfo`),
          );
        }
        const r = await run("tsc", node, args, { cwd });
        // tsc prints paths relative to its cwd: prefix them so they are repo-relative.
        const output =
          dir === "." ? r.output : r.output.replace(/^(?=\S[^\n]*\(\d+,\d+\): )/gm, `${dir}/`);
        results.push({ ...r, output });
      }
    }),
  );
  return {
    name: "tsc",
    ok: results.every((r) => r.ok),
    ms: performance.now() - start,
    output: results
      .filter((r) => !r.ok)
      .map((r) => r.output)
      .join("\n"),
  };
}

/** The repo runs its tests through vitest, but `vitest list` failed: never fall back to `bun test`. */
export const vitestListFailed = (): StepResult => ({
  name: "vitest",
  ok: false,
  ms: 0,
  output: "vitest list failed: run `npx vitest list` to see why (tests were not run)",
});

/** Runs the given test files under the repo's own vitest config, one run per project. */
export async function vitestProjects(
  root: string,
  files: string[] | "all",
  projects: Record<string, string>,
): Promise<StepResult> {
  const list = files === "all" ? Object.keys(projects) : files;
  if (list.length === 0) return skipped("vitest", "no tests");
  const bin = resolveBin(root, "vitest", "vitest");
  if (!bin) return fail("vitest", "vitest is not installed");
  const byProject = new Map<string, string[]>();
  for (const f of list) {
    const p = projects[f] ?? "";
    byProject.set(p, [...(byProject.get(p) ?? []), f]);
  }
  const results: StepResult[] = [];
  const env = packageScriptEnv(root);
  // Sequential: Workers pools of different projects can't share one process safely.
  for (const [p, fs] of byProject) {
    const args = [bin, "run", ...(p ? ["--project", p] : [])];
    // A whole project runs without file filters; otherwise absolute paths so a project with
    // its own `root` still matches them.
    const all = files === "all";
    results.push(
      all
        ? await run("vitest", node, args, { cwd: root, env })
        : await runFiles(
            "vitest",
            node,
            args,
            fs.map((f) => join(root, f)),
            root,
            env,
          ),
    );
  }
  return {
    name: "vitest",
    ok: results.every((r) => r.ok),
    ms: results.reduce((t, r) => t + r.ms, 0),
    output: results.map((r) => r.output).join("\n"),
  };
}

/**
 * The `tsc` a package script would run from `dir`: the nearest `node_modules/.bin/tsc` link
 * (which may come from an aliased package such as `@typescript/native`), else the `typescript`
 * package's own bin.
 */
export function resolveTsc(dir: string, root: string): string | null {
  for (let d = dir; ; d = dirname(d)) {
    const link = join(d, "node_modules", ".bin", "tsc");
    if (existsSync(link)) {
      try {
        const real = realpathSync(link);
        if (!real.endsWith(".cmd") && !readFileSync(real, "utf8").startsWith("#!/bin/sh"))
          return real;
      } catch {
        /* fall through */
      }
    }
    if (d === root || dirname(d) === d) break;
  }
  const meta = resolveBin(dir, "typescript", "tsc");
  if (meta) return meta;
  // An alias such as `"typescript": "npm:@typescript/typescript6"` names its bin differently.
  return resolveAnyBin(dir, "typescript");
}

function resolveAnyBin(dir: string, pkg: string): string | null {
  try {
    const pj = createRequire(join(dir, "package.json")).resolve(`${pkg}/package.json`);
    const meta = JSON.parse(readFileSync(pj, "utf8")) as { bin?: string | Record<string, string> };
    const rel = typeof meta.bin === "string" ? meta.bin : Object.values(meta.bin ?? {})[0];
    return rel ? join(dirname(pj), rel) : null;
  } catch {
    return null;
  }
}
