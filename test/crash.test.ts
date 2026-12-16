import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CRASH_PINS_PATH, stackFilesFromCapture } from "../src/crash.ts";
import { cleanup, mkRepo, plan, TSCONFIG, write } from "./helpers.ts";

afterAll(cleanup);

const stack = (files: string[]): string =>
  files.map((f, i) => `    at run (/${f}:${i + 1}:1)`).join("\n");

describe("stackFilesFromCapture", () => {
  test("extracts repo-relative paths from error.stack JSON", () => {
    const json = JSON.stringify({
      error: { stack: "Error: boom\n    at h (src/index.ts:10:5)\n    at g (src/lib/db.ts:2:1)" },
    });
    expect(stackFilesFromCapture(json).toSorted((a, b) => a.localeCompare(b))).toEqual([
      "src/index.ts",
      "src/lib/db.ts",
    ]);
  });
});

describe("crash ruleset in plan", () => {
  test("seeds matching cfreplay regression and writes until-green pin", () => {
    const root = mkRepo({
      "tsconfig.json": TSCONFIG,
      "package.json": "{}\n",
      "src/index.ts": "export const x = 1;\n",
      "src/index.test.ts": "export {};\n",
      "src/crash.cfreplay.json": JSON.stringify({
        error: { stack: "Error\n    at h (src/index.ts:1:1)" },
      }),
      "src/crash.cfreplay.worker.test.ts": "export {};\n",
    });
    write(root, "src/index.ts", "export const x = 2;\n");
    const p = plan(root);
    expect(p.tests.worker).toContain("src/crash.cfreplay.worker.test.ts");
    expect(p.runtimeEdges.some((e) => e.includes("cfreplay"))).toBe(true);
    expect(existsSync(join(root, CRASH_PINS_PATH))).toBe(true);
    const pins = JSON.parse(readFileSync(join(root, CRASH_PINS_PATH), "utf8")) as {
      pins: Record<string, string[]>;
    };
    expect(pins.pins["src/crash.cfreplay.json"]).toContain("src/crash.cfreplay.worker.test.ts");
  });

  test("orphan capture warns by default; error when configured", () => {
    const root = mkRepo({
      "tsconfig.json": TSCONFIG,
      "package.json": "{}\n",
      "src/a.ts": "export const a = 1;\n",
      "src/a.test.ts": "export {};\n",
      "src/orphan.cfreplay.json": '{"error":{"stack":"Error\\n    at x (src/a.ts:1:1)"}}\n',
    });
    write(root, "src/a.ts", "export const a = 2;\n");
    const warn = plan(root);
    expect(warn.crashWarnings?.some((w) => w.includes("orphan.cfreplay.json"))).toBe(true);
    expect(warn.crashOrphans).toBeUndefined();

    const err = plan(root, { crashRules: { failOnOrphan: "error" } });
    expect(err.crashOrphans?.some((w) => w.includes("orphan.cfreplay.json"))).toBe(true);
  });

  test("oversize full-sweep escalates mode", () => {
    const many = Array.from({ length: 45 }, (_, i) => `src/f${i}.ts`);
    const files: Record<string, string> = {
      "tsconfig.json": TSCONFIG,
      "package.json": "{}\n",
      "src/index.ts": "export const x = 1;\n",
      "src/index.test.ts": "export {};\n",
      "src/big.cfreplay.json": JSON.stringify({
        error: { stack: `Error\n${stack(many)}` },
      }),
      "src/big.cfreplay.worker.test.ts": "export {};\n",
    };
    for (const f of many) files[f] = "export {};\n";
    const root = mkRepo(files);
    write(root, "src/index.ts", "export const x = 2;\n");
    const p = plan(root, {
      crashRules: { maxAffectedFiles: 40, oversize: "full-sweep" },
    });
    expect(p.mode).toBe("full");
    expect(p.fullSweep.some((s) => s.includes("crash oversize"))).toBe(true);
  });

  test("pin off does not write pins; disabled skips seeding", () => {
    const root = mkRepo({
      "tsconfig.json": TSCONFIG,
      "package.json": "{}\n",
      "src/a.ts": "export const a = 1;\n",
      "src/a.test.ts": "export {};\n",
      "src/x.cfreplay.json": '{"error":{"stack":"Error\\n    at x (src/a.ts:1:1)"}}\n',
      "src/x.cfreplay.worker.test.ts": "export {};\n",
    });
    write(root, "src/a.ts", "export const a = 2;\n");
    const off = plan(root, { crashRules: { pin: "off" } });
    expect(off.tests.worker).toContain("src/x.cfreplay.worker.test.ts");
    expect(existsSync(join(root, CRASH_PINS_PATH))).toBe(false);

    const disabled = plan(root, { crashRules: { enabled: false } });
    expect(disabled.tests.worker).not.toContain("src/x.cfreplay.worker.test.ts");
  });
});
