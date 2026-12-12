import type { Plan } from "./plan.ts";
import { fmtMs, type StepResult } from "./util.ts";

export const mark = (r: StepResult | undefined): string =>
  !r ? "–" : r.skipped ? "–" : r.ok ? "✓" : "✗";

export function printFailures(results: StepResult[]): void {
  for (const r of results) {
    if (r.ok) continue;
    console.error(`\n── ${r.name} failed ──`);
    console.error(r.output.trim());
  }
}

export function summaryLine(opts: {
  command: "check" | "ship";
  plan: Plan;
  results: StepResult[];
  ms: number;
  all?: boolean;
}): string {
  const { command, plan, results, ms } = opts;
  const ok = results.every((r) => r.ok);
  const bun = opts.all ? plan.allTests.bun.length : plan.tests.bun.length;
  const worker = opts.all ? plan.allTests.worker.length : plan.tests.worker.length;
  const scope =
    command === "ship" || plan.mode === "full"
      ? `${opts.all ? "all" : "full"} ${bun + worker}`
      : `infected ${bun + worker}`;
  const parts = results.map((r) => `${r.name} ${mark(r)}`);
  return `flaregate ${command} ${ok ? "✓" : "✗"} ${scope} (bun ${bun} · worker ${worker}) · ${parts.join(" · ")} · ${fmtMs(ms)} [baseline ${plan.baseline.source} ${plan.baseline.sha.slice(0, 7)}]`;
}
