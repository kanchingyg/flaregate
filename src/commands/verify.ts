import { spawnSync } from "node:child_process";
import type { OutputMode } from "../report.ts";
import { fmtMs, trySh } from "../util.ts";

interface CheckRun {
  name: string;
  status: string;
  conclusion: string | null;
  details_url?: string | null;
  app?: { slug?: string } | null;
}

const GOOD = new Set(["success", "neutral", "skipped"]);
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export type GhResult = { ok: boolean; out: string; missing: boolean };
export type GhFn = (args: string[], cwd: string) => GhResult;

const ghCli: GhFn = (args, cwd) => {
  const r = spawnSync("gh", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.error && (r.error as NodeJS.ErrnoException).code === "ENOENT") {
    return { ok: false, out: "", missing: true };
  }
  return {
    ok: r.status === 0,
    out: r.status === 0 ? r.stdout : `${r.stdout}${r.stderr}`,
    missing: false,
  };
};

/** `owner/name` from a github.com remote (https, ssh or scp-style); null for any other host. */
export function repoFromRemote(url: string): string | null {
  const m =
    /^(?:https?:\/\/(?:[^@/]+@)?|ssh:\/\/(?:[^@/]+@)?|[^@/\s]+@)github\.com[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(
      url.trim(),
    );
  return m ? `${m[1]}/${m[2]}` : null;
}

export async function verifyCommand(
  root: string,
  opts: {
    sha?: string;
    repo?: string;
    /** Seconds to wait for a verdict. */
    timeout?: number;
    /** Seconds to wait for the build to show up at all before giving up. */
    grace?: number;
    /** Milliseconds between polls. */
    interval?: number;
    mode?: OutputMode;
    /** Test seam: replaces the `gh` CLI. */
    gh?: GhFn;
  },
): Promise<number> {
  const gh = opts.gh ?? ghCli;
  const probe = gh(["--version"], root);
  if (probe.missing) {
    console.error(
      "flaregate verify: the GitHub CLI (gh) is not installed or not on PATH. See https://cli.github.com",
    );
    return 3;
  }
  let repo = opts.repo ?? process.env.FLAREGATE_REPO;
  // Local git first: no network, and `gh repo view` needs GraphQL, which some sandboxes block.
  if (!repo) {
    const remote = trySh("git", ["remote", "get-url", "origin"], root);
    repo = (remote && repoFromRemote(remote)) || undefined;
  }
  if (!repo) {
    const r = gh(["repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"], root);
    if (!r.ok || !r.out.trim()) {
      console.error(
        `flaregate verify: cannot determine repo (use --repo or FLAREGATE_REPO).\n${r.out.trim()}`,
      );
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
  const interval = opts.interval ?? 20_000;
  const deadline = Date.now() + timeoutMs;
  const graceEnd = Date.now() + (opts.grace ?? 120) * 1000;
  let failures = 0;
  const printed = new Map<string, string>();
  const mode = opts.mode ?? "compact";
  const start = Date.now();
  let last: CheckRun[] = [];
  // One verdict line (compact/verbose) or one JSON object; progress lines only with --verbose.
  const finish = (code: 0 | 1 | 2, verdict: string): 0 | 1 | 2 => {
    const ms = Date.now() - start;
    if (mode === "json") {
      console.log(
        JSON.stringify(
          {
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
              errors:
                c.status === "completed" && !GOOD.has(c.conclusion ?? "")
                  ? [`${c.conclusion} ${c.details_url ?? ""}`.trim()]
                  : [],
            })),
          },
          null,
          2,
        ),
      );
    } else {
      const sym = code === 0 ? "✓" : "✗";
      console.log(
        `flaregate verify ${sym} ${verdict} ${short} · ${last.length} build(s) · ${fmtMs(ms)}`,
      );
    }
    return code;
  };

  for (;;) {
    const r = gh(["api", `repos/${repo}/commits/${sha}/check-runs?per_page=100`], root);
    if (!r.ok) {
      // A gh error (auth, 404, rate limit) is not "no build yet": say so, and stop if it persists.
      if (++failures >= 3) {
        console.error(`flaregate verify: gh api failed ${failures} times:\n${r.out.trim()}`);
        return 3;
      }
    } else {
      failures = 0;
      let runs: CheckRun[] = [];
      try {
        runs = (JSON.parse(r.out) as { check_runs?: CheckRun[] }).check_runs ?? [];
      } catch {
        /* transient: retry */
      }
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
      console.error(
        `flaregate verify: no Workers Builds check run appeared for ${short}. ` +
          "Is the Cloudflare GitHub app connected to this repo, and was the commit pushed?",
      );
      return finish(2, "NO BUILD");
    }
    if (Date.now() + interval > deadline) {
      return finish(2, "BUILD TIMEOUT");
    }
    await sleep(interval);
  }
}
