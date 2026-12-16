import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, posix } from "node:path";
import { type FlaregateConfig, PLAN_PATH } from "./config.ts";
import { applyCrashRules } from "./crash.ts";
import { type Baseline, changedFiles, listFiles, resolveBaseline } from "./git.ts";
import { buildGraph, closure, type Graph, type ModuleInfo } from "./graph.ts";
import { globToRegExp, matchesAny, parseJsonc, trySh } from "./util.ts";
import { detectTestRunner, owningWorkspace, vitestList, workspaceDirs } from "./workspace.ts";

export interface TestSplit {
  bun: string[];
  worker: string[];
}

export interface Plan {
  generatedAt: string;
  baseline: Baseline;
  mode: "infected" | "full";
  fullSweep: string[];
  affected: string[];
  deleted: string[];
  cone: string[];
  runtimeEdges: string[];
  /** Crash-ruleset warnings (orphan captures, oversize cap, …). */
  crashWarnings?: string[];
  /** Orphan captures when failOnOrphan is error — ship/check should fail. */
  crashOrphans?: string[];
  tests: TestSplit;
  allTests: TestSplit;
  /** Lintable files in the blast radius (`affected ∪ cone`). */
  lintFiles: string[];
  /** Test runner in use; for "vitest", `projects` maps each test file to its vitest project. */
  runner?: "split" | "vitest";
  projects?: Record<string, string>;
  /**
   * Workspaces to typecheck. `affected` is already every workspace when `mode === "full"`.
   * `includeRoot`: also typecheck the root project (root-owned files, or full mode).
   */
  workspaces?: { all: string[]; affected: string[]; includeRoot: boolean };
}

export interface BuildPlanOpts {
  root: string;
  base?: string;
  config: FlaregateConfig;
  /** Write plan.json (default true). */
  write?: boolean;
}

export const BIOME_EXT = /\.(?:[cm]?[jt]sx?|json|jsonc|css|graphql|html|vue|svelte|astro)$/;

/**
 * Split a vitest `list` map: files that import `node:test` run under bun; the rest stay on
 * vitest (and in `projects` so the CF plugin never sees them).
 */
export function peelNodeTests(
  listed: Map<string, string>,
  modules: Map<string, Pick<ModuleInfo, "usesNodeTest">>,
): { bun: string[]; worker: string[]; projects: Record<string, string> } {
  const bun: string[] = [];
  const worker: string[] = [];
  const projects: Record<string, string> = {};
  for (const [f, project] of [...listed].sort(([a], [b]) => cmp(a, b))) {
    if (modules.get(f)?.usesNodeTest) bun.push(f);
    else {
      worker.push(f);
      projects[f] = project;
    }
  }
  return { bun, worker, projects };
}
const STRIP_EXT = /\.(?:d\.ts|[cm]?[jt]sx?|json)$/;
const stripExt = (p: string): string => p.replace(STRIP_EXT, "");
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const sorted = (s: Iterable<string>): string[] => [...s].sort(cmp);

interface WranglerInfo {
  main?: string;
  bindings: string[];
}

export const WRANGLER_NAMES = ["wrangler.jsonc", "wrangler.json", "wrangler.toml"];
const WRANGLER_NAME_SET = new Set(WRANGLER_NAMES);
/** Template / example names that are not a real Worker config yet. */
const WRANGLER_TEMPLATE_RE = /^wrangler\.(?:toml|jsonc?)\.(?:template|example|sample)$/i;

/**
 * Walk the tree for on-disk wrangler configs (includes gitignored files; skips node_modules).
 * Sorted shallow-first so a root Worker wins over nested ones for init defaults.
 */
export function findWranglerConfigs(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, rel: string): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name === "node_modules" || e.name === ".git") continue;
      const childRel = rel ? posix.join(rel, e.name) : e.name;
      if (e.isDirectory()) walk(join(dir, e.name), childRel);
      else if (e.isFile() && WRANGLER_NAME_SET.has(e.name)) out.push(childRel);
    }
  };
  walk(root, "");
  return out.sort((a, b) => a.split("/").length - b.split("/").length || cmp(a, b));
}

/** On-disk wrangler.*.template / .example / .sample paths (repo-relative). */
export function findWranglerTemplates(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, rel: string): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name === "node_modules" || e.name === ".git") continue;
      const childRel = rel ? posix.join(rel, e.name) : e.name;
      if (e.isDirectory()) walk(join(dir, e.name), childRel);
      else if (e.isFile() && WRANGLER_TEMPLATE_RE.test(e.name)) out.push(childRel);
    }
  };
  walk(root, "");
  return out.sort(cmp);
}

function readWrangler(root: string, rel: string): WranglerInfo {
  const text = readFileSync(join(root, rel), "utf8");
  const dir = posix.dirname(rel);
  const at = (m: string): string => posix.normalize(posix.join(dir, m));
  if (rel.endsWith(".toml")) {
    // Only `main` and D1 `binding` are needed; a regex is enough for both.
    const main = /^\s*main\s*=\s*["']([^"']+)["']/m.exec(text)?.[1];
    const bindings = [...text.matchAll(/^\s*binding\s*=\s*["']([^"']+)["']/gm)].map(
      (m) => m[1] as string,
    );
    return { ...(main ? { main: at(main) } : {}), bindings };
  }
  try {
    const cfg = parseJsonc<{ main?: string; d1_databases?: { binding?: string }[] }>(text);
    return {
      ...(cfg.main ? { main: at(cfg.main) } : {}),
      bindings: (cfg.d1_databases ?? []).map((d) => d.binding).filter((b): b is string => !!b),
    };
  } catch {
    return { bindings: [] };
  }
}

/**
 * Configs `ship` dry-runs: `config.dryRun` if set (`false`: none), else every Worker whose assets
 * exist. A config with `assets` but no built directory (or none set, as with the Vite plugin)
 * can't bundle before the repo's own build, so it is skipped with a reason instead of failing.
 */
export function dryRunConfigs(
  root: string,
  config: FlaregateConfig,
): { run: string[]; skipped: string[] } {
  if (config.dryRun === false) return { run: [], skipped: [] };
  if (config.dryRun)
    return { run: config.dryRun.filter((f) => existsSync(join(root, f))), skipped: [] };
  const run: string[] = [];
  const skipped: string[] = [];
  for (const f of wranglerConfigs(root, config)) {
    let assets: { directory?: string } | undefined;
    try {
      if (!f.endsWith(".toml"))
        assets = parseJsonc<{ assets?: { directory?: string } }>(
          readFileSync(join(root, f), "utf8"),
        ).assets;
    } catch {
      /* let wrangler report it */
    }
    if (
      assets &&
      (!assets.directory || !existsSync(join(root, posix.dirname(f), assets.directory)))
    )
      skipped.push(`${f} (assets not built)`);
    else run.push(f);
  }
  if (run.length === 0 && skipped.length === 0) {
    const templates = findWranglerTemplates(root);
    if (templates.length)
      skipped.push(
        `wrangler only as template (${templates.join(", ")}); copy to wrangler.toml/json before dry-run`,
      );
  }
  return { run, skipped };
}

/**
 * Repo-relative wrangler configs: `config.wranglerConfigs`, else union of git-listed and on-disk
 * (so gitignored `wrangler.toml` still dry-runs), root first.
 */
export function wranglerConfigs(root: string, config: FlaregateConfig): string[] {
  if (config.wranglerConfigs)
    return config.wranglerConfigs.filter((f) => existsSync(join(root, f)));
  const names = new Set(WRANGLER_NAMES);
  const fromGit = listFiles(root).filter(
    (f) => names.has(posix.basename(f)) && !f.split("/").includes("node_modules"),
  );
  return [...new Set([...fromGit, ...findWranglerConfigs(root)])].sort(
    (a, b) => a.split("/").length - b.split("/").length || cmp(a, b),
  );
}

function findDeletedImporters(
  root: string,
  base: string,
  graph: Graph,
  deleted: string[],
): Set<string> {
  const out = new Set<string>();
  const cands = new Set<string>();
  const stems = new Set<string>();
  for (const d of deleted) {
    const noExt = stripExt(d);
    cands.add(noExt);
    if (posix.basename(noExt) === "index") cands.add(posix.dirname(noExt));
    let stem = posix.basename(noExt);
    if (stem === "index") stem = posix.basename(posix.dirname(noExt));
    if (stem && stem !== ".") stems.add(stem);
  }
  for (const [f, info] of graph.modules) {
    for (const spec of info.unresolved) {
      if (!spec.startsWith(".")) continue;
      const t = posix.normalize(posix.join(posix.dirname(f), spec));
      if (cands.has(t) || cands.has(stripExt(t))) out.add(f);
    }
  }
  if (stems.size === 0) return out;
  // Importers in the base revision: one grep for every stem.
  const args = ["grep", "-l", "-F"];
  for (const s of stems) args.push("-e", s);
  const grep = trySh("git", [...args, base, "--", "."], root);
  if (!grep) return out;
  const del = new Set(deleted);
  for (const line of grep.split("\n")) {
    if (!line) continue;
    const path = line.slice(base.length + 1);
    if (!del.has(path) && graph.files.has(path)) out.add(path);
  }
  return out;
}

/** package.json keys that cannot change what code runs or resolves. */
const INERT_PKG_KEYS = [
  "scripts",
  "description",
  "keywords",
  "author",
  "contributors",
  "license",
  "repository",
  "homepage",
  "bugs",
  "funding",
  "version",
];

const canon = (v: unknown): string =>
  JSON.stringify(v, (_k, x: unknown) =>
    x && typeof x === "object" && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => cmp(a, b)))
      : x,
  );

/** True when a package.json differs from the baseline only in scripts/metadata. */
function onlyInertPkgChange(root: string, base: string, path: string): boolean {
  const before = trySh("git", ["show", `${base}:${path}`], root);
  if (before === null) return false;
  try {
    const a = JSON.parse(before) as Record<string, unknown>;
    const b = JSON.parse(readFileSync(join(root, path), "utf8")) as Record<string, unknown>;
    for (const k of INERT_PKG_KEYS) {
      delete a[k];
      delete b[k];
    }
    return canon(a) === canon(b);
  } catch {
    return false;
  }
}

const testStem = (p: string): string =>
  posix
    .basename(p)
    .replace(/\.(?:test|spec)\.[^.]+$/, "")
    .replace(/\.worker$/, "");
const srcStem = (p: string): string => posix.basename(p).replace(/\.[^.]+$/, "");
const inTestDir = (p: string): boolean =>
  p.split("/").some((s) => /^(?:tests?|__tests__)$/.test(s));

export function buildPlan(opts: BuildPlanOpts): Plan {
  const { root, config } = opts;
  const baseline = resolveBaseline(root, opts.base);
  const base = baseline.sha;
  const ignore = (p: string): boolean =>
    p.startsWith(".cache/") || p.split("/").includes("node_modules");
  const changes = changedFiles(root, base).filter((c) => !ignore(c.path));

  const affected = new Set<string>();
  const deletedSet = new Set<string>();
  for (const c of changes) {
    if (c.kind === "D") deletedSet.add(c.path);
    else {
      affected.add(c.path);
      if (c.kind === "R" && c.from) deletedSet.add(c.from);
    }
  }

  const { graph } = buildGraph(root, config);
  const fullGlobs = config.fullSweep.map(globToRegExp);
  const fullSweep: string[] = [];
  for (const p of affected) {
    if (!matchesAny(p, fullGlobs)) continue;
    if (posix.basename(p) === "package.json" && onlyInertPkgChange(root, base, p)) continue;
    fullSweep.push(`changed ${p}`);
  }
  for (const p of deletedSet) if (matchesAny(p, fullGlobs)) fullSweep.push(`deleted ${p}`);
  // Ambient `.d.ts` stays in `affected` for lint/tsc but does **not** force a full test sweep —
  // monorepos often add shim declarations while editing one package (edgeever dogfood).

  // Deleted-file importers.
  const deleted = sorted(deletedSet);
  const deletedImporters = findDeletedImporters(root, base, graph, deleted);

  // Tests (needed before opaque-dynamic seeding so test files are excluded).
  const testGlobs = config.tests.map(globToRegExp);
  const workerGlobs = config.workerTests.map(globToRegExp);

  // Reverse-only cone.
  const seeds = [...affected].filter((p) => graph.reverse.has(p));
  // A dynamic import with an unknowable target could load anything that changed —
  // but only for source modules. Opaque `import(x)` inside tests (loaders, fixtures)
  // must not seed every test file into the cone on an unrelated edit.
  if (affected.size > 0) {
    for (const [f, info] of graph.modules) {
      if (info.dynamicOpaque && !matchesAny(f, testGlobs)) seeds.push(f);
    }
  }
  for (const f of deletedImporters) seeds.push(f);
  const cone = closure(seeds, graph.reverse);
  const allTestFiles = sorted([...graph.files].filter((f) => matchesAny(f, testGlobs)));
  const fwd = new Map<string, Set<string>>();
  const fwdClosure = (t: string): Set<string> => {
    const c = fwd.get(t) ?? closure([t], graph.forward);
    fwd.set(t, c);
    return c;
  };
  const anyMod = (t: string, pred: (m: ModuleInfo) => boolean): boolean =>
    [...fwdClosure(t)].some((f) => {
      const m = graph.modules.get(f);
      return m ? pred(m) : false;
    });
  const isWorker = (t: string): boolean =>
    matchesAny(t, workerGlobs) || anyMod(t, (m) => m.usesCloudflareRuntime);
  const workerAll = allTestFiles.filter(isWorker);
  const bunAll = allTestFiles.filter((t) => !isWorker(t));
  const workerSet = new Set(workerAll);

  const infected = new Set<string>();
  for (const f of cone) if (matchesAny(f, testGlobs)) infected.add(f);
  // Colocated tests.
  const byStem = new Map<string, string[]>();
  for (const t of allTestFiles) {
    const k = testStem(t);
    byStem.set(k, [...(byStem.get(k) ?? []), t]);
  }
  for (const a of affected) {
    if (matchesAny(a, testGlobs)) continue;
    for (const t of byStem.get(srcStem(a)) ?? []) {
      if (posix.dirname(t) === posix.dirname(a) || inTestDir(t)) infected.add(t);
    }
  }

  // Runtime-only edges.
  const runtimeEdges: string[] = [];
  const migGlobs = config.migrations.map(globToRegExp);
  const workers = wranglerConfigs(root, config).map((f) => readWrangler(root, f));
  const bindings = [...new Set(workers.flatMap((w) => w.bindings))];
  const touchedPaths = [...affected, ...deleted];
  if (touchedPaths.some((p) => matchesAny(p, migGlobs))) {
    let cands = workerAll.filter((t) => anyMod(t, (m) => m.usesCloudflareRuntime));
    if (bindings.length) {
      // Tests share most of their closure, so check each file once.
      const mentions = new Map<string, boolean>();
      const mentionsBinding = (f: string): boolean => {
        let hit = mentions.get(f);
        if (hit === undefined) {
          try {
            const text = readFileSync(join(root, f), "utf8");
            hit = bindings.some((b) => text.includes(b));
          } catch {
            hit = false;
          }
          mentions.set(f, hit);
        }
        return hit;
      };
      const refined = cands.filter((t) => [...fwdClosure(t)].some(mentionsBinding));
      if (refined.length) cands = refined;
    }
    if (cands.length) {
      for (const t of cands) infected.add(t);
      runtimeEdges.push(`migrations -> ${cands.length} worker test(s)`);
    }
  }
  let entryHit = false;
  for (const w of workers) {
    if (!w.main || entryHit) continue;
    const mainRel = w.main;
    const mainFile = [
      mainRel,
      ...[".ts", ".tsx", ".js", ".mjs"].map((e) => stripExt(mainRel) + e),
    ].find((f) => graph.files.has(f));
    if (mainFile) {
      const mainClosure = fwdClosure(mainFile);
      const hit =
        [...affected].some((p) => mainClosure.has(p)) ||
        (deletedImporters.size > 0 && [...deletedImporters].some((p) => mainClosure.has(p)));
      if (hit) entryHit = true;
    }
  }
  if (entryHit) {
    const entryTests = allTestFiles.filter((t) => anyMod(t, (m) => m.usesWorkerEntry));
    if (entryTests.length) {
      for (const t of entryTests) infected.add(t);
      runtimeEdges.push(`worker-entry -> ${entryTests.length} test(s)`);
    }
  }

  // Flaredump / cfreplay crash ruleset: seed regressions, escalate oversize cones.
  const workerMains = workers.map((w) => w.main).filter((m): m is string => !!m);
  const crash = applyCrashRules({
    root,
    config,
    allTests: allTestFiles,
    workerMains,
    allWorkerTests: workerAll,
    workerTestsForMain: (main) => {
      const mainFile = [
        main,
        ...[".ts", ".tsx", ".js", ".mjs"].map((e) => stripExt(main) + e),
      ].find((f) => graph.files.has(f));
      if (!mainFile) return workerAll;
      const mainClosure = fwdClosure(mainFile);
      return workerAll.filter((t) =>
        [...fwdClosure(t)].some((f) => mainClosure.has(f) || f === mainFile),
      );
    },
  });
  for (const t of crash.tests) infected.add(t);
  runtimeEdges.push(...crash.edges);
  fullSweep.push(...crash.fullSweep);

  const mode: Plan["mode"] =
    fullSweep.length > 0 || infected.size > config.fullSweepThreshold ? "full" : "infected";
  const chosen = mode === "full" ? new Set(allTestFiles) : infected;
  const lintable = (p: string): boolean => BIOME_EXT.test(p) && existsSync(join(root, p));
  const lintFiles = sorted(
    new Set([...affected, ...cone].filter(lintable)),
  );

  let tests: TestSplit = {
    bun: bunAll.filter((t) => chosen.has(t)),
    worker: workerAll.filter((t) => chosen.has(t) && workerSet.has(t)),
  };
  let allTests: TestSplit = { bun: bunAll, worker: workerAll };
  const runner = detectTestRunner(root, config);
  let projects: Record<string, string> | undefined;
  if (runner === "vitest") {
    // vitest's own config (projects, include/exclude) decides which files are tests and where
    // they run; the graph only decides which of them are infected. Peel `node:test` suites
    // into bun so they never ride the Cloudflare vitest plugin (nodewarden dogfood).
    const listed = vitestList(root);
    if (listed) {
      const peeled = peelNodeTests(listed, graph.modules);
      projects = peeled.projects;
      allTests = { bun: peeled.bun, worker: peeled.worker };
      tests = {
        bun: mode === "full" ? peeled.bun : peeled.bun.filter((t) => infected.has(t)),
        worker: mode === "full" ? peeled.worker : peeled.worker.filter((t) => infected.has(t)),
      };
    } else {
      // Never fall back to `bun test` for a vitest repo: check/ship report the failed listing.
      tests = { bun: [], worker: [] };
      allTests = { bun: [], worker: [] };
    }
  }
  const wsDirs = workspaceDirs(root);
  let workspaces: Plan["workspaces"];
  if (wsDirs.length) {
    const hit = new Set<string>();
    for (const f of [...affected, ...cone, ...deleted]) {
      const w = owningWorkspace(wsDirs, f);
      if (w) hit.add(w);
    }
    const includeRoot =
      mode === "full" ||
      [...affected].some((f) => !wsDirs.some((w) => f.startsWith(`${w}/`)));
    workspaces = {
      all: wsDirs,
      affected: mode === "full" ? wsDirs : sorted(hit),
      includeRoot,
    };
  }

  const plan: Plan = {
    generatedAt: new Date().toISOString(),
    baseline,
    mode,
    fullSweep,
    affected: sorted(affected),
    deleted,
    cone: sorted(cone),
    runtimeEdges,
    ...(crash.warnings.length ? { crashWarnings: crash.warnings } : {}),
    ...(crash.orphanErrors.length ? { crashOrphans: crash.orphanErrors } : {}),
    tests,
    allTests,
    lintFiles,
    runner,
    ...(projects ? { projects } : {}),
    ...(workspaces ? { workspaces } : {}),
  };
  if (opts.write !== false) {
    const out = join(root, PLAN_PATH);
    mkdirSync(join(out, ".."), { recursive: true });
    writeFileSync(out, `${JSON.stringify(plan, null, 2)}\n`);
  }
  return plan;
}
