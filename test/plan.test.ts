import { afterAll, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_CONFIG } from "../src/config.ts";
import { dryRunConfigs, findWranglerConfigs, peelNodeTests, wranglerConfigs } from "../src/plan.ts";
import { cleanup, commitAll, mkRepo, plan, TSCONFIG, write } from "./helpers.ts";

afterAll(cleanup);

const base = (): Record<string, string> => ({
  "tsconfig.json": TSCONFIG,
  "src/leaf.ts": "export const leaf = 1;\n",
  "src/dep.ts": "export const dep = 1;\n",
  "src/mid.ts":
    'import { leaf } from "./leaf.ts";\nimport { dep } from "./dep.ts";\nexport const mid = leaf + dep;\n',
  "src/sibling.ts": 'import { dep } from "./dep.ts";\nexport const sib = dep;\n',
  "src/mid.test.ts": 'import { mid } from "./mid.ts";\nmid;\n',
  "src/sibling.test.ts": 'import { sib } from "./sibling.ts";\nsib;\n',
  "src/dep.test.ts": 'import { dep } from "./dep.ts";\ndep;\n',
});

describe("cone", () => {
  test("reverse-only: importers and tests, not siblings or own deps", () => {
    const root = mkRepo(base());
    write(root, "src/leaf.ts", "export const leaf = 2;\n");
    const p = plan(root);
    expect(p.mode).toBe("infected");
    expect(p.cone).toEqual(["src/leaf.ts", "src/mid.test.ts", "src/mid.ts"]);
    expect(p.tests.bun).toEqual(["src/mid.test.ts"]);
    expect(p.cone).not.toContain("src/dep.ts");
    expect(p.cone).not.toContain("src/sibling.ts");
    // Blast-radius lint set is affected ∪ cone (plan owns ship/check lint scope).
    expect(p.lintFiles).toEqual(["src/leaf.ts", "src/mid.test.ts", "src/mid.ts"]);
  });

  test("monorepo plan exposes includeRoot and expands workspaces.affected on full sweep", () => {
    const root = mkRepo({
      "package.json": JSON.stringify({ workspaces: ["packages/*"] }),
      "packages/a/package.json": JSON.stringify({ name: "a" }),
      "packages/a/src/index.ts": "export const a = 1;\n",
      "packages/b/package.json": JSON.stringify({ name: "b" }),
      "packages/b/src/index.ts": "export const b = 1;\n",
      "root.ts": "export const r = 1;\n",
      "tsconfig.json": TSCONFIG,
    });
    write(root, "root.ts", "export const r = 2;\n");
    const infected = plan(root);
    expect(infected.workspaces?.includeRoot).toBe(true);
    expect(infected.workspaces?.affected).not.toContain("packages/b");

    write(root, "tsconfig.json", JSON.stringify({ ...JSON.parse(TSCONFIG), files: [] }) + "\n");
    const full = plan(root);
    expect(full.mode).toBe("full");
    expect(full.workspaces?.affected).toEqual(full.workspaces?.all);
    expect(full.workspaces?.includeRoot).toBe(true);
  });

  test("changing a mid file does not walk forward to its deps", () => {
    const root = mkRepo(base());
    write(
      root,
      "src/mid.ts",
      'import { leaf } from "./leaf.ts";\nimport { dep } from "./dep.ts";\nexport const mid = leaf + dep + 1;\n',
    );
    const p = plan(root);
    expect(p.cone).not.toContain("src/leaf.ts");
    expect(p.tests.bun).toEqual(["src/mid.test.ts"]);
  });

  test("untracked files are picked up", () => {
    const root = mkRepo(base());
    write(root, "src/new.ts", 'import { leaf } from "./leaf.ts";\nexport const n = leaf;\n');
    write(root, "src/new.test.ts", 'import { n } from "./new.ts";\nn;\n');
    const p = plan(root);
    expect(p.affected).toContain("src/new.ts");
    expect(p.tests.bun).toContain("src/new.test.ts");
  });

  test("colocated test of a changed file is infected even without an import edge", () => {
    const root = mkRepo({
      ...base(),
      "src/solo.ts": "export const solo = 1;\n",
      "test/solo.test.ts": "export {};\n",
    });
    write(root, "src/solo.ts", "export const solo = 2;\n");
    expect(plan(root).tests.bun).toContain("test/solo.test.ts");
  });
});

describe("resolution", () => {
  test("@/ alias via tsconfig paths and .js -> .ts specifiers", () => {
    const root = mkRepo({
      "tsconfig.json": TSCONFIG,
      "src/util.ts": "export const u = 1;\n",
      "src/helper.ts": "export const h = 1;\n",
      "src/a.ts": 'import { u } from "@/util.ts";\nexport const a = u;\n',
      "src/b.ts": 'import { h } from "./helper.js";\nexport const b = h;\n',
      "src/a.test.ts": 'import { a } from "./a.ts";\na;\n',
      "src/b.test.ts": 'import { b } from "./b.ts";\nb;\n',
    });
    write(root, "src/util.ts", "export const u = 2;\n");
    write(root, "src/helper.ts", "export const h = 2;\n");
    const p = plan(root);
    expect(p.tests.bun).toEqual(["src/a.test.ts", "src/b.test.ts"]);
    expect(p.cone).toContain("src/a.ts");
    expect(p.cone).toContain("src/b.ts");
  });
});

describe("deleted files", () => {
  test("a deleted file infects its old importer and its test", () => {
    const root = mkRepo(base());
    rmSync(join(root, "src/leaf.ts"));
    const p = plan(root);
    expect(p.deleted).toEqual(["src/leaf.ts"]);
    expect(p.cone).toContain("src/mid.ts");
    expect(p.tests.bun).toContain("src/mid.test.ts");
  });

  test("a committed deletion (already in history) still infects the importer", () => {
    const root = mkRepo(base());
    rmSync(join(root, "src/leaf.ts"));
    commitAll(root);
    const p = plan(root, {}, "HEAD~1");
    expect(p.deleted).toEqual(["src/leaf.ts"]);
    expect(p.tests.bun).toContain("src/mid.test.ts");
  });

  test("several deletions in one commit infect every old importer", () => {
    const root = mkRepo(base());
    rmSync(join(root, "src/leaf.ts"));
    rmSync(join(root, "src/dep.ts"));
    commitAll(root);
    const p = plan(root, {}, "HEAD~1");
    expect(new Set(p.deleted)).toEqual(new Set(["src/dep.ts", "src/leaf.ts"]));
    expect(p.tests.bun).toContain("src/mid.test.ts");
    expect(p.tests.bun).toContain("src/sibling.test.ts");
  });
});

describe("full sweep and runtime edges", () => {
  test("wrangler.jsonc change forces full mode", () => {
    const root = mkRepo({ ...base(), "wrangler.jsonc": '{ "name": "w" }\n' });
    write(root, "wrangler.jsonc", '{ "name": "w2" }\n');
    const p = plan(root);
    expect(p.mode).toBe("full");
    expect(p.fullSweep.join()).toContain("wrangler.jsonc");
    expect(p.tests.bun.length).toBe(p.allTests.bun.length);
  });

  test("ambient .d.ts stays infected (no full test sweep)", () => {
    const root = mkRepo({ ...base(), "src/globals.d.ts": "declare const X: number;\n" });
    write(root, "src/globals.d.ts", "declare const X: string;\n");
    const p = plan(root);
    expect(p.mode).toBe("infected");
    expect(p.affected).toContain("src/globals.d.ts");
    expect(p.fullSweep.join()).not.toContain("ambient");
  });

  const workerRepo = (): Record<string, string> => ({
    ...base(),
    "wrangler.jsonc":
      '{ // c\n "name": "w", "main": "src/index.ts", "d1_databases": [{ "binding": "DB" }] }\n',
    "migrations/0001.sql": "create table t (id int);\n",
    "src/index.ts": 'export default { fetch() { return new Response("ok"); } };\n',
    "src/db.worker.test.ts": 'import { env } from "cloudflare:workers";\nenv.DB;\n',
    "src/other.worker.test.ts": 'import { env } from "cloudflare:workers";\nenv.KV;\n',
    "src/entry.test.ts": 'import { exports } from "cloudflare:workers";\nexports.default.fetch;\n',
  });

  test("migration change infects worker tests (refined by D1 binding)", () => {
    const root = mkRepo(workerRepo());
    write(root, "migrations/0001.sql", "create table t (id int, n int);\n");
    const p = plan(root);
    expect(p.mode).toBe("infected");
    expect(p.tests.worker).toEqual(["src/db.worker.test.ts"]);
    expect(p.runtimeEdges.join()).toContain("migrations");
  });

  test("worker entry edge infects SELF/exports.default tests when main closure changes", () => {
    const root = mkRepo(workerRepo());
    write(root, "src/index.ts", 'export default { fetch() { return new Response("ok2"); } };\n');
    const p = plan(root);
    expect(p.tests.worker).toContain("src/entry.test.ts");
    expect(p.runtimeEdges.join()).toContain("worker-entry");
  });
});

describe("several Workers", () => {
  const twoWorkers = (): Record<string, string> => ({
    ...base(),
    "wrangler.jsonc": '{ "name": "a", "main": "src/index.ts" }\n',
    "workers/crm/wrangler.jsonc":
      '{ "name": "crm", "main": "../../src/crm.ts", "d1_databases": [{ "binding": "CRM_DB" }] }\n',
    "migrations/0001.sql": "create table t (id int);\n",
    "src/index.ts": 'export default { fetch() { return new Response("a"); } };\n',
    "src/crm.ts": 'export default { fetch() { return new Response("crm"); } };\n',
    "src/crm.worker.test.ts": 'import { env } from "cloudflare:workers";\nenv.CRM_DB;\n',
    "src/other.worker.test.ts": 'import { env } from "cloudflare:workers";\nenv.KV;\n',
    "src/entry.test.ts": 'import { exports } from "cloudflare:workers";\nexports.default.fetch;\n',
  });

  test("every wrangler config is found, root first", () => {
    const root = mkRepo(twoWorkers());
    expect(wranglerConfigs(root, DEFAULT_CONFIG)).toEqual([
      "wrangler.jsonc",
      "workers/crm/wrangler.jsonc",
    ]);
    expect(
      wranglerConfigs(root, { ...DEFAULT_CONFIG, wranglerConfigs: ["wrangler.jsonc"] }),
    ).toEqual(["wrangler.jsonc"]);
  });

  test("finds gitignored on-disk wrangler.toml", () => {
    const root = mkRepo({
      ...base(),
      ".gitignore": "wrangler.toml\n",
      "wrangler.toml": 'name = "secret"\nmain = "src/index.ts"\n',
      "src/index.ts": "export default { fetch() { return new Response('ok'); } };\n",
    });
    expect(findWranglerConfigs(root)).toContain("wrangler.toml");
    expect(wranglerConfigs(root, DEFAULT_CONFIG)).toContain("wrangler.toml");
  });

  test("a nested config's main (relative to the config) drives the entry edge", () => {
    const root = mkRepo(twoWorkers());
    write(root, "src/crm.ts", 'export default { fetch() { return new Response("crm2"); } };\n');
    const p = plan(root);
    expect(p.tests.worker).toContain("src/entry.test.ts");
  });

  test("a nested config's D1 binding refines the migration edge", () => {
    const root = mkRepo(twoWorkers());
    write(root, "migrations/0001.sql", "create table t (id int, n int);\n");
    const p = plan(root);
    expect(p.tests.worker).toContain("src/crm.worker.test.ts");
    expect(p.tests.worker).not.toContain("src/other.worker.test.ts");
  });
});

describe("dry-run configs", () => {
  test("configs whose assets are not built are skipped with a reason", () => {
    const root = mkRepo({
      ...base(),
      "wrangler.jsonc": '{ "name": "a", "main": "src/index.ts" }\n',
      "apps/api/wrangler.jsonc": '{ "name": "api", "assets": { "directory": "../web/dist" } }\n',
      "apps/web/wrangler.jsonc": '{ "name": "web", "assets": { "not_found_handling": "none" } }\n',
      "apps/site/wrangler.jsonc": '{ "name": "site", "assets": { "directory": "public" } }\n',
      "apps/site/public/index.html": "<p>hi</p>\n",
    });
    expect(dryRunConfigs(root, DEFAULT_CONFIG)).toEqual({
      run: ["wrangler.jsonc", "apps/site/wrangler.jsonc"],
      skipped: [
        "apps/api/wrangler.jsonc (assets not built)",
        "apps/web/wrangler.jsonc (assets not built)",
      ],
    });
    expect(dryRunConfigs(root, { ...DEFAULT_CONFIG, dryRun: false }).run).toEqual([]);
  });
});

describe("package.json changes", () => {
  const withPkg = (): Record<string, string> => ({
    ...base(),
    "package.json": '{ "name": "x", "scripts": { "a": "1" }, "dependencies": { "d": "1" } }\n',
  });

  test("a scripts-only edit does not force a full sweep", () => {
    const root = mkRepo(withPkg());
    write(
      root,
      "package.json",
      '{ "name": "x", "scripts": { "a": "1", "b": "2" }, "dependencies": { "d": "1" } }\n',
    );
    expect(plan(root).mode).toBe("infected");
  });

  test("a dependency edit still forces a full sweep", () => {
    const root = mkRepo(withPkg());
    write(
      root,
      "package.json",
      '{ "name": "x", "scripts": { "a": "1" }, "dependencies": { "d": "2" } }\n',
    );
    const p = plan(root);
    expect(p.mode).toBe("full");
    expect(p.fullSweep.join()).toContain("package.json");
  });
});

describe("wrangler.toml projects", () => {
  test("toml main and D1 binding drive the runtime edges", () => {
    const root = mkRepo({
      ...base(),
      "wrangler.toml":
        'name = "w"\nmain = "src/index.ts"\n\n[[d1_databases]]\nbinding = "DB"\ndatabase_name = "d"\n',
      "migrations/0001.sql": "create table t (id int);\n",
      "src/index.ts": 'export default { fetch() { return new Response("ok"); } };\n',
      "src/db.worker.test.ts": 'import { env } from "cloudflare:workers";\nenv.DB;\n',
      "src/other.worker.test.ts": 'import { env } from "cloudflare:workers";\nenv.KV;\n',
      "src/entry.test.ts":
        'import { exports } from "cloudflare:workers";\nexports.default.fetch;\n',
    });
    write(root, "src/index.ts", 'export default { fetch() { return new Response("ok2"); } };\n');
    write(root, "migrations/0001.sql", "create table t (id int, n int);\n");
    const p = plan(root);
    expect(p.tests.worker).toContain("src/entry.test.ts");
    expect(p.tests.worker).toContain("src/db.worker.test.ts");
    expect(p.tests.worker).not.toContain("src/other.worker.test.ts");
  });
});

describe("vitest + node:test peel", () => {
  test("node:test files leave vitest projects and land in bun", () => {
    const listed = new Map([
      ["src/unit.test.ts", ""],
      ["src/worker.test.ts", "unit"],
    ]);
    const modules = new Map([
      ["src/unit.test.ts", { usesNodeTest: true }],
      ["src/worker.test.ts", { usesNodeTest: false }],
    ]);
    const peeled = peelNodeTests(listed, modules);
    expect(peeled.bun).toEqual(["src/unit.test.ts"]);
    expect(peeled.worker).toEqual(["src/worker.test.ts"]);
    expect(peeled.projects).toEqual({ "src/worker.test.ts": "unit" });
    expect(peeled.projects["src/unit.test.ts"]).toBeUndefined();
  });
});

describe("worker classification", () => {
  test("direct and transitive cloudflare:workers imports make worker tests", () => {
    const root = mkRepo({
      "tsconfig.json": TSCONFIG,
      "src/helper.ts": 'import { env } from "cloudflare:workers";\nexport const e = env;\n',
      "src/viaHelper.test.ts": 'import { e } from "./helper.ts";\ne;\n',
      "src/direct.test.ts": 'import { env } from "cloudflare:workers";\nenv;\n',
      "src/named.worker.test.ts": "export {};\n",
      "src/pure.test.ts": "export {};\n",
    });
    write(root, "src/pure.test.ts", "export {};\n// x\n");
    const p = plan(root);
    expect(p.allTests.worker).toEqual([
      "src/direct.test.ts",
      "src/named.worker.test.ts",
      "src/viaHelper.test.ts",
    ]);
    expect(p.allTests.bun).toEqual(["src/pure.test.ts"]);
    expect(p.tests.bun).toEqual(["src/pure.test.ts"]);
  });
});

describe("non-source and dynamic edges", () => {
  const app = (): Record<string, string> => ({
    "tsconfig.json": TSCONFIG,
    "src/db.ts": 'import sql from "./schema.sql";\nexport const db = sql;\n',
    "src/schema.sql": "create table t (id int);\n",
    "src/db.test.ts": 'import { db } from "./db.ts";\ndb;\n',
    "src/other.test.ts": "export {};\n",
  });

  test("a changed imported asset (.sql) infects its importers' tests", () => {
    const root = mkRepo(app());
    write(root, "src/schema.sql", "create table t (id int, n int);\n");
    const p = plan(root);
    expect(p.tests.bun).toEqual(["src/db.test.ts"]);
  });

  test("template-literal dynamic import links the files it can load", () => {
    const root = mkRepo({
      "tsconfig.json": TSCONFIG,
      "src/h/a.ts": "export const a = 1;\n",
      "src/h/b.ts": "export const b = 1;\n",
      "src/load.ts": `export const load = (n: string) => import(\`./h/\${n}.ts\`);\n`,
      "src/load.test.ts": 'import { load } from "./load.ts";\nload;\n',
      "src/other.test.ts": "export {};\n",
    });
    write(root, "src/h/a.ts", "export const a = 2;\n");
    expect(plan(root).tests.bun).toEqual(["src/load.test.ts"]);
  });

  test("a fully dynamic import taints its file on any change", () => {
    const root = mkRepo({
      "tsconfig.json": TSCONFIG,
      "src/plug.ts": "export const plug = (s: string) => import(s);\n",
      "src/plug.test.ts": 'import { plug } from "./plug.ts";\nplug;\n',
      "src/lone.ts": "export const lone = 1;\n",
      "src/other.test.ts": "export {};\n",
    });
    write(root, "src/lone.ts", "export const lone = 2;\n");
    expect(plan(root).tests.bun).toEqual(["src/plug.test.ts"]);
  });

  test("opaque dynamic import inside a test does not seed every test on unrelated edits", () => {
    const root = mkRepo({
      "tsconfig.json": TSCONFIG,
      "src/lone.ts": "export const lone = 1;\n",
      "src/lone.test.ts": 'import { lone } from "./lone.ts";\nlone;\n',
      "src/loader.test.ts": "export const load = (s: string) => import(s);\n",
      "src/other.test.ts": "export {};\n",
    });
    write(root, "src/lone.ts", "export const lone = 2;\n");
    const p = plan(root);
    expect(p.tests.bun).toEqual(["src/lone.test.ts"]);
    expect(p.tests.bun).not.toContain("src/loader.test.ts");
    expect(p.tests.bun).not.toContain("src/other.test.ts");
  });
});
