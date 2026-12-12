import { loadConfig } from "../config.ts";
import { buildPlan, type Plan } from "../plan.ts";
import { printFailures, summaryLine } from "../report.ts";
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
  const results = await Promise.all([
    biomeCheck(root, plan.lintFiles, { write: true }),
    typecheck(root),
    bunTests(root, plan.tests.bun, plan.allTests.bun),
    workerTests(root, plan.tests.worker),
  ]);
  const ms = performance.now() - start;
  const summary = summaryLine({ command: "check", plan, results, ms });
  return { ok: results.every((r) => r.ok), plan, results, ms, summary };
}

export async function checkCommand(
  root: string,
  opts: { base?: string; json?: boolean },
): Promise<number> {
  const out = await runCheck(root, opts);
  if (opts.json) {
    console.log(
      JSON.stringify(
        { plan: out.plan, ok: out.ok, results: out.results, summary: out.summary },
        null,
        2,
      ),
    );
    return out.ok ? 0 : 1;
  }
  printFailures(out.results);
  console.log(out.summary);
  return out.ok ? 0 : 1;
}
