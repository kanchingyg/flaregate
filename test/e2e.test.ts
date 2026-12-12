/**
 * End-to-end: a real Worker repo (Bun unit test + vitest-plugin D1 test + wrangler.jsonc) with real
 * installs of typescript@7, biome, wrangler, vitest and @cloudflare/vitest-plugin. Exercises
 * init → plan → check (pass + fail) → ship (dry-run) → the installed hooks (git pre-push through
 * Git's own sh, Claude hooks through the platform shell, which is cmd.exe on Windows).
 *
 * Slow (one npm install), so opt-in: FLAREGATE_E2E=1 bun test test/e2e.test.ts  (or bun run test:e2e)
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { write } from "./helpers.ts";

const enabled = process.env.FLAREGATE_E2E === "1";
const FLAREGATE = resolve(import.meta.dir, "..");
const CLI = join(FLAREGATE, "dist", "cli.js");
const win = process.platform === "win32";

let root = "";
let remote = "";

const sh = (cmd: string, args: string[], input?: string) =>
  spawnSync(cmd, args, {
    cwd: root,
    encoding: "utf8",
    shell: win && cmd === "npm", // npm is npm.cmd on Windows; git/node are real exes
    ...(input === undefined ? {} : { input }),
    env: { ...process.env, CI: "", WORKERS_CI: "", FORCE_COLOR: "0" },
    timeout: 300_000,
  });
// Run the copy npm installed into the fixture, exactly as users would. No shell: node is a real exe.
const fg = (...args: string[]) =>
  spawnSync("node", [join(root, "node_modules/flaregate/dist/cli.js"), ...args], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, CI: "", WORKERS_CI: "", FORCE_COLOR: "0" },
    timeout: 300_000,
  });
const git = (...args: string[]) => {
  const r = sh("git", args);
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
};

const FIXTURE: Record<string, string> = {
  "package.json": `${JSON.stringify({ name: "fixture-worker", private: true, type: "module" }, null, 2)}\n`,
  "wrangler.jsonc": `{
  // fixture worker
  "name": "fixture-worker",
  "main": "src/index.ts",
  "compatibility_date": "2026-11-01",
  "d1_databases": [{ "binding": "DB", "database_name": "fixture", "database_id": "00000000-0000-0000-0000-000000000000" }],
}
`,
  "migrations/0001_init.sql": "CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL);\n",
  "tsconfig.json": `${JSON.stringify(
    {
      compilerOptions: {
        target: "es2023",
        module: "es2022",
        moduleResolution: "bundler",
        strict: true,
        skipLibCheck: true,
        noEmit: true,
        allowImportingTsExtensions: true,
        types: ["./worker-configuration.d.ts", "@cloudflare/vitest-plugin/types"],
      },
      include: ["src", "test"],
      exclude: ["src/**/*.test.ts"],
    },
    null,
    2,
  )}\n`,
  "src/math.ts": "export const add = (a: number, b: number): number => a + b;\n",
  "src/math.test.ts": `import { expect, test } from "bun:test";
import { add } from "./math.ts";

test("add", () => {
  expect(add(2, 3)).toBe(5);
});
`,
  "src/notes.ts": `export async function countNotes(db: D1Database): Promise<number> {
  const row = await db.prepare("SELECT COUNT(*) AS n FROM notes").first<{ n: number }>();
  return row?.n ?? 0;
}
`,
  "src/index.ts": `import { countNotes } from "./notes.ts";

export default {
  async fetch(_req, env): Promise<Response> {
    return Response.json({ notes: await countNotes(env.DB) });
  },
} satisfies ExportedHandler<Env>;
`,
  "test/apply-migrations.ts": `import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";

await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
`,
  "test/env.d.ts": `declare namespace Cloudflare {
  interface Env {
    TEST_MIGRATIONS: import("cloudflare:test").D1Migration[];
  }
}
`,
  "test/notes.worker.test.ts": `import { env, exports } from "cloudflare:workers";
import { expect, test } from "vitest";

test("worker counts notes in D1", async () => {
  await env.DB.prepare("INSERT INTO notes (body) VALUES (?)").bind("hi").run();
  const res = await exports.default.fetch("https://fixture/");
  expect(await res.json()).toEqual({ notes: 1 });
});
`,
  "vitest.config.ts": `import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: { TEST_MIGRATIONS: await readD1Migrations(path.join(import.meta.dirname, "migrations")) },
      },
    })),
  ],
  test: {
    include: ["test/**/*.worker.test.ts"],
    setupFiles: ["./test/apply-migrations.ts"],
  },
});
`,
};

describe.skipIf(!enabled)("e2e: fixture Worker repo", () => {
  beforeAll(() => {
    expect(existsSync(CLI)).toBe(true); // run `bun run build` first
    root = mkdtempSync(join(tmpdir(), "flaregate-e2e-"));
    remote = mkdtempSync(join(tmpdir(), "flaregate-e2e-remote-"));
    for (const [p, c] of Object.entries(FIXTURE)) write(root, p, c);
    git("init", "-q", "-b", "main");
    git("config", "user.email", "e2e@example.invalid");
    git("config", "user.name", "e2e");
    git("config", "core.autocrlf", "false");
    writeFileSync(join(root, ".gitignore"), "node_modules\n.wrangler\n");
    // Install flaregate the way npm users get it: from a packed tarball (also checks `files`).
    const packDir = mkdtempSync(join(tmpdir(), "flaregate-pack-"));
    const pack = spawnSync("npm", ["pack", "--pack-destination", packDir], {
      cwd: FLAREGATE,
      encoding: "utf8",
      shell: win,
    });
    if (pack.status !== 0) throw new Error(`npm pack failed:\n${pack.stderr}`);
    const tarball = join(packDir, pack.stdout.trim().split("\n").pop() as string);
    // Real installs: the same set init installs, with flaregate itself from this checkout.
    const install = sh("npm", [
      "install",
      "-D",
      "--no-audit",
      "--no-fund",
      "typescript@7",
      "@biomejs/biome@2.6.10",
      "wrangler",
      "vitest@^5",
      "@cloudflare/vitest-plugin",
    ]);
    if (install.status !== 0) throw new Error(`npm install failed:\n${install.stderr}`);
    // Separate step: npm's arborist crashes (edgesOut) mixing a local tarball into a big install.
    const self = sh("npm", ["install", "-D", "--no-audit", "--no-fund", tarball]);
    if (self.status !== 0) throw new Error(`npm install flaregate failed:\n${self.stderr}`);
    const types = sh("node", [join(root, "node_modules/wrangler/bin/wrangler.js"), "types"]);
    if (types.status !== 0) throw new Error(`wrangler types failed:\n${types.stderr}`);
    git("add", "-A");
    git("commit", "-q", "-m", "fixture");
    git("init", "-q", "--bare", remote);
    git("remote", "add", "origin", remote);
  }, 600_000);

  afterAll(() => {
    for (const d of [root, remote]) if (d) rmSync(d, { recursive: true, force: true });
  });

  test("init (no install) wires scripts, biome, hooks, docs; second run is a no-op", () => {
    const r = fg("init", "--no-install");
    expect(r.status).toBe(0);
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    expect(pkg.scripts.check).toBe("flaregate check");
    expect(existsSync(join(root, "biome.json"))).toBe(true);
    expect(existsSync(join(root, ".git/hooks/pre-push"))).toBe(true);
    expect(existsSync(join(root, ".claude/settings.json"))).toBe(true);
    expect(existsSync(join(root, ".claude/skills/flaregate/SKILL.md"))).toBe(true);
    expect(readFileSync(join(root, "AGENTS.md"), "utf8")).toContain("flaregate:begin");
    // Our vitest.config.ts (with migrations) must survive.
    expect(readFileSync(join(root, "vitest.config.ts"), "utf8")).toContain("readD1Migrations");
    const before = git("status", "--porcelain");
    expect(fg("init", "--no-install").status).toBe(0);
    expect(git("status", "--porcelain")).toBe(before);
    // Format the generated files with the repo's own biome, then commit the setup.
    sh("node", [join(root, "node_modules/@biomejs/biome/bin/biome"), "check", "--write", "."]);
    git("add", "-A");
    git("commit", "-q", "-m", "flaregate init");
    expect(fg("mark-green").status).toBe(0);
  }, 120_000);

  test("plan classifies bun vs worker tests and follows the D1 migration edge", () => {
    write(root, "migrations/0002_tags.sql", "ALTER TABLE notes ADD COLUMN tag TEXT;\n");
    const r = fg("plan");
    expect(r.status).toBe(0);
    const p = JSON.parse(r.stdout);
    expect(p.allTests.bun).toEqual(["src/math.test.ts"]);
    expect(p.allTests.worker).toEqual(["test/notes.worker.test.ts"]);
    expect(p.tests.worker).toEqual(["test/notes.worker.test.ts"]);
    expect(p.tests.bun).toEqual([]);
    expect(p.runtimeEdges.join()).toContain("migrations");
    rmSync(join(root, "migrations/0002_tags.sql"));
  });

  test("check passes with one compact line, then fails with a distilled tsc error", () => {
    write(root, "src/math.ts", "export const add = (a: number, b: number): number => b + a;\n");
    const ok = fg("check");
    expect(ok.stderr.trim()).toBe("");
    expect(ok.status).toBe(0);
    const lines = ok.stdout.trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("flaregate check ✓ infected 1/2 tests (bun 1 · worker 0)");

    write(root, "src/math.ts", 'export const add = (a: number, b: number): number => "x";\n');
    const bad = fg("check");
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain("src/math.ts:1:");
    expect(bad.stderr).toContain("TS2322");
    expect(bad.stderr).not.toContain("\u001b[");
    expect(bad.stdout).toContain("flaregate check ✗");

    const json = JSON.parse(fg("check", "--json").stdout);
    expect(json.steps.find((s: { name: string }) => s.name === "tsc").errors.join()).toContain(
      "TS2322",
    );
    write(root, "src/math.ts", "export const add = (a: number, b: number): number => a + b;\n");
  }, 300_000);

  test("ship runs the full gate (incl. Miniflare D1 test + dry-run) and records last-green", () => {
    const r = fg("ship");
    expect(r.stderr.trim()).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("flaregate ship ✓ all 2/2 tests (bun 1 · worker 1)");
    expect(r.stdout).toContain("dry-run ✓");
    const green = readFileSync(join(root, ".git/flaregate/last-green"), "utf8").trim();
    expect(green).toBe(git("rev-parse", "HEAD").trim());
    expect(readFileSync(join(root, ".cache/flaregate/devlog.md"), "utf8")).toContain("ship");
  }, 300_000);

  test("hooks run on this platform: git pre-push (Git's sh) and Claude hooks (platform shell)", () => {
    // pre-push: a real push triggers it; a failing gate must block the push.
    write(root, "src/math.ts", 'export const add = (a: number, b: number): number => "x";\n');
    git("add", "-A");
    git("commit", "-q", "-m", "broken");
    const blocked = sh("git", ["push", "-q", "origin", "main"]);
    expect(blocked.status).not.toBe(0);
    expect(blocked.stderr).not.toContain("127");
    expect(blocked.stderr + blocked.stdout).toContain("flaregate ship ✗");
    write(root, "src/math.ts", "export const add = (a: number, b: number): number => a + b;\n");
    git("add", "-A");
    git("commit", "-q", "-m", "fixed");
    const pushed = sh("git", ["push", "-q", "origin", "main"]);
    // (regression: ship's own DEVLOG.md write used to break the next ship's `biome ci`)
    expect(pushed.status).toBe(0);

    // Claude hooks: run the exact commands init wrote, through the platform shell.
    const settings = JSON.parse(readFileSync(join(root, ".claude/settings.json"), "utf8"));
    const stopCmd: string = settings.hooks.Stop[0].hooks[0].command;
    const editCmd: string = settings.hooks.PostToolUse[0].hooks[0].command;
    const runHook = (cmd: string, input: object) =>
      spawnSync(cmd, { cwd: root, shell: true, encoding: "utf8", input: JSON.stringify(input) });

    expect(runHook(stopCmd, { stop_hook_active: true }).status).toBe(0);
    expect(runHook(stopCmd, { stop_hook_active: false }).status).toBe(0); // clean: no-op

    write(root, "src/math.ts", 'export const add = (a: number, b: number): number => "x";\n');
    const stop = runHook(stopCmd, { stop_hook_active: false });
    expect(stop.status).toBe(2); // tells Claude to keep working
    expect(stop.stderr).toContain("TS2322");

    write(root, "src/math.ts", "export const add=(a:number,b:number):number=>a+b\n");
    const edit = runHook(editCmd, { tool_input: { file_path: join(root, "src/math.ts") } });
    expect(edit.status).toBe(0);
    expect(readFileSync(join(root, "src/math.ts"), "utf8")).toContain("(a: number, b: number)");
  }, 600_000);
});
