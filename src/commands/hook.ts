import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { loadConfig } from "../config.ts";
import { isClean } from "../git.ts";
import { buildPlan } from "../plan.ts";
import { formatFailures } from "../report.ts";
import { runCheck } from "./check.ts";

/**
 * Claude Code hook entry. Fail-safe by design: `FLAREGATE_DISABLE=1` turns every hook into a
 * no-op, and any unexpected crash exits 0 (fail open) so a flaregate bug never bricks a session.
 * Only a real, completed check failure blocks: `{"decision":"block"}` on stdout with exit 0, which
 * Claude Code always honours (exit 2 can be read as non-blocking). At most STOP_BLOCK_CAP blocks
 * in a row; the next stop is let through so an edit-stop-edit loop can't run forever.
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

export const STOP_BLOCK_CAP = 3;
const BLOCKS_PATH = ".cache/flaregate/stop-blocks";

async function runHook(root: string, which: string | undefined): Promise<number> {
  if (which === "stop") {
    // No `stop_hook_active` early exit: the fix must be re-verified; our own cap bounds the loop.
    const blocks = join(root, BLOCKS_PATH);
    // Nothing uncommitted means nothing this turn can fix by editing: reset and let it stop.
    if (isClean(root)) return resetBlocks(blocks);
    // Chat-only turns change nothing: skip the full tsc instead of paying for it every stop.
    const peek = buildPlan({ root, config: loadConfig(root), write: false });
    if (peek.affected.length === 0 && peek.deleted.length === 0) return resetBlocks(blocks);
    const out = await runCheck(root, {});
    if (out.ok) return resetBlocks(blocks);
    // A missing tool (tsc/biome/vitest not installed) is not something the agent can fix by
    // editing code: warn and fail open instead of trapping the session in a stop loop.
    const missing = out.results.filter((r) => !r.ok && r.missing);
    const real = out.results.filter((r) => !r.ok && !r.missing);
    if (real.length === 0) {
      process.stderr.write(
        `flaregate hook stop: skipped (${missing.map((r) => `${r.name}: ${r.output.split("\n")[0]}`).join("; ")})\n`,
      );
      return resetBlocks(blocks);
    }
    const n = readBlocks(blocks) + 1;
    if (n > STOP_BLOCK_CAP) {
      process.stderr.write(
        `flaregate hook stop: still failing after ${STOP_BLOCK_CAP} blocks, letting Claude stop. ${out.summary}\n`,
      );
      return resetBlocks(blocks);
    }
    mkdirSync(dirname(blocks), { recursive: true });
    writeFileSync(blocks, String(n));
    const reason = `${formatFailures(out.results, "compact")}\n\n${out.summary}\n(flaregate stop block ${n}/${STOP_BLOCK_CAP})`;
    process.stdout.write(`${JSON.stringify({ decision: "block", reason })}\n`);
    return 0;
  }
  // Hooks written by v0.2 init also call `post-edit`; it is gone (use `check`), so stay silent.
  if (which === "post-edit") return 0;
  process.stderr.write("usage: flaregate hook stop\n");
  return 0;
}

function readBlocks(path: string): number {
  try {
    return Number.parseInt(readFileSync(path, "utf8"), 10) || 0;
  } catch {
    return 0;
  }
}

function resetBlocks(path: string): 0 {
  rmSync(path, { force: true });
  return 0;
}
