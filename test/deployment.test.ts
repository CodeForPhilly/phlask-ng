// The settings a deployment adds (specs/deployment.md § Settings): the deploy
// key for a private upstream, the SSH command built from it, and credentials
// kept out of messages. All on invented addresses; nothing connects.

import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DEFAULT_PORT, LIVE_PATH, READY_PATH } from "../server/app-server.ts";
import { DataRepoError, ensureDataRepo } from "../server/data-repo.ts";
import { classifyFailure } from "../server/data-sync.ts";
import {
  SettingsError,
  gitSshCommand,
  isSshAddress,
  readDataSettings,
  redactUrls,
} from "../server/settings.ts";
import { projectRoot } from "./support/devServer.ts";

const root = "/work/phlask-ng";
const sshUpstream = "git@github.com:CodeForPhilly/phlask-data.git";

describe("the deploy key settings", () => {
  test("unset: no SSH settings and no SSH command", () => {
    const settings = readDataSettings({ PHLASK_DATA_UPSTREAM: sshUpstream }, root);
    expect(settings.ssh).toBeNull();
    expect(gitSshCommand(settings)).toBeNull();
  });

  test("a key defaults to GitHub's published host keys, shipped in the repo", () => {
    const settings = readDataSettings(
      { PHLASK_DATA_UPSTREAM: sshUpstream, PHLASK_DATA_SSH_KEY: "/etc/key/id_ed25519" },
      root,
    );
    expect(settings.ssh).toEqual({
      keyFile: "/etc/key/id_ed25519",
      knownHostsFile: "/work/phlask-ng/server/github-known-hosts",
    });
  });

  test("relative paths are taken from the project root", () => {
    const settings = readDataSettings(
      {
        PHLASK_DATA_UPSTREAM: "ssh://git@data.example.org/phlask-data.git",
        PHLASK_DATA_SSH_KEY: "keys/id",
        PHLASK_DATA_SSH_KNOWN_HOSTS: "keys/known_hosts",
      },
      root,
    );
    expect(settings.ssh).toEqual({
      keyFile: "/work/phlask-ng/keys/id",
      knownHostsFile: "/work/phlask-ng/keys/known_hosts",
    });
  });

  test("a key with no SSH upstream is refused, so it never goes unused", () => {
    for (const upstream of [
      undefined,
      "https://github.com/CodeForPhilly/phlask-data.git",
      "../d",
    ]) {
      expect(() =>
        readDataSettings(
          { PHLASK_DATA_UPSTREAM: upstream, PHLASK_DATA_SSH_KEY: "/etc/key/id_ed25519" },
          root,
        ),
      ).toThrow(SettingsError);
    }
    expect(() =>
      readDataSettings(
        { PHLASK_DATA_UPSTREAM: sshUpstream, PHLASK_DATA_SSH_KNOWN_HOSTS: "/etc/known_hosts" },
        root,
      ),
    ).toThrow(/without PHLASK_DATA_SSH_KEY/u);
  });

  test("SSH addresses", () => {
    expect(isSshAddress(sshUpstream)).toBe(true);
    expect(isSshAddress("ssh://git@github.com/CodeForPhilly/phlask-data.git")).toBe(true);
    expect(isSshAddress("git+ssh://git@github.com/x/y.git")).toBe(true);
    expect(isSshAddress("https://github.com/CodeForPhilly/phlask-data.git")).toBe(false);
    expect(isSshAddress("file:///srv/data.git")).toBe(false);
    expect(isSshAddress("/srv/data.git")).toBe(false);
  });
});

describe("the SSH command", () => {
  test("uses the key only, no config, no prompt, and checks the host key", () => {
    const command =
      gitSshCommand({ ssh: { keyFile: "/etc/key/id", knownHostsFile: "/etc/known_hosts" } }) ?? "";
    expect(command).toContain("-F /dev/null");
    expect(command).toContain("-o IdentitiesOnly=yes");
    expect(command).toContain("-o BatchMode=yes");
    expect(command).toContain("-o StrictHostKeyChecking=yes");
    expect(command).not.toMatch(/StrictHostKeyChecking=(?:no|accept-new)/u);
  });

  // `ssh -G` prints the options it would use and connects to nothing. Git runs
  // GIT_SSH_COMMAND through the shell, so this checks the quoting end to end,
  // on paths with a space and a quote. ssh drops a key file that is not there,
  // so the files exist (empty: nothing reads them).
  test("survives the shell git runs it with", () => {
    mkdirSync(path.join(projectRoot, ".data/test"), { recursive: true });
    const scratch = mkdtempSync(path.join(projectRoot, ".data/test/ssh-command-"));
    try {
      const dir = path.join(scratch, "key dir");
      mkdirSync(dir);
      const keyFile = path.join(dir, "it's id");
      const knownHostsFile = path.join(dir, "known hosts");
      writeFileSync(keyFile, "", { mode: 0o600 });
      writeFileSync(knownHostsFile, "");
      const command = gitSshCommand({ ssh: { keyFile, knownHostsFile } }) ?? "";
      const printed = execFileSync("sh", ["-c", `${command} -G data.example.invalid`], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      const lines = printed.split("\n");
      expect(lines.filter((line) => line.startsWith("identityfile "))).toEqual([
        `identityfile ${keyFile}`,
      ]);
      expect(lines).toContain(`userknownhostsfile ${knownHostsFile}`);
      expect(lines).toContain("globalknownhostsfile /dev/null");
      expect(lines).toContain("stricthostkeychecking true");
      expect(lines).toContain("batchmode yes");
      expect(lines).toContain("identitiesonly yes");
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});

describe("credentials stay out of messages", () => {
  test("the user and password part of a URL is hidden", () => {
    expect(
      redactUrls(
        "fatal: could not read from https://x-access-token:invented123@github.com/o/r.git",
      ),
    ).toBe("fatal: could not read from https://***@github.com/o/r.git");
    expect(redactUrls("https://github.com/o/r.git and git@github.com:o/r.git")).toBe(
      "https://github.com/o/r.git and git@github.com:o/r.git",
    );
  });

  test("a missing key file stops the clone with the setting's name, before git runs", async () => {
    mkdirSync(path.join(projectRoot, ".data/test"), { recursive: true });
    const scratch = mkdtempSync(path.join(projectRoot, ".data/test/deploy-key-"));
    try {
      const settings = readDataSettings(
        {
          PHLASK_DATA_UPSTREAM: "git@data.example.invalid:phlask/data.git",
          PHLASK_DATA_SSH_KEY: path.join(scratch, "missing-key"),
          PHLASK_DATA_DIR: scratch,
        },
        projectRoot,
      );
      const attempt = ensureDataRepo(settings);
      await expect(attempt).rejects.toThrow(DataRepoError);
      await expect(attempt).rejects.toThrow(/PHLASK_DATA_SSH_KEY names .*missing-key/u);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  test("a clone failure shows the upstream without its credentials", async () => {
    mkdirSync(path.join(projectRoot, ".data/test"), { recursive: true });
    const scratch = mkdtempSync(path.join(projectRoot, ".data/test/redact-"));
    try {
      // A file:// address that does not exist: git fails at once, offline.
      const settings = readDataSettings(
        {
          PHLASK_DATA_UPSTREAM: `file://someone:invented-secret@localhost${scratch}/nowhere.git`,
          PHLASK_DATA_DIR: scratch,
        },
        projectRoot,
      );
      const message = await ensureDataRepo(settings).then(
        () => "cloned",
        (error: unknown) => String(error),
      );
      expect(message).toContain("Could not copy the data repository");
      expect(message).not.toContain("invented-secret");
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});

/** A file of this repository. */
const read = (file: string) => readFileSync(path.join(projectRoot, file), "utf8");

describe("the image and the base agree with the server", () => {
  test("the Dockerfile builds on the Bun of .tool-versions", () => {
    const bun = /^bun (\S+)$/mu.exec(read(".tool-versions"))?.[1];
    expect(bun).toBeDefined();
    expect(read("Dockerfile")).toContain(`ARG BUN_VERSION=${bun}\n`);
  });

  test("the probes ask the server's health paths on its port", () => {
    const deployment = read("deploy/kustomize/base/deployment.yaml");
    expect(deployment).toContain(`path: ${LIVE_PATH}\n`);
    expect(deployment).toContain(`path: ${READY_PATH}\n`);
    expect(deployment).toContain(`containerPort: ${DEFAULT_PORT}\n`);
    expect(read("deploy/kustomize/base/configmap.yaml")).toContain(`PORT: "${DEFAULT_PORT}"`);
  });

  test("the base keeps sync off, with an example of turning it on", () => {
    const configmap = read("deploy/kustomize/base/configmap.yaml");
    const set = configmap.split("\n").filter((line) => /^\s+PHLASK_DATA_SYNC/u.test(line));
    expect(set).toEqual([]);
    expect(configmap).toContain('#   PHLASK_DATA_SYNC: "on"');
  });

  test("the base keeps pull requests off; the token is an optional Secret file, never in the ConfigMap", () => {
    const configmap = read("deploy/kustomize/base/configmap.yaml");
    const set = configmap
      .split("\n")
      .filter((line) => /^\s+PHLASK_DATA_(?:PULL_REQUESTS|GITHUB_)/u.test(line));
    expect(set).toEqual([]);
    expect(configmap).toContain('#   PHLASK_DATA_PULL_REQUESTS: "on"');
    expect(configmap).toContain(
      '#   PHLASK_DATA_GITHUB_TOKEN_FILE: "/etc/phlask-data-github-token/token"',
    );
    const deployment = read("deploy/kustomize/base/deployment.yaml");
    expect(deployment).toContain("secretName: phlask-data-github-token");
    expect(deployment).toContain("mountPath: /etc/phlask-data-github-token");
    const volume = deployment.slice(deployment.indexOf("- name: github-token\n          secret:"));
    expect(volume).toContain("optional: true");
    expect(volume).toContain("- key: token");
  });

  test("the base keeps sign-in and the app off; their Secrets are optional files", () => {
    const configmap = read("deploy/kustomize/base/configmap.yaml");
    const set = configmap
      .split("\n")
      .filter((line) => /^\s+PHLASK_(?:AUTH_|GITHUB_APP_|PUBLIC_URL)/u.test(line));
    expect(set).toEqual([]);
    expect(configmap).toContain('#   PHLASK_AUTH_PROVIDERS: "github"');
    expect(configmap).toContain(
      '#   PHLASK_GITHUB_APP_PRIVATE_KEY_FILE: "/etc/phlask-github-app/private-key.pem"',
    );
    const deployment = read("deploy/kustomize/base/deployment.yaml");
    for (const [name, secret] of [
      ["github-app", "phlask-github-app"],
      ["auth-session", "phlask-auth-session"],
    ]) {
      const volume = deployment.slice(deployment.indexOf(`- name: ${name}\n          secret:`));
      expect(volume).toContain(`secretName: ${secret}`);
      expect(volume.slice(0, volume.indexOf("optional:") + 20)).toContain("optional: true");
      expect(deployment).toContain(`mountPath: /etc/${secret}`);
    }
  });

  test("the GitHub App manifest asks for this release's permissions only, webhook off", () => {
    const manifest = JSON.parse(read("deploy/github-app-manifest.example.json")) as Record<
      string,
      unknown
    >;
    expect(manifest.default_permissions).toEqual({
      metadata: "read",
      contents: "read",
      pull_requests: "write",
    });
    expect(manifest.default_events).toEqual([]);
    expect(manifest.hook_attributes).toMatchObject({ active: false });
    expect(manifest.public).toBe(false);
    expect(manifest.request_oauth_on_install).toBe(false);
    expect(manifest.callback_urls).toEqual(["https://phlask.example.org/auth/github/callback"]);
    // Only the fields GitHub's manifest page lists.
    for (const key of Object.keys(manifest)) {
      expect([
        "name",
        "url",
        "hook_attributes",
        "redirect_url",
        "callback_urls",
        "setup_url",
        "description",
        "public",
        "default_events",
        "default_permissions",
        "request_oauth_on_install",
        "setup_on_update",
      ]).toContain(key);
    }
  });
});

describe("sync failures in plain words (specs/behaviors/sync.md § When pushing fails)", () => {
  test("a key without write access, a protected branch, a read-only path", () => {
    for (const message of [
      "ERROR: The key you are authenticating with has been marked as read only. / fatal: Could not read from remote repository.",
      "remote: Permission to CodeForPhilly/phlask-data.git denied to deploy key / fatal: unable to access",
      "remote: error: GH006: Protected branch update failed for refs/heads/main. / ! [remote rejected] main -> main (protected branch hook declined)",
      "error: remote unpack failed: unable to create temporary object directory / ! [remote rejected] (unpacker error)",
    ]) {
      expect(classifyFailure(message, "push")).toEqual({
        problem: "the key cannot write",
        oneBranch: false,
      });
    }
  });

  test("a refused key, an unknown host, an unreachable upstream, a moved branch", () => {
    expect(classifyFailure("git@github.com: Permission denied (publickey).", "push").problem).toBe(
      "the key was refused",
    );
    expect(classifyFailure("Host key verification failed.", "fetch").problem).toBe(
      "the upstream's identity cannot be checked",
    );
    for (const message of [
      "ssh: Could not resolve hostname github.com: Temporary failure in name resolution",
      "timed out after 20 s",
      "fatal: '/srv/gone.git' does not appear to be a git repository",
    ]) {
      expect(classifyFailure(message, "push")).toEqual({
        problem: "the upstream cannot be reached",
        oneBranch: false,
      });
    }
    expect(classifyFailure(" ! [rejected]        main -> main (fetch first)", "push")).toEqual({
      problem: "the upstream has changes the server has not fetched yet",
      oneBranch: true,
    });
    expect(classifyFailure("something new", "push")).toEqual({
      problem: "the push failed",
      oneBranch: true,
    });
  });
});
