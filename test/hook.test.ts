import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";
import { join } from "node:path";
import { hookCommand } from "../src/commands/hook.ts";
import { writeLastGreen } from "../src/git.ts";
import { cleanup, git, mkRepo } from "./helpers.ts";

afterAll(cleanup);
afterEach(() => {
  delete process.env.FLAREGATE_DISABLE;
});

describe("Claude hooks are fail-safe", () => {
  test("FLAREGATE_DISABLE=1 makes both hooks no-ops", async () => {
    process.env.FLAREGATE_DISABLE = "1";
    // Would crash (no such repo) if the kill switch didn't short-circuit first.
    expect(await hookCommand("/definitely/not/a/repo", "stop", {})).toBe(0);
    expect(await hookCommand("/definitely/not/a/repo", "post-edit", {})).toBe(0);
  });

  test("an internal crash fails open (exit 0) with a one-line note", async () => {
    const err = spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      expect(await hookCommand(join("/definitely", "not", "a", "repo"), "stop", {})).toBe(0);
      expect(String(err.mock.calls[0]?.[0])).toContain("internal error, failing open");
    } finally {
      err.mockRestore();
    }
  });

  test("a clean tree is a no-op", async () => {
    const root = mkRepo({ "package.json": "{}\n", "src/a.ts": "export const a = 1;\n" });
    writeLastGreen(root, git(root, "rev-parse", "HEAD").trim());
    expect(await hookCommand(root, "stop", { stop_hook_active: false })).toBe(0);
  });

  test("missing tsc/biome fails open with a warning", async () => {
    const root = mkRepo({
      "package.json": "{}\n",
      "tsconfig.json": "{}\n",
      "src/a.ts": "export const a = 1;\n",
    });
    const err = spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      expect(await hookCommand(root, "stop", {})).toBe(0);
      expect(String(err.mock.calls[0]?.[0])).toContain("skipped");
    } finally {
      err.mockRestore();
    }
  });

  test("a real failure blocks, even when stop_hook_active is true (the fix is re-verified)", async () => {
    const root = mkRepo({
      "package.json": "{}\n",
      "src/a.test.ts":
        'import { expect, test } from "bun:test";\ntest("x", () => expect(1).toBe(2));\n',
    });
    const err = spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      expect(await hookCommand(root, "stop", { stop_hook_active: true })).toBe(2);
    } finally {
      err.mockRestore();
    }
  });

  test("post-edit ignores files outside the repo and never fails", async () => {
    const root = mkRepo({ "package.json": "{}\n" });
    expect(await hookCommand(root, "post-edit", { tool_input: { file_path: "/etc/hosts" } })).toBe(
      0,
    );
    expect(await hookCommand(root, "post-edit", { tool_input: {} })).toBe(0);
  });
});
