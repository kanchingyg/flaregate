import { existsSync } from "node:fs";
import { join } from "node:path";
import { hasWranglerConfig } from "./plan.ts";
import { resolveBin, run, type StepResult, skipped } from "./util.ts";

/** A required tool is not installed: fails the command, but is not a real check failure. */
const fail = (name: string, output: string): StepResult => ({
  name,
  ok: false,
  missing: true,
  ms: 0,
  output,
});
const node = "node";

/** Keeps each command line short enough for Windows (cmd.exe caps it near 8k characters). */
const MAX_ARG_CHARS = 6000;

export function chunkArgs(files: string[], max = MAX_ARG_CHARS): string[][] {
  const chunks: string[][] = [];
  let cur: string[] = [];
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
  if (cur.length > 0) chunks.push(cur);
  return chunks;
}

/** Runs `cmd args... <files>`, splitting a long file list over several sequential runs. */
async function runFiles(
  name: string,
  cmd: string,
  args: string[],
  files: string[],
  cwd: string,
): Promise<StepResult> {
  const results: StepResult[] = [];
  for (const chunk of chunkArgs(files))
    results.push(await run(name, cmd, [...args, ...chunk], { cwd }));
  if (results.length === 1) return results[0] as StepResult;
  return {
    name,
    ok: results.every((r) => r.ok),
    ms: results.reduce((t, r) => t + r.ms, 0),
    output: results.map((r) => r.output).join("\n"),
  };
}

export function biomeCheck(
  root: string,
  files: string[],
  opts: { write: boolean },
): Promise<StepResult> {
  if (files.length === 0) return Promise.resolve(skipped("lint", "no files to lint"));
  const bin = resolveBin(root, "@biomejs/biome", "biome");
  if (!bin)
    return Promise.resolve(fail("lint", "@biomejs/biome is not installed (run: flaregate init)"));
  const args = [bin, "check"];
  if (opts.write) args.push("--write");
  args.push("--no-errors-on-unmatched", "--files-ignore-unknown=true", ...files);
  return run("lint", node, args, { cwd: root });
}

export function biomeCi(root: string): Promise<StepResult> {
  const bin = resolveBin(root, "@biomejs/biome", "biome");
  if (!bin)
    return Promise.resolve(fail("lint", "@biomejs/biome is not installed (run: flaregate init)"));
  return run("lint", node, [bin, "ci", "."], { cwd: root });
}

export function typecheck(root: string): Promise<StepResult> {
  if (!existsSync(join(root, "tsconfig.json"))) {
    return Promise.resolve(skipped("tsc", "no tsconfig.json"));
  }
  const bin = resolveBin(root, "typescript", "tsc");
  if (!bin)
    return Promise.resolve(fail("tsc", "typescript is not installed (run: flaregate init)"));
  return run("tsc", node, [bin, "--noEmit"], { cwd: root });
}

export function bunTests(
  root: string,
  files: string[] | "all",
  allBunFiles: string[],
): Promise<StepResult> {
  // Never a bare `bun test`: it would also pick up the worker tests.
  // `ship` runs everything, so the list is chunked rather than passed as one huge command line.
  const list = files === "all" ? allBunFiles : files;
  if (list.length === 0) return Promise.resolve(skipped("bun", "no bun tests"));
  // `bun test <path>` treats bare names as filters; force explicit relative paths.
  const args = list.map((f) => (f.startsWith("./") ? f : `./${f}`));
  return runFiles("bun", "bun", ["test"], args, root);
}

export function workerTests(root: string, files: string[]): Promise<StepResult> {
  if (files.length === 0) return Promise.resolve(skipped("worker", "no worker tests"));
  const bin = resolveBin(root, "vitest", "vitest");
  if (!bin) {
    return Promise.resolve(
      fail(
        "worker",
        "vitest is not installed, but worker tests exist.\n" +
          "Install it: npm install -D vitest@5 @cloudflare/vitest-plugin (or run: flaregate init)",
      ),
    );
  }
  return runFiles("worker", node, [bin, "run"], files, root);
}

function optionalBin(
  root: string,
  step: string,
  pkg: string,
  bin: string,
  args: string[],
): Promise<StepResult> {
  const path = resolveBin(root, pkg, bin);
  if (!path) return Promise.resolve(skipped(step, "not installed (optional)"));
  return run(step, node, [path, ...args], { cwd: root });
}

export const wranglerDoctor = (root: string): Promise<StepResult> =>
  optionalBin(root, "doctor", "wrangler-doctor", "wrangler-doctor", ["--strict"]);

export const exportsShadow = (root: string): Promise<StepResult> =>
  optionalBin(root, "shadow", "exports-shadow", "exports-shadow", []);

export function wranglerDryRun(root: string): Promise<StepResult> {
  if (!hasWranglerConfig(root)) return Promise.resolve(skipped("dry-run", "no wrangler config"));
  const bin = resolveBin(root, "wrangler", "wrangler");
  if (!bin)
    return Promise.resolve(fail("dry-run", "wrangler is not installed (run: flaregate init)"));
  return run(
    "dry-run",
    node,
    [bin, "deploy", "--dry-run", "--outdir", ".cache/flaregate/dry-run"],
    {
      cwd: root,
    },
  );
}
