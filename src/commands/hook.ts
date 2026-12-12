import { loadConfig } from "../config.ts";
import { buildPlan } from "../plan.ts";
import { formatFailures } from "../report.ts";
import { runCheck } from "./check.ts";

/**
 * Claude Code hook entry. Fail-safe by design: `FLAREGATE_DISABLE=1` turns every hook into a
 * no-op, and any unexpected crash exits 0 (fail open) so a flaregate bug never bricks a session.
 * Only a real, completed check failure returns 2 (which tells Claude to keep working).
 * The stdin payload is never read, so a pipe that stays open cannot hang the hook.
 */
export async function hookCommand(root: string, which: string | undefined): Promise<number> {
  if (process.env.FLAREGATE_DISABLE === "1") return 0;
  try {
    return await runHook(root, which);
  } catch (e) {
    process.stderr.write(
      `flaregate hook ${which ?? "?"}: internal error, failing open: ${e instanceof Error ? e.message : String(e)}\n`,
    );
    return 0;
  }
}

async function runHook(root: string, which: string | undefined): Promise<number> {
  if (which === "stop") {
    // No `stop_hook_active` early exit: the fix must be re-verified. Claude Code caps stop-hook
    // blocks itself, so the loop is bounded.
    // Chat-only turns change nothing: skip the full tsc instead of paying for it every stop.
    const peek = buildPlan({ root, config: loadConfig(root), write: false });
    if (peek.affected.length === 0 && peek.deleted.length === 0) return 0;
    const out = await runCheck(root, {});
    if (out.ok) return 0;
    // A missing tool (tsc/biome/vitest not installed) is not something the agent can fix by
    // editing code: warn and fail open instead of trapping the session in a stop loop.
    const missing = out.results.filter((r) => !r.ok && r.missing);
    const real = out.results.filter((r) => !r.ok && !r.missing);
    if (real.length === 0) {
      process.stderr.write(
        `flaregate hook stop: skipped (${missing.map((r) => `${r.name}: ${r.output.split("\n")[0]}`).join("; ")})\n`,
      );
      return 0;
    }
    process.stderr.write(`${formatFailures(out.results, "compact")}\n\n${out.summary}\n`);
    return 2;
  }
  // Hooks written by v0.2 init also call `post-edit`; it is gone (use `check`), so stay silent.
  if (which === "post-edit") return 0;
  process.stderr.write("usage: flaregate hook stop\n");
  return 0;
}
