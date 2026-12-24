// Which reads by `ref` show the waiting list's content (specs/behaviors/
// pending.md § What a read by ref shows). A read of the map's data at a
// commit the bound branch has reached is public, as the data is; a read at
// anything else (a submission's branch by any of its names, its head commit
// by full or abbreviated id, or any ref that points there) shows what was
// suggested before it was reviewed, so the waiting list's rule decides it.
//
// The data API hands `authorize` the `ref` as the request wrote it, not
// normalized, and resolves it itself afterwards (`gitsheets-api`'s local
// backend: branch, tag, `heads/…`, `refs/heads/…`, a commit id in any case,
// abbreviated). So the rule resolves it the same way, with the same backend,
// and asks git whether the bound branch's tip contains that commit.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { type LocalBackend } from "gitsheets-api";

const execFileAsync = promisify(execFile);

/** Whether a read at `ref` shows only what the bound branch has reached. */
export interface RefRule {
  isPublic(ref: string): Promise<boolean>;
}

/** The branch a submission lives on, by any name git resolves for it: `refs/heads/…`, `heads/…`, or bare. */
export function namesSubmissionBranch(ref: string): boolean {
  const name = ref.replace(/^refs\//u, "").replace(/^heads\//u, "");
  return name.startsWith("gitsheets/submissions/");
}

/** Commits found on the bound branch, kept: the branch only moves forward, so the answer holds. */
const KEPT_MAX = 10_000;

/**
 * The rule for one data clone: `backend` resolves a ref as the data API
 * does; `gitDir` answers whether the tip contains a commit. Any failure is
 * not public: the waiting list's rule then decides, so it fails closed.
 */
export function refRule(backend: Pick<LocalBackend, "resolve">, gitDir: string): RefRule {
  const reached = new Set<string>();
  const contains = async (tip: string, commit: string): Promise<boolean> => {
    try {
      await execFileAsync(
        "git",
        [`--git-dir=${gitDir}`, "merge-base", "--is-ancestor", commit, tip],
        { env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } },
      );
      return true;
    } catch {
      return false;
    }
  };
  return {
    async isPublic(ref) {
      if (namesSubmissionBranch(ref)) {
        return false;
      }
      try {
        const target = await backend.resolve();
        if (
          ref === target.ref ||
          `refs/heads/${ref}` === target.ref ||
          `refs/${ref}` === target.ref
        ) {
          return true;
        }
        const { commit } = await backend.resolve(ref);
        if (commit === null) {
          // Names nothing: the data API answers 400 or 404 and shows nothing.
          return true;
        }
        if (commit === target.commit || reached.has(commit)) {
          return true;
        }
        if (target.commit === null || !(await contains(target.commit, commit))) {
          return false;
        }
        if (reached.size >= KEPT_MAX) {
          reached.clear();
        }
        reached.add(commit);
        return true;
      } catch {
        return false;
      }
    },
  };
}
