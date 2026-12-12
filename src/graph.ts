import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { parseSync } from "oxc-parser";
import { ResolverFactory } from "oxc-resolver";
import type { FlaregateConfig } from "./config.ts";
import { listFiles } from "./git.ts";
import { globToRegExp, matchesAny, toPosix } from "./util.ts";

export interface ImportRef {
  target: string;
  /** Imported names; '*' for namespace / side-effect / dynamic / require. */
  names: string[];
}

export interface ExportRef {
  /** Exported name ('default' for default exports, '*' for `export * from`). */
  name: string;
  start: number;
  end: number;
  /** Resolved re-export source, repo-relative. */
  from?: string;
  /** Original name in the source module for `export { orig as name } from`. */
  orig?: string;
  star?: boolean;
}

export interface ModuleInfo {
  imports: ImportRef[];
  exports: ExportRef[];
  usesCloudflareRuntime: boolean;
  usesWorkerEntry: boolean;
  /** Relative/alias specifiers that did not resolve (e.g. because the target was deleted). */
  unresolved: string[];
  /** True if the file has import/export syntax. */
  isModule: boolean;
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
  resolver: ResolverFactory;
}

const EMPTY_INFO = (): ModuleInfo => ({
  imports: [],
  exports: [],
  usesCloudflareRuntime: false,
  usesWorkerEntry: false,
  unresolved: [],
  isModule: false,
});

export function makeParseCtx(root: string): ParseCtx {
  const real = realpathSync.native(root);
  const tsconfig = join(real, "tsconfig.json");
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

/** Exported names whose span overlaps any of `lines` (1-based). */
export function exportsOverlappingLines(text: string, info: ModuleInfo, lines: number[]): string[] {
  if (lines.length === 0) return [];
  const wanted = new Set(lines);
  const hit = new Set<string>();
  for (const e of info.exports) {
    const a = lineOf(text, e.start);
    const b = lineOf(text, Math.max(e.start, e.end - 1));
    for (let l = a; l <= b; l++) {
      if (wanted.has(l)) {
        hit.add(e.name);
        break;
      }
    }
  }
  return [...hit];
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
  const importMap = new Map<string, Set<string>>();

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
  const addImport = (target: string, names: string[]): void => {
    const s = importMap.get(target) ?? new Set<string>();
    importMap.set(target, s);
    for (const n of names) s.add(n);
  };

  let result: ReturnType<typeof parseSync>;
  try {
    result = parseSync(file, text);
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
    if (!target) continue;
    const names: string[] = [];
    for (const en of imp.entries) {
      const kind = en.importName.kind as string;
      if (kind === "Name") names.push(en.importName.name ?? "*");
      else if (kind === "Default") names.push("default");
      else names.push("*");
    }
    addImport(target, names.length ? names : ["*"]);
  }

  for (const st of mod.staticExports) {
    for (const en of st.entries) {
      const expKind = en.exportName.kind as string;
      const impKind = en.importName.kind as string;
      const name = expKind === "Default" ? "default" : (en.exportName.name ?? "*");
      if (en.moduleRequest) {
        const from = resolve(en.moduleRequest.value);
        if (impKind === "AllButDefault") {
          info.exports.push({
            name: "*",
            start: en.start,
            end: en.end,
            star: true,
            ...(from ? { from } : {}),
          });
          if (from) addImport(from, ["*"]);
        } else if (impKind === "All") {
          info.exports.push({ name, start: en.start, end: en.end, ...(from ? { from } : {}) });
          if (from) addImport(from, ["*"]);
        } else {
          const orig = en.importName.name ?? name;
          info.exports.push({
            name,
            start: en.start,
            end: en.end,
            orig,
            ...(from ? { from } : {}),
          });
          if (from) addImport(from, [orig]);
        }
      } else if (expKind !== "None") {
        info.exports.push({ name, start: en.start, end: en.end });
      }
    }
  }

  for (const d of mod.dynamicImports) {
    const raw = text.slice(d.moduleRequest.start, d.moduleRequest.end).trim();
    const m = /^(['"`])([^'"`$]*)\1$/.exec(raw);
    if (!m?.[2]) continue;
    const target = resolve(m[2]);
    if (target) addImport(target, ["*"]);
  }
  for (const m of text.matchAll(REQUIRE_RE)) {
    const spec = m[1];
    if (!spec) continue;
    const target = resolve(spec);
    if (target) addImport(target, ["*"]);
  }

  if (WORKER_ENTRY_RES.some((re) => re.test(text))) info.usesWorkerEntry = true;
  if (/['"]cloudflare:(?:test|workers)['"]/.test(text)) info.usesCloudflareRuntime = true;

  for (const [target, names] of importMap) {
    if (target !== file) info.imports.push({ target, names: [...names] });
  }
  return info;
}

export function sourceFiles(root: string, config: FlaregateConfig): string[] {
  const globs = config.sources.map(globToRegExp);
  return listFiles(root).filter((p) => {
    const parts = p.split("/");
    if (parts.some((s) => s === "node_modules" || (s.startsWith(".") && s !== "." && s !== ".."))) {
      return false;
    }
    return matchesAny(p, globs);
  });
}

export function buildGraph(root: string, config: FlaregateConfig): { graph: Graph; ctx: ParseCtx } {
  const ctx = makeParseCtx(root);
  const files = new Set(sourceFiles(root, config));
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
    for (const imp of info.imports) {
      if (!files.has(imp.target)) continue;
      forward.get(f)?.add(imp.target);
      reverse.get(imp.target)?.add(f);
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
