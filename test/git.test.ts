import { afterAll, describe, expect, test } from "bun:test";
import { EMPTY_TREE, markGreenIfClean, readLastGreen, resolveBaseline } from "../src/git.ts";
import { cleanup, git, mkRepo, write } from "./helpers.ts";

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

describe("resolveBaseline", () => {
  test("last-green wins, then merge-base, then HEAD~1, then the empty tree", () => {
    const ci = [process.env.CI, process.env.WORKERS_CI];
    delete process.env.CI;
    delete process.env.WORKERS_CI;
    try {
      const root = mkRepo({ "a.ts": "export {};\n" });
      expect(resolveBaseline(root)).toEqual({ sha: EMPTY_TREE, source: "empty" });
      const first = git(root, "rev-parse", "HEAD").trim();
      write(root, "b.ts", "export {};\n");
      git(root, "add", "-A");
      git(root, "commit", "-q", "-m", "two");
      expect(resolveBaseline(root)).toEqual({ sha: first, source: "head~1" });
      git(root, "branch", "origin/main", first);
      expect(resolveBaseline(root)).toEqual({ sha: first, source: "merge-base" });
      markGreenIfClean(root);
      const head = git(root, "rev-parse", "HEAD").trim();
      expect(resolveBaseline(root)).toEqual({ sha: head, source: "last-green" });
    } finally {
      if (ci[0] !== undefined) process.env.CI = ci[0];
      if (ci[1] !== undefined) process.env.WORKERS_CI = ci[1];
    }
  });
});
