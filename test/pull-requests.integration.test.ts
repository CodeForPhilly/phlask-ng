// A pull request for each suggestion (specs/behaviors/pull-requests.md),
// against a fake GitHub API on 127.0.0.1 (test/support/fakeGithub.ts) and
// local bare repositories standing in for the data repository. No network,
// no real token, invented records only. The token is made afresh each run
// and checked, at the end, to appear nowhere but in the Authorization header.

import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type AppServer, SYNC_PATH, startAppServer } from "../server/app-server.ts";
import { ensureDataRepo } from "../server/data-repo.ts";
import { APP_TOKEN_PERMISSIONS, GithubAppTokens } from "../server/github-app.ts";
import { DataSync, type SyncStatus, submissionPrefix } from "../server/data-sync.ts";
import {
  MAX_CALLS_PER_PASS,
  PullRequests,
  REJECT_COMMENT,
  REVIEW_LINE,
  SUMMARY_LINE,
  readTokenFile,
  redactToken,
} from "../server/pull-requests.ts";
import { SAMPLE_RESOURCES, buildSampleRepo } from "../server/sample-data.ts";
import { readDataSettings } from "../server/settings.ts";
import { FakeGithub } from "./support/fakeGithub.ts";
import { projectRoot } from "./support/devServer.ts";

mkdirSync(path.join(projectRoot, ".data/test"), { recursive: true });
const scratch = mkdtempSync(path.join(projectRoot, ".data/test/pull-requests-"));
const dist = path.join(scratch, "dist");
mkdirSync(dist, { recursive: true });
writeFileSync(path.join(dist, "index.html"), "<!doctype html><title>app</title>\n");

const REPO = "invented-org/invented-data";
const REVIEW_BASE = "https://phlask.example.org";
/** Made for this run; nothing like it is in the repository. */
const TOKEN = `test-token-${crypto.randomUUID()}`;
const tokenFile = path.join(scratch, "token");
writeFileSync(tokenFile, `${TOKEN}\n`, { mode: 0o600 });

const PREFIX = submissionPrefix("main");
const BRANCH = PREFIX.slice("refs/heads/".length);

/** Everything any copy logged, every /syncz answer, every fake's calls: searched for the token at the end. */
const allLogs: string[] = [];
const allStatuses: string[] = [];
const fakes: FakeGithub[] = [];
const gitCalls: string[][] = [];
const running: AppServer[] = [];

afterAll(async () => {
  await Promise.all(running.map((server) => server.stop()));
  for (const fake of fakes) {
    fake.stop();
  }
  rmSync(scratch, { recursive: true, force: true });
});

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

function refIn(gitDir: string, ref: string): string | null {
  try {
    return git([`--git-dir=${gitDir}`, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  } catch {
    return null;
  }
}

let upstreams = 0;

async function newUpstream(): Promise<string> {
  upstreams += 1;
  const gitDir = path.join(scratch, `upstream-${upstreams}.git`);
  await buildSampleRepo(gitDir, projectRoot);
  git([`--git-dir=${gitDir}`, "config", "receive.denyNonFastForwards", "true"]);
  return gitDir;
}

function personClone(upstream: string): string {
  const dir = mkdtempSync(path.join(scratch, "person-"));
  git(["clone", "--quiet", upstream, dir]);
  return dir;
}

/** A fake GitHub whose heads are the upstream's branches. */
function newFake(upstream: string): FakeGithub {
  const fake = new FakeGithub(REPO, (branch) => refIn(upstream, `refs/heads/${branch}`)).start();
  fakes.push(fake);
  return fake;
}

/** A clock the tests move by hand. */
function newClock(): { now: () => number; advance: (ms: number) => void } {
  let at = Date.UTC(2026, 11, 23, 15, 0, 0);
  return { now: () => at, advance: (ms) => (at += ms) };
}

interface Copy {
  server: AppServer;
  sync: DataSync;
  gitDir: string;
  logs: string[];
  get: (pathname: string) => Promise<{ status: number; body: unknown }>;
  post: (pathname: string, body?: unknown) => Promise<{ status: number; body: unknown }>;
  status: () => Promise<SyncStatus>;
}

let copies = 0;

/** A syncing server with its own volume, with pull requests on unless told otherwise. */
async function startCopy(
  upstream: string,
  fake: FakeGithub,
  options: {
    pullRequests?: boolean;
    now?: () => number;
    dataDir?: string;
    token?: () => Promise<string>;
    credential?: "token-file" | "github-app";
  } = {},
): Promise<Copy> {
  copies += 1;
  const dataDir = options.dataDir ?? path.join(scratch, `copy-${copies}`);
  const settings = readDataSettings(
    {
      PHLASK_DATA_UPSTREAM: upstream,
      PHLASK_DATA_DIR: dataDir,
      PHLASK_DATA_SYNC: "on",
      PHLASK_DATA_SYNC_INTERVAL: "0",
    },
    projectRoot,
  );
  const repo = await ensureDataRepo(settings);
  const logs: string[] = [];
  const log = (line: string) => {
    logs.push(line);
    allLogs.push(line);
  };
  const pullRequests =
    options.pullRequests === false
      ? undefined
      : new PullRequests({
          repo: REPO,
          branch: repo.ref,
          apiUrl: fake.url,
          token: options.token ?? (() => readTokenFile(tokenFile)),
          credential: options.credential,
          reviewBaseUrl: REVIEW_BASE,
          now: options.now,
          log,
          timeoutMs: 2_000,
        });
  const sync = new DataSync({
    gitDir: repo.gitDir,
    branch: repo.ref,
    intervalMs: 0,
    log,
    onGit: (args) => gitCalls.push([...args]),
    pullRequests,
  });
  await sync.sync();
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
    if (pathname === SYNC_PATH) {
      allStatuses.push(text);
    }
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

/** Suggests a new invented place; the request must answer 201 whatever GitHub does. */
async function suggest(copy: Copy, message?: string): Promise<string> {
  places += 1;
  const id = 2_000_000_000 + places;
  const record = { ...structuredClone(SAMPLE_RESOURCES[0]), id, name: `Invented place ${places}` };
  const response = await fetch(new URL("/api/v0/submissions", copy.server.url), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-phlask-form-age": "5000",
      "idempotency-key": crypto.randomUUID(),
    },
    body: JSON.stringify({
      changes: [{ op: "upsert", sheet: "resources", record }],
      ...(message === undefined ? {} : { message }),
    }),
  });
  expect(response.status).toBe(201);
  const body = (await response.json()) as { submission: { id: string } };
  return body.submission.id;
}

async function openIds(copy: Copy): Promise<string[]> {
  const { body } = await copy.get("/api/v0/submissions");
  return (body as { submissions: { id: string }[] }).submissions.map((s) => s.id);
}

const posts = (fake: FakeGithub) => fake.callsOf("POST", "/pulls").length;

describe("pull requests off", () => {
  test("makes no call to GitHub, and /syncz says off", async () => {
    const upstream = await newUpstream();
    const fake = newFake(upstream);
    const copy = await startCopy(upstream, fake, { pullRequests: false });
    const id = await suggest(copy);
    await copy.sync.settled();
    await copy.sync.sync();
    expect(refIn(upstream, `${PREFIX}${id}`)).not.toBeNull();
    expect(fake.calls).toEqual([]);
    expect(await copy.status()).toMatchObject({
      sync: "on",
      pullRequests: "off",
      pullRequestsPending: 0,
      pullRequestProblem: null,
      lastPullRequestAt: null,
    });
    const { body } = await copy.get(`/api/v0/submissions/${id}`);
    expect(body as object).not.toHaveProperty("pullRequest");
  });
});

describe("pull requests on: one for each suggestion", () => {
  test("opens exactly one per suggestion, titled with what it suggests, with the specified body", async () => {
    const upstream = await newUpstream();
    const fake = newFake(upstream);
    const copy = await startCopy(upstream, fake);
    const plain = await suggest(copy);
    const named = await suggest(copy, "Suggest a new water fountain: @someone's #3 <b>tap</b>");
    await copy.sync.settled();

    expect(fake.pulls.length).toBe(2);
    const details = await Promise.all(
      [plain, named].map(async (id) => (await copy.get(`/api/v0/submissions/${id}`)).body),
    );
    for (const [index, id] of [plain, named].entries()) {
      const [pr, ...more] = fake.pullsFor(`${BRANCH}${id}`);
      expect(more).toEqual([]);
      expect(pr?.base.ref).toBe("main");
      expect(pr?.head.sha).toBe(refIn(copy.gitDir, `${PREFIX}${id}`) ?? "");
      expect(pr?.maintainer_can_modify).toBe(false);
      const detail = details[index] as {
        subject: string;
        pullRequest: unknown;
        changes: { path: string; after: { name: string } }[];
      };
      const name = detail.changes[0]?.after.name ?? "";
      // From the record, not the subject the browser wrote.
      expect(pr?.title).toBe(`Suggest a new water source: ${name}`);
      expect(pr?.body).toBe(
        [
          `A suggestion sent through the map and taken by the phlask-ng server, submission \`${id}\`.`,
          "",
          SUMMARY_LINE,
          "",
          "```text",
          `A new water source at ${detail.changes[0]?.path ?? ""}`,
          "Type: Water source",
          `Name: ${name}`,
          "Address: 100 Example St, Philadelphia, PA 19102",
          "```",
          "",
          `Review it on the map: ${REVIEW_BASE}/review/${id}`,
          "",
          REVIEW_LINE,
          "",
          "Squash and rebase merges do not accept it: the suggestion stays open.",
        ].join("\n"),
      );
      // The review screens read it from the data API's own field.
      expect(detail.pullRequest).toEqual({ number: pr?.number, url: pr?.html_url, state: "open" });
    }
    // A subject the browser wrote, mentions and markup and all, is not used when the record can be read.
    const namedTitle = fake.pullsFor(`${BRANCH}${named}`)[0]?.title ?? "";
    expect(namedTitle).toStartWith("Suggest a new water source: Invented place");
    expect(namedTitle).not.toMatch(/[@#<>]|someone/u);
    // The token is the bearer on every call, and the API's version is named.
    for (const call of fake.calls) {
      expect(call.authorization).toBe(`Bearer ${TOKEN}`);
      expect(call.rest).toContain("x-github-api-version: 2022-11-28");
    }
    expect(await copy.status()).toMatchObject({
      pullRequests: "on",
      pullRequestsPending: 0,
      pullRequestProblem: null,
    });
    expect((await copy.status()).lastPullRequestAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/u);
    const list = (await copy.get("/api/v0/submissions")).body as {
      submissions: { pullRequest: { state: string } | null }[];
    };
    expect(list.submissions.map((s) => s.pullRequest?.state)).toEqual(["open", "open"]);

    // Another pass opens none, and never calls the merge API.
    const before = posts(fake);
    await copy.sync.sync();
    await copy.sync.sync();
    expect(posts(fake)).toBe(before);
    expect(fake.calls.some((call) => call.path.endsWith("/merge"))).toBe(false);
    expect(fake.calls.length).toBeLessThanOrEqual(MAX_CALLS_PER_PASS * 10);
  });

  test("a new volume opens none when one exists, and one when it is missing", async () => {
    const upstream = await newUpstream();
    const fake = newFake(upstream);
    const first = await startCopy(upstream, fake);
    const kept = await suggest(first);
    const lost = await suggest(first);
    await first.sync.settled();
    expect(fake.pulls.length).toBe(2);
    await first.server.stop();
    rmSync(path.dirname(first.gitDir), { recursive: true, force: true });

    const opened = posts(fake);
    const second = await startCopy(upstream, fake);
    expect(posts(fake)).toBe(opened);
    expect(await second.status()).toMatchObject({
      pullRequestsPending: 0,
      pullRequestProblem: null,
    });
    const { body } = await second.get(`/api/v0/submissions/${kept}`);
    expect((body as { pullRequest: { number: number } }).pullRequest.number).toBe(
      fake.pullsFor(`${BRANCH}${kept}`)[0]?.number ?? -1,
    );

    // One pull request is gone from GitHub (as if it never landed): the next volume opens it again.
    fake.pulls.splice(
      fake.pulls.findIndex((p) => p.head.ref === `${BRANCH}${lost}`),
      1,
    );
    await second.server.stop();
    rmSync(path.dirname(second.gitDir), { recursive: true, force: true });
    const third = await startCopy(upstream, fake);
    expect(posts(fake)).toBe(opened + 1);
    expect(fake.pullsFor(`${BRANCH}${lost}`).length).toBe(1);
    expect(fake.pullsFor(`${BRANCH}${kept}`).length).toBe(1);
    expect(await third.status()).toMatchObject({ pullRequestsPending: 0 });
  });

  test("an open that landed but answered 422 is read back, not opened twice", async () => {
    const upstream = await newUpstream();
    const fake = newFake(upstream);
    fake.createThen422 = true;
    const copy = await startCopy(upstream, fake);
    const id = await suggest(copy);
    await copy.sync.settled();
    expect(fake.pullsFor(`${BRANCH}${id}`).length).toBe(1);
    expect(await copy.status()).toMatchObject({ pullRequestsPending: 0, pullRequestProblem: null });
    fake.createThen422 = false;

    // A 422 with nothing to read back is about that suggestion only, and shown.
    fake.refuseCreate = true;
    const refused = await suggest(copy);
    await copy.sync.settled();
    expect(fake.pullsFor(`${BRANCH}${refused}`)).toEqual([]);
    expect(await copy.status()).toMatchObject({
      pullRequestsPending: 1,
      pullRequestProblem: "GitHub refused the pull request",
    });
    fake.refuseCreate = false;
    await copy.sync.sync();
    expect(fake.pullsFor(`${BRANCH}${refused}`).length).toBe(1);
    expect(await copy.status()).toMatchObject({ pullRequestsPending: 0, pullRequestProblem: null });
  });

  test("a token that cannot read the branches: its own phrase, the pass stopped, healed once it can", async () => {
    const upstream = await newUpstream();
    const fake = newFake(upstream);
    const copy = await startCopy(upstream, fake);
    // GitHub's answer on 2026-12-23 to a token without Contents: read.
    fake.refsUnreadable = true;
    const first = await suggest(copy);
    const second = await suggest(copy);
    await copy.sync.settled();
    const before = fake.calls.length;
    await copy.sync.sync();
    const pass = fake.calls.slice(before);
    // One open refused, then no more calls: not a read-back by head, not the second open.
    expect(pass.filter((c) => c.method === "POST").length).toBe(1);
    expect(pass.at(-1)).toMatchObject({ method: "POST", path: `/repos/${REPO}/pulls` });
    expect(fake.pulls).toEqual([]);
    expect(refIn(upstream, `${PREFIX}${first}`)).not.toBeNull();
    expect(await copy.status()).toMatchObject({
      state: "ok",
      pullRequestsPending: 2,
      pullRequestProblem: "the token cannot read the branches (grant it Contents: read)",
    });
    expect(
      copy.logs.some((line) => line.includes("422 Validation Failed (not all refs are readable)")),
    ).toBe(true);
    // Contents: read granted: the next pass opens both.
    fake.refsUnreadable = false;
    await copy.sync.sync();
    expect(fake.pullsFor(`${BRANCH}${first}`).length).toBe(1);
    expect(fake.pullsFor(`${BRANCH}${second}`).length).toBe(1);
    expect(await copy.status()).toMatchObject({ pullRequestsPending: 0, pullRequestProblem: null });
  });
});

/** Sends one change as a suggestion, as the map's form does; the request must answer 201. */
async function suggestChange(copy: Copy, change: Record<string, unknown>): Promise<string> {
  const response = await fetch(new URL("/api/v0/submissions", copy.server.url), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-phlask-form-age": "5000",
      "idempotency-key": crypto.randomUUID(),
    },
    body: JSON.stringify({ changes: [{ sheet: "resources", ...change }] }),
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as { submission: { id: string } }).submission.id;
}

/** A new invented place from the first sample, with `fields` set and `drop` taken out. */
function newPlace(fields: Record<string, unknown>, drop: string[] = []): Record<string, unknown> {
  places += 1;
  const record: Record<string, unknown> = {
    ...structuredClone(SAMPLE_RESOURCES[0]),
    id: 2_000_000_000 + places,
    ...fields,
  };
  for (const key of drop) {
    delete record[key];
  }
  return record;
}

/** The pull request opened for a suggestion; fails the test when there is not exactly one. */
function pullOf(fake: FakeGithub, id: string) {
  const found = fake.pullsFor(`${BRANCH}${id}`);
  expect(found.length).toBe(1);
  return found[0] as (typeof found)[number];
}

/** A body's text outside its fenced code block. */
const outsideCode = (body: string) => body.replaceAll(/(`{3,})text\n[\s\S]*?\n\1/gu, "");

describe("pull requests on: what a pull request says", () => {
  test("opened by the start pass, before the data API is mounted, it still says what is suggested", async () => {
    // v0.4.1 titled these `Submission <id>`: the start pass had nothing to read with.
    const upstream = await newUpstream();
    const fake = newFake(upstream);
    const before = await startCopy(upstream, fake, { pullRequests: false });
    const id = await suggestChange(before, {
      op: "upsert",
      record: newPlace({ resourceType: "BATHROOM", name: "Invented Hall restroom" }),
    });
    await before.sync.settled();
    await before.server.stop();
    expect(fake.pulls).toEqual([]);

    // A new volume, pull requests on: its first pass runs inside startCopy, before startAppServer.
    const after = await startCopy(upstream, fake);
    const pr = pullOf(fake, id);
    expect(pr.title).toBe("Suggest a new bathroom: Invented Hall restroom");
    expect(pr.body).toContain("Name: Invented Hall restroom");
    expect(fake.pulls.some((p) => p.title.startsWith("Submission "))).toBe(false);
    expect(await after.status()).toMatchObject({
      pullRequestsPending: 0,
      pullRequestProblem: null,
    });
  });

  test("opened a day late, after a restart on the same volume: the same title and body as one opened at once", async () => {
    // As on the sandbox: the suggestion waited while pull requests could not be
    // opened, and got its pull request on a later pass, after a restart.
    const edit = {
      op: "patch",
      path: "water/101",
      patch: {
        name: "Example Square bottle filler, east gate",
        lastModified: "2026-12-24T10:00:00",
      },
    };
    const upstream = await newUpstream();
    const fake = newFake(upstream);
    const dataDir = path.join(scratch, `late-${crypto.randomUUID()}`);
    const waiting = await startCopy(upstream, fake, {
      dataDir,
      token: () => Promise.reject(new Error("no token yet")),
    });
    const late = await suggestChange(waiting, edit);
    await waiting.sync.settled();
    expect(fake.pulls).toEqual([]);
    await waiting.server.stop();
    // A new process on the same volume: nothing in memory from the submit.
    await startCopy(upstream, fake, { dataDir });
    const opened = pullOf(fake, late);

    const otherUpstream = await newUpstream();
    const otherFake = newFake(otherUpstream);
    const atOnce = await startCopy(otherUpstream, otherFake);
    const prompt = await suggestChange(atOnce, edit);
    await atOnce.sync.settled();
    const direct = pullOf(otherFake, prompt);

    expect(opened.title).toBe(
      "Suggest an edit to Example Square bottle filler, east gate (water/101)",
    );
    expect(opened.title).toBe(direct.title);
    expect(opened.body.replaceAll(late, "<id>")).toBe(direct.body.replaceAll(prompt, "<id>"));
  });

  test("an edit: the place's name and path, and only the fields that differ, before and after", async () => {
    const upstream = await newUpstream();
    const fake = newFake(upstream);
    const copy = await startCopy(upstream, fake);
    const id = await suggestChange(copy, {
      op: "patch",
      path: "water/101",
      patch: {
        name: "Example Square bottle filler, east gate",
        entryType: "RESTRICTED",
        lastModified: "2026-12-24T10:00:00",
      },
    });
    await copy.sync.settled();
    const pr = pullOf(fake, id);
    expect(pr.title).toBe("Suggest an edit to Example Square bottle filler, east gate (water/101)");
    expect(pr.body).toContain(
      [
        "```text",
        "A change to water/101",
        "Name: Example Square bottle filler -> Example Square bottle filler, east gate",
        "Who can use it: Open to everyone -> Some limits on who can use it",
        "```",
      ].join("\n"),
    );
    // What the app sets is left out; the review link and the instructions stay.
    expect(pr.body).not.toContain("Last modified");
    expect(pr.body).toContain(`Review it on the map: ${REVIEW_BASE}/review/${id}`);
    expect(pr.body).toContain(REVIEW_LINE);
  });

  test("no name: the address; neither name nor address: the type and path", async () => {
    const upstream = await newUpstream();
    const fake = newFake(upstream);
    const copy = await startCopy(upstream, fake);
    const withAddress = await suggestChange(copy, {
      op: "upsert",
      record: newPlace({ address: "1 Nameless Way" }, ["name"]),
    });
    const bare = newPlace({}, ["name", "address", "zipCode"]);
    const withNothing = await suggestChange(copy, { op: "upsert", record: bare });
    // The second sample has no name: an edit to it is named by its address.
    const editNoName = await suggestChange(copy, {
      op: "patch",
      path: "water/102",
      patch: { status: "NONOPERATIONAL", lastModified: "2026-12-24T10:00:00" },
    });
    await copy.sync.settled();
    expect(pullOf(fake, withAddress).title).toBe("Suggest a new water source at 1 Nameless Way");
    expect(pullOf(fake, withNothing).title).toBe(
      `Suggest a new water source (water/${String(bare.id)})`,
    );
    expect(pullOf(fake, withNothing).body).toContain("Name: none\nAddress: Philadelphia, PA");
    expect(pullOf(fake, editNoName).title).toBe("Suggest an edit to 200 Sample Ave (water/102)");
    expect(pullOf(fake, editNoName).body).toContain(
      "Is it working?: Open -> Closed or not working",
    );
  });

  test("a hostile name: one inert line in the title, code in the body, nothing about the sender", async () => {
    const upstream = await newUpstream();
    const fake = newFake(upstream);
    const copy = await startCopy(upstream, fake);
    const name = `**Bold** [link](https://evil.example) @someone #12 <img src=x>\nSecond line ${"z".repeat(500)}`;
    const id = await suggestChange(copy, { op: "upsert", record: newPlace({ name }) });
    await copy.sync.settled();
    const pr = pullOf(fake, id);
    expect(pr.title).toStartWith("Suggest a new water source: **Bold** [link](https:");
    expect(pr.title).not.toMatch(/[@#<>\n\r]|:\/\//u);
    expect([...pr.title].length).toBeLessThanOrEqual(100);
    const outside = outsideCode(pr.body);
    expect(outside).not.toMatch(/someone|evil\.example|<img|Bold/u);
    const nameLine = pr.body.split("\n").find((line) => line.startsWith("Name: ")) ?? "";
    expect(nameLine).toStartWith(
      "Name: **Bold** [link](https://evil.example) @someone #12 <img src=x> Second line z",
    );
    expect([...nameLine].length).toBe("Name: ".length + 200);
    expect(pr.body).not.toMatch(/Anonymous|anonymous@|noreply/u);
  });

  test("a pull request open already keeps its title: the server never edits one", async () => {
    const upstream = await newUpstream();
    const fake = newFake(upstream);
    const copy = await startCopy(upstream, fake);
    const id = await suggest(copy);
    await copy.sync.settled();
    // As v0.4.1 left it.
    const pr = pullOf(fake, id);
    pr.title = `Submission ${id}`;
    await copy.sync.sync();
    await copy.sync.sync();
    expect(pullOf(fake, id).title).toBe(`Submission ${id}`);
    expect(fake.calls.filter((call) => call.method === "PATCH")).toEqual([]);
  });
});

describe("pull requests on: closing and rejecting", () => {
  test("closed on GitHub without merging: the suggestion is rejected and its branch deleted, with the lease", async () => {
    const upstream = await newUpstream();
    const fake = newFake(upstream);
    const copy = await startCopy(upstream, fake);
    const id = await suggest(copy);
    await copy.sync.settled();
    const head = refIn(upstream, `${PREFIX}${id}`);
    const pr = fake.pullsFor(`${BRANCH}${id}`)[0];
    expect(pr?.state).toBe("open");

    fake.close(pr?.number ?? -1);
    const calls = gitCalls.length;
    await copy.sync.sync();
    expect(await openIds(copy)).not.toContain(id);
    expect(refIn(copy.gitDir, `${PREFIX}${id}`)).toBeNull();
    expect(refIn(upstream, `${PREFIX}${id}`)).toBeNull();
    const deletes = gitCalls.slice(calls).filter((args) => args.at(-1) === `:${PREFIX}${id}`);
    expect(deletes.length).toBe(1);
    expect(deletes[0]).toContain(`--force-with-lease=${PREFIX}${id}:${head}`);
    expect(copy.logs.join("\n")).toContain(`#${pr?.number} was closed without merging`);
    expect(await copy.status()).toMatchObject({ state: "ok", pending: 0, pullRequestsPending: 0 });
    // No comment and no close from the server: a person closed it.
    expect(fake.comments).toEqual([]);
  });

  test("closed, then added to before the server saw it: kept, and a new pull request opened", async () => {
    const upstream = await newUpstream();
    const fake = newFake(upstream);
    const copy = await startCopy(upstream, fake);
    const id = await suggest(copy);
    await copy.sync.settled();
    fake.close(fake.pullsFor(`${BRANCH}${id}`)[0]?.number ?? -1);
    const person = personClone(upstream);
    git(["checkout", "--quiet", `${BRANCH}${id}`], person);
    writeFileSync(path.join(person, "NOTES.txt"), "an invented note\n");
    git(["add", "NOTES.txt"], person);
    git(["commit", "--quiet", "-m", "A note"], person);
    git(["push", "--quiet", "origin", `${BRANCH}${id}`], person);

    await copy.sync.sync();
    expect(await openIds(copy)).toContain(id);
    expect(refIn(upstream, `${PREFIX}${id}`)).not.toBeNull();
    const pulls = fake.pullsFor(`${BRANCH}${id}`);
    expect(pulls.map((p) => p.state)).toEqual(["closed", "open"]);
    expect(pulls[1]?.head.sha).toBe(refIn(upstream, `${PREFIX}${id}`) ?? "");
  });

  test("merged on GitHub with a merge commit: accepted, and nothing more is done", async () => {
    const upstream = await newUpstream();
    const fake = newFake(upstream);
    const copy = await startCopy(upstream, fake);
    const id = await suggest(copy);
    await copy.sync.settled();
    const person = personClone(upstream);
    git(
      ["merge", "--quiet", "--no-ff", "-m", "Merge a suggestion", `origin/${BRANCH}${id}`],
      person,
    );
    git(["push", "--quiet", "origin", "main"], person);
    fake.close(fake.pullsFor(`${BRANCH}${id}`)[0]?.number ?? -1, true);
    const before = fake.calls.length;
    await copy.sync.sync();
    expect(await openIds(copy)).not.toContain(id);
    expect(refIn(upstream, `${PREFIX}${id}`)).not.toBeNull();
    // Only the list: no open, no close, no comment, no merge.
    expect(fake.calls.slice(before).map((c) => c.method)).toEqual(["GET"]);
  });

  test("a reject on the server closes the pull request with a comment", async () => {
    const upstream = await newUpstream();
    const fake = newFake(upstream);
    const copy = await startCopy(upstream, fake);
    const id = await suggest(copy);
    await copy.sync.settled();
    const pr = fake.pullsFor(`${BRANCH}${id}`)[0];
    expect(
      (await copy.post(`/api/v0/submissions/${id}/reject`, { reason: "a reason" })).status,
    ).toBe(200);
    await copy.sync.settled();
    expect(refIn(upstream, `${PREFIX}${id}`)).toBeNull();
    expect(pr?.state).toBe("closed");
    expect(fake.comments).toEqual([{ number: pr?.number ?? -1, body: REJECT_COMMENT }]);
    expect(fake.callsOf("PATCH", `/pulls/${pr?.number}`).map((c) => c.body)).toEqual([
      { state: "closed" },
    ]);
    expect(await copy.status()).toMatchObject({ pullRequestsPending: 0, pullRequestProblem: null });
    // Once: later passes neither comment nor close again.
    await copy.sync.sync();
    expect(fake.comments.length).toBe(1);
  });
});

describe("pull requests on: failures never fail the visitor and heal", () => {
  const cases = [
    {
      what: "a refused token (401)",
      answer: { status: 401, body: { message: `Bad credentials: ${TOKEN}` } },
      problem: "the token was refused",
    },
    {
      what: "a token without the permission (403)",
      answer: {
        status: 403,
        body: { message: "Resource not accessible by personal access token" },
      },
      problem: "the token cannot open pull requests",
    },
  ] as const;

  for (const each of cases) {
    test(`${each.what}: the suggestion is taken and pushed, the problem shown, then it recovers`, async () => {
      const upstream = await newUpstream();
      const fake = newFake(upstream);
      const copy = await startCopy(upstream, fake);
      const atStart = fake.calls.length;
      fake.failAll = each.answer;
      const id = await suggest(copy);
      await copy.sync.settled();
      expect(refIn(upstream, `${PREFIX}${id}`)).toBe(refIn(copy.gitDir, `${PREFIX}${id}`));
      expect(fake.pulls).toEqual([]);
      const status = await copy.status();
      expect(status).toMatchObject({
        state: "ok",
        pending: 0,
        pullRequestsPending: 1,
        pullRequestProblem: each.problem,
      });
      // One failed call, and the pass stopped there.
      expect(fake.calls.length).toBe(atStart + 1);
      fake.failAll = null;
      await copy.sync.sync();
      expect(fake.pullsFor(`${BRANCH}${id}`).length).toBe(1);
      expect(await copy.status()).toMatchObject({
        pullRequestsPending: 0,
        pullRequestProblem: null,
      });
    });
  }

  test("GitHub down: the suggestion is taken and pushed, the problem shown, then it recovers", async () => {
    const upstream = await newUpstream();
    const fake = newFake(upstream);
    const copy = await startCopy(upstream, fake);
    fake.down();
    const id = await suggest(copy);
    await copy.sync.settled();
    expect(refIn(upstream, `${PREFIX}${id}`)).not.toBeNull();
    expect(await copy.status()).toMatchObject({
      state: "ok",
      pullRequestsPending: 1,
      pullRequestProblem: "GitHub could not be reached",
    });
    fake.up();
    await copy.sync.sync();
    expect(fake.pullsFor(`${BRANCH}${id}`).length).toBe(1);
    expect(await copy.status()).toMatchObject({ pullRequestsPending: 0, pullRequestProblem: null });
  });

  test("a rate limit: no call before the reset time GitHub gave, then it carries on", async () => {
    const upstream = await newUpstream();
    const fake = newFake(upstream);
    const clock = newClock();
    const copy = await startCopy(upstream, fake, { now: clock.now });
    const reset = Math.floor(clock.now() / 1000) + 3600;
    fake.failAll = {
      status: 403,
      headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(reset) },
      body: { message: "API rate limit exceeded" },
    };
    const id = await suggest(copy);
    await copy.sync.settled();
    const until = new Date(reset * 1000).toISOString().replace(/\.\d{3}Z$/u, "Z");
    expect(await copy.status()).toMatchObject({
      pullRequestsPending: 1,
      pullRequestProblem: `rate limited until ${until}`,
    });
    fake.failAll = null;
    const calls = fake.calls.length;
    clock.advance(3599_000);
    await copy.sync.sync();
    await suggest(copy);
    await copy.sync.settled();
    expect(fake.calls.length).toBe(calls);
    expect((await copy.status()).pullRequestProblem).toBe(`rate limited until ${until}`);

    clock.advance(2_000);
    await copy.sync.sync();
    expect(fake.pullsFor(`${BRANCH}${id}`).length).toBe(1);
    expect(await copy.status()).toMatchObject({ pullRequestProblem: null });
  });

  test("Retry-After is honoured, and a pass makes at most a few calls", async () => {
    const upstream = await newUpstream();
    const fake = newFake(upstream);
    const clock = newClock();
    const copy = await startCopy(upstream, fake, { now: clock.now });
    fake.next.push({ status: 429, headers: { "retry-after": "30" } });
    // Five at once, while limited: none opened.
    await Promise.all([1, 2, 3, 4, 5].map(() => suggest(copy)));
    await copy.sync.settled();
    expect(fake.pulls).toEqual([]);
    expect((await copy.status()).pullRequestProblem).toMatch(/^rate limited until /u);
    clock.advance(31_000);
    const calls = fake.calls.length;
    await copy.sync.sync();
    // One list, then two calls a suggestion (by head, open): the budget runs out part way.
    expect(fake.calls.length - calls).toBe(MAX_CALLS_PER_PASS);
    expect(fake.pulls.length).toBeLessThan(5);
    expect((await copy.status()).pullRequestsPending).toBe(5 - fake.pulls.length);
    await copy.sync.sync();
    await copy.sync.sync();
    expect(fake.pulls.length).toBe(5);
    expect(await copy.status()).toMatchObject({ pullRequestsPending: 0, pullRequestProblem: null });
  });
});

describe("pull requests as the GitHub App", () => {
  // A key made for this run, never written to the repository.
  const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = keys.privateKey.export({ type: "pkcs8", format: "pem" }).toString();

  function appFake(upstream: string): FakeGithub {
    const fake = newFake(upstream);
    fake.appId = "123456";
    fake.appPublicKey = keys.publicKey;
    return fake;
  }

  test("opened with an installation token, never the personal token, and /syncz says github-app", async () => {
    const upstream = await newUpstream();
    const fake = appFake(upstream);
    const app = new GithubAppTokens({
      appId: fake.appId,
      privateKey: keys.privateKey,
      repo: REPO,
      apiUrl: fake.url,
    });
    const copy = await startCopy(upstream, fake, { token: app.token, credential: "github-app" });
    const id = await suggest(copy);
    await copy.sync.settled();
    expect(fake.pullsFor(`${BRANCH}${id}`).length).toBe(1);
    const prCalls = fake.calls.filter((c) => c.path.startsWith(`/repos/${REPO}/pulls`));
    expect(prCalls.length).toBeGreaterThan(1);
    for (const each of prCalls) {
      const bearer = /^Bearer (.+)$/u.exec(each.authorization ?? "")?.[1] ?? "";
      expect(fake.isInstallationToken(bearer)).toBe(true);
      expect(each.authorization).not.toContain(TOKEN);
    }
    // Narrowed to the data repository and exactly the permissions the calls need.
    expect(fake.mints).toEqual([
      {
        repositories: ["invented-data"],
        permissions: { metadata: "read", contents: "read", pull_requests: "write" },
      },
    ]);
    expect(APP_TOKEN_PERMISSIONS).toEqual({
      metadata: "read",
      contents: "read",
      pull_requests: "write",
    });
    expect(await copy.status()).toMatchObject({
      pullRequests: "on",
      pullRequestCredential: "github-app",
      pullRequestProblem: null,
    });
    const status = JSON.stringify(await copy.status());
    for (const secret of fake.issued) {
      expect(status).not.toContain(secret);
      expect(copy.logs.join("\n")).not.toContain(secret);
    }
  });

  test("a mint GitHub refuses: the suggestion is taken, the problem shown, nothing secret logged", async () => {
    const upstream = await newUpstream();
    const fake = appFake(upstream);
    fake.fail.mint = { status: 401, body: { message: "A JSON web token could not be decoded" } };
    const app = new GithubAppTokens({
      appId: fake.appId,
      privateKey: keys.privateKey,
      repo: REPO,
      apiUrl: fake.url,
    });
    const copy = await startCopy(upstream, fake, { token: app.token, credential: "github-app" });
    const id = await suggest(copy);
    await copy.sync.settled();
    expect(refIn(upstream, `${PREFIX}${id}`)).not.toBeNull();
    expect(await copy.status()).toMatchObject({
      pullRequestsPending: 1,
      pullRequestProblem: "the app could not get an installation token",
    });
    const logged = copy.logs.join("\n");
    expect(logged).toContain("401");
    expect(logged).not.toContain(pem.split("\n")[1] ?? "-");
    expect(logged).not.toMatch(/eyJ[A-Za-z0-9_-]{8,}\./u);
    delete fake.fail.mint;
    await copy.sync.sync();
    expect(fake.pullsFor(`${BRANCH}${id}`).length).toBe(1);
  });

  test("branches the app cannot read: the app's phrase, then healed at the next pass", async () => {
    const upstream = await newUpstream();
    const fake = appFake(upstream);
    // A token narrowed as v0.4.0 narrowed it, without Contents: GitHub refuses the open.
    const old = new GithubAppTokens({
      appId: fake.appId,
      privateKey: keys.privateKey,
      repo: REPO,
      apiUrl: fake.url,
      permissions: { pull_requests: "write" },
    });
    const copy = await startCopy(upstream, fake, { token: old.token, credential: "github-app" });
    const id = await suggest(copy);
    await copy.sync.settled();
    expect(fake.pulls).toEqual([]);
    expect(await copy.status()).toMatchObject({
      pullRequestsPending: 1,
      pullRequestProblem: "the app cannot read the branches (grant it Contents: read)",
    });

    // This release's token reads them; with the fake refusing anyway, the same phrase, then healed.
    const app = new GithubAppTokens({
      appId: fake.appId,
      privateKey: keys.privateKey,
      repo: REPO,
      apiUrl: fake.url,
    });
    fake.refsUnreadable = true;
    const now = await startCopy(upstream, fake, { token: app.token, credential: "github-app" });
    expect(await now.status()).toMatchObject({
      pullRequestProblem: "the app cannot read the branches (grant it Contents: read)",
    });
    fake.refsUnreadable = false;
    await now.sync.sync();
    expect(fake.pullsFor(`${BRANCH}${id}`).length).toBe(1);
    expect(await now.status()).toMatchObject({ pullRequestsPending: 0, pullRequestProblem: null });
  });

  test("an installation that has not accepted Contents: read refuses the mint; accepted, it heals", async () => {
    const upstream = await newUpstream();
    const fake = appFake(upstream);
    // Registered before v0.4.1: the owner added the permission, the organization has not accepted it.
    fake.installationPermissions = { metadata: "read", pull_requests: "write" };
    const app = new GithubAppTokens({
      appId: fake.appId,
      privateKey: keys.privateKey,
      repo: REPO,
      apiUrl: fake.url,
    });
    const copy = await startCopy(upstream, fake, { token: app.token, credential: "github-app" });
    const id = await suggest(copy);
    await copy.sync.settled();
    expect(fake.pulls).toEqual([]);
    expect(await copy.status()).toMatchObject({
      pullRequestsPending: 1,
      pullRequestProblem:
        "the app is not granted the permissions it asks for (accept them on the installation)",
    });
    expect(copy.logs.join("\n")).toContain("not granted to this installation");
    fake.installationPermissions = { metadata: "read", contents: "read", pull_requests: "write" };
    await copy.sync.sync();
    expect(fake.pullsFor(`${BRANCH}${id}`).length).toBe(1);
    expect(await copy.status()).toMatchObject({ pullRequestsPending: 0, pullRequestProblem: null });
  });

  test("the token file's path is unchanged: /syncz says token-file", async () => {
    const upstream = await newUpstream();
    const fake = newFake(upstream);
    const copy = await startCopy(upstream, fake);
    await suggest(copy);
    await copy.sync.settled();
    expect(await copy.status()).toMatchObject({ pullRequestCredential: "token-file" });
    expect(fake.mints).toEqual([]);
  });
});

describe("the token", () => {
  test("shapes of GitHub tokens are redacted even when not the configured one", () => {
    // Built here, so no token-shaped string sits in the repository.
    const shaped = ["gh", "p_", "a".repeat(36)].join("");
    const pat = ["github", "_pat_", "B".repeat(40)].join("");
    expect(redactToken(`x ${shaped} y ${pat} z`, null)).toBe("x [redacted] y [redacted] z");
    expect(redactToken(`Authorization: Bearer ${TOKEN}`, null)).toBe("Authorization: [redacted]");
    expect(redactToken(`said ${TOKEN} and ${encodeURIComponent(TOKEN)}`, TOKEN)).toBe(
      "said [redacted] and [redacted]",
    );
  });

  test("a missing or empty token file is named by path, never read out", async () => {
    const empty = path.join(scratch, "empty-token");
    writeFileSync(empty, "  \n");
    await expect(readTokenFile(empty)).rejects.toThrow(/is empty/u);
    await expect(readTokenFile(path.join(scratch, "no-token"))).rejects.toThrow(/cannot be read/u);
  });

  test("the server refuses to start without what pull requests need, and says why without the token", () => {
    const run = (env: Record<string, string>) =>
      spawnSync("bun", ["scripts/serve.ts"], {
        cwd: projectRoot,
        encoding: "utf8",
        timeout: 30_000,
        env: {
          PATH: process.env.PATH ?? "",
          HOME: process.env.HOME ?? "",
          PHLASK_DATA_DIR: path.join(scratch, "refused"),
          PHLASK_DATA_UPSTREAM: `git@github.com:${REPO}.git`,
          PHLASK_DATA_SYNC: "on",
          PHLASK_DATA_PULL_REQUESTS: "on",
          PHLASK_DATA_GITHUB_TOKEN_FILE: tokenFile,
          ...env,
        },
      });
    const refusals: [Record<string, string>, RegExp][] = [
      [{ PHLASK_DATA_SYNC: "off" }, /PHLASK_DATA_SYNC is not/u],
      [{ PHLASK_DATA_GITHUB_TOKEN_FILE: "" }, /PHLASK_DATA_GITHUB_TOKEN_FILE is not set/u],
      [
        { PHLASK_DATA_GITHUB_TOKEN_FILE: path.join(scratch, "no-token") },
        /PHLASK_DATA_GITHUB_TOKEN_FILE: the token file .*no-token cannot be read/u,
      ],
      [{ PHLASK_DATA_UPSTREAM: path.join(scratch, "x.git") }, /not a repository on github.com/u],
      [{ PHLASK_DATA_GITHUB_API: "http://api.github.com" }, /PHLASK_DATA_GITHUB_API must be/u],
    ];
    for (const [env, message] of refusals) {
      const result = run(env);
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(message);
      expect(`${result.stdout}${result.stderr}`).not.toContain(TOKEN);
    }
  });

  test("never in a log, a /syncz answer, or any call but its Authorization header", () => {
    expect(allLogs.length).toBeGreaterThan(10);
    expect(allLogs.some((line) => line.startsWith("pull requests: could not"))).toBe(true);
    // The 401's body echoed the token: logged, redacted.
    expect(allLogs.some((line) => line.includes("Bad credentials: [redacted]"))).toBe(true);
    for (const line of allLogs) {
      expect(line).not.toContain(TOKEN);
    }
    expect(allStatuses.length).toBeGreaterThan(10);
    for (const text of allStatuses) {
      expect(text).not.toContain(TOKEN);
    }
    const calls = fakes.flatMap((fake) => fake.calls);
    expect(calls.length).toBeGreaterThan(20);
    for (const call of calls) {
      expect(call.rest).not.toContain(TOKEN);
    }
  });
});

test("nothing was ever forced, and the only deletes are suggestions' branches", () => {
  const pushes = gitCalls.filter((args) => args[0] === "push");
  expect(pushes.length).toBeGreaterThan(10);
  for (const args of pushes) {
    expect(args).not.toContain("--force");
    expect(args).not.toContain("-f");
    const refspecs = args.slice(args.indexOf("--") + 2);
    expect(refspecs.some((spec) => spec.startsWith("+"))).toBe(false);
    if (args.some((arg) => arg.startsWith("--force-with-lease="))) {
      expect(refspecs.every((spec) => spec.startsWith(`:${PREFIX}`))).toBe(true);
    }
  }
});
