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

/** GitHub's published host keys, the default `PHLASK_DATA_SSH_KNOWN_HOSTS`, relative to the project root. */
export const GITHUB_KNOWN_HOSTS = "server/github-known-hosts";

/** Seconds between the sync's fetches when `PHLASK_DATA_SYNC_INTERVAL` is unset. */
export const DEFAULT_SYNC_INTERVAL_SECONDS = 60;

/** GitHub's REST API, the default `PHLASK_DATA_GITHUB_API`. */
export const DEFAULT_GITHUB_API = "https://api.github.com";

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
  /**
   * SSH sign-in for a private upstream (`PHLASK_DATA_SSH_KEY`,
   * `PHLASK_DATA_SSH_KNOWN_HOSTS`), as absolute paths. `null` when no key is
   * set: git then signs in as it otherwise would. See specs/deployment.md.
   */
  ssh: { keyFile: string; knownHostsFile: string } | null;
  /**
   * Syncing with the upstream (`PHLASK_DATA_SYNC`, `PHLASK_DATA_SYNC_INTERVAL`):
   * `null` when off, the default. See specs/behaviors/sync.md.
   */
  sync: { intervalMs: number } | null;
  /**
   * A pull request for each suggestion (`PHLASK_DATA_PULL_REQUESTS`,
   * `PHLASK_DATA_GITHUB_TOKEN_FILE`, `PHLASK_DATA_GITHUB_API`): `null` when
   * off, the default. `repo` is `owner/name` on github.com, read from the
   * upstream; `tokenFile` an absolute path, never the token itself. See
   * specs/behaviors/pull-requests.md.
   */
  pullRequests: { repo: string; tokenFile: string; apiUrl: string } | null;
}

export class SettingsError extends Error {
  override name = "SettingsError";
}

/** `https://…`, `ssh://…`, `file://…`, or scp-like `git@host:owner/repo.git`. */
function isUrl(value: string): boolean {
  return /^[a-z][a-z0-9+.-]*:\/\//iu.test(value) || /^[\w.-]+@[\w.-]+:/u.test(value);
}

/** An address git reaches over SSH: `ssh://…`, `git+ssh://…`, or scp-like `git@host:…`. */
export function isSshAddress(value: string): boolean {
  return /^(?:git\+)?ssh:\/\//iu.test(value) || /^[\w.-]+@[\w.-]+:/u.test(value);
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

  const rawKey = env.PHLASK_DATA_SSH_KEY?.trim() ?? "";
  const rawKnownHosts = env.PHLASK_DATA_SSH_KNOWN_HOSTS?.trim() ?? "";
  let ssh: DataSettings["ssh"] = null;
  if (rawKey !== "") {
    if (upstream === null || !isSshAddress(upstream)) {
      throw new SettingsError(
        "PHLASK_DATA_SSH_KEY is set, but PHLASK_DATA_UPSTREAM is not an SSH address " +
          "(such as git@github.com:CodeForPhilly/phlask-data.git), so the key would not be used. " +
          "Set the upstream to its SSH address, or unset PHLASK_DATA_SSH_KEY.",
      );
    }
    ssh = {
      keyFile: path.resolve(projectRoot, rawKey),
      knownHostsFile: path.resolve(projectRoot, rawKnownHosts || GITHUB_KNOWN_HOSTS),
    };
  } else if (rawKnownHosts !== "") {
    throw new SettingsError(
      "PHLASK_DATA_SSH_KNOWN_HOSTS is set without PHLASK_DATA_SSH_KEY, so it would not be used. " +
        "Set the key too, or unset it.",
    );
  }

  const sync = readSyncSettings(env, upstream);
  return {
    projectRoot,
    upstream,
    ref,
    gitDir: path.join(dataDir, DATA_CLONE),
    sampleDir: path.join(dataDir, SAMPLE_REPO),
    ssh,
    sync,
    pullRequests: readPullRequestSettings(env, projectRoot, upstream, sync !== null),
  };
}

/**
 * `owner/name` of a repository on github.com, from its SSH or https address
 * (`git@github.com:owner/name.git`, `ssh://git@github.com/owner/name.git`,
 * `https://github.com/owner/name.git`, `.git` optional), or `null`.
 */
export function githubRepository(upstream: string | null): string | null {
  if (upstream === null) {
    return null;
  }
  const part = "[A-Za-z0-9_.-]+";
  const match =
    new RegExp(`^git@github\\.com:(${part})/(${part})$`, "u").exec(upstream) ??
    new RegExp(`^(?:git\\+)?ssh://git@github\\.com(?::22)?/(${part})/(${part})/?$`, "iu").exec(
      upstream,
    ) ??
    new RegExp(`^https://github\\.com/(${part})/(${part})/?$`, "iu").exec(upstream);
  if (match === null) {
    return null;
  }
  const owner = match[1] ?? "";
  const name = (match[2] ?? "").replace(/\.git$/u, "");
  if (owner === "" || name === "" || owner.startsWith(".") || name.startsWith(".")) {
    return null;
  }
  return `${owner}/${name}`;
}

/** The API base: https, or http to a loopback host (a test double); no credentials, query or fragment. */
function readGithubApi(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    url = new URL("invalid:");
  }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  const ok =
    (url.protocol === "https:" || (url.protocol === "http:" && loopback)) &&
    url.username === "" &&
    url.password === "" &&
    url.search === "" &&
    url.hash === "" &&
    !raw.includes("?") &&
    !raw.includes("#");
  if (!ok) {
    throw new SettingsError(
      "PHLASK_DATA_GITHUB_API must be an https:// URL with no user name, password, query or " +
        `fragment, such as ${DEFAULT_GITHUB_API} (http:// only to a loopback host, for tests).`,
    );
  }
  return url.href.replace(/\/+$/u, "");
}

/** The pull request settings, each refused when it would go unused or cannot work. */
function readPullRequestSettings(
  env: Record<string, string | undefined>,
  projectRoot: string,
  upstream: string | null,
  syncOn: boolean,
): DataSettings["pullRequests"] {
  const raw = (env.PHLASK_DATA_PULL_REQUESTS?.trim() ?? "").toLowerCase();
  const rawToken = env.PHLASK_DATA_GITHUB_TOKEN_FILE?.trim() ?? "";
  const rawApi = env.PHLASK_DATA_GITHUB_API?.trim() ?? "";
  if (raw !== "" && raw !== "off" && raw !== "on") {
    throw new SettingsError(
      `PHLASK_DATA_PULL_REQUESTS is set to "${env.PHLASK_DATA_PULL_REQUESTS?.trim()}". Set it to ` +
        `"on" to open a pull request on GitHub for each suggestion, or "off" (the default).`,
    );
  }
  if (raw !== "on") {
    for (const [name, value] of [
      ["PHLASK_DATA_GITHUB_TOKEN_FILE", rawToken],
      ["PHLASK_DATA_GITHUB_API", rawApi],
    ] as const) {
      if (value !== "") {
        throw new SettingsError(
          `${name} is set but PHLASK_DATA_PULL_REQUESTS is not on, so it would not be used. ` +
            "Set PHLASK_DATA_PULL_REQUESTS=on too, or unset it.",
        );
      }
    }
    return null;
  }
  if (!syncOn) {
    throw new SettingsError(
      "PHLASK_DATA_PULL_REQUESTS is on, but PHLASK_DATA_SYNC is not, so no suggestion's branch " +
        "would reach GitHub to open a pull request from. Set PHLASK_DATA_SYNC=on too, or turn " +
        "pull requests off.",
    );
  }
  if (rawToken === "") {
    throw new SettingsError(
      "PHLASK_DATA_PULL_REQUESTS is on, but PHLASK_DATA_GITHUB_TOKEN_FILE is not set. A deploy " +
        "key cannot open pull requests: set it to the path of a file holding a GitHub token with " +
        '"Pull requests: Read and write" on the data repository, or turn pull requests off.',
    );
  }
  const repo = githubRepository(upstream);
  if (repo === null) {
    throw new SettingsError(
      "PHLASK_DATA_PULL_REQUESTS is on, but PHLASK_DATA_UPSTREAM is not a repository on " +
        "github.com (such as git@github.com:CodeForPhilly/phlask-data.git), so there is no " +
        "repository to open pull requests in. Point the upstream at GitHub, or turn pull " +
        "requests off.",
    );
  }
  return {
    repo,
    tokenFile: path.resolve(projectRoot, rawToken),
    apiUrl: rawApi === "" ? DEFAULT_GITHUB_API : readGithubApi(rawApi),
  };
}

/** `PHLASK_DATA_SYNC` and `PHLASK_DATA_SYNC_INTERVAL`, each refused when it would go unused. */
function readSyncSettings(
  env: Record<string, string | undefined>,
  upstream: string | null,
): DataSettings["sync"] {
  const rawSync = (env.PHLASK_DATA_SYNC?.trim() ?? "").toLowerCase();
  const rawInterval = env.PHLASK_DATA_SYNC_INTERVAL?.trim() ?? "";
  if (rawSync !== "" && rawSync !== "off" && rawSync !== "on") {
    throw new SettingsError(
      `PHLASK_DATA_SYNC is set to "${env.PHLASK_DATA_SYNC?.trim()}". Set it to "on" to push to ` +
        `the data repository and follow it, or "off" (the default).`,
    );
  }
  if (rawSync !== "on") {
    if (rawInterval !== "") {
      throw new SettingsError(
        "PHLASK_DATA_SYNC_INTERVAL is set but PHLASK_DATA_SYNC is not on, so it would not be used. " +
          "Set PHLASK_DATA_SYNC=on too, or unset it.",
      );
    }
    return null;
  }
  if (upstream === null) {
    throw new SettingsError(
      "PHLASK_DATA_SYNC is on, but PHLASK_DATA_UPSTREAM is not set, so there is nothing to sync " +
        "with (the sample data is built here). Set the upstream, or turn sync off.",
    );
  }
  if (rawInterval !== "" && !/^\d+$/u.test(rawInterval)) {
    throw new SettingsError(
      `PHLASK_DATA_SYNC_INTERVAL is set to "${rawInterval}". Set it to a whole number of seconds ` +
        `between fetches, such as 60, or 0 to fetch only at start and before an accept.`,
    );
  }
  const seconds = rawInterval === "" ? DEFAULT_SYNC_INTERVAL_SECONDS : Number(rawInterval);
  return { intervalMs: seconds * 1000 };
}

/** A value quoted for the shell git runs `GIT_SSH_COMMAND` with. */
function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/**
 * The `GIT_SSH_COMMAND` for the settings' key, or `null` when none is set:
 * that key only, no SSH config file, no prompts, and the host's key checked
 * against the known-hosts file, never accepted unseen.
 */
export function gitSshCommand(settings: Pick<DataSettings, "ssh">): string | null {
  if (settings.ssh === null) {
    return null;
  }
  return [
    "ssh",
    "-F /dev/null",
    `-i ${shellQuote(settings.ssh.keyFile)}`,
    "-o IdentitiesOnly=yes",
    "-o BatchMode=yes",
    "-o StrictHostKeyChecking=yes",
    `-o UserKnownHostsFile=${shellQuote(settings.ssh.knownHostsFile)}`,
    "-o GlobalKnownHostsFile=/dev/null",
  ].join(" ");
}

/** `https://user:secret@host/…` → `https://***@host/…`, anywhere in `text`. For logs and messages. */
export function redactUrls(text: string): string {
  return text.replaceAll(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/giu, "$1***@");
}

/** A short, path-free name for the data source, for logs and the app's footer. */
export function describeUpstream(settings: DataSettings): string {
  if (settings.upstream === null) {
    return "sample data";
  }
  const base = settings.upstream.replace(/\/+$/u, "").split(/[/:]/u).pop() ?? settings.upstream;
  return base.replace(/\.git$/u, "");
}
