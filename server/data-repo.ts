// Sets up and updates this checkout's own clone of the data repository.
//
// `ensureDataRepo` runs before the dev server starts (and can run before a
// production server): it makes the bare clone if it is missing and checks the
// branch is there. It never fetches. `pullDataRepo` is the explicit update.

import { execFile } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { openRepo } from "gitsheets";
import { ensureSampleRepo } from "./sample-data.ts";
import { type DataSettings, redactUrls } from "./settings.ts";

const execFileAsync = promisify(execFile);

export class DataRepoError extends Error {
  override name = "DataRepoError";
}

export interface DataRepo {
  gitDir: string;
  ref: string;
  /** What was cloned: the upstream setting, or the sample repository's path. */
  upstream: string;
  sample: boolean;
  /** The branch's tip. */
  commit: string;
}

/** Git with no prompts: a missing credential fails at once instead of waiting for a password. */
async function git(args: string[], gitDir?: string): Promise<string> {
  const fullArgs = gitDir === undefined ? args : [`--git-dir=${gitDir}`, ...args];
  const { stdout } = await execFileAsync("git", fullArgs, {
    encoding: "utf8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" },
  });
  return stdout.trim();
}

/** Git's own message for a failure, with any credentials in a URL hidden. */
function gitMessage(error: unknown): string {
  const stderr = (error as { stderr?: string }).stderr?.trim();
  return redactUrls(stderr === undefined || stderr === "" ? String(error) : stderr);
}

function upstreamOf(settings: DataSettings): string {
  return settings.upstream ?? settings.sampleDir;
}

/** The upstream as messages and logs show it: credentials in a URL hidden. */
function shownUpstream(settings: DataSettings): string {
  return redactUrls(upstreamOf(settings));
}

function cloneFailure(settings: DataSettings, error: unknown): DataRepoError {
  const upstream = shownUpstream(settings);
  const detail = gitMessage(error);
  const lines = [
    `Could not copy the data repository from ${upstream}.`,
    "",
    `git said: ${detail.split("\n").join("\n  ")}`,
    "",
  ];
  if (/Host key verification failed/u.test(detail) && settings.ssh !== null) {
    lines.push(
      `The data repository's host is not in ${settings.ssh.knownHostsFile} (PHLASK_DATA_SSH_KNOWN_HOSTS),`,
      "so its identity cannot be checked. Add the host's published keys to that file.",
    );
  } else if (/Permission denied \(publickey/u.test(detail) && settings.ssh !== null) {
    lines.push(
      "The key in PHLASK_DATA_SSH_KEY was refused. Check it is the private half of a deploy key",
      "added to the data repository (Settings, Deploy keys).",
    );
  } else if (
    /could not read Username|Authentication failed|Repository not found|403|Permission denied/iu.test(
      detail,
    )
  ) {
    lines.push(
      "The data repository is private, so you need access to it, and git must be able to sign in",
      "without asking (for GitHub: `gh auth login` then `gh auth setup-git`).",
    );
  } else {
    lines.push("Check that PHLASK_DATA_UPSTREAM in .env is right and that you are online.");
  }
  lines.push(
    "To run the app on invented sample data instead, remove PHLASK_DATA_UPSTREAM (from .env, or from the deployment's settings).",
  );
  return new DataRepoError(lines.join("\n"));
}

/** The branch's tip in the clone, or `null` when the clone cannot be read or lacks the branch. */
export async function branchTip(gitDir: string, ref: string): Promise<string | null> {
  try {
    return await git(["rev-parse", "--verify", "--quiet", `refs/heads/${ref}^{commit}`], gitDir);
  } catch {
    return null;
  }
}

async function clone(settings: DataSettings): Promise<void> {
  if (settings.ssh !== null) {
    for (const [name, file] of [
      ["PHLASK_DATA_SSH_KEY", settings.ssh.keyFile],
      ["PHLASK_DATA_SSH_KNOWN_HOSTS", settings.ssh.knownHostsFile],
    ] as const) {
      if (!existsSync(file)) {
        throw new DataRepoError(
          `${name} names ${file}, which is not there, so the data repository cannot be copied. ` +
            "On a cluster, check that the Secret or ConfigMap holding it is mounted.",
        );
      }
    }
  }
  mkdirSync(path.dirname(settings.gitDir), { recursive: true });
  try {
    await git(["clone", "--bare", "--quiet", upstreamOf(settings), settings.gitDir]);
  } catch (error) {
    throw cloneFailure(settings, error);
  }
}

/** Checks the clone came from the upstream the settings name now. */
async function checkOrigin(settings: DataSettings): Promise<void> {
  let origin = "";
  try {
    origin = await git(["config", "--get", "remote.origin.url"], settings.gitDir);
  } catch {
    // No origin at all: treated as a mismatch below.
  }
  const expected = upstreamOf(settings);
  if (origin !== expected) {
    throw new DataRepoError(
      [
        `This checkout's data clone (${settings.gitDir}) was copied from`,
        `  ${redactUrls(origin) || "(nowhere recorded)"}`,
        `but the settings now name`,
        `  ${redactUrls(expected)}`,
        `Delete the clone to copy the new one: rm -rf ${settings.gitDir}`,
      ].join("\n"),
    );
  }
}

function missingBranch(settings: DataSettings, upstream = false): DataRepoError {
  if (upstream) {
    return new DataRepoError(
      `The data repository at ${shownUpstream(settings)} has no branch "${settings.ref}" (PHLASK_DATA_REF). ` +
        "Check the name.",
    );
  }
  return new DataRepoError(
    `This checkout's data clone has no branch "${settings.ref}" (PHLASK_DATA_REF). ` +
      "Check the name, or run `bun run data:pull` to fetch it if it was made upstream after the clone.",
  );
}

/**
 * Makes sure the clone exists and holds the branch, cloning when it is missing
 * (building the sample repository first when no upstream is set). Does not fetch.
 */
export async function ensureDataRepo(
  settings: DataSettings,
  log: (line: string) => void = () => {},
): Promise<DataRepo> {
  const sample = settings.upstream === null;
  if (sample) {
    await ensureSampleRepo(settings.sampleDir, settings.projectRoot);
  }
  if (existsSync(path.join(settings.gitDir, "HEAD"))) {
    await checkOrigin(settings);
  } else {
    log(`Copying the data repository from ${shownUpstream(settings)} …`);
    await clone(settings);
  }
  const commit = await branchTip(settings.gitDir, settings.ref);
  if (commit === null) {
    throw missingBranch(settings);
  }
  // The app's own name for anything git or gitsheets would otherwise author
  // with a made-up identity (a review check's trial merge asks for one), so
  // nothing falls back to "Anonymous <anonymous@gitsheets.local>" with a warning.
  await git(["config", "user.name", settings.commitAuthor.name], settings.gitDir);
  await git(["config", "user.email", settings.commitAuthor.email], settings.gitDir);
  return {
    gitDir: settings.gitDir,
    ref: settings.ref,
    upstream: upstreamOf(settings),
    sample,
    commit,
  };
}

export interface PullResult {
  repo: DataRepo;
  /** The branch's tip before the pull; `null` when the pull made the clone or fetched a new branch. */
  before: string | null;
  outcome: string;
}

/** Brings the branch up to date with the upstream, making the clone first if needed. */
export async function pullDataRepo(
  settings: DataSettings,
  log: (line: string) => void = () => {},
): Promise<PullResult> {
  if (!existsSync(path.join(settings.gitDir, "HEAD"))) {
    const repo = await ensureDataRepo(settings, log);
    return { repo, before: null, outcome: "cloned" };
  }
  await checkOrigin(settings);

  const before = await branchTip(settings.gitDir, settings.ref);
  if (before === null) {
    // A branch the clone has never seen: fetch it as a new local branch.
    try {
      await git(
        ["fetch", "--quiet", "origin", `refs/heads/${settings.ref}:refs/heads/${settings.ref}`],
        settings.gitDir,
      );
    } catch (error) {
      if (/couldn't find remote ref/iu.test(gitMessage(error))) {
        throw missingBranch(settings, true);
      }
      throw cloneFailure(settings, error);
    }
    const repo = await ensureDataRepo(settings, log);
    return { repo, before: null, outcome: "fetched" };
  }

  const repo = await openRepo({ gitDir: settings.gitDir, branch: settings.ref });
  const result = await repo.sync({ branch: settings.ref });
  if (result.outcome === "fetch-failed") {
    throw cloneFailure(settings, { stderr: result.fetchError });
  }
  if (result.outcome === "conflict" || result.outcome === "conflict-escaped") {
    throw new DataRepoError(
      `The local branch "${settings.ref}" and the upstream changed the same records, so the pull stopped. ` +
        "Nothing was changed.",
    );
  }
  return { repo: await ensureDataRepo(settings, log), before, outcome: result.outcome };
}

/**
 * Whether the data's resources sheet takes suggestions at its branch tip: its
 * config has a `[gitsheet.submissions]` table (specs/behaviors/suggestions.md
 * § The data's policy). Reads the raw TOML, as the data API does.
 */
export async function takesSuggestions(
  repo: Pick<DataRepo, "gitDir" | "commit">,
): Promise<boolean> {
  try {
    const config = await git(["show", `${repo.commit}:.gitsheets/resources.toml`], repo.gitDir);
    return /^\s*\[gitsheet\.submissions\]/mu.test(config);
  } catch {
    return false;
  }
}
