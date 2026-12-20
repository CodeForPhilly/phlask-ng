// The data settings: which data repository this checkout serves, and where its
// clone lives. Pure: reads an environment object, touches nothing on disk.

import path from "node:path";

/** Where each checkout keeps its own data, relative to the project root. Gitignored. */
export const DEFAULT_DATA_DIR = ".data";
/** The bare clone the API reads, inside the data directory. */
export const DATA_CLONE = "phlask-data.git";
/** The synthetic data repository built when no upstream is set, inside the data directory. */
export const SAMPLE_REPO = "sample-data.git";

export const DEFAULT_REF = "main";

export interface DataSettings {
  /** Absolute path of the app's checkout. */
  projectRoot: string;
  /**
   * The data repository to clone: a URL, or an absolute path on this machine.
   * `null` when `PHLASK_DATA_UPSTREAM` is unset: the app then uses invented
   * sample records (see `sampleDir`).
   */
  upstream: string | null;
  /** The branch of the data repository the app reads. */
  ref: string;
  /** Absolute path of this checkout's bare clone. */
  gitDir: string;
  /** Absolute path of the sample repository, used as the upstream when `upstream` is `null`. */
  sampleDir: string;
}

export class SettingsError extends Error {
  override name = "SettingsError";
}

/** `https://…`, `ssh://…`, `file://…`, or scp-like `git@host:owner/repo.git`. */
function isUrl(value: string): boolean {
  return /^[a-z][a-z0-9+.-]*:\/\//iu.test(value) || /^[\w.-]+@[\w.-]+:/u.test(value);
}

/**
 * A branch name, as `git check-ref-format --branch` would take it, minus the
 * rarer rules git itself enforces when the clone is read.
 */
function isBranchName(value: string): boolean {
  return (
    /^[^\s~^:?*[\\]+$/u.test(value) &&
    !value.startsWith("-") &&
    !value.startsWith("/") &&
    !value.endsWith("/") &&
    !value.endsWith(".lock") &&
    !value.endsWith(".") &&
    !value.includes("..") &&
    !value.includes("//") &&
    !value.includes("@{")
  );
}

/**
 * Reads `PHLASK_DATA_UPSTREAM`, `PHLASK_DATA_REF` and `PHLASK_DATA_DIR` from
 * `env`. Relative paths are taken from `projectRoot`.
 */
export function readDataSettings(
  env: Record<string, string | undefined>,
  projectRoot: string,
): DataSettings {
  const rawUpstream = env.PHLASK_DATA_UPSTREAM?.trim() ?? "";
  const rawRef = env.PHLASK_DATA_REF?.trim() ?? "";
  const dataDir = path.resolve(projectRoot, env.PHLASK_DATA_DIR?.trim() || DEFAULT_DATA_DIR);

  let upstream: string | null = null;
  if (rawUpstream !== "") {
    upstream = isUrl(rawUpstream) ? rawUpstream : path.resolve(projectRoot, rawUpstream);
  }

  const ref = rawRef === "" ? DEFAULT_REF : rawRef.replace(/^refs\/heads\//u, "");
  if (/^[0-9a-f]{40}$|^[0-9a-f]{64}$/u.test(ref)) {
    throw new SettingsError(
      `PHLASK_DATA_REF is set to a commit id (${ref}). It must name a branch of the data ` +
        `repository, such as "main", because that branch is the one the app reads and, later, writes.`,
    );
  }
  if (!isBranchName(ref)) {
    throw new SettingsError(
      `PHLASK_DATA_REF is set to "${ref}", which is not a branch name. ` +
        `Set it to a branch of the data repository, such as "main".`,
    );
  }

  return {
    projectRoot,
    upstream,
    ref,
    gitDir: path.join(dataDir, DATA_CLONE),
    sampleDir: path.join(dataDir, SAMPLE_REPO),
  };
}

/** A short, path-free name for the data source, for logs and the app's footer. */
export function describeUpstream(settings: DataSettings): string {
  if (settings.upstream === null) {
    return "sample data";
  }
  const base = settings.upstream.replace(/\/+$/u, "").split(/[/:]/u).pop() ?? settings.upstream;
  return base.replace(/\.git$/u, "");
}
