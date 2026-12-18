import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseJsonc } from "./util.ts";

/**
 * Opinionated flaredump / `.cfreplay.json` → infected-cone ruleset.
 * All fields optional in user config; defaults are applied in `crashRulesOf`.
 */
export interface CrashRules {
  enabled: boolean;
  /** Capture files to discover. */
  globs: string[];
  /** Regression tests always seeded into the cone. */
  regressionGlobs: string[];
  /** `always` permanent seed; `until-green` until clean ship; `off` discover only. */
  pin: "always" | "until-green" | "off";
  /** Stack/imported file count above this escalates via `oversize`. */
  maxAffectedFiles: number;
  /** When the crash cone is oversized. */
  oversize: "full-worker" | "full-sweep" | "cap";
  /** Re-replay capture with flaredump before accepting green (when bridge/CLI present). */
  requireReplay: boolean;
  /** Capture with no matching regression test. */
  failOnOrphan: "warn" | "error" | "ignore";
}

/**
 * flaregate works from the git root (it resolves it even when run from a subfolder). Every
 * `wrangler.{jsonc,json,toml}` in the repo is a Worker: each gets its own dry-run in `ship` and its
 * own runtime edges. Set `wranglerConfigs` to pick them by hand.
 */
export interface FlaregateConfig {
  /** Globs of source files that make up the import graph. */
  sources: string[];
  /** Globs that identify test files. */
  tests: string[];
  /** Test files matching these always run under the Workers vitest plugin. */
  workerTests: string[];
  /** Any change matching these forces a full sweep (every test). */
  fullSweep: string[];
  /** D1 migration globs: changes infect worker tests touching D1. */
  migrations: string[];
  /** Above this many infected tests, just run all of them. */
  fullSweepThreshold: number;
  /**
   * Static security checks in `ship`: true/"error" (default) blocks only hard findings
   * (tracked `.dev.vars`, wrangler secret vars, missing lockfile); heuristics (D1 / isolate
   * state / SSRF-ish fetch) warn. `"warn"` never blocks; `false` disables.
   */
  security: boolean | "warn" | "error";
  /** Linter: "auto" (ESLint if the repo has an ESLint config, else Biome), "biome", "eslint", "none". */
  lint: "auto" | "biome" | "eslint" | "none";
  /**
   * Test runner: "auto" (vitest when the repo's test scripts use vitest and none use `bun test`),
   * "split" (pure tests under Bun, Worker tests under vitest) or "vitest" (every test under the
   * repo's own vitest config, grouped by project).
   */
  testRunner: "auto" | "split" | "vitest";
  /**
   * `ship` runs Bun tests in random order (`bun test --randomize`, the seed shows on failure).
   * Catches tests that pass alone and fail in the full suite. Off by default: it can fail a repo
   * that has order-dependent tests today. Chunked runs shuffle within each chunk.
   */
  shuffle?: boolean;
  /** Wrangler configs (repo-relative). Unset: every tracked `wrangler.{jsonc,json,toml}`. */
  wranglerConfigs?: string[];
  /** Configs `ship` dry-runs. Unset: every Worker whose assets are built; `false`: none. */
  dryRun?: string[] | false;
  /** Flaredump crash → infected cone policy. */
  crashRules?: Partial<CrashRules>;
}

export const DEFAULT_CONFIG: FlaregateConfig = {
  sources: ["**/*.{ts,tsx,mts,cts,js,mjs,jsx}"],
  tests: ["**/*.{test,spec}.{ts,tsx,mts,js,mjs}"],
  workerTests: ["**/*.worker.{test,spec}.{ts,tsx,mts,js,mjs}"],
  // `**/` also matches the repo root; a nested copy of any of these still forces a full sweep.
  fullSweep: [
    "**/wrangler.{json,jsonc,toml}",
    "**/worker-configuration.d.ts",
    "**/tsconfig*.json",
    "**/package.json",
    "**/{package-lock.json,bun.lock,bun.lockb,pnpm-lock.yaml,yarn.lock}",
    "**/.dev.vars*",
    "**/vitest.config.*",
    "**/bunfig.toml",
  ],
  migrations: ["migrations/**/*.sql", "**/migrations/**/*.sql"],
  fullSweepThreshold: 200,
  security: "error",
  lint: "auto",
  testRunner: "auto",
  crashRules: {
    enabled: true,
    globs: ["**/*.cfreplay.json"],
    regressionGlobs: ["**/*.{cfreplay,flaredump}.worker.{test,spec}.{ts,tsx,mts,js,mjs}"],
    pin: "until-green",
    maxAffectedFiles: 40,
    oversize: "full-worker",
    requireReplay: false,
    failOnOrphan: "warn",
  },
};

export const PLAN_PATH = ".cache/affected/plan.json";

/** Loads `flaregate.config.json` (or the "flaregate" key in package.json), merged over defaults. */
export function loadConfig(repoRoot: string): FlaregateConfig {
  let user: Partial<FlaregateConfig> = {};
  const file = join(repoRoot, "flaregate.config.json");
  if (existsSync(file)) user = parseJsonc(readFileSync(file, "utf8"));
  else {
    const pkgPath = join(repoRoot, "package.json");
    if (existsSync(pkgPath)) {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
        flaregate?: Partial<FlaregateConfig>;
      };
      user = pkg.flaregate ?? {};
    }
  }
  // Trigger lists extend the defaults (so adding one glob keeps the built-in triggers);
  // file-selection lists (sources, tests) replace them.
  const extend = (k: "fullSweep" | "migrations" | "workerTests") => [
    ...new Set([...DEFAULT_CONFIG[k], ...(user[k] ?? [])]),
  ];
  const crashRules = {
    ...DEFAULT_CONFIG.crashRules,
    ...(user.crashRules ?? {}),
    globs: user.crashRules?.globs ?? DEFAULT_CONFIG.crashRules?.globs,
    regressionGlobs: user.crashRules?.regressionGlobs ?? DEFAULT_CONFIG.crashRules?.regressionGlobs,
  };
  return {
    ...DEFAULT_CONFIG,
    ...user,
    fullSweep: extend("fullSweep"),
    migrations: extend("migrations"),
    workerTests: extend("workerTests"),
    crashRules,
  };
}
