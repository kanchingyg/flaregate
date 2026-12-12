import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { sh, toPosix, trySh } from "./util.ts";

export const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

export function repoRoot(cwd: string): string {
  return resolve(sh("git", ["rev-parse", "--show-toplevel"], cwd).trim());
}

/** Per-worktree git dir (in a linked worktree `.git` is a file, so ask git). */
export function gitDir(root: string): string {
  const d = sh("git", ["rev-parse", "--git-dir"], root).trim();
  return isAbsolute(d) ? d : join(root, d);
}

const greenFile = (root: string) => join(gitDir(root), "flaregate", "last-green");

export function readLastGreen(root: string): string | null {
  const f = greenFile(root);
  if (!existsSync(f)) return null;
  const sha = readFileSync(f, "utf8").trim();
  // Must still exist and be an ancestor of HEAD (history may have been rewritten).
  if (trySh("git", ["merge-base", "--is-ancestor", sha, "HEAD"], root) === null) return null;
  return sha;
}

export function writeLastGreen(root: string, sha: string): void {
  const f = greenFile(root);
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f, `${sha}\n`);
}

export function headSha(root: string): string | null {
  return trySh("git", ["rev-parse", "HEAD"], root)?.trim() ?? null;
}

export interface Baseline {
  sha: string;
  source: "last-green" | "explicit" | "merge-base" | "head~1" | "empty";
}

/** last-green → merge-base with upstream default branch → HEAD~1 → empty tree. */
export function resolveBaseline(root: string, explicit?: string): Baseline {
  if (explicit) return { sha: sh("git", ["rev-parse", explicit], root).trim(), source: "explicit" };
  const green = readLastGreen(root);
  if (green) return { sha: green, source: "last-green" };
  for (const ref of ["origin/HEAD", "origin/main", "origin/master"]) {
    const mb = trySh("git", ["merge-base", "HEAD", ref], root)?.trim();
    if (mb && mb !== headSha(root)) return { sha: mb, source: "merge-base" };
  }
  // In CI a fresh clone has no last-green and HEAD usually equals origin/main, so HEAD~1
  // would miss earlier commits of a multi-commit push. Diff against nothing (= check everything).
  if (process.env.CI || process.env.WORKERS_CI) return { sha: EMPTY_TREE, source: "empty" };
  const prev = trySh("git", ["rev-parse", "HEAD~1"], root)?.trim();
  if (prev) return { sha: prev, source: "head~1" };
  return { sha: EMPTY_TREE, source: "empty" };
}

export type ChangeKind = "A" | "M" | "D" | "R" | "U";
export interface Change {
  path: string;
  kind: ChangeKind;
  /** For renames: the old path (treated as deleted). */
  from?: string;
}

/** Baseline → working tree (committed + staged + unstaged) plus untracked files. */
export function changedFiles(root: string, base: string): Change[] {
  const out: Change[] = [];
  const raw = sh("git", ["diff", "--name-status", "-z", "-M", base], root).split("\0");
  for (let i = 0; i < raw.length - 1; ) {
    const status = raw[i++] as string;
    const code = status[0] as string;
    if (code === "R" || code === "C") {
      const from = toPosix(raw[i++] as string);
      const to = toPosix(raw[i++] as string);
      out.push({ path: to, kind: code === "R" ? "R" : "A", ...(code === "R" ? { from } : {}) });
    } else {
      const path = toPosix(raw[i++] as string);
      out.push({ path, kind: code === "D" ? "D" : code === "A" ? "A" : "M" });
    }
  }
  const untracked = sh("git", ["ls-files", "--others", "--exclude-standard", "-z"], root);
  for (const p of untracked.split("\0").filter(Boolean)) out.push({ path: toPosix(p), kind: "U" });
  return out;
}

export interface FileHunks {
  /** 1-based new-side line numbers that were added/changed. */
  added: number[];
  /** 1-based old-side line numbers that were removed/changed. */
  removed: number[];
}

/** Line-level hunks baseline → working tree, keyed by new path. */
export function diffHunks(root: string, base: string): Map<string, FileHunks> {
  const text = sh(
    "git",
    ["-c", "core.quotepath=false", "diff", "-U0", "--no-color", "-M", base],
    root,
  );
  // Deleted files have no new side (handled as `deleted` by the planner); untracked files
  // aren't in git diff (the planner treats every export of a new file as touched).
  const map = new Map<string, FileHunks>();
  let cur: FileHunks | null = null;
  for (const line of text.split("\n")) {
    if (line.startsWith("+++ ")) {
      // Git still C-quotes paths with tabs, quotes or backslashes: "b/odd\tname.ts".
      const p = line
        .slice(4)
        .trim()
        .replace(/^"(.*)"$/, "$1");
      if (p === "/dev/null") cur = null;
      else {
        cur = { added: [], removed: [] };
        map.set(toPosix(p.replace(/^b\//, "")), cur);
      }
    } else if (line.startsWith("@@") && cur) {
      const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (!m) continue;
      const [os, oc, ns, nc] = [Number(m[1]), Number(m[2] ?? 1), Number(m[3]), Number(m[4] ?? 1)];
      for (let k = 0; k < oc; k++) cur.removed.push(os + k);
      for (let k = 0; k < nc; k++) cur.added.push(ns + k);
    }
  }
  return map;
}

export function showAt(root: string, sha: string, path: string): string | null {
  return trySh("git", ["show", `${sha}:${path}`], root);
}

export function listFiles(root: string): string[] {
  const tracked = sh("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], root);
  return [...new Set(tracked.split("\0").filter(Boolean).map(toPosix))].filter((p) =>
    existsSync(join(root, p)),
  );
}

/** True when nothing but flaregate's own `.cache/` differs from HEAD. */
export function isClean(root: string): boolean {
  return sh("git", ["status", "--porcelain", "--", ".", ":(exclude).cache"], root).trim() === "";
}

/** Records HEAD as last-green only for a clean tree (else the baseline would hide uncommitted work). */
export function markGreenIfClean(root: string): boolean {
  const head = headSha(root);
  if (!head || !isClean(root)) return false;
  writeLastGreen(root, head);
  return true;
}
