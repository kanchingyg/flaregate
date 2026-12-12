import { existsSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { loadConfig } from "../config.ts";
import { BIOME_EXT, buildPlan } from "../plan.ts";
import { formatFailures } from "../report.ts";
import { resolveBin, run } from "../util.ts";
import { runCheck } from "./check.ts";

async function readStdinJson(): Promise<Record<string, unknown>> {
  if (process.stdin.isTTY) return {};
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * Claude Code hook entry. Fail-safe by design: `FLAREGATE_DISABLE=1` turns every hook into a
 * no-op, and any unexpected crash exits 0 (fail open) so a flaregate bug never bricks a session.
 * Only a real, completed check failure returns 2 (which tells Claude to keep working).
 */
export async function hookCommand(
  root: string,
  which: string | undefined,
  /** Hook payload; read from stdin when omitted (tests pass it directly). */
  input?: Record<string, unknown>,
): Promise<number> {
  if (process.env.FLAREGATE_DISABLE === "1") return 0;
  try {
    return await runHook(root, which, input ?? (await readStdinJson()));
  } catch (e) {
    process.stderr.write(
      `flaregate hook ${which ?? "?"}: internal error, failing open: ${e instanceof Error ? e.message : String(e)}\n`,
    );
    return 0;
  }
}

async function runHook(
  root: string,
  which: string | undefined,
  input: Record<string, unknown>,
): Promise<number> {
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
  if (which === "post-edit") {
    try {
      const ti = input.tool_input as { file_path?: unknown } | undefined;
      const fp = typeof ti?.file_path === "string" ? ti.file_path : null;
      if (!fp) return 0;
      const abs = isAbsolute(fp) ? fp : resolve(root, fp);
      const rel = relative(root, abs);
      if (rel.startsWith("..") || isAbsolute(rel) || !existsSync(abs) || !BIOME_EXT.test(abs))
        return 0;
      const bin = resolveBin(root, "@biomejs/biome", "biome");
      if (!bin) return 0;
      await run("format", "node", [bin, "format", "--write", abs], { cwd: root });
    } catch {
      /* never block an edit */
    }
    return 0;
  }
  process.stderr.write("usage: flaregate hook <stop|post-edit>\n");
  return 0;
}
