---
name: flaregate
description: Test, verify and ship changes to a Cloudflare Workers repo. Use when editing Worker code, running tests, checking a change before reporting done, pushing, or confirming a Workers Builds deploy.
---

# flaregate

A blast-radius test gate: each run computes the files "infected" since the last green commit, then runs lint, a full typecheck and only the affected tests.

## Contract

- After every edit: `npx flaregate check`. Never run the full suite in the edit loop.
- Before reporting done or pushing: `npx flaregate ship` (full gate, then dry-run deploy). Never `--no-verify`.
- Never use Bun to build or deploy a Worker: `npm ci` + wrangler.
- Worker tests live in `*.worker.test.ts` or import `cloudflare:workers` / `cloudflare:test`; they run under Node with vitest and `@cloudflare/vitest-plugin`. Pure logic tests run under `bun test`.
- After `ship`, an Affected / Interactions / Cone / Checked block is appended to `DEVLOG.md`. Cite it in your report.
- After pushing: `npx flaregate verify <sha>` for the live Workers Builds verdict (exit 0 ok, 1 failed, 2 timeout).

## Output

- Default: one line on pass. On fail, only failing steps: ANSI/banners/passing lines stripped, duplicates collapsed `(xN)`, `file:line:col` and failing test names kept, capped at 40 lines.
- `--json`: `steps: [{ name, ok, skipped, ms, errors[] }]`. `-v` / `--verbose`: full raw output.
- Marks: `✓` pass, `✗` fail, `!` warning (security findings; warn-only unless `"security": true`), `–` skipped.

## Reading the plan

`npx flaregate plan` (or `.cache/affected/plan.json` after any run):

- `affected`: changed files; `deleted`: removed or renamed-from paths.
- `interactions`: affected files plus importers that consume the exports that actually changed.
- `cone`: reverse-only transitive importers of the affected files.
- `runtimeEdges`: edges invisible to imports (migrations to worker tests, worker entry to SELF tests).
- `tests` / `allTests`: split into `bun` and `worker`. `mode` is `infected` or `full`.

`fullSweep` lists why everything runs: a changed wrangler config, tsconfig, lockfile, ambient `.d.ts`, env types, or too many infected tests. It is not an error; it means the blast radius cannot be bounded.

## Troubleshooting

- Miniflare under Bun fails with `ECONNRESET`: worker tests must run under Node. flaregate always starts vitest as `node <vitest bin>`.
- TypeScript 7 `tsc` is the native compiler; flaregate runs it in full (`tsc --noEmit`) on every run, never per file.
- A hook misbehaving: `FLAREGATE_DISABLE=1` turns every flaregate hook into a no-op. Hooks fail open on internal errors.
- Wrong baseline: `npx flaregate check --base <ref>`, or `npx flaregate mark-green` once the tree is known good.
