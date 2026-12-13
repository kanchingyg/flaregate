## flaregate (test gate)

- After every edit run `npm run {{check}}` (or `npm run flaregate -- hook check` from a Cursor/OpenCode/shell hook). Never run the full test suite inside the edit loop.
- Before reporting done or pushing run `npm run {{ship}}` locally. Never skip it. Flaregate does **not** run in GitHub Actions or Workers Builds — it is dev-side only.
- flaregate is not a dependency: it runs through the pinned `npx` in the `flaregate` script, so deploy builds never install it. Never `npx flaregate` (that is an unrelated npm package name); re-pin with `npm run flaregate -- init --no-install --ref <sha>`. Never run flaregate when `WORKERS_CI=1`.
- Tests run the way the repo runs them: its own vitest config and projects when its test scripts use vitest; otherwise pure tests under `bun test` and Worker tests (`*.worker.test.ts`, or importing `cloudflare:workers` / `cloudflare:test`) under Node + vitest (`@cloudflare/vitest-plugin` / Miniflare). Prefer `remoteBindings: false` for offline CI-like runs.
- After pushing, run `npm run {{verify}} -- <sha>` for the live Workers Builds verdict (Cloudflare’s GitHub check runs).
- Output is compact: one line on pass; on fail only the failing steps with exact `file:line:col`. Fix what it shows; use `-v` only if the distilled output isn't enough, `--json` for scripts.
- `security` in `ship` blocks by default: fix D1 SQL to use `?` + `.bind()`, never commit `.dev.vars`, never put secrets in wrangler `vars` (`wrangler secret put`). Apply the suggested fix in the failure output, then re-run `ship`.
- Flaredump / `.cfreplay.json` captures seed infected tests via `crashRules` in `flaregate.config.json` (pin, maxAffectedFiles, oversize). Export a Vitest regression from the capture so the gate keeps it.
- Opt-in only: run `init` in each repo that should use flaregate; it will not scan or migrate sibling repos.
