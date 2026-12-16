import { loadConfig } from "../config.ts";
import { clearCrashPins } from "../crash.ts";
import { appendDevlog } from "../devlog.ts";
import { markGreenIfClean } from "../git.ts";
import { buildPlan, dryRunConfigs, type Plan } from "../plan.ts";
import { emit, type OutputMode } from "../report.ts";
import {
  biomeCheck,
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

/** Infected ship lints the plan blast radius; full-sweep lints the whole repo. */
function shipLint(
  root: string,
  plan: Plan,
  linter: "biome" | "eslint" | "none",
): Promise<StepResult> {
  if (linter === "none") return Promise.resolve(skipped("lint", "lint: none"));
  if (plan.mode === "full") {
    return linter === "eslint" ? eslintCheck(root, "all") : biomeCi(root);
  }
  return linter === "eslint"
    ? eslintCheck(root, plan.lintFiles)
    : biomeCheck(root, plan.lintFiles, { write: false });
}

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
  // Tests always run in full — that is the done gate. Lint/tsc follow plan blast radius.
  const parallel = await Promise.all([
    shipLint(root, plan, linter),
    plan.workspaces
      ? typecheckWorkspaces(root, plan.workspaces.affected, {
          includeRoot: plan.workspaces.includeRoot,
        })
      : typecheck(root),
    ...(plan.runner === "vitest" && !plan.projects
      ? [Promise.resolve(vitestListFailed())]
      : plan.projects
        ? [
            ...(plan.allTests.bun.length
              ? [bunTests(root, "all", plan.allTests.bun)]
              : []),
            vitestProjects(root, "all", plan.projects),
          ]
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
