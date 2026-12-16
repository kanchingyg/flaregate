#!/usr/bin/env node
var __esm = (fn, res, err) => () => {
  if (fn)
    try {
      res = fn(fn = 0);
    } catch (e) {
      err = [e];
    }
  if (err)
    throw err[0];
  return res;
};

// src/oxc.ts
import { createRequire } from "node:module";
function loadOxcParser() {
  try {
    return require2("oxc-parser");
  } catch {
    console.error(OXC_FAIL);
    process.exit(1);
  }
}
function loadOxcResolver() {
  try {
    return require2("oxc-resolver");
  } catch {
    console.error(OXC_FAIL);
    process.exit(1);
  }
}
var require2, OXC_FAIL = "flaregate: oxc-parser native bindings failed to load. Termux/Android proot is unsupported; use desktop Linux, macOS, or Windows (Node >=22.19).";
var init_oxc = __esm(() => {
  require2 = createRequire(import.meta.url);
});

// src/util.ts
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire as createRequire2 } from "node:module";
import { dirname, join } from "node:path";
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
function resolveBin(repoRoot, pkg, bin) {
  const req = createRequire2(join(repoRoot, "package.json"));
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
var toPosix = (p) => p.replaceAll("\\", "/"), skipped = (name, why) => ({
  name,
  ok: true,
  skipped: true,
  ms: 0,
  output: why
}), matchesAny = (path, globs) => globs.some((g) => g.test(path));
var init_util = () => {};

// src/git.ts
import { existsSync as existsSync2, mkdirSync, readFileSync as readFileSync2, writeFileSync } from "node:fs";
import { dirname as dirname2, isAbsolute, join as join2, resolve } from "node:path";
function repoRoot(cwd) {
  return resolve(sh("git", ["rev-parse", "--show-toplevel"], cwd).trim());
}
function gitDir(root) {
  const d = sh("git", ["rev-parse", "--git-dir"], root).trim();
  return isAbsolute(d) ? d : join2(root, d);
}
function readLastGreen(root) {
  const f = greenFile(root);
  if (!existsSync2(f))
    return null;
  const sha = readFileSync2(f, "utf8").trim();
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
  return [...new Set(tracked.split("\x00").filter(Boolean).map(toPosix))].filter((p) => existsSync2(join2(root, p)));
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
var EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904", greenFile = (root) => join2(gitDir(root), "flaregate", "last-green");
var init_git = __esm(() => {
  init_util();
});

// src/config.ts
import { existsSync as existsSync3, readFileSync as readFileSync3 } from "node:fs";
import { join as join3 } from "node:path";
function loadConfig(repoRoot) {
  let user = {};
  const file = join3(repoRoot, "flaregate.config.json");
  if (existsSync3(file))
    user = parseJsonc(readFileSync3(file, "utf8"));
  else {
    const pkgPath = join3(repoRoot, "package.json");
    if (existsSync3(pkgPath)) {
      const pkg = JSON.parse(readFileSync3(pkgPath, "utf8"));
      user = pkg.flaregate ?? {};
    }
  }
  const extend = (k) => [
    ...new Set([...DEFAULT_CONFIG[k], ...user[k] ?? []])
  ];
  const crashRules = {
    ...DEFAULT_CONFIG.crashRules,
    ...user.crashRules ?? {},
    globs: user.crashRules?.globs ?? DEFAULT_CONFIG.crashRules?.globs,
    regressionGlobs: user.crashRules?.regressionGlobs ?? DEFAULT_CONFIG.crashRules?.regressionGlobs
  };
  return {
    ...DEFAULT_CONFIG,
    ...user,
    fullSweep: extend("fullSweep"),
    migrations: extend("migrations"),
    workerTests: extend("workerTests"),
    crashRules
  };
}
var DEFAULT_CONFIG, PLAN_PATH = ".cache/affected/plan.json";
var init_config = __esm(() => {
  init_util();
  DEFAULT_CONFIG = {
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
    security: "error",
    lint: "auto",
    testRunner: "auto",
    crashRules: {
      enabled: true,
      globs: ["**/*.cfreplay.json"],
      regressionGlobs: ["**/*.{cfreplay,flaredump}.worker.{test,spec}.{ts,tsx,mts,js,mjs}"],
      pin: "until-green",
      maxAffectedFiles: 40,
      oversize: "full-worker",
      requireReplay: false,
      failOnOrphan: "warn"
    }
  };
});

// src/crash.ts
import { existsSync as existsSync4, mkdirSync as mkdirSync2, readFileSync as readFileSync4, rmSync, writeFileSync as writeFileSync2 } from "node:fs";
import { dirname as dirname3, join as join4, posix } from "node:path";
function crashRulesOf(config) {
  const c = config.crashRules ?? {};
  return {
    enabled: c.enabled ?? true,
    globs: c.globs ?? ["**/*.cfreplay.json"],
    regressionGlobs: c.regressionGlobs ?? [DEFAULT_REGRESSION],
    pin: c.pin ?? "until-green",
    maxAffectedFiles: c.maxAffectedFiles ?? 40,
    oversize: c.oversize ?? "full-worker",
    requireReplay: c.requireReplay ?? false,
    failOnOrphan: c.failOnOrphan ?? "warn"
  };
}
function readCrashPins(root) {
  const f = join4(root, CRASH_PINS_PATH);
  if (!existsSync4(f))
    return { pins: {} };
  try {
    const raw = JSON.parse(readFileSync4(f, "utf8"));
    return { pins: raw.pins && typeof raw.pins === "object" ? raw.pins : {} };
  } catch {
    return { pins: {} };
  }
}
function writeCrashPins(root, pins) {
  const f = join4(root, CRASH_PINS_PATH);
  mkdirSync2(dirname3(f), { recursive: true });
  writeFileSync2(f, `${JSON.stringify(pins, null, 2)}
`);
}
function clearCrashPins(root) {
  rmSync(join4(root, CRASH_PINS_PATH), { force: true });
}
function stackFilesFromCapture(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return extractPathsFromStack(text);
  }
  const stacks = [];
  const walk = (v, depth) => {
    if (depth > 8 || v == null)
      return;
    if (typeof v === "string") {
      if (v.includes(`
`) && /\bat\s+/.test(v))
        stacks.push(v);
      return;
    }
    if (Array.isArray(v)) {
      for (const x of v)
        walk(x, depth + 1);
      return;
    }
    if (typeof v === "object") {
      const o = v;
      for (const k of ["stack", "errorStack", "message", "error"]) {
        if (typeof o[k] === "string")
          walk(o[k], depth + 1);
        else if (o[k] && typeof o[k] === "object")
          walk(o[k], depth + 1);
      }
      if (typeof o.stack === "string")
        stacks.push(o.stack);
    }
  };
  walk(data, 0);
  const out = new Set;
  for (const s of stacks)
    for (const p of extractPathsFromStack(s))
      out.add(p);
  return [...out];
}
function extractPathsFromStack(stack) {
  const out = new Set;
  for (const m of stack.matchAll(/(?:^|\s|\()((?:\/?(?:[\w.-]+\/)*)?(?:src|app|apps|packages|workers|functions|lib|server)\/[\w./@+-]+\.[cm]?[jt]sx?)(?::\d+)/gm)) {
    let p = (m[1] ?? "").replaceAll("\\", "/");
    if (!p || p.includes("node_modules"))
      continue;
    const hit = p.match(/(?:^|\/)((?:src|app|apps|packages|workers|functions|lib|server)\/[\w./@+-]+\.[cm]?[jt]sx?)$/);
    if (hit?.[1])
      p = hit[1];
    else if (p.startsWith("/"))
      continue;
    out.add(posix.normalize(p));
  }
  return [...out];
}
function captureStem(path) {
  return posix.basename(path).replace(/\.cfreplay\.json$/i, "");
}
function regressionMatchesCapture(testPath, capturePath) {
  const stem = captureStem(capturePath).toLowerCase();
  const base = posix.basename(testPath).toLowerCase();
  if (base.includes(stem) && (base.includes("cfreplay") || base.includes("flaredump")))
    return true;
  if (posix.dirname(testPath) === posix.dirname(capturePath)) {
    if (/\.(cfreplay|flaredump)\.worker\.(test|spec)\./.test(base))
      return true;
  }
  return false;
}
function applyCrashRules(ctx) {
  const rules = crashRulesOf(ctx.config);
  const empty = {
    tests: [],
    edges: [],
    warnings: [],
    fullSweep: [],
    orphanErrors: []
  };
  if (!rules.enabled)
    return empty;
  const files = listFiles(ctx.root);
  const captureGlobs = rules.globs.map(globToRegExp);
  const regGlobs = rules.regressionGlobs.map(globToRegExp);
  const captures = files.filter((f) => matchesAny(f, captureGlobs));
  const regressions = [
    ...new Set([
      ...ctx.allTests.filter((t) => matchesAny(t, regGlobs)),
      ...files.filter((f) => matchesAny(f, regGlobs) && /\.(?:test|spec)\./.test(f))
    ])
  ];
  const seeded = new Set;
  const edges = [];
  const warnings = [];
  const fullSweep = [];
  const orphanErrors = [];
  const pins = readCrashPins(ctx.root);
  const nextPins = rules.pin === "always" ? { ...pins.pins } : {};
  for (const t of regressions)
    seeded.add(t);
  for (const cap of captures) {
    let text = "";
    try {
      text = readFileSync4(join4(ctx.root, cap), "utf8");
    } catch {
      continue;
    }
    const matched = regressions.filter((t) => regressionMatchesCapture(t, cap));
    if (matched.length === 0) {
      const msg = `${cap}: no matching flaredump/cfreplay regression test`;
      if (rules.failOnOrphan === "error")
        orphanErrors.push(msg);
      else if (rules.failOnOrphan === "warn")
        warnings.push(msg);
      continue;
    }
    for (const t of matched)
      seeded.add(t);
    const stackFiles = stackFilesFromCapture(text);
    const over = stackFiles.length > rules.maxAffectedFiles;
    if (over) {
      if (rules.oversize === "full-sweep") {
        fullSweep.push(`crash oversize ${cap} (${stackFiles.length} files > ${rules.maxAffectedFiles})`);
      } else if (rules.oversize === "full-worker") {
        let n = 0;
        for (const main of ctx.workerMains) {
          const tests = ctx.workerTestsForMain(main);
          for (const t of tests) {
            seeded.add(t);
            n++;
          }
        }
        if (n === 0)
          for (const t of ctx.allWorkerTests)
            seeded.add(t);
        edges.push(`cfreplay oversize ${cap} -> worker tests (stack ${stackFiles.length} > ${rules.maxAffectedFiles})`);
      } else {
        warnings.push(`${cap}: stack touches ${stackFiles.length} files (max ${rules.maxAffectedFiles}); seeding matched regressions only`);
      }
    } else {
      edges.push(`cfreplay ${cap} -> ${matched.length} regression test(s)`);
    }
    if (rules.pin === "until-green" || rules.pin === "always") {
      nextPins[cap] = matched;
    }
  }
  if (rules.pin !== "off") {
    for (const [cap, tests] of Object.entries(pins.pins)) {
      for (const t of tests) {
        if (existsSync4(join4(ctx.root, t)))
          seeded.add(t);
      }
      if (rules.pin === "until-green" && !(cap in nextPins) && existsSync4(join4(ctx.root, cap))) {
        nextPins[cap] = tests;
      }
      if (rules.pin === "always")
        nextPins[cap] = tests;
    }
  }
  if (rules.pin === "until-green" || rules.pin === "always") {
    writeCrashPins(ctx.root, { pins: nextPins });
  } else {
    clearCrashPins(ctx.root);
  }
  if (seeded.size)
    edges.push(`crash-ruleset -> ${seeded.size} test(s)`);
  return {
    tests: [...seeded].sort((a, b) => a.localeCompare(b)),
    edges,
    warnings,
    fullSweep,
    orphanErrors
  };
}
var CRASH_PINS_PATH = ".cache/flaregate/crash-pins.json", DEFAULT_REGRESSION = "**/*.{cfreplay,flaredump}.worker.{test,spec}.{ts,tsx,mts,js,mjs}";
var init_crash = __esm(() => {
  init_git();
  init_util();
});

// src/graph.ts
import { existsSync as existsSync5, readFileSync as readFileSync5, realpathSync } from "node:fs";
import { dirname as dirname4, join as join5, posix as posix2, relative } from "node:path";
function makeParseCtx(root) {
  const real = realpathSync.native(root);
  const tsconfig = join5(real, "tsconfig.json");
  const { ResolverFactory } = loadOxcResolver();
  const resolver = new ResolverFactory({
    ...existsSync5(tsconfig) ? { tsconfig: { configFile: tsconfig, references: "auto" } } : {},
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
  const dir = join5(ctx.root, dirname4(file));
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
    result = loadOxcParser().parseSync(file, text);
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
  if (/['"]node:test['"]/.test(text))
    info.usesNodeTest = true;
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
    const dir = posix2.normalize(posix2.join(posix2.dirname(file), prefix.slice(0, slash)));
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
      text = readFileSync5(join5(root, f), "utf8");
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
        const name = posix2.basename(t);
        if (posix2.dirname(t) === g.dir && name.startsWith(g.prefix) && name.endsWith(g.suffix)) {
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
var EMPTY_INFO = () => ({
  imports: [],
  usesCloudflareRuntime: false,
  usesWorkerEntry: false,
  usesNodeTest: false,
  unresolved: [],
  isModule: false,
  dynamicGlobs: [],
  dynamicOpaque: false
}), REQUIRE_RE, WORKER_ENTRY_RES, isBareRuntime = (s) => s.startsWith("cloudflare:"), isLocalLike = (s) => s.startsWith(".") || s.startsWith("/") || s.startsWith("@/") || s.startsWith("~") || s.startsWith("#");
var init_graph = __esm(() => {
  init_git();
  init_oxc();
  init_util();
  REQUIRE_RE = /require\(\s*['"]([^'"]+)['"]\s*\)/g;
  WORKER_ENTRY_RES = [
    /import\s*\{[^}]*\bSELF\b[^}]*\}\s*from\s*['"]cloudflare:test['"]/,
    /import\s*\{[^}]*\bexports\b[^}]*\}\s*from\s*['"]cloudflare:workers['"]/
  ];
});

// src/workspace.ts
import { spawnSync as spawnSync2 } from "node:child_process";
import { existsSync as existsSync6, readdirSync, readFileSync as readFileSync6 } from "node:fs";
import { join as join6, posix as posix3, relative as relative2 } from "node:path";
function readPkg(dir) {
  try {
    return JSON.parse(readFileSync6(join6(dir, "package.json"), "utf8"));
  } catch {
    return {};
  }
}
function workspaceDirs(root) {
  const pkg = readPkg(root);
  let globs = Array.isArray(pkg.workspaces) ? pkg.workspaces : pkg.workspaces?.packages ?? [];
  const pnpm = join6(root, "pnpm-workspace.yaml");
  if (globs.length === 0 && existsSync6(pnpm)) {
    globs = [...readFileSync6(pnpm, "utf8").matchAll(/^\s*-\s*['"]?([^'"\n#]+?)['"]?\s*$/gm)].map((m) => m[1]);
  }
  const out = new Set;
  for (const g of globs) {
    if (g.startsWith("!"))
      continue;
    const clean = g.replace(/^\.\//, "").replace(/\/$/, "");
    const m = /^(.*?)\/\*\*?$/.exec(clean);
    const dirs = m ? (() => {
      try {
        return readdirSync(join6(root, m[1]), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => posix3.join(m[1], d.name));
      } catch {
        return [];
      }
    })() : [clean];
    for (const d of dirs)
      if (existsSync6(join6(root, d, "package.json")))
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
function hasEslintConfig(root) {
  return ESLINT_CONFIGS.some((f) => existsSync6(join6(root, f)));
}
function monorepoPackageDirs(root) {
  const out = [];
  for (const top of ["packages", "apps", "worker", "workers"]) {
    const base = join6(root, top);
    if (!existsSync6(base))
      continue;
    if (top === "worker" || top === "workers") {
      if (existsSync6(join6(base, "package.json")))
        out.push(top);
      continue;
    }
    try {
      for (const e of readdirSync(base, { withFileTypes: true })) {
        if (e.isDirectory() && existsSync6(join6(base, e.name, "package.json")))
          out.push(posix3.join(top, e.name));
      }
    } catch {}
  }
  return out.sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
}
function eslintSearchDirs(root) {
  return [root, ...monorepoPackageDirs(root).map((d) => join6(root, d))];
}
function detectLinter(root, config) {
  if (config.lint !== "auto")
    return config.lint;
  return eslintSearchDirs(root).some((d) => hasEslintConfig(d)) ? "eslint" : "biome";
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
function packageScriptEnv(root, scriptPrefix = "test") {
  const env = {};
  for (const [k, v] of Object.entries(readPkg(root).scripts ?? {})) {
    if (!k.startsWith(scriptPrefix) || typeof v !== "string")
      continue;
    const m = /^(?:(?:[A-Za-z_][A-Za-z0-9_]*=[^\s]+)\s+)+/.exec(v);
    if (!m)
      continue;
    for (const part of m[0].trim().split(/\s+/)) {
      const eq = part.indexOf("=");
      if (eq > 0)
        env[part.slice(0, eq)] = part.slice(eq + 1);
    }
  }
  return env;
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
var ESLINT_CONFIGS;
var init_workspace = __esm(() => {
  init_util();
  ESLINT_CONFIGS = [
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
});

// src/plan.ts
import { existsSync as existsSync7, mkdirSync as mkdirSync3, readdirSync as readdirSync2, readFileSync as readFileSync7, writeFileSync as writeFileSync3 } from "node:fs";
import { join as join7, posix as posix4 } from "node:path";
function peelNodeTests(listed, modules) {
  const bun = [];
  const worker = [];
  const projects = {};
  for (const [f, project] of [...listed].sort(([a], [b]) => cmp(a, b))) {
    if (modules.get(f)?.usesNodeTest)
      bun.push(f);
    else {
      worker.push(f);
      projects[f] = project;
    }
  }
  return { bun, worker, projects };
}
function findWranglerConfigs(root) {
  const out = [];
  const walk = (dir, rel) => {
    let entries;
    try {
      entries = readdirSync2(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name === "node_modules" || e.name === ".git")
        continue;
      const childRel = rel ? posix4.join(rel, e.name) : e.name;
      if (e.isDirectory())
        walk(join7(dir, e.name), childRel);
      else if (e.isFile() && WRANGLER_NAME_SET.has(e.name))
        out.push(childRel);
    }
  };
  walk(root, "");
  return out.sort((a, b) => a.split("/").length - b.split("/").length || cmp(a, b));
}
function findWranglerTemplates(root) {
  const out = [];
  const walk = (dir, rel) => {
    let entries;
    try {
      entries = readdirSync2(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name === "node_modules" || e.name === ".git")
        continue;
      const childRel = rel ? posix4.join(rel, e.name) : e.name;
      if (e.isDirectory())
        walk(join7(dir, e.name), childRel);
      else if (e.isFile() && WRANGLER_TEMPLATE_RE.test(e.name))
        out.push(childRel);
    }
  };
  walk(root, "");
  return out.sort(cmp);
}
function readWrangler(root, rel) {
  const text = readFileSync7(join7(root, rel), "utf8");
  const dir = posix4.dirname(rel);
  const at = (m) => posix4.normalize(posix4.join(dir, m));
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
    return { run: config.dryRun.filter((f) => existsSync7(join7(root, f))), skipped: [] };
  const run = [];
  const skipped = [];
  for (const f of wranglerConfigs(root, config)) {
    let assets;
    try {
      if (!f.endsWith(".toml"))
        assets = parseJsonc(readFileSync7(join7(root, f), "utf8")).assets;
    } catch {}
    if (assets && (!assets.directory || !existsSync7(join7(root, posix4.dirname(f), assets.directory))))
      skipped.push(`${f} (assets not built)`);
    else
      run.push(f);
  }
  if (run.length === 0 && skipped.length === 0) {
    const templates = findWranglerTemplates(root);
    if (templates.length)
      skipped.push(`wrangler only as template (${templates.join(", ")}); copy to wrangler.toml/json before dry-run`);
  }
  return { run, skipped };
}
function wranglerConfigs(root, config) {
  if (config.wranglerConfigs)
    return config.wranglerConfigs.filter((f) => existsSync7(join7(root, f)));
  const names = new Set(WRANGLER_NAMES);
  const fromGit = listFiles(root).filter((f) => names.has(posix4.basename(f)) && !f.split("/").includes("node_modules"));
  return [...new Set([...fromGit, ...findWranglerConfigs(root)])].sort((a, b) => a.split("/").length - b.split("/").length || cmp(a, b));
}
function findDeletedImporters(root, base, graph, deleted) {
  const out = new Set;
  const cands = new Set;
  const stems = new Set;
  for (const d of deleted) {
    const noExt = stripExt(d);
    cands.add(noExt);
    if (posix4.basename(noExt) === "index")
      cands.add(posix4.dirname(noExt));
    let stem = posix4.basename(noExt);
    if (stem === "index")
      stem = posix4.basename(posix4.dirname(noExt));
    if (stem && stem !== ".")
      stems.add(stem);
  }
  for (const [f, info] of graph.modules) {
    for (const spec of info.unresolved) {
      if (!spec.startsWith("."))
        continue;
      const t = posix4.normalize(posix4.join(posix4.dirname(f), spec));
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
function onlyInertPkgChange(root, base, path) {
  const before = trySh("git", ["show", `${base}:${path}`], root);
  if (before === null)
    return false;
  try {
    const a = JSON.parse(before);
    const b = JSON.parse(readFileSync7(join7(root, path), "utf8"));
    for (const k of INERT_PKG_KEYS) {
      delete a[k];
      delete b[k];
    }
    return canon(a) === canon(b);
  } catch {
    return false;
  }
}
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
  const { graph } = buildGraph(root, config);
  const fullGlobs = config.fullSweep.map(globToRegExp);
  const fullSweep = [];
  for (const p of affected) {
    if (!matchesAny(p, fullGlobs))
      continue;
    if (posix4.basename(p) === "package.json" && onlyInertPkgChange(root, base, p))
      continue;
    fullSweep.push(`changed ${p}`);
  }
  for (const p of deletedSet)
    if (matchesAny(p, fullGlobs))
      fullSweep.push(`deleted ${p}`);
  const deleted = sorted(deletedSet);
  const deletedImporters = findDeletedImporters(root, base, graph, deleted);
  const testGlobs = config.tests.map(globToRegExp);
  const workerGlobs = config.workerTests.map(globToRegExp);
  const seeds = [...affected].filter((p) => graph.reverse.has(p));
  if (affected.size > 0) {
    for (const [f, info] of graph.modules) {
      if (info.dynamicOpaque && !matchesAny(f, testGlobs))
        seeds.push(f);
    }
  }
  for (const f of deletedImporters)
    seeds.push(f);
  const cone = closure(seeds, graph.reverse);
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
      if (posix4.dirname(t) === posix4.dirname(a) || inTestDir(t))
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
            const text = readFileSync7(join7(root, f), "utf8");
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
  const workerMains = workers.map((w) => w.main).filter((m) => !!m);
  const crash = applyCrashRules({
    root,
    config,
    allTests: allTestFiles,
    workerMains,
    allWorkerTests: workerAll,
    workerTestsForMain: (main) => {
      const mainFile = [
        main,
        ...[".ts", ".tsx", ".js", ".mjs"].map((e) => stripExt(main) + e)
      ].find((f) => graph.files.has(f));
      if (!mainFile)
        return workerAll;
      const mainClosure = fwdClosure(mainFile);
      return workerAll.filter((t) => [...fwdClosure(t)].some((f) => mainClosure.has(f) || f === mainFile));
    }
  });
  for (const t of crash.tests)
    infected.add(t);
  runtimeEdges.push(...crash.edges);
  fullSweep.push(...crash.fullSweep);
  const mode = fullSweep.length > 0 || infected.size > config.fullSweepThreshold ? "full" : "infected";
  const chosen = mode === "full" ? new Set(allTestFiles) : infected;
  const lintable = (p) => BIOME_EXT.test(p) && existsSync7(join7(root, p));
  const lintFiles = sorted(new Set([...affected, ...cone].filter(lintable)));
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
      const peeled = peelNodeTests(listed, graph.modules);
      projects = peeled.projects;
      allTests = { bun: peeled.bun, worker: peeled.worker };
      tests = {
        bun: mode === "full" ? peeled.bun : peeled.bun.filter((t) => infected.has(t)),
        worker: mode === "full" ? peeled.worker : peeled.worker.filter((t) => infected.has(t))
      };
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
    const includeRoot = mode === "full" || [...affected].some((f) => !wsDirs.some((w) => f.startsWith(`${w}/`)));
    workspaces = {
      all: wsDirs,
      affected: mode === "full" ? wsDirs : sorted(hit),
      includeRoot
    };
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
    ...crash.warnings.length ? { crashWarnings: crash.warnings } : {},
    ...crash.orphanErrors.length ? { crashOrphans: crash.orphanErrors } : {},
    tests,
    allTests,
    lintFiles,
    runner,
    ...projects ? { projects } : {},
    ...workspaces ? { workspaces } : {}
  };
  if (opts.write !== false) {
    const out = join7(root, PLAN_PATH);
    mkdirSync3(join7(out, ".."), { recursive: true });
    writeFileSync3(out, `${JSON.stringify(plan, null, 2)}
`);
  }
  return plan;
}
var BIOME_EXT, STRIP_EXT, stripExt = (p) => p.replace(STRIP_EXT, ""), cmp = (a, b) => a < b ? -1 : a > b ? 1 : 0, sorted = (s) => [...s].sort(cmp), WRANGLER_NAMES, WRANGLER_NAME_SET, WRANGLER_TEMPLATE_RE, INERT_PKG_KEYS, canon = (v) => JSON.stringify(v, (_k, x) => x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => cmp(a, b))) : x), testStem = (p) => posix4.basename(p).replace(/\.(?:test|spec)\.[^.]+$/, "").replace(/\.worker$/, ""), srcStem = (p) => posix4.basename(p).replace(/\.[^.]+$/, ""), inTestDir = (p) => p.split("/").some((s) => /^(?:tests?|__tests__)$/.test(s));
var init_plan = __esm(() => {
  init_config();
  init_crash();
  init_git();
  init_graph();
  init_util();
  init_workspace();
  BIOME_EXT = /\.(?:[cm]?[jt]sx?|json|jsonc|css|graphql|html|vue|svelte|astro)$/;
  STRIP_EXT = /\.(?:d\.ts|[cm]?[jt]sx?|json)$/;
  WRANGLER_NAMES = ["wrangler.jsonc", "wrangler.json", "wrangler.toml"];
  WRANGLER_NAME_SET = new Set(WRANGLER_NAMES);
  WRANGLER_TEMPLATE_RE = /^wrangler\.(?:toml|jsonc?)\.(?:template|example|sample)$/i;
  INERT_PKG_KEYS = [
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
});

// src/commands/init.ts
import { spawnSync as spawnSync3 } from "node:child_process";
import {
  appendFileSync,
  copyFileSync,
  existsSync as existsSync8,
  mkdirSync as mkdirSync4,
  readFileSync as readFileSync8,
  writeFileSync as writeFileSync4
} from "node:fs";
import { dirname as dirname5, join as join8 } from "node:path";
import { fileURLToPath } from "node:url";
function templatesDir() {
  let dir = dirname5(fileURLToPath(import.meta.url));
  for (let i = 0;i < 5; i++) {
    const cand = join8(dir, "templates");
    if (existsSync8(join8(cand, "biome.json")))
      return cand;
    dir = dirname5(dir);
  }
  throw new Error("flaregate: templates directory not found");
}
function backup(file) {
  let target = `${file}.bak`;
  for (let n = 1;existsSync8(target); n++)
    target = `${file}.bak.${n}`;
  copyFileSync(file, target);
  return target;
}
function writeSafe(file, content) {
  const exists = existsSync8(file);
  if (exists && readFileSync8(file, "utf8") === content)
    return "unchanged";
  if (exists)
    backup(file);
  mkdirSync4(dirname5(file), { recursive: true });
  writeFileSync4(file, content);
  return exists ? "updated" : "created";
}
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
function isWorkspaceRoot(root) {
  if (existsSync8(join8(root, "pnpm-workspace.yaml")))
    return true;
  try {
    const pkg = JSON.parse(readFileSync8(join8(root, "package.json"), "utf8"));
    return pkg.workspaces != null;
  } catch {
    return false;
  }
}
function installDevArgs(pm, root, specs) {
  if (pm === "pnpm" && isWorkspaceRoot(root))
    return ["pnpm", "add", "-Dw", ...specs];
  const base = INSTALL_CMD[pm];
  return [...base, ...specs];
}
function detectPackageManager(root) {
  try {
    const pkg = JSON.parse(readFileSync8(join8(root, "package.json"), "utf8"));
    const name = pkg.packageManager?.split("@")[0];
    if (name === "bun" || name === "pnpm" || name === "yarn" || name === "npm")
      return name;
  } catch {}
  const has = (f) => existsSync8(join8(root, f));
  if (has("bun.lock") || has("bun.lockb"))
    return "bun";
  if (has("pnpm-lock.yaml"))
    return "pnpm";
  if (has("yarn.lock"))
    return "yarn";
  return "npm";
}
function hasHook(list, command) {
  if (!Array.isArray(list))
    return false;
  return list.some((e) => isObj(e) && Array.isArray(e.hooks) && e.hooks.some((h) => isObj(h) && h.command === command));
}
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
  const text = readFileSync8(file, "utf8");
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
  const bin = join8(root, "node_modules", "@biomejs", "biome", "bin", "biome");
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
function findNestedPackageDirs(root) {
  const out = new Set(monorepoPackageDirs(root));
  for (const w of findWranglerConfigs(root)) {
    const d = dirname5(w).replace(/\\/g, "/");
    if (d !== "." && existsSync8(join8(root, d, "package.json")))
      out.add(d);
  }
  return [...out].sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
}
function runInit(root, opts) {
  const items = [];
  const add = (status, text) => {
    items.push({ status, text });
  };
  const pkgPath = join8(root, "package.json");
  if (!existsSync8(pkgPath)) {
    const nested = findNestedPackageDirs(root);
    if (!nested.length)
      throw new Error("flaregate init: no package.json in the repo root (and no nested Worker package found)");
    const name = root.replace(/\\/g, "/").split("/").filter(Boolean).pop() || "app";
    writeFileSync4(pkgPath, `${JSON.stringify({ name, private: true, workspaces: nested }, null, 2)}
`);
    add("done", `scaffolded root package.json (repo had none) with workspaces: ${nested.join(", ")}`);
  }
  const gateNames = { check: "check", ship: "ship", verify: "verify" };
  {
    const text = readFileSync8(pkgPath, "utf8");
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
      if (typeof cur === "string" && !GATE_SCRIPT.test(cur)) {
        wanted[`fg:${k}`] = wanted[k];
        delete wanted[k];
      }
    }
    for (const k of ["check", "ship", "verify"])
      gateNames[k] = k in wanted ? k : `fg:${k}`;
    for (const [k, v] of Object.entries(wanted)) {
      const ours = k in scripts && typeof scripts[k] === "string" && (k === "flaregate" ? isRunner(scripts[k]) : GATE_SCRIPT.test(scripts[k]));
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
      add("done", "package.json: removed the flaregate dependency (it now runs via bunx)");
    if (kept.length)
      add("skipped", `package.json scripts kept (already defined): ${kept.join(", ")}`);
    if (gateNames.check.startsWith("fg:"))
      add("note", `EXISTING "check" script kept — agents must run \`bun run ${gateNames.check}\` (and \`bun run ${gateNames.ship}\`), never the legacy check`);
    if (isObj(pkg.overrides) || isObj(pkg.resolutions) || isObj(pkg.pnpm) && isObj(pkg.pnpm.overrides))
      add("note", "package overrides detected: use `bun run flaregate` (not bare `npx`/`bunx`) — overrides can make npx fail with EOVERRIDE");
  }
  {
    const pkg = JSON.parse(readFileSync8(pkgPath, "utf8"));
    const have = (n) => isObj(pkg.dependencies) && (n in pkg.dependencies) || isObj(pkg.devDependencies) && (n in pkg.devDependencies);
    const haveTypescriptAnywhere = () => {
      if (have("typescript"))
        return true;
      for (const d of workspaceDirs(root)) {
        try {
          const w = JSON.parse(readFileSync8(join8(root, d, "package.json"), "utf8"));
          if (isObj(w.dependencies) && "typescript" in w.dependencies || isObj(w.devDependencies) && "typescript" in w.devDependencies)
            return true;
        } catch {}
      }
      return false;
    };
    const cfg = loadConfig(root);
    const skip = new Set;
    if (detectLinter(root, cfg) !== "biome")
      skip.add("@biomejs/biome");
    if (detectTestRunner(root, cfg) === "vitest" || have("@cloudflare/vitest-pool-workers"))
      skip.add("@cloudflare/vitest-plugin");
    if (haveTypescriptAnywhere())
      skip.add("typescript");
    const missing = DEV_DEPS.filter((d) => !have(d.name) && !skip.has(d.name));
    if (!opts.install)
      add("skipped", `install skipped (--no-install). Needed: ${missing.map((m) => m.spec).join(" ") || "nothing"}`);
    else if (missing.length === 0)
      add("skipped", "devDependencies already installed");
    else {
      const pm = detectPackageManager(root);
      const argv = installDevArgs(pm, root, missing.map((m) => m.spec));
      const [cmd, ...pmArgs] = argv;
      const r = spawnSync3(cmd, pmArgs, {
        cwd: root,
        stdio: "inherit",
        shell: process.platform === "win32"
      });
      add(r.status === 0 ? "done" : "note", r.status === 0 ? `installed with ${pm}: ${missing.map((m) => m.spec).join(", ")}` : `${pm} install failed; install the devDependencies manually`);
    }
    const nm = (n) => existsSync8(join8(root, "node_modules", n)) || have(n);
    add("note", nm("wrangler-doctor") ? "wrangler-doctor detected; ship will run it" : "wrangler-doctor not installed (optional)");
    if (nm("@cloudflare/vitest-pool-workers")) {
      add("note", "@cloudflare/vitest-pool-workers found. Migrate with: npx @cloudflare/codemods vitest:pool-workers-to-vitest-plugin");
    }
  }
  if (detectLinter(root, loadConfig(root)) !== "biome")
    add("skipped", "biome.json not written (the repo lints with ESLint, or lint is off)");
  else {
    const file = join8(root, "biome.json");
    const consumerBiome = (raw) => {
      const o = parseJsonc(raw);
      delete o.root;
      return `${JSON.stringify(o, null, 2)}
`;
    };
    const tpl = consumerBiome(readTemplate("biome.json"));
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
      const text = readFileSync8(file, "utf8");
      const cur = parseJsonc(text);
      const next = structuredClone(cur);
      mergeMissing(next, parseJsonc(tpl));
      delete next.root;
      const linter = ensureObj(next, "linter");
      const rules = ensureObj(linter, "rules");
      const nursery = ensureObj(rules, "nursery");
      nursery.noFloatingPromises = "error";
      const domains = ensureObj(linter, "domains");
      domains.types = "all";
      const files = ensureObj(next, "files");
      const includes = Array.isArray(files.includes) ? files.includes : ["**"];
      const extra = BIOME_DENY_INCLUDES.filter((g) => !includes.includes(g));
      if (extra.length)
        files.includes = [...includes, ...extra];
      const changed = writeJsonIfChanged(file, cur, next, detectIndent(text));
      add(changed ? "done" : "skipped", changed ? "biome.json merged (backup: biome.json.bak)" : "biome.json already up to date");
    }
  }
  {
    const found = findWranglerConfigs(root);
    const wr = found[0] ?? WRANGLER_NAMES.find((n) => existsSync8(join8(root, n)));
    const templates = findWranglerTemplates(root);
    if (!wr && templates.length)
      add("note", `wrangler config only as template (${templates.join(", ")}): copy to wrangler.toml/json before ship dry-run`);
    const hasVitest = ["ts", "mts", "js", "mjs"].some((e) => existsSync8(join8(root, `vitest.config.${e}`)));
    if (hasVitest)
      add("skipped", "vitest.config already exists (not modified)");
    else if (!wr)
      add("skipped", "vitest.config.ts not written (no wrangler config found)");
    else if (!hasWorkerTests(root))
      add("skipped", "vitest.config.ts not written (no worker tests yet; re-run init after adding *.worker.test.ts)");
    else {
      writeFileSync4(join8(root, "vitest.config.ts"), readTemplate("vitest.config.ts").replaceAll("wrangler.jsonc", wr));
      add("done", `vitest.config.ts created (wrangler config: ${wr})`);
    }
  }
  {
    const file = join8(root, ".claude", "settings.json");
    const text = existsSync8(file) ? readFileSync8(file, "utf8") : "{}";
    const cur = parseJsonc(text);
    const next = structuredClone(cur);
    const hooks = ensureObj(next, "hooks");
    const stop = (Array.isArray(hooks.Stop) ? hooks.Stop : []).filter((e) => !LEGACY_STOP.some((c) => hasHook([e], c)));
    if (!hasHook(stop, CLAUDE_STOP))
      stop.push({ hooks: [{ type: "command", command: CLAUDE_STOP, timeout: 600 }] });
    hooks.Stop = stop;
    const changed = writeJsonIfChanged(file, cur, next, detectIndent(text));
    add(changed ? "done" : "skipped", changed ? ".claude/settings.json hooks merged" : ".claude/settings.json hooks already present");
    add("note", `Other agents (Cursor, OpenCode, OpenRouter tools): run \`bun run flaregate -- hook check\` after edits (exit 0/1); follow AGENTS.md for check/ship/verify`);
  }
  {
    const wf = join8(root, ".github", "workflows", "flaregate.yml");
    if (existsSync8(wf))
      add("note", `.github/workflows/flaregate.yml is obsolete (ship is local-only): delete it; use \`bun run ${gateNames.ship}\` locally and \`bun run ${gateNames.verify}\` after push`);
    const gate = join8(root, "scripts", "ci-gate.mjs");
    if (existsSync8(gate) && readFileSync8(gate, "utf8").includes("flaregate"))
      add("note", "scripts/ci-gate.mjs runs flaregate inside Workers Builds: delete it and remove it from the build command (flaregate is dev-side only)");
  }
  if (spawnSync3("git", ["check-ignore", "-q", ".claude/settings.json"], { cwd: root }).status === 0)
    add("note", ".claude/settings.json is gitignored, so the stop hook stays local: un-ignore it (e.g. `.claude/*` + `!.claude/settings.json`) to share it");
  {
    const a = upsertBlock(join8(root, "AGENTS.md"), readTemplate("AGENTS-SNIPPET.md").replaceAll("{{check}}", gateNames.check).replaceAll("{{ship}}", gateNames.ship).replaceAll("{{verify}}", gateNames.verify), true);
    add(a === "unchanged" ? "skipped" : "done", `AGENTS.md ${a}`);
    if (existsSync8(join8(root, "CLAUDE.md")) && !readFileSync8(join8(root, "CLAUDE.md"), "utf8").includes("AGENTS.md")) {
      add("note", "CLAUDE.md does not reference AGENTS.md: add `@AGENTS.md` to it so Claude Code reads the flaregate rules");
    }
  }
  {
    const file = join8(root, ".gitignore");
    const text = existsSync8(file) ? readFileSync8(file, "utf8") : "";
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
var BIOME_DENY_INCLUDES, REPO_SPEC = "github:kanchingyg/flaregate", TARBALL = "https://codeload.github.com/kanchingyg/flaregate/tar.gz/", runner = (ref = "main") => {
  const pin = /^[0-9a-f]{40}$/.test(ref) ? ref.slice(0, 12) : ref;
  return `npx -y --package=${REPO_SPEC}#${pin} flaregate`;
}, isRunner = (s) => (s.includes(REPO_SPEC) || s.includes(TARBALL)) && (/^(?:bunx|npx) -y /.test(s) || s.includes("--package=")), readTemplate = (name) => readFileSync8(join8(templatesDir(), name), "utf8"), isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v), GATE_SCRIPT, scriptsFor = (ref) => ({
  flaregate: runner(ref),
  check: "bun run --silent flaregate -- check",
  ship: "bun run --silent flaregate -- ship",
  verify: "bun run --silent flaregate -- verify",
  typecheck: "tsc --noEmit",
  lint: "biome check .",
  "test:worker": "vitest run .worker."
}), DEV_DEPS, INSTALL_CMD, CLAUDE_STOP = "bun run --silent flaregate -- hook stop", LEGACY_STOP, BLOCK_BEGIN = "<!-- flaregate:begin -->", BLOCK_END = "<!-- flaregate:end -->", BLOCK_RE, BUG_GROUPS;
var init_init = __esm(() => {
  init_config();
  init_plan();
  init_util();
  init_workspace();
  BIOME_DENY_INCLUDES = [
    "!**/worker-configuration.d.ts",
    "!**/.wrangler",
    "!**/.react-router",
    "!**/.react-router/**",
    "!**/dist",
    "!**/dist/**"
  ];
  GATE_SCRIPT = /^(?:flaregate |(?:bun|npm) run (?:-s|--silent) flaregate -- )/;
  DEV_DEPS = [
    { name: "typescript", spec: "typescript@7" },
    { name: "@biomejs/biome", spec: "@biomejs/biome@2.6.10" },
    { name: "wrangler", spec: "wrangler" },
    { name: "vitest", spec: "vitest@5" },
    { name: "@cloudflare/vitest-plugin", spec: "@cloudflare/vitest-plugin" }
  ];
  INSTALL_CMD = {
    bun: ["bun", "add", "-d"],
    pnpm: ["pnpm", "add", "-D"],
    yarn: ["yarn", "add", "-D"],
    npm: ["npm", "install", "-D"]
  };
  LEGACY_STOP = [
    "npx --no-install flaregate hook stop",
    "npm run -s flaregate -- hook stop",
    "bun run -s flaregate -- hook stop"
  ];
  BLOCK_RE = /<!-- flaregate:(?:begin|start) -->[\s\S]*?<!-- flaregate:end -->\n?/g;
  BUG_GROUPS = new Set(["correctness", "suspicious", "security"]);
});

// src/report.ts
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
var mark = (r) => !r ? "–" : r.skipped ? "–" : r.warn ? "!" : r.ok ? "✓" : "✗", ANSI, stripAnsi = (s) => s.replace(ANSI, ""), NOISE, DIAGNOSTIC, jsonSteps = (results) => results.map((r) => ({
  name: r.name,
  ok: r.ok,
  skipped: !!r.skipped,
  ms: Math.round(r.ms),
  errors: r.ok && !r.warn ? [] : distill(r.output, Number.POSITIVE_INFINITY).errors,
  fixes: r.ok && !r.warn ? [] : r.fixes ?? []
}));
var init_report = __esm(() => {
  init_util();
  ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;
  NOISE = [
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
  DIAGNOSTIC = /(?:[\w./\\@-]+\.[a-z]{1,5}[:(]\d+(?:[:,]\d+)?\)?)|\(fail\)|✗|×|\bFAIL\b|\berror\b|\bTS\d{4}\b|AssertionError|Expected|Received/i;
});

// src/runner.ts
import { existsSync as existsSync9, mkdirSync as mkdirSync5, readFileSync as readFileSync9, realpathSync as realpathSync2 } from "node:fs";
import { createRequire as createRequire3 } from "node:module";
import { availableParallelism } from "node:os";
import { dirname as dirname6, join as join9, posix as posix5 } from "node:path";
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
async function runFiles(name, cmd, args, files, cwd, env) {
  const results = [];
  for (const chunk of chunkArgs(files))
    results.push(await run(name, cmd, [...args, ...chunk], { cwd, ...env ? { env } : {} }));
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
function readRootTsShape(root) {
  const file = join9(root, "tsconfig.json");
  if (!existsSync9(file))
    return { kind: "missing", projects: [] };
  let cfg;
  try {
    cfg = parseJsonc(readFileSync9(file, "utf8"));
  } catch {
    return { kind: "unreadable", projects: ["tsconfig.json"] };
  }
  const hasFiles = Array.isArray(cfg.files) && cfg.files.length > 0;
  const hasInclude = Array.isArray(cfg.include) && cfg.include.length > 0;
  const refs = cfg.references ?? [];
  const emptyList = Array.isArray(cfg.files) && cfg.files.length === 0 && !cfg.include || Array.isArray(cfg.include) && cfg.include.length === 0 && !cfg.files?.length;
  if (refs.length && (emptyList || !hasFiles && !hasInclude)) {
    const out = [];
    for (const r of refs) {
      if (!r.path)
        continue;
      const rel = posix5.normalize(toPosix(r.path).replace(/^\.\//, ""));
      out.push(rel.endsWith(".json") ? rel : posix5.join(rel, "tsconfig.json"));
    }
    return {
      kind: "solution",
      projects: out.filter((p) => existsSync9(join9(root, p)))
    };
  }
  if (!hasFiles && !hasInclude && refs.length === 0) {
    const ext = cfg.extends;
    if (typeof ext === "string" && (ext.startsWith("./") || ext.startsWith("../"))) {
      const rel = posix5.normalize(toPosix(ext).replace(/^\.\//, ""));
      const target = rel.endsWith(".json") ? rel : `${rel}.json`;
      if (existsSync9(join9(root, target)))
        return { kind: "stub", projects: [target] };
    }
    return { kind: "stub", projects: [] };
  }
  return { kind: "project", projects: ["tsconfig.json"] };
}
function rootTsProjects(root) {
  return readRootTsShape(root).projects;
}
async function tscSolutionBuild(root) {
  const bin = resolveTsc(root, root);
  if (!bin)
    return fail("tsc", "typescript is not installed (run: flaregate init)");
  const r = await run("tsc", node, [bin, "-b", "--pretty", "false", "--noEmit"], { cwd: root });
  if (!r.ok && /composite|referenced project must/i.test(r.output))
    return tscProjects(root, rootTsProjects(root), {});
  return r;
}
function typecheck(root, opts = {}) {
  const shape = readRootTsShape(root);
  if (shape.kind === "missing")
    return Promise.resolve(skipped("tsc", "no tsconfig.json"));
  if (shape.kind === "solution")
    return tscSolutionBuild(root);
  return tscProjects(root, shape.projects, opts);
}
function bunTests(root, files, allBunFiles) {
  const list = files === "all" ? allBunFiles : files;
  if (list.length === 0)
    return Promise.resolve(skipped("bun", "no bun tests"));
  const args = list.map((f) => f.startsWith("./") ? f : `./${f}`);
  return runFiles("bun", "bun", ["test"], args, root, packageScriptEnv(root));
}
function workerTests(root, files) {
  if (files.length === 0)
    return Promise.resolve(skipped("worker", "no worker tests"));
  const bin = resolveBin(root, "vitest", "vitest");
  if (!bin) {
    return Promise.resolve(fail("worker", `vitest is not installed, but worker tests exist.
` + "Install it: npm install -D vitest@5 @cloudflare/vitest-plugin (or run: flaregate init)"));
  }
  return runFiles("worker", node, [bin, "run"], files, root, packageScriptEnv(root));
}
function optionalBin(root, step, pkg, bin, args) {
  const path = resolveBin(root, pkg, bin);
  if (!path)
    return Promise.resolve(skipped(step, "not installed (optional)"));
  return run(step, node, [path, ...args], { cwd: root });
}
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
    const out = join9(root, ".cache/flaregate/dry-run", String(i));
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
  if (opts.includeRoot && readRootTsShape(root).kind === "solution")
    return tscSolutionBuild(root);
  const targets = dirs.map((d) => posix5.join(d, "tsconfig.json")).filter((p) => existsSync9(join9(root, p)));
  if (opts.includeRoot) {
    for (const p of rootTsProjects(root))
      if (!targets.includes(p))
        targets.unshift(p);
  }
  return tscProjects(root, targets, opts);
}
async function tscProjects(root, projects, opts = {}) {
  if (projects.length === 0)
    return skipped("tsc", "no affected project with a tsconfig.json");
  const bin = resolveTsc(root, root);
  if (!bin)
    return fail("tsc", "typescript is not installed (run: flaregate init)");
  const cacheDir = join9(root, ".cache/flaregate/tsc");
  if (opts.incremental)
    mkdirSync5(cacheDir, { recursive: true });
  const start = performance.now();
  const results = [];
  const queue = [...projects];
  const width = Math.max(1, Math.min(availableParallelism() - 1, 6));
  await Promise.all(Array.from({ length: width }, async () => {
    for (let p = queue.shift();p !== undefined; p = queue.shift()) {
      const dir = posix5.dirname(p);
      const cwd = join9(root, dir);
      const wsBin = resolveTsc(cwd, root) ?? bin;
      const args = [wsBin, "--noEmit", "--pretty", "false", "-p", posix5.basename(p)];
      if (opts.incremental) {
        const id = p.replace(/[^A-Za-z0-9._-]+/g, "__");
        args.push("--incremental", "true", "--tsBuildInfoFile", join9(cacheDir, `${id}.tsbuildinfo`));
      }
      const r = await run("tsc", node, args, { cwd });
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
  const env = packageScriptEnv(root);
  for (const [p, fs] of byProject) {
    const args = [bin, "run", ...p ? ["--project", p] : []];
    const all = files === "all";
    results.push(all ? await run("vitest", node, args, { cwd: root, env }) : await runFiles("vitest", node, args, fs.map((f) => join9(root, f)), root, env));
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
  for (let d = dir;; d = dirname6(d)) {
    const link = join9(d, "node_modules", ".bin", "tsc");
    if (existsSync9(link)) {
      try {
        const real = realpathSync2(link);
        if (!real.endsWith(".cmd") && !readFileSync9(real, "utf8").startsWith("#!/bin/sh"))
          return real;
      } catch {}
    }
    if (d === root || dirname6(d) === d)
      break;
  }
  const meta = resolveBin(dir, "typescript", "tsc");
  if (meta)
    return meta;
  return resolveAnyBin(dir, "typescript");
}
function resolveAnyBin(dir, pkg) {
  try {
    const pj = createRequire3(join9(dir, "package.json")).resolve(`${pkg}/package.json`);
    const meta = JSON.parse(readFileSync9(pj, "utf8"));
    const rel = typeof meta.bin === "string" ? meta.bin : Object.values(meta.bin ?? {})[0];
    return rel ? join9(dirname6(pj), rel) : null;
  } catch {
    return null;
  }
}
var fail = (name, output) => ({
  name,
  ok: false,
  missing: true,
  ms: 0,
  output
}), node = "node", MAX_ARG_CHARS = 6000, wranglerDoctor = (root) => optionalBin(root, "doctor", "wrangler-doctor", "wrangler-doctor", ["--strict"]), exportsShadow = (root) => optionalBin(root, "shadow", "exports-shadow", "exports-shadow", []), ESLINT_EXT, vitestListFailed = () => ({
  name: "vitest",
  ok: false,
  ms: 0,
  output: "vitest list failed: run `npx vitest list` to see why (tests were not run)"
});
var init_runner = __esm(() => {
  init_util();
  init_workspace();
  ESLINT_EXT = /\.(?:[cm]?[jt]sx?)$/;
});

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
      includeRoot: plan.workspaces.includeRoot,
      incremental: true
    }) : typecheck(root, { incremental: true }),
    ...plan.runner === "vitest" && !plan.projects ? [Promise.resolve(vitestListFailed())] : plan.projects ? [
      ...plan.tests.bun.length ? [bunTests(root, plan.tests.bun, plan.allTests.bun)] : [],
      vitestProjects(root, plan.tests.worker, plan.projects)
    ] : [
      bunTests(root, plan.tests.bun, plan.allTests.bun),
      workerTests(root, plan.tests.worker)
    ]
  ]);
  const results = [lint, ...rest];
  if (plan.crashOrphans?.length) {
    results.push({
      name: "crash-rules",
      ok: false,
      ms: 0,
      output: plan.crashOrphans.join(`
`)
    });
  }
  const ms = performance.now() - start;
  const summary = summaryLine({ command: "check", plan, results, ms });
  return { ok: results.every((r) => r.ok), plan, results, ms, summary };
}
async function checkCommand(root, opts) {
  const out = await runCheck(root, opts);
  emit({ command: "check", ...out }, opts.mode ?? "compact");
  return out.ok ? 0 : 1;
}
var init_check = __esm(() => {
  init_config();
  init_plan();
  init_report();
  init_runner();
  init_util();
  init_workspace();
});

// src/devlog.ts
import { appendFileSync as appendFileSync2, mkdirSync as mkdirSync6 } from "node:fs";
import { dirname as dirname7, join as join10 } from "node:path";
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
  mkdirSync6(dirname7(file), { recursive: true });
  appendFileSync2(file, `${entry}
`);
}
var CAP = 15, DEVLOG_PATH = ".cache/flaregate/devlog.md";
var init_devlog = __esm(() => {
  init_git();
  init_report();
});

// src/security.ts
import { existsSync as existsSync10, readFileSync as readFileSync10 } from "node:fs";
import { join as join11 } from "node:path";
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
function findUnboundPrepare(path, text) {
  let program;
  try {
    program = loadOxcParser().parseSync(path, text).program;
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
    out.push({
      message: `${path}:${lineOf(text, at)}:${colOf(text, at)} D1 prepare() builds SQL from values; use ? placeholders + .bind()`,
      fix: `Replace interpolated SQL with placeholders, e.g. db.prepare('SELECT * FROM t WHERE id = ?').bind(id). Never concatenate user input into the SQL string.`,
      prove: PROVE_VITEST
    });
  });
  return out;
}
function findWranglerSecrets(name, text) {
  const out = [];
  const flag = (key, value, line) => {
    if (typeof value !== "string" || PLACEHOLDER.test(value.trim()))
      return;
    if (!SECRET_KEY.test(key))
      return;
    out.push({
      message: `${name}:${line}:1 vars.${key} looks like a plaintext secret; use \`wrangler secret put ${key}\``,
      fix: `Remove vars.${key} from ${name}. Run \`wrangler secret put ${key}\` (and set it in Workers Builds secrets). Keep only non-secret config in vars.`,
      prove: PROVE_VITEST
    });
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
function findModuleMutableState(path, text) {
  let program;
  try {
    program = loadOxcParser().parseSync(path, text).program;
  } catch {
    return [];
  }
  const out = [];
  const body = program.body ?? [];
  for (const stmt of body) {
    if (stmt.type !== "VariableDeclaration")
      continue;
    if (stmt.kind !== "let" && stmt.kind !== "var")
      continue;
    for (const d of stmt.declarations) {
      const id = d.id;
      const name = id?.type === "Identifier" ? String(id.name) : "";
      if (!name || /^[A-Z0-9_]+$/.test(name))
        continue;
      if (!/(cache|session|user|request|state|ctx|context|auth)/i.test(name))
        continue;
      const at = stmt.start ?? 0;
      out.push({
        message: `${path}:${lineOf(text, at)}:${colOf(text, at)} module-level mutable '${name}' may leak across requests in a Worker isolate`,
        fix: `Move '${name}' inside the request handler (or into a Durable Object / per-request context). Do not keep user/session state in module scope.`,
        prove: PROVE_VITEST
      });
    }
  }
  return out;
}
function findUserControlledFetch(path, text) {
  let program;
  try {
    program = loadOxcParser().parseSync(path, text).program;
  } catch {
    return [];
  }
  const out = [];
  walk(program, (n) => {
    if (n.type !== "CallExpression")
      return;
    const callee = n.callee;
    if (callee.type !== "Identifier" || callee.name !== "fetch")
      return;
    const arg = n.arguments[0];
    if (!arg)
      return;
    const snippet = text.slice(arg.start ?? 0, (arg.start ?? 0) + 80);
    if (!/(request\.url|req\.url|url\.searchParams|new URL\([^)]*request|headers\.get\()/i.test(snippet))
      return;
    const at = arg.start ?? n.start ?? 0;
    out.push({
      message: `${path}:${lineOf(text, at)}:${colOf(text, at)} fetch() URL looks request-derived (SSRF risk); allowlist hosts or use a fixed origin`,
      fix: `Do not pass request.url / user query strings straight to fetch(). Parse, allowlist the hostname (or use a fixed API base), then build the outbound URL.`,
      prove: PROVE_VITEST
    });
  });
  return out;
}
function formatFinding(f) {
  return `${f.message}
  → fix: ${f.fix}
  → prove: ${f.prove}`;
}
function runSecurityScan(root, config, tracked) {
  const files = tracked ?? listFiles(root);
  const hard = [];
  const soft = [];
  for (const f of files) {
    if (DEV_VARS.test(f) && !DEV_VARS_SAFE.test(f)) {
      hard.push({
        message: `${f}:1:1 .dev.vars file is tracked by git; remove it (git rm --cached) and gitignore it`,
        fix: `Run \`git rm --cached ${f}\`, add \`.dev.vars*\` to .gitignore (keep \`.dev.vars.example\`), and rotate any secrets that were committed.`,
        prove: PROVE_VITEST
      });
    }
  }
  if (!files.some((f) => LOCKFILES.includes(f))) {
    hard.push({
      message: `package.json:1:1 no committed lockfile (${LOCKFILES.slice(0, 2).join(" / ")} …)`,
      fix: `Run your package manager install and commit the lockfile (package-lock.json / bun.lock / …) so Workers Builds can \`npm ci\` / frozen installs.`,
      prove: "Push and confirm Workers Builds install uses the lockfile; `flaregate verify` should see a green check run."
    });
  }
  for (const f of files) {
    const base = f.split("/").pop() ?? "";
    if (!/^wrangler\.(jsonc?|toml)$/.test(base) || !existsSync10(join11(root, f)))
      continue;
    hard.push(...findWranglerSecrets(f, readFileSync10(join11(root, f), "utf8")));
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
    if (text.includes("prepare("))
      soft.push(...findUnboundPrepare(f, text));
    soft.push(...findModuleMutableState(f, text));
    if (text.includes("fetch("))
      soft.push(...findUserControlledFetch(f, text));
  }
  return { hard, soft };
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
  const { hard, soft } = runSecurityScan(root, config);
  const ms = performance.now() - start;
  const findings = [...hard, ...soft];
  if (findings.length === 0)
    return { name: "security", ok: true, ms, output: "" };
  const output = findings.map(formatFinding).join(`
`);
  const fixes = findings.map((f) => f.fix);
  if (mode === "error" && hard.length > 0)
    return { name: "security", ok: false, ms, output, fixes };
  return { name: "security", ok: true, warn: true, ms, output, fixes };
}
var PROVE_VITEST = "Prove with @cloudflare/vitest-plugin: cloudflareTest({ wrangler: { configPath: './wrangler.jsonc' }, remoteBindings: false, miniflare: { bindings: { /* synthetic */ } } }) and exports.default.fetch / env + createExecutionContext; keep D1 parameterized.", isConstName = (n) => n.type === "Identifier" && /^[A-Z][A-Z0-9_]*$/.test(String(n.name)), colOf = (text, offset) => offset - text.lastIndexOf(`
`, offset - 1), SECRET_KEY, PLACEHOLDER, LOCKFILES, DEV_VARS, DEV_VARS_SAFE;
var init_security = __esm(() => {
  init_git();
  init_graph();
  init_oxc();
  init_util();
  SECRET_KEY = /(secret|token|passw(or)?d|api[_-]?key|private[_-]?key|credential|auth[_-]?key)/i;
  PLACEHOLDER = /^(|x+|changeme|todo|placeholder|<.*>|\$\{.*\}|example.*|dummy|test|dev)$/i;
  LOCKFILES = ["package-lock.json", "bun.lock", "bun.lockb", "pnpm-lock.yaml", "yarn.lock"];
  DEV_VARS = /(^|\/)\.dev\.vars(\.[^/]*)?$/;
  DEV_VARS_SAFE = /\.(example|sample|template)$/;
});

// src/commands/ship.ts
function shipLint(root, plan, linter) {
  if (linter === "none")
    return Promise.resolve(skipped("lint", "lint: none"));
  if (plan.mode === "full") {
    return linter === "eslint" ? eslintCheck(root, "all") : biomeCi(root);
  }
  return linter === "eslint" ? eslintCheck(root, plan.lintFiles) : biomeCheck(root, plan.lintFiles, { write: false });
}
async function shipCommand(root, opts = {}) {
  const start = performance.now();
  if (process.env.WORKERS_CI === "1") {
    console.error("flaregate ship: refused under WORKERS_CI=1 (dev-side only; use local ship + verify on Workers Builds)");
    return 1;
  }
  const config = loadConfig(root);
  const plan = buildPlan({
    root,
    config,
    ...opts.base ? { base: opts.base } : {}
  });
  const linter = detectLinter(root, config);
  const parallel = await Promise.all([
    shipLint(root, plan, linter),
    plan.workspaces ? typecheckWorkspaces(root, plan.workspaces.affected, {
      includeRoot: plan.workspaces.includeRoot
    }) : typecheck(root),
    ...plan.runner === "vitest" && !plan.projects ? [Promise.resolve(vitestListFailed())] : plan.projects ? [
      ...plan.allTests.bun.length ? [bunTests(root, "all", plan.allTests.bun)] : [],
      vitestProjects(root, "all", plan.projects)
    ] : [bunTests(root, "all", plan.allTests.bun), workerTests(root, plan.allTests.worker)],
    wranglerDoctor(root),
    exportsShadow(root)
  ]);
  const results = [...parallel, securityStep(root, config)];
  if (plan.crashOrphans?.length) {
    results.push({
      name: "crash-rules",
      ok: false,
      ms: 0,
      output: plan.crashOrphans.join(`
`)
    });
  }
  const dr = dryRunConfigs(root, config);
  results.push(await wranglerDryRun(root, dr.run, dr.skipped));
  const ms = performance.now() - start;
  const ok = results.every((r) => r.ok);
  emit({ command: "ship", plan, results, ms, all: true }, opts.mode ?? "compact");
  if (!ok)
    return 1;
  if (markGreenIfClean(root))
    clearCrashPins(root);
  appendDevlog(root, plan, results);
  return 0;
}
var init_ship = __esm(() => {
  init_config();
  init_crash();
  init_devlog();
  init_git();
  init_plan();
  init_report();
  init_runner();
  init_security();
  init_util();
  init_workspace();
});

// src/commands/verify.ts
import { spawnSync as spawnSync4 } from "node:child_process";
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
var GOOD, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), ghCli = (args, cwd) => {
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
var init_verify = __esm(() => {
  init_util();
  GOOD = new Set(["success", "neutral", "skipped"]);
});

// src/commands/hook.ts
import { mkdirSync as mkdirSync7, readFileSync as readFileSync11, rmSync as rmSync2, writeFileSync as writeFileSync5 } from "node:fs";
import { dirname as dirname8, join as join12 } from "node:path";
async function hookCommand(root, which) {
  if (process.env.FLAREGATE_DISABLE === "1")
    return 0;
  try {
    return await runHook(root, which);
  } catch (e) {
    const msg = `flaregate hook ${which ?? "?"}: internal error, failing open: ${e instanceof Error ? e.message : String(e)}
`;
    process.stderr.write(msg);
    return which === "check" ? 1 : 0;
  }
}
async function runHook(root, which) {
  if (which === "check") {
    const peek = buildPlan({ root, config: loadConfig(root), write: false });
    if (peek.affected.length === 0 && peek.deleted.length === 0)
      return 0;
    const out = await runCheck(root, {});
    if (out.ok)
      return 0;
    const missing = out.results.filter((r) => !r.ok && r.missing);
    const real = out.results.filter((r) => !r.ok && !r.missing);
    if (real.length === 0) {
      process.stderr.write(`flaregate hook check: skipped (${missing.map((r) => `${r.name}: ${r.output.split(`
`)[0]}`).join("; ")})
`);
      return 0;
    }
    process.stderr.write(`${formatFailures(out.results, "compact")}

${out.summary}
`);
    return 1;
  }
  if (which === "stop") {
    const blocks = join12(root, BLOCKS_PATH);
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
    mkdirSync7(dirname8(blocks), { recursive: true });
    writeFileSync5(blocks, String(n));
    const reason = `${formatFailures(out.results, "compact")}

${out.summary}
(flaregate stop block ${n}/${STOP_BLOCK_CAP})`;
    process.stdout.write(`${JSON.stringify({ decision: "block", reason })}
`);
    return 0;
  }
  if (which === "post-edit")
    return 0;
  process.stderr.write(`usage: flaregate hook stop|check
`);
  return 0;
}
function readBlocks(path) {
  try {
    return Number.parseInt(readFileSync11(path, "utf8"), 10) || 0;
  } catch {
    return 0;
  }
}
function resetBlocks(path) {
  rmSync2(path, { force: true });
  return 0;
}
var STOP_BLOCK_CAP = 3, BLOCKS_PATH = ".cache/flaregate/stop-blocks";
var init_hook = __esm(() => {
  init_config();
  init_plan();
  init_report();
  init_check();
});

// src/cli.ts
init_oxc();
import { readFileSync as readFileSync12 } from "node:fs";
var HELP = `flaregate: blast-radius test gate for Cloudflare Workers repos

Usage: flaregate <command> [options]

Commands:
  init [--no-install] [--ref <sha>]          Set up scripts (pinned bunx), Claude hook, biome, docs
  check [--base <ref>]                       Lint, typecheck and test only the infected files
  ship                                       Full local gate: ci lint, tsc, all tests, dry-run
  verify [sha] [--repo o/r] [--timeout s] [--grace s]
                                             Wait for the Workers Builds verdict via gh
  plan [--base <ref>]                        Print the infected-file plan as JSON
  mark-green                                 Record HEAD as the last green commit
  hook stop                                  Claude Code stop hook (JSON decision on stdout)
  hook check                                 Portable exit 0/1 check (Cursor/OpenCode/shell)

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
      const pkg = JSON.parse(readFileSync12(new URL(rel, import.meta.url), "utf8"));
      if (pkg.name === "flaregate" && pkg.version)
        return pkg.version;
    } catch {}
  }
  return "unknown";
}
async function ensureOxc() {
  try {
    await import("oxc-parser");
    await import("oxc-resolver");
    return true;
  } catch {
    console.error(OXC_FAIL);
    return false;
  }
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
  const needsOxc = cmd === "check" || cmd === "ship" || cmd === "plan" || cmd === "hook";
  if (needsOxc && !await ensureOxc())
    return 1;
  await Promise.resolve().then(() => init_git());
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
    case "init": {
      await Promise.resolve().then(() => init_init());
      return initCommand(root, {
        install: !flags.has("no-install"),
        ...str(flags.get("ref")) ? { ref: str(flags.get("ref")) } : {}
      });
    }
    case "check": {
      await Promise.resolve().then(() => init_check());
      return checkCommand(root, { ...baseOpt, mode });
    }
    case "ship": {
      await Promise.resolve().then(() => init_ship());
      return shipCommand(root, { ...baseOpt, mode });
    }
    case "verify": {
      await Promise.resolve().then(() => init_verify());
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
      await Promise.resolve().then(() => init_config());
      await Promise.resolve().then(() => init_plan());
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
    case "hook": {
      await Promise.resolve().then(() => init_hook());
      return hookCommand(root, rest[0]);
    }
    default:
      console.error(`flaregate: unknown command "${cmd}"

${HELP}`);
      return 1;
  }
}
main().then((code) => {
  process.exitCode = code;
}, (e) => {
  const msg = e instanceof Error ? e.message : String(e);
  if (/oxc-parser|oxc-resolver|Cannot find package ['"]oxc-/i.test(msg)) {
    console.error(OXC_FAIL);
  } else {
    console.error(msg);
  }
  process.exitCode = 1;
});
