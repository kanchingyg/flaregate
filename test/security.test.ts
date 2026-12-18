/** biome-ignore-all lint/suspicious/noTemplateCurlyInString: fixtures are source code as text */
import { afterAll, describe, expect, test } from "bun:test";
import { DEFAULT_CONFIG } from "../src/config.ts";
import { emit } from "../src/report.ts";
import {
  findModuleMutableState,
  findUnboundPrepare,
  findUserControlledFetch,
  findWranglerSecrets,
  runSecurityScan,
  securityStep,
} from "../src/security.ts";
import { cleanup, mkRepo } from "./helpers.ts";

afterAll(cleanup);

describe("D1 prepare() without .bind()", () => {
  test("flags interpolated templates and concatenation, with exact file:line:col", () => {
    const src = [
      "export async function a(db: D1Database, id: string) {",
      "  return db.prepare(`SELECT * FROM t WHERE id = ${id}`).all();",
      "}",
      'export const b = (env: Env, n: string) => env.DB.prepare("SELECT * FROM t WHERE n = \'" + n + "\'");',
    ].join("\n");
    const f = findUnboundPrepare("src/q.ts", src);
    expect(f).toHaveLength(2);
    expect(f[0]?.message).toStartWith("src/q.ts:2:21 D1 prepare()");
    expect(f[0]?.fix).toContain(".bind(");
    expect(f[1]?.message).toStartWith("src/q.ts:4:");
  });

  test("allows .bind(), static SQL and UPPER_CASE constants", () => {
    const src = [
      'const TABLE = "notes";',
      'db.prepare("SELECT * FROM t WHERE id = ?").bind(id);',
      "db.prepare(`SELECT * FROM ${TABLE} WHERE id = ?`).bind(id);",
      'db.prepare("SELECT 1 " + "FROM t");',
      // real-world (SGS): placeholders interpolated, values bound
      "const ph = ids.map(() => '?').join(', ');",
      "await db.prepare(`SELECT * FROM j WHERE id IN (${ph})`).bind(...ids).all();",
      "stmt.prepare();",
    ].join("\n");
    expect(findUnboundPrepare("src/ok.ts", src)).toEqual([]);
  });
});

describe("wrangler vars secrets", () => {
  test("jsonc: flags secret-looking keys with real values, top-level and per env", () => {
    const text = `{
  // comment
  "vars": { "API_KEY": "sk_live_abc123", "PUBLIC_URL": "https://x", "AUTH_TOKEN": "" },
  "env": { "staging": { "vars": { "DB_PASSWORD": "hunter2", "STRIPE_SECRET": "changeme" } } }
}`;
    const f = findWranglerSecrets("wrangler.jsonc", text);
    expect(f).toHaveLength(2);
    expect(f[0]?.message).toStartWith("wrangler.jsonc:3:1 vars.API_KEY");
    expect(f[0]?.fix).toContain("wrangler secret put");
    expect(f[1]?.message).toContain("vars.DB_PASSWORD");
    expect(f.map((x) => x.message).join()).not.toContain("PUBLIC_URL");
  });

  test("a var name with regex characters does not crash", () => {
    const f = findWranglerSecrets("wrangler.jsonc", '{ "vars": { "X(_TOKEN": "real" } }');
    expect(f).toHaveLength(1);
  });

  test("toml: only inside [vars] / [env.x.vars]", () => {
    const text = [
      'name = "w"',
      'api_token = "not-in-vars"',
      "[vars]",
      'GITHUB_TOKEN = "ghp_realvalue"',
      'MODE = "prod"',
      "[env.prod.vars]",
      'SESSION_SECRET = "abc"',
      "[[d1_databases]]",
      'binding = "DB"',
    ].join("\n");
    const f = findWranglerSecrets("wrangler.toml", text);
    expect(f.map((l) => l.message.split(" ")[0])).toEqual([
      "wrangler.toml:4:1",
      "wrangler.toml:7:1",
    ]);
  });
});

describe("isolate state and fetch SSRF", () => {
  test("flags module-level session-like let", () => {
    const f = findModuleMutableState(
      "src/w.ts",
      "let currentUser: string | null = null;\nexport default { fetch() { return new Response(currentUser); } };\n",
    );
    expect(f).toHaveLength(1);
    expect(f[0]?.message).toContain("currentUser");
    expect(f[0]?.fix).toContain("request handler");
  });

  test("flags fetch(request.url)", () => {
    const f = findUserControlledFetch(
      "src/p.ts",
      "export default { fetch(request: Request) { return fetch(request.url); } };\n",
    );
    expect(f).toHaveLength(1);
    expect(f[0]?.message).toContain("SSRF");
  });
});

describe("repo scan", () => {
  test("tracked .dev.vars and missing lockfile are flagged; .example is fine", () => {
    const root = mkRepo({
      "package.json": "{}\n",
      ".dev.vars": "SECRET=1\n",
      ".dev.vars.example": "SECRET=\n",
      "workers/crm/.dev.vars.staging": "X=1\n",
    });
    const { hard } = runSecurityScan(root, DEFAULT_CONFIG);
    expect(hard.filter((f) => f.message.includes(".dev.vars file is tracked"))).toHaveLength(2);
    expect(hard.map((f) => f.message).join()).not.toContain(".dev.vars.example");
    expect(hard.some((f) => f.message.includes("no committed lockfile"))).toBe(true);
  });

  test("clean repo: no findings", () => {
    const root = mkRepo({
      "package.json": "{}\n",
      "package-lock.json": "{}\n",
      "src/q.ts":
        'export const q = (db: D1Database, id: string) => db.prepare("SELECT ?").bind(id);\n',
    });
    const r = runSecurityScan(root, DEFAULT_CONFIG);
    expect(r.hard).toEqual([]);
    expect(r.soft).toEqual([]);
  });

  test("default error mode blocks; warn shows !; false is off", () => {
    const root = mkRepo({ "package.json": "{}\n" });
    const blocking = securityStep(root, DEFAULT_CONFIG);
    expect(blocking).toMatchObject({ ok: false });
    expect(blocking.fixes?.length).toBeGreaterThan(0);

    const warn = securityStep(root, { ...DEFAULT_CONFIG, security: "warn" });
    expect(warn).toMatchObject({ ok: true, warn: true });
    let err = "";
    let out = "";
    const plan = {
      generatedAt: "",
      baseline: { sha: "0000000", source: "last-green" as const },
      mode: "full" as const,
      fullSweep: [],
      affected: [],
      deleted: [],
      cone: [],
      runtimeEdges: [],
      tests: { bun: [], worker: [] },
      allTests: { bun: [], worker: [] },
      lintFiles: [],
    };
    emit({ command: "ship", plan, results: [warn], ms: 5, all: true }, "compact", {
      out: (s) => {
        out += s;
      },
      err: (s) => {
        err += s;
      },
    });
    expect(out).toContain("flaregate ship ✓");
    expect(out).toContain("security !");
    expect(err).toContain("── security ! ──");
    expect(err).toContain("no committed lockfile");
    expect(err).toContain("→ fix:");

    expect(securityStep(root, { ...DEFAULT_CONFIG, security: false }).skipped).toBe(true);
  });

  test("heuristic D1 findings warn under default error mode without blocking", () => {
    const root = mkRepo({
      "package.json": "{}\n",
      "package-lock.json": "{}\n",
      "src/q.ts": "export const q = (db: D1Database, id: string) => db.prepare(`SELECT ${id}`);\n",
    });
    const step = securityStep(root, DEFAULT_CONFIG);
    expect(step).toMatchObject({ ok: true, warn: true });
    expect(step.output).toContain("D1 prepare()");
  });
});

describe("node: import without nodejs_compat", () => {
  const worker = (flags: string): Record<string, string> => ({
    "package.json": "{}\n",
    "bun.lock": "",
    "wrangler.jsonc": `{ "name": "w", "main": "src/index.ts"${flags} }\n`,
    "src/index.ts":
      'import { helper } from "./util";\nexport default { fetch: () => new Response(helper()) };\n',
    "src/util.ts":
      'import { Buffer } from "node:buffer";\nexport const helper = () => Buffer.from("x").toString();\n',
  });

  test("warns (soft) when the flag is missing and main reaches a node: import", () => {
    const { soft, hard } = runSecurityScan(mkRepo(worker("")), DEFAULT_CONFIG);
    expect(hard).toHaveLength(0);
    const f = soft.find((s) => s.message.includes("nodejs_compat"));
    expect(f?.message).toContain("src/util.ts:1:1");
    expect(f?.fix).toContain("compatibility_flags");
  });

  test("silent with nodejs_compat or nodejs_compat_v2", () => {
    for (const flag of ["nodejs_compat", "nodejs_compat_v2"]) {
      const root = mkRepo(worker(`, "compatibility_flags": ["${flag}"]`));
      expect(
        runSecurityScan(root, DEFAULT_CONFIG).soft.some((s) => s.message.includes("nodejs_compat")),
      ).toBe(false);
    }
  });

  test("a node: import outside the Worker's import graph is not flagged (tooling code)", () => {
    const files = worker("");
    files["src/util.ts"] = "export const helper = () => 'x';\n";
    files["scripts/tool.ts"] = 'import { readFileSync } from "node:fs";\nreadFileSync("x");\n';
    const { soft } = runSecurityScan(mkRepo(files), DEFAULT_CONFIG);
    expect(soft.some((s) => s.message.includes("nodejs_compat"))).toBe(false);
  });

  test("toml configs work too", () => {
    const files = worker("");
    delete files["wrangler.jsonc"];
    files["wrangler.toml"] = 'name = "w"\nmain = "src/index.ts"\n';
    const { soft } = runSecurityScan(mkRepo(files), DEFAULT_CONFIG);
    expect(soft.some((s) => s.message.includes("wrangler.toml has no"))).toBe(true);
  });
});
