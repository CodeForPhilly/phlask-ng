// Who a suggestion's commit names as its author (specs/behaviors/suggestions.md
// § Publishing, specs/deployment.md § Settings): the app, from
// PHLASK_COMMIT_AUTHOR_NAME and PHLASK_COMMIT_AUTHOR_EMAIL, never the actor;
// and no "no commit author configured" warning from gitsheets, which it wrote
// once per process at the first review check. Each case runs the app server in
// a child process of its own (the warning is once per process), on invented
// sample data, with a stub page for the build.

import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DEFAULT_COMMIT_AUTHOR, SettingsError, readDataSettings } from "../server/settings.ts";
import { projectRoot } from "./support/devServer.ts";

mkdirSync(path.join(projectRoot, ".data/test"), { recursive: true });
const scratch = mkdtempSync(path.join(projectRoot, ".data/test/commit-author-"));
const dist = path.join(scratch, "dist");
mkdirSync(dist, { recursive: true });
writeFileSync(path.join(dist, "index.html"), "<!doctype html><title>app</title>\n");

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** Starts the server as scripts/serve.ts does, sends one suggestion, reads its review detail, and stops. */
const SCRIPT = `
import { startAppServer } from ${JSON.stringify(path.join(projectRoot, "server/app-server.ts"))};
import { ensureDataRepo } from ${JSON.stringify(path.join(projectRoot, "server/data-repo.ts"))};
import { readDataSettings } from ${JSON.stringify(path.join(projectRoot, "server/settings.ts"))};
import { SAMPLE_RESOURCES } from ${JSON.stringify(path.join(projectRoot, "server/sample-data.ts"))};
const settings = readDataSettings(process.env, ${JSON.stringify(projectRoot)});
const repo = await ensureDataRepo(settings);
const server = await startAppServer({
  distDir: ${JSON.stringify(dist)}, gitDir: repo.gitDir, branch: repo.ref, port: 0,
  commitAuthor: settings.commitAuthor,
});
const record = { ...structuredClone(SAMPLE_RESOURCES[0]), id: 2100000401, name: "Invented author check" };
const sent = await fetch(new URL("/api/v0/submissions", server.url), {
  method: "POST",
  headers: { "content-type": "application/json", "x-phlask-form-age": "5000", "idempotency-key": crypto.randomUUID() },
  body: JSON.stringify({ changes: [{ op: "upsert", sheet: "resources", record }] }),
});
const { submission } = await sent.json();
const detail = await fetch(new URL("/api/v0/submissions/" + submission.id, server.url));
if (detail.status !== 200) throw new Error("the detail answered " + detail.status);
await server.stop();
console.log(JSON.stringify({ gitDir: repo.gitDir, ref: submission.ref }));
`;

function run(env: Record<string, string>): { gitDir: string; ref: string; stderr: string } {
  const script = path.join(scratch, `run-${crypto.randomUUID()}.ts`);
  writeFileSync(script, SCRIPT);
  const result = spawnSync("bun", [script], {
    cwd: scratch,
    encoding: "utf8",
    timeout: 60_000,
    env: {
      PATH: process.env.PATH ?? "",
      HOME: scratch,
      // No identity from the person running the tests: what the server sets is all there is.
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      PHLASK_DATA_DIR: path.join(scratch, `data-${crypto.randomUUID()}`),
      ...env,
    },
  });
  if (result.status !== 0) {
    throw new Error(`the server script failed:\n${result.stdout}\n${result.stderr}`);
  }
  const line = result.stdout.trim().split("\n").at(-1) ?? "{}";
  return { ...(JSON.parse(line) as { gitDir: string; ref: string }), stderr: result.stderr };
}

const authorOf = (gitDir: string, ref: string) =>
  execFileSync("git", [`--git-dir=${gitDir}`, "log", "-1", "--format=%an <%ae>|%cn <%ce>", ref], {
    encoding: "utf8",
  }).trim();

describe("a suggestion's commit author", () => {
  test("by default the app, PHLASK map at a .invalid address; no fallback warning", () => {
    const { gitDir, ref, stderr } = run({});
    expect(authorOf(gitDir, ref)).toBe(
      "PHLASK map <phlask-map@noreply.invalid>|gitsheets-api <gitsheets-api@noreply.invalid>",
    );
    expect(stderr).not.toContain("no commit author configured");
    expect(stderr).not.toContain("anonymous@gitsheets.local");
    // The clone carries the same identity, for anything that asks git for one.
    expect(
      execFileSync("git", [`--git-dir=${gitDir}`, "config", "user.email"], {
        encoding: "utf8",
      }).trim(),
    ).toBe(DEFAULT_COMMIT_AUTHOR.email);
  }, 90_000);

  test("the configured name and address, when set", () => {
    const { gitDir, ref, stderr } = run({
      PHLASK_COMMIT_AUTHOR_NAME: "Invented Map Bot",
      PHLASK_COMMIT_AUTHOR_EMAIL: "invented-map@example.invalid",
    });
    expect(authorOf(gitDir, ref).split("|")[0]).toBe(
      "Invented Map Bot <invented-map@example.invalid>",
    );
    expect(stderr).not.toContain("no commit author configured");
  }, 90_000);
});

describe("the settings", () => {
  test("defaults, and values that are not one plain line or an address are refused", () => {
    expect(readDataSettings({}, projectRoot).commitAuthor).toEqual(DEFAULT_COMMIT_AUTHOR);
    for (const env of [
      { PHLASK_COMMIT_AUTHOR_NAME: "Two\nlines" },
      { PHLASK_COMMIT_AUTHOR_NAME: "Map <x@y>" },
      { PHLASK_COMMIT_AUTHOR_EMAIL: "not-an-address" },
      { PHLASK_COMMIT_AUTHOR_EMAIL: "a@b\n.c" },
      { PHLASK_COMMIT_AUTHOR_EMAIL: "<a@b.invalid>" },
    ]) {
      expect(() => readDataSettings(env, projectRoot)).toThrow(SettingsError);
    }
  });
});
