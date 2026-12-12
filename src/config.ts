import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseJsonc } from "./util.ts";

/**
 * flaregate assumes one Worker per repo: the Worker is the git root (one wrangler config, one
 * tsconfig.json, one package.json). The CLI always resolves the git root, even when run from a
 * subfolder, so repos with several Workers are not supported.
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
  /** Static security checks in `ship`: "warn" (default, never blocks), true/"error" (blocks), false (off). */
  security: boolean | "warn" | "error";
  /** Linter: "auto" (ESLint if the repo has an ESLint config, else Biome), "biome", "eslint", "none". */
  lint: "auto" | "biome" | "eslint" | "none";
  /**
   * Test runner: "auto" (vitest when the repo's test scripts use vitest and none use `bun test`),
   * "split" (pure tests under Bun, Worker tests under vitest) or "vitest" (every test under the
   * repo's own vitest config, grouped by project).
   */
  testRunner: "auto" | "split" | "vitest";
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
  security: "warn",
  lint: "auto",
  testRunner: "auto",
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
  return {
    ...DEFAULT_CONFIG,
    ...user,
    fullSweep: extend("fullSweep"),
    migrations: extend("migrations"),
    workerTests: extend("workerTests"),
  };
}
