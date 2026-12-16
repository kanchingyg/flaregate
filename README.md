<div align="center">

A blast-radius test gate for Cloudflare Workers repos written by AI agents. After every edit it works out which files are "infected" since the last green commit, then runs lint, a cached/affected typecheck and only the tests that can be affected. Before you ship, it runs everything once (full typecheck) and records the result. Agents use **`bun` / `bunx` only** — never invent their own `tsc` in the edit loop; use `bun run check`.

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
bunx github:kanchingyg/flaregate init
```

`init` runs in a git repo. If there is no root `package.json` but nested Worker packages exist, it scaffolds a thin private root with `workspaces`. It adds scripts, devDependencies for the tools flaregate drives (`typescript`, `@biomejs/biome`, `wrangler`, `vitest`, `@cloudflare/vitest-plugin`; installed with the repo's package manager: `packageManager` in `package.json`, else `bun.lock`/`bun.lockb` → `bun add -d`, `pnpm-lock.yaml` → `pnpm add -D`, `yarn.lock` → `yarn add -D`, otherwise `npm install -D`), `biome.json` (ignoring the generated `worker-configuration.d.ts`; baselined on an existing repo, see below), `vitest.config.ts` (only once the repo has Worker tests; it has no `include` filter, flaregate passes the files), the Claude Code stop hook, and an agent-contract block in `AGENTS.md` between `<!-- flaregate:begin -->` / `<!-- flaregate:end -->`, replaced in place on every run (that is the only copy of the rules: if you use `CLAUDE.md`, have it `@AGENTS.md`). It does **not** add a GitHub Actions workflow: `ship` is local only; remote truth is Workers Builds (already GitHub-integrated) via `verify`. There is no `pre-push` hook. Opt-in per repo — flaregate never scans or auto-migrates sibling repos. Every modified file is first copied to `<file>.bak` (and `*.bak` is gitignored), JSON is merged rather than replaced, and running it twice changes nothing.

You can run `init` again safely. It backs up every file it modifies to `<file>.bak` (gitignored), merges JSON instead of replacing it, and does nothing on a second run.

**Dev only, never in a deploy build.** flaregate is not a dependency of your repo. `init` adds one script, `"flaregate": "npx -y --package=github:kanchingyg/flaregate#<ref> flaregate"` (public GitHub pin; Bun 1.4 `bunx github:…` cannot resolve the bin, so the launcher uses `npx --package`; a full commit SHA is written as its 12-char prefix). Agents still only run `bun run check` / `bun run ship` / `bun run verify` — never invent their own `tsc`. Deploy `npm ci` / frozen installs never fetch flaregate. `ship` refuses to run when `WORKERS_CI=1`. `dist/` is committed. Pin a commit SHA, not a branch: re-run `bun run flaregate -- init --no-install --ref <sha>` to move. Re-running `init` migrates an older install (re-pins scripts, replaces legacy hooks, `-s`→`--silent`, old bunx→npx package launcher). If an older `scripts/ci-gate.mjs` or `.github/workflows/flaregate.yml` exists, delete them.

Working on flaregate itself: rebuild with `bun run dist` and commit `dist/` (the script is not named `build`: a package manager would then try to build a git install) together with the `src/` change.

There is no `pre-push` hook.

**Package manager.** Picked from `packageManager` in `package.json`, else the lockfile: `bun.lock`/`bun.lockb` → `bun add -d`, `pnpm-lock.yaml` → `pnpm add -D`, `yarn.lock` → `yarn add -D`, otherwise `npm install -D`.

| Command                          | When                             | What it does                                                                                                                                                                                                                                                                                                                                      |
| -------------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `flaregate check [--base <ref>]` | after every edit (`bun run check`) | Biome (with `--write`) on changed files, `tsc --noEmit` on affected workspaces (or the root project) with an incremental cache under `.cache/flaregate/tsc/`, infected Bun tests, infected Worker tests. One summary line, exit 1 on failure. Never a substitute homemade `tsc`. |
| `flaregate ship`                 | before reporting done or pushing (`bun run ship`) | Local only: lint + `tsc` on the infected blast radius (full-repo `biome ci` / every workspace when mode is `full`), **all** tests, optional `wrangler-doctor` / `exports-shadow`, `security` scan (hard findings block; heuristics warn), then `wrangler deploy --dry-run`. On a pass it appends `.cache/flaregate/devlog.md`, records last-green if the tree is clean, and clears until-green crash pins. |
| `flaregate verify [sha]`         | after pushing                    | Polls the Workers Builds check run for `HEAD` (or `[sha]`) through `gh` until it passes (0), fails (1) or times out (2). Exits 2 early if no check run appears within `--grace <sec>` (default 120), and 3 on repeated `gh` errors (shown). `--repo`, `--timeout <sec>` (default 1200).                                                           |

Also: `flaregate plan`, `flaregate mark-green`, `flaregate hook stop` (Claude), `flaregate hook check` (Cursor / OpenCode / shell / OpenRouter agents — exit 0/1).

## Output

Output is short by default, so an agent reads only what it needs to act.

| Mode            | Pass                                                                             | Fail                                                                                                                                                                                                                   |
| --------------- | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| default         | one line: status, infected/total tests, per-step marks, ran/skipped, time        | only the failing steps, with ANSI, banners and passing lines stripped, duplicates collapsed as `(xN)`, exact `file:line:col` and failing test names kept, capped at 40 lines (`... (+N lines, re-run with --verbose)`) |
| `--json`        | `{ command, ok, mode, ms, tests, steps: [{ name, ok, skipped, ms, errors[], fixes[] }] }` | same shape; `errors[]` diagnostics; `fixes[]` agent-facing patch sketches (security)                                                                                                                          |
| `-v, --verbose` | full raw tool output                                                             | full raw tool output                                                                                                                                                                                                   |

Step marks: `✓` pass · `✗` fail · `!` warning (passed, findings shown) · `–` skipped.

## Security scan

Runs in `ship`. Static and deterministic: no CVE tables, no network. **Warn-only by default**: findings print under `── security ! ──` and never block.

Deterministic and static (no CVE tables, no network). Default `"security": "error"`: **hard** findings block ship; **heuristic** findings warn (`!`) without failing. Each finding includes a `→ fix:` sketch and a `→ prove:` hint using `@cloudflare/vitest-plugin` / Miniflare (`remoteBindings: false`, synthetic `miniflare.bindings`). Set `"security": "warn"` to never block, or `false` to disable.

**Blocks (error):**
- `.dev.vars*` tracked by git (`.example` / `.sample` / `.template` are fine).
- Secret-looking keys in wrangler `vars` (use `wrangler secret put`).
- No committed lockfile.

**Warns (heuristic):**
- D1 `prepare()` whose SQL is built by `${…}` / `+` instead of `?` + `.bind()`.
- Module-level mutable `let`/`var` with session/user/request-ish names (Worker isolate reuse).
- `fetch()` whose URL looks request-derived (`request.url`, searchParams, …) — SSRF risk.

## Crash ruleset (flaredump)

`.cfreplay.json` captures and `*.{cfreplay,flaredump}.worker.test.ts` regressions seed the infected cone. Configure under `crashRules` in `flaregate.config.json`:

| Knob | Default | Meaning |
| ---- | ------- | ------- |
| `enabled` | `true` | Master switch |
| `globs` | `**/*.cfreplay.json` | Captures to discover |
| `regressionGlobs` | `**/*.{cfreplay,flaredump}.worker.{test,spec}.*` | Always-seeded regressions |
| `pin` | `"until-green"` | `always` / `until-green` / `off` |
| `maxAffectedFiles` | `40` | Stack size before `oversize` |
| `oversize` | `"full-worker"` | `full-worker` / `full-sweep` / `cap` |
| `failOnOrphan` | `"warn"` | Capture without a matching regression: `warn` / `error` / `ignore` |

Pins live in `.cache/flaregate/crash-pins.json` and clear on a clean successful `ship`.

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
2. **Affected.** Everything changed since the baseline (committed, staged, unstaged and untracked). Deleted files, and the old path of renames, are listed separately.
3. **Import graph.** Built with `oxc-parser` and `oxc-resolver` (tsconfig paths and references, `.js` to `.ts` aliasing, `workerd` conditions). Static, dynamic and `require` imports and re-exports are tracked, including imported non-source files (`.sql`, `.json`, ...). A template-literal dynamic import (``import(`./h/${n}.ts`)``) links every file it can load; a fully dynamic `import(x)` in **source** marks that module as always affected (over-inclusion on purpose). Opaque `import(x)` inside **test** files does not seed the cone on unrelated edits.
4. **Cone.** A reverse-only transitive walk from the affected files: who imports them, who imports those, and so on. It never walks forward into dependencies.
5. **Deleted files.** Importers of a deleted path are found through unresolved specifiers and `git grep` on the baseline, and become seeds of the cone.
6. **Runtime-only edges** that imports cannot show:
   - a changed migration infects Worker tests that touch D1 (narrowed by the `d1_databases` bindings in the wrangler config, falling back to all runtime Worker tests);
   - tests using `exports.default` / `SELF` depend on the closure of the wrangler `main`;
   - flaredump / `.cfreplay.json` crash ruleset seeds (and optional oversize escalation).
7. **Tests.** Cone tests, colocated tests (`x.ts` to `x.test.ts`, or `test/` mirrors) and runtime edges, split into Bun and Worker.
8. **Full-sweep triggers.** Mode becomes `full` (every test) when any changed or deleted file matches `fullSweep` (wrangler config, tsconfig, lockfiles, `package.json` unless only its scripts or metadata changed, `vitest.config.*`, and so on), when crash ruleset escalates `oversize: "full-sweep"`, or when infected tests exceed `fullSweepThreshold`. Ambient `.d.ts` edits stay infected for lint/tsc but do not force a full test sweep. `ship` lint/tsc follow infected vs full the same way; tests in `ship` always run in full.

The plan is written to `.cache/affected/plan.json`.

## Config

Optional `flaregate.config.json`, or a `"flaregate"` key in `package.json`. Keys merge over the defaults.

| Key                  | Default                                                                                                                                   |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `sources`            | `["**/*.{ts,tsx,mts,cts,js,mjs,jsx}"]`                                                                                                    |
| `tests`              | `["**/*.{test,spec}.{ts,tsx,mts,js,mjs}"]`                                                                                                |
| `workerTests`        | `["**/*.worker.{test,spec}.{ts,tsx,mts,js,mjs}"]`                                                                                         |
| `fullSweep`          | wrangler config, `worker-configuration.d.ts`, `tsconfig*.json`, `package.json`, lockfiles, `.dev.vars*`, `vitest.config.*`, `bunfig.toml` |
| `migrations`         | `["migrations/**/*.sql", "**/migrations/**/*.sql"]`                                                                                       |
| `fullSweepThreshold` | `200`                                                                                                                                     |
| `security`           | `"error"` (hard findings block; heuristics warn; `"warn"` never blocks; `false` disables)                                                 |
| `crashRules`         | see [Crash ruleset](#crash-ruleset-flaredump)                                                                                             |

`fullSweep`, `migrations` and `workerTests` add to the defaults. `sources` and `tests` replace them.

## Environment

- `WORKERS_CI=1` (set by Workers Builds): `ship` **refuses** to run (flaregate is never part of the deploy). Use local `ship` + `verify` against Workers Builds check runs.
- `FLAREGATE_REPO`: default repo for `verify`.
- `FLAREGATE_DISABLE=1`: every hook exits 0 immediately (kill switch). `hook stop` (Claude) fails open on internal/missing-tool errors and blocks with JSON `{decision, reason}` exit 0, capped at 3. `hook check` (Cursor/OpenCode/shell) exits 0/1 and fails closed on internal errors.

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
