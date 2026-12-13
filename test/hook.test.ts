import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { hookCommand, STOP_BLOCK_CAP } from "../src/commands/hook.ts";
import { writeLastGreen } from "../src/git.ts";
import { cleanup, git, mkRepo, write } from "./helpers.ts";

const FAILING = 'import { expect, test } from "bun:test";\ntest("x", () => expect(1).toBe(2));\n';

afterAll(cleanup);
afterEach(() => {
  delete process.env.FLAREGATE_DISABLE;
});

describe("Claude hooks are fail-safe", () => {
  test("FLAREGATE_DISABLE=1 makes the hooks no-ops", async () => {
    process.env.FLAREGATE_DISABLE = "1";
    // Would crash (no such repo) if the kill switch didn't short-circuit first.
    expect(await hookCommand("/definitely/not/a/repo", "stop")).toBe(0);
    expect(await hookCommand("/definitely/not/a/repo", "post-edit")).toBe(0);
  });

  test("an internal crash fails open (exit 0) with a one-line note", async () => {
    const err = spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      expect(await hookCommand(join("/definitely", "not", "a", "repo"), "stop")).toBe(0);
      expect(String(err.mock.calls[0]?.[0])).toContain("internal error, failing open");
    } finally {
      err.mockRestore();
    }
  });

  test("a clean tree is a no-op", async () => {
    const root = mkRepo({ "package.json": "{}\n", "src/a.ts": "export const a = 1;\n" });
    writeLastGreen(root, git(root, "rev-parse", "HEAD").trim());
    expect(await hookCommand(root, "stop")).toBe(0);
  });

  test("missing tsc/biome fails open with a warning", async () => {
    const root = mkRepo({
      "package.json": "{}\n",
      "tsconfig.json": "{}\n",
    });
    write(root, "src/a.ts", "export const a = 1;\n");
    const err = spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      expect(await hookCommand(root, "stop")).toBe(0);
      expect(String(err.mock.calls[0]?.[0])).toContain("skipped");
    } finally {
      err.mockRestore();
    }
  });

  test("a real failure blocks via JSON (exit 0), re-verified each stop, capped", async () => {
    const root = mkRepo({ "package.json": "{}\n" });
    write(root, "src/a.test.ts", FAILING);
    const out = spyOn(process.stdout, "write").mockImplementation(() => true);
    const err = spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      for (let i = 1; i <= STOP_BLOCK_CAP; i++) {
        out.mockClear();
        expect(await hookCommand(root, "stop")).toBe(0);
        const res = JSON.parse(String(out.mock.calls[0]?.[0]));
        expect(res.decision).toBe("block");
        expect(res.reason).toContain(`block ${i}/${STOP_BLOCK_CAP}`);
      }
      // Over the cap: let Claude stop, and start counting afresh next time.
      out.mockClear();
      expect(await hookCommand(root, "stop")).toBe(0);
      expect(out.mock.calls).toHaveLength(0);
      expect(String(err.mock.calls.at(-1)?.[0])).toContain("letting Claude stop");
      expect(existsSync(join(root, ".cache/flaregate/stop-blocks"))).toBe(false);
    } finally {
      out.mockRestore();
      err.mockRestore();
    }
  });

  test("a passing check resets the block counter", async () => {
    const root = mkRepo({ "package.json": "{}\n" });
    write(root, "src/a.test.ts", FAILING);
    const out = spyOn(process.stdout, "write").mockImplementation(() => true);
    const err = spyOn(process.stderr, "write").mockImplementation(() => true);
    const counter = join(root, ".cache/flaregate/stop-blocks");
    try {
      expect(await hookCommand(root, "stop")).toBe(0);
      expect(readFileSync(counter, "utf8")).toBe("1");
      write(root, "src/a.test.ts", FAILING.replace("toBe(2)", "toBe(1)"));
      out.mockClear();
      expect(await hookCommand(root, "stop")).toBe(0);
      expect(out.mock.calls).toHaveLength(0);
      expect(existsSync(counter)).toBe(false);
    } finally {
      out.mockRestore();
      err.mockRestore();
    }
  });

  test("a failure committed before stopping still blocks", async () => {
    const root = mkRepo({ "package.json": "{}\n" });
    write(root, "src/a.test.ts", FAILING);
    const out = spyOn(process.stdout, "write").mockImplementation(() => true);
    const err = spyOn(process.stderr, "write").mockImplementation(() => true);
    const counter = join(root, ".cache/flaregate/stop-blocks");
    try {
      expect(await hookCommand(root, "stop")).toBe(0);
      expect(readFileSync(counter, "utf8")).toBe("1");
      git(root, "add", "-A");
      git(root, "commit", "-q", "-m", "wip");
      out.mockClear();
      expect(await hookCommand(root, "stop")).toBe(0);
      expect(String(out.mock.calls[0]?.[0])).toContain('"decision":"block"');
      expect(readFileSync(counter, "utf8")).toBe("2");
    } finally {
      out.mockRestore();
      err.mockRestore();
    }
  });

  test("the retired post-edit hook is a silent no-op", async () => {
    const root = mkRepo({ "package.json": "{}\n" });
    expect(await hookCommand(root, "post-edit")).toBe(0);
  });
});

describe("portable hook check", () => {
  test("clean tree exits 0; real failure exits 1 with stderr", async () => {
    const root = mkRepo({ "package.json": "{}\n", "src/a.ts": "export const a = 1;\n" });
    writeLastGreen(root, git(root, "rev-parse", "HEAD").trim());
    expect(await hookCommand(root, "check")).toBe(0);

    write(root, "src/a.test.ts", FAILING);
    const err = spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      expect(await hookCommand(root, "check")).toBe(1);
      expect(String(err.mock.calls.map((c) => c[0]).join(""))).toContain("flaregate check");
    } finally {
      err.mockRestore();
    }
  });
});
