import { loadConfig } from "../config.ts";
import { buildPlan, type Plan } from "../plan.ts";
import { emit, type OutputMode, summaryLine } from "../report.ts";
import { biomeCheck, bunTests, typecheck, workerTests } from "../runner.ts";
import type { StepResult } from "../util.ts";

export interface CheckOutcome {
  ok: boolean;
  plan: Plan;
  results: StepResult[];
  ms: number;
  summary: string;
}

export async function runCheck(root: string, opts: { base?: string }): Promise<CheckOutcome> {
  const start = performance.now();
  const plan = buildPlan({
    root,
    config: loadConfig(root),
    ...(opts.base ? { base: opts.base } : {}),
  });
  // Formatting rewrites files, so it finishes before anything reads them.
  const lint = await biomeCheck(root, plan.lintFiles, { write: true });
  const rest = await Promise.all([
    typecheck(root),
    bunTests(root, plan.tests.bun, plan.allTests.bun),
    workerTests(root, plan.tests.worker),
  ]);
  const results = [lint, ...rest];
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
