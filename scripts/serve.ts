// The app server: the built app and the data API from one origin.
// Bun reads .env before this runs.
//
//   bun run build && bun run start     http://127.0.0.1:4174
//
// Settings: the data settings of the dev server (README: Settings), and
//   HOST                   the address to listen on (default 127.0.0.1: this computer only)
//   PORT                   the port (default 4174)
//   PHLASK_ALLOWED_HOSTS   host names to serve besides localhost, comma-separated
//   PHLASK_DATA_SSH_KEY    a deploy key file for a private upstream, and
//   PHLASK_DATA_SSH_KNOWN_HOSTS  its host keys (default: GitHub's), see specs/deployment.md
//   PHLASK_DATA_SYNC       on: push every write to the upstream and follow it
//   PHLASK_DATA_SYNC_INTERVAL  seconds between fetches (default 60; 0: none),
//                          see specs/behaviors/sync.md
//   PHLASK_DATA_PULL_REQUESTS  on: a GitHub pull request for each suggestion, with
//   PHLASK_DATA_GITHUB_TOKEN_FILE  a file holding the token (never the token itself),
//   PHLASK_DATA_GITHUB_API     GitHub's API (default https://api.github.com),
//                          see specs/behaviors/pull-requests.md
//
// Accepting and rejecting suggestions works only from this computer
// (server/authorize.ts). The server commits to this checkout's data clone;
// with sync off (the default) it never pushes.

import path from "node:path";
import { DEFAULT_HOST, DEFAULT_PORT, startAppServer } from "../server/app-server.ts";
import { DataRepoError, ensureDataRepo, takesSuggestions } from "../server/data-repo.ts";
import { DataSync } from "../server/data-sync.ts";
import { PullRequests, readTokenFile } from "../server/pull-requests.ts";
import {
  SettingsError,
  describeUpstream,
  gitSshCommand,
  readDataSettings,
} from "../server/settings.ts";

const projectRoot = path.resolve(import.meta.dirname, "..");
const log = (line: string) => console.error(line);

try {
  const settings = readDataSettings(process.env, projectRoot);
  const allowedHosts = (process.env.PHLASK_ALLOWED_HOSTS ?? "")
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name !== "");
  let pullRequests: PullRequests | undefined;
  if (settings.pullRequests !== null) {
    const { tokenFile, repo, apiUrl } = settings.pullRequests;
    // Read once now, so a missing or empty file stops the start; again before each pass.
    try {
      await readTokenFile(tokenFile);
    } catch (error) {
      throw new SettingsError(
        `PHLASK_DATA_GITHUB_TOKEN_FILE: ${error instanceof Error ? error.message : "cannot be read"}. ` +
          "Mount the file holding the GitHub token there, or turn pull requests off.",
      );
    }
    // No setting names the public address: the first allowed host, over https.
    const publicHost = allowedHosts[0];
    pullRequests = new PullRequests({
      repo,
      branch: settings.ref,
      apiUrl,
      token: () => readTokenFile(tokenFile),
      reviewBaseUrl:
        publicHost !== undefined && /^[A-Za-z0-9.-]+(?::\d+)?$/u.test(publicHost)
          ? `https://${publicHost}`
          : null,
      log,
    });
  }
  // Every git command from here on, the data API's included, signs in with the key.
  const sshCommand = gitSshCommand(settings);
  if (sshCommand !== null) {
    process.env.GIT_SSH_COMMAND = sshCommand;
  }
  const repo = await ensureDataRepo(settings, log);
  log(`Data: ${describeUpstream(settings)}, branch ${repo.ref} at ${repo.commit.slice(0, 7)}`);
  if (!(await takesSuggestions(repo))) {
    log("This data takes no suggestions: its resources sheet has no [gitsheet.submissions] table.");
  }
  let sync: DataSync | undefined;
  if (settings.sync !== null) {
    sync = new DataSync({
      gitDir: repo.gitDir,
      branch: repo.ref,
      intervalMs: settings.sync.intervalMs,
      log,
      pullRequests,
    });
    const every =
      settings.sync.intervalMs > 0
        ? `every ${settings.sync.intervalMs / 1000} s`
        : "at start and before each accept";
    log(`Sync: on. Every write is pushed to the upstream; it is fetched ${every}.`);
    if (pullRequests !== undefined) {
      log(`Pull requests: on. Each suggestion gets one in ${pullRequests.repo} on GitHub.`);
    }
    // Before listening: a new or old volume starts in step with the upstream.
    // A failure is logged and shown at /syncz; the server starts anyway.
    await sync.sync();
    const status = sync.status();
    log(
      `Sync: ${status.state}${status.problem === null ? "" : ` (${status.problem})`}, ${status.pending} waiting to be pushed.`,
    );
    if (pullRequests !== undefined) {
      log(
        `Pull requests: ${status.pullRequestProblem ?? "ok"}, ${status.pullRequestsPending} waiting.`,
      );
    }
  }
  const server = await startAppServer({
    distDir: path.join(projectRoot, "dist"),
    gitDir: repo.gitDir,
    branch: repo.ref,
    host: process.env.HOST?.trim() || DEFAULT_HOST,
    port: Number(process.env.PORT?.trim() || DEFAULT_PORT),
    allowedHosts,
    sync,
  });
  log(`Serving the app and the data API at ${server.url} (Ctrl-C to stop)`);
  const stop = () => {
    void server.stop().then(() => process.exit(0));
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
} catch (error) {
  if (error instanceof DataRepoError || error instanceof SettingsError) {
    log(`\n${error.message}\n`);
    process.exit(1);
  }
  throw error;
}
