import { describe, expect, test } from "bun:test";
import { globToRegExp, parseJsonc, run } from "../src/util.ts";

describe("parseJsonc", () => {
  test("strips comments and trailing commas, keeps strings", () => {
    const v = parseJsonc<{ a: string; b: number[] }>(
      '{ // c\n "a": "x // not a comment", /* y */ "b": [1, 2,], }',
    );
    expect(v).toEqual({ a: "x // not a comment", b: [1, 2] });
  });

  test("an unterminated /* after a comma throws instead of looping", () => {
    expect(() => parseJsonc('{ "a": 1, /* open')).toThrow();
  });
});

describe("globToRegExp", () => {
  test("**, *, braces", () => {
    const g = globToRegExp("**/*.{test,spec}.ts");
    expect(g.test("a/b/c.test.ts")).toBe(true);
    expect(g.test("c.spec.ts")).toBe(true);
    expect(g.test("c.ts")).toBe(false);
    expect(globToRegExp("src/*.ts").test("src/a/b.ts")).toBe(false);
  });
});

test("parseJsonc keeps ',}' inside strings and drops trailing commas before comments", () => {
  const { parseJsonc } = require("../src/util.ts");
  expect(parseJsonc('{"a":"x,}", "b":[1,2, /* c */], // d\n}')).toEqual({ a: "x,}", b: [1, 2] });
});

describe("run env", () => {
  const probe = ["-e", "console.log(process.env.NO_COLOR, process.env.WRANGLER_SEND_METRICS)"];

  test("child steps get NO_COLOR and no wrangler telemetry by default", async () => {
    const saved = process.env.WRANGLER_SEND_METRICS;
    delete process.env.WRANGLER_SEND_METRICS;
    try {
      const r = await run("probe", process.execPath, probe, { cwd: process.cwd() });
      expect(r.output.trim()).toBe("1 false");
    } finally {
      if (saved !== undefined) process.env.WRANGLER_SEND_METRICS = saved;
    }
  });

  test("an explicit WRANGLER_SEND_METRICS from the caller wins", async () => {
    const r = await run("probe", process.execPath, probe, {
      cwd: process.cwd(),
      env: { WRANGLER_SEND_METRICS: "true" },
    });
    expect(r.output.trim()).toBe("1 true");
  });
});
