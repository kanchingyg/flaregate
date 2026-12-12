import { afterAll, describe, expect, test } from "bun:test";
import { markGreenIfClean, readLastGreen } from "../src/git.ts";
import { cleanup, mkRepo, write } from "./helpers.ts";

afterAll(cleanup);

describe("last-green", () => {
  test("is recorded for a clean tree", () => {
    const root = mkRepo({ "a.ts": "export {};\n" });
    expect(markGreenIfClean(root)).toBe(true);
    expect(readLastGreen(root)).not.toBeNull();
  });

  test("is not recorded when the tree has uncommitted changes", () => {
    const root = mkRepo({ "a.ts": "export {};\n" });
    write(root, "a.ts", "export const a = 1;\n");
    expect(markGreenIfClean(root)).toBe(false);
    expect(readLastGreen(root)).toBeNull();
  });

  test("untracked files count as dirty, flaregate's own .cache does not", () => {
    const root = mkRepo({ "a.ts": "export {};\n" });
    write(root, ".cache/affected/plan.json", "{}\n");
    expect(markGreenIfClean(root)).toBe(true);
    write(root, "new.ts", "export {};\n");
    expect(markGreenIfClean(root)).toBe(false);
  });
});
