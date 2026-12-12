import { describe, expect, test } from "bun:test";
import { globToRegExp, parseJsonc } from "../src/util.ts";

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
