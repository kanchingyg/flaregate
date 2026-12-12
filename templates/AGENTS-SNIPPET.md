## flaregate (test gate)

- After every edit run `npm run check`. Never run the full test suite inside the edit loop.
- Before reporting done or pushing run `npm run ship` (GitHub Actions runs it on every push too). Never skip it.
- flaregate is not a dependency: it runs through the pinned `npx` in the `flaregate` script, so deploy builds never install it. Never `npx flaregate` (that is an unrelated npm package name); re-pin with `npm run flaregate -- init --no-install --ref <sha>`.
- Never use Bun to build or deploy a Worker. Use `npm ci` and wrangler.
- Worker tests live in `*.worker.test.ts` or import `cloudflare:workers` / `cloudflare:test` (they run under Node + vitest). Pure logic tests run under `bun test`.
- After pushing, run `npm run verify -- <sha>` for the live Workers Builds verdict.
- Output is compact: one line on pass; on fail only the failing steps with exact `file:line:col`. Fix what it shows; use `-v` only if the distilled output isn't enough, `--json` for scripts.
- `security !` in `ship` is a warning: fix D1 SQL to use `?` + `.bind()`, never commit `.dev.vars`, never put secrets in wrangler `vars` (`wrangler secret put`).
