import { afterAll, describe, expect, test } from "bun:test";
import { biomeCheck, bunTests, chunkArgs, typecheck, workerTests } from "../src/runner.ts";
import { cleanup, mkRepo, write } from "./helpers.ts";

afterAll(cleanup);

describe("chunkArgs", () => {
  test("keeps order and splits long lists under the limit", () => {
    const files = Array.from({ length: 10 }, (_, i) => `test/file-${i}.test.ts`);
    const chunks = chunkArgs(files, 60);
    expect(chunks.flat()).toEqual(files);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect(c.join(" ").length).toBeLessThanOrEqual(60);
    expect(chunkArgs([])).toEqual([]);
  });
});

describe("missing tools are flagged, not confused with test failures", () => {
  test("biome, tsc and vitest not installed", async () => {
    const root = mkRepo({
      "package.json": "{}\n",
      // Must be a real project (not an empty stub) so typecheck actually invokes tsc.
      "tsconfig.json": JSON.stringify({ include: ["*.ts"] }),
      "a.ts": "export {};\n",
    });
    for (const r of [
      await biomeCheck(root, ["a.ts"], { write: false }),
      await typecheck(root),
      await workerTests(root, ["x.test.ts"]),
    ]) {
      expect(r.ok).toBe(false);
      expect(r.missing).toBe(true);
    }
  });

  test("a failing test is a real failure; empty lists are skipped", async () => {
    const root = mkRepo({ "package.json": "{}\n" });
    write(
      root,
      "a.test.ts",
      'import { expect, test } from "bun:test";\ntest("x", () => expect(1).toBe(2));\n',
    );
    const bad = await bunTests(root, ["a.test.ts"], []);
    expect(bad.ok).toBe(false);
    expect(bad.missing).toBeUndefined();
    expect((await bunTests(root, [], [])).skipped).toBe(true);
  });

  test("ship's `all` runs the whole list, split across commands", async () => {
    const root = mkRepo({ "package.json": "{}\n" });
    const names = Array.from({ length: 3 }, (_, i) => `t${i}.test.ts`);
    for (const n of names) {
      write(
        root,
        n,
        'import { expect, test } from "bun:test";\ntest("ok", () => expect(1).toBe(1));\n',
      );
    }
    const r = await bunTests(root, "all", names);
    expect(r.ok).toBe(true);
  });

  test("shuffle runs bun with --randomize and prints the seed to reproduce", async () => {
    const root = mkRepo({ "package.json": "{}\n" });
    write(
      root,
      "a.test.ts",
      'import { expect, test } from "bun:test";\ntest("ok", () => expect(1).toBe(1));\n',
    );
    const plain = await bunTests(root, "all", ["a.test.ts"]);
    expect(plain.output).not.toContain("--seed=");
    const shuffled = await bunTests(root, "all", ["a.test.ts"], { shuffle: true });
    expect(shuffled.ok).toBe(true);
    expect(shuffled.output).toMatch(/--seed=\d+/);
  });
});
