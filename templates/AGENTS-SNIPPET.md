## flaregate (test gate)

- After every edit run `bun run {{check}}` (or `bun run flaregate -- hook check` from a Cursor/OpenCode/shell hook). Never run the full test suite inside the edit loop. If the script is `fg:check`, that is the gate — do **not** run a legacy repo `check` script instead.
- **Never** run raw `tsc`, `bun run types`, or any full-repo typecheck while editing — that is what `bun run {{check}}` is for (affected lint/tests + cached typecheck). Full typecheck lives in `bun run {{ship}}` only.
- Before reporting done or pushing run `bun run {{ship}}` locally. Never skip it. Flaregate does **not** run in GitHub Actions or Workers Builds — it is dev-side only.
- flaregate is not a dependency: it runs through the pinned github launcher in the `flaregate` script, so deploy builds never install it. After edits use **`bun run {{check}}` / `bun run {{ship}}` / `bun run {{verify}}` only** — never raw `tsc` and never a bare `npx flaregate` / `bunx flaregate` (wrong package / broken github bin). Re-pin with `bun run flaregate -- init --no-install --ref <sha>`. Never run flaregate when `WORKERS_CI=1`.
- Tests run the way the repo runs them: its own vitest config and projects when its test scripts use vitest; otherwise pure tests under `bun test` and Worker tests (`*.worker.test.ts`, or importing `cloudflare:workers` / `cloudflare:test`) under Node + vitest (`@cloudflare/vitest-plugin` / Miniflare). Prefer `remoteBindings: false` for offline CI-like runs.
- After pushing, run `bun run {{verify}} -- <sha>` for the live Workers Builds verdict (Cloudflare’s GitHub check runs).
- Output is compact: one line on pass; on fail only the failing steps with exact `file:line:col`. Fix what it shows; use `-v` only if the distilled output isn't enough, `--json` for scripts.
- `security` in `ship`: tracked `.dev.vars`, plaintext wrangler `vars` secrets, and a missing lockfile **block**; D1 / isolate-state / SSRF-ish `fetch` heuristics **warn** (fix them when you can). Apply the suggested fix in the failure output, then re-run `ship`.
- Flaredump / `.cfreplay.json` captures seed infected tests via `crashRules` in `flaregate.config.json` (pin, maxAffectedFiles, oversize). Export a Vitest regression from the capture so the gate keeps it.
- Opt-in only: run `init` in each repo that should use flaregate; it will not scan or migrate sibling repos.
