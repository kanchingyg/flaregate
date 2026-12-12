import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseJsonc } from "./util.ts";

export interface FlaregateConfig {
  /** Globs of source files that make up the import graph. */
  sources: string[];
  /** Globs that identify test files. */
  tests: string[];
  /** Test files matching these always run under the Workers vitest plugin. */
  workerTests: string[];
  /** Any change matching these forces a full sweep (every test). */
  fullSweep: string[];
  /** Files whose change infects tests that hit the Worker through exports.default / SELF. */
  routeRegistry: string[];
  /** D1 migration globs: changes infect worker tests touching D1. */
  migrations: string[];
  /** Above this many infected tests, just run all of them. */
  fullSweepThreshold: number;
  /** Static security checks in `ship`: "warn" (default, never blocks), true/"error" (blocks), false (off). */
  security: boolean | "warn" | "error";
}

export const DEFAULT_CONFIG: FlaregateConfig = {
  sources: ["**/*.{ts,tsx,mts,cts,js,mjs,jsx}"],
  tests: ["**/*.{test,spec}.{ts,tsx,mts,js,mjs}"],
  workerTests: ["**/*.worker.{test,spec}.{ts,tsx,mts,js,mjs}"],
  // `**/` also matches the repo root, so nested Worker packages are covered too.
  fullSweep: [
    "**/wrangler.{json,jsonc,toml}",
    "**/worker-configuration.d.ts",
    "**/tsconfig*.json",
    "**/package.json",
    "**/{package-lock.json,bun.lock,bun.lockb,pnpm-lock.yaml,yarn.lock}",
    "**/.dev.vars*",
    "**/vitest.config.*",
    "**/bunfig.toml",
    "**/env.d.ts",
    "**/types/env.ts",
    "**/middleware/index.ts",
  ],
  routeRegistry: ["src/routes.ts", "src/router.ts", "src/routes/index.ts"],
  migrations: ["migrations/**/*.sql", "**/migrations/**/*.sql"],
  fullSweepThreshold: 200,
  security: "warn",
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
  const extend = (k: "fullSweep" | "routeRegistry" | "migrations" | "workerTests") => [
    ...new Set([...DEFAULT_CONFIG[k], ...(user[k] ?? [])]),
  ];
  return {
    ...DEFAULT_CONFIG,
    ...user,
    fullSweep: extend("fullSweep"),
    routeRegistry: extend("routeRegistry"),
    migrations: extend("migrations"),
    workerTests: extend("workerTests"),
  };
}
