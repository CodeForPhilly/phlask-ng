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

/**
 * Who a suggestion's commit names as its author, by default: the app, at an
 * address on `.invalid`, which can never be a mailbox (RFC 2606, RFC 6761),
 * on the host the data API uses for its own no-reply addresses.
 */
export const DEFAULT_COMMIT_AUTHOR = {
  name: "PHLASK map",
  email: "phlask-map@noreply.invalid",
} as const;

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
  pullRequests: {
    repo: string;
    /** `PHLASK_DATA_GITHUB_TOKEN_FILE`, or `null` when the app opens them. */
    tokenFile: string | null;
    apiUrl: string;
    /**
     * The GitHub App (`PHLASK_GITHUB_APP_ID`, `PHLASK_GITHUB_APP_PRIVATE_KEY_FILE`),
     * or `null` when the token file is used. Exactly one of the two is set.
     */
    app: { appId: string; privateKeyFile: string } | null;
  } | null;
  /**
   * The author of every suggestion's commit (`PHLASK_COMMIT_AUTHOR_NAME`,
   * `PHLASK_COMMIT_AUTHOR_EMAIL`): the app, never a person. Also the clone's
   * `user.name` and `user.email`. See specs/behaviors/suggestions.md § Publishing.
   */
  commitAuthor: { name: string; email: string };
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
    commitAuthor: readCommitAuthor(env),
    projectRoot,
    upstream,
    ref,
    gitDir: path.join(dataDir, DATA_CLONE),
    sampleDir: path.join(dataDir, SAMPLE_REPO),
    ssh,
    sync,
    pullRequests: readPullRequestSettings(
      env,
      projectRoot,
      upstream,
      sync !== null,
      signInProviders(env).includes("github"),
    ),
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

const LOOPBACK_NAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Whether a URL's host is a loopback name. */
export function isLoopbackUrl(url: URL): boolean {
  return LOOPBACK_NAMES.has(url.hostname);
}

/**
 * A base URL: https, or http to a loopback host (a test double or a
 * contributor's machine); no credentials, query or fragment (and, with
 * `noPath`, no path). Refused with a message naming `name` and `example`.
 */
function readBaseUrl(name: string, raw: string, example: string, noPath = false): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    url = new URL("invalid:");
  }
  const ok =
    (url.protocol === "https:" || (url.protocol === "http:" && isLoopbackUrl(url))) &&
    url.username === "" &&
    url.password === "" &&
    url.search === "" &&
    url.hash === "" &&
    !raw.includes("?") &&
    !raw.includes("#") &&
    (!noPath || url.pathname === "/");
  if (!ok) {
    throw new SettingsError(
      `${name} must be an https:// URL with no user name, password, ${noPath ? "path, " : ""}query or ` +
        `fragment, such as ${example} (http:// only to a loopback host, for tests).`,
    );
  }
  return url.href.replace(/\/+$/u, "");
}

/** The API base: https, or http to a loopback host (a test double); no credentials, query or fragment. */
export function readGithubApi(raw: string): string {
  return readBaseUrl("PHLASK_DATA_GITHUB_API", raw, DEFAULT_GITHUB_API);
}

/** The pull request settings, each refused when it would go unused or cannot work. */
function readPullRequestSettings(
  env: Record<string, string | undefined>,
  projectRoot: string,
  upstream: string | null,
  syncOn: boolean,
  githubSignIn: boolean,
): DataSettings["pullRequests"] {
  const raw = (env.PHLASK_DATA_PULL_REQUESTS?.trim() ?? "").toLowerCase();
  const rawToken = env.PHLASK_DATA_GITHUB_TOKEN_FILE?.trim() ?? "";
  const rawApi = env.PHLASK_DATA_GITHUB_API?.trim() ?? "";
  const rawAppId = env.PHLASK_GITHUB_APP_ID?.trim() ?? "";
  const rawAppKey = env.PHLASK_GITHUB_APP_PRIVATE_KEY_FILE?.trim() ?? "";
  if ((rawAppId === "") !== (rawAppKey === "")) {
    throw new SettingsError(
      `${rawAppId === "" ? "PHLASK_GITHUB_APP_PRIVATE_KEY_FILE" : "PHLASK_GITHUB_APP_ID"} is set ` +
        `without ${rawAppId === "" ? "PHLASK_GITHUB_APP_ID" : "PHLASK_GITHUB_APP_PRIVATE_KEY_FILE"}. ` +
        "The GitHub App needs both its id and the path of its private key file, or neither.",
    );
  }
  if (rawAppId !== "" && !/^\d+$/u.test(rawAppId)) {
    throw new SettingsError(
      `PHLASK_GITHUB_APP_ID is set to "${rawAppId}". Set it to the GitHub App's numeric id, ` +
        "shown as App ID on the app's settings page.",
    );
  }
  if (raw !== "" && raw !== "off" && raw !== "on") {
    throw new SettingsError(
      `PHLASK_DATA_PULL_REQUESTS is set to "${env.PHLASK_DATA_PULL_REQUESTS?.trim()}". Set it to ` +
        `"on" to open a pull request on GitHub for each suggestion, or "off" (the default).`,
    );
  }
  if (raw !== "on") {
    if (rawApi !== "" && !githubSignIn) {
      throw new SettingsError(
        "PHLASK_DATA_GITHUB_API is set but neither PHLASK_DATA_PULL_REQUESTS nor GitHub sign-in " +
          "(PHLASK_AUTH_PROVIDERS=github) is on, so it would not be used. Turn one on, or unset it.",
      );
    }
    if (rawApi !== "") {
      readGithubApi(rawApi);
    }
    for (const [name, value] of [
      ["PHLASK_DATA_GITHUB_TOKEN_FILE", rawToken],
      ["PHLASK_GITHUB_APP_ID", rawAppId],
      ["PHLASK_GITHUB_APP_PRIVATE_KEY_FILE", rawAppKey],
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
  if (rawToken !== "" && rawAppId !== "") {
    throw new SettingsError(
      "PHLASK_DATA_PULL_REQUESTS is on with both PHLASK_DATA_GITHUB_TOKEN_FILE and the GitHub App " +
        "(PHLASK_GITHUB_APP_ID), and the server uses one credential only. Once the app is " +
        "installed on the data repository, unset PHLASK_DATA_GITHUB_TOKEN_FILE; until then, " +
        "unset the app's two settings.",
    );
  }
  if (rawToken === "" && rawAppId === "") {
    throw new SettingsError(
      "PHLASK_DATA_PULL_REQUESTS is on, but PHLASK_DATA_GITHUB_TOKEN_FILE is not set. A deploy " +
        "key cannot open pull requests: set it to the path of a file holding a GitHub token with " +
        '"Pull requests: Read and write" on the data repository, or set the GitHub App ' +
        "(PHLASK_GITHUB_APP_ID and PHLASK_GITHUB_APP_PRIVATE_KEY_FILE), or turn pull requests off.",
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
    tokenFile: rawToken === "" ? null : path.resolve(projectRoot, rawToken),
    apiUrl: rawApi === "" ? DEFAULT_GITHUB_API : readGithubApi(rawApi),
    app:
      rawAppId === ""
        ? null
        : { appId: rawAppId, privateKeyFile: path.resolve(projectRoot, rawAppKey) },
  };
}

/** `PHLASK_COMMIT_AUTHOR_NAME` and `PHLASK_COMMIT_AUTHOR_EMAIL`, or the defaults; one line each, as git takes them. */
function readCommitAuthor(env: Record<string, string | undefined>): DataSettings["commitAuthor"] {
  const name = env.PHLASK_COMMIT_AUTHOR_NAME?.trim() || DEFAULT_COMMIT_AUTHOR.name;
  const email = env.PHLASK_COMMIT_AUTHOR_EMAIL?.trim() || DEFAULT_COMMIT_AUTHOR.email;
  // oxlint-disable-next-line no-control-regex -- control characters are what is refused
  const unsafe = /[<>\u0000-\u001f\u007f]/u;
  if (unsafe.test(name)) {
    throw new SettingsError(
      'PHLASK_COMMIT_AUTHOR_NAME holds a line break, a control character, < or >. Set it to one line of plain text, such as "PHLASK map".',
    );
  }
  if (unsafe.test(email) || !/^[^\s@]+@[^\s@]+$/u.test(email)) {
    throw new SettingsError(
      "PHLASK_COMMIT_AUTHOR_EMAIL is not an address (local@domain, one line, no < or >). Use one no one reads, such as phlask-map@noreply.invalid.",
    );
  }
  return { name, email };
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

// ---------------------------------------------------------------------------
// The server's own settings: its public address and sign-in. The app server
// only (scripts/serve.ts); see specs/behaviors/sign-in.md § Settings.

/** GitHub's web address, the default `PHLASK_AUTH_GITHUB_WEB`. */
export const DEFAULT_GITHUB_WEB = "https://github.com";

/** The sign-in providers there are. Each has its own `PHLASK_AUTH_<PROVIDER>_*` settings. */
export const SIGN_IN_PROVIDERS = ["github"] as const;
export type SignInProviderId = (typeof SIGN_IN_PROVIDERS)[number];

/** A role on the data repository, least first. `none` is below them all. */
export const REPOSITORY_ROLES = ["read", "triage", "write", "maintain", "admin"] as const;
export type RepositoryRole = (typeof REPOSITORY_ROLES)[number];

export interface SignInSettings {
  providers: SignInProviderId[];
  /** Absolute path of the session secret's file. */
  sessionSecretFile: string;
  /** The least role that sees the waiting list. */
  reviewRole: RepositoryRole;
  /** Origins allowed to read /auth/me from a browser, as `URL.origin`. */
  meOrigins: string[];
  /** `owner/name` on GitHub: the data repository, where roles are read. */
  repo: string;
  github: {
    clientId: string;
    /** Absolute path of the client secret's file. */
    clientSecretFile: string;
    webUrl: string;
    apiUrl: string;
  } | null;
}

export interface ServerSettings {
  /** `PHLASK_PUBLIC_URL`, without a trailing slash, or `null`. */
  publicUrl: string | null;
  /** `null` when sign-in is off, the default. */
  signIn: SignInSettings | null;
}

/** The names in `PHLASK_AUTH_PROVIDERS`, lowercased; refused when one is not a provider. */
export function signInProviders(env: Record<string, string | undefined>): SignInProviderId[] {
  const names = (env.PHLASK_AUTH_PROVIDERS ?? "")
    .split(",")
    .map((name) => name.trim().toLowerCase())
    .filter((name) => name !== "");
  for (const name of names) {
    if (!(SIGN_IN_PROVIDERS as readonly string[]).includes(name)) {
      throw new SettingsError(
        `PHLASK_AUTH_PROVIDERS names "${name}", which is not a sign-in provider. ` +
          `The only one is "github"; leave it unset to keep sign-in off.`,
      );
    }
  }
  return [...new Set(names)] as SignInProviderId[];
}

/**
 * Reads `PHLASK_PUBLIC_URL` and the sign-in settings. `data` is what
 * `readDataSettings` read from the same `env`. Pure: no file is read here.
 */
export function readServerSettings(
  env: Record<string, string | undefined>,
  projectRoot: string,
  data: DataSettings,
): ServerSettings {
  const rawPublic = env.PHLASK_PUBLIC_URL?.trim() ?? "";
  const publicUrl =
    rawPublic === ""
      ? null
      : readBaseUrl("PHLASK_PUBLIC_URL", rawPublic, "https://phlask.example.org", true);
  const providers = signInProviders(env);
  const value = (name: string) => env[name]?.trim() ?? "";
  const general = [
    "PHLASK_AUTH_SESSION_SECRET_FILE",
    "PHLASK_AUTH_REVIEW_ROLE",
    "PHLASK_AUTH_ME_ORIGINS",
  ];
  const github = [
    "PHLASK_AUTH_GITHUB_CLIENT_ID",
    "PHLASK_AUTH_GITHUB_CLIENT_SECRET_FILE",
    "PHLASK_AUTH_GITHUB_WEB",
  ];
  if (providers.length === 0) {
    for (const name of [...general, ...github]) {
      if (value(name) !== "") {
        throw new SettingsError(
          `${name} is set but sign-in is off (PHLASK_AUTH_PROVIDERS is not set), so it would not ` +
            "be used. Set PHLASK_AUTH_PROVIDERS=github too, or unset it.",
        );
      }
    }
    return { publicUrl, signIn: null };
  }
  const required = (name: string, why: string) => {
    if (value(name) === "") {
      throw new SettingsError(
        `Sign-in is on (PHLASK_AUTH_PROVIDERS), but ${name} is not set: ${why}`,
      );
    }
    return value(name);
  };
  if (publicUrl === null) {
    required(
      "PHLASK_PUBLIC_URL",
      "set it to the server's public address, such as https://phlask.example.org; GitHub sends " +
        "people back to it after they sign in.",
    );
  }
  const sessionSecretFile = path.resolve(
    projectRoot,
    required(
      "PHLASK_AUTH_SESSION_SECRET_FILE",
      "set it to the path of a file holding at least 32 random characters.",
    ),
  );
  const rawRole = value("PHLASK_AUTH_REVIEW_ROLE").toLowerCase() || "read";
  if (!(REPOSITORY_ROLES as readonly string[]).includes(rawRole)) {
    throw new SettingsError(
      `PHLASK_AUTH_REVIEW_ROLE is set to "${value("PHLASK_AUTH_REVIEW_ROLE")}". Set it to one of ` +
        `${REPOSITORY_ROLES.join(", ")}: the least role on the data repository that sees the ` +
        "waiting list (default read).",
    );
  }
  const meOrigins = value("PHLASK_AUTH_ME_ORIGINS")
    .split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin !== "")
    .map(
      (origin) =>
        new URL(readBaseUrl("PHLASK_AUTH_ME_ORIGINS", origin, "https://www.example.org", true))
          .origin,
    );
  const repo = githubRepository(data.upstream);
  if (repo === null) {
    throw new SettingsError(
      "Sign-in is on (PHLASK_AUTH_PROVIDERS), but PHLASK_DATA_UPSTREAM is not a repository on " +
        "github.com, so there is no repository to read a person's role on. Point the upstream " +
        "at GitHub, or turn sign-in off.",
    );
  }
  let githubSettings: SignInSettings["github"] = null;
  if (providers.includes("github")) {
    const clientId = required(
      "PHLASK_AUTH_GITHUB_CLIENT_ID",
      "set it to the GitHub App's client id, shown on the app's settings page.",
    );
    if (!/^[A-Za-z0-9._-]+$/u.test(clientId)) {
      throw new SettingsError(
        "PHLASK_AUTH_GITHUB_CLIENT_ID is not a client id: it holds characters a client id never has.",
      );
    }
    const clientSecretFile = path.resolve(
      projectRoot,
      required(
        "PHLASK_AUTH_GITHUB_CLIENT_SECRET_FILE",
        "set it to the path of a file holding the GitHub App's client secret.",
      ),
    );
    const rawWeb = value("PHLASK_AUTH_GITHUB_WEB");
    const rawApi = value("PHLASK_DATA_GITHUB_API");
    githubSettings = {
      clientId,
      clientSecretFile,
      webUrl:
        rawWeb === ""
          ? DEFAULT_GITHUB_WEB
          : readBaseUrl("PHLASK_AUTH_GITHUB_WEB", rawWeb, DEFAULT_GITHUB_WEB),
      apiUrl: rawApi === "" ? DEFAULT_GITHUB_API : readGithubApi(rawApi),
    };
  }
  return {
    publicUrl,
    signIn: {
      providers,
      sessionSecretFile,
      reviewRole: rawRole as RepositoryRole,
      meOrigins,
      repo,
      github: githubSettings,
    },
  };
}

/** Reads a secret's file: its contents, trimmed. Throws a `SettingsError` naming the setting and path, never the contents. */
export async function readSecretFile(
  name: string,
  file: string,
  read: (file: string) => Promise<string>,
): Promise<string> {
  let text: string;
  try {
    text = await read(file);
  } catch {
    throw new SettingsError(
      `${name}: the file ${file} cannot be read. Mount the secret's file there.`,
    );
  }
  const secret = text.trim();
  if (secret === "") {
    throw new SettingsError(`${name}: the file ${file} is empty. Put the secret in it.`);
  }
  return secret;
}
