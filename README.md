<div align="center">

# 🚦 flaregate

**A test gate for Cloudflare Workers repos that AI agents write.**

After each edit, flaregate finds what changed since the last green commit and runs lint, a full typecheck and only the tests those changes can reach. Before you ship, it runs everything once and records the result.

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](package.json)
[![Node](https://img.shields.io/badge/node-%E2%89%A522.19-339933?logo=node.js&logoColor=white)](package.json)
[![Bun](https://img.shields.io/badge/bun-supported-f9f1e1?logo=bun&logoColor=black)](https://bun.sh)
[![TypeScript](https://img.shields.io/badge/TypeScript-7-3178c6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-f38020?logo=cloudflare&logoColor=white)](https://workers.cloudflare.com)
[![Biome](https://img.shields.io/badge/lint-Biome-60a5fa?logo=biome&logoColor=white)](https://biomejs.dev)

</div>

```text
flaregate check ✓ infected 66/258 tests (bun 66 · worker 0) · lint ✓ tsc ✓ bun ✓ worker – · ran 3 skipped 1 · 6.0s · base last-green 1943163
```

## Contents

[Quick start](#quick-start) · [Commands](#commands) · [Output](#output) · [Security scan](#security-scan) · [Runtime split](#runtime-split) · [How it works](#how-it-works) · [Config](#config) · [Environment](#environment) · [Existing repos](#adopting-on-an-existing-repo) · [Contributing](#working-on-flaregate)

## Quick start

```sh
npx github:kanchingyg/flaregate init      # or: bunx github:kanchingyg/flaregate init
```

Run it in a git repo that has a `package.json`. Flags: `--no-install`, `--ref <sha>` (the commit to pin, default `main`).

You can run `init` again safely. It backs up every file it modifies to `<file>.bak` (gitignored), merges JSON instead of replacing it, and does nothing on a second run.

<details>
<summary><b>What <code>init</code> adds</b></summary>

| Item | Details |
| --- | --- |
| Scripts | `flaregate`, `check`, `ship`, `verify` |
| devDependencies | `typescript`, `@biomejs/biome`, `wrangler`, `vitest`, `@cloudflare/vitest-plugin` |
| `biome.json` | Ignores the generated `worker-configuration.d.ts`. Baselined on an existing repo ([details](#adopting-on-an-existing-repo)). |
| `vitest.config.ts` | Only once the repo has Worker tests. No `include` filter; flaregate passes the files. |
| Claude Code stop hook | Runs `check` when the agent stops. |
| `.github/workflows/flaregate.yml` | Runs `ship` on every push and pull request. |
| `AGENTS.md` block | Between `<!-- flaregate:begin -->` and `<!-- flaregate:end -->`, replaced in place on every run. It is the only copy of the rules, so if you use `CLAUDE.md`, have it `@AGENTS.md`. |

There is no `pre-push` hook.

**Package manager.** Picked from `packageManager` in `package.json`, else the lockfile: `bun.lock`/`bun.lockb` → `bun add -d`, `pnpm-lock.yaml` → `pnpm add -D`, `yarn.lock` → `yarn add -D`, otherwise `npm install -D`.

**Private repo.** While flaregate is private, add a repo secret `FLAREGATE_TOKEN`: a fine-grained token with read access to `kanchingyg/flaregate`. Without it the CI job is skipped with a notice.

</details>

### Dev only, never in a deploy build

flaregate is not a dependency of your repo. `init` adds one script:

```json
"flaregate": "npx -y github:kanchingyg/flaregate#<ref>"
```

`check`, `ship`, `verify` and the stop hook call it through `npm run -s flaregate -- …`. So `npm ci` on Workers Builds never fetches, builds or runs flaregate, and nothing of it goes into the build command. `ship` runs locally and in GitHub Actions.

- `dist/` is committed, so the npx install needs no build step and no `bun`. The first run downloads it (a few seconds); later runs reuse npm's cache (about 1.4 s of npx overhead).
- **Pin a commit SHA, not a branch.** Move the pin with `npm run flaregate -- init --no-install --ref <sha>`.
- A full SHA is written as its 12-char prefix, because `npx github:…#<40-char sha>` fails with `GitFetcher requires an Arborist constructor`.
- The spec is a git URL, so a private repo is fetched with your own git credentials.

<details>
<summary><b>Migrating from an older install</b></summary>

Re-running `init` removes the `flaregate` devDependency and `trustedDependencies` entry, re-pins the scripts it wrote, and replaces the old `npx --no-install flaregate hook stop` hook. If an older `scripts/ci-gate.mjs` runs flaregate on Workers Builds, delete it and drop it from the build command.

</details>

### Several Workers

Every tracked `wrangler.{jsonc,json,toml}` is a Worker. Set `wranglerConfigs` to choose them.

- `ship` dry-runs each Worker whose assets are built. A config with `assets` but no built directory (a Vite-plugin app before its build, say) is skipped with a note. Set `dryRun` to a list, or `false`.
- Each config's `main` (resolved from the config's folder) and D1 bindings feed the runtime edges.
- Commands still resolve the git root.

## Commands

| Command | When | What it does |
| --- | --- | --- |
| `flaregate check [--base <ref>]` | After every edit | Biome (`--write`) on changed files, full `tsc --noEmit`, infected Bun tests, infected Worker tests. One summary line; exit 1 on failure. |
| `flaregate ship` | Before reporting done or pushing | `biome ci .`, `tsc --noEmit`, all tests, optional `wrangler-doctor` / `exports-shadow`, the [security scan](#security-scan), then `wrangler deploy --dry-run`. On a pass it appends a record to `.cache/flaregate/devlog.md`. It marks HEAD as last-green only if the working tree is clean, so uncommitted changes can't hide from later checks. |
| `flaregate verify [sha]` | After pushing | Polls the Workers Builds check run for `HEAD` (or `[sha]`) through `gh` until it passes (0), fails (1) or times out (2). Exits 2 early if no check run appears within `--grace <sec>` (default 120), and 3 on repeated `gh` errors. Also `--repo`, `--timeout <sec>` (default 1200). |

Also available: `flaregate plan` (print the plan JSON), `flaregate mark-green`, `flaregate hook stop` (the Claude Code stop hook).

## Output

Output is short by default, so an agent reads only what it needs to act.

| Mode | On pass | On fail |
| --- | --- | --- |
| default | One line: status, infected/total tests, per-step marks, ran/skipped, time. | Only the failing steps. ANSI, banners and passing lines are stripped, duplicates collapse to `(xN)`, exact `file:line:col` and failing test names stay. Capped at 40 lines (`... (+N lines, re-run with --verbose)`). |
| `--json` | `{ command, ok, mode, ms, tests, steps: [{ name, ok, skipped, ms, errors[] }] }` | Same shape; `errors[]` holds the diagnostic lines. |
| `-v`, `--verbose` | Full raw tool output. | Full raw tool output. |

Step marks: `✓` pass · `✗` fail · `!` warning (passed, findings shown) · `–` skipped.

## Security scan

Runs in `ship`. Static and deterministic: no CVE tables, no network. **Warn-only by default**: findings print under `── security ! ──` and never block.

- **D1 SQL injection.** `prepare()` calls whose SQL is built by `${…}` interpolation or `+` instead of `?` + `.bind()`. Parsed with `oxc-parser`. `UPPER_CASE` constants and `.prepare(…).bind(…)` chains (e.g. `IN (${placeholders})`) are allowed.
- **Tracked `.dev.vars*` files.** `.example`, `.sample` and `.template` are fine.
- **Secrets in wrangler `vars`.** Keys like `*_TOKEN`, `*_SECRET`, `API_KEY` or `PASSWORD` with real values, in the root, `env.*` and any other wrangler config (jsonc and toml).
- **No committed lockfile.**

Set `"security": true` (or `"error"`) to make findings block `ship`, or `false` to turn the scan off.

## Runtime split

| What | Runs under | Command |
| --- | --- | --- |
| Pure logic tests | Bun | `bun test <files>` |
| Worker tests: `*.worker.test.ts`, or anything importing `cloudflare:workers` / `cloudflare:test`, directly or transitively | Node | `node <vitest> run <files>` with `@cloudflare/vitest-plugin` |
| Biome, `tsc` (TypeScript 7, native), wrangler | Node | Always `node <resolved bin>`, never `bunx` |

flaregate itself is built with `bun build --target node` and runs under Node or Bun. Miniflare under Bun fails with `ECONNRESET`, which is why Worker tooling always starts with `node`.

## How it works

```mermaid
flowchart LR
    A[Baseline<br/>last green commit] --> B[Affected files<br/>changed since baseline]
    B --> C[Import graph<br/>oxc-parser + oxc-resolver]
    C --> D[Reverse cone<br/>who imports the changes]
    D --> E[Tests<br/>cone + colocated + runtime edges]
    E --> F{Full sweep<br/>trigger?}
    F -- no --> G[Run infected tests]
    F -- yes --> H[Run every test]
```

1. **Baseline.** The last green commit (`.git/flaregate/last-green`), else the merge-base with `origin/HEAD`/`main`/`master`, else `HEAD~1`, else the empty tree. Override with `--base`.
2. **Affected.** Everything changed since the baseline: committed, staged, unstaged and untracked. Deleted files, and the old path of renames, are listed separately.
3. **Import graph.** Built with `oxc-parser` and `oxc-resolver` (tsconfig paths and references, `.js` → `.ts` aliasing, `workerd` conditions). Static, dynamic and `require` imports and re-exports are tracked, including imported non-source files (`.sql`, `.json`, …).
   - A template-literal dynamic import (``import(`./h/${n}.ts`)``) links every file it can load.
   - A fully dynamic `import(x)` marks its file as always affected. This over-includes deliberately: a missed test costs more than an extra one.
4. **Cone.** A reverse-only transitive walk from the affected files: who imports them, who imports those, and so on. It never walks forward into dependencies.
5. **Deleted files.** Importers of a deleted path are found through unresolved specifiers and `git grep` on the baseline, and seed the cone.
6. **Runtime-only edges** that imports can't show:
   - A changed migration infects Worker tests that touch D1, narrowed by the `d1_databases` bindings in the wrangler config and falling back to all runtime Worker tests.
   - Tests using `exports.default` / `SELF` depend on the closure of the wrangler `main`.
7. **Tests.** Cone tests, colocated tests (`x.ts` → `x.test.ts`, or `test/` mirrors) and runtime edges, split into Bun and Worker.
8. **Full-sweep triggers.** Mode becomes `full` (every test) when:
   - a changed or deleted file matches `fullSweep` (wrangler config, tsconfig, lockfiles, `package.json` unless only its scripts or metadata changed, `vitest.config.*`, …);
   - an ambient `.d.ts` changes; or
   - infected tests exceed `fullSweepThreshold`.

   TypeScript always runs in full.

The plan is written to `.cache/affected/plan.json`.

## Config

Optional `flaregate.config.json`, or a `"flaregate"` key in `package.json`. Keys merge over the defaults.

| Key | Default |
| --- | --- |
| `sources` | `["**/*.{ts,tsx,mts,cts,js,mjs,jsx}"]` |
| `tests` | `["**/*.{test,spec}.{ts,tsx,mts,js,mjs}"]` |
| `workerTests` | `["**/*.worker.{test,spec}.{ts,tsx,mts,js,mjs}"]` |
| `fullSweep` | wrangler config, `worker-configuration.d.ts`, `tsconfig*.json`, `package.json`, lockfiles, `.dev.vars*`, `vitest.config.*`, `bunfig.toml` |
| `migrations` | `["migrations/**/*.sql", "**/migrations/**/*.sql"]` |
| `fullSweepThreshold` | `200` |
| `security` | `"warn"` (`true`/`"error"` blocks `ship`, `false` disables) |
| `wranglerConfigs` | Every tracked `wrangler.{jsonc,json,toml}` |
| `dryRun` | Every Worker with built assets (a list selects, `false` disables) |

`fullSweep`, `migrations` and `workerTests` add to the defaults. `sources` and `tests` replace them.

## Environment

| Variable | Effect |
| --- | --- |
| `WORKERS_CI=1` | Set by Workers Builds. `ship` skips the dry-run and the devlog entry. Only matters if you run it there yourself; `init` no longer wires that. |
| `FLAREGATE_REPO` | Default repo for `verify`. |
| `FLAREGATE_DISABLE=1` | Kill switch: every Claude hook exits 0 immediately. |

**The stop hook fails open, so it can't lock up a session.** an internal flaregate error, or a missing `tsc`/`biome`/`vitest`, prints one line and exits 0. Only a real check failure blocks, by printing `{"decision":"block","reason":…}` and exiting 0 (more reliable than exit 2).

- It re-runs on every stop, including after `stop_hook_active`. Committing does not skip the check.
- It blocks at most 3 times in a row, counted in `.cache/flaregate/stop-blocks` and reset on a pass or when nothing has changed since the baseline. The 4th stop goes through, so an edit-stop loop can't run forever.

## Adopting on an existing repo

When `init` creates `biome.json` in a repo that already has code and Biome is installed, it runs `biome check` once and writes a **baseline**:

- If any file is unformatted, the formatter and import sorting go off, so `check --write` never rewrites a whole file for a one-line edit.
- Every lint rule that already has an error is turned off, except in the `correctness`, `suspicious` and `security` groups. Those become warnings: likely bugs stay visible in every report but never fail `biome ci`.

`ship` then passes on the code as it is, and every other rule (warnings included) still applies to new code. On a 1,200-file repo that had never used Biome, this was 896 format errors, 436 import-order errors and 13 violated rules.

To tighten later, format the repo in one isolated commit (`biome check --write .`), remove `formatter.enabled: false` and `assist.enabled: false`, and re-enable rules one at a time. A repo that already has a `biome.json` is never baselined.

## Optional tools

`ship` runs `wrangler-doctor` and `exports-shadow` if they're installed. No other tools are wired in.

## Working on flaregate

Rebuild with `bun run dist` and commit `dist/` together with the `src/` change. Don't rename the `dist` script to `build`: npm would then build git installs, which breaks a SHA-pinned npx.

## License

[MIT](package.json)
