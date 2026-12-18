<p align="center">
  <img src="docs/banner.svg" alt="flaregate" width="100%">
</p>

<p align="center">
  <a href="package.json"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue?style=flat-square"></a>
  <a href="package.json"><img alt="Node >=22.19" src="https://img.shields.io/badge/node-%E2%89%A522.19-339933?style=flat-square&logo=node.js&logoColor=white"></a>
  <a href="https://bun.sh"><img alt="Bun" src="https://img.shields.io/badge/bun-supported-f9f1e1?style=flat-square&logo=bun&logoColor=black"></a>
  <a href="https://www.typescriptlang.org"><img alt="TypeScript 7" src="https://img.shields.io/badge/TypeScript-7-3178c6?style=flat-square&logo=typescript&logoColor=white"></a>
  <a href="https://workers.cloudflare.com"><img alt="Cloudflare Workers" src="https://img.shields.io/badge/Cloudflare-Workers-f6821f?style=flat-square&logo=cloudflare&logoColor=white"></a>
  <a href="https://biomejs.dev"><img alt="Biome" src="https://img.shields.io/badge/lint-Biome-60a5fa?style=flat-square&logo=biome&logoColor=white"></a>
</p>

**One line:** `bunx github:kanchingyg/flaregate init` gives your Workers repo a test gate that, after every edit, runs lint, a typecheck and only the tests that edit can break.

```text
flaregate check ✓ infected 66/258 test files (bun 66 · worker 0) · lint ✓ tsc ✓ bun ✓ worker – · ran 3 skipped 1 · 6.0s · base last-green 1943163
```

## Why

AI agents edit fast and run the whole suite slowly, or skip it. flaregate works out which files changed since the last green commit, walks the import graph backwards to find everything that can be affected, and runs just those tests. Before you ship, it runs everything once and records the result.

- 🎯 **Targeted.** Only the tests reachable from your change run in the edit loop.
- 🤖 **Agent-first output.** One line on pass. On fail, only the failing steps with exact `file:line:col`.
- ☁️ **Workers-aware.** Worker tests run under Node with `@cloudflare/vitest-plugin`; D1 migrations and `wrangler` `main` count as dependency edges.
- 🛡️ **Security scan.** Flags tracked `.dev.vars`, secrets in `vars` and unsafe D1 SQL before you push.
- 🪶 **Dev only.** Never a dependency of your repo, never in a deploy build.

## Quick start

```sh
bunx github:kanchingyg/flaregate init
```

Then use three commands:

| Step | Command          | Run it                           |
| ---- | ---------------- | -------------------------------- |
| 1    | `bun run check`  | after every edit                 |
| 2    | `bun run ship`   | before reporting done or pushing |
| 3    | `bun run verify` | after pushing                    |

Agents use `bun` / `bunx` only and never invent their own `tsc` in the edit loop.

`init` runs in a git repo. If there's no root `package.json` but nested Worker packages exist, it scaffolds a thin private root with `workspaces`. Flags: `--no-install`, `--ref <sha>` (the flaregate commit to pin, default `main`).

<details>
<summary><b>What <code>init</code> adds</b></summary>

<br>

| Item                  | Details                                                                                                                                                                            |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Scripts               | `flaregate`, `check`, `ship`, `verify`                                                                                                                                             |
| devDependencies       | `typescript`, `@biomejs/biome`, `wrangler`, `vitest`, `@cloudflare/vitest-plugin`                                                                                                  |
| `biome.json`          | Ignores the generated `worker-configuration.d.ts`. Baselined on an existing repo ([details](#adopting-on-an-existing-repo)).                                                       |
| `vitest.config.ts`    | Only once the repo has Worker tests. No `include` filter; flaregate passes the files.                                                                                              |
| Claude Code stop hook | Runs `check` when the agent stops.                                                                                                                                                 |
| `AGENTS.md` block     | Between `<!-- flaregate:begin -->` and `<!-- flaregate:end -->`, replaced in place on every run. It's the only copy of the rules, so if you use `CLAUDE.md`, have it `@AGENTS.md`. |

**Package manager.** From `packageManager` in `package.json`, else the lockfile: `bun.lock` / `bun.lockb` → `bun add -d`, `pnpm-lock.yaml` → `pnpm add -D`, `yarn.lock` → `yarn add -D`, otherwise `npm install -D`.

**What it never does.**

- No GitHub Actions workflow: `ship` is local only, and remote truth is Workers Builds (already GitHub-integrated) via `verify`.
- No `pre-push` hook.
- No scanning or migrating sibling repos. It's opt-in per repo.

**Safe to re-run.** Every modified file is copied to `<file>.bak` first (`*.bak` is gitignored), JSON is merged rather than replaced, and a second run changes nothing.

</details>

### Dev only, never in a deploy build

flaregate isn't a dependency of your repo. `init` adds one script:

```json
"flaregate": "npx -y --package=github:kanchingyg/flaregate#<ref> flaregate"
```

- Bun 1.4 `bunx github:…` can't resolve the bin, so the launcher uses `npx --package`. A full commit SHA is written as its 12-char prefix.
- `npm ci` and frozen installs on deploy never fetch flaregate. `ship` refuses to run when `WORKERS_CI=1`.
- `dist/` is committed, so there's no build step on install.
- **Pin a commit SHA, not a branch.** Move the pin with `bun run flaregate -- init --no-install --ref <sha>`.

<details>
<summary><b>Migrating from an older install</b></summary>

<br>

Re-running `init` re-pins the scripts, replaces legacy hooks, changes `-s` to `--silent`, and swaps the old `bunx` launcher for the `npx --package` one. If an older `scripts/ci-gate.mjs` or `.github/workflows/flaregate.yml` exists, delete them.

</details>

### Several Workers

Every tracked `wrangler.{jsonc,json,toml}` is a Worker. Set `wranglerConfigs` to choose them.

- `ship` dry-runs each Worker whose assets are built. A config with `assets` but no built directory (a Vite-plugin app before its build, say) is skipped with a note. Set `dryRun` to a list, or `false`.
- Each config's `main` (resolved from the config's folder) and D1 bindings feed the runtime edges.
- Commands still resolve the git root.

## Commands

| Command                          | When                                              | What it does                                                                                                                                                                                                                                                                                                                                                                                   |
| -------------------------------- | ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `flaregate check [--base <ref>]` | After every edit (`bun run check`)                | Biome (`--write`) on changed files, `tsc --noEmit` on affected workspaces (or the root project) with an incremental cache under `.cache/flaregate/tsc/`, infected Bun tests, infected Worker tests. One summary line; exit 1 on failure.                                                                                                                                                       |
| `flaregate ship`                 | Before reporting done or pushing (`bun run ship`) | Local only. Lint and `tsc` on the infected blast radius (full-repo `biome ci` and every workspace when mode is `full`), **all** tests, optional `wrangler-doctor` / `exports-shadow`, the [security scan](#security-scan), then `wrangler deploy --dry-run`. On a pass it appends to `.cache/flaregate/devlog.md`, records last-green if the tree is clean, and clears until-green crash pins. |
| `flaregate verify [sha]`         | After pushing                                     | Polls the Workers Builds check run for `HEAD` (or `[sha]`) through `gh` until it passes (0), fails (1) or times out (2). Exits 2 early if no check run appears within `--grace <sec>` (default 120), and 3 on repeated `gh` errors. Also `--repo`, `--timeout <sec>` (default 1200).                                                                                                           |

Also: `flaregate plan`, `flaregate mark-green`, `flaregate hook stop` (Claude), and `flaregate hook check` (Cursor, OpenCode, shell and OpenRouter agents; exits 0 or 1).

## Output

| Mode              | On pass                                                                                   | On fail                                                                                                                                                                                                               |
| ----------------- | ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| default           | One line: status, infected/total tests, per-step marks, ran/skipped, time.                | Only the failing steps. ANSI, banners and passing lines are stripped, duplicates collapse to `(xN)`, exact `file:line:col` and failing test names stay. Capped at 40 lines (`... (+N lines, re-run with --verbose)`). |
| `--json`          | `{ command, ok, mode, ms, tests, steps: [{ name, ok, skipped, ms, errors[], fixes[] }] }` | Same shape. `errors[]` holds diagnostics; `fixes[]` holds agent-facing patch sketches (security).                                                                                                                     |
| `-v`, `--verbose` | Full raw tool output.                                                                     | Full raw tool output.                                                                                                                                                                                                 |

Step marks: `✓` pass · `✗` fail · `!` warning (passed, findings shown) · `–` skipped.

## Security scan

Runs in `ship`. Static and deterministic: no CVE tables, no network. Each finding comes with a `→ fix:` sketch and a `→ prove:` hint using `@cloudflare/vitest-plugin` and Miniflare (`remoteBindings: false`, synthetic `miniflare.bindings`).

| Severity      | Finding                                                                                                                                          |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| 🔴 **Blocks** | `.dev.vars*` tracked by git (`.example`, `.sample`, `.template` are fine).                                                                       |
| 🔴 **Blocks** | Secret-looking keys in wrangler `vars` (use `wrangler secret put`).                                                                              |
| 🔴 **Blocks** | No committed lockfile.                                                                                                                           |
| 🟡 Warns      | D1 `prepare()` whose SQL is built by `${…}` or `+` instead of `?` + `.bind()`.                                                                   |
| 🟡 Warns      | Module-level mutable `let`/`var` with session, user or request-like names (Worker isolates are reused).                                          |
| 🟡 Warns      | `fetch()` whose URL looks request-derived (`request.url`, searchParams, …): SSRF risk.                                                           |
| 🟡 Warns      | A `node:` import reachable from a Worker's `main` while its wrangler config has no `nodejs_compat` flag (the Vitest plugin hides this in tests). |

Default is `"security": "error"`. Set `"warn"` to never block, or `false` to turn the scan off.

## Crash ruleset (flaredump)

`.cfreplay.json` captures and `*.{cfreplay,flaredump}.worker.test.ts` regressions seed the infected cone. Configure under `crashRules` in `flaregate.config.json`:

| Knob               | Default                                          | Meaning                                                             |
| ------------------ | ------------------------------------------------ | ------------------------------------------------------------------- |
| `enabled`          | `true`                                           | Master switch.                                                      |
| `globs`            | `**/*.cfreplay.json`                             | Captures to discover.                                               |
| `regressionGlobs`  | `**/*.{cfreplay,flaredump}.worker.{test,spec}.*` | Always-seeded regressions.                                          |
| `pin`              | `"until-green"`                                  | `always`, `until-green` or `off`.                                   |
| `maxAffectedFiles` | `40`                                             | Stack size before `oversize`.                                       |
| `oversize`         | `"full-worker"`                                  | `full-worker`, `full-sweep` or `cap`.                               |
| `failOnOrphan`     | `"warn"`                                         | Capture without a matching regression: `warn`, `error` or `ignore`. |

Pins live in `.cache/flaregate/crash-pins.json` and clear on a clean, successful `ship`.

## Runtime split

| What                                                                                                                       | Runs under | Command                                                      |
| -------------------------------------------------------------------------------------------------------------------------- | ---------- | ------------------------------------------------------------ |
| Pure logic tests                                                                                                           | Bun        | `bun test <files>`                                           |
| Worker tests: `*.worker.test.ts`, or anything importing `cloudflare:workers` / `cloudflare:test`, directly or transitively | Node       | `node <vitest> run <files>` with `@cloudflare/vitest-plugin` |
| Biome, `tsc` (TypeScript 7, native), wrangler                                                                              | Node       | Always `node <resolved bin>`, never `bunx`                   |

flaregate itself is built with `bun build --target node` and runs under Node or Bun. Miniflare under Bun fails with `ECONNRESET`, which is why Worker tooling always starts with `node`.

## How it works

```text
 last green commit ─┐
                    ▼
        files changed since ──▶ import graph ──▶ reverse cone ──▶ tests to run
   (committed, staged, untracked)   (oxc)     (who imports them)   (+ runtime edges)
                                                                       │
                                  full-sweep trigger? ── yes ──▶ every test
```

1. **Baseline.** The last green commit (`.git/flaregate/last-green`), else the merge-base with `origin/HEAD`/`main`/`master`, else `HEAD~1`, else the empty tree. Override with `--base`.
2. **Affected.** Everything changed since the baseline: committed, staged, unstaged and untracked. Deleted files, and the old path of renames, are listed separately.
3. **Import graph.** Built with `oxc-parser` and `oxc-resolver` (tsconfig paths and references, `.js` → `.ts` aliasing, `workerd` conditions). Static, dynamic and `require` imports and re-exports are tracked, including imported non-source files (`.sql`, `.json`, …).
   - A template-literal dynamic import (``import(`./h/${n}.ts`)``) links every file it can load.
   - A fully dynamic `import(x)` in **source** marks that module as always affected. This over-includes on purpose.
   - An opaque `import(x)` inside a **test** file doesn't seed the cone on unrelated edits.
4. **Cone.** A reverse-only transitive walk from the affected files: who imports them, who imports those, and so on. It never walks forward into dependencies.
5. **Deleted files.** Importers of a deleted path are found through unresolved specifiers and `git grep` on the baseline, and become seeds of the cone.
6. **Runtime-only edges** that imports can't show:
   - A changed migration infects Worker tests that touch D1, narrowed by the `d1_databases` bindings in the wrangler config and falling back to all runtime Worker tests.
   - Tests using `exports.default` / `SELF` depend on the closure of the wrangler `main`.
   - flaredump and `.cfreplay.json` [crash ruleset](#crash-ruleset-flaredump) seeds, with optional oversize escalation.
7. **Tests.** Cone tests, colocated tests (`x.ts` → `x.test.ts`, or `test/` mirrors) and runtime edges, split into Bun and Worker.
8. **Full-sweep triggers.** Mode becomes `full` (every test) when:
   - a changed or deleted file matches `fullSweep` (wrangler config, tsconfig, lockfiles, `package.json` unless only its scripts or metadata changed, `vitest.config.*`, …);
   - the crash ruleset escalates with `oversize: "full-sweep"`; or
   - infected tests exceed `fullSweepThreshold`.

   Ambient `.d.ts` edits stay infected for lint and `tsc` but don't force a full test sweep. `ship` lint and `tsc` follow infected vs full the same way; tests in `ship` always run in full.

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
| `security`           | `"error"` (hard findings block, heuristics warn; `"warn"` never blocks; `false` disables)                                                 |
| `shuffle`            | `false` (`true`: `ship` runs Bun tests with `--randomize`, seed printed on failure)                                                       |
| `crashRules`         | See [Crash ruleset](#crash-ruleset-flaredump)                                                                                             |
| `wranglerConfigs`    | Every tracked `wrangler.{jsonc,json,toml}`                                                                                                |
| `dryRun`             | Every Worker with built assets (a list selects; `false` disables)                                                                         |

`fullSweep`, `migrations` and `workerTests` add to the defaults. `sources` and `tests` replace them.

## Environment

| Variable                | Effect                                                                                                                           |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `WRANGLER_SEND_METRICS` | Defaults to `false` for every step flaregate runs; set it yourself to override.                                                  |
| `WORKERS_CI=1`          | Set by Workers Builds. `ship` **refuses** to run, because flaregate is never part of the deploy. Use local `ship` plus `verify`. |
| `FLAREGATE_REPO`        | Default repo for `verify`. Unset: read from the `origin` remote (github.com only), then `gh repo view`.                          |
| `FLAREGATE_DISABLE=1`   | Kill switch: every hook exits 0 immediately.                                                                                     |

**Hook behavior.** `hook stop` (Claude) fails open on internal or missing-tool errors and blocks with JSON `{decision, reason}` and exit 0, at most 3 times. `hook check` (Cursor, OpenCode, shell) exits 0 or 1 and fails closed on internal errors.

## Limits

A green `ship` does not prove a green deploy. What flaregate cannot check, and the Cloudflare limits that apply, are in [docs/LIMITS.md](docs/LIMITS.md).

## Adopting on an existing repo

When `init` creates `biome.json` in a repo that already has code and Biome is installed, it runs `biome check` once and writes a **baseline**:

- If any file is unformatted, the formatter and import sorting go off, so `check --write` never rewrites a whole file for a one-line edit.
- Every lint rule that already has an error is turned off, except in the `correctness`, `suspicious` and `security` groups. Those become warnings: likely bugs stay visible in every report but never fail `biome ci`.

`ship` then passes on the code as it is, and every other rule (warnings included) still applies to new code. On a 1,200-file repo that had never used Biome, this was 896 format errors, 436 import-order errors and 13 violated rules.

To tighten later, format the repo in one isolated commit (`biome check --write .`), remove `formatter.enabled: false` and `assist.enabled: false`, and re-enable rules one at a time. A repo that already has a `biome.json` is never baselined.

## Optional tools

`ship` runs `wrangler-doctor` and `exports-shadow` when they're installed. Nothing else is wired in.

## Working on flaregate

Rebuild with `bun run dist` and commit `dist/` together with the `src/` change. The script isn't named `build`, because a package manager would then try to build a git install.

## License

[MIT](package.json)
