// The map's one request for suggestions waiting (specs/behaviors/pending.md):
// /api/phlask/v0/submissions-with-changes on the app server, against the
// data API's own list in every sign-in state, its headers, its shape, its
// paging, its cache by head commit, and the public endpoints the map reads,
// byte for byte the data API's own for an anonymous visitor. Against the fake
// GitHub on 127.0.0.1 for sign-in, invented people and records only. Requests
// come under the public name phlask.test unless they are "this computer".

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import path from "node:path";
import { type AppServer, startAppServer } from "../server/app-server.ts";
import { NO_REVIEW_ACCESS, ROLE_UNAVAILABLE, SIGN_IN_NEEDED } from "../server/authorize.ts";
import { ensureDataRepo } from "../server/data-repo.ts";
import { GithubSignIn } from "../server/github-sign-in.ts";
import { PENDING_PATH } from "../server/pending.ts";
import { SAMPLE_RESOURCES } from "../server/sample-data.ts";
import { readDataSettings } from "../server/settings.ts";
import { ROLE_TTL_MS, SignIn } from "../server/sign-in.ts";
import { projectRoot } from "./support/devServer.ts";
import { FakeGithub } from "./support/fakeGithub.ts";
import { withApi } from "./support/injectApi.ts";

mkdirSync(path.join(projectRoot, ".data/test"), { recursive: true });
const scratch = mkdtempSync(path.join(projectRoot, ".data/test/pending-"));
const dist = path.join(scratch, "dist");
mkdirSync(dist, { recursive: true });
writeFileSync(path.join(dist, "index.html"), "<!doctype html><title>app</title>\n");
const HOST = "phlask.test";
const REPO = "invented-org/invented-data";
const CLIENT_SECRET = `test-client-secret-${crypto.randomUUID()}`;
let at = Date.UTC(2026, 11, 24, 15, 0, 0);
const clock = { now: () => at, advance: (ms: number) => (at += ms) };

const fake = new FakeGithub(REPO, () => null).start();
fake.clientId = "Iv1.inventedclientid";
fake.clientSecret = CLIENT_SECRET;
for (const [id, login] of [
  [301, "invented-reader"],
  [302, "invented-outsider"],
  [303, "invented-flaky"],
] as const) {
  fake.users.set(login, { id, login, name: null, avatar_url: "" });
}
fake.permissions.set("invented-reader", { permission: "read", role_name: "read" });
fake.permissions.set("invented-flaky", { permission: "read", role_name: "read" });

let on: AppServer | undefined;
let off: AppServer | undefined;
let gitDir = "";
let branch = "";
const ids: { edit: string; added: string } = { edit: "", added: "" };

beforeAll(async () => {
  const settings = readDataSettings({ PHLASK_DATA_DIR: path.join(scratch, "data") }, projectRoot);
  const repo = await ensureDataRepo(settings);
  gitDir = repo.gitDir;
  branch = repo.ref;
  const provider = new GithubSignIn({
    clientId: fake.clientId,
    clientSecret: CLIENT_SECRET,
    webUrl: fake.url,
    apiUrl: fake.url,
    repo: REPO,
    timeoutMs: 2_000,
  });
  const common = { distDir: dist, gitDir, branch, port: 0, allowedHosts: [HOST] };
  on = await startAppServer({
    ...common,
    signIn: new SignIn({
      providers: [provider],
      roles: { github: provider },
      reviewRole: "read",
      publicUrl: "http://127.0.0.1:9",
      sessionSecret: `test-session-secret-${crypto.randomUUID()}`,
      now: clock.now,
      log: () => {},
    }),
  });
  off = await startAppServer(common);
  ids.edit = await suggest({
    op: "patch",
    path: "water/101",
    patch: { name: "Example Square bottle filler, east gate", lastModified: "2026-12-24T10:00:00" },
  });
  ids.added = await suggest({
    op: "upsert",
    record: { ...structuredClone(SAMPLE_RESOURCES[0]), id: 2_100_000_501, name: "Invented new" },
  });
}, 60_000);

afterAll(async () => {
  await on?.stop();
  await off?.stop();
  fake.stop();
  rmSync(scratch, { recursive: true, force: true });
});

async function suggest(change: Record<string, unknown>): Promise<string> {
  const response = await fetch(new URL("/api/v0/submissions", off?.url), {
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

interface Answer {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

/** A request under the public name (`local`: under 127.0.0.1, as this computer). */
function call(
  server: AppServer | undefined,
  pathname: string,
  options: { cookie?: string; local?: boolean; method?: string } = {},
): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port: new URL(server?.url ?? "").port,
        path: pathname,
        method: options.method ?? "GET",
        headers: {
          host: options.local ? `127.0.0.1:${new URL(server?.url ?? "").port}` : HOST,
          ...(options.cookie ? { cookie: options.cookie } : {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    req.on("error", reject);
    req.end();
  });
}

const json = (answer: Answer) =>
  JSON.parse(answer.body.toString("utf8")) as Record<string, unknown>;

const cookieNamed = (answer: Answer, name: string) =>
  ((answer.headers["set-cookie"] as string[] | undefined) ?? [])
    .find((line) => line.startsWith(`${name}=`))
    ?.split(";")[0] ?? "";

async function sessionFor(login: string): Promise<string> {
  const start = await call(on, "/auth/github/login");
  fake.nextUser = login;
  const back = new URL(
    (await fetch(String(start.headers.location), { redirect: "manual" })).headers.get("location") ??
      "",
  );
  const done = await call(on, `${back.pathname}${back.search}`, {
    cookie: cookieNamed(start, "phlask-login"),
  });
  expect(done.status).toBe(303);
  return cookieNamed(done, "phlask-session");
}

/** The list's answer and the route's, for one requester. */
async function both(
  server: AppServer | undefined,
  options: { cookie?: string; local?: boolean } = {},
): Promise<[Answer, Answer]> {
  return [
    await call(server, "/api/v0/submissions", options),
    await call(server, PENDING_PATH, options),
  ];
}

function expectPrivate(answer: Answer) {
  expect(answer.headers["cache-control"]).toBe("private, no-store");
  expect(answer.headers.vary).toBe("Cookie");
  expect(answer.headers["x-content-type-options"]).toBe("nosniff");
}

describe("who gets it: exactly who may read the waiting list", () => {
  test("sign-in off: anyone, as the list", async () => {
    const [list, route] = await both(off);
    expect([list.status, route.status]).toEqual([200, 200]);
    expectPrivate(route);
    expect(json(route).total).toBe(json(list).total);
  });

  test("sign-in on, signed out: 401 with the list's message", async () => {
    const [list, route] = await both(on);
    expect([list.status, route.status]).toEqual([401, 401]);
    expect(json(route)).toMatchObject({
      code: "not_authorized",
      status: 401,
      detail: SIGN_IN_NEEDED,
    });
    expect(json(route).detail).toBe(json(list).detail);
    expect(route.headers["content-type"]).toBe("application/problem+json");
    expectPrivate(route);
  });

  test("sign-in on, signed in without access: 403 with the list's message", async () => {
    const cookie = await sessionFor("invented-outsider");
    const [list, route] = await both(on, { cookie });
    expect([list.status, route.status]).toEqual([403, 403]);
    expect(json(route).detail).toBe(NO_REVIEW_ACCESS);
    expect(json(route).detail).toBe(json(list).detail);
    expectPrivate(route);
  });

  test("sign-in on, signed in with access, and this computer: 200, as the list", async () => {
    const cookie = await sessionFor("invented-reader");
    const [list, route] = await both(on, { cookie });
    expect([list.status, route.status]).toEqual([200, 200]);
    expectPrivate(route);
    const [localList, localRoute] = await both(on, { local: true });
    expect([localList.status, localRoute.status]).toEqual([200, 200]);
  });

  test("sign-in on, the role cannot be checked: 403 with the list's message", async () => {
    const cookie = await sessionFor("invented-flaky");
    clock.advance(ROLE_TTL_MS + 1_000);
    fake.fail.permission = { status: 500 };
    try {
      const [list, route] = await both(on, { cookie });
      expect([list.status, route.status]).toEqual([403, 403]);
      expect(json(route).detail).toBe(ROLE_UNAVAILABLE);
      expect(json(route).detail).toBe(json(list).detail);
    } finally {
      delete fake.fail.permission;
    }
  });

  test("an unserved host name is refused before anything, as every route", async () => {
    const answer = await new Promise<number>((resolve, reject) => {
      const req = httpRequest(
        {
          host: "127.0.0.1",
          port: new URL(off?.url ?? "").port,
          path: PENDING_PATH,
          headers: { host: "attacker.example" },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on("error", reject);
      req.end();
    });
    expect(answer).toBe(403);
  });
});

describe("what it says", () => {
  test("each open suggestion with the paths it changes, a point for a new place, nothing about the sender", async () => {
    const body = json(await call(off, PENDING_PATH)) as {
      target: string;
      total: number;
      submissions: Record<string, unknown>[];
    };
    expect(body.target).toBe(`refs/heads/${branch}`);
    expect(body.total).toBe(2);
    const byId = new Map(body.submissions.map((sub) => [sub.id as string, sub]));
    expect(byId.get(ids.edit)?.changes).toEqual([
      { sheet: "resources", path: "water/101", status: "modified" },
    ]);
    expect(byId.get(ids.added)?.changes).toEqual([
      {
        sheet: "resources",
        path: "water/2100000501",
        status: "added",
        point: [SAMPLE_RESOURCES[0]?.longitude, SAMPLE_RESOURCES[0]?.latitude],
      },
    ]);
    for (const sub of body.submissions) {
      expect(sub).not.toHaveProperty("actor");
      expect(Object.keys(sub).toSorted()).toEqual([
        "base",
        "changes",
        "commit",
        "created",
        "id",
        "ref",
        "sheets",
        "status",
        "subject",
        "target",
      ]);
    }
    // Same submissions, same order, as the list.
    const list = json(await call(off, "/api/v0/submissions")) as { submissions: { id: string }[] };
    expect(body.submissions.map((sub) => sub.id)).toEqual(list.submissions.map((sub) => sub.id));
  });

  test("pages as the list does; a page out of range is 400; only GET and HEAD", async () => {
    const second = json(await call(off, `${PENDING_PATH}?page=2&perPage=1`)) as {
      total: number;
      submissions: { id: string }[];
    };
    const list = json(await call(off, "/api/v0/submissions?page=2&perPage=1")) as {
      submissions: { id: string }[];
    };
    expect(second.total).toBe(2);
    expect(second.submissions.map((sub) => sub.id)).toEqual(list.submissions.map((sub) => sub.id));
    for (const bad of ["perPage=0", "perPage=1001", "page=0", "page=x"]) {
      // oxlint-disable-next-line no-await-in-loop -- one at a time
      const answer = await call(off, `${PENDING_PATH}?${bad}`);
      expect(answer.status).toBe(400);
      expectPrivate(answer);
    }
    expect((await call(off, PENDING_PATH, { method: "POST" })).status).toBe(405);
    const headAnswer = await call(off, PENDING_PATH, { method: "HEAD" });
    expect(headAnswer.status).toBe(200);
    expect(headAnswer.body.length).toBe(0);
  });

  test("each submission's changes are read once, kept by head commit", async () => {
    // The tests above read both already; a new read costs nothing more.
    const before = off?.pending.reads ?? -1;
    expect(before).toBeGreaterThanOrEqual(2);
    await call(off, PENDING_PATH);
    await call(off, PENDING_PATH);
    expect(off?.pending.reads).toBe(before);
    // A new suggestion is read once, then kept too.
    await suggest({
      op: "patch",
      path: "water/103",
      patch: { description: "Invented: back on in spring.", lastModified: "2026-12-24T11:00:00" },
    });
    await call(off, PENDING_PATH);
    expect(off?.pending.reads).toBe(before + 1);
    await call(off, PENDING_PATH);
    expect(off?.pending.reads).toBe(before + 1);
  });
});

describe("the public endpoints the map reads", () => {
  test("byte for byte the data API's own, for an anonymous visitor, with suggestions waiting", async () => {
    const health = JSON.parse((await call(on, "/api/v0/health")).body.toString("utf8")) as {
      commit: string;
    };
    const paths = [
      "/api/v0/health",
      `/api/v0/sheets/resources/records?format=geojson&ref=${health.commit}`,
      `/api/v0/sheets/providers/records?format=ndjson&ref=${health.commit}`,
    ];
    // The package alone, in-process: no route of the app's, no sign-in.
    const plain = await withApi({ gitDir, branch }, async (_client, get) => {
      const out: { body: Buffer; type: string | null; cache: string | null }[] = [];
      for (const pathname of paths) {
        // oxlint-disable-next-line no-await-in-loop -- in order
        const response = await get(`http://api.invalid${pathname}`);
        // oxlint-disable-next-line no-await-in-loop -- in order
        const bytes = await response.arrayBuffer();
        out.push({
          body: Buffer.from(bytes),
          type: response.headers.get("content-type"),
          cache: response.headers.get("cache-control"),
        });
      }
      return out;
    });
    expect(plain.length).toBe(paths.length);
    for (const server of [on, off]) {
      for (const [index, pathname] of paths.entries()) {
        // oxlint-disable-next-line no-await-in-loop -- in order
        const answer = await call(server, pathname);
        expect(answer.status).toBe(200);
        const text = answer.body.toString("utf8");
        expect(text).not.toMatch(/submission|pending|changes/iu);
        const expected = plain[index];
        expect(answer.body.equals(expected?.body ?? Buffer.alloc(0))).toBe(true);
        expect(answer.headers["content-type"]).toBe(expected?.type ?? "");
        expect(answer.headers["cache-control"]).toBe(expected?.cache ?? "");
      }
    }
  });
});
