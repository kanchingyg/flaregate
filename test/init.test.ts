import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { runInit } from "../src/commands/init.ts";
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
  const hook = join(root, ".git", "hooks", "pre-push");
  if (existsSync(hook)) out["#pre-push"] = readFileSync(hook, "utf8");
  return out;
};

describe("init", () => {
  const opts = { install: false, reformat: false, yes: true };

  test("writes backups, merges without overwriting, and is idempotent", async () => {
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
    });
    write(root, ".git/hooks/pre-push", "#!/bin/sh\necho old\n");
    write(
      root,
      ".claude/settings.json",
      JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "echo hi" }] }] } }),
    );

    await runInit(root, opts);

    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    expect(pkg.scripts.check).toBe("my-own-check");
    expect(pkg.scripts.ship).toBe("flaregate ship");
    expect(pkg.scripts.build).toBe("b");
    expect(existsSync(join(root, "package.json.bak"))).toBe(true);

    const biome = JSON.parse(readFileSync(join(root, "biome.json"), "utf8"));
    expect(biome.formatter.indentStyle).toBe("tab");
    expect(biome.linter.rules.nursery.noFloatingPromises).toBe("error");
    expect(biome.linter.domains.types).toBe("all");
    expect(existsSync(join(root, "biome.json.bak"))).toBe(true);

    expect(readFileSync(join(root, "vitest.config.ts"), "utf8")).toContain('"./wrangler.jsonc"');
    expect(existsSync(join(root, "scripts/ci-gate.mjs"))).toBe(true);
    expect(existsSync(join(root, ".claude/skills/flaregate/SKILL.md"))).toBe(true);
    expect(readFileSync(join(root, "AGENTS.md"), "utf8")).toContain("<!-- flaregate:start -->");
    expect(readFileSync(join(root, "AGENTS.md"), "utf8")).toContain("hello");
    expect(existsSync(join(root, "AGENTS.md.bak"))).toBe(true);
    expect(existsSync(join(root, "CLAUDE.md"))).toBe(false);
    expect(readFileSync(join(root, ".gitignore"), "utf8")).toContain(".cache/");

    const hook = readFileSync(join(root, ".git", "hooks", "pre-push"), "utf8");
    expect(hook).toContain("flaregate ship");
    expect(hook).toContain("pre-push.bak");
    expect(readFileSync(join(root, ".git", "hooks", "pre-push.bak"), "utf8")).toContain("echo old");

    const claude = JSON.parse(readFileSync(join(root, ".claude/settings.json"), "utf8"));
    expect(claude.hooks.Stop).toHaveLength(2);
    expect(claude.hooks.PostToolUse).toHaveLength(1);

    const before = snapshot(root);
    await runInit(root, opts);
    expect(snapshot(root)).toEqual(before);
    git(root, "status");
  });

  test("fails without package.json", async () => {
    const root = mkRepo({ "a.txt": "x" });
    await expect(runInit(root, opts)).rejects.toThrow(/package.json/);
  });
});
