import { existsSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { loadConfig } from "../config.ts";
import { BIOME_EXT, buildPlan } from "../plan.ts";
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

export async function hookCommand(root: string, which: string | undefined): Promise<number> {
  const input = await readStdinJson();
  if (which === "stop") {
    if (input.stop_hook_active === true) return 0; // prevents an infinite stop loop
    // Chat-only turns change nothing: skip the full tsc instead of paying for it every stop.
    const peek = buildPlan({ root, config: loadConfig(root), write: false });
    if (peek.affected.length === 0 && peek.deleted.length === 0) return 0;
    const out = await runCheck(root, {});
    if (out.ok) return 0;
    const failing = out.results
      .filter((r) => !r.ok)
      .map((r) => `── ${r.name} failed ──\n${r.output.trim()}`)
      .join("\n\n");
    process.stderr.write(`${failing}\n\n${out.summary}\n`);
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
