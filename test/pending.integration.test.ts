// The map's one request for suggestions waiting (specs/behaviors/pending.md):
// the data API's list with `include=changes` on the app server, against the
// plain list in every sign-in state, the private headers the app server sets
// on the waiting list's routes, its shape (the actor anonymous), its paging,
// a submission whose changes cannot be read, what a read by ref of a
// submission's record answers a signed-out visitor, and the public endpoints
// the map reads, byte for byte the data API's own for an anonymous visitor.
// Against the fake GitHub on 127.0.0.1 for sign-in, invented people and
// records only. Requests come under the public name phlask.test unless they
// are "this computer".

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import path from "node:path";
import { type AppServer, startAppServer } from "../server/app-server.ts";
import { NO_REVIEW_ACCESS, ROLE_UNAVAILABLE, SIGN_IN_NEEDED } from "../server/authorize.ts";
import { ensureDataRepo } from "../server/data-repo.ts";
import { GithubSignIn } from "../server/github-sign-in.ts";
import { SAMPLE_RESOURCES } from "../server/sample-data.ts";
import { readDataSettings } from "../server/settings.ts";
import { ROLE_TTL_MS, SignIn } from "../server/sign-in.ts";
import { projectRoot } from "./support/devServer.ts";
import { FakeGithub } from "./support/fakeGithub.ts";
import { withApi } from "./support/injectApi.ts";
import { pushUnparseable } from "./support/unparseable.ts";

const LIST = "/api/v0/submissions";
const WITH_CHANGES = "/api/v0/submissions?include=changes";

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

/** The plain list's answer and the list's with changes, for one requester, both private. */
async function both(
  server: AppServer | undefined,
  options: { cookie?: string; local?: boolean } = {},
): Promise<[Answer, Answer]> {
  const answers: [Answer, Answer] = [
    await call(server, LIST, options),
    await call(server, WITH_CHANGES, options),
  ];
  for (const answer of answers) {
    expectPrivate(answer);
  }
  expect(answers[1].headers["content-type"]).toBe(answers[0].headers["content-type"]);
  return answers;
}

function expectPrivate(answer: Answer) {
  expect(answer.headers["cache-control"]).toBe("private, no-store");
  expect(answer.headers.vary).toBe("Cookie");
  expect(answer.headers["x-content-type-options"]).toBe("nosniff");
}

/** What the tests saw, for the plan's record: printed at the end. */
const seen: string[] = [];
const note = (what: string, answer: Answer) =>
  seen.push(
    `${what}: ${answer.status} cache-control=${String(answer.headers["cache-control"])} vary=${String(answer.headers.vary)}`,
  );

describe("who gets it: exactly who may read the waiting list", () => {
  test("sign-in off: anyone, as the list", async () => {
    const [list, route] = await both(off);
    expect([list.status, route.status]).toEqual([200, 200]);
    expect(json(route).total).toBe(json(list).total);
    note("sign-in off, anyone", route);
  });

  test("sign-in on, signed out: 401 with the list's message", async () => {
    const [list, route] = await both(on);
    expect([list.status, route.status]).toEqual([401, 401]);
    expect(json(route)).toMatchObject({ status: 401, detail: SIGN_IN_NEEDED });
    expect(json(route)).toEqual(json(list));
    expect(String(route.headers["content-type"])).toContain("application/problem+json");
    note("sign-in on, signed out", route);
  });

  test("sign-in on, signed in without access: 403 with the list's message", async () => {
    const cookie = await sessionFor("invented-outsider");
    const [list, route] = await both(on, { cookie });
    expect([list.status, route.status]).toEqual([403, 403]);
    expect(json(route).detail).toBe(NO_REVIEW_ACCESS);
    expect(json(route)).toEqual(json(list));
    note("sign-in on, signed in without access", route);
  });

  test("sign-in on, signed in with access, and this computer: 200, as the list", async () => {
    const cookie = await sessionFor("invented-reader");
    const [list, route] = await both(on, { cookie });
    expect([list.status, route.status]).toEqual([200, 200]);
    expect(json(route).total).toBe(json(list).total);
    note("sign-in on, signed in with access", route);
    const [localList, localRoute] = await both(on, { local: true });
    expect([localList.status, localRoute.status]).toEqual([200, 200]);
    note("sign-in on, this computer", localRoute);
  });

  test("sign-in on, the role cannot be checked: 403 with the list's message", async () => {
    const cookie = await sessionFor("invented-flaky");
    clock.advance(ROLE_TTL_MS + 1_000);
    fake.fail.permission = { status: 500 };
    try {
      const [list, route] = await both(on, { cookie });
      expect([list.status, route.status]).toEqual([403, 403]);
      expect(json(route).detail).toBe(ROLE_UNAVAILABLE);
      expect(json(route)).toEqual(json(list));
      note("sign-in on, the role cannot be checked", route);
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
          path: WITH_CHANGES,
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
  test("each open suggestion with the paths it changes, as the list's, and an anonymous actor", async () => {
    const answer = await call(off, WITH_CHANGES);
    const body = json(answer) as {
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
    // No point: the list says which records change, never their contents.
    expect(byId.get(ids.added)?.changes).toEqual([
      { sheet: "resources", path: "water/2100000501", status: "added" },
    ]);
    // Same submissions, same order, same members as the plain list, plus changes.
    const list = json(await call(off, LIST)) as { submissions: Record<string, unknown>[] };
    expect(body.submissions.map((sub) => sub.id)).toEqual(list.submissions.map((sub) => sub.id));
    for (const [index, sub] of body.submissions.entries()) {
      const { changes: _changes, ...rest } = sub;
      expect(rest).toEqual(list.submissions[index] ?? {});
      // Every suggestion is sent as anonymous: the actor says nothing about the sender.
      expect(sub.actor).toEqual({ kind: "anonymous" });
    }
  });

  test("pages as the list does; an unknown or empty include is 400, private too", async () => {
    const second = json(await call(off, `${WITH_CHANGES}&page=2&perPage=1`)) as {
      total: number;
      submissions: { id: string }[];
    };
    const list = json(await call(off, `${LIST}?page=2&perPage=1`)) as {
      submissions: { id: string }[];
    };
    expect(second.total).toBe(2);
    expect(second.submissions.map((sub) => sub.id)).toEqual(list.submissions.map((sub) => sub.id));
    for (const bad of [
      "include=",
      "include=actor",
      "include=changes,",
      "include=changes&perPage=1001",
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one at a time
      const answer = await call(off, `${LIST}?${bad}`);
      expect(answer.status).toBe(400);
      expect(json(answer).code).toBe("request_invalid");
      expectPrivate(answer);
    }
  });

  test("a submission's detail is private too; the map's data is not touched", async () => {
    const detail = await call(on, `${LIST}/${ids.edit}`);
    expect(detail.status).toBe(401);
    expectPrivate(detail);
    const open = await call(off, `${LIST}/${ids.edit}`);
    expect(open.status).toBe(200);
    expectPrivate(open);
    const sheets = await call(on, "/api/v0/sheets");
    expect(sheets.status).toBe(200);
    expect(sheets.headers.vary).toBeUndefined();
    expect(sheets.headers["cache-control"]).not.toContain("private");
  });
});

describe("a read by ref of a submission's record (specs/behaviors/pending.md § What a read by ref shows)", () => {
  test("signed out, sign-in on: the list is refused, and the record as suggested is answered", async () => {
    const ref = `refs/heads/gitsheets/submissions/${branch}/${ids.added}`;
    const record = await call(
      on,
      `/api/v0/sheets/resources/records/water/2100000501?ref=${encodeURIComponent(ref)}`,
    );
    const list = await call(on, WITH_CHANGES);
    seen.push(
      `read by ref, signed out, sign-in on: GET /api/v0/sheets/resources/records/water/2100000501?ref=${ref} -> ${record.status} ${record.body.toString("utf8").slice(0, 200)}`,
    );
    expect(list.status).toBe(401);
    // The rule as it stands: a read by ref is a plain read, open to anyone. Recorded, not endorsed.
    expect(record.status).toBe(200);
    expect((json(record).record as { name: string }).name).toBe("Invented new");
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

describe("a submission whose changes cannot be read", () => {
  test("changes: null with the problem, the rest of the page unaffected, still 200", async () => {
    const broken = await suggest({
      op: "patch",
      path: "water/103",
      patch: { description: "Invented: back on in spring.", lastModified: "2026-12-24T11:00:00" },
    });
    pushUnparseable(gitDir, `refs/heads/gitsheets/submissions/${branch}/${broken}`);
    for (const server of [off, on]) {
      // oxlint-disable-next-line no-await-in-loop -- in order
      const answer = await call(server, WITH_CHANGES, { local: true });
      expect(answer.status).toBe(200);
      expectPrivate(answer);
      const body = json(answer) as { total: number; submissions: Record<string, unknown>[] };
      expect(body.total).toBe(3);
      const byId = new Map(body.submissions.map((sub) => [sub.id as string, sub]));
      expect(byId.get(broken)?.changes).toBeNull();
      expect(byId.get(broken)?.changesError).toMatchObject({
        status: expect.any(Number),
        code: expect.any(String),
      });
      expect(byId.get(ids.edit)?.changes).toEqual([
        { sheet: "resources", path: "water/101", status: "modified" },
      ]);
      seen.push(
        `changes null: ${JSON.stringify({ changes: byId.get(broken)?.changes, changesError: byId.get(broken)?.changesError })}`,
      );
    }
    // The plain list still lists it, as the review list shows it.
    const list = json(await call(off, LIST)) as { submissions: { id: string }[] };
    expect(list.submissions.map((sub) => sub.id)).toContain(broken);
  });
});

afterAll(() => {
  if (process.env.PENDING_REPORT) {
    console.log(seen.join("\n"));
  }
});
