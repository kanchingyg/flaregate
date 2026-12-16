import { loadConfig } from "../config.ts";
import { buildPlan, type Plan } from "../plan.ts";
import { emit, type OutputMode, summaryLine } from "../report.ts";
import {
  biomeCheck,
  bunTests,
  eslintCheck,
  typecheck,
  typecheckWorkspaces,
  vitestListFailed,
  vitestProjects,
  workerTests,
} from "../runner.ts";
import type { StepResult } from "../util.ts";
import { skipped } from "../util.ts";
import { detectLinter } from "../workspace.ts";

export interface CheckOutcome {
  ok: boolean;
  plan: Plan;
  results: StepResult[];
  ms: number;
  summary: string;
}

export async function runCheck(root: string, opts: { base?: string }): Promise<CheckOutcome> {
  const start = performance.now();
  const config = loadConfig(root);
  const plan = buildPlan({
    root,
    config,
    ...(opts.base ? { base: opts.base } : {}),
  });
  const linter = detectLinter(root, config);
  // Formatting rewrites files, so it finishes before anything reads them.
  const lint =
    linter === "eslint"
      ? await eslintCheck(root, plan.lintFiles)
      : linter === "biome"
        ? await biomeCheck(root, plan.lintFiles, { write: true })
        : skipped("lint", "lint: none");
  const rest = await Promise.all([
    plan.workspaces
      ? typecheckWorkspaces(root, plan.workspaces.affected, {
          includeRoot: plan.workspaces.includeRoot,
          incremental: true,
        })
      : typecheck(root, { incremental: true }),
    ...(plan.runner === "vitest" && !plan.projects
      ? [Promise.resolve(vitestListFailed())]
      : plan.projects
        ? [
            ...(plan.tests.bun.length
              ? [bunTests(root, plan.tests.bun, plan.allTests.bun)]
              : []),
            vitestProjects(root, plan.tests.worker, plan.projects),
          ]
        : [
            bunTests(root, plan.tests.bun, plan.allTests.bun),
            workerTests(root, plan.tests.worker),
          ]),
  ]);
  const results = [lint, ...rest];
  if (plan.crashOrphans?.length) {
    results.push({
      name: "crash-rules",
      ok: false,
      ms: 0,
      output: plan.crashOrphans.join("\n"),
    });
  }
  const ms = performance.now() - start;
  const summary = summaryLine({ command: "check", plan, results, ms });
  return { ok: results.every((r) => r.ok), plan, results, ms, summary };
}

export async function checkCommand(
  root: string,
  opts: { base?: string; mode?: OutputMode },
): Promise<number> {
  const out = await runCheck(root, opts);
  emit({ command: "check", ...out }, opts.mode ?? "compact");
  return out.ok ? 0 : 1;
}
