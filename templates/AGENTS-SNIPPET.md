## flaregate (test gate)

- After every edit run `npm run {{check}}`. Never run the full test suite inside the edit loop.
- Before reporting done or pushing run `npm run {{ship}}` (GitHub Actions runs it on every push too). Never skip it.
- flaregate is not a dependency: it runs through the pinned `npx` in the `flaregate` script, so deploy builds never install it. Never `npx flaregate` (that is an unrelated npm package name); re-pin with `npm run flaregate -- init --no-install --ref <sha>`.
- Tests run the way the repo runs them: its own vitest config and projects when its test scripts use vitest; otherwise pure tests under `bun test` and Worker tests (`*.worker.test.ts`, or importing `cloudflare:workers` / `cloudflare:test`) under Node + vitest.
- After pushing, run `npm run {{verify}} -- <sha>` for the live Workers Builds verdict.
- Output is compact: one line on pass; on fail only the failing steps with exact `file:line:col`. Fix what it shows; use `-v` only if the distilled output isn't enough, `--json` for scripts.
- `security !` in `ship` is a warning: fix D1 SQL to use `?` + `.bind()`, never commit `.dev.vars`, never put secrets in wrangler `vars` (`wrangler secret put`).
