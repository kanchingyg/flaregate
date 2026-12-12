## flaregate (test gate)

- After every edit run `npx flaregate check`. Never run the full test suite inside the edit loop.
- Before reporting done or pushing run `npx flaregate ship`. Never push with `--no-verify`.
- Never use Bun to build or deploy a Worker. Use `npm ci` and wrangler.
- Worker tests live in `*.worker.test.ts` or import `cloudflare:workers` / `cloudflare:test` (they run under Node + vitest). Pure logic tests run under `bun test`.
- After `ship`, an Affected / Interactions / Cone / Checked block is appended to `DEVLOG.md`. Reference it in your report.
- After pushing, run `npx flaregate verify <sha>` for the live Workers Builds verdict.
