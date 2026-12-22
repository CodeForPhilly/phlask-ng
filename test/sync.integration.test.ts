// Syncing with the upstream (specs/behaviors/sync.md), against local bare
// repositories standing in for the data repository: no network, invented
// records only. Each upstream refuses any push that is not a fast-forward
// (receive.denyNonFastForwards), and every git command the sync runs is
// recorded, so the last test can check that nothing was ever forced.

import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { type AppServer, SYNC_PATH, startAppServer } from "../server/app-server.ts";
import { ensureDataRepo } from "../server/data-repo.ts";
import {
  DataSync,
  type SyncStatus,
  divergedBranch,
  submissionPrefix,
} from "../server/data-sync.ts";
import { SAMPLE_RESOURCES, buildSampleRepo } from "../server/sample-data.ts";
import { readDataSettings } from "../server/settings.ts";
import { serverSyncs } from "../src/lib/writes.ts";
import { projectRoot } from "./support/devServer.ts";

mkdirSync(path.join(projectRoot, ".data/test"), { recursive: true });
const scratch = mkdtempSync(path.join(projectRoot, ".data/test/sync-"));
const dist = path.join(scratch, "dist");
mkdirSync(dist, { recursive: true });
writeFileSync(path.join(dist, "index.html"), "<!doctype html><title>app</title>\n");

/** Every git command any sync in this file ran. */
const gitCalls: string[][] = [];
const running: AppServer[] = [];

afterAll(async () => {
  await Promise.all(running.map((server) => server.stop()));
  // Read-only test folders are made writable again so they can go.
  execFileSync("chmod", ["-R", "u+w", scratch]);
  rmSync(scratch, { recursive: true, force: true });
});

const PREFIX = submissionPrefix("main");

function git(args: string[], cwd?: string): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "A Person",
      GIT_AUTHOR_EMAIL: "person@example.invalid",
      GIT_COMMITTER_NAME: "A Person",
      GIT_COMMITTER_EMAIL: "person@example.invalid",
    },
  }).trim();
}

/** A ref in a bare repository, or `null`. */
function refIn(gitDir: string, ref: string): string | null {
  try {
    return git([`--git-dir=${gitDir}`, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  } catch {
    return null;
  }
}

/** The branches under `prefix` in a bare repository. */
function refsIn(gitDir: string, prefix = "refs/heads/"): string[] {
  const out = git([`--git-dir=${gitDir}`, "for-each-ref", "--format=%(refname)", prefix]);
  return out === "" ? [] : out.split("\n");
}

function isAncestor(gitDir: string, a: string, b: string): boolean {
  try {
    git([`--git-dir=${gitDir}`, "merge-base", "--is-ancestor", a, b]);
    return true;
  } catch {
    return false;
  }
}

let upstreams = 0;

/** A new upstream with the sample data, that takes fast-forwards only. */
async function newUpstream(): Promise<string> {
  upstreams += 1;
  const gitDir = path.join(scratch, `upstream-${upstreams}.git`);
  await buildSampleRepo(gitDir, projectRoot);
  git([`--git-dir=${gitDir}`, "config", "receive.denyNonFastForwards", "true"]);
  return gitDir;
}

/** A person's working clone of the upstream, as on their own computer. */
function personClone(upstream: string): string {
  const dir = mkdtempSync(path.join(scratch, "person-"));
  git(["clone", "--quiet", upstream, dir]);
  return dir;
}

interface Copy {
  server: AppServer;
  sync: DataSync | undefined;
  gitDir: string;
  logs: string[];
  get: (pathname: string) => Promise<{ status: number; body: unknown }>;
  post: (pathname: string, body?: unknown) => Promise<{ status: number; body: unknown }>;
  status: () => Promise<SyncStatus>;
}

let copies = 0;

/** A server with its own volume, cloned from `upstream`, syncing unless told otherwise. */
async function startCopy(
  upstream: string,
  options: { sync?: boolean; intervalMs?: number } = {},
): Promise<Copy> {
  copies += 1;
  const dataDir = path.join(scratch, `copy-${copies}`);
  const settings = readDataSettings(
    {
      PHLASK_DATA_UPSTREAM: upstream,
      PHLASK_DATA_DIR: dataDir,
      ...(options.sync === false ? {} : { PHLASK_DATA_SYNC: "on", PHLASK_DATA_SYNC_INTERVAL: "0" }),
    },
    projectRoot,
  );
  const repo = await ensureDataRepo(settings);
  const logs: string[] = [];
  let sync: DataSync | undefined;
  if (settings.sync !== null) {
    sync = new DataSync({
      gitDir: repo.gitDir,
      branch: repo.ref,
      intervalMs: options.intervalMs ?? settings.sync.intervalMs,
      log: (line) => logs.push(line),
      onGit: (args) => gitCalls.push([...args]),
    });
    await sync.sync();
  }
  const server = await startAppServer({
    distDir: dist,
    gitDir: repo.gitDir,
    branch: repo.ref,
    port: 0,
    sync,
  });
  running.push(server);
  const request = async (pathname: string, init: RequestInit = {}) => {
    const response = await fetch(new URL(pathname, server.url), init);
    const text = await response.text();
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      // Not JSON: kept as text.
    }
    return { status: response.status, body };
  };
  return {
    server,
    sync,
    gitDir: repo.gitDir,
    logs,
    get: (pathname) => request(pathname),
    post: (pathname, body) =>
      request(pathname, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body ?? {}),
      }),
    status: async () => (await request(SYNC_PATH)).body as SyncStatus,
  };
}

let places = 0;

/** Suggests a new invented place; resolves to the submission's id and the place's path. */
async function suggest(copy: Copy): Promise<{ id: string; place: string }> {
  places += 1;
  const id = 1_000_000_000 + places;
  const record = { ...structuredClone(SAMPLE_RESOURCES[0]), id, name: `Invented place ${places}` };
  const response = await fetch(new URL("/api/v0/submissions", copy.server.url), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-phlask-form-age": "5000",
      "idempotency-key": crypto.randomUUID(),
    },
    body: JSON.stringify({ changes: [{ op: "upsert", sheet: "resources", record }] }),
  });
  expect(response.status).toBe(201);
  const body = (await response.json()) as { submission: { id: string } };
  return { id: body.submission.id, place: `water/${id}` };
}

async function openIds(copy: Copy): Promise<string[]> {
  const { body } = await copy.get("/api/v0/submissions");
  return (body as { submissions: { id: string }[] }).submissions.map((s) => s.id);
}

async function hasPlace(copy: Copy, place: string): Promise<boolean> {
  return (await copy.get(`/api/v0/sheets/resources/records/${place}`)).status === 200;
}

describe("sync off", () => {
  test("pushes nothing and fetches nothing, as in v0.1.0", async () => {
    const upstream = await newUpstream();
    const before = refsIn(upstream, "refs/");
    const callsBefore = gitCalls.length;
    const copy = await startCopy(upstream, { sync: false });
    const { id } = await suggest(copy);
    expect((await copy.post(`/api/v0/submissions/${id}/accept`)).status).toBe(200);
    const second = await suggest(copy);
    expect((await copy.post(`/api/v0/submissions/${second.id}/reject`)).status).toBe(200);
    expect(refsIn(upstream, "refs/")).toEqual(before);
    expect(refIn(upstream, "refs/heads/main")).not.toBe(refIn(copy.gitDir, "refs/heads/main"));
    expect(gitCalls.length).toBe(callsBefore);
    expect((await copy.get(SYNC_PATH)).body).toEqual({ sync: "off" });
  });
});

test("the review screens can tell whether the server syncs", async () => {
  const upstream = await newUpstream();
  const on = await startCopy(upstream);
  const off = await startCopy(upstream, { sync: false });
  expect(await serverSyncs(undefined, on.server.url)).toBe(true);
  expect(await serverSyncs(undefined, off.server.url)).toBe(false);
  // Nothing there, or not the server: off.
  expect(await serverSyncs(undefined, "http://127.0.0.1:9")).toBe(false);
});

describe("sync on: every write is pushed at once", () => {
  test("a suggestion's branch is pushed, and the visitor did not wait for it", async () => {
    const upstream = await newUpstream();
    const copy = await startCopy(upstream);
    expect(await copy.status()).toMatchObject({ sync: "on", state: "ok", pending: 0 });
    const { id } = await suggest(copy);
    await copy.sync?.settled();
    expect(refIn(upstream, `${PREFIX}${id}`)).toBe(refIn(copy.gitDir, `${PREFIX}${id}`));
    expect(refIn(upstream, `${PREFIX}${id}`)).not.toBeNull();
    const status = await copy.status();
    expect(status).toMatchObject({ state: "ok", pending: 0, problem: null, diverged: [] });
    expect(status.lastPushAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/u);
    expect(status.lastFetchAt).not.toBeNull();
    // The data branch does not move for a suggestion.
    expect(refIn(upstream, "refs/heads/main")).toBe(refIn(copy.gitDir, "refs/heads/main"));
  });

  test("an accept pushes the data branch; the suggestion's branch stays, read as accepted on both sides", async () => {
    const upstream = await newUpstream();
    const copy = await startCopy(upstream);
    const { id, place } = await suggest(copy);
    await copy.sync?.settled();
    const head = refIn(upstream, `${PREFIX}${id}`);
    expect((await copy.post(`/api/v0/submissions/${id}/accept`)).status).toBe(200);
    await copy.sync?.settled();
    const main = refIn(copy.gitDir, "refs/heads/main");
    expect(refIn(upstream, "refs/heads/main")).toBe(main);
    // gitsheets-api keeps the branch after an accept; so does the upstream.
    expect(refIn(copy.gitDir, `${PREFIX}${id}`)).toBe(head);
    expect(refIn(upstream, `${PREFIX}${id}`)).toBe(head);
    expect(isAncestor(upstream, head ?? "", main ?? "")).toBe(true);
    expect(await openIds(copy)).not.toContain(id);
    // A new volume sees the same: accepted, and on the map.
    const fresh = await startCopy(upstream);
    expect(await openIds(fresh)).not.toContain(id);
    expect(await hasPlace(fresh, place)).toBe(true);
    expect(await fresh.status()).toMatchObject({ state: "ok", pending: 0 });
  });

  test("a reject deletes the suggestion's branch on the upstream too", async () => {
    const upstream = await newUpstream();
    const copy = await startCopy(upstream);
    const { id } = await suggest(copy);
    await copy.sync?.settled();
    expect(refIn(upstream, `${PREFIX}${id}`)).not.toBeNull();
    expect((await copy.post(`/api/v0/submissions/${id}/reject`)).status).toBe(200);
    await copy.sync?.settled();
    expect(refIn(copy.gitDir, `${PREFIX}${id}`)).toBeNull();
    expect(refIn(upstream, `${PREFIX}${id}`)).toBeNull();
    expect(await copy.status()).toMatchObject({ state: "ok", pending: 0 });
  });
});

describe("sync on: the server follows the upstream", () => {
  test("a merge in the data repository accepts the suggestion, and the map follows", async () => {
    const upstream = await newUpstream();
    const copy = await startCopy(upstream);
    const { id, place } = await suggest(copy);
    await copy.sync?.settled();
    expect(await openIds(copy)).toContain(id);
    expect(await hasPlace(copy, place)).toBe(false);

    // A person merges the branch with a merge commit, as GitHub's "Create a merge commit" does.
    const person = personClone(upstream);
    const branch = `${PREFIX.slice("refs/heads/".length)}${id}`;
    git(["merge", "--quiet", "--no-ff", "-m", "Merge a suggestion", `origin/${branch}`], person);
    git(["push", "--quiet", "origin", "main"], person);

    await copy.sync?.sync();
    expect(refIn(copy.gitDir, "refs/heads/main")).toBe(refIn(upstream, "refs/heads/main"));
    expect(await openIds(copy)).not.toContain(id);
    expect(await hasPlace(copy, place)).toBe(true);
    expect(copy.logs.join("\n")).toContain("main fast-forwarded");

    // Then the branch is deleted there ("Delete branch"): the server's copy goes too.
    git(["push", "--quiet", "origin", `:${branch}`], person);
    await copy.sync?.sync();
    expect(refIn(copy.gitDir, `${PREFIX}${id}`)).toBeNull();
    expect(await hasPlace(copy, place)).toBe(true);
    expect(await copy.status()).toMatchObject({ state: "ok", pending: 0 });
  });

  test("deleting a suggestion's branch in the data repository rejects it", async () => {
    const upstream = await newUpstream();
    const copy = await startCopy(upstream);
    const { id, place } = await suggest(copy);
    await copy.sync?.settled();
    const person = personClone(upstream);
    git(["push", "--quiet", "origin", `:${PREFIX}${id}`], person);
    await copy.sync?.sync();
    expect(await openIds(copy)).not.toContain(id);
    expect(refIn(copy.gitDir, `${PREFIX}${id}`)).toBeNull();
    expect(await hasPlace(copy, place)).toBe(false);
  });

  test("a suggestion branch made on the upstream appears in the review list", async () => {
    const upstream = await newUpstream();
    const copy = await startCopy(upstream);
    // Another copy of the server, with its own volume, takes a suggestion and pushes it.
    const other = await startCopy(upstream);
    const { id } = await suggest(other);
    await other.sync?.settled();
    expect(await openIds(copy)).not.toContain(id);
    await copy.sync?.sync();
    expect(await openIds(copy)).toContain(id);
    expect(copy.logs.join("\n")).toContain(`suggestion ${id} copied in`);
    expect(await copy.status()).toMatchObject({ state: "ok", pending: 0 });
  });

  test("commits a person adds to a suggestion's branch show in the review", async () => {
    const upstream = await newUpstream();
    const copy = await startCopy(upstream);
    const { id } = await suggest(copy);
    await copy.sync?.settled();
    const person = personClone(upstream);
    const branch = `${PREFIX.slice("refs/heads/".length)}${id}`;
    git(["checkout", "--quiet", branch], person);
    writeFileSync(path.join(person, "NOTES.txt"), "an invented note\n");
    git(["add", "NOTES.txt"], person);
    git(["commit", "--quiet", "-m", "A note"], person);
    git(["push", "--quiet", "origin", branch], person);
    await copy.sync?.sync();
    expect(refIn(copy.gitDir, `${PREFIX}${id}`)).toBe(refIn(upstream, `${PREFIX}${id}`));
    const { body } = await copy.get(`/api/v0/submissions/${id}`);
    expect((body as { commits: number }).commits).toBe(2);
  });

  test("on its timer, without being asked", async () => {
    const upstream = await newUpstream();
    const copy = await startCopy(upstream, { intervalMs: 100 });
    const other = await startCopy(upstream);
    const { id } = await suggest(other);
    await other.sync?.settled();
    const deadline = Date.now() + 10_000;
    // oxlint-disable-next-line no-await-in-loop -- polling for the timer
    while (!(await openIds(copy)).includes(id) && Date.now() < deadline) {
      // oxlint-disable-next-line no-await-in-loop -- polling for the timer
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(await openIds(copy)).toContain(id);
  });

  test("a new volume starts with the upstream's open suggestions", async () => {
    const upstream = await newUpstream();
    const first = await startCopy(upstream);
    const kept = await suggest(first);
    const rejected = await suggest(first);
    await first.sync?.settled();
    await first.post(`/api/v0/submissions/${rejected.id}/reject`);
    await first.sync?.settled();
    await first.server.stop();
    // The volume is lost; a new one is cloned.
    rmSync(path.dirname(first.gitDir), { recursive: true, force: true });
    const second = await startCopy(upstream);
    expect(await openIds(second)).toEqual([kept.id]);
    expect(await second.status()).toMatchObject({ state: "ok", pending: 0 });
  });
});

describe("sync on: failures are visible and lose nothing", () => {
  test("an upstream that cannot be reached: the request succeeds, the push waits, a later write retries it", async () => {
    const upstream = await newUpstream();
    const copy = await startCopy(upstream);
    const away = `${upstream}.away`;
    renameSync(upstream, away);
    const { id } = await suggest(copy);
    await copy.sync?.settled();
    expect(await openIds(copy)).toContain(id);
    expect(await copy.status()).toMatchObject({
      state: "pending",
      pending: 1,
      problem: "the upstream cannot be reached",
    });
    expect(copy.logs.join("\n")).toMatch(/could not push .*the upstream cannot be reached/u);
    expect((await copy.status()).lastErrorAt).not.toBeNull();

    renameSync(away, upstream);
    const second = await suggest(copy);
    await copy.sync?.settled();
    for (const each of [id, second.id]) {
      expect(refIn(upstream, `${PREFIX}${each}`)).toBe(refIn(copy.gitDir, `${PREFIX}${each}`));
    }
    expect(await copy.status()).toMatchObject({ state: "ok", pending: 0, problem: null });
  });

  test("an upstream the key cannot write to: says so, and the next fetch retries", async () => {
    const upstream = await newUpstream();
    const copy = await startCopy(upstream);
    // Read-only, as a deploy key without write access is: fetches work, pushes do not.
    const walk = (dir: string, mode: (current: number) => number) => {
      for (const name of readdirSync(dir)) {
        const file = path.join(dir, name);
        if (statSync(file).isDirectory()) {
          walk(file, mode);
        }
        chmodSync(file, mode(statSync(file).mode));
      }
      chmodSync(dir, mode(statSync(dir).mode));
    };
    walk(upstream, (m) => m & ~0o222);
    try {
      const { id } = await suggest(copy);
      await copy.sync?.settled();
      expect(await copy.status()).toMatchObject({
        state: "pending",
        pending: 1,
        problem: "the key cannot write",
      });
      // A fetch still works; the push is retried with it and fails again.
      await copy.sync?.sync();
      expect(await copy.status()).toMatchObject({ pending: 1, problem: "the key cannot write" });
      expect(refIn(upstream, `${PREFIX}${id}`)).toBeNull();

      walk(upstream, (m) => m | 0o200);
      await copy.sync?.sync();
      expect(refIn(upstream, `${PREFIX}${id}`)).toBe(refIn(copy.gitDir, `${PREFIX}${id}`));
      expect(await copy.status()).toMatchObject({ state: "ok", pending: 0, problem: null });
    } finally {
      walk(upstream, (m) => m | 0o200);
    }
  });

  test("a diverged data branch: not pushed or moved, the server keeps serving, a side branch carries its accepts", async () => {
    const upstream = await newUpstream();
    const copy = await startCopy(upstream);
    const { id, place } = await suggest(copy);
    await copy.sync?.settled();

    // The accept happens while the upstream cannot be reached ...
    const away = `${upstream}.away`;
    renameSync(upstream, away);
    expect((await copy.post(`/api/v0/submissions/${id}/accept`)).status).toBe(200);
    await copy.sync?.settled();
    renameSync(away, upstream);
    // ... and meanwhile a person changes main there.
    const person = personClone(upstream);
    writeFileSync(path.join(person, "NOTES.txt"), "an invented note\n");
    git(["add", "NOTES.txt"], person);
    git(["commit", "--quiet", "-m", "A note on main"], person);
    git(["push", "--quiet", "origin", "main"], person);
    const theirs = refIn(upstream, "refs/heads/main");

    await copy.sync?.sync();
    const ours = refIn(copy.gitDir, "refs/heads/main");
    expect(refIn(upstream, "refs/heads/main")).toBe(theirs);
    expect(ours).not.toBe(theirs);
    expect(refIn(upstream, divergedBranch("main"))).toBe(ours);
    const status = await copy.status();
    expect(status).toMatchObject({ state: "diverged", diverged: ["main"] });
    expect(status.pending).toBeGreaterThan(0);
    expect(copy.logs.join("\n")).toContain("main has diverged from the upstream");
    // Still serving its own main, accept included, and still taking suggestions.
    expect(await hasPlace(copy, place)).toBe(true);
    const later = await suggest(copy);
    await copy.sync?.settled();
    expect(refIn(upstream, `${PREFIX}${later.id}`)).not.toBeNull();

    // A person merges the side branch into main; the server fast-forwards and tidies up.
    git(["fetch", "--quiet", "origin"], person);
    git(
      [
        "merge",
        "--quiet",
        "--no-ff",
        "-m",
        "Merge the server's accepts",
        "origin/phlask-ng/diverged/main",
      ],
      person,
    );
    git(["push", "--quiet", "origin", "main"], person);
    await copy.sync?.sync();
    expect(refIn(copy.gitDir, "refs/heads/main")).toBe(refIn(upstream, "refs/heads/main"));
    expect(refIn(upstream, divergedBranch("main"))).toBeNull();
    expect(await copy.status()).toMatchObject({ state: "ok", pending: 0, diverged: [] });
    expect(await openIds(copy)).not.toContain(id);
    expect(await hasPlace(copy, place)).toBe(true);
  });

  test("an accept made right after a merge upstream lands on top of it, not beside it", async () => {
    const upstream = await newUpstream();
    const copy = await startCopy(upstream);
    const first = await suggest(copy);
    const second = await suggest(copy);
    await copy.sync?.settled();
    const person = personClone(upstream);
    git(
      ["merge", "--quiet", "--no-ff", "-m", "Merge", `origin/${PREFIX.slice(11)}${first.id}`],
      person,
    );
    git(["push", "--quiet", "origin", "main"], person);
    // No fetch in between: the accept fetches first.
    expect((await copy.post(`/api/v0/submissions/${second.id}/accept`)).status).toBe(200);
    await copy.sync?.settled();
    expect(refIn(upstream, "refs/heads/main")).toBe(refIn(copy.gitDir, "refs/heads/main"));
    expect(await copy.status()).toMatchObject({ state: "ok", diverged: [] });
    expect(await hasPlace(copy, first.place)).toBe(true);
    expect(await hasPlace(copy, second.place)).toBe(true);
  });
});

test("data:pull refuses to move the clone under a syncing server", () => {
  let failure: { status?: number; stderr?: string } = {};
  try {
    execFileSync("bun", ["scripts/data.ts", "pull"], {
      cwd: projectRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        PHLASK_DATA_UPSTREAM: path.join(scratch, "nowhere.git"),
        PHLASK_DATA_DIR: path.join(scratch, "pull"),
        PHLASK_DATA_SYNC: "on",
      },
    });
  } catch (error) {
    failure = error as typeof failure;
  }
  expect(failure.status).toBe(1);
  expect(failure.stderr).toContain("PHLASK_DATA_SYNC is on");
});

test("nothing was ever forced", () => {
  const pushes = gitCalls.filter((args) => args[0] === "push");
  expect(pushes.length).toBeGreaterThan(10);
  for (const args of pushes) {
    expect(args).not.toContain("--force");
    expect(args).not.toContain("-f");
    expect(args.some((arg) => arg.startsWith("--force-if-includes"))).toBe(false);
    const refspecs = args.slice(args.indexOf("--") + 2);
    expect(refspecs.length).toBe(1);
    // No forcing refspec; the only lease is on a delete.
    expect(refspecs.some((spec) => spec.startsWith("+"))).toBe(false);
    if (args.some((arg) => arg.startsWith("--force-with-lease="))) {
      expect(refspecs.every((spec) => spec.startsWith(":"))).toBe(true);
    }
  }
  // Deletes only ever name submission branches and the server's own side branch.
  for (const args of pushes) {
    const spec = args.at(-1) ?? "";
    if (spec.startsWith(":")) {
      expect(spec.startsWith(`:${PREFIX}`) || spec === `:${divergedBranch("main")}`).toBe(true);
    }
  }
});
