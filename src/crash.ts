import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import type { CrashRules, FlaregateConfig } from "./config.ts";
import { listFiles } from "./git.ts";
import { globToRegExp, matchesAny } from "./util.ts";

export const CRASH_PINS_PATH = ".cache/flaregate/crash-pins.json";

export interface CrashPins {
  /** Capture path → regression test paths pinned until green (or always). */
  pins: Record<string, string[]>;
}

export interface CrashSeedResult {
  /** Regression tests to force into the infected set. */
  tests: string[];
  /** Human-readable edges for the plan. */
  edges: string[];
  /** Warnings (orphan captures, oversize cap, …). */
  warnings: string[];
  /** When oversize escalates to a full sweep. */
  fullSweep: string[];
  /** Orphan captures that should fail the gate when failOnOrphan is error. */
  orphanErrors: string[];
}

const DEFAULT_REGRESSION = "**/*.{cfreplay,flaredump}.worker.{test,spec}.{ts,tsx,mts,js,mjs}";

/** Resolves crashRules with opinionated defaults. */
export function crashRulesOf(config: FlaregateConfig): CrashRules {
  const c = config.crashRules ?? {};
  return {
    enabled: c.enabled ?? true,
    globs: c.globs ?? ["**/*.cfreplay.json"],
    regressionGlobs: c.regressionGlobs ?? [DEFAULT_REGRESSION],
    pin: c.pin ?? "until-green",
    maxAffectedFiles: c.maxAffectedFiles ?? 40,
    oversize: c.oversize ?? "full-worker",
    requireReplay: c.requireReplay ?? false,
    failOnOrphan: c.failOnOrphan ?? "warn",
  };
}

export function readCrashPins(root: string): CrashPins {
  const f = join(root, CRASH_PINS_PATH);
  if (!existsSync(f)) return { pins: {} };
  try {
    const raw = JSON.parse(readFileSync(f, "utf8")) as CrashPins;
    return { pins: raw.pins && typeof raw.pins === "object" ? raw.pins : {} };
  } catch {
    return { pins: {} };
  }
}

export function writeCrashPins(root: string, pins: CrashPins): void {
  const f = join(root, CRASH_PINS_PATH);
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f, `${JSON.stringify(pins, null, 2)}\n`);
}

/** Clears until-green pins after a successful clean ship. */
export function clearCrashPins(root: string): void {
  rmSync(join(root, CRASH_PINS_PATH), { force: true });
}

/** Paths mentioned in a cfreplay stack that look like repo source files. */
export function stackFilesFromCapture(text: string): string[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return extractPathsFromStack(text);
  }
  const stacks: string[] = [];
  const walk = (v: unknown, depth: number): void => {
    if (depth > 8 || v == null) return;
    if (typeof v === "string") {
      if (v.includes("\n") && /\bat\s+/.test(v)) stacks.push(v);
      return;
    }
    if (Array.isArray(v)) {
      for (const x of v) walk(x, depth + 1);
      return;
    }
    if (typeof v === "object") {
      const o = v as Record<string, unknown>;
      for (const k of ["stack", "errorStack", "message", "error"]) {
        if (typeof o[k] === "string") walk(o[k], depth + 1);
        else if (o[k] && typeof o[k] === "object") walk(o[k], depth + 1);
      }
      if (typeof o.stack === "string") stacks.push(o.stack);
    }
  };
  walk(data, 0);
  const out = new Set<string>();
  for (const s of stacks) for (const p of extractPathsFromStack(s)) out.add(p);
  return [...out];
}

function extractPathsFromStack(stack: string): string[] {
  const out = new Set<string>();
  // "at foo (src/index.ts:10:5)" or "at foo (/src/index.ts:10:5)" or absolute .../repo/src/x.ts:1:1
  for (const m of stack.matchAll(
    /(?:^|\s|\()((?:\/?(?:[\w.-]+\/)*)?(?:src|app|apps|packages|workers|functions|lib|server)\/[\w./@+-]+\.[cm]?[jt]sx?)(?::\d+)/gm,
  )) {
    let p = (m[1] ?? "").replaceAll("\\", "/");
    if (!p || p.includes("node_modules")) continue;
    // Strip leading absolute prefixes down to the first known source root segment.
    const hit = p.match(
      /(?:^|\/)((?:src|app|apps|packages|workers|functions|lib|server)\/[\w./@+-]+\.[cm]?[jt]sx?)$/,
    );
    if (hit?.[1]) p = hit[1];
    else if (p.startsWith("/")) continue;
    out.add(posix.normalize(p));
  }
  return [...out];
}

/** Stem match: crash.cfreplay.json ↔ crash.cfreplay.worker.test.ts / crash.flaredump.worker.test.ts */
function captureStem(path: string): string {
  return posix.basename(path).replace(/\.cfreplay\.json$/i, "");
}

function regressionMatchesCapture(testPath: string, capturePath: string): boolean {
  const stem = captureStem(capturePath).toLowerCase();
  const base = posix.basename(testPath).toLowerCase();
  if (base.includes(stem) && (base.includes("cfreplay") || base.includes("flaredump"))) return true;
  // Same directory, any flaredump/cfreplay worker test next to the capture.
  if (posix.dirname(testPath) === posix.dirname(capturePath)) {
    if (/\.(cfreplay|flaredump)\.worker\.(test|spec)\./.test(base)) return true;
  }
  return false;
}

export interface CrashSeedContext {
  root: string;
  config: FlaregateConfig;
  /** All known test files (repo-relative). */
  allTests: string[];
  /** Worker entry mains (repo-relative), for full-worker oversize. */
  workerMains: string[];
  /** Worker tests that exercise a given main (by forward closure); caller supplies. */
  workerTestsForMain: (main: string) => string[];
  /** All worker tests (fallback when main unknown). */
  allWorkerTests: string[];
}

/**
 * Discovers cfreplay captures + regression tests, applies the opinionated ruleset,
 * updates pins when pin !== "off".
 */
export function applyCrashRules(ctx: CrashSeedContext): CrashSeedResult {
  const rules = crashRulesOf(ctx.config);
  const empty: CrashSeedResult = {
    tests: [],
    edges: [],
    warnings: [],
    fullSweep: [],
    orphanErrors: [],
  };
  if (!rules.enabled) return empty;

  const files = listFiles(ctx.root);
  const captureGlobs = rules.globs.map(globToRegExp);
  const regGlobs = rules.regressionGlobs.map(globToRegExp);
  const captures = files.filter((f) => matchesAny(f, captureGlobs));
  const regressions = [
    ...new Set([
      ...ctx.allTests.filter((t) => matchesAny(t, regGlobs)),
      ...files.filter((f) => matchesAny(f, regGlobs) && /\.(?:test|spec)\./.test(f)),
    ]),
  ];

  const seeded = new Set<string>();
  const edges: string[] = [];
  const warnings: string[] = [];
  const fullSweep: string[] = [];
  const orphanErrors: string[] = [];
  const pins = readCrashPins(ctx.root);
  const nextPins: Record<string, string[]> = rules.pin === "always" ? { ...pins.pins } : {};

  // Always seed matching regression tests (and pinned ones).
  for (const t of regressions) seeded.add(t);

  for (const cap of captures) {
    let text = "";
    try {
      text = readFileSync(join(ctx.root, cap), "utf8");
    } catch {
      continue;
    }
    const matched = regressions.filter((t) => regressionMatchesCapture(t, cap));
    if (matched.length === 0) {
      const msg = `${cap}: no matching flaredump/cfreplay regression test`;
      if (rules.failOnOrphan === "error") orphanErrors.push(msg);
      else if (rules.failOnOrphan === "warn") warnings.push(msg);
      continue;
    }
    for (const t of matched) seeded.add(t);

    const stackFiles = stackFilesFromCapture(text);
    const over = stackFiles.length > rules.maxAffectedFiles;
    if (over) {
      if (rules.oversize === "full-sweep") {
        fullSweep.push(
          `crash oversize ${cap} (${stackFiles.length} files > ${rules.maxAffectedFiles})`,
        );
      } else if (rules.oversize === "full-worker") {
        let n = 0;
        for (const main of ctx.workerMains) {
          const tests = ctx.workerTestsForMain(main);
          for (const t of tests) {
            seeded.add(t);
            n++;
          }
        }
        if (n === 0) for (const t of ctx.allWorkerTests) seeded.add(t);
        edges.push(
          `cfreplay oversize ${cap} -> worker tests (stack ${stackFiles.length} > ${rules.maxAffectedFiles})`,
        );
      } else {
        // cap: keep only the matched regressions
        warnings.push(
          `${cap}: stack touches ${stackFiles.length} files (max ${rules.maxAffectedFiles}); seeding matched regressions only`,
        );
      }
    } else {
      edges.push(`cfreplay ${cap} -> ${matched.length} regression test(s)`);
    }

    if (rules.pin === "until-green" || rules.pin === "always") {
      nextPins[cap] = matched;
    }
  }

  // Re-apply previous until-green / always pins even if capture was removed from tracking briefly.
  if (rules.pin !== "off") {
    for (const [cap, tests] of Object.entries(pins.pins)) {
      for (const t of tests) {
        if (existsSync(join(ctx.root, t))) seeded.add(t);
      }
      if (rules.pin === "until-green" && !(cap in nextPins) && existsSync(join(ctx.root, cap))) {
        nextPins[cap] = tests;
      }
      if (rules.pin === "always") nextPins[cap] = tests;
    }
  }

  if (rules.pin === "until-green" || rules.pin === "always") {
    writeCrashPins(ctx.root, { pins: nextPins });
  } else {
    clearCrashPins(ctx.root);
  }

  if (seeded.size) edges.push(`crash-ruleset -> ${seeded.size} test(s)`);

  return {
    tests: [...seeded].sort((a, b) => a.localeCompare(b)),
    edges,
    warnings,
    fullSweep,
    orphanErrors,
  };
}
