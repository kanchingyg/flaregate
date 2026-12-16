#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { OXC_FAIL } from "./oxc.ts";
import type { OutputMode } from "./report.ts";

const HELP = `flaregate: blast-radius test gate for Cloudflare Workers repos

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

interface Parsed {
  positional: string[];
  flags: Map<string, string | true>;
  error?: string;
}

const VALUE_FLAGS = new Set(["base", "repo", "timeout", "grace", "ref"]);
const BOOL_FLAGS = new Set(["help", "version", "verbose", "json", "no-install"]);

function parseArgs(argv: string[]): Parsed {
  const positional: string[] = [];
  const flags = new Map<string, string | true>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (a.startsWith("--")) {
      const [k, inline] = a.slice(2).split(/=(.*)/s, 2) as [string, string | undefined];
      if (!VALUE_FLAGS.has(k) && !BOOL_FLAGS.has(k))
        return { positional, flags, error: `unknown flag --${k}` };
      const v = inline ?? (VALUE_FLAGS.has(k) ? argv[++i] : undefined);
      if (VALUE_FLAGS.has(k) && (!v || v.startsWith("--")))
        return { positional, flags, error: `--${k} needs a value` };
      flags.set(k, v ?? true);
    } else if (a === "-h") flags.set("help", true);
    else if (a === "-v") flags.set("verbose", true);
    else if (a === "-V") flags.set("version", true);
    else positional.push(a);
  }
  return { positional, flags };
}

const str = (v: string | true | undefined): string | undefined =>
  typeof v === "string" && v ? v : undefined;

function version(): string {
  for (const rel of ["../package.json", "../../package.json"]) {
    try {
      const pkg = JSON.parse(readFileSync(new URL(rel, import.meta.url), "utf8")) as {
        name?: string;
        version?: string;
      };
      if (pkg.name === "flaregate" && pkg.version) return pkg.version;
    } catch {
      /* try next */
    }
  }
  return "unknown";
}

/** Probe natives before loading graph-backed commands (static import would crash first). */
async function ensureOxc(): Promise<boolean> {
  try {
    await import("oxc-parser");
    await import("oxc-resolver");
    return true;
  } catch {
    console.error(OXC_FAIL);
    return false;
  }
}

async function main(): Promise<number> {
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
  // Hooks must never break a Claude session: honour the kill switch before anything can fail.
  if (cmd === "hook" && process.env.FLAREGATE_DISABLE === "1") return 0;

  const needsOxc = cmd === "check" || cmd === "ship" || cmd === "plan" || cmd === "hook";
  if (needsOxc && !(await ensureOxc())) return 1;

  const { headSha, repoRoot, writeLastGreen } = await import("./git.ts");
  let root: string;
  try {
    root = repoRoot(process.cwd());
  } catch {
    if (cmd === "hook") return 0; // fail open outside a repo
    console.error("flaregate: not inside a git repository");
    return 1;
  }
  const base = str(flags.get("base"));
  const mode: OutputMode = flags.has("json")
    ? "json"
    : flags.has("verbose")
      ? "verbose"
      : "compact";
  const baseOpt = base ? { base } : {};
  switch (cmd) {
    case "init": {
      const { initCommand } = await import("./commands/init.ts");
      return initCommand(root, {
        install: !flags.has("no-install"),
        ...(str(flags.get("ref")) ? { ref: str(flags.get("ref")) as string } : {}),
      });
    }
    case "check": {
      const { checkCommand } = await import("./commands/check.ts");
      return checkCommand(root, { ...baseOpt, mode });
    }
    case "ship": {
      const { shipCommand } = await import("./commands/ship.ts");
      return shipCommand(root, { ...baseOpt, mode });
    }
    case "verify": {
      const { verifyCommand } = await import("./commands/verify.ts");
      const repo = str(flags.get("repo"));
      const sha = rest[0];
      const timeout = Number(str(flags.get("timeout")) ?? 1200);
      const grace = Number(str(flags.get("grace")) ?? 120);
      return verifyCommand(root, {
        ...(sha ? { sha } : {}),
        ...(repo ? { repo } : {}),
        timeout: Number.isFinite(timeout) ? timeout : 1200,
        grace: Number.isFinite(grace) ? grace : 120,
        mode,
      });
    }
    case "plan": {
      const { loadConfig } = await import("./config.ts");
      const { buildPlan } = await import("./plan.ts");
      console.log(
        JSON.stringify(buildPlan({ root, config: loadConfig(root), ...baseOpt }), null, 2),
      );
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
      const { hookCommand } = await import("./commands/hook.ts");
      return hookCommand(root, rest[0]);
    }
    default:
      console.error(`flaregate: unknown command "${cmd}"\n\n${HELP}`);
      return 1;
  }
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (e) => {
    const msg = e instanceof Error ? e.message : String(e);
    if (/oxc-parser|oxc-resolver|Cannot find package ['"]oxc-/i.test(msg)) {
      console.error(OXC_FAIL);
    } else {
      console.error(msg);
    }
    process.exitCode = 1;
  },
);
