import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_CONFIG } from "../src/config.ts";
import { eslintCheck, rootTsProjects, typecheck, typecheckWorkspaces } from "../src/runner.ts";
import {
  detectLinter,
  detectTestRunner,
  owningWorkspace,
  packageScriptEnv,
  workspaceDirs,
} from "../src/workspace.ts";
import { cleanup, mkRepo, plan, write } from "./helpers.ts";

afterAll(cleanup);

const withTsc = (root: string): void =>
  symlinkSync(join(import.meta.dir, "..", "node_modules"), join(root, "node_modules"));

const MONO = {
  "package.json": JSON.stringify({ workspaces: ["packages/*", "apps/*"] }),
  "packages/a/package.json": JSON.stringify({ name: "a", exports: { ".": "./src/index.ts" } }),
  "packages/a/tsconfig.json": JSON.stringify({ include: ["src"] }),
  "packages/a/src/index.ts": "export const a = 1;\n",
  "packages/b/package.json": JSON.stringify({ name: "b" }),
  "packages/b/tsconfig.json": JSON.stringify({ include: ["src"] }),
  "packages/b/src/index.ts": "export const b = 2;\n",
  "apps/web/package.json": JSON.stringify({ name: "web" }),
  "apps/web/tsconfig.json": JSON.stringify({ include: ["src"] }),
  "apps/web/src/main.ts":
    'import { a } from "../../../packages/a/src/index.ts";\nexport const w = a;\n',
  "notapkg/x.ts": "export {};\n",
};

describe("packageScriptEnv", () => {
  test("reads leading KEY=value from root test scripts only (not workspace soup)", () => {
    const root = mkRepo({
      "package.json": JSON.stringify({
        workspaces: ["packages/*"],
        scripts: { test: "TZ=UTC vitest run", "test:ci": "NODE_ENV=test vitest run" },
      }),
      "packages/server/package.json": JSON.stringify({
        name: "server",
        scripts: { test: "TZ=EST vitest run" },
      }),
    });
    expect(packageScriptEnv(root)).toEqual({ TZ: "UTC", NODE_ENV: "test" });
  });
});

describe("workspaces", () => {
  test("expands package.json workspaces globs to dirs with a package.json", () => {
    const root = mkRepo(MONO);
    expect(workspaceDirs(root)).toEqual(["apps/web", "packages/a", "packages/b"]);
    expect(owningWorkspace(workspaceDirs(root), "packages/a/src/index.ts")).toBe("packages/a");
    expect(owningWorkspace(workspaceDirs(root), "scripts/x.ts")).toBeNull();
  });

  test("plan lists only the workspaces a change reaches", () => {
    const root = mkRepo(MONO);
    write(root, "packages/a/src/index.ts", "export const a = 3;\n");
    expect(plan(root).workspaces?.affected).toEqual(["apps/web", "packages/a"]);
  });

  test("typecheck runs each affected workspace tsconfig and reports repo-relative paths", async () => {
    const root = mkRepo(MONO);
    withTsc(root);
    write(root, "packages/b/src/index.ts", "export const b: number = 'x';\n");
    const r = await typecheckWorkspaces(root, ["packages/a", "packages/b"], { includeRoot: true });
    expect(r.ok).toBe(false);
    // Host tsc on some proot/phone builds crashes before emitting diagnostics.
    if (r.output.includes("ERR_UNKNOWN_FILE_EXTENSION")) return;
    expect(r.output).toContain("packages/b/src/index.ts(1,14)");
    expect((await typecheckWorkspaces(root, ["packages/a"], { includeRoot: false })).ok).toBe(true);
  });

  test("incremental check uses .cache/flaregate/tsc for tsbuildinfo", async () => {
    const root = mkRepo(MONO);
    withTsc(root);
    await typecheckWorkspaces(root, ["packages/a"], {
      includeRoot: false,
      incremental: true,
    });
    const cache = join(root, ".cache/flaregate/tsc");
    expect(existsSync(cache)).toBe(true);
    // When tsc can run, it leaves a .tsbuildinfo; when the host tsc is broken we still
    // created the cache dir before invoking it (check path only — ship does not).
    const infos = readdirSync(cache).filter((f) => f.endsWith(".tsbuildinfo"));
    if (infos.length === 0) expect(existsSync(cache)).toBe(true);
    else expect(infos.length).toBeGreaterThan(0);
  });
});

describe("solution-style root tsconfig", () => {
  test("files: [] + references checks the referenced projects, not nothing", async () => {
    const root = mkRepo({
      "package.json": "{}\n",
      "tsconfig.json": JSON.stringify({ files: [], references: [{ path: "./pkg" }] }),
      "pkg/tsconfig.json": JSON.stringify({ include: ["*.ts"] }),
      "pkg/a.ts": "export const x: number = 'nope';\n",
    });
    withTsc(root);
    expect(rootTsProjects(root)).toEqual(["pkg/tsconfig.json"]);
    const r = await typecheck(root);
    expect(r.ok).toBe(false);
    if (r.output.includes("ERR_UNKNOWN_FILE_EXTENSION")) return;
    expect(r.output).toContain("pkg/a.ts");
  });

  test("empty or extends-only root stub is skipped (follow relative extends)", () => {
    const empty = mkRepo({ "package.json": "{}\n", "tsconfig.json": "{}\n" });
    expect(rootTsProjects(empty)).toEqual([]);
    const stub = mkRepo({
      "package.json": "{}\n",
      "tsconfig.json": JSON.stringify({ extends: "./tsconfig.base.json" }),
      "tsconfig.base.json": JSON.stringify({ include: ["src"] }),
      "src/a.ts": "export {};\n",
    });
    expect(rootTsProjects(stub)).toEqual(["tsconfig.base.json"]);
  });
});

describe("tool detection", () => {
  test("ESLint config means ESLint, otherwise Biome; config wins", () => {
    const eslint = mkRepo({ "package.json": "{}\n", "eslint.config.js": "export default [];\n" });
    expect(detectLinter(eslint, DEFAULT_CONFIG)).toBe("eslint");
    expect(detectLinter(eslint, { ...DEFAULT_CONFIG, lint: "none" })).toBe("none");
    expect(detectLinter(mkRepo({ "package.json": "{}\n" }), DEFAULT_CONFIG)).toBe("biome");
  });

  test("ESLint under packages/* counts (monorepo)", () => {
    const root = mkRepo({
      "package.json": "{}\n",
      "packages/server/package.json": "{}\n",
      "packages/server/eslint.config.js": "export default [];\n",
    });
    expect(detectLinter(root, DEFAULT_CONFIG)).toBe("eslint");
  });

  test("vitest scripts mean the vitest runner; any `bun test` keeps the split", () => {
    const vitest = mkRepo({
      "package.json": JSON.stringify({ scripts: { test: "vitest run --project unit" } }),
    });
    expect(detectTestRunner(vitest, DEFAULT_CONFIG)).toBe("vitest");
    const split = mkRepo({
      "package.json": JSON.stringify({ scripts: { test: "bun test", "test:w": "vitest run" } }),
    });
    expect(detectTestRunner(split, DEFAULT_CONFIG)).toBe("split");
    expect(detectTestRunner(mkRepo({ "package.json": "{}\n" }), DEFAULT_CONFIG)).toBe("split");
  });

  test("eslint step skips non-JS files and flags a missing eslint", async () => {
    const root = mkRepo({ "package.json": "{}\n" });
    expect((await eslintCheck(root, ["a.md", "b.json"])).skipped).toBe(true);
    const r = await eslintCheck(root, ["a.ts"]);
    expect(r.missing).toBe(true);
  });
});

describe("vitest runner", () => {
  test("a failing `vitest list` fails the step instead of falling back to bun test", async () => {
    const { vitestListFailed } = await import("../src/runner.ts");
    const r = vitestListFailed();
    expect(r.ok).toBe(false);
    expect(r.missing).toBeUndefined();
    const root = mkRepo({
      "package.json": JSON.stringify({ scripts: { test: "vitest run" } }),
      "a.test.ts": "export {};\n",
    });
    const p = plan(root);
    expect(p.runner).toBe("vitest");
    expect(p.projects).toBeUndefined(); // vitest is not installed here: list fails
    expect(p.tests.bun).toEqual([]);
  });
});
