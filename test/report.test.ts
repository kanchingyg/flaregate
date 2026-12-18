import { describe, expect, test } from "bun:test";
import type { Plan } from "../src/plan.ts";
import { distill, emit, type OutputMode, stripAnsi } from "../src/report.ts";
import type { StepResult } from "../src/util.ts";

const plan: Plan = {
  generatedAt: "2026-12-12T00:00:00.000Z",
  baseline: { sha: "a1b2c3d4e5f6", source: "last-green" },
  mode: "infected",
  fullSweep: [],
  affected: ["src/a.ts"],
  deleted: [],
  cone: ["src/a.ts", "src/a.test.ts"],
  runtimeEdges: [],
  tests: { bun: ["src/a.test.ts"], worker: [] },
  allTests: { bun: ["src/a.test.ts", "src/b.test.ts"], worker: ["src/w.worker.test.ts"] },
  lintFiles: ["src/a.ts"],
};

const step = (name: string, ok: boolean, output: string, skipped = false): StepResult => ({
  name,
  ok,
  ms: 12,
  output,
  ...(skipped ? { skipped } : {}),
});

const TSC_FAIL = [
  "\u001b[96msrc/a.ts\u001b[0m:\u001b[93m3\u001b[0m:\u001b[93m7\u001b[0m - \u001b[91merror\u001b[0m TS2322: Type 'string' is not assignable to type 'number'.",
  "",
  "src/a.ts:3:7 - error TS2322: Type 'string' is not assignable to type 'number'.",
  "",
  "Found 2 errors in the same file, starting at: src/a.ts:3",
].join("\n");

const BUN_FAIL = [
  "bun test v1.4.2 (abc)",
  "",
  "src/a.test.ts:",
  "(pass) adds > small numbers [0.10ms]",
  "(fail) adds > negative numbers [0.20ms]",
  "error: expect(received).toBe(expected)",
  "Expected: -2",
  "Received: 2",
  "      at <anonymous> (C:/repo/src/a.test.ts:9:22)",
  "",
  " 1 pass",
  " 1 fail",
  " 2 expect() calls",
  "Ran 2 tests across 1 files. [40.00ms]",
].join("\n");

describe("distill under a long report", () => {
  test("path-style bun file headers are noise and the failure survives the cap", () => {
    const headers = Array.from({ length: 60 }, (_, i) => `tests/crm/file${i}.test.ts:`);
    const raw = [
      ...headers,
      "(fail) page > lists nothing [4.44ms]",
      `Received: "${"<div>".repeat(200)}"`,
      "      at <anonymous> (/repo/tests/crm/cursor-solve.test.ts:315:18)",
    ].join("\n");
    const d = distill(raw);
    expect(d.lines.some((l) => l.startsWith("(fail) page"))).toBe(true);
    expect(d.lines.some((l) => l.includes("cursor-solve.test.ts:315:18"))).toBe(true);
    expect(d.lines.some((l) => l.startsWith("tests/crm/file"))).toBe(false);
    expect(d.lines.every((l) => l.length < 400)).toBe(true);
  });

  test("when many lines are diagnostics, the cap still applies", () => {
    const raw = Array.from({ length: 80 }, (_, i) => `src/a.ts:${i + 1}:1 error TS2322`).join("\n");
    const d = distill(raw, 10);
    expect(d.lines).toHaveLength(10);
    expect(d.omitted).toBe(70);
  });
});

function capture(results: StepResult[], mode: OutputMode): { out: string; err: string } {
  let out = "";
  let err = "";
  emit({ command: "check", plan, results, ms: 1234 }, mode, {
    out: (s) => {
      out += `${s}\n`;
    },
    err: (s) => {
      err += `${s}\n`;
    },
  });
  return { out, err };
}

describe("output modes", () => {
  const passing = [
    step("lint", true, "Checked 1 file in 3ms. No fixes applied."),
    step("tsc", true, ""),
    step("bun", true, "bun test v1.4.2\n(pass) adds\n 1 pass\nRan 1 tests across 1 files."),
    step("worker", true, "no worker tests", true),
  ];

  test("compact pass: exactly one line, no tool noise", () => {
    const { out, err } = capture(passing, "compact");
    expect(err).toBe("");
    const lines = out.trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("flaregate check ✓");
    expect(lines[0]).toContain("infected 1/3 test files");
    expect(lines[0]).toContain("ran 3 skipped 1");
    expect(lines[0]).toContain("1.2s");
    expect(out).not.toContain("bun test v");
  });

  test("compact fail: failing steps only, de-noised, deduped, locations kept", () => {
    const { out, err } = capture(
      [passing[0] as StepResult, step("tsc", false, TSC_FAIL), step("bun", false, BUN_FAIL)],
      "compact",
    );
    expect(out.trim().split("\n")).toHaveLength(1);
    expect(out).toContain("flaregate check ✗");
    expect(err).not.toContain("\u001b[");
    expect(err).toContain(
      "src/a.ts:3:7 - error TS2322: Type 'string' is not assignable to type 'number'. (x2)",
    );
    expect(err).toContain("(fail) adds > negative numbers");
    expect(err).toContain("src/a.test.ts:9:22");
    expect(err).not.toContain("(pass)");
    expect(err).not.toContain("bun test v");
    expect(err).not.toContain("Ran 2 tests");
    expect(err).not.toContain("── lint");
  });

  test("compact fail caps long output", () => {
    const many = Array.from({ length: 100 }, (_, i) => `src/f${i}.ts:1:1 - error TS1000: x`);
    const { err } = capture([step("tsc", false, many.join("\n"))], "compact");
    expect(err).toContain("... (+60 lines, re-run with --verbose)");
    expect(err).not.toContain("src/f99.ts");
  });

  test("json: per-step name/ok/skipped/ms/errors", () => {
    const { out, err } = capture(
      [passing[0] as StepResult, step("tsc", false, TSC_FAIL), passing[3] as StepResult],
      "json",
    );
    expect(err).toBe("");
    const j = JSON.parse(out) as {
      ok: boolean;
      tests: { total: number };
      steps: {
        name: string;
        ok: boolean;
        skipped: boolean;
        ms: number;
        errors: string[];
        fixes: string[];
      }[];
    };
    expect(j.ok).toBe(false);
    expect(j.tests.total).toBe(3);
    expect(j.steps.map((s) => s.name)).toEqual(["lint", "tsc", "worker"]);
    expect(j.steps[1]?.errors[0]).toContain("src/a.ts:3:7");
    expect(j.steps[2]).toEqual({
      name: "worker",
      ok: true,
      skipped: true,
      ms: 12,
      errors: [],
      fixes: [],
    });
  });

  test("verbose: full raw output of passing and failing steps", () => {
    const { out, err } = capture(
      [passing[2] as StepResult, step("tsc", false, TSC_FAIL)],
      "verbose",
    );
    expect(out).toContain("bun test v1.4.2");
    expect(out).toContain("(pass) adds");
    expect(err).toContain("Found 2 errors in the same file");
  });
});

describe("distill", () => {
  test("strips ANSI", () => {
    expect(stripAnsi("\u001b[31mred\u001b[0m")).toBe("red");
    // biome's clickable rule links (OSC 8, terminated by ST)
    expect(
      stripAnsi("a.ts:1:1 \u001b]8;;https://biomejs.dev/x\u001b\\lint/x\u001b]8;;\u001b\\"),
    ).toBe("a.ts:1:1 lint/x");
  });
  test("drops vitest banners and pass lines but keeps FAIL + assertion", () => {
    const d = distill(
      [
        " RUN  v4.1.0 C:/repo",
        " ✓ test/ok.worker.test.ts (2 tests) 30ms",
        " FAIL  test/db.worker.test.ts > inserts a row",
        "AssertionError: expected 0 to be 1",
        " Test Files  1 failed | 1 passed (2)",
        "      Tests  1 failed | 2 passed (3)",
        "   Duration  1.20s",
      ].join("\n"),
    );
    expect(d.lines).toEqual([
      " FAIL  test/db.worker.test.ts > inserts a row",
      "AssertionError: expected 0 to be 1",
    ]);
    expect(d.errors).toHaveLength(2);
  });
  test("drops Node ExperimentalWarning and workerd/miniflare info noise, keeps real errors", () => {
    const d = distill(
      [
        "(node:12345) ExperimentalWarning: Type Stripping is an experimental feature",
        "(Use `node --trace-warnings ...` to show where the warning was created)",
        "workerd/server/server.c++:1234: info: Inspector is listening",
        "[vpw:info] Starting isolated runtimes",
        "[mf:inf] Ready on http://localhost:8787",
        "[wrangler:inf] Using vars defined in .dev.vars",
        "workerd/io/worker.c++:99: warning: something suspicious",
        "[vpw:warn] Deprecated compat date",
        " FAIL  test/db.worker.test.ts > inserts a row",
        "src/db.ts:12:5 - error TS2322: Type 'string' is not assignable to type 'number'.",
      ].join("\n"),
    );
    expect(d.lines).toEqual([
      "workerd/io/worker.c++:99: warning: something suspicious",
      "[vpw:warn] Deprecated compat date",
      " FAIL  test/db.worker.test.ts > inserts a row",
      "src/db.ts:12:5 - error TS2322: Type 'string' is not assignable to type 'number'.",
    ]);
  });
});
