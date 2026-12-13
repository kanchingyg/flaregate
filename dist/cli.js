#!/usr/bin/env node

// src/cli.ts
import { readFileSync as readFileSync11 } from "node:fs";

// src/config.ts
import { existsSync as existsSync2, readFileSync as readFileSync2 } from "node:fs";
import { join as join2 } from "node:path";

// src/util.ts
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
var toPosix = (p) => p.replaceAll("\\", "/");
function sh(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (r.status !== 0) {
    throw new Error(`${cmd} ${args.join(" ")} failed: ${r.stderr || r.error?.message}`);
  }
  return r.stdout;
}
function trySh(cmd, args, cwd) {
  try {
    return sh(cmd, args, cwd);
  } catch {
    return null;
  }
}
function run(name, cmd, args, opts) {
  const start = performance.now();
  return new Promise((resolve) => {
    let output = "";
    const child = spawn(cmd, args, {
      ...opts,
      env: { ...process.env, FORCE_COLOR: "0", ...opts.env }
    });
    child.stdout?.on("data", (d) => {
      output += d;
    });
    child.stderr?.on("data", (d) => {
      output += d;
    });
    child.on("error", (e) => {
      output += String(e);
      const missing = e.code === "ENOENT";
      resolve({
        name,
        ok: false,
        ...missing ? { missing } : {},
        ms: performance.now() - start,
        output
      });
    });
    child.on("close", (code) => {
      resolve({ name, ok: code === 0, ms: performance.now() - start, output });
    });
  });
}
var skipped = (name, why) => ({
  name,
  ok: true,
  skipped: true,
  ms: 0,
  output: why
});
function resolveBin(repoRoot, pkg, bin) {
  const req = createRequire(join(repoRoot, "package.json"));
  let pkgJsonPath;
  try {
    pkgJsonPath = req.resolve(`${pkg}/package.json`);
  } catch {
    const direct = join(repoRoot, "node_modules", pkg, "package.json");
    if (!existsSync(direct))
      return null;
    pkgJsonPath = direct;
  }
  const meta = JSON.parse(readFileSync(pkgJsonPath, "utf8"));
  const rel = typeof meta.bin === "string" ? meta.bin : meta.bin?.[bin ?? pkg.split("/").pop() ?? pkg];
  return rel ? join(dirname(pkgJsonPath), rel) : null;
}
function fmtMs(ms) {
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
}
function parseJsonc(text) {
  let out = "";
  let inStr = false;
  for (let i = 0;i < text.length; i++) {
    const c = text[i];
    const n = text[i + 1];
    if (inStr) {
      out += c;
      if (c === "\\") {
        out += n ?? "";
        i++;
      } else if (c === '"')
        inStr = false;
      continue;
    }
    if (c === ",") {
      let j = i + 1;
      for (;; ) {
        while (j < text.length && /\s/.test(text[j]))
          j++;
        if (text.startsWith("//", j))
          while (j < text.length && text[j] !== `
`)
            j++;
        else if (text.startsWith("/*", j)) {
          const e = text.indexOf("*/", j + 2);
          j = e === -1 ? text.length : e + 2;
        } else
          break;
      }
      if (text[j] === "}" || text[j] === "]")
        continue;
      out += c;
    } else if (c === '"') {
      inStr = true;
      out += c;
    } else if (c === "/" && n === "/") {
      while (i < text.length && text[i] !== `
`)
        i++;
      out += `
`;
    } else if (c === "/" && n === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/"))
        i++;
      i++;
    } else
      out += c;
  }
  return JSON.parse(out);
}
function globToRegExp(glob) {
  let re = "";
  for (let i = 0;i < glob.length; i++) {
    const c = glob[i];
    if (c === "*") {
      if (glob[i + 1] === "*") {
        re += glob[i + 2] === "/" ? "(?:.*/)?" : ".*";
        i += glob[i + 2] === "/" ? 2 : 1;
      } else
        re += "[^/]*";
    } else if (c === "?")
      re += "[^/]";
    else if (c === "{") {
      const end = glob.indexOf("}", i);
      re += `(?:${glob.slice(i + 1, end).split(",").map((s) => s.replace(/[.+^$()|[\]\\]/g, "\\$&")).join("|")})`;
      i = end;
    } else
      re += c.replace(/[.+^$()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}
var matchesAny = (path, globs) => globs.some((g) => g.test(path));

// src/config.ts
var DEFAULT_CONFIG = {
  sources: ["**/*.{ts,tsx,mts,cts,js,mjs,jsx}"],
  tests: ["**/*.{test,spec}.{ts,tsx,mts,js,mjs}"],
  workerTests: ["**/*.worker.{test,spec}.{ts,tsx,mts,js,mjs}"],
  fullSweep: [
    "**/wrangler.{json,jsonc,toml}",
    "**/worker-configuration.d.ts",
    "**/tsconfig*.json",
    "**/package.json",
    "**/{package-lock.json,bun.lock,bun.lockb,pnpm-lock.yaml,yarn.lock}",
    "**/.dev.vars*",
    "**/vitest.config.*",
    "**/bunfig.toml"
  ],
  migrations: ["migrations/**/*.sql", "**/migrations/**/*.sql"],
  fullSweepThreshold: 200,
  security: "warn",
  lint: "auto",
  testRunner: "auto"
};
var PLAN_PATH = ".cache/affected/plan.json";
function loadConfig(repoRoot) {
  let user = {};
  const file = join2(repoRoot, "flaregate.config.json");
  if (existsSync2(file))
    user = parseJsonc(readFileSync2(file, "utf8"));
  else {
    const pkgPath = join2(repoRoot, "package.json");
    if (existsSync2(pkgPath)) {
      const pkg = JSON.parse(readFileSync2(pkgPath, "utf8"));
      user = pkg.flaregate ?? {};
    }
  }
  const extend = (k) => [
    ...new Set([...DEFAULT_CONFIG[k], ...user[k] ?? []])
  ];
  return {
    ...DEFAULT_CONFIG,
    ...user,
    fullSweep: extend("fullSweep"),
    migrations: extend("migrations"),
    workerTests: extend("workerTests")
  };
}

// src/plan.ts
import { existsSync as existsSync6, mkdirSync as mkdirSync2, readFileSync as readFileSync6, writeFileSync as writeFileSync2 } from "node:fs";
import { join as join6, posix as posix3 } from "node:path";

// src/git.ts
import { existsSync as existsSync3, mkdirSync, readFileSync as readFileSync3, writeFileSync } from "node:fs";
import { dirname as dirname2, isAbsolute, join as join3, resolve } from "node:path";
var EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
function repoRoot(cwd) {
  return resolve(sh("git", ["rev-parse", "--show-toplevel"], cwd).trim());
}
function gitDir(root) {
  const d = sh("git", ["rev-parse", "--git-dir"], root).trim();
  return isAbsolute(d) ? d : join3(root, d);
}
var greenFile = (root) => join3(gitDir(root), "flaregate", "last-green");
function readLastGreen(root) {
  const f = greenFile(root);
  if (!existsSync3(f))
    return null;
  const sha = readFileSync3(f, "utf8").trim();
  if (trySh("git", ["merge-base", "--is-ancestor", sha, "HEAD"], root) === null)
    return null;
  return sha;
}
function writeLastGreen(root, sha) {
  const f = greenFile(root);
  mkdirSync(dirname2(f), { recursive: true });
  writeFileSync(f, `${sha}
`);
}
function headSha(root) {
  return trySh("git", ["rev-parse", "HEAD"], root)?.trim() ?? null;
}
function resolveBaseline(root, explicit) {
  if (explicit)
    return { sha: sh("git", ["rev-parse", explicit], root).trim(), source: "explicit" };
  const green = readLastGreen(root);
  if (green)
    return { sha: green, source: "last-green" };
  for (const ref of ["origin/HEAD", "origin/main", "origin/master"]) {
    const mb = trySh("git", ["merge-base", "HEAD", ref], root)?.trim();
    if (mb && mb !== headSha(root))
      return { sha: mb, source: "merge-base" };
  }
  if (process.env.CI || process.env.WORKERS_CI)
    return { sha: EMPTY_TREE, source: "empty" };
  const prev = trySh("git", ["rev-parse", "HEAD~1"], root)?.trim();
  if (prev)
    return { sha: prev, source: "head~1" };
  return { sha: EMPTY_TREE, source: "empty" };
}
function changedFiles(root, base) {
  const out = [];
  const raw = sh("git", ["diff", "--name-status", "-z", "-M", base], root).split("\x00");
  for (let i = 0;i < raw.length - 1; ) {
    const status = raw[i++];
    const code = status[0];
    if (code === "R" || code === "C") {
      const from = toPosix(raw[i++]);
      const to = toPosix(raw[i++]);
      out.push({ path: to, kind: code === "R" ? "R" : "A", ...code === "R" ? { from } : {} });
    } else {
      const path = toPosix(raw[i++]);
      out.push({ path, kind: code === "D" ? "D" : code === "A" ? "A" : "M" });
    }
  }
  const untracked = sh("git", ["ls-files", "--others", "--exclude-standard", "-z"], root);
  for (const p of untracked.split("\x00").filter(Boolean))
    out.push({ path: toPosix(p), kind: "U" });
  return out;
}
function listFiles(root) {
  const tracked = sh("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], root);
  return [...new Set(tracked.split("\x00").filter(Boolean).map(toPosix))].filter((p) => existsSync3(join3(root, p)));
}
function isClean(root) {
  return sh("git", ["status", "--porcelain", "--", ".", ":(exclude).cache"], root).trim() === "";
}
function markGreenIfClean(root) {
  const head = headSha(root);
  if (!head || !isClean(root))
    return false;
  writeLastGreen(root, head);
  return true;
}

// src/graph.ts
import { existsSync as existsSync4, readFileSync as readFileSync4, realpathSync } from "node:fs";
import { dirname as dirname3, join as join4, posix, relative } from "node:path";
import { parseSync } from "oxc-parser";
import { ResolverFactory } from "oxc-resolver";
var EMPTY_INFO = () => ({
  imports: [],
  usesCloudflareRuntime: false,
  usesWorkerEntry: false,
  unresolved: [],
  isModule: false,
  dynamicGlobs: [],
  dynamicOpaque: false
});
function makeParseCtx(root) {
  const real = realpathSync.native(root);
  const tsconfig = join4(real, "tsconfig.json");
  const resolver = new ResolverFactory({
    ...existsSync4(tsconfig) ? { tsconfig: { configFile: tsconfig, references: "auto" } } : {},
    extensions: [".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".jsx", ".d.ts", ".json"],
    extensionAlias: { ".js": [".ts", ".tsx", ".js"], ".mjs": [".mts", ".mjs"] },
    conditionNames: ["workerd", "worker", "import", "module", "default"]
  });
  return { root: real, resolver };
}
function lineOf(text, offset) {
  let line = 1;
  const end = Math.min(offset, text.length);
  for (let i = 0;i < end; i++)
    if (text.charCodeAt(i) === 10)
      line++;
  return line;
}
var REQUIRE_RE = /require\(\s*['"]([^'"]+)['"]\s*\)/g;
var WORKER_ENTRY_RES = [
  /import\s*\{[^}]*\bSELF\b[^}]*\}\s*from\s*['"]cloudflare:test['"]/,
  /import\s*\{[^}]*\bexports\b[^}]*\}\s*from\s*['"]cloudflare:workers['"]/
];
var isBareRuntime = (s) => s.startsWith("cloudflare:");
var isLocalLike = (s) => s.startsWith(".") || s.startsWith("/") || s.startsWith("@/") || s.startsWith("~") || s.startsWith("#");
function toRepoRel(ctx, abs) {
  const rel = toPosix(relative(ctx.root, abs));
  if (rel.startsWith("..") || /^[a-zA-Z]:/.test(rel) || rel.startsWith("/"))
    return null;
  if (rel.split("/").includes("node_modules"))
    return null;
  return rel;
}
function parseModule(ctx, file, text) {
  const info = EMPTY_INFO();
  const dir = join4(ctx.root, dirname3(file));
  const importMap = new Set;
  const resolve = (spec) => {
    if (isBareRuntime(spec)) {
      info.usesCloudflareRuntime = true;
      return null;
    }
    let res;
    try {
      res = ctx.resolver.sync(dir, spec);
    } catch (e) {
      res = { error: String(e) };
    }
    if (!res.path) {
      if (isLocalLike(spec))
        info.unresolved.push(spec);
      return null;
    }
    return toRepoRel(ctx, res.path);
  };
  const addImport = (target) => {
    importMap.add(target);
  };
  let result;
  try {
    result = parseSync(file, text);
  } catch (e) {
    console.warn(`flaregate: failed to parse ${file}: ${e instanceof Error ? e.message : e}`);
    return info;
  }
  if (result.errors.some((e) => String(e.severity) === "Error") && result.module.staticImports.length === 0) {
    console.warn(`flaregate: parse errors in ${file}; edges may be incomplete`);
  }
  const mod = result.module;
  info.isModule = mod.hasModuleSyntax;
  for (const imp of mod.staticImports) {
    const spec = imp.moduleRequest.value;
    const target = resolve(spec);
    if (target)
      addImport(target);
  }
  for (const st of mod.staticExports) {
    for (const en of st.entries) {
      const from = en.moduleRequest ? resolve(en.moduleRequest.value) : null;
      if (from)
        addImport(from);
    }
  }
  for (const d of mod.dynamicImports) {
    const raw = text.slice(d.moduleRequest.start, d.moduleRequest.end).trim();
    const m = /^(['"`])([^'"`$]*)\1$/.exec(raw);
    if (m) {
      const target = m[2] ? resolve(m[2]) : null;
      if (target)
        addImport(target);
      continue;
    }
    dynamicTarget(info, file, raw);
  }
  for (const m of text.matchAll(REQUIRE_RE)) {
    const spec = m[1];
    if (!spec)
      continue;
    const target = resolve(spec);
    if (target)
      addImport(target);
  }
  if (WORKER_ENTRY_RES.some((re) => re.test(text)))
    info.usesWorkerEntry = true;
  if (/['"]cloudflare:(?:test|workers)['"]/.test(text))
    info.usesCloudflareRuntime = true;
  for (const target of importMap) {
    if (target !== file)
      info.imports.push({ target });
  }
  return info;
}
function dynamicTarget(info, file, raw) {
  const prefix = /^`([^`]*?)\$\{/.exec(raw)?.[1] ?? "";
  const suffix = /\}([^`}]*)`$/.exec(raw)?.[1] ?? "";
  if (prefix && !prefix.startsWith(".") && !prefix.startsWith("/") && /^[\w@-]/.test(prefix)) {
    return;
  }
  const slash = prefix.lastIndexOf("/");
  if (prefix.startsWith(".") && slash >= 0) {
    const dir = posix.normalize(posix.join(posix.dirname(file), prefix.slice(0, slash)));
    info.dynamicGlobs.push({ dir, prefix: prefix.slice(slash + 1), suffix });
  } else
    info.dynamicOpaque = true;
}
function sourceFiles(root, config, all = listFiles(root)) {
  const globs = config.sources.map(globToRegExp);
  return all.filter((p) => {
    const parts = p.split("/");
    if (parts.some((s) => s === "node_modules" || s.startsWith(".") && s !== "." && s !== "..")) {
      return false;
    }
    return matchesAny(p, globs);
  });
}
function buildGraph(root, config) {
  const ctx = makeParseCtx(root);
  const allFiles = listFiles(root);
  const files = new Set(sourceFiles(root, config, allFiles));
  const forward = new Map;
  const reverse = new Map;
  const modules = new Map;
  for (const f of files) {
    forward.set(f, new Set);
    reverse.set(f, new Set);
  }
  for (const f of files) {
    let text = "";
    try {
      text = readFileSync4(join4(root, f), "utf8");
    } catch {}
    const info = text ? parseModule(ctx, f, text) : EMPTY_INFO();
    modules.set(f, info);
    const link = (target) => {
      if (target === f)
        return;
      forward.get(f)?.add(target);
      const rev = reverse.get(target) ?? new Set;
      reverse.set(target, rev);
      rev.add(f);
    };
    for (const imp of info.imports)
      link(imp.target);
    for (const g of info.dynamicGlobs) {
      for (const t of allFiles) {
        const name = posix.basename(t);
        if (posix.dirname(t) === g.dir && name.startsWith(g.prefix) && name.endsWith(g.suffix)) {
          link(t);
        }
      }
    }
  }
  return { graph: { root, files, forward, reverse, modules }, ctx };
}
function closure(start, edges) {
  const seen = new Set;
  const stack = [...start];
  while (stack.length) {
    const cur = stack.pop();
    if (seen.has(cur))
      continue;
    seen.add(cur);
    for (const n of edges.get(cur) ?? [])
      if (!seen.has(n))
        stack.push(n);
  }
  return seen;
}

// src/workspace.ts
import { spawnSync as spawnSync2 } from "node:child_process";
import { existsSync as existsSync5, readdirSync, readFileSync as readFileSync5 } from "node:fs";
import { join as join5, posix as posix2, relative as relative2 } from "node:path";
function readPkg(dir) {
  try {
    return JSON.parse(readFileSync5(join5(dir, "package.json"), "utf8"));
  } catch {
    return {};
  }
}
function workspaceDirs(root) {
  const pkg = readPkg(root);
  let globs = Array.isArray(pkg.workspaces) ? pkg.workspaces : pkg.workspaces?.packages ?? [];
  const pnpm = join5(root, "pnpm-workspace.yaml");
  if (globs.length === 0 && existsSync5(pnpm)) {
    globs = [...readFileSync5(pnpm, "utf8").matchAll(/^\s*-\s*['"]?([^'"\n#]+?)['"]?\s*$/gm)].map((m) => m[1]);
  }
  const out = new Set;
  for (const g of globs) {
    if (g.startsWith("!"))
      continue;
    const clean = g.replace(/^\.\//, "").replace(/\/$/, "");
    const m = /^(.*?)\/\*\*?$/.exec(clean);
    const dirs = m ? (() => {
      try {
        return readdirSync(join5(root, m[1]), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => posix2.join(m[1], d.name));
      } catch {
        return [];
      }
    })() : [clean];
    for (const d of dirs)
      if (existsSync5(join5(root, d, "package.json")))
        out.add(d);
  }
  return [...out].sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
}
function owningWorkspace(dirs, file) {
  let best = null;
  for (const d of dirs)
    if (file.startsWith(`${d}/`) && (!best || d.length > best.length))
      best = d;
  return best;
}
var ESLINT_CONFIGS = [
  "eslint.config.js",
  "eslint.config.mjs",
  "eslint.config.cjs",
  "eslint.config.ts",
  "eslint.config.mts",
  "eslint.config.cts",
  ".eslintrc",
  ".eslintrc.js",
  ".eslintrc.cjs",
  ".eslintrc.json",
  ".eslintrc.yml",
  ".eslintrc.yaml"
];
function hasEslintConfig(root) {
  return ESLINT_CONFIGS.some((f) => existsSync5(join5(root, f)));
}
function detectLinter(root, config) {
  if (config.lint !== "auto")
    return config.lint;
  return hasEslintConfig(root) ? "eslint" : "biome";
}
function detectTestRunner(root, config) {
  if (config.testRunner !== "auto")
    return config.testRunner;
  const scripts = Object.entries(readPkg(root).scripts ?? {}).filter(([k]) => /^test/.test(k));
  const cmds = scripts.map(([, v]) => v).filter((c) => c !== "vitest run .worker.");
  if (cmds.some((c) => /\bbun\s+test\b/.test(c)))
    return "split";
  return cmds.some((c) => /\bvitest\b/.test(c)) ? "vitest" : "split";
}
function vitestList(root) {
  const bin = resolveBin(root, "vitest", "vitest");
  if (!bin)
    return null;
  const r = spawnSync2("node", [bin, "list", "--filesOnly", "--json"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, FORCE_COLOR: "0" }
  });
  const start = r.stdout?.indexOf("[") ?? -1;
  if (r.status !== 0 || start < 0)
    return null;
  try {
    const rows = JSON.parse(r.stdout.slice(start));
    const out = new Map;
    for (const row of rows)
      out.set(toPosix(relative2(root, row.file)), row.projectName ?? "");
    return out;
  } catch {
    return null;
  }
}

// src/plan.ts
var BIOME_EXT = /\.(?:[cm]?[jt]sx?|json|jsonc|css|graphql|html|vue|svelte|astro)$/;
var STRIP_EXT = /\.(?:d\.ts|[cm]?[jt]sx?|json)$/;
var stripExt = (p) => p.replace(STRIP_EXT, "");
var cmp = (a, b) => a < b ? -1 : a > b ? 1 : 0;
var sorted = (s) => [...s].sort(cmp);
var WRANGLER_NAMES = ["wrangler.jsonc", "wrangler.json", "wrangler.toml"];
function readWrangler(root, rel) {
  const text = readFileSync6(join6(root, rel), "utf8");
  const dir = posix3.dirname(rel);
  const at = (m) => posix3.normalize(posix3.join(dir, m));
  if (rel.endsWith(".toml")) {
    const main = /^\s*main\s*=\s*["']([^"']+)["']/m.exec(text)?.[1];
    const bindings = [...text.matchAll(/^\s*binding\s*=\s*["']([^"']+)["']/gm)].map((m) => m[1]);
    return { ...main ? { main: at(main) } : {}, bindings };
  }
  try {
    const cfg = parseJsonc(text);
    return {
      ...cfg.main ? { main: at(cfg.main) } : {},
      bindings: (cfg.d1_databases ?? []).map((d) => d.binding).filter((b) => !!b)
    };
  } catch {
    return { bindings: [] };
  }
}
function dryRunConfigs(root, config) {
  if (config.dryRun === false)
    return { run: [], skipped: [] };
  if (config.dryRun)
    return { run: config.dryRun.filter((f) => existsSync6(join6(root, f))), skipped: [] };
  const run = [];
  const skipped = [];
  for (const f of wranglerConfigs(root, config)) {
    let assets;
    try {
      if (!f.endsWith(".toml"))
        assets = parseJsonc(readFileSync6(join6(root, f), "utf8")).assets;
    } catch {}
    if (assets && (!assets.directory || !existsSync6(join6(root, posix3.dirname(f), assets.directory))))
      skipped.push(`${f} (assets not built)`);
    else
      run.push(f);
  }
  return { run, skipped };
}
function wranglerConfigs(root, config) {
  if (config.wranglerConfigs)
    return config.wranglerConfigs.filter((f) => existsSync6(join6(root, f)));
  const names = new Set(WRANGLER_NAMES);
  return listFiles(root).filter((f) => names.has(posix3.basename(f)) && !f.split("/").includes("node_modules")).sort((a, b) => a.split("/").length - b.split("/").length || cmp(a, b));
}
function findDeletedImporters(root, base, graph, deleted) {
  const out = new Set;
  const cands = new Set;
  const stems = new Set;
  for (const d of deleted) {
    const noExt = stripExt(d);
    cands.add(noExt);
    if (posix3.basename(noExt) === "index")
      cands.add(posix3.dirname(noExt));
    let stem = posix3.basename(noExt);
    if (stem === "index")
      stem = posix3.basename(posix3.dirname(noExt));
    if (stem && stem !== ".")
      stems.add(stem);
  }
  for (const [f, info] of graph.modules) {
    for (const spec of info.unresolved) {
      if (!spec.startsWith("."))
        continue;
      const t = posix3.normalize(posix3.join(posix3.dirname(f), spec));
      if (cands.has(t) || cands.has(stripExt(t)))
        out.add(f);
    }
  }
  if (stems.size === 0)
    return out;
  const args = ["grep", "-l", "-F"];
  for (const s of stems)
    args.push("-e", s);
  const grep = trySh("git", [...args, base, "--", "."], root);
  if (!grep)
    return out;
  const del = new Set(deleted);
  for (const line of grep.split(`
`)) {
    if (!line)
      continue;
    const path = line.slice(base.length + 1);
    if (!del.has(path) && graph.files.has(path))
      out.add(path);
  }
  return out;
}
var INERT_PKG_KEYS = [
  "scripts",
  "description",
  "keywords",
  "author",
  "contributors",
  "license",
  "repository",
  "homepage",
  "bugs",
  "funding",
  "version"
];
var canon = (v) => JSON.stringify(v, (_k, x) => x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => cmp(a, b))) : x);
function onlyInertPkgChange(root, base, path) {
  const before = trySh("git", ["show", `${base}:${path}`], root);
  if (before === null)
    return false;
  try {
    const a = JSON.parse(before);
    const b = JSON.parse(readFileSync6(join6(root, path), "utf8"));
    for (const k of INERT_PKG_KEYS) {
      delete a[k];
      delete b[k];
    }
    return canon(a) === canon(b);
  } catch {
    return false;
  }
}
var testStem = (p) => posix3.basename(p).replace(/\.(?:test|spec)\.[^.]+$/, "").replace(/\.worker$/, "");
var srcStem = (p) => posix3.basename(p).replace(/\.[^.]+$/, "");
var inTestDir = (p) => p.split("/").some((s) => /^(?:tests?|__tests__)$/.test(s));
function buildPlan(opts) {
  const { root, config } = opts;
  const baseline = resolveBaseline(root, opts.base);
  const base = baseline.sha;
  const ignore = (p) => p.startsWith(".cache/") || p.split("/").includes("node_modules");
  const changes = changedFiles(root, base).filter((c) => !ignore(c.path));
  const affected = new Set;
  const deletedSet = new Set;
  for (const c of changes) {
    if (c.kind === "D")
      deletedSet.add(c.path);
    else {
      affected.add(c.path);
      if (c.kind === "R" && c.from)
        deletedSet.add(c.from);
    }
  }
  const { graph, ctx } = buildGraph(root, config);
  const fullGlobs = config.fullSweep.map(globToRegExp);
  const fullSweep = [];
  for (const p of affected) {
    if (!matchesAny(p, fullGlobs))
      continue;
    if (posix3.basename(p) === "package.json" && onlyInertPkgChange(root, base, p))
      continue;
    fullSweep.push(`changed ${p}`);
  }
  for (const p of deletedSet)
    if (matchesAny(p, fullGlobs))
      fullSweep.push(`deleted ${p}`);
  for (const p of affected) {
    if (!p.endsWith(".d.ts") || !existsSync6(join6(root, p)))
      continue;
    const info = graph.modules.get(p) ?? parseModule(ctx, p, readFileSync6(join6(root, p), "utf8"));
    if (!info.isModule && info.imports.length === 0) {
      fullSweep.push(`ambient declaration ${p}`);
    }
  }
  const deleted = sorted(deletedSet);
  const deletedImporters = findDeletedImporters(root, base, graph, deleted);
  const seeds = [...affected].filter((p) => graph.reverse.has(p));
  if (affected.size > 0) {
    for (const [f, info] of graph.modules)
      if (info.dynamicOpaque)
        seeds.push(f);
  }
  for (const f of deletedImporters)
    seeds.push(f);
  const cone = closure(seeds, graph.reverse);
  const testGlobs = config.tests.map(globToRegExp);
  const workerGlobs = config.workerTests.map(globToRegExp);
  const allTestFiles = sorted([...graph.files].filter((f) => matchesAny(f, testGlobs)));
  const fwd = new Map;
  const fwdClosure = (t) => {
    const c = fwd.get(t) ?? closure([t], graph.forward);
    fwd.set(t, c);
    return c;
  };
  const anyMod = (t, pred) => [...fwdClosure(t)].some((f) => {
    const m = graph.modules.get(f);
    return m ? pred(m) : false;
  });
  const isWorker = (t) => matchesAny(t, workerGlobs) || anyMod(t, (m) => m.usesCloudflareRuntime);
  const workerAll = allTestFiles.filter(isWorker);
  const bunAll = allTestFiles.filter((t) => !isWorker(t));
  const workerSet = new Set(workerAll);
  const infected = new Set;
  for (const f of cone)
    if (matchesAny(f, testGlobs))
      infected.add(f);
  const byStem = new Map;
  for (const t of allTestFiles) {
    const k = testStem(t);
    byStem.set(k, [...byStem.get(k) ?? [], t]);
  }
  for (const a of affected) {
    if (matchesAny(a, testGlobs))
      continue;
    for (const t of byStem.get(srcStem(a)) ?? []) {
      if (posix3.dirname(t) === posix3.dirname(a) || inTestDir(t))
        infected.add(t);
    }
  }
  const runtimeEdges = [];
  const migGlobs = config.migrations.map(globToRegExp);
  const workers = wranglerConfigs(root, config).map((f) => readWrangler(root, f));
  const bindings = [...new Set(workers.flatMap((w) => w.bindings))];
  const touchedPaths = [...affected, ...deleted];
  if (touchedPaths.some((p) => matchesAny(p, migGlobs))) {
    let cands = workerAll.filter((t) => anyMod(t, (m) => m.usesCloudflareRuntime));
    if (bindings.length) {
      const mentions = new Map;
      const mentionsBinding = (f) => {
        let hit = mentions.get(f);
        if (hit === undefined) {
          try {
            const text = readFileSync6(join6(root, f), "utf8");
            hit = bindings.some((b) => text.includes(b));
          } catch {
            hit = false;
          }
          mentions.set(f, hit);
        }
        return hit;
      };
      const refined = cands.filter((t) => [...fwdClosure(t)].some(mentionsBinding));
      if (refined.length)
        cands = refined;
    }
    if (cands.length) {
      for (const t of cands)
        infected.add(t);
      runtimeEdges.push(`migrations -> ${cands.length} worker test(s)`);
    }
  }
  let entryHit = false;
  for (const w of workers) {
    if (!w.main || entryHit)
      continue;
    const mainRel = w.main;
    const mainFile = [
      mainRel,
      ...[".ts", ".tsx", ".js", ".mjs"].map((e) => stripExt(mainRel) + e)
    ].find((f) => graph.files.has(f));
    if (mainFile) {
      const mainClosure = fwdClosure(mainFile);
      const hit = [...affected].some((p) => mainClosure.has(p)) || deletedImporters.size > 0 && [...deletedImporters].some((p) => mainClosure.has(p));
      if (hit)
        entryHit = true;
    }
  }
  if (entryHit) {
    const entryTests = allTestFiles.filter((t) => anyMod(t, (m) => m.usesWorkerEntry));
    if (entryTests.length) {
      for (const t of entryTests)
        infected.add(t);
      runtimeEdges.push(`worker-entry -> ${entryTests.length} test(s)`);
    }
  }
  const mode = fullSweep.length > 0 || infected.size > config.fullSweepThreshold ? "full" : "infected";
  const chosen = mode === "full" ? new Set(allTestFiles) : infected;
  const lintFiles = sorted([...affected].filter((p) => BIOME_EXT.test(p) && existsSync6(join6(root, p))));
  let tests = {
    bun: bunAll.filter((t) => chosen.has(t)),
    worker: workerAll.filter((t) => chosen.has(t) && workerSet.has(t))
  };
  let allTests = { bun: bunAll, worker: workerAll };
  const runner = detectTestRunner(root, config);
  let projects;
  if (runner === "vitest") {
    const listed = vitestList(root);
    if (listed) {
      projects = Object.fromEntries([...listed].sort(([a], [b]) => cmp(a, b)));
      const all = Object.keys(projects);
      allTests = { bun: [], worker: all };
      tests = { bun: [], worker: mode === "full" ? all : all.filter((t) => infected.has(t)) };
    } else {
      tests = { bun: [], worker: [] };
      allTests = { bun: [], worker: [] };
    }
  }
  const wsDirs = workspaceDirs(root);
  let workspaces;
  if (wsDirs.length) {
    const hit = new Set;
    for (const f of [...affected, ...cone, ...deleted]) {
      const w = owningWorkspace(wsDirs, f);
      if (w)
        hit.add(w);
    }
    workspaces = { all: wsDirs, affected: mode === "full" ? wsDirs : sorted(hit) };
  }
  const plan = {
    generatedAt: new Date().toISOString(),
    baseline,
    mode,
    fullSweep,
    affected: sorted(affected),
    deleted,
    cone: sorted(cone),
    runtimeEdges,
    tests,
    allTests,
    lintFiles,
    runner,
    ...projects ? { projects } : {},
    ...workspaces ? { workspaces } : {}
  };
  if (opts.write !== false) {
    const out = join6(root, PLAN_PATH);
    mkdirSync2(join6(out, ".."), { recursive: true });
    writeFileSync2(out, `${JSON.stringify(plan, null, 2)}
`);
  }
  return plan;
}

// src/report.ts
var mark = (r) => !r ? "–" : r.skipped ? "–" : r.warn ? "!" : r.ok ? "✓" : "✗";
var ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;
var stripAnsi = (s) => s.replace(ANSI, "");
var NOISE = [
  /^\s*$/,
  /^bun test v/i,
  /^\s*RUN\s+v\d/,
  /^\s*(?:✓|√|\(pass\)|PASS\b)/,
  /^\s*\d+ pass(?:ed)?\b/i,
  /^\s*\d+ (?:skip|todo)\b/i,
  /^\s*\d+ expect\(\) calls?/i,
  /^\s*Ran \d+ tests? across/i,
  /^\s*(?:Test Files|Tests|Start at|Duration|Snapshots)\s{2,}/,
  /^\s*Checked \d+ files? in/i,
  /^\s*(?:No fixes applied|Fixed \d+ files?)\.?$/i,
  /^\s*[⎯─━=\-–_*·.]{6,}\s*$/,
  /^\s*at .*node_modules[\\/]/,
  /^\s*at (?:node:|processTicksAndRejections|async Promise\.all)/,
  /^\s*⛅️ wrangler /,
  /^\s*(?:\(node:\d+\) )?ExperimentalWarning:/,
  /^\s*\(Use `node --trace-warnings/,
  /^\s*workerd\/\S*.*\binfo:/i,
  /^\s*\[(?:vpw|mf|wrangler|miniflare):inf(?:o)?\]/i,
  /^\s*(?:Total Upload|Your Worker has access|--dry-run: exiting now)/i,
  /^\s*Binding\s{2,}Resource/,
  /^\s*[a-z0-9_-]+\.test\.[a-z]+:\s*$/i
];
var DIAGNOSTIC = /(?:[\w./\\@-]+\.[a-z]{1,5}[:(]\d+(?:[:,]\d+)?\)?)|\(fail\)|✗|×|\bFAIL\b|\berror\b|\bTS\d{4}\b|AssertionError|Expected|Received/i;
function distill(raw, max = 40) {
  const counts = new Map;
  const order = [];
  for (const rawLine of stripAnsi(raw).replaceAll("\r", "").split(`
`)) {
    const line = rawLine.trimEnd();
    if (NOISE.some((re) => re.test(line)))
      continue;
    const key = line.trim();
    const n = counts.get(key) ?? 0;
    if (n === 0)
      order.push(line);
    counts.set(key, n + 1);
  }
  const collapsed = order.map((l) => {
    const n = counts.get(l.trim()) ?? 1;
    return n > 1 ? `${l} (x${n})` : l;
  });
  const errors = collapsed.filter((l) => DIAGNOSTIC.test(l)).map((l) => l.trim());
  const lines = collapsed.slice(0, max);
  return { lines, errors, omitted: Math.max(0, collapsed.length - max) };
}
function formatFailures(results, mode) {
  const blocks = [];
  for (const r of results) {
    if (r.ok && !r.warn)
      continue;
    if (mode === "verbose") {
      blocks.push(`── ${r.name} ${r.ok ? "!" : "failed"} ──
${r.output.trimEnd()}`);
      continue;
    }
    const d = distill(r.output);
    const body = d.lines.length ? d.lines.join(`
`) : "(no diagnostic output; re-run with --verbose)";
    const tail = d.omitted ? `
... (+${d.omitted} lines, re-run with --verbose)` : "";
    blocks.push(`── ${r.name} ${mark(r)} ──
${body}${tail}`);
  }
  return blocks.join(`

`);
}
function formatPassing(results) {
  return results.filter((r) => r.ok && !r.warn && !r.skipped && r.output.trim()).map((r) => `── ${r.name} ✓ ──
${r.output.trimEnd()}`).join(`

`);
}
function summaryLine(opts) {
  const { command, plan, results, ms } = opts;
  const ok = results.every((r) => r.ok);
  const total = plan.allTests.bun.length + plan.allTests.worker.length;
  const bun = opts.all ? plan.allTests.bun.length : plan.tests.bun.length;
  const worker = opts.all ? plan.allTests.worker.length : plan.tests.worker.length;
  const label = opts.all ? "all" : plan.mode === "full" ? "full" : "infected";
  const ran = results.filter((r) => !r.skipped).length;
  const steps = results.map((r) => `${r.name} ${mark(r)}`).join(" ");
  return `flaregate ${command} ${ok ? "✓" : "✗"} ${label} ${bun + worker}/${total} tests ` + `(bun ${bun} · worker ${worker}) · ${steps} · ran ${ran} skipped ${results.length - ran} · ` + `${fmtMs(ms)} · base ${plan.baseline.source} ${plan.baseline.sha.slice(0, 7)}`;
}
var jsonSteps = (results) => results.map((r) => ({
  name: r.name,
  ok: r.ok,
  skipped: !!r.skipped,
  ms: Math.round(r.ms),
  errors: r.ok && !r.warn ? [] : distill(r.output, Number.POSITIVE_INFINITY).errors
}));
function jsonReport(opts) {
  const { plan, results } = opts;
  const pick = opts.all ? plan.allTests : plan.tests;
  return JSON.stringify({
    command: opts.command,
    ok: results.every((r) => r.ok),
    mode: opts.all ? "all" : plan.mode,
    ms: Math.round(opts.ms),
    baseline: plan.baseline,
    tests: {
      bun: pick.bun.length,
      worker: pick.worker.length,
      total: plan.allTests.bun.length + plan.allTests.worker.length
    },
    fullSweep: plan.fullSweep,
    runtimeEdges: plan.runtimeEdges,
    affected: plan.affected,
    steps: jsonSteps(results)
  }, null, 2);
}
function emit(opts, mode, write = {
  out: (s) => process.stdout.write(`${s}
`),
  err: (s) => process.stderr.write(`${s}
`)
}) {
  if (mode === "json") {
    write.out(jsonReport(opts));
    return;
  }
  if (mode === "verbose") {
    const passing = formatPassing(opts.results);
    if (passing)
      write.out(passing);
  }
  const failures = formatFailures(opts.results, mode);
  if (failures)
    write.err(failures);
  write.out(summaryLine(opts));
}

// src/runner.ts
import { existsSync as existsSync7, readFileSync as readFileSync7, realpathSync as realpathSync2 } from "node:fs";
import { createRequire as createRequire2 } from "node:module";
import { availableParallelism } from "node:os";
import { dirname as dirname4, join as join7, posix as posix4 } from "node:path";
var fail = (name, output) => ({
  name,
  ok: false,
  missing: true,
  ms: 0,
  output
});
var node = "node";
var MAX_ARG_CHARS = 6000;
function chunkArgs(files, max = MAX_ARG_CHARS) {
  const chunks = [];
  let cur = [];
  let len = 0;
  for (const f of files) {
    if (cur.length > 0 && len + f.length + 1 > max) {
      chunks.push(cur);
      cur = [];
      len = 0;
    }
    cur.push(f);
    len += f.length + 1;
  }
  if (cur.length > 0)
    chunks.push(cur);
  return chunks;
}
async function runFiles(name, cmd, args, files, cwd) {
  const results = [];
  for (const chunk of chunkArgs(files))
    results.push(await run(name, cmd, [...args, ...chunk], { cwd }));
  if (results.length === 1)
    return results[0];
  return {
    name,
    ok: results.every((r) => r.ok),
    ms: results.reduce((t, r) => t + r.ms, 0),
    output: results.map((r) => r.output).join(`
`)
  };
}
function biomeCheck(root, files, opts) {
  if (files.length === 0)
    return Promise.resolve(skipped("lint", "no files to lint"));
  const bin = resolveBin(root, "@biomejs/biome", "biome");
  if (!bin)
    return Promise.resolve(fail("lint", "@biomejs/biome is not installed (run: flaregate init)"));
  const args = [bin, "check"];
  if (opts.write)
    args.push("--write");
  args.push("--no-errors-on-unmatched", "--files-ignore-unknown=true", ...files);
  return run("lint", node, args, { cwd: root });
}
function biomeCi(root) {
  const bin = resolveBin(root, "@biomejs/biome", "biome");
  if (!bin)
    return Promise.resolve(fail("lint", "@biomejs/biome is not installed (run: flaregate init)"));
  return run("lint", node, [bin, "ci", "."], { cwd: root });
}
function rootTsProjects(root) {
  const file = join7(root, "tsconfig.json");
  if (!existsSync7(file))
    return [];
  let cfg;
  try {
    cfg = parseJsonc(readFileSync7(file, "utf8"));
  } catch {
    return ["tsconfig.json"];
  }
  const empty = Array.isArray(cfg.files) && cfg.files.length === 0 && !cfg.include || Array.isArray(cfg.include) && cfg.include.length === 0 && !cfg.files?.length;
  if (!empty || !cfg.references?.length)
    return ["tsconfig.json"];
  const out = [];
  for (const r of cfg.references) {
    if (!r.path)
      continue;
    const rel = posix4.normalize(toPosix(r.path).replace(/^\.\//, ""));
    out.push(rel.endsWith(".json") ? rel : posix4.join(rel, "tsconfig.json"));
  }
  return out.filter((p) => existsSync7(join7(root, p)));
}
function typecheck(root) {
  if (!existsSync7(join7(root, "tsconfig.json"))) {
    return Promise.resolve(skipped("tsc", "no tsconfig.json"));
  }
  return tscProjects(root, rootTsProjects(root));
}
function bunTests(root, files, allBunFiles) {
  const list = files === "all" ? allBunFiles : files;
  if (list.length === 0)
    return Promise.resolve(skipped("bun", "no bun tests"));
  const args = list.map((f) => f.startsWith("./") ? f : `./${f}`);
  return runFiles("bun", "bun", ["test"], args, root);
}
function workerTests(root, files) {
  if (files.length === 0)
    return Promise.resolve(skipped("worker", "no worker tests"));
  const bin = resolveBin(root, "vitest", "vitest");
  if (!bin) {
    return Promise.resolve(fail("worker", `vitest is not installed, but worker tests exist.
` + "Install it: npm install -D vitest@5 @cloudflare/vitest-plugin (or run: flaregate init)"));
  }
  return runFiles("worker", node, [bin, "run"], files, root);
}
function optionalBin(root, step, pkg, bin, args) {
  const path = resolveBin(root, pkg, bin);
  if (!path)
    return Promise.resolve(skipped(step, "not installed (optional)"));
  return run(step, node, [path, ...args], { cwd: root });
}
var wranglerDoctor = (root) => optionalBin(root, "doctor", "wrangler-doctor", "wrangler-doctor", ["--strict"]);
var exportsShadow = (root) => optionalBin(root, "shadow", "exports-shadow", "exports-shadow", []);
async function wranglerDryRun(root, configs, notRun = []) {
  const note = notRun.length ? `not dry-run: ${notRun.join(", ")}` : "";
  if (configs.length === 0)
    return skipped("dry-run", note || "no wrangler config");
  const bin = resolveBin(root, "wrangler", "wrangler");
  if (!bin)
    return fail("dry-run", "wrangler is not installed (run: flaregate init)");
  const start = performance.now();
  const outs = [];
  let ok = true;
  for (const [i, cfg] of configs.entries()) {
    const out = join7(root, ".cache/flaregate/dry-run", String(i));
    const r = await run("dry-run", node, [bin, "deploy", "--dry-run", "-c", cfg, "--outdir", out], {
      cwd: root
    });
    if (!r.ok)
      ok = false;
    outs.push(configs.length > 1 ? `[${cfg}]
${r.output}` : r.output);
  }
  if (note)
    outs.push(note);
  return {
    name: "dry-run",
    ok,
    ...ok && note ? { warn: true } : {},
    ms: performance.now() - start,
    output: outs.join(`
`)
  };
}
var ESLINT_EXT = /\.(?:[cm]?[jt]sx?)$/;
function eslintCheck(root, files) {
  const list = files === "all" ? ["."] : files.filter((f) => ESLINT_EXT.test(f));
  if (list.length === 0)
    return Promise.resolve(skipped("lint", "no files to lint"));
  const bin = resolveBin(root, "eslint", "eslint");
  if (!bin)
    return Promise.resolve(fail("lint", "eslint is not installed"));
  return runFiles("lint", node, [bin, "--no-warn-ignored"], list, root);
}
function typecheckWorkspaces(root, dirs, opts) {
  const targets = dirs.map((d) => posix4.join(d, "tsconfig.json")).filter((p) => existsSync7(join7(root, p)));
  if (opts.includeRoot) {
    for (const p of rootTsProjects(root))
      if (!targets.includes(p))
        targets.unshift(p);
  }
  return tscProjects(root, targets);
}
async function tscProjects(root, projects) {
  if (projects.length === 0)
    return skipped("tsc", "no affected project with a tsconfig.json");
  const bin = resolveTsc(root, root);
  if (!bin)
    return fail("tsc", "typescript is not installed (run: flaregate init)");
  const start = performance.now();
  const results = [];
  const queue = [...projects];
  const width = Math.max(1, Math.min(availableParallelism() - 1, 6));
  await Promise.all(Array.from({ length: width }, async () => {
    for (let p = queue.shift();p !== undefined; p = queue.shift()) {
      const dir = posix4.dirname(p);
      const cwd = join7(root, dir);
      const wsBin = resolveTsc(cwd, root) ?? bin;
      const r = await run("tsc", node, [wsBin, "--noEmit", "--pretty", "false", "-p", posix4.basename(p)], { cwd });
      const output = dir === "." ? r.output : r.output.replace(/^(?=\S[^\n]*\(\d+,\d+\): )/gm, `${dir}/`);
      results.push({ ...r, output });
    }
  }));
  return {
    name: "tsc",
    ok: results.every((r) => r.ok),
    ms: performance.now() - start,
    output: results.filter((r) => !r.ok).map((r) => r.output).join(`
`)
  };
}
var vitestListFailed = () => ({
  name: "vitest",
  ok: false,
  ms: 0,
  output: "vitest list failed: run `npx vitest list` to see why (tests were not run)"
});
async function vitestProjects(root, files, projects) {
  const list = files === "all" ? Object.keys(projects) : files;
  if (list.length === 0)
    return skipped("vitest", "no tests");
  const bin = resolveBin(root, "vitest", "vitest");
  if (!bin)
    return fail("vitest", "vitest is not installed");
  const byProject = new Map;
  for (const f of list) {
    const p = projects[f] ?? "";
    byProject.set(p, [...byProject.get(p) ?? [], f]);
  }
  const results = [];
  for (const [p, fs] of byProject) {
    const args = [bin, "run", ...p ? ["--project", p] : []];
    const all = files === "all";
    results.push(all ? await run("vitest", node, args, { cwd: root }) : await runFiles("vitest", node, args, fs.map((f) => join7(root, f)), root));
  }
  return {
    name: "vitest",
    ok: results.every((r) => r.ok),
    ms: results.reduce((t, r) => t + r.ms, 0),
    output: results.map((r) => r.output).join(`
`)
  };
}
function resolveTsc(dir, root) {
  for (let d = dir;; d = dirname4(d)) {
    const link = join7(d, "node_modules", ".bin", "tsc");
    if (existsSync7(link)) {
      try {
        const real = realpathSync2(link);
        if (!real.endsWith(".cmd") && !readFileSync7(real, "utf8").startsWith("#!/bin/sh"))
          return real;
      } catch {}
    }
    if (d === root || dirname4(d) === d)
      break;
  }
  const meta = resolveBin(dir, "typescript", "tsc");
  if (meta)
    return meta;
  return resolveAnyBin(dir, "typescript");
}
function resolveAnyBin(dir, pkg) {
  try {
    const pj = createRequire2(join7(dir, "package.json")).resolve(`${pkg}/package.json`);
    const meta = JSON.parse(readFileSync7(pj, "utf8"));
    const rel = typeof meta.bin === "string" ? meta.bin : Object.values(meta.bin ?? {})[0];
    return rel ? join7(dirname4(pj), rel) : null;
  } catch {
    return null;
  }
}

// src/commands/check.ts
async function runCheck(root, opts) {
  const start = performance.now();
  const config = loadConfig(root);
  const plan = buildPlan({
    root,
    config,
    ...opts.base ? { base: opts.base } : {}
  });
  const linter = detectLinter(root, config);
  const lint = linter === "eslint" ? await eslintCheck(root, plan.lintFiles) : linter === "biome" ? await biomeCheck(root, plan.lintFiles, { write: true }) : skipped("lint", "lint: none");
  const rest = await Promise.all([
    plan.workspaces ? typecheckWorkspaces(root, plan.workspaces.affected, {
      includeRoot: plan.affected.some((f) => !plan.workspaces?.all.some((w) => f.startsWith(`${w}/`)))
    }) : typecheck(root),
    ...plan.runner === "vitest" && !plan.projects ? [Promise.resolve(vitestListFailed())] : plan.projects ? [vitestProjects(root, plan.tests.worker, plan.projects)] : [
      bunTests(root, plan.tests.bun, plan.allTests.bun),
      workerTests(root, plan.tests.worker)
    ]
  ]);
  const results = [lint, ...rest];
  const ms = performance.now() - start;
  const summary = summaryLine({ command: "check", plan, results, ms });
  return { ok: results.every((r) => r.ok), plan, results, ms, summary };
}
async function checkCommand(root, opts) {
  const out = await runCheck(root, opts);
  emit({ command: "check", ...out }, opts.mode ?? "compact");
  return out.ok ? 0 : 1;
}

// src/commands/hook.ts
import { mkdirSync as mkdirSync3, readFileSync as readFileSync8, rmSync, writeFileSync as writeFileSync3 } from "node:fs";
import { dirname as dirname5, join as join8 } from "node:path";
async function hookCommand(root, which) {
  if (process.env.FLAREGATE_DISABLE === "1")
    return 0;
  try {
    return await runHook(root, which);
  } catch (e) {
    process.stderr.write(`flaregate hook ${which ?? "?"}: internal error, failing open: ${e instanceof Error ? e.message : String(e)}
`);
    return 0;
  }
}
var STOP_BLOCK_CAP = 3;
var BLOCKS_PATH = ".cache/flaregate/stop-blocks";
async function runHook(root, which) {
  if (which === "stop") {
    const blocks = join8(root, BLOCKS_PATH);
    const peek = buildPlan({ root, config: loadConfig(root), write: false });
    if (peek.affected.length === 0 && peek.deleted.length === 0)
      return resetBlocks(blocks);
    const out = await runCheck(root, {});
    if (out.ok)
      return resetBlocks(blocks);
    const missing = out.results.filter((r) => !r.ok && r.missing);
    const real = out.results.filter((r) => !r.ok && !r.missing);
    if (real.length === 0) {
      process.stderr.write(`flaregate hook stop: skipped (${missing.map((r) => `${r.name}: ${r.output.split(`
`)[0]}`).join("; ")})
`);
      return resetBlocks(blocks);
    }
    const n = readBlocks(blocks) + 1;
    if (n > STOP_BLOCK_CAP) {
      process.stderr.write(`flaregate hook stop: still failing after ${STOP_BLOCK_CAP} blocks, letting Claude stop. ${out.summary}
`);
      return resetBlocks(blocks);
    }
    mkdirSync3(dirname5(blocks), { recursive: true });
    writeFileSync3(blocks, String(n));
    const reason = `${formatFailures(out.results, "compact")}

${out.summary}
(flaregate stop block ${n}/${STOP_BLOCK_CAP})`;
    process.stdout.write(`${JSON.stringify({ decision: "block", reason })}
`);
    return 0;
  }
  if (which === "post-edit")
    return 0;
  process.stderr.write(`usage: flaregate hook stop
`);
  return 0;
}
function readBlocks(path) {
  try {
    return Number.parseInt(readFileSync8(path, "utf8"), 10) || 0;
  } catch {
    return 0;
  }
}
function resetBlocks(path) {
  rmSync(path, { force: true });
  return 0;
}

// src/commands/init.ts
import { spawnSync as spawnSync3 } from "node:child_process";
import {
  appendFileSync,
  copyFileSync,
  existsSync as existsSync8,
  mkdirSync as mkdirSync4,
  readdirSync as readdirSync2,
  readFileSync as readFileSync9,
  writeFileSync as writeFileSync4
} from "node:fs";
import { dirname as dirname6, join as join9 } from "node:path";
import { fileURLToPath } from "node:url";
var REPO_SPEC = "github:kanchingyg/flaregate";
var TARBALL = "https://codeload.github.com/kanchingyg/flaregate/tar.gz/";
var runner = (ref = "main") => `npx -y ${REPO_SPEC}#${/^[0-9a-f]{40}$/.test(ref) ? ref.slice(0, 12) : ref}`;
var isRunner = (s) => s.startsWith(`npx -y ${TARBALL}`) || s.startsWith(`npx -y ${REPO_SPEC}`);
function templatesDir() {
  let dir = dirname6(fileURLToPath(import.meta.url));
  for (let i = 0;i < 5; i++) {
    const cand = join9(dir, "templates");
    if (existsSync8(join9(cand, "biome.json")))
      return cand;
    dir = dirname6(dir);
  }
  throw new Error("flaregate: templates directory not found");
}
var readTemplate = (name) => readFileSync9(join9(templatesDir(), name), "utf8");
function backup(file) {
  let target = `${file}.bak`;
  for (let n = 1;existsSync8(target); n++)
    target = `${file}.bak.${n}`;
  copyFileSync(file, target);
  return target;
}
function writeSafe(file, content) {
  const exists = existsSync8(file);
  if (exists && readFileSync9(file, "utf8") === content)
    return "unchanged";
  if (exists)
    backup(file);
  mkdirSync4(dirname6(file), { recursive: true });
  writeFileSync4(file, content);
  return exists ? "updated" : "created";
}
var isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
function mergeMissing(target, extra) {
  for (const [k, v] of Object.entries(extra)) {
    if (!(k in target))
      target[k] = v;
    else if (isObj(target[k]) && isObj(v))
      mergeMissing(target[k], v);
  }
}
function ensureObj(parent, key) {
  const cur = parent[key];
  if (isObj(cur))
    return cur;
  const fresh = {};
  parent[key] = fresh;
  return fresh;
}
function detectIndent(text) {
  return /^(\s+)"/m.exec(text)?.[1] ?? 2;
}
function writeJsonIfChanged(file, before, after, indent) {
  if (JSON.stringify(before) === JSON.stringify(after))
    return false;
  writeSafe(file, `${JSON.stringify(after, null, indent)}
`);
  return true;
}
var scriptsFor = (ref) => ({
  flaregate: runner(ref),
  check: "npm run -s flaregate -- check",
  ship: "npm run -s flaregate -- ship",
  verify: "npm run -s flaregate -- verify",
  typecheck: "tsc --noEmit",
  lint: "biome check .",
  "test:worker": "vitest run .worker."
});
var DEV_DEPS = [
  { name: "typescript", spec: "typescript@7" },
  { name: "@biomejs/biome", spec: "@biomejs/biome@2.6.10" },
  { name: "wrangler", spec: "wrangler" },
  { name: "vitest", spec: "vitest@5" },
  { name: "@cloudflare/vitest-plugin", spec: "@cloudflare/vitest-plugin" }
];
var INSTALL_CMD = {
  bun: ["bun", "add", "-d"],
  pnpm: ["pnpm", "add", "-D"],
  yarn: ["yarn", "add", "-D"],
  npm: ["npm", "install", "-D"]
};
function detectPackageManager(root) {
  try {
    const pkg = JSON.parse(readFileSync9(join9(root, "package.json"), "utf8"));
    const name = pkg.packageManager?.split("@")[0];
    if (name === "bun" || name === "pnpm" || name === "yarn" || name === "npm")
      return name;
  } catch {}
  const has = (f) => existsSync8(join9(root, f));
  if (has("bun.lock") || has("bun.lockb"))
    return "bun";
  if (has("pnpm-lock.yaml"))
    return "pnpm";
  if (has("yarn.lock"))
    return "yarn";
  return "npm";
}
var CLAUDE_STOP = "npm run -s flaregate -- hook stop";
var LEGACY_STOP = ["npx --no-install flaregate hook stop"];
function hasHook(list, command) {
  if (!Array.isArray(list))
    return false;
  return list.some((e) => isObj(e) && Array.isArray(e.hooks) && e.hooks.some((h) => isObj(h) && h.command === command));
}
var BLOCK_BEGIN = "<!-- flaregate:begin -->";
var BLOCK_END = "<!-- flaregate:end -->";
var BLOCK_RE = /<!-- flaregate:(?:begin|start) -->[\s\S]*?<!-- flaregate:end -->\n?/g;
function upsertBlock(file, snippet, create) {
  const block = `${BLOCK_BEGIN}
${snippet.trim()}
${BLOCK_END}
`;
  if (!existsSync8(file)) {
    if (!create)
      return "absent";
    writeFileSync4(file, block);
    return "created";
  }
  const text = readFileSync9(file, "utf8");
  let placed = false;
  let next = text.replace(BLOCK_RE, () => {
    if (placed)
      return "";
    placed = true;
    return block;
  });
  if (!placed)
    next = `${text.replace(/\s*$/, "")}

${block}`;
  return writeSafe(file, next);
}
function biomeBaseline(root) {
  const bin = join9(root, "node_modules", "@biomejs", "biome", "bin", "biome");
  if (!existsSync8(bin))
    return null;
  const r = spawnSync3(process.execPath, [bin, "check", "--reporter=json", "--max-diagnostics=none", "."], { cwd: root, encoding: "utf8", maxBuffer: 512 * 1024 * 1024 });
  let diags;
  try {
    diags = JSON.parse(r.stdout).diagnostics;
  } catch {
    return null;
  }
  const errs = new Set(diags.filter((d) => d.severity === "error").map((d) => d.category ?? ""));
  const format = errs.has("format") || [...errs].some((c) => c.startsWith("assist/"));
  const rules = [...errs].filter((c) => /^lint\/\w+\/\w+$/.test(c)).sort((a, b) => a.localeCompare(b));
  return format || rules.length ? { format, rules } : null;
}
var BUG_GROUPS = new Set(["correctness", "suspicious", "security"]);
function applyBaseline(cfg, base) {
  if (base.format) {
    ensureObj(cfg, "formatter").enabled = false;
    ensureObj(cfg, "assist").enabled = false;
  }
  const rules = ensureObj(ensureObj(cfg, "linter"), "rules");
  for (const cat of base.rules) {
    const [, group, rule] = cat.split("/");
    ensureObj(rules, group)[rule] = BUG_GROUPS.has(group) ? "warn" : "off";
  }
  return cfg;
}
function runInit(root, opts) {
  const items = [];
  const add = (status, text) => {
    items.push({ status, text });
  };
  const pkgPath = join9(root, "package.json");
  if (!existsSync8(pkgPath))
    throw new Error("flaregate init: no package.json in the repo root");
  const gateNames = { check: "check", ship: "ship", verify: "verify" };
  {
    const text = readFileSync9(pkgPath, "utf8");
    const pkg = JSON.parse(text);
    const before = JSON.parse(text);
    const scripts = isObj(pkg.scripts) ? pkg.scripts : {};
    const added = [];
    const kept = [];
    const linter = detectLinter(root, loadConfig(root));
    const testRunner = detectTestRunner(root, loadConfig(root));
    const wanted = scriptsFor(opts.ref);
    if (linter !== "biome")
      delete wanted.lint;
    if (testRunner === "vitest" || !hasWorkerTests(root))
      delete wanted["test:worker"];
    for (const k of ["check", "ship", "verify"]) {
      const cur = scripts[k];
      if (typeof cur === "string" && !/^(?:flaregate |npm run -s flaregate -- )/.test(cur)) {
        wanted[`fg:${k}`] = wanted[k];
        delete wanted[k];
      }
    }
    for (const k of ["check", "ship", "verify"])
      gateNames[k] = k in wanted ? k : `fg:${k}`;
    for (const [k, v] of Object.entries(wanted)) {
      const ours = k in scripts && typeof scripts[k] === "string" && (k === "flaregate" ? isRunner(scripts[k]) : /^flaregate /.test(scripts[k]));
      if (ours && scripts[k] !== v) {
        scripts[k] = v;
        added.push(k);
      } else if (k in scripts) {
        if (scripts[k] !== v)
          kept.push(k);
      } else {
        scripts[k] = v;
        added.push(k);
      }
    }
    pkg.scripts = scripts;
    let dropped = false;
    for (const key of ["devDependencies", "dependencies"]) {
      const deps = pkg[key];
      if (isObj(deps) && "flaregate" in deps && pkg.name !== "flaregate") {
        delete deps.flaregate;
        dropped = true;
      }
    }
    const trusted = pkg.trustedDependencies;
    if (Array.isArray(trusted) && trusted.includes("flaregate")) {
      const rest = trusted.filter((d) => d !== "flaregate");
      if (rest.length)
        pkg.trustedDependencies = rest;
      else
        delete pkg.trustedDependencies;
      dropped = true;
    }
    writeJsonIfChanged(pkgPath, before, pkg, detectIndent(text));
    add(added.length ? "done" : "skipped", added.length ? `package.json scripts added: ${added.join(", ")}` : "package.json scripts already present");
    if (dropped)
      add("done", "package.json: removed the flaregate dependency (it now runs via npx)");
    if (kept.length)
      add("skipped", `package.json scripts kept (already defined): ${kept.join(", ")}`);
  }
  {
    const pkg = JSON.parse(readFileSync9(pkgPath, "utf8"));
    const have = (n) => isObj(pkg.dependencies) && (n in pkg.dependencies) || isObj(pkg.devDependencies) && (n in pkg.devDependencies);
    const cfg = loadConfig(root);
    const skip = new Set;
    if (detectLinter(root, cfg) !== "biome")
      skip.add("@biomejs/biome");
    if (detectTestRunner(root, cfg) === "vitest" || have("@cloudflare/vitest-pool-workers"))
      skip.add("@cloudflare/vitest-plugin");
    const missing = DEV_DEPS.filter((d) => !have(d.name) && !skip.has(d.name));
    if (!opts.install)
      add("skipped", `install skipped (--no-install). Needed: ${missing.map((m) => m.spec).join(" ") || "nothing"}`);
    else if (missing.length === 0)
      add("skipped", "devDependencies already installed");
    else {
      const pm = detectPackageManager(root);
      const [cmd, ...pmArgs] = INSTALL_CMD[pm];
      const r = spawnSync3(cmd, [...pmArgs, ...missing.map((m) => m.spec)], {
        cwd: root,
        stdio: "inherit",
        shell: process.platform === "win32"
      });
      add(r.status === 0 ? "done" : "note", r.status === 0 ? `installed with ${pm}: ${missing.map((m) => m.spec).join(", ")}` : `${pm} install failed; install the devDependencies manually`);
    }
    const nm = (n) => existsSync8(join9(root, "node_modules", n)) || have(n);
    add("note", nm("wrangler-doctor") ? "wrangler-doctor detected; ship will run it" : "wrangler-doctor not installed (optional)");
    if (nm("@cloudflare/vitest-pool-workers")) {
      add("note", "@cloudflare/vitest-pool-workers found. Migrate with: npx @cloudflare/codemods vitest:pool-workers-to-vitest-plugin");
    }
  }
  if (detectLinter(root, loadConfig(root)) !== "biome")
    add("skipped", "biome.json not written (the repo lints with ESLint, or lint is off)");
  else {
    const file = join9(root, "biome.json");
    const tpl = readTemplate("biome.json");
    if (!existsSync8(file)) {
      writeFileSync4(file, tpl);
      add("done", "biome.json created from template");
      const base = biomeBaseline(root);
      if (base) {
        writeFileSync4(file, `${JSON.stringify(applyBaseline(parseJsonc(tpl), base), null, 2)}
`);
        add("done", `biome.json baseline for existing code: ${base.format ? "formatter and import sorting off, " : ""}${base.rules.length} violated lint rule(s) off (correctness/suspicious/security as warnings)`);
      }
    } else {
      const text = readFileSync9(file, "utf8");
      const cur = parseJsonc(text);
      const next = structuredClone(cur);
      mergeMissing(next, parseJsonc(tpl));
      const linter = ensureObj(next, "linter");
      const rules = ensureObj(linter, "rules");
      const nursery = ensureObj(rules, "nursery");
      nursery.noFloatingPromises = "error";
      const domains = ensureObj(linter, "domains");
      domains.types = "all";
      const files = ensureObj(next, "files");
      const includes = Array.isArray(files.includes) ? files.includes : ["**"];
      if (!includes.some((g) => g.includes("worker-configuration.d.ts"))) {
        files.includes = [...includes, "!**/worker-configuration.d.ts"];
      }
      const changed = writeJsonIfChanged(file, cur, next, detectIndent(text));
      add(changed ? "done" : "skipped", changed ? "biome.json merged (backup: biome.json.bak)" : "biome.json already up to date");
    }
  }
  {
    const wr = WRANGLER_NAMES.find((n) => existsSync8(join9(root, n)));
    const hasVitest = ["ts", "mts", "js", "mjs"].some((e) => existsSync8(join9(root, `vitest.config.${e}`)));
    if (hasVitest)
      add("skipped", "vitest.config already exists (not modified)");
    else if (!wr)
      add("skipped", "vitest.config.ts not written (no wrangler config found)");
    else if (!hasWorkerTests(root))
      add("skipped", "vitest.config.ts not written (no worker tests yet; re-run init after adding *.worker.test.ts)");
    else {
      writeFileSync4(join9(root, "vitest.config.ts"), readTemplate("vitest.config.ts").replaceAll("wrangler.jsonc", wr));
      add("done", `vitest.config.ts created (wrangler config: ${wr})`);
    }
  }
  {
    const file = join9(root, ".claude", "settings.json");
    const text = existsSync8(file) ? readFileSync9(file, "utf8") : "{}";
    const cur = parseJsonc(text);
    const next = structuredClone(cur);
    const hooks = ensureObj(next, "hooks");
    const stop = (Array.isArray(hooks.Stop) ? hooks.Stop : []).filter((e) => !LEGACY_STOP.some((c) => hasHook([e], c)));
    if (!hasHook(stop, CLAUDE_STOP))
      stop.push({ hooks: [{ type: "command", command: CLAUDE_STOP, timeout: 600 }] });
    hooks.Stop = stop;
    const changed = writeJsonIfChanged(file, cur, next, detectIndent(text));
    add(changed ? "done" : "skipped", changed ? ".claude/settings.json hooks merged" : ".claude/settings.json hooks already present");
  }
  {
    const wf = join9(root, ".github", "workflows", "flaregate.yml");
    const wfDir = join9(root, ".github", "workflows");
    const others = existsSync8(wfDir) ? readdirSync2(wfDir).filter((f) => /\.ya?ml$/.test(f) && f !== "flaregate.yml") : [];
    const install = {
      bun: "bun install --frozen-lockfile",
      pnpm: "npx -y pnpm install --frozen-lockfile",
      yarn: "yarn install --frozen-lockfile",
      npm: "npm ci"
    };
    if (!existsSync8(wf) && others.length > 0)
      add("note", `.github/workflows/flaregate.yml not written (CI exists: ${others.join(", ")}). Run \`npm run ${gateNames.ship}\` locally, or add it as a step there.`);
    else {
      const r = writeSafe(wf, readTemplate("flaregate.yml").replace("run: npm ci", `run: ${install[detectPackageManager(root)]}`).replace("run: npm run ship", `run: npm run ${gateNames.ship}`));
      add(r === "unchanged" ? "skipped" : "done", `.github/workflows/flaregate.yml ${r}`);
    }
    const gate = join9(root, "scripts", "ci-gate.mjs");
    if (existsSync8(gate) && readFileSync9(gate, "utf8").includes("flaregate"))
      add("note", "scripts/ci-gate.mjs runs flaregate inside Workers Builds: delete it and remove it from the build command (ship now runs in GitHub Actions)");
  }
  if (spawnSync3("git", ["check-ignore", "-q", ".claude/settings.json"], { cwd: root }).status === 0)
    add("note", ".claude/settings.json is gitignored, so the stop hook stays local: un-ignore it (e.g. `.claude/*` + `!.claude/settings.json`) to share it");
  {
    const a = upsertBlock(join9(root, "AGENTS.md"), readTemplate("AGENTS-SNIPPET.md").replaceAll("{{check}}", gateNames.check).replaceAll("{{ship}}", gateNames.ship).replaceAll("{{verify}}", gateNames.verify), true);
    add(a === "unchanged" ? "skipped" : "done", `AGENTS.md ${a}`);
    if (existsSync8(join9(root, "CLAUDE.md")) && !readFileSync9(join9(root, "CLAUDE.md"), "utf8").includes("AGENTS.md")) {
      add("note", "CLAUDE.md does not reference AGENTS.md: add `@AGENTS.md` to it so Claude Code reads the flaregate rules");
    }
  }
  {
    const file = join9(root, ".gitignore");
    const text = existsSync8(file) ? readFileSync9(file, "utf8") : "";
    const have = new Set(text.split(/\r?\n/).map((l) => l.trim()));
    const want = [".cache/", "*.bak", "*.bak.*"].filter((l) => !have.has(l) && !(l === ".cache/" && have.has(".cache")));
    if (want.length === 0)
      add("skipped", ".gitignore already ignores .cache/ and *.bak");
    else {
      appendFileSync(file, `${text && !text.endsWith(`
`) ? `
` : ""}${want.join(`
`)}
`);
      add("done", `.gitignore: added ${want.join(", ")}`);
    }
  }
  return items;
}
function initCommand(root, opts) {
  try {
    const items = runInit(root, opts);
    const icon = { done: "✓", skipped: "–", note: "!" };
    console.log("flaregate init:");
    for (const i of items)
      console.log(`  ${icon[i.status]} ${i.text}`);
    return 0;
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    return 1;
  }
}
function hasWorkerTests(root) {
  return buildPlan({ root, config: loadConfig(root), write: false }).allTests.worker.length > 0;
}

// src/devlog.ts
import { appendFileSync as appendFileSync2, mkdirSync as mkdirSync5 } from "node:fs";
import { dirname as dirname7, join as join10 } from "node:path";
var CAP = 15;
var DEVLOG_PATH = ".cache/flaregate/devlog.md";
function list(label, items) {
  const shown = items.slice(0, CAP).join(", ");
  const more = items.length > CAP ? `, +${items.length - CAP} more` : "";
  return `- ${label} (${items.length}): ${shown}${more}`;
}
function appendDevlog(root, plan, results) {
  const file = join10(root, DEVLOG_PATH);
  const sha = (headSha(root) ?? "unknown").slice(0, 7);
  const checked = results.map((r) => `${r.name} ${mark(r)}`).join(" · ");
  const entry = [
    `## ${new Date().toISOString()} · ship ${sha}`,
    "",
    list("Affected", plan.affected),
    list("Cone", plan.cone),
    `- Checked: ${checked}`,
    ""
  ].join(`
`);
  mkdirSync5(dirname7(file), { recursive: true });
  appendFileSync2(file, `${entry}
`);
}

// src/security.ts
import { existsSync as existsSync9, readFileSync as readFileSync10 } from "node:fs";
import { join as join11 } from "node:path";
import { parseSync as parseSync2 } from "oxc-parser";
var isConstName = (n) => n.type === "Identifier" && /^[A-Z][A-Z0-9_]*$/.test(String(n.name));
function isDynamicSql(arg) {
  if (!arg)
    return false;
  if (arg.type === "TemplateLiteral") {
    const exprs = arg.expressions;
    return exprs.some((e) => !isConstName(e));
  }
  if (arg.type === "BinaryExpression" && arg.operator === "+") {
    const sides = [arg.left, arg.right];
    const isText = (n) => n.type === "Literal" && typeof n.value === "string" || n.type === "TemplateLiteral" && n.expressions.length === 0;
    return sides.some((s) => isDynamicSql(s) || !isText(s) && !isConstName(s) && s.type !== "BinaryExpression");
  }
  return false;
}
function walk(node, visit) {
  if (!node || typeof node !== "object")
    return;
  if (Array.isArray(node)) {
    for (const c of node)
      walk(c, visit);
    return;
  }
  const n = node;
  if (typeof n.type === "string")
    visit(n);
  for (const [k, v] of Object.entries(n)) {
    if (k !== "parent" && v && typeof v === "object")
      walk(v, visit);
  }
}
var colOf = (text, offset) => offset - text.lastIndexOf(`
`, offset - 1);
function findUnboundPrepare(path, text) {
  let program;
  try {
    program = parseSync2(path, text).program;
  } catch {
    return [];
  }
  const bound = new Set;
  walk(program, (n) => {
    if (n.type !== "CallExpression")
      return;
    const callee = n.callee;
    if (callee.type === "MemberExpression" && callee.property?.name === "bind") {
      bound.add(callee.object);
    }
  });
  const out = [];
  walk(program, (n) => {
    if (n.type !== "CallExpression" || bound.has(n))
      return;
    const callee = n.callee;
    if (callee.type !== "MemberExpression")
      return;
    if (callee.property?.name !== "prepare")
      return;
    const arg = n.arguments[0];
    if (!isDynamicSql(arg))
      return;
    const at = arg?.start ?? n.start ?? 0;
    out.push(`${path}:${lineOf(text, at)}:${colOf(text, at)} D1 prepare() builds SQL from values; use ? placeholders + .bind()`);
  });
  return out;
}
var SECRET_KEY = /(secret|token|passw(or)?d|api[_-]?key|private[_-]?key|credential|auth[_-]?key)/i;
var PLACEHOLDER = /^(|x+|changeme|todo|placeholder|<.*>|\$\{.*\}|example.*|dummy|test|dev)$/i;
function findWranglerSecrets(name, text) {
  const out = [];
  const flag = (key, value, line) => {
    if (typeof value !== "string" || PLACEHOLDER.test(value.trim()))
      return;
    if (!SECRET_KEY.test(key))
      return;
    out.push(`${name}:${line}:1 vars.${key} looks like a plaintext secret; use \`wrangler secret put ${key}\``);
  };
  const lineOfKey = (key) => {
    const i = text.search(new RegExp(`["']?${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["']?\\s*[:=]`));
    return i === -1 ? 1 : lineOf(text, i);
  };
  if (name.endsWith(".toml")) {
    let inVars = false;
    text.split(/\r?\n/).forEach((raw, i) => {
      const line = raw.trim();
      const section = /^\[([^\]]+)\]$/.exec(line);
      if (section) {
        inVars = /(^|\.)vars$/.test((section[1] ?? "").trim());
        return;
      }
      const kv = /^([A-Za-z0-9_-]+)\s*=\s*["']([^"']*)["']/.exec(line);
      if (inVars && kv)
        flag(kv[1], kv[2], i + 1);
    });
    return out;
  }
  let cfg;
  try {
    cfg = parseJsonc(text);
  } catch {
    return out;
  }
  const scopes = [cfg.vars, ...Object.values(cfg.env ?? {}).map((e) => e?.vars)];
  for (const vars of scopes) {
    for (const [k, v] of Object.entries(vars ?? {}))
      flag(k, v, lineOfKey(k));
  }
  return out;
}
var LOCKFILES = ["package-lock.json", "bun.lock", "bun.lockb", "pnpm-lock.yaml", "yarn.lock"];
var DEV_VARS = /(^|\/)\.dev\.vars(\.[^/]*)?$/;
var DEV_VARS_SAFE = /\.(example|sample|template)$/;
function runSecurityScan(root, config, tracked) {
  const files = tracked ?? listFiles(root);
  const findings = [];
  for (const f of files) {
    if (DEV_VARS.test(f) && !DEV_VARS_SAFE.test(f)) {
      findings.push(`${f}:1:1 .dev.vars file is tracked by git; remove it (git rm --cached) and gitignore it`);
    }
  }
  if (!files.some((f) => LOCKFILES.includes(f))) {
    findings.push(`package.json:1:1 no committed lockfile (${LOCKFILES.slice(0, 2).join(" / ")} …)`);
  }
  for (const f of files) {
    const base = f.split("/").pop() ?? "";
    if (!/^wrangler\.(jsonc?|toml)$/.test(base) || !existsSync9(join11(root, f)))
      continue;
    findings.push(...findWranglerSecrets(f, readFileSync10(join11(root, f), "utf8")));
  }
  const src = config.sources.map(globToRegExp);
  const tests = config.tests.map(globToRegExp);
  for (const f of files) {
    if (!matchesAny(f, src) || matchesAny(f, tests) || f.endsWith(".d.ts"))
      continue;
    if (f.split("/").some((s) => s === "node_modules" || s.startsWith(".")))
      continue;
    let text;
    try {
      text = readFileSync10(join11(root, f), "utf8");
    } catch {
      continue;
    }
    if (!text.includes("prepare("))
      continue;
    findings.push(...findUnboundPrepare(f, text));
  }
  return { findings };
}
function securityMode(config) {
  const v = config.security;
  return v === false ? "off" : v === true || v === "error" ? "error" : "warn";
}
function securityStep(root, config) {
  const mode = securityMode(config);
  if (mode === "off")
    return { name: "security", ok: true, skipped: true, ms: 0, output: "disabled" };
  const start = performance.now();
  const { findings } = runSecurityScan(root, config);
  const ms = performance.now() - start;
  if (findings.length === 0)
    return { name: "security", ok: true, ms, output: "" };
  const output = findings.join(`
`);
  return mode === "error" ? { name: "security", ok: false, ms, output } : { name: "security", ok: true, warn: true, ms, output };
}

// src/commands/ship.ts
async function shipCommand(root, opts = {}) {
  const start = performance.now();
  const ci = process.env.WORKERS_CI === "1";
  const config = loadConfig(root);
  const plan = buildPlan({
    root,
    config,
    ...opts.base ? { base: opts.base } : {}
  });
  const linter = detectLinter(root, config);
  const parallel = await Promise.all([
    linter === "eslint" ? eslintCheck(root, "all") : linter === "biome" ? biomeCi(root) : Promise.resolve(skipped("lint", "lint: none")),
    plan.workspaces ? typecheckWorkspaces(root, plan.workspaces.all, { includeRoot: true }) : typecheck(root),
    ...plan.runner === "vitest" && !plan.projects ? [Promise.resolve(vitestListFailed())] : plan.projects ? [vitestProjects(root, "all", plan.projects)] : [bunTests(root, "all", plan.allTests.bun), workerTests(root, plan.allTests.worker)],
    wranglerDoctor(root),
    exportsShadow(root)
  ]);
  const results = [...parallel, securityStep(root, config)];
  if (!ci) {
    const dr = dryRunConfigs(root, config);
    results.push(await wranglerDryRun(root, dr.run, dr.skipped));
  }
  const ms = performance.now() - start;
  const ok = results.every((r) => r.ok);
  emit({ command: "ship", plan, results, ms, all: true }, opts.mode ?? "compact");
  if (!ok)
    return 1;
  markGreenIfClean(root);
  if (!ci)
    appendDevlog(root, plan, results);
  return 0;
}

// src/commands/verify.ts
import { spawnSync as spawnSync4 } from "node:child_process";
var GOOD = new Set(["success", "neutral", "skipped"]);
var sleep = (ms) => new Promise((r) => setTimeout(r, ms));
var ghCli = (args, cwd) => {
  const r = spawnSync4("gh", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.error && r.error.code === "ENOENT") {
    return { ok: false, out: "", missing: true };
  }
  return {
    ok: r.status === 0,
    out: r.status === 0 ? r.stdout : `${r.stdout}${r.stderr}`,
    missing: false
  };
};
async function verifyCommand(root, opts) {
  const gh = opts.gh ?? ghCli;
  const probe = gh(["--version"], root);
  if (probe.missing) {
    console.error("flaregate verify: the GitHub CLI (gh) is not installed or not on PATH. See https://cli.github.com");
    return 3;
  }
  let repo = opts.repo ?? process.env.FLAREGATE_REPO;
  if (!repo) {
    const r = gh(["repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"], root);
    if (!r.ok || !r.out.trim()) {
      console.error(`flaregate verify: cannot determine repo (use --repo or FLAREGATE_REPO).
${r.out.trim()}`);
      return 3;
    }
    repo = r.out.trim();
  }
  const sha = opts.sha ?? trySh("git", ["rev-parse", "HEAD"], root)?.trim();
  if (!sha) {
    console.error("flaregate verify: cannot determine commit sha");
    return 3;
  }
  const short = sha.slice(0, 7);
  const timeoutMs = (opts.timeout ?? 1200) * 1000;
  const interval = opts.interval ?? 20000;
  const deadline = Date.now() + timeoutMs;
  const graceEnd = Date.now() + (opts.grace ?? 120) * 1000;
  let failures = 0;
  const printed = new Map;
  const mode = opts.mode ?? "compact";
  const start = Date.now();
  let last = [];
  const finish = (code, verdict) => {
    const ms = Date.now() - start;
    if (mode === "json") {
      console.log(JSON.stringify({
        command: "verify",
        ok: code === 0,
        verdict,
        repo,
        sha,
        ms,
        steps: last.map((c) => ({
          name: c.name,
          ok: c.status === "completed" && GOOD.has(c.conclusion ?? ""),
          skipped: c.conclusion === "skipped",
          ms: 0,
          errors: c.status === "completed" && !GOOD.has(c.conclusion ?? "") ? [`${c.conclusion} ${c.details_url ?? ""}`.trim()] : []
        }))
      }, null, 2));
    } else {
      const sym = code === 0 ? "✓" : "✗";
      console.log(`flaregate verify ${sym} ${verdict} ${short} · ${last.length} build(s) · ${fmtMs(ms)}`);
    }
    return code;
  };
  for (;; ) {
    const r = gh(["api", `repos/${repo}/commits/${sha}/check-runs?per_page=100`], root);
    if (!r.ok) {
      if (++failures >= 3) {
        console.error(`flaregate verify: gh api failed ${failures} times:
${r.out.trim()}`);
        return 3;
      }
    } else {
      failures = 0;
      let runs = [];
      try {
        runs = JSON.parse(r.out).check_runs ?? [];
      } catch {}
      const cf = runs.filter((c) => c.app?.slug === "cloudflare-workers-and-pages");
      last = cf;
      for (const c of mode === "verbose" ? cf : []) {
        const line = `${c.name}: ${c.status}${c.conclusion ? ` (${c.conclusion})` : ""}`;
        if (printed.get(c.name) !== line) {
          printed.set(c.name, line);
          console.log(line);
        }
      }
      const bad = cf.find((c) => c.status === "completed" && !GOOD.has(c.conclusion ?? ""));
      if (bad) {
        if (mode !== "json") {
          console.error(`${bad.name}: ${bad.conclusion} ${bad.details_url ?? ""}`.trimEnd());
        }
        return finish(1, "BUILD FAILED");
      }
      if (cf.length > 0 && cf.every((c) => c.status === "completed")) {
        return finish(0, "BUILD OK");
      }
    }
    if (last.length === 0 && Date.now() + interval > graceEnd) {
      console.error(`flaregate verify: no Workers Builds check run appeared for ${short}. ` + "Is the Cloudflare GitHub app connected to this repo, and was the commit pushed?");
      return finish(2, "NO BUILD");
    }
    if (Date.now() + interval > deadline) {
      return finish(2, "BUILD TIMEOUT");
    }
    await sleep(interval);
  }
}

// src/cli.ts
var HELP = `flaregate: blast-radius test gate for Cloudflare Workers repos

Usage: flaregate <command> [options]

Commands:
  init [--no-install] [--ref <sha>]          Set up scripts (pinned npx), hook, biome, workflow, docs
  check [--base <ref>]                       Lint, typecheck and test only the infected files
  ship                                       Full gate: ci lint, tsc, all tests, dry-run deploy
  verify [sha] [--repo o/r] [--timeout s] [--grace s]
                                             Wait for the Workers Builds verdict via gh
  plan [--base <ref>]                        Print the infected-file plan as JSON
  mark-green                                 Record HEAD as the last green commit
  hook stop                                  Claude Code stop hook (JSON on stdin)

Output (check, ship, verify):
  (default)        One line on pass; on fail only the failing steps, de-noised,
                   duplicates collapsed (xN), capped at 40 lines
  --json           Machine-readable summary: per step { name, ok, skipped, ms, errors[] }
  -v, --verbose    Full raw tool output

Options:
  -h, --help       Show help
  -V, --version    Show version
`;
var VALUE_FLAGS = new Set(["base", "repo", "timeout", "grace", "ref"]);
var BOOL_FLAGS = new Set(["help", "version", "verbose", "json", "no-install"]);
function parseArgs(argv) {
  const positional = [];
  const flags = new Map;
  for (let i = 0;i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const [k, inline] = a.slice(2).split(/=(.*)/s, 2);
      if (!VALUE_FLAGS.has(k) && !BOOL_FLAGS.has(k))
        return { positional, flags, error: `unknown flag --${k}` };
      const v = inline ?? (VALUE_FLAGS.has(k) ? argv[++i] : undefined);
      if (VALUE_FLAGS.has(k) && (!v || v.startsWith("--")))
        return { positional, flags, error: `--${k} needs a value` };
      flags.set(k, v ?? true);
    } else if (a === "-h")
      flags.set("help", true);
    else if (a === "-v")
      flags.set("verbose", true);
    else if (a === "-V")
      flags.set("version", true);
    else
      positional.push(a);
  }
  return { positional, flags };
}
var str = (v) => typeof v === "string" && v ? v : undefined;
function version() {
  for (const rel of ["../package.json", "../../package.json"]) {
    try {
      const pkg = JSON.parse(readFileSync11(new URL(rel, import.meta.url), "utf8"));
      if (pkg.name === "flaregate" && pkg.version)
        return pkg.version;
    } catch {}
  }
  return "unknown";
}
async function main() {
  const { positional, flags, error } = parseArgs(process.argv.slice(2));
  if (error) {
    console.error(`flaregate: ${error}`);
    return 1;
  }
  const [cmd, ...rest] = positional;
  if (flags.has("version")) {
    console.log(version());
    return 0;
  }
  if (flags.has("help") || !cmd || cmd === "help") {
    console.log(HELP);
    return cmd || flags.has("help") ? 0 : 1;
  }
  if (cmd === "hook" && process.env.FLAREGATE_DISABLE === "1")
    return 0;
  let root;
  try {
    root = repoRoot(process.cwd());
  } catch {
    if (cmd === "hook")
      return 0;
    console.error("flaregate: not inside a git repository");
    return 1;
  }
  const base = str(flags.get("base"));
  const mode = flags.has("json") ? "json" : flags.has("verbose") ? "verbose" : "compact";
  const baseOpt = base ? { base } : {};
  switch (cmd) {
    case "init":
      return initCommand(root, {
        install: !flags.has("no-install"),
        ...str(flags.get("ref")) ? { ref: str(flags.get("ref")) } : {}
      });
    case "check":
      return checkCommand(root, { ...baseOpt, mode });
    case "ship":
      return shipCommand(root, { ...baseOpt, mode });
    case "verify": {
      const repo = str(flags.get("repo"));
      const sha = rest[0];
      const timeout = Number(str(flags.get("timeout")) ?? 1200);
      const grace = Number(str(flags.get("grace")) ?? 120);
      return verifyCommand(root, {
        ...sha ? { sha } : {},
        ...repo ? { repo } : {},
        timeout: Number.isFinite(timeout) ? timeout : 1200,
        grace: Number.isFinite(grace) ? grace : 120,
        mode
      });
    }
    case "plan": {
      console.log(JSON.stringify(buildPlan({ root, config: loadConfig(root), ...baseOpt }), null, 2));
      return 0;
    }
    case "mark-green": {
      const sha = headSha(root);
      if (!sha) {
        console.error("flaregate: no commits yet");
        return 1;
      }
      writeLastGreen(root, sha);
      console.log(`last-green = ${sha.slice(0, 7)}`);
      return 0;
    }
    case "hook":
      return hookCommand(root, rest[0]);
    default:
      console.error(`flaregate: unknown command "${cmd}"

${HELP}`);
      return 1;
  }
}
main().then((code) => {
  process.exitCode = code;
}, (e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
