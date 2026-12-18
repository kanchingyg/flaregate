import type { Plan } from "./plan.ts";
import { fmtMs, type StepResult } from "./util.ts";

export type OutputMode = "compact" | "json" | "verbose";

export const mark = (r: StepResult | undefined): string =>
  !r ? "–" : r.skipped ? "–" : r.warn ? "!" : r.ok ? "✓" : "✗";

// CSI sequences, plus OSC (e.g. biome's OSC-8 hyperlinks) ended by BEL or by ST (ESC \\).
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching ANSI escapes is the point
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;
export const stripAnsi = (s: string): string => s.replace(ANSI, "");

/**
 * Lines that are pure noise in a failure report: banners, progress, timing, passing tests,
 * summary tallies. Everything else (diagnostics, failing tests, stack frames in user code,
 * expect diffs) is kept.
 */
const NOISE: RegExp[] = [
  /^\s*$/,
  /^bun test v/i,
  /^\s*RUN\s+v\d/,
  /^\s*(?:✓|√|\(pass\)|PASS\b)/,
  /^\s*\d+ pass(?:ed)?\b/i,
  /^\s*\d+ (?:skip|todo)\b/i,
  /^\s*\d+ expect\(\) calls?/i,
  /^\s*Ran \d+ tests? across/i,
  /^\s*(?:Test Files|Tests|Start at|Duration|Snapshots)\s{2,}/,
  /^\s*Checked \d+ files? in/i,
  /^\s*(?:No fixes applied|Fixed \d+ files?)\.?$/i,
  /^\s*[⎯─━=\-–_*·.]{6,}\s*$/,
  /^\s*at .*node_modules[\\/]/,
  /^\s*at (?:node:|processTicksAndRejections|async Promise\.all)/,
  /^\s*⛅️ wrangler /,
  /^\s*(?:\(node:\d+\) )?ExperimentalWarning:/,
  /^\s*\(Use `node --trace-warnings/,
  /^\s*workerd\/\S*.*\binfo:/i,
  /^\s*\[(?:vpw|mf|wrangler|miniflare):inf(?:o)?\]/i,
  /^\s*(?:Total Upload|Your Worker has access|--dry-run: exiting now)/i,
  /^\s*Binding\s{2,}Resource/,
  /^\s*(?:[\w@.-]+[\\/])*[\w@.-]+\.(?:test|spec)\.[a-z]+:\s*$/i, // bun prints the file header (bare or with a path) even for passing files
];

export interface Distilled {
  lines: string[];
  /** Diagnostic lines (file:line:col, failing tests, errors) for --json. */
  errors: string[];
  omitted: number;
}

const DIAGNOSTIC =
  /(?:[\w./\\@-]+\.[a-z]{1,5}[:(]\d+(?:[:,]\d+)?\)?)|\(fail\)|✗|×|\bFAIL\b|\berror\b|\bTS\d{4}\b|AssertionError|Expected|Received/i;

/** One minified HTML page in an assertion diff would otherwise eat the whole report. */
const MAX_LINE = 300;
const clip = (l: string): string =>
  l.length > MAX_LINE ? `${l.slice(0, MAX_LINE)}… (+${l.length - MAX_LINE} chars)` : l;

export function distill(raw: string, max = 40): Distilled {
  const counts = new Map<string, number>();
  const order: string[] = [];
  for (const rawLine of stripAnsi(raw).replaceAll("\r", "").split("\n")) {
    const line = rawLine.trimEnd();
    if (NOISE.some((re) => re.test(line))) continue;
    const key = line.trim();
    const n = counts.get(key) ?? 0;
    if (n === 0) order.push(line);
    counts.set(key, n + 1);
  }
  const collapsed = order.map((l) => {
    const n = counts.get(l.trim()) ?? 1;
    return n > 1 ? `${l} (x${n})` : l;
  });
  const errors = collapsed.filter((l) => DIAGNOSTIC.test(l)).map((l) => l.trim());
  // Over the cap, keep the diagnostics (in order) before the context around them.
  const diag = collapsed.filter((l) => DIAGNOSTIC.test(l));
  const lines = (
    collapsed.length <= max ? collapsed : (diag.length ? diag : collapsed).slice(0, max)
  ).map(clip);
  return { lines, errors, omitted: Math.max(0, collapsed.length - lines.length) };
}

/** Failing steps only, distilled (compact) or raw (verbose). Goes to stderr. */
export function formatFailures(results: StepResult[], mode: OutputMode): string {
  const blocks: string[] = [];
  for (const r of results) {
    if (r.ok && !r.warn) continue;
    if (mode === "verbose") {
      blocks.push(`── ${r.name} ${r.ok ? "!" : "failed"} ──\n${r.output.trimEnd()}`);
      continue;
    }
    const d = distill(r.output);
    const body = d.lines.length
      ? d.lines.join("\n")
      : "(no diagnostic output; re-run with --verbose)";
    const tail = d.omitted ? `\n... (+${d.omitted} lines, re-run with --verbose)` : "";
    blocks.push(`── ${r.name} ${mark(r)} ──\n${body}${tail}`);
  }
  return blocks.join("\n\n");
}

/** Passing raw tool output, only printed in --verbose mode. */
export function formatPassing(results: StepResult[]): string {
  return results
    .filter((r) => r.ok && !r.warn && !r.skipped && r.output.trim())
    .map((r) => `── ${r.name} ✓ ──\n${r.output.trimEnd()}`)
    .join("\n\n");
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
  const total = plan.allTests.bun.length + plan.allTests.worker.length;
  const bun = opts.all ? plan.allTests.bun.length : plan.tests.bun.length;
  const worker = opts.all ? plan.allTests.worker.length : plan.tests.worker.length;
  const label = opts.all ? "all" : plan.mode === "full" ? "full" : "infected";
  const ran = results.filter((r) => !r.skipped).length;
  const steps = results.map((r) => `${r.name} ${mark(r)}`).join(" ");
  return (
    `flaregate ${command} ${ok ? "✓" : "✗"} ${label} ${bun + worker}/${total} test files ` +
    `(bun ${bun} · worker ${worker}) · ${steps} · ran ${ran} skipped ${results.length - ran} · ` +
    `${fmtMs(ms)} · base ${plan.baseline.source} ${plan.baseline.sha.slice(0, 7)}`
  );
}

export interface JsonStep {
  name: string;
  ok: boolean;
  skipped: boolean;
  ms: number;
  errors: string[];
  fixes: string[];
}

export const jsonSteps = (results: StepResult[]): JsonStep[] =>
  results.map((r) => ({
    name: r.name,
    ok: r.ok,
    skipped: !!r.skipped,
    ms: Math.round(r.ms),
    errors: r.ok && !r.warn ? [] : distill(r.output, Number.POSITIVE_INFINITY).errors,
    fixes: r.ok && !r.warn ? [] : (r.fixes ?? []),
  }));

export function jsonReport(opts: {
  command: "check" | "ship";
  plan: Plan;
  results: StepResult[];
  ms: number;
  all?: boolean;
}): string {
  const { plan, results } = opts;
  const pick = opts.all ? plan.allTests : plan.tests;
  return JSON.stringify(
    {
      command: opts.command,
      ok: results.every((r) => r.ok),
      mode: opts.all ? "all" : plan.mode,
      ms: Math.round(opts.ms),
      baseline: plan.baseline,
      tests: {
        bun: pick.bun.length,
        worker: pick.worker.length,
        total: plan.allTests.bun.length + plan.allTests.worker.length,
      },
      fullSweep: plan.fullSweep,
      runtimeEdges: plan.runtimeEdges,
      affected: plan.affected,
      steps: jsonSteps(results),
    },
    null,
    2,
  );
}

/** Shared printer for check/ship. Returns nothing; callers decide the exit code. */
export function emit(
  opts: { command: "check" | "ship"; plan: Plan; results: StepResult[]; ms: number; all?: boolean },
  mode: OutputMode,
  write: { out: (s: string) => void; err: (s: string) => void } = {
    out: (s) => process.stdout.write(`${s}\n`),
    err: (s) => process.stderr.write(`${s}\n`),
  },
): void {
  if (mode === "json") {
    write.out(jsonReport(opts));
    return;
  }
  if (mode === "verbose") {
    const passing = formatPassing(opts.results);
    if (passing) write.out(passing);
  }
  const failures = formatFailures(opts.results, mode);
  if (failures) write.err(failures);
  write.out(summaryLine(opts));
}
