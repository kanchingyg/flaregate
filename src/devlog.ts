import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { headSha } from "./git.ts";
import type { Plan } from "./plan.ts";
import { mark } from "./report.ts";
import type { StepResult } from "./util.ts";

const CAP = 15;

function list(label: string, items: string[]): string {
  const shown = items.slice(0, CAP).join(", ");
  const more = items.length > CAP ? `, +${items.length - CAP} more` : "";
  return `- ${label} (${items.length}): ${shown}${more}`;
}

export function appendDevlog(root: string, plan: Plan, results: StepResult[]): void {
  const file = join(root, "DEVLOG.md");
  const sha = (headSha(root) ?? "unknown").slice(0, 7);
  const checked = results
    .map((r) => {
      const count =
        r.name === "bun"
          ? ` ${plan.allTests.bun.length}`
          : r.name === "worker"
            ? ` ${plan.allTests.worker.length}`
            : "";
      return `${r.name}${r.skipped ? "" : count} ${mark(r)}`;
    })
    .join(" · ");
  const entry = [
    `## ${new Date().toISOString()} · ship ${sha}`,
    list("Affected", plan.affected),
    list("Interactions", plan.interactions),
    list("Cone", plan.cone),
    `- Checked: ${checked}`,
    "",
  ].join("\n");
  if (!existsSync(file)) writeFileSync(file, "# DEVLOG\n\n");
  appendFileSync(file, `${entry}\n`);
}
