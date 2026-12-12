import { loadConfig } from "../config.ts";
import { appendDevlog } from "../devlog.ts";
import { headSha, writeLastGreen } from "../git.ts";
import { buildPlan } from "../plan.ts";
import { printFailures, summaryLine } from "../report.ts";
import {
  biomeCi,
  bunTests,
  exportsShadow,
  typecheck,
  workerTests,
  wranglerDoctor,
  wranglerDryRun,
} from "../runner.ts";
import type { StepResult } from "../util.ts";

export async function shipCommand(root: string, opts: { base?: string } = {}): Promise<number> {
  const start = performance.now();
  const ci = process.env.WORKERS_CI === "1";
  const plan = buildPlan({
    root,
    config: loadConfig(root),
    ...(opts.base ? { base: opts.base } : {}),
  });
  const parallel = await Promise.all([
    biomeCi(root),
    typecheck(root),
    bunTests(root, "all", plan.allTests.bun),
    workerTests(root, plan.allTests.worker),
    wranglerDoctor(root),
    exportsShadow(root),
  ]);
  const results: StepResult[] = [...parallel];
  // Workers Builds deploys right after this gate, so its dry-run is redundant there.
  if (!ci) results.push(await wranglerDryRun(root));
  const ms = performance.now() - start;
  const ok = results.every((r) => r.ok);
  printFailures(results);
  console.log(summaryLine({ command: "ship", plan, results, ms, all: true }));
  if (!ok) return 1;
  const head = headSha(root);
  if (head) writeLastGreen(root, head);
  if (!ci) appendDevlog(root, plan, results);
  return 0;
}
