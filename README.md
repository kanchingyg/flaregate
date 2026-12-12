# flaregate

A blast-radius test gate for Cloudflare Workers repos written by AI agents. After every edit it works out which files are "infected" since the last green commit, then runs lint, a full typecheck and only the tests that can be affected. Before you ship, it runs everything once and records the result.

## Install

```sh
npx github:kanchingyg/flaregate init      # or: bunx github:kanchingyg/flaregate init
```

`init` runs in a git repo with a `package.json`. It adds scripts, devDependencies for the tools flaregate drives (`typescript`, `@biomejs/biome`, `wrangler`, `vitest`, `@cloudflare/vitest-plugin`; installed with the repo's package manager: `packageManager` in `package.json`, else `bun.lock`/`bun.lockb` → `bun add -d`, `pnpm-lock.yaml` → `pnpm add -D`, `yarn.lock` → `yarn add -D`, otherwise `npm install -D`), `biome.json` (ignoring the generated `worker-configuration.d.ts`; baselined on an existing repo, see below), `vitest.config.ts` (only once the repo has Worker tests; it has no `include` filter, flaregate passes the files), the Claude Code stop hook, `.github/workflows/flaregate.yml` (runs `ship` on every push and pull request; while the flaregate repo is private, add a repo secret `FLAREGATE_TOKEN`, a fine-grained token with read access to `kanchingyg/flaregate`, otherwise the job is skipped with a notice), and an agent-contract block in `AGENTS.md` between `<!-- flaregate:begin -->` / `<!-- flaregate:end -->`, replaced in place on every run (that is the only copy of the rules: if you use `CLAUDE.md`, have it `@AGENTS.md`). There is no `pre-push` hook. Every modified file is first copied to `<file>.bak` (and `*.bak` is gitignored), JSON is merged rather than replaced, and running it twice changes nothing.

Flags: `--no-install`, `--ref <sha>` (the flaregate commit to pin; default `main`).

**Dev only, never in a deploy build.** flaregate is not a dependency of your repo. `init` adds one script, `"flaregate": "npx -y github:kanchingyg/flaregate#<ref>"` (a git spec, so a private flaregate repo is fetched with your own git credentials; a full commit SHA is written as its 12-char prefix because `npx github:…#<40-char sha>` fails with "GitFetcher requires an Arborist constructor"), and `check` / `ship` / `verify` and the stop hook call it through `npm run -s flaregate -- …`. So `npm ci` (or `npm ci --omit=dev`) on Workers Builds never fetches, builds or runs flaregate, and nothing of flaregate goes into the Workers Builds build command: `ship` runs locally and in GitHub Actions. `dist/` is committed, so the npx install needs no build step and no `bun`; the first run downloads it (a few seconds), later runs reuse npm's cache (about 1.4 s of npx overhead). Pin a commit SHA, not a branch: re-run `npm run flaregate -- init --no-install --ref <sha>` to move. Re-running `init` also migrates an older install: it removes the `flaregate` devDependency and `trustedDependencies` entry, re-pins the scripts it wrote and replaces the old `npx --no-install flaregate hook stop` hook. If an older `scripts/ci-gate.mjs` runs flaregate on Workers Builds, delete it and drop it from the build command.

Working on flaregate itself: rebuild with `bun run dist` and commit `dist/` (the script is not named `build`: npm would then try to build a git install, which breaks a SHA-pinned npx) together with the `src/` change.

**Several Workers.** Every tracked `wrangler.{jsonc,json,toml}` is a Worker (set `wranglerConfigs` to choose them): `ship` dry-runs each one whose assets are built (a config with `assets` but no built directory, e.g. a Vite-plugin app before its build, is skipped with a note; set `dryRun` to a list, or `false`), and each config's `main` (resolved from the config's folder) and D1 bindings feed the runtime edges. Commands still resolve the git root.

## The three commands

| Command                          | When                             | What it does                                                                                                                                                                                                                                                                                                                                      |
| -------------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `flaregate check [--base <ref>]` | after every edit                 | Biome (with `--write`) on changed files, full `tsc --noEmit`, infected Bun tests, infected Worker tests. One summary line, exit 1 on failure.                                                                                                                                                                                                     |
| `flaregate ship`                 | before reporting done or pushing | `biome ci .`, `tsc --noEmit`, all tests, optional `wrangler-doctor` / `exports-shadow`, the `security` scan, then `wrangler deploy --dry-run`. On a pass it appends a record to `.cache/flaregate/devlog.md`, and records HEAD as last-green only if the working tree is clean (uncommitted changes would otherwise be hidden from later checks). |
| `flaregate verify [sha]`         | after pushing                    | Polls the Workers Builds check run for `HEAD` (or `[sha]`) through `gh` until it passes (0), fails (1) or times out (2). Exits 2 early if no check run appears within `--grace <sec>` (default 120), and 3 on repeated `gh` errors (shown). `--repo`, `--timeout <sec>` (default 1200).                                                           |

Also: `flaregate plan` (print the plan JSON), `flaregate mark-green`, `flaregate hook stop` (Claude Code stop hook).

## Output

Built for agents: the default output is as small as it can be while staying actionable.

| Mode            | Pass                                                                             | Fail                                                                                                                                                                                                                   |
| --------------- | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| default         | one line: status, infected/total tests, per-step marks, ran/skipped, time        | only the failing steps, with ANSI, banners and passing lines stripped, duplicates collapsed as `(xN)`, exact `file:line:col` and failing test names kept, capped at 40 lines (`... (+N lines, re-run with --verbose)`) |
| `--json`        | `{ command, ok, mode, ms, tests, steps: [{ name, ok, skipped, ms, errors[] }] }` | same shape; `errors[]` holds the diagnostic lines                                                                                                                                                                      |
| `-v, --verbose` | full raw tool output                                                             | full raw tool output                                                                                                                                                                                                   |

Step marks: `✓` pass, `✗` fail, `!` warning (passed, findings shown), `–` skipped.

```
flaregate check ✓ infected 66/258 tests (bun 66 · worker 0) · lint ✓ tsc ✓ bun ✓ worker – · ran 3 skipped 1 · 6.0s · base last-green 1943163
```

## Security scan (`ship`)

Deterministic and static (no CVE tables, no network). Warn-only by default: findings print under `── security ! ──` but never block.

- D1 `prepare()` whose SQL is built by `${…}` interpolation or `+` concatenation instead of `?` + `.bind()` (parsed with `oxc-parser`; `UPPER_CASE` constants and `.prepare(…).bind(…)` chains, e.g. `IN (${placeholders})`, are allowed).
- `.dev.vars*` files tracked by git (`.example` / `.sample` / `.template` are fine).
- Secret-looking keys (`*_TOKEN`, `*_SECRET`, `API_KEY`, `PASSWORD`, …) with real values in wrangler `vars` (root, `env.*`, and any other wrangler config in the repo; jsonc and toml).
- No committed lockfile.

Set `"security": true` (or `"error"`) to make findings block `ship`, or `false` to turn the scan off.

## Runtime split

| What                                                                                                                        | Runs under | Command                                                      |
| --------------------------------------------------------------------------------------------------------------------------- | ---------- | ------------------------------------------------------------ |
| Pure logic tests                                                                                                            | Bun        | `bun test <files>`                                           |
| Worker tests (`*.worker.test.ts`, or anything importing `cloudflare:workers` / `cloudflare:test`, directly or transitively) | Node       | `node <vitest> run <files>` with `@cloudflare/vitest-plugin` |
| Biome, `tsc` (TypeScript 7, native), wrangler                                                                               | Node       | always `node <resolved bin>`, never bunx                     |

flaregate itself is built with `bun build --target node` and runs under Node or Bun. Miniflare under Bun fails with `ECONNRESET`, which is why Worker tooling is always started with `node`.

## How the infected-file engine works

1. **Baseline.** The last green commit (`.git/flaregate/last-green`), else the merge-base with `origin/HEAD`/`main`/`master`, else `HEAD~1`, else the empty tree. Override with `--base`.
2. **Affected.** Everything changed since the baseline (committed, staged, unstaged and untracked). Deleted files, and the old path of renames, are listed separately.
3. **Import graph.** Built with `oxc-parser` and `oxc-resolver` (tsconfig paths and references, `.js` to `.ts` aliasing, `workerd` conditions). Static, dynamic and `require` imports and re-exports are tracked, including imported non-source files (`.sql`, `.json`, ...). A template-literal dynamic import (``import(`./h/${n}.ts`)``) links every file it can load; a fully dynamic `import(x)` marks its file as always affected (over-inclusion on purpose).
4. **Cone.** A reverse-only transitive walk from the affected files: who imports them, who imports those, and so on. It never walks forward into dependencies.
5. **Deleted files.** Importers of a deleted path are found through unresolved specifiers and `git grep` on the baseline, and become seeds of the cone.
6. **Runtime-only edges** that imports cannot show:
   - a changed migration infects Worker tests that touch D1 (narrowed by the `d1_databases` bindings in the wrangler config, falling back to all runtime Worker tests);
   - tests using `exports.default` / `SELF` depend on the closure of the wrangler `main`.
7. **Tests.** Cone tests, colocated tests (`x.ts` to `x.test.ts`, or `test/` mirrors) and runtime edges, split into Bun and Worker.
8. **Full-sweep triggers.** Mode becomes `full` (every test) when any changed or deleted file matches `fullSweep` (wrangler config, tsconfig, lockfiles, `package.json` unless only its scripts or metadata changed, `vitest.config.*`, and so on), when an ambient `.d.ts` changes, or when infected tests exceed `fullSweepThreshold`. TypeScript always runs in full.

The plan is written to `.cache/affected/plan.json`.

## Config

Optional `flaregate.config.json` (or a `"flaregate"` key in `package.json`). Keys merge over the defaults:

| Key                  | Default                                                                                                                                   |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `sources`            | `["**/*.{ts,tsx,mts,cts,js,mjs,jsx}"]`                                                                                                    |
| `tests`              | `["**/*.{test,spec}.{ts,tsx,mts,js,mjs}"]`                                                                                                |
| `workerTests`        | `["**/*.worker.{test,spec}.{ts,tsx,mts,js,mjs}"]`                                                                                         |
| `fullSweep`          | wrangler config, `worker-configuration.d.ts`, `tsconfig*.json`, `package.json`, lockfiles, `.dev.vars*`, `vitest.config.*`, `bunfig.toml` |
| `migrations`         | `["migrations/**/*.sql", "**/migrations/**/*.sql"]`                                                                                       |
| `fullSweepThreshold` | `200`                                                                                                                                     |
| `security`           | `"warn"` (`true`/`"error"` blocks `ship`, `false` disables)                                                                               |

`fullSweep`, `migrations` and `workerTests` add to the defaults; `sources` and `tests` replace them.

## Environment

- `WORKERS_CI=1` (set by Workers Builds): `ship` skips the dry-run and the devlog entry (only relevant if you run it there yourself; `init` no longer wires that).
- `FLAREGATE_REPO`: default repo for `verify`.
- `FLAREGATE_DISABLE=1`: every Claude hook exits 0 immediately (kill switch). The stop hook fails open: an internal flaregate error, or a missing `tsc`/`biome`/`vitest`, prints one line and exits 0, so it can never brick a session. Only a real check failure blocks, by printing `{"decision":"block","reason":…}` and exiting 0 (more reliable than exit 2). It re-runs on every stop, including after `stop_hook_active`, and blocks at most 3 times in a row (counted in `.cache/flaregate/stop-blocks`, reset on a pass or when nothing changed since the baseline; committing does not skip the check); the 4th stop is let through so an edit-stop loop can't run forever.

## Adopting on an existing repo

When `init` creates `biome.json` in a repo that already has code and Biome is installed, it runs `biome check` once and writes a **baseline**: if any file is unformatted it turns the formatter and import sorting off (so `check --write` never rewrites a whole file for a one-line edit), and it turns off every lint rule that already has an error, except in the `correctness`, `suspicious` and `security` groups, which become warnings: likely bugs stay visible in every report but never fail `biome ci`. `ship` then passes on the code as it is, and every other rule (warnings included) still applies to new code. On a 1,200-file repo that had never used Biome this was 896 format and 436 import-order errors plus 13 violated rules. To tighten later, format the repo in one isolated commit (`biome check --write .`), remove `formatter.enabled: false` / `assist.enabled: false`, and re-enable rules one at a time. A repo that already has a `biome.json` is never baselined.

## Optional tools

`wrangler-doctor` and `exports-shadow` are run by `ship` when installed. Nothing else is wired in.
