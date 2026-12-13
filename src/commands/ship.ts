import { loadConfig } from "../config.ts";
import { clearCrashPins } from "../crash.ts";
import { appendDevlog } from "../devlog.ts";
import { markGreenIfClean } from "../git.ts";
import { buildPlan, dryRunConfigs } from "../plan.ts";
import { emit, type OutputMode } from "../report.ts";
import {
  biomeCi,
  bunTests,
  eslintCheck,
  exportsShadow,
  typecheck,
  typecheckWorkspaces,
  vitestListFailed,
  vitestProjects,
  workerTests,
  wranglerDoctor,
  wranglerDryRun,
} from "../runner.ts";
import { securityStep } from "../security.ts";
import { type StepResult, skipped } from "../util.ts";
import { detectLinter } from "../workspace.ts";

export async function shipCommand(
  root: string,
  opts: { base?: string; mode?: OutputMode } = {},
): Promise<number> {
  const start = performance.now();
  // Flaregate is dev-side only: never a Workers Builds deploy step.
  if (process.env.WORKERS_CI === "1") {
    console.error(
      "flaregate ship: refused under WORKERS_CI=1 (dev-side only; use local ship + verify on Workers Builds)",
    );
    return 1;
  }
  const config = loadConfig(root);
  const plan = buildPlan({
    root,
    config,
    ...(opts.base ? { base: opts.base } : {}),
  });
  const linter = detectLinter(root, config);
  const parallel = await Promise.all([
    linter === "eslint"
      ? eslintCheck(root, "all")
      : linter === "biome"
        ? biomeCi(root)
        : Promise.resolve(skipped("lint", "lint: none")),
    plan.workspaces
      ? typecheckWorkspaces(root, plan.workspaces.all, { includeRoot: true })
      : typecheck(root),
    ...(plan.runner === "vitest" && !plan.projects
      ? [Promise.resolve(vitestListFailed())]
      : plan.projects
        ? [vitestProjects(root, "all", plan.projects)]
        : [bunTests(root, "all", plan.allTests.bun), workerTests(root, plan.allTests.worker)]),
    wranglerDoctor(root),
    exportsShadow(root),
  ]);
  const results: StepResult[] = [...parallel, securityStep(root, config)];
  if (plan.crashOrphans?.length) {
    results.push({
      name: "crash-rules",
      ok: false,
      ms: 0,
      output: plan.crashOrphans.join("\n"),
    });
  }
  const dr = dryRunConfigs(root, config);
  results.push(await wranglerDryRun(root, dr.run, dr.skipped));
  const ms = performance.now() - start;
  const ok = results.every((r) => r.ok);
  emit({ command: "ship", plan, results, ms, all: true }, opts.mode ?? "compact");
  if (!ok) return 1;
  if (markGreenIfClean(root)) clearCrashPins(root);
  appendDevlog(root, plan, results);
  return 0;
}
