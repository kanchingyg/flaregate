import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, posix } from "node:path";
import { type FlaregateConfig, PLAN_PATH } from "./config.ts";
import {
  type Baseline,
  type Change,
  changedFiles,
  diffHunks,
  type FileHunks,
  resolveBaseline,
  showAt,
} from "./git.ts";
import {
  buildGraph,
  closure,
  exportsOverlappingLines,
  type Graph,
  lineOf,
  type ModuleInfo,
  type ParseCtx,
  parseModule,
} from "./graph.ts";
import { globToRegExp, matchesAny, parseJsonc, trySh } from "./util.ts";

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
  interactions: string[];
  cone: string[];
  runtimeEdges: string[];
  tests: TestSplit;
  allTests: TestSplit;
  lintFiles: string[];
}

export interface BuildPlanOpts {
  root: string;
  base?: string;
  config: FlaregateConfig;
  /** Write plan.json (default true). */
  write?: boolean;
}

export const BIOME_EXT = /\.(?:[cm]?[jt]sx?|json|jsonc|css|graphql|html|vue|svelte|astro)$/;
const STRIP_EXT = /\.(?:d\.ts|[cm]?[jt]sx?|json)$/;
const stripExt = (p: string): string => p.replace(STRIP_EXT, "");
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const sorted = (s: Iterable<string>): string[] => [...s].sort(cmp);

interface WranglerInfo {
  main?: string;
  bindings: string[];
}

export const WRANGLER_NAMES = ["wrangler.jsonc", "wrangler.json", "wrangler.toml"];

function readWrangler(root: string): WranglerInfo | null {
  const name = WRANGLER_NAMES.find((n) => existsSync(join(root, n)));
  if (!name) return null;
  const text = readFileSync(join(root, name), "utf8");
  if (name.endsWith(".toml")) {
    // Only `main` and D1 `binding` are needed; a regex is enough for both.
    const main = /^\s*main\s*=\s*["']([^"']+)["']/m.exec(text)?.[1];
    const bindings = [...text.matchAll(/^\s*binding\s*=\s*["']([^"']+)["']/gm)].map(
      (m) => m[1] as string,
    );
    return { ...(main ? { main } : {}), bindings };
  }
  try {
    const cfg = parseJsonc<{ main?: string; d1_databases?: { binding?: string }[] }>(text);
    return {
      ...(cfg.main ? { main: cfg.main } : {}),
      bindings: (cfg.d1_databases ?? []).map((d) => d.binding).filter((b): b is string => !!b),
    };
  } catch {
    return { bindings: [] };
  }
}

export function hasWranglerConfig(root: string): boolean {
  return WRANGLER_NAMES.some((n) => existsSync(join(root, n)));
}

/** True when `lines` contain a line not inside any export span (helpers, imports, top-level code). */
function touchesOutsideExports(text: string, info: ModuleInfo, lines: number[]): boolean {
  const covered = new Set<number>();
  for (const e of info.exports) {
    const a = lineOf(text, e.start);
    const b = lineOf(text, Math.max(e.start, e.end - 1));
    for (let l = a; l <= b; l++) covered.add(l);
  }
  const total = text.split("\n").length;
  return lines.some((l) => l <= total && !covered.has(l));
}

function touchedNamesFor(
  ctx: ParseCtx,
  root: string,
  base: string,
  ch: Change,
  info: ModuleInfo,
  hunks: FileHunks | undefined,
): { names: Set<string>; baseInfo: ModuleInfo | null } {
  const all = (): Set<string> => new Set(["*"]);
  if (ch.kind === "A" || ch.kind === "U") return { names: all(), baseInfo: null };
  let newText = "";
  try {
    newText = readFileSync(join(root, ch.path), "utf8");
  } catch {
    return { names: all(), baseInfo: null };
  }
  const baseText = showAt(root, base, ch.from ?? ch.path);
  const baseInfo = baseText === null ? null : parseModule(ctx, ch.path, baseText);
  if (!hunks) return { names: new Set(), baseInfo };
  const names = new Set<string>(exportsOverlappingLines(newText, info, hunks.added));
  if (touchesOutsideExports(newText, info, hunks.added)) names.add("*");
  if (baseText !== null && baseInfo) {
    for (const n of exportsOverlappingLines(baseText, baseInfo, hunks.removed)) names.add(n);
    if (touchesOutsideExports(baseText, baseInfo, hunks.removed)) names.add("*");
  } else if (hunks.removed.length) names.add("*");
  return { names, baseInfo };
}

/** Importers (and barrel chains) that consume any of the touched names of `file`. */
function propagate(graph: Graph, file: string, names: Set<string>, out: Set<string>): void {
  const seen = new Set<string>();
  const visit = (f: string, ns: Set<string>): void => {
    const key = `${f}\0${[...ns].sort(cmp).join(",")}`;
    if (seen.has(key)) return;
    seen.add(key);
    const wantsAll = ns.has("*");
    for (const imp of graph.reverse.get(f) ?? []) {
      const mod = graph.modules.get(imp);
      if (!mod) continue;
      const ref = mod.imports.find((i) => i.target === f);
      if (!ref) continue;
      const consumes = wantsAll || ref.names.includes("*") || ref.names.some((n) => ns.has(n));
      if (consumes) out.add(imp);
      // Barrel: does this importer re-export what was touched?
      const passed = new Set<string>();
      for (const ex of mod.exports) {
        if (ex.from !== f) continue;
        if (ex.star) for (const n of ns) passed.add(n);
        else if (wantsAll || ns.has(ex.orig ?? ex.name)) passed.add(ex.name);
      }
      if (passed.size) visit(imp, passed);
    }
  };
  visit(file, names);
}

function findDeletedImporters(
  root: string,
  base: string,
  graph: Graph,
  deleted: string[],
): Set<string> {
  const out = new Set<string>();
  for (const d of deleted) {
    const noExt = stripExt(d);
    const cands = new Set([noExt]);
    if (posix.basename(noExt) === "index") cands.add(posix.dirname(noExt));
    for (const [f, info] of graph.modules) {
      for (const spec of info.unresolved) {
        if (!spec.startsWith(".")) continue;
        const t = posix.normalize(posix.join(posix.dirname(f), spec));
        if (cands.has(t) || cands.has(stripExt(t))) out.add(f);
      }
    }
    // Importers in the base revision.
    let stem = posix.basename(noExt);
    if (stem === "index") stem = posix.basename(posix.dirname(noExt));
    if (!stem || stem === ".") continue;
    const grep = trySh("git", ["grep", "-l", "-F", stem, base, "--", "."], root);
    if (!grep) continue;
    for (const line of grep.split("\n").filter(Boolean)) {
      const path = line.slice(base.length + 1);
      if (path === d || !graph.files.has(path)) continue;
      const baseText = showAt(root, base, path);
      if (baseText?.includes(stem)) out.add(path);
    }
  }
  return out;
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
  const hunks = diffHunks(root, base);

  const affected = new Set<string>();
  const deletedSet = new Set<string>();
  for (const c of changes) {
    if (c.kind === "D") deletedSet.add(c.path);
    else {
      affected.add(c.path);
      if (c.kind === "R" && c.from) deletedSet.add(c.from);
    }
  }

  const { graph, ctx } = buildGraph(root, config);
  const fullGlobs = config.fullSweep.map(globToRegExp);
  const fullSweep: string[] = [];
  for (const p of affected) if (matchesAny(p, fullGlobs)) fullSweep.push(`changed ${p}`);
  for (const p of deletedSet) if (matchesAny(p, fullGlobs)) fullSweep.push(`deleted ${p}`);
  for (const p of affected) {
    if (!p.endsWith(".d.ts") || !existsSync(join(root, p))) continue;
    const info = graph.modules.get(p) ?? parseModule(ctx, p, readFileSync(join(root, p), "utf8"));
    if (!info.isModule && info.imports.length === 0 && info.exports.length === 0) {
      fullSweep.push(`ambient declaration ${p}`);
    }
  }

  // Interactions (line-level).
  const interactions = new Set<string>(affected);
  for (const c of changes) {
    if (c.kind === "D" || !graph.files.has(c.path)) continue;
    const info = graph.modules.get(c.path);
    if (!info) continue;
    const { names, baseInfo } = touchedNamesFor(ctx, root, base, c, info, hunks.get(c.path));
    if (names.size) propagate(graph, c.path, names, interactions);
    const baseTargets = new Set(baseInfo?.imports.map((i) => i.target) ?? []);
    for (const imp of info.imports) {
      if (!baseTargets.has(imp.target) && graph.files.has(imp.target)) interactions.add(imp.target);
    }
  }

  // Deleted-file importers.
  const deleted = sorted(deletedSet);
  const deletedImporters = findDeletedImporters(root, base, graph, deleted);
  for (const f of deletedImporters) interactions.add(f);

  // Reverse-only cone.
  const seeds = [...affected].filter((p) => graph.reverse.has(p));
  // A dynamic import with an unknowable target could load anything that changed.
  if (affected.size > 0) {
    for (const [f, info] of graph.modules) if (info.dynamicOpaque) seeds.push(f);
  }
  for (const f of deletedImporters) seeds.push(f);
  const cone = closure(seeds, graph.reverse);

  // Tests.
  const testGlobs = config.tests.map(globToRegExp);
  const workerGlobs = config.workerTests.map(globToRegExp);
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
  const wrangler = readWrangler(root);
  const touchedPaths = [...affected, ...deleted];
  if (touchedPaths.some((p) => matchesAny(p, migGlobs))) {
    let cands = workerAll.filter((t) => anyMod(t, (m) => m.usesCloudflareRuntime));
    if (wrangler?.bindings.length) {
      // Tests share most of their closure, so check each file once.
      const mentions = new Map<string, boolean>();
      const mentionsBinding = (f: string): boolean => {
        let hit = mentions.get(f);
        if (hit === undefined) {
          try {
            const text = readFileSync(join(root, f), "utf8");
            hit = wrangler.bindings.some((b) => text.includes(b));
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
  if (wrangler?.main) {
    const mainRel = posix.normalize(wrangler.main.replace(/^\.\//, ""));
    const mainFile = [
      mainRel,
      ...[".ts", ".tsx", ".js", ".mjs"].map((e) => stripExt(mainRel) + e),
    ].find((f) => graph.files.has(f));
    if (mainFile) {
      const mainClosure = fwdClosure(mainFile);
      const routeGlobs = config.routeRegistry.map(globToRegExp);
      const hit =
        [...affected].some((p) => mainClosure.has(p) || matchesAny(p, routeGlobs)) ||
        (deletedImporters.size > 0 && [...deletedImporters].some((p) => mainClosure.has(p)));
      if (hit) {
        const entryTests = allTestFiles.filter((t) => anyMod(t, (m) => m.usesWorkerEntry));
        if (entryTests.length) {
          for (const t of entryTests) infected.add(t);
          runtimeEdges.push(`worker-entry -> ${entryTests.length} test(s)`);
        }
      }
    }
  }

  const mode: Plan["mode"] =
    fullSweep.length > 0 || infected.size > config.fullSweepThreshold ? "full" : "infected";
  const chosen = mode === "full" ? new Set(allTestFiles) : infected;
  const lintFiles = sorted(
    [...affected].filter((p) => BIOME_EXT.test(p) && existsSync(join(root, p))),
  );

  const plan: Plan = {
    generatedAt: new Date().toISOString(),
    baseline,
    mode,
    fullSweep,
    affected: sorted(affected),
    deleted,
    interactions: sorted(interactions),
    cone: sorted(cone),
    runtimeEdges,
    tests: {
      bun: bunAll.filter((t) => chosen.has(t)),
      worker: workerAll.filter((t) => chosen.has(t) && workerSet.has(t)),
    },
    allTests: { bun: bunAll, worker: workerAll },
    lintFiles,
  };
  if (opts.write !== false) {
    const out = join(root, PLAN_PATH);
    mkdirSync(join(out, ".."), { recursive: true });
    writeFileSync(out, `${JSON.stringify(plan, null, 2)}\n`);
  }
  return plan;
}

export function readPlan(root: string): Plan | null {
  const f = join(root, PLAN_PATH);
  if (!existsSync(f)) return null;
  return JSON.parse(readFileSync(f, "utf8")) as Plan;
}
