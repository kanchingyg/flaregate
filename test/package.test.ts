import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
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

describe("dist", () => {
  test("dist/cli.js matches a fresh build of src/", () => {
    const root = join(import.meta.dir, "..");
    const tmp = mkdtempSync(join(tmpdir(), "flaregate-dist-"));
    try {
      const out = join(tmp, "cli.js");
      const r = spawnSync(
        process.execPath,
        [
          "build",
          "src/cli.ts",
          "--target",
          "node",
          "--outfile",
          out,
          "--external",
          "oxc-parser",
          "--external",
          "oxc-resolver",
        ],
        { cwd: root, encoding: "utf8" },
      );
      expect(r.status, r.stderr).toBe(0);
      const stale =
        readFileSync(out, "utf8") !== readFileSync(join(root, "dist", "cli.js"), "utf8");
      if (stale) throw new Error("dist/ is stale: run `bun run dist`");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
