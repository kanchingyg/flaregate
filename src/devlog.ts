import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { headSha } from "./git.ts";
import type { Plan } from "./plan.ts";
import { mark } from "./report.ts";
import type { StepResult } from "./util.ts";

const CAP = 15;
export const DEVLOG_PATH = ".cache/flaregate/devlog.md";

function list(label: string, items: string[]): string {
  const shown = items.slice(0, CAP).join(", ");
  const more = items.length > CAP ? `, +${items.length - CAP} more` : "";
  return `- ${label} (${items.length}): ${shown}${more}`;
}

/** Appends a record of a green ship to the (gitignored) cache dir, never the repo itself. */
export function appendDevlog(root: string, plan: Plan, results: StepResult[]): void {
  const file = join(root, DEVLOG_PATH);
  const sha = (headSha(root) ?? "unknown").slice(0, 7);
  const checked = results.map((r) => `${r.name} ${mark(r)}`).join(" · ");
  const entry = [
    `## ${new Date().toISOString()} · ship ${sha}`,
    "",
    list("Affected", plan.affected),
    list("Cone", plan.cone),
    `- Checked: ${checked}`,
    "",
  ].join("\n");
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${entry}\n`);
}
