## flaregate (test gate)

- After every edit run `npx flaregate check`. Never run the full test suite inside the edit loop.
- Before reporting done or pushing run `npx flaregate ship`. Never push with `--no-verify`.
- Never use Bun to build or deploy a Worker. Use `npm ci` and wrangler.
- Worker tests live in `*.worker.test.ts` or import `cloudflare:workers` / `cloudflare:test` (they run under Node + vitest). Pure logic tests run under `bun test`.
- After `ship`, an Affected / Interactions / Cone / Checked block is appended to `DEVLOG.md`. Reference it in your report.
- After pushing, run `npx flaregate verify <sha>` for the live Workers Builds verdict.
- Output is compact: one line on pass; on fail only the failing steps with exact `file:line:col`. Fix what it shows; use `-v` only if the distilled output isn't enough, `--json` for scripts.
- `security !` in `ship` is a warning: fix D1 SQL to use `?` + `.bind()`, never commit `.dev.vars`, never put secrets in wrangler `vars` (`wrangler secret put`).
