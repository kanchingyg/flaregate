import { afterAll, describe, expect, test } from "bun:test";
import { DEFAULT_CONFIG, loadConfig } from "../src/config.ts";
import { cleanup, mkRepo } from "./helpers.ts";

afterAll(cleanup);

describe("loadConfig", () => {
  test("returns defaults, user scalars override, trigger lists extend", () => {
    const bare = mkRepo({ "package.json": "{}\n" });
    expect(loadConfig(bare)).toEqual(DEFAULT_CONFIG);

    const root = mkRepo({
      "flaregate.config.json": JSON.stringify({
        lint: "none",
        sources: ["src/**/*.ts"],
        fullSweep: ["custom.cfg"],
      }),
    });
    const cfg = loadConfig(root);
    expect(cfg.lint).toBe("none");
    expect(cfg.sources).toEqual(["src/**/*.ts"]);
    expect(cfg.tests).toEqual(DEFAULT_CONFIG.tests);
    expect(cfg.fullSweep).toEqual([...DEFAULT_CONFIG.fullSweep, "custom.cfg"]);
  });
});
