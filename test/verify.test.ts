import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { type GhFn, repoFromRemote, verifyCommand } from "../src/commands/verify.ts";
import { cleanup, mkRepo } from "./helpers.ts";

afterAll(cleanup);

const CF = "cloudflare-workers-and-pages";
const checks = (...runs: { status: string; conclusion: string | null }[]): string =>
  JSON.stringify({
    check_runs: runs.map((r, i) => ({ name: `build${i}`, app: { slug: CF }, ...r })),
  });

/** A fake `gh`: version probe ok, then `api` answers from the queue (last answer repeats). */
function fakeGh(answers: { ok: boolean; out: string }[], calls: string[][] = []): GhFn {
  let i = 0;
  return (args) => {
    calls.push(args);
    if (args[0] === "--version") return { ok: true, out: "gh", missing: false };
    const a = answers[Math.min(i++, answers.length - 1)] as { ok: boolean; out: string };
    return { ...a, missing: false };
  };
}

let logs: string[];
let errs: string[];
beforeEach(() => {
  logs = [];
  errs = [];
  spyOn(console, "log").mockImplementation((m: unknown) => void logs.push(String(m)));
  spyOn(console, "error").mockImplementation((m: unknown) => void errs.push(String(m)));
});
afterEach(() => {
  spyOn(console, "log").mockRestore();
  spyOn(console, "error").mockRestore();
});

const base = { repo: "o/r", interval: 5, mode: "compact" as const };

describe("verify", () => {
  test("a successful build exits 0", async () => {
    const root = mkRepo({ "a.txt": "x" });
    const gh = fakeGh([{ ok: true, out: checks({ status: "completed", conclusion: "success" }) }]);
    expect(await verifyCommand(root, { ...base, gh })).toBe(0);
    expect(logs.join("\n")).toContain("BUILD OK");
  });

  test("a failed build exits 1", async () => {
    const root = mkRepo({ "a.txt": "x" });
    const gh = fakeGh([{ ok: true, out: checks({ status: "completed", conclusion: "failure" }) }]);
    expect(await verifyCommand(root, { ...base, gh })).toBe(1);
  });

  test("the sha comes from HEAD, not origin/HEAD", async () => {
    const root = mkRepo({ "a.txt": "x" });
    const calls: string[][] = [];
    const gh = fakeGh(
      [{ ok: true, out: checks({ status: "completed", conclusion: "success" }) }],
      calls,
    );
    await verifyCommand(root, { ...base, gh });
    const head = Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: root })
      .stdout.toString()
      .trim();
    expect(calls.find((c) => c[0] === "api")?.[1]).toContain(`commits/${head}/`);
  });

  test("no build appearing fails fast after the grace period", async () => {
    const root = mkRepo({ "a.txt": "x" });
    const gh = fakeGh([{ ok: true, out: checks() }]);
    const t = Date.now();
    expect(await verifyCommand(root, { ...base, grace: 0.02, timeout: 600, gh })).toBe(2);
    expect(Date.now() - t).toBeLessThan(2000);
    expect(logs.join("\n")).toContain("NO BUILD");
    expect(errs.join("\n")).toContain("no Workers Builds check run");
  });

  test("a persistent gh error is surfaced, not swallowed", async () => {
    const root = mkRepo({ "a.txt": "x" });
    const gh = fakeGh([{ ok: false, out: "gh: HTTP 404 Not Found" }]);
    expect(await verifyCommand(root, { ...base, gh })).toBe(3);
    expect(errs.join("\n")).toContain("HTTP 404");
  });
});

describe("repoFromRemote", () => {
  test("github.com remotes in every common shape", () => {
    for (const u of [
      "https://github.com/o/r",
      "https://github.com/o/r.git",
      "https://tok@github.com/o/r.git/",
      "git@github.com:o/r.git",
      "ssh://git@github.com/o/r.git",
    ]) {
      expect(repoFromRemote(u)).toBe("o/r");
    }
    expect(repoFromRemote("https://github.com/o/my.repo-x.git")).toBe("o/my.repo-x");
  });

  test("other hosts and junk are not guessed", () => {
    for (const u of ["https://gitlab.com/o/r", "/local/path", "", "https://github.com/o"]) {
      expect(repoFromRemote(u)).toBeNull();
    }
  });
});

describe("verify repo discovery", () => {
  test("uses origin when no --repo is given, without calling gh repo view", async () => {
    const root = mkRepo({ "a.txt": "x" });
    Bun.spawnSync(["git", "remote", "add", "origin", "https://github.com/acme/widgets.git"], {
      cwd: root,
    });
    const calls: string[][] = [];
    const gh = fakeGh(
      [{ ok: true, out: checks({ status: "completed", conclusion: "success" }) }],
      calls,
    );
    const saved = process.env.FLAREGATE_REPO;
    delete process.env.FLAREGATE_REPO;
    try {
      expect(await verifyCommand(root, { interval: 5, mode: "compact", gh })).toBe(0);
    } finally {
      if (saved !== undefined) process.env.FLAREGATE_REPO = saved;
    }
    expect(calls.some((c) => c[0] === "repo")).toBe(false);
    expect(calls.some((c) => c[1]?.startsWith("repos/acme/widgets/commits/"))).toBe(true);
  });
});
