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
//   PHLASK_GITHUB_APP_ID, PHLASK_GITHUB_APP_PRIVATE_KEY_FILE  the GitHub App,
//                          to open pull requests as the app instead of the token
//   PHLASK_PUBLIC_URL      the server's public address (callback, review links)
//   PHLASK_AUTH_PROVIDERS  github: sign-in to see the waiting list, with
//   PHLASK_AUTH_GITHUB_CLIENT_ID, PHLASK_AUTH_GITHUB_CLIENT_SECRET_FILE,
//   PHLASK_AUTH_SESSION_SECRET_FILE, PHLASK_AUTH_REVIEW_ROLE,
//   PHLASK_AUTH_ME_ORIGINS, PHLASK_AUTH_GITHUB_WEB,
//                          see specs/behaviors/sign-in.md
//
// Accepting and rejecting suggestions works only from this computer
// (server/authorize.ts). The server commits to this checkout's data clone;
// with sync off (the default) it never pushes.

import { readFile } from "node:fs/promises";
import path from "node:path";
import { isLoopbackHost } from "gitsheets-api";
import { DEFAULT_HOST, DEFAULT_PORT, startAppServer } from "../server/app-server.ts";
import { DataRepoError, ensureDataRepo, takesSuggestions } from "../server/data-repo.ts";
import { DataSync } from "../server/data-sync.ts";
import { GithubAppError, GithubAppTokens, readPrivateKey } from "../server/github-app.ts";
import { GithubSignIn } from "../server/github-sign-in.ts";
import { PullRequests, readTokenFile } from "../server/pull-requests.ts";
import { SignIn } from "../server/sign-in.ts";
import {
  SettingsError,
  describeUpstream,
  gitSshCommand,
  readDataSettings,
  readSecretFile,
  readServerSettings,
} from "../server/settings.ts";

const projectRoot = path.resolve(import.meta.dirname, "..");
const log = (line: string) => console.error(line);
const readText = (file: string) => readFile(file, "utf8");

try {
  const settings = readDataSettings(process.env, projectRoot);
  const serverSettings = readServerSettings(process.env, projectRoot, settings);
  const allowedHosts = (process.env.PHLASK_ALLOWED_HOSTS ?? "")
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name !== "");
  let pullRequests: PullRequests | undefined;
  if (settings.pullRequests !== null) {
    const { tokenFile, app, repo, apiUrl } = settings.pullRequests;
    let token: () => Promise<string>;
    if (app !== null) {
      // The key is read and checked once, at start; it is kept in memory only.
      const pem = await readSecretFile(
        "PHLASK_GITHUB_APP_PRIVATE_KEY_FILE",
        app.privateKeyFile,
        readText,
      );
      let privateKey;
      try {
        privateKey = readPrivateKey(pem);
      } catch (error) {
        throw new SettingsError(
          `PHLASK_GITHUB_APP_PRIVATE_KEY_FILE: the file ${app.privateKeyFile} holds no usable key ` +
            `(${error instanceof GithubAppError ? error.message : "unreadable"}). Mount the app's ` +
            "private key (the .pem file GitHub gave) there.",
        );
      }
      token = new GithubAppTokens({ appId: app.appId, privateKey, repo, apiUrl }).token;
    } else {
      const file = tokenFile ?? "";
      // Read once now, so a missing or empty file stops the start; again before each pass.
      try {
        await readTokenFile(file);
      } catch (error) {
        throw new SettingsError(
          `PHLASK_DATA_GITHUB_TOKEN_FILE: ${error instanceof Error ? error.message : "cannot be read"}. ` +
            "Mount the file holding the GitHub token there, or turn pull requests off.",
        );
      }
      token = () => readTokenFile(file);
    }
    // The public address, or else the first allowed host, over https.
    const publicHost = allowedHosts[0];
    pullRequests = new PullRequests({
      repo,
      branch: settings.ref,
      apiUrl,
      token,
      credential: app !== null ? "github-app" : "token-file",
      reviewBaseUrl:
        serverSettings.publicUrl ??
        (publicHost !== undefined && /^[A-Za-z0-9.-]+(?::\d+)?$/u.test(publicHost)
          ? `https://${publicHost}`
          : null),
      log,
    });
  }
  let signIn: SignIn | undefined;
  if (serverSettings.signIn !== null && serverSettings.signIn.github !== null) {
    const publicUrl = serverSettings.publicUrl ?? "";
    const publicHost = new URL(publicUrl).host;
    if (
      !isLoopbackHost(publicHost) &&
      !allowedHosts.map((name) => name.toLowerCase()).includes(new URL(publicUrl).hostname)
    ) {
      throw new SettingsError(
        `Sign-in is on, but PHLASK_PUBLIC_URL's host (${new URL(publicUrl).hostname}) is not in ` +
          "PHLASK_ALLOWED_HOSTS, so GitHub's redirect back would be refused. Add it there.",
      );
    }
    const sessionSecret = await readSecretFile(
      "PHLASK_AUTH_SESSION_SECRET_FILE",
      serverSettings.signIn.sessionSecretFile,
      readText,
    );
    if (sessionSecret.length < 32) {
      throw new SettingsError(
        `PHLASK_AUTH_SESSION_SECRET_FILE: the file ${serverSettings.signIn.sessionSecretFile} holds fewer ` +
          "than 32 characters. Put at least 32 random characters in it (openssl rand -base64 36).",
      );
    }
    const github = serverSettings.signIn.github;
    const clientSecret = await readSecretFile(
      "PHLASK_AUTH_GITHUB_CLIENT_SECRET_FILE",
      github.clientSecretFile,
      readText,
    );
    const provider = new GithubSignIn({
      clientId: github.clientId,
      clientSecret,
      webUrl: github.webUrl,
      apiUrl: github.apiUrl,
      repo: serverSettings.signIn.repo,
    });
    signIn = new SignIn({
      providers: [provider],
      roles: { github: provider },
      reviewRole: serverSettings.signIn.reviewRole,
      publicUrl,
      sessionSecret,
      meOrigins: serverSettings.signIn.meOrigins,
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
    signIn,
    commitAuthor: settings.commitAuthor,
  });
  if (signIn !== undefined) {
    log(
      `Sign-in: on (github). The waiting list needs ${signIn.reviewRole} or more on the data ` +
        "repository; sessions are kept in memory, so a restart signs everyone out.",
    );
  }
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
