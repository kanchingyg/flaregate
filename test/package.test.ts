import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

describe("git install", () => {
  // npm builds a git dependency (and SHA-pinned `npx github:…#sha` then fails) if any of these exist.
  test("package.json has no script that makes npm build a git install", () => {
    const pkg = JSON.parse(readFileSync(join(import.meta.dir, "..", "package.json"), "utf8"));
    for (const s of ["prepare", "prepack", "build", "preinstall", "install", "postinstall"])
      expect(pkg.scripts[s]).toBeUndefined();
    expect(pkg.bin.flaregate).toBe("dist/cli.js");
  });
});
