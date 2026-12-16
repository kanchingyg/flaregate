import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, posix, relative } from "node:path";
import type { FlaregateConfig } from "./config.ts";
import { listFiles } from "./git.ts";
import { loadOxcParser, loadOxcResolver } from "./oxc.ts";
import { globToRegExp, matchesAny, toPosix } from "./util.ts";

export interface ImportRef {
  target: string;
}

export interface ModuleInfo {
  imports: ImportRef[];
  usesCloudflareRuntime: boolean;
  usesWorkerEntry: boolean;
  /** File imports `node:test` — keep off the Cloudflare vitest plugin path. */
  usesNodeTest: boolean;
  /** Relative/alias specifiers that did not resolve (e.g. because the target was deleted). */
  unresolved: string[];
  /** True if the file has import/export syntax. */
  isModule: boolean;
  /** `import(`./dir/pre${x}.ext`)`: any file in `dir` named `pre*ext` may be loaded. */
  dynamicGlobs: { dir: string; prefix: string; suffix: string }[];
  /** A dynamic import with no static local part: its target is unknowable. */
  dynamicOpaque: boolean;
}

export interface Graph {
  root: string;
  files: Set<string>;
  forward: Map<string, Set<string>>;
  reverse: Map<string, Set<string>>;
  modules: Map<string, ModuleInfo>;
}

export interface ParseCtx {
  /** Real (symlink-resolved) absolute repo root. */
  root: string;
  resolver: { sync: (dir: string, spec: string) => { path?: string; error?: string } };
}

const EMPTY_INFO = (): ModuleInfo => ({
  imports: [],
  usesCloudflareRuntime: false,
  usesWorkerEntry: false,
  usesNodeTest: false,
  unresolved: [],
  isModule: false,
  dynamicGlobs: [],
  dynamicOpaque: false,
});

export function makeParseCtx(root: string): ParseCtx {
  const real = realpathSync.native(root);
  const tsconfig = join(real, "tsconfig.json");
  const { ResolverFactory } = loadOxcResolver();
  const resolver = new ResolverFactory({
    ...(existsSync(tsconfig)
      ? { tsconfig: { configFile: tsconfig, references: "auto" as const } }
      : {}),
    extensions: [".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".jsx", ".d.ts", ".json"],
    extensionAlias: { ".js": [".ts", ".tsx", ".js"], ".mjs": [".mts", ".mjs"] },
    conditionNames: ["workerd", "worker", "import", "module", "default"],
  });
  return { root: real, resolver };
}

export function lineOf(text: string, offset: number): number {
  let line = 1;
  const end = Math.min(offset, text.length);
  for (let i = 0; i < end; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

const REQUIRE_RE = /require\(\s*['"]([^'"]+)['"]\s*\)/g;
const WORKER_ENTRY_RES = [
  /import\s*\{[^}]*\bSELF\b[^}]*\}\s*from\s*['"]cloudflare:test['"]/,
  /import\s*\{[^}]*\bexports\b[^}]*\}\s*from\s*['"]cloudflare:workers['"]/,
];

const isBareRuntime = (s: string): boolean => s.startsWith("cloudflare:");
const isLocalLike = (s: string): boolean =>
  s.startsWith(".") ||
  s.startsWith("/") ||
  s.startsWith("@/") ||
  s.startsWith("~") ||
  s.startsWith("#");

function toRepoRel(ctx: ParseCtx, abs: string): string | null {
  const rel = toPosix(relative(ctx.root, abs));
  if (rel.startsWith("..") || /^[a-zA-Z]:/.test(rel) || rel.startsWith("/")) return null;
  if (rel.split("/").includes("node_modules")) return null;
  return rel;
}

/** Parses one module's imports/exports and resolves them. Never throws. */
export function parseModule(ctx: ParseCtx, file: string, text: string): ModuleInfo {
  const info = EMPTY_INFO();
  const dir = join(ctx.root, dirname(file));
  const importMap = new Set<string>();

  const resolve = (spec: string): string | null => {
    if (isBareRuntime(spec)) {
      info.usesCloudflareRuntime = true;
      return null;
    }
    let res: { path?: string; error?: string };
    try {
      res = ctx.resolver.sync(dir, spec);
    } catch (e) {
      res = { error: String(e) };
    }
    if (!res.path) {
      if (isLocalLike(spec)) info.unresolved.push(spec);
      return null;
    }
    return toRepoRel(ctx, res.path);
  };
  const addImport = (target: string): void => {
    importMap.add(target);
  };

  let result: ReturnType<ReturnType<typeof loadOxcParser>["parseSync"]>;
  try {
    result = loadOxcParser().parseSync(file, text);
  } catch (e) {
    console.warn(`flaregate: failed to parse ${file}: ${e instanceof Error ? e.message : e}`);
    return info;
  }
  if (
    result.errors.some((e) => String(e.severity) === "Error") &&
    result.module.staticImports.length === 0
  ) {
    console.warn(`flaregate: parse errors in ${file}; edges may be incomplete`);
  }
  const mod = result.module;
  info.isModule = mod.hasModuleSyntax;

  for (const imp of mod.staticImports) {
    const spec = imp.moduleRequest.value;
    const target = resolve(spec);
    if (target) addImport(target);
  }

  for (const st of mod.staticExports) {
    for (const en of st.entries) {
      const from = en.moduleRequest ? resolve(en.moduleRequest.value) : null;
      if (from) addImport(from);
    }
  }

  for (const d of mod.dynamicImports) {
    const raw = text.slice(d.moduleRequest.start, d.moduleRequest.end).trim();
    const m = /^(['"`])([^'"`$]*)\1$/.exec(raw);
    if (m) {
      const target = m[2] ? resolve(m[2]) : null;
      if (target) addImport(target);
      continue;
    }
    dynamicTarget(info, file, raw);
  }
  for (const m of text.matchAll(REQUIRE_RE)) {
    const spec = m[1];
    if (!spec) continue;
    const target = resolve(spec);
    if (target) addImport(target);
  }

  if (WORKER_ENTRY_RES.some((re) => re.test(text))) info.usesWorkerEntry = true;
  if (/['"]cloudflare:(?:test|workers)['"]/.test(text)) info.usesCloudflareRuntime = true;
  if (/['"]node:test['"]/.test(text)) info.usesNodeTest = true;

  for (const target of importMap) {
    if (target !== file) info.imports.push({ target });
  }
  return info;
}

/** Records a dynamic import whose specifier is not a plain string literal. */
function dynamicTarget(info: ModuleInfo, file: string, raw: string): void {
  const prefix = /^`([^`]*?)\$\{/.exec(raw)?.[1] ?? "";
  const suffix = /\}([^`}]*)`$/.exec(raw)?.[1] ?? "";
  if (prefix && !prefix.startsWith(".") && !prefix.startsWith("/") && /^[\w@-]/.test(prefix)) {
    return; // a bare package name: nothing in the repo to track
  }
  const slash = prefix.lastIndexOf("/");
  if (prefix.startsWith(".") && slash >= 0) {
    const dir = posix.normalize(posix.join(posix.dirname(file), prefix.slice(0, slash)));
    info.dynamicGlobs.push({ dir, prefix: prefix.slice(slash + 1), suffix });
  } else info.dynamicOpaque = true;
}

export function sourceFiles(
  root: string,
  config: FlaregateConfig,
  all = listFiles(root),
): string[] {
  const globs = config.sources.map(globToRegExp);
  return all.filter((p) => {
    const parts = p.split("/");
    if (parts.some((s) => s === "node_modules" || (s.startsWith(".") && s !== "." && s !== ".."))) {
      return false;
    }
    return matchesAny(p, globs);
  });
}

export function buildGraph(root: string, config: FlaregateConfig): { graph: Graph; ctx: ParseCtx } {
  const ctx = makeParseCtx(root);
  const allFiles = listFiles(root);
  const files = new Set(sourceFiles(root, config, allFiles));
  const forward = new Map<string, Set<string>>();
  const reverse = new Map<string, Set<string>>();
  const modules = new Map<string, ModuleInfo>();
  for (const f of files) {
    forward.set(f, new Set());
    reverse.set(f, new Set());
  }
  for (const f of files) {
    let text = "";
    try {
      text = readFileSync(join(root, f), "utf8");
    } catch {
      /* unreadable: no edges */
    }
    const info = text ? parseModule(ctx, f, text) : EMPTY_INFO();
    modules.set(f, info);
    // Edges also go to imported non-source files (.sql, .json, ...): they are nodes too.
    const link = (target: string): void => {
      if (target === f) return;
      forward.get(f)?.add(target);
      const rev = reverse.get(target) ?? new Set<string>();
      reverse.set(target, rev);
      rev.add(f);
    };
    for (const imp of info.imports) link(imp.target);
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

export function closure(start: Iterable<string>, edges: Map<string, Set<string>>): Set<string> {
  const seen = new Set<string>();
  const stack = [...start];
  while (stack.length) {
    const cur = stack.pop() as string;
    if (seen.has(cur)) continue;
    seen.add(cur);
    for (const n of edges.get(cur) ?? []) if (!seen.has(n)) stack.push(n);
  }
  return seen;
}
