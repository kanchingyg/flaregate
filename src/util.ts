import { type SpawnOptions, spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

export const toPosix = (p: string): string => p.replaceAll("\\", "/");

export function sh(cmd: string, args: string[], cwd: string): string {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (r.status !== 0) {
    throw new Error(`${cmd} ${args.join(" ")} failed: ${r.stderr || r.error?.message}`);
  }
  return r.stdout;
}

export function trySh(cmd: string, args: string[], cwd: string): string | null {
  try {
    return sh(cmd, args, cwd);
  } catch {
    return null;
  }
}

export interface StepResult {
  name: string;
  ok: boolean;
  skipped?: boolean;
  /** Passed, but has findings worth showing (warn-only steps). */
  warn?: boolean;
  /** Failed only because a required tool is not installed (not a real check failure). */
  missing?: boolean;
  ms: number;
  output: string;
  /** Agent-facing fix sketches (e.g. security). */
  fixes?: string[];
}

/** Runs a command capturing combined output; never throws. */
export function run(
  name: string,
  cmd: string,
  args: string[],
  opts: SpawnOptions & { cwd: string },
): Promise<StepResult> {
  const start = performance.now();
  return new Promise((resolve) => {
    let output = "";
    const child = spawn(cmd, args, {
      ...opts,
      // NO_COLOR: biome and bun ignore FORCE_COLOR=0 and print ANSI into captured output.
      // WRANGLER_SEND_METRICS: a gate must not phone home; an explicit value from the caller wins.
      env: {
        ...process.env,
        FORCE_COLOR: "0",
        NO_COLOR: "1",
        WRANGLER_SEND_METRICS: process.env.WRANGLER_SEND_METRICS ?? "false",
        ...opts.env,
      },
    });
    child.stdout?.on("data", (d) => {
      output += d;
    });
    child.stderr?.on("data", (d) => {
      output += d;
    });
    child.on("error", (e) => {
      output += String(e);
      const missing = (e as NodeJS.ErrnoException).code === "ENOENT";
      resolve({
        name,
        ok: false,
        ...(missing ? { missing } : {}),
        ms: performance.now() - start,
        output,
      });
    });
    child.on("close", (code) => {
      resolve({ name, ok: code === 0, ms: performance.now() - start, output });
    });
  });
}

export const skipped = (name: string, why: string): StepResult => ({
  name,
  ok: true,
  skipped: true,
  ms: 0,
  output: why,
});

/**
 * Locates a package's JS bin inside the target repo so we can run it with
 * `node` explicitly (cross-platform, no .cmd shims, no Bun for Worker tooling).
 */
export function resolveBin(repoRoot: string, pkg: string, bin?: string): string | null {
  const req = createRequire(join(repoRoot, "package.json"));
  let pkgJsonPath: string;
  try {
    pkgJsonPath = req.resolve(`${pkg}/package.json`);
  } catch {
    const direct = join(repoRoot, "node_modules", pkg, "package.json");
    if (!existsSync(direct)) return null;
    pkgJsonPath = direct;
  }
  const meta = JSON.parse(readFileSync(pkgJsonPath, "utf8")) as {
    bin?: string | Record<string, string>;
  };
  const rel =
    typeof meta.bin === "string" ? meta.bin : meta.bin?.[bin ?? pkg.split("/").pop() ?? pkg];
  return rel ? join(dirname(pkgJsonPath), rel) : null;
}

export function fmtMs(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
}

/** Minimal JSONC → JSON (strips comments and trailing commas, string-aware). */
export function parseJsonc<T = unknown>(text: string): T {
  let out = "";
  let inStr = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const n = text[i + 1];
    if (inStr) {
      out += c;
      if (c === "\\") {
        out += n ?? "";
        i++;
      } else if (c === '"') inStr = false;
      continue;
    }
    if (c === ",") {
      // Drop trailing commas here, outside strings, so `",}"` inside a value survives.
      let j = i + 1;
      // Skip whitespace and comments: `[1, // last\n]` still has a trailing comma.
      for (;;) {
        while (j < text.length && /\s/.test(text[j] as string)) j++;
        if (text.startsWith("//", j)) while (j < text.length && text[j] !== "\n") j++;
        else if (text.startsWith("/*", j)) {
          const e = text.indexOf("*/", j + 2);
          j = e === -1 ? text.length : e + 2;
        } else break;
      }
      if (text[j] === "}" || text[j] === "]") continue;
      out += c;
    } else if (c === '"') {
      inStr = true;
      out += c;
    } else if (c === "/" && n === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && n === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i++;
    } else out += c;
  }
  return JSON.parse(out) as T;
}

export function globToRegExp(glob: string): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i] as string;
    if (c === "*") {
      if (glob[i + 1] === "*") {
        re += glob[i + 2] === "/" ? "(?:.*/)?" : ".*";
        i += glob[i + 2] === "/" ? 2 : 1;
      } else re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else if (c === "{") {
      const end = glob.indexOf("}", i);
      re += `(?:${glob
        .slice(i + 1, end)
        .split(",")
        .map((s) => s.replace(/[.+^$()|[\]\\]/g, "\\$&"))
        .join("|")})`;
      i = end;
    } else re += c.replace(/[.+^$()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

export const matchesAny = (path: string, globs: RegExp[]): boolean =>
  globs.some((g) => g.test(path));
