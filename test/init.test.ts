import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  applyBaseline,
  detectPackageManager,
  installDevArgs,
  isWorkspaceRoot,
  runInit,
} from "../src/commands/init.ts";
import { cleanup, git, mkRepo, write } from "./helpers.ts";

afterAll(cleanup);

const snapshot = (root: string): Record<string, string> => {
  const out: Record<string, string> = {};
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name === ".git" && dir === root) continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else out[p.slice(root.length)] = readFileSync(p, "utf8");
    }
  };
  walk(root);
  return out;
};

describe("init", () => {
  const opts = { install: false };

  test("writes backups, merges without overwriting, and is idempotent", () => {
    const root = mkRepo({
      "package.json": JSON.stringify(
        { name: "x", scripts: { check: "my-own-check", build: "b" } },
        null,
        2,
      ),
      "biome.json": JSON.stringify({
        formatter: { indentStyle: "tab" },
        linter: { rules: { recommended: true } },
      }),
      "wrangler.jsonc": '{ "name": "x" }\n',
      "AGENTS.md": "# Agents\n\nhello\n",
      ".gitignore": "node_modules\n",
      "test/a.worker.test.ts": 'import { env } from "cloudflare:workers";\nenv;\n',
    });
    write(
      root,
      ".claude/settings.json",
      JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "echo hi" }] }] } }),
    );

    runInit(root, opts);

    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    expect(pkg.scripts.check).toBe("my-own-check");
    expect(pkg.scripts.ship).toBe("bun run --silent flaregate -- ship");
    expect(pkg.scripts.flaregate).toBe(
      "npx -y --package=github:kanchingyg/flaregate#main flaregate",
    );
    expect(pkg.devDependencies?.flaregate).toBeUndefined();
    expect(pkg.scripts.build).toBe("b");
    expect(pkg.scripts["test:worker"]).toBe("vitest run .worker.");
    expect(existsSync(join(root, "package.json.bak"))).toBe(true);

    const biome = JSON.parse(readFileSync(join(root, "biome.json"), "utf8"));
    expect(biome.formatter.indentStyle).toBe("tab");
    expect(biome.linter.rules.nursery.noFloatingPromises).toBe("error");
    expect(biome.files.includes).toContain("!**/worker-configuration.d.ts");
    expect(readFileSync(join(root, ".gitignore"), "utf8")).toContain("*.bak");
    expect(biome.linter.domains.types).toBe("all");
    expect(existsSync(join(root, "biome.json.bak"))).toBe(true);

    const vitestCfg = readFileSync(join(root, "vitest.config.ts"), "utf8");
    expect(vitestCfg).toContain('"./wrangler.jsonc"');
    // Files routed to vitest (e.g. test/b.test.ts importing cloudflare:*) must not be filtered out.
    expect(vitestCfg).not.toMatch(/include\s*:/);
    // ship is local/dev-only; no GHA workflow, never inside Workers Builds.
    expect(existsSync(join(root, "scripts/ci-gate.mjs"))).toBe(false);
    expect(existsSync(join(root, ".github/workflows/flaregate.yml"))).toBe(false);
    expect(existsSync(join(root, ".claude/skills/flaregate/SKILL.md"))).toBe(false);
    expect(readFileSync(join(root, "AGENTS.md"), "utf8")).toContain("<!-- flaregate:begin -->");
    expect(readFileSync(join(root, "AGENTS.md"), "utf8")).toContain("hello");
    expect(existsSync(join(root, "AGENTS.md.bak"))).toBe(true);
    expect(existsSync(join(root, "CLAUDE.md"))).toBe(false);
    expect(readFileSync(join(root, ".gitignore"), "utf8")).toContain(".cache/");

    // No pre-push hook (ship is local), no post-edit hook (formatting is `check`).
    expect(existsSync(join(root, ".git", "hooks", "pre-push"))).toBe(false);

    const claude = JSON.parse(readFileSync(join(root, ".claude/settings.json"), "utf8"));
    expect(claude.hooks.Stop).toHaveLength(2);
    expect(claude.hooks.PostToolUse).toBeUndefined();

    const before = snapshot(root);
    runInit(root, opts);
    expect(snapshot(root)).toEqual(before);
    git(root, "status");
  });

  test("pure-Bun repo: no vitest.config, and a foreign ci-gate is left alone", () => {
    const root = mkRepo({
      "package.json": '{ "name": "y" }\n',
      "wrangler.jsonc": '{ "name": "y" }\n',
      "src/a.test.ts": 'import { test } from "bun:test";\ntest("a", () => {});\n',
      "scripts/ci-gate.mjs": "// my own gate\n",
    });
    runInit(root, opts);
    expect(existsSync(join(root, "vitest.config.ts"))).toBe(false);
    expect(readFileSync(join(root, "scripts/ci-gate.mjs"), "utf8")).toBe("// my own gate\n");
  });

  test("fails without package.json and no nested Worker package", () => {
    const root = mkRepo({ "a.txt": "x" });
    expect(() => runInit(root, opts)).toThrow(/package.json/);
  });

  test("scaffolds a thin root package.json when only nested Worker packages exist", () => {
    const root = mkRepo({
      "worker/package.json": JSON.stringify({ name: "worker" }),
      "worker/wrangler.toml": 'name = "worker"\nmain = "src/index.ts"\n',
      "worker/src/index.ts": "export default { fetch() { return new Response('ok'); } };\n",
    });
    const items = runInit(root, opts);
    expect(items.some((i) => /scaffolded root package\.json/.test(i.text))).toBe(true);
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    expect(pkg.private).toBe(true);
    expect(pkg.workspaces).toEqual(["worker"]);
    expect(pkg.scripts.check).toContain("flaregate -- check");
  });
});

describe("AGENTS.md block", () => {
  test("replaces in place, migrates the v0.1 marker, and drops duplicate blocks", async () => {
    const { upsertBlock } = await import("../src/commands/init.ts");
    const root = mkRepo({
      "AGENTS.md":
        "# A\n\n<!-- flaregate:start -->\nold rules\n<!-- flaregate:end -->\n\n## Mine\n\n" +
        "<!-- flaregate:begin -->\nstale copy\n<!-- flaregate:end -->\n",
    });
    const file = join(root, "AGENTS.md");
    expect(upsertBlock(file, "new rules", true)).toBe("updated");
    const text = readFileSync(file, "utf8");
    expect(text).toBe(
      "# A\n\n<!-- flaregate:begin -->\nnew rules\n<!-- flaregate:end -->\n\n## Mine\n\n",
    );
    expect(upsertBlock(file, "new rules", true)).toBe("unchanged");
  });
});

describe("package manager detection", () => {
  const pm = (files: Record<string, string>): string =>
    detectPackageManager(mkRepo({ "package.json": "{}\n", ...files }));

  test("follows the lockfile", () => {
    expect(pm({ "bun.lock": "" })).toBe("bun");
    expect(pm({ "bun.lockb": "" })).toBe("bun");
    expect(pm({ "pnpm-lock.yaml": "" })).toBe("pnpm");
    expect(pm({ "yarn.lock": "" })).toBe("yarn");
    expect(pm({ "package-lock.json": "{}" })).toBe("npm");
    expect(pm({})).toBe("npm");
  });

  test("package.json `packageManager` wins", () => {
    const root = mkRepo({
      "package.json": JSON.stringify({ packageManager: "pnpm@9.1.0" }),
      "bun.lock": "",
    });
    expect(detectPackageManager(root)).toBe("pnpm");
  });

  test("migrates an old devDependency install to the pinned bunx runner", () => {
    const root = mkRepo({
      "package.json": JSON.stringify({
        scripts: { check: "flaregate check", lint: "eslint ." },
        devDependencies: { flaregate: "github:kanchingyg/flaregate", x: "1" },
        trustedDependencies: ["flaregate"],
      }),
      ".claude/settings.json": JSON.stringify({
        hooks: {
          Stop: [
            { hooks: [{ type: "command", command: "npx --no-install flaregate hook stop" }] },
            { hooks: [{ type: "command", command: "node ux.mjs" }] },
          ],
        },
      }),
    });
    runInit(root, { install: false, ref: "abc123" });
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    expect(pkg.devDependencies).toEqual({ x: "1" });
    expect(pkg.trustedDependencies).toBeUndefined();
    expect(pkg.scripts.flaregate).toBe(
      "npx -y --package=github:kanchingyg/flaregate#abc123 flaregate",
    );
    expect(pkg.scripts.check).toBe("bun run --silent flaregate -- check");
    expect(pkg.scripts.lint).toBe("eslint .");
    const cmds = JSON.parse(
      readFileSync(join(root, ".claude/settings.json"), "utf8"),
    ).hooks.Stop.flatMap((e: { hooks: { command: string }[] }) => e.hooks.map((h) => h.command));
    expect(cmds).toEqual(["node ux.mjs", "bun run --silent flaregate -- hook stop"]);
    runInit(root, { install: false, ref: "def456" });
    expect(JSON.parse(readFileSync(join(root, "package.json"), "utf8")).scripts.flaregate).toBe(
      "npx -y --package=github:kanchingyg/flaregate#def456 flaregate",
    );
  });

  test("migrates npm gate scripts and stop hook to bun", () => {
    const root = mkRepo({
      "package.json": JSON.stringify({
        scripts: {
          flaregate: "npx -y github:kanchingyg/flaregate#old",
          check: "npm run -s flaregate -- check",
          ship: "npm run -s flaregate -- ship",
        },
      }),
      ".claude/settings.json": JSON.stringify({
        hooks: {
          Stop: [{ hooks: [{ type: "command", command: "npm run -s flaregate -- hook stop" }] }],
        },
      }),
    });
    runInit(root, { install: false, ref: "abc123" });
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    expect(pkg.scripts.flaregate).toBe(
      "npx -y --package=github:kanchingyg/flaregate#abc123 flaregate",
    );
    expect(pkg.scripts.check).toBe("bun run --silent flaregate -- check");
    expect(pkg.scripts.ship).toBe("bun run --silent flaregate -- ship");
    const cmds = JSON.parse(
      readFileSync(join(root, ".claude/settings.json"), "utf8"),
    ).hooks.Stop.flatMap((e: { hooks: { command: string }[] }) => e.hooks.map((h) => h.command));
    expect(cmds).toEqual(["bun run --silent flaregate -- hook stop"]);
  });

  test("a full commit SHA is pinned as a 12-char prefix", () => {
    const root = mkRepo({ "package.json": "{}\n" });
    runInit(root, { install: false, ref: "72dd82f2716f9b2f2c476e0a38a0ec9015005876" });
    expect(JSON.parse(readFileSync(join(root, "package.json"), "utf8")).scripts.flaregate).toBe(
      "npx -y --package=github:kanchingyg/flaregate#72dd82f2716f flaregate",
    );
  });

  test("baseline turns off the formatter and violated rules, keeping bug rules as warnings", () => {
    const cfg = applyBaseline(
      { linter: { rules: { nursery: { noFloatingPromises: "error" } } } },
      {
        format: true,
        rules: [
          "lint/a11y/noSvgWithoutTitle",
          "lint/nursery/noFoo",
          "lint/suspicious/noDuplicateCase",
          "lint/correctness/noVoidTypeReturn",
        ],
      },
    );
    expect(cfg).toEqual({
      linter: {
        rules: {
          nursery: { noFloatingPromises: "error", noFoo: "off" },
          a11y: { noSvgWithoutTitle: "off" },
          suspicious: { noDuplicateCase: "warn" },
          correctness: { noVoidTypeReturn: "warn" },
        },
      },
      formatter: { enabled: false },
      assist: { enabled: false },
    });
  });
});

describe("cli", () => {
  test("init --ref <sha> pins the runner", () => {
    const root = mkRepo({ "package.json": "{}\n" });
    const r = Bun.spawnSync(
      [
        "bun",
        join(import.meta.dir, "..", "src", "cli.ts"),
        "init",
        "--no-install",
        "--ref",
        "abc123",
      ],
      { cwd: root },
    );
    expect(r.exitCode).toBe(0);
    expect(JSON.parse(readFileSync(join(root, "package.json"), "utf8")).scripts.flaregate).toBe(
      "npx -y --package=github:kanchingyg/flaregate#abc123 flaregate",
    );
  });
});

describe("init on an ESLint + vitest-projects bun monorepo", () => {
  test("keeps the repo's scripts and tools, uses fg: names, bun install in the workflow", () => {
    const scripts = {
      check: "bun run typecheck && bun run lint",
      verify: "bun run check",
      lint: "eslint .",
      typecheck: "bun run --filter './packages/*' typecheck",
      test: "vitest run --project unit",
    };
    const root = mkRepo({
      "package.json": JSON.stringify({ packageManager: "bun@1.4.2", scripts }),
      "bun.lock": "{}\n",
      "eslint.config.js": "export default [];\n",
      ".gitignore": ".claude/\n",
    });
    const items = runInit(root, { install: false, ref: "abc123" });
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    for (const [k, v] of Object.entries(scripts)) expect(pkg.scripts[k]).toBe(v);
    expect(pkg.scripts["fg:check"]).toBe("bun run --silent flaregate -- check");
    expect(pkg.scripts["fg:verify"]).toBe("bun run --silent flaregate -- verify");
    expect(pkg.scripts.ship).toBe("bun run --silent flaregate -- ship");
    expect(pkg.scripts["test:worker"]).toBeUndefined();
    expect(pkg.devDependencies).toBeUndefined();
    expect(existsSync(join(root, "biome.json"))).toBe(false);
    expect(existsSync(join(root, ".github/workflows/flaregate.yml"))).toBe(false);
    const stale = mkRepo({
      "package.json": "{}\n",
      ".github/workflows/flaregate.yml": "name: old\n",
    });
    const staleItems = runInit(stale, { install: false });
    expect(staleItems.some((i) => i.text.includes("flaregate.yml is obsolete"))).toBe(true);
    expect(items.some((i) => i.text.includes(".claude/settings.json is gitignored"))).toBe(true);
    const agents = readFileSync(join(root, "AGENTS.md"), "utf8");
    expect(agents).toContain("`bun run fg:check`");
    expect(agents).toContain("run raw `tsc`");
    expect(agents).not.toContain("{{");
    expect(agents).not.toMatch(/`npm run/);
    const once = readFileSync(join(root, "package.json"), "utf8");
    runInit(root, { install: false, ref: "abc123" });
    expect(readFileSync(join(root, "package.json"), "utf8")).toBe(once);
  });
});

describe("init without worker tests", () => {
  test("does not add the test:worker script", () => {
    const root = mkRepo({
      "package.json": JSON.stringify({ name: "x" }),
      "wrangler.jsonc": '{ "name": "x" }\n',
      "src/a.ts": "export {};\n",
    });
    runInit(root, { install: false });
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    expect(pkg.scripts.ship).toBeDefined();
    expect(pkg.scripts["test:worker"]).toBeUndefined();
  });
});

describe("init ponytail helpers", () => {
  test("pnpm workspace install uses -Dw", () => {
    const root = mkRepo({
      "package.json": JSON.stringify({ name: "root", workspaces: ["packages/*"] }),
      "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
      "packages/a/package.json": JSON.stringify({ name: "a" }),
    });
    expect(isWorkspaceRoot(root)).toBe(true);
    expect(installDevArgs("pnpm", root, ["typescript@7"])).toEqual([
      "pnpm",
      "add",
      "-Dw",
      "typescript@7",
    ]);
    expect(installDevArgs("bun", root, ["wrangler"])).toEqual(["bun", "add", "-d", "wrangler"]);
  });

  test("skips typescript@7 when a workspace already has typescript", () => {
    const root = mkRepo({
      "package.json": JSON.stringify({
        name: "root",
        workspaces: ["packages/*"],
        devDependencies: {
          "@biomejs/biome": "2.6.10",
          wrangler: "4",
          vitest: "5",
          "@cloudflare/vitest-plugin": "1",
        },
      }),
      "packages/a/package.json": JSON.stringify({
        name: "a",
        devDependencies: { typescript: "5.7.2" },
      }),
    });
    const items = runInit(root, { install: false });
    const needed = items.find((i) => i.text.startsWith("install skipped"));
    expect(needed?.text ?? "").not.toContain("typescript@7");
    expect(needed?.text ?? "").toContain("nothing");
  });

  test("migrates bun run -s gate scripts to --silent", () => {
    const root = mkRepo({
      "package.json": JSON.stringify({
        scripts: {
          flaregate: "npx -y --package=github:kanchingyg/flaregate#old flaregate",
          check: "bun run -s flaregate -- check",
          ship: "bun run -s flaregate -- ship",
        },
      }),
      ".claude/settings.json": JSON.stringify({
        hooks: {
          Stop: [{ hooks: [{ type: "command", command: "bun run -s flaregate -- hook stop" }] }],
        },
      }),
    });
    runInit(root, { install: false, ref: "abc123" });
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    expect(pkg.scripts.check).toBe("bun run --silent flaregate -- check");
    expect(pkg.scripts.ship).toBe("bun run --silent flaregate -- ship");
    const cmds = JSON.parse(
      readFileSync(join(root, ".claude/settings.json"), "utf8"),
    ).hooks.Stop.flatMap((e: { hooks: { command: string }[] }) => e.hooks.map((h) => h.command));
    expect(cmds).toEqual(["bun run --silent flaregate -- hook stop"]);
  });

  test("notes template-only wrangler layouts", () => {
    const root = mkRepo({
      "package.json": JSON.stringify({ name: "x" }),
      "wrangler.toml.template": 'name = "x"\n',
    });
    const items = runInit(root, { install: false });
    expect(items.some((i) => i.text.includes("wrangler.toml.template"))).toBe(true);
  });

  test("yells when fg:check is used because check already exists", () => {
    const root = mkRepo({
      "package.json": JSON.stringify({ scripts: { check: "eslint ." } }),
      "eslint.config.js": "export default [];\n",
    });
    const items = runInit(root, { install: false });
    expect(items.some((i) => i.text.includes('EXISTING "check" script kept'))).toBe(true);
  });
});
