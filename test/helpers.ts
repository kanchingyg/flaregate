import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DEFAULT_CONFIG, type FlaregateConfig } from "../src/config.ts";
import { buildPlan, type Plan } from "../src/plan.ts";

const dirs: string[] = [];

export function git(root: string, ...args: string[]): string {
  const r = spawnSync(
    "git",
    ["-c", "user.email=t@t.t", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...args],
    { cwd: root, encoding: "utf8" },
  );
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

export function write(root: string, rel: string, content: string): void {
  const f = join(root, rel);
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f, content);
}

export function mkRepo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "flaregate-"));
  dirs.push(root);
  git(root, "init", "-q");
  git(root, "config", "core.autocrlf", "false");
  for (const [p, c] of Object.entries(files)) write(root, p, c);
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "init");
  return root;
}

export const commitAll = (root: string): void => {
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "next");
};

export function plan(root: string, config: Partial<FlaregateConfig> = {}, base = "HEAD"): Plan {
  return buildPlan({ root, base, config: { ...DEFAULT_CONFIG, ...config } });
}

export function cleanup(): void {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
}

export const TSCONFIG = JSON.stringify({
  compilerOptions: {
    module: "nodenext",
    moduleResolution: "nodenext",
    baseUrl: ".",
    paths: { "@/*": ["src/*"] },
  },
});
