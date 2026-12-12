// Workers Builds gate. Set the build command to: node scripts/ci-gate.mjs
// (or chain it before your deploy command). The Workers Builds image ships
// Bun 1.4.x and Node 22/24; flaregate itself runs under Node.
import { spawnSync } from "node:child_process";

if (process.env.WORKERS_CI !== "1") process.exit(0);

console.log(`flaregate ci-gate: commit ${process.env.WORKERS_CI_COMMIT_SHA ?? "unknown"}`);
const r = spawnSync("npx", ["--no-install", "flaregate", "ship"], {
  stdio: "inherit",
  shell: process.platform === "win32",
});
if (r.status !== 0) {
  console.error("flaregate ci-gate: ship failed, blocking the deploy");
  process.exit(r.status ?? 1);
}
