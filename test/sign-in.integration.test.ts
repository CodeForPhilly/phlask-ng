// Sign-in on the app server (specs/behaviors/sign-in.md), against the fake
// GitHub on 127.0.0.1 (test/support/fakeGithub.ts) and a local sample data
// repository. No network, no real token or key, invented people only. Every
// secret is made afresh each run and checked, at the end, to appear in no
// log, no answer's body, and no thrown error.

import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { type IncomingHttpHeaders, request as httpRequest } from "node:http";
import path from "node:path";
import { type AppServer, startAppServer } from "../server/app-server.ts";
import { NO_REVIEW_ACCESS, ROLE_UNAVAILABLE, SIGN_IN_NEEDED } from "../server/authorize.ts";
import { ensureDataRepo } from "../server/data-repo.ts";
import { GithubSignIn } from "../server/github-sign-in.ts";
import { SAMPLE_RESOURCES } from "../server/sample-data.ts";
import { readDataSettings } from "../server/settings.ts";
import {
  type IdentityProvider,
  ROLE_TTL_MS,
  type RoleResolver,
  SignIn,
  type SignInOptions,
} from "../server/sign-in.ts";
import { FakeGithub } from "./support/fakeGithub.ts";
import { projectRoot } from "./support/devServer.ts";

mkdirSync(path.join(projectRoot, ".data/test"), { recursive: true });
const scratch = mkdtempSync(path.join(projectRoot, ".data/test/sign-in-"));
const dist = path.join(scratch, "dist");
mkdirSync(dist, { recursive: true });
const INDEX = "<!doctype html><title>app</title>\n";
writeFileSync(path.join(dist, "index.html"), INDEX);

const REPO = "invented-org/invented-data";
const HOST = "phlask.example.org";
const PUBLIC_URL = `https://${HOST}`;
/** Made for this run; nothing like them is in the repository. */
const CLIENT_SECRET = `test-client-secret-${crypto.randomUUID()}`;
const SESSION_SECRET = `test-session-secret-${crypto.randomUUID()}`;

const fake = new FakeGithub(REPO, () => null).start();
fake.clientId = "Iv1.inventedclientid";
fake.clientSecret = CLIENT_SECRET;
for (const [id, login] of [
  [101, "invented-reader"],
  [102, "invented-outsider"],
  [103, "invented-writer"],
] as const) {
  fake.users.set(login, {
    id,
    login,
    name: `Invented ${login.slice("invented-".length)}`,
    avatar_url: `https://avatars.example/u/${id}`,
  });
}
fake.permissions.set("invented-reader", { permission: "read", role_name: "read" });
fake.permissions.set("invented-writer", { permission: "write", role_name: "maintain" });

let at = Date.UTC(2026, 11, 23, 15, 0, 0);
const clock = { now: () => at, advance: (ms: number) => (at += ms) };
fake.now = clock.now;

const allLogs: string[] = [];
const allBodies: string[] = [];
const sessionIds: string[] = [];
const running: AppServer[] = [];

afterAll(async () => {
  await Promise.all(running.map((server) => server.stop()));
  fake.stop();
  rmSync(scratch, { recursive: true, force: true });
});

const settings = readDataSettings({ PHLASK_DATA_DIR: path.join(scratch, "data") }, projectRoot);
const repo = await ensureDataRepo(settings);

/** One suggestion waiting, so the list has something in it. */
async function seed(server: AppServer): Promise<void> {
  const record = { ...structuredClone(SAMPLE_RESOURCES[0]), id: 2_100_000_001, name: "Invented" };
  const response = await fetch(new URL("/api/v0/submissions", server.url), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-phlask-form-age": "5000",
      "idempotency-key": crypto.randomUUID(),
    },
    body: JSON.stringify({ changes: [{ op: "upsert", sheet: "resources", record }] }),
  });
  expect(response.status).toBe(201);
}

function githubSignIn(): GithubSignIn {
  return new GithubSignIn({
    clientId: fake.clientId,
    clientSecret: CLIENT_SECRET,
    webUrl: fake.url,
    apiUrl: fake.url,
    repo: REPO,
    now: clock.now,
    timeoutMs: 2_000,
  });
}

async function startServer(signIn?: Partial<SignInOptions> | false): Promise<AppServer> {
  let made: SignIn | undefined;
  if (signIn !== false) {
    const provider = githubSignIn();
    made = new SignIn({
      providers: [provider],
      roles: { github: provider },
      reviewRole: "read",
      publicUrl: PUBLIC_URL,
      sessionSecret: SESSION_SECRET,
      now: clock.now,
      log: (line) => allLogs.push(line),
      ...signIn,
    });
  }
  const server = await startAppServer({
    distDir: dist,
    gitDir: repo.gitDir,
    branch: repo.ref,
    port: 0,
    allowedHosts: [HOST, "www.example.org"],
    signIn: made,
  });
  running.push(server);
  return server;
}

interface Answer {
  status: number;
  headers: IncomingHttpHeaders;
  text: string;
}

/** A request under the public host name (so not "from this computer"), with any headers. */
function call(
  server: AppServer,
  pathname: string,
  options: { method?: string; host?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<Answer> {
  const { port } = new URL(server.url);
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port,
        path: pathname,
        method: options.method ?? "GET",
        headers: { host: options.host ?? HOST, ...options.headers },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          allBodies.push(text);
          resolve({ status: res.statusCode ?? 0, headers: res.headers, text });
        });
      },
    );
    req.on("error", reject);
    req.end(options.body);
  });
}

function setCookies(answer: Answer): string[] {
  return answer.headers["set-cookie"] ?? [];
}

/** `name=value` of the cookie named, from Set-Cookie. */
function cookieOf(answer: Answer, name: string): string | null {
  const line = setCookies(answer).find((c) => c.startsWith(`${name}=`));
  return line === undefined ? null : (line.split(";")[0] ?? null);
}

interface Started {
  loginCookie: string;
  authorize: URL;
}

async function startLogin(server: AppServer, query = ""): Promise<Started> {
  const answer = await call(server, `/auth/github/login${query}`);
  expect(answer.status).toBe(302);
  const loginCookie = cookieOf(answer, "__Host-phlask-login");
  expect(loginCookie).not.toBeNull();
  return { loginCookie: loginCookie ?? "", authorize: new URL(answer.headers.location ?? "") };
}

/** The person authorizes the app on (fake) GitHub: where GitHub sends the browser back. */
async function authorizeOnGithub(login: string, started: Started): Promise<URL> {
  fake.nextUser = login;
  const answer = await fetch(started.authorize, { redirect: "manual" });
  expect(answer.status).toBe(302);
  return new URL(answer.headers.get("location") ?? "");
}

async function callback(server: AppServer, back: URL, loginCookie: string | null): Promise<Answer> {
  return call(server, `${back.pathname}${back.search}`, {
    headers: loginCookie === null ? {} : { cookie: loginCookie },
  });
}

/** Signs in as `login`: the session cookie (`name=value`). */
async function signInAs(server: AppServer, login: string): Promise<string> {
  const started = await startLogin(server);
  const answer = await callback(
    server,
    await authorizeOnGithub(login, started),
    started.loginCookie,
  );
  expect(answer.status).toBe(303);
  const cookie = cookieOf(answer, "__Host-phlask-session") ?? "";
  sessionIds.push(cookie.split("=")[1] ?? "");
  return cookie;
}

const list = (server: AppServer, cookie?: string) =>
  call(server, "/api/v0/submissions", cookie === undefined ? {} : { headers: { cookie } });

const detailOf = (answer: Answer) => (JSON.parse(answer.text) as { detail?: string }).detail;

describe("sign-in off", () => {
  test("is v0.3.0: the list open under the public name, /auth/ paths are the app's page, no cookie, no CORS", async () => {
    const off = await startServer(false);
    await seed(off);
    const publicList = await list(off);
    const localList = await call(off, "/api/v0/submissions", {
      host: new URL(off.url).host,
    });
    expect(publicList.status).toBe(200);
    expect(publicList.text).toBe(localList.text);
    expect(JSON.parse(publicList.text).submissions.length).toBeGreaterThan(0);
    const id = (JSON.parse(publicList.text) as { submissions: { id: string }[] }).submissions[0]
      ?.id;
    const detail = await call(off, `/api/v0/submissions/${id}`);
    expect(detail.status).toBe(200);
    expect(detail.text).toBe(
      (await call(off, `/api/v0/submissions/${id}`, { host: new URL(off.url).host })).text,
    );
    const authPaths = await Promise.all(
      ["/auth/me", "/auth/github/login", "/auth/github/callback?code=x"].map((pathname) =>
        call(off, pathname, { headers: { origin: "https://www.example.org" } }),
      ),
    );
    for (const answer of authPaths) {
      expect(answer.status).toBe(200);
      expect(answer.text).toBe(INDEX);
    }
    const logout = await call(off, "/auth/logout", { method: "POST" });
    expect(logout.status).toBe(405);
    for (const answer of [publicList, detail, logout, ...authPaths]) {
      expect(setCookies(answer)).toEqual([]);
      expect(Object.keys(answer.headers).filter((h) => h.startsWith("access-control-"))).toEqual(
        [],
      );
    }
  });
});

describe("sign-in on", () => {
  test("the round trip: state and PKCE sent, the cookie's attributes, back to the page asked for", async () => {
    const server = await startServer();
    const started = await startLogin(server, "?return=/review/0123456789abcdef0123");
    const q = started.authorize.searchParams;
    expect(started.authorize.origin).toBe(fake.url);
    expect(started.authorize.pathname).toBe("/login/oauth/authorize");
    expect(q.get("client_id")).toBe(fake.clientId);
    expect(q.get("redirect_uri")).toBe(`${PUBLIC_URL}/auth/github/callback`);
    expect(q.get("code_challenge_method")).toBe("S256");
    expect(q.get("state")).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(q.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(started.authorize.href).not.toContain(CLIENT_SECRET);
    const loginLine = setCookies(await call(server, "/auth/github/login")).join("\n");
    expect(loginLine).toMatch(
      /^__Host-phlask-login=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=600; Secure$/u,
    );

    const back = await authorizeOnGithub("invented-reader", started);
    const requests = fake.tokenRequests.length;
    const answer = await callback(server, back, started.loginCookie);
    expect(answer.status).toBe(303);
    expect(answer.headers.location).toBe("/review/0123456789abcdef0123");
    const lines = setCookies(answer);
    expect(lines).toContainEqual(
      expect.stringMatching(
        /^__Host-phlask-session=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=86400; Secure$/u,
      ),
    );
    // The login cookie is cleared.
    expect(lines).toContainEqual(expect.stringMatching(/^__Host-phlask-login=; .*Max-Age=0/u));
    // The code exchange sent the verifier and the secret in its body, never in its URL.
    const exchange = fake.tokenRequests[requests];
    expect(exchange?.fields.code_verifier).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(exchange?.fields.client_secret).toBe(CLIENT_SECRET);
    expect(exchange?.fields.redirect_uri).toBe(`${PUBLIC_URL}/auth/github/callback`);
    expect(exchange?.url).not.toContain(CLIENT_SECRET);
    expect(exchange?.url).not.toContain("code_verifier");
    const cookie = cookieOf(answer, "__Host-phlask-session") ?? "";
    sessionIds.push(cookie.split("=")[1] ?? "");
    const me = await call(server, "/auth/me", { headers: { cookie } });
    expect(JSON.parse(me.text)).toEqual({
      signedIn: true,
      provider: "github",
      login: "invented-reader",
      name: "Invented reader",
      avatarUrl: "https://avatars.example/u/101",
      role: "read",
      providers: [{ id: "github", loginPath: "/auth/github/login" }],
    });
    // A return path that is not a review page goes to /review.
    const other = await startLogin(server, "?return=https://evil.example/");
    const otherBack = await authorizeOnGithub("invented-reader", other);
    expect((await callback(server, otherBack, other.loginCookie)).headers.location).toBe("/review");
  });

  test("a wrong, missing or reused state, or no login cookie, is refused with no session", async () => {
    const server = await startServer();
    const wrong = await startLogin(server);
    const back = await authorizeOnGithub("invented-reader", wrong);
    back.searchParams.set("state", "x".repeat(43));
    const refusals = [await callback(server, back, wrong.loginCookie)];

    const missing = await startLogin(server);
    const missingBack = await authorizeOnGithub("invented-reader", missing);
    missingBack.searchParams.delete("state");
    refusals.push(await callback(server, missingBack, missing.loginCookie));

    const noCookie = await startLogin(server);
    refusals.push(
      await callback(server, await authorizeOnGithub("invented-reader", noCookie), null),
    );

    const reused = await startLogin(server);
    const reusedBack = await authorizeOnGithub("invented-reader", reused);
    expect((await callback(server, reusedBack, reused.loginCookie)).status).toBe(303);
    refusals.push(await callback(server, reusedBack, reused.loginCookie));

    // GitHub sent the person back with an error.
    const denied = await startLogin(server);
    refusals.push(
      await call(
        server,
        `/auth/github/callback?error=access_denied&state=${denied.authorize.searchParams.get("state")}`,
        {
          headers: { cookie: denied.loginCookie },
        },
      ),
    );
    for (const answer of refusals) {
      expect(answer.status).toBe(400);
      expect(answer.headers["content-type"]).toContain("text/html");
      expect(cookieOf(answer, "__Host-phlask-session")).toBeNull();
    }
  });

  test("read sees the list; no access gets the plain 403; signed out gets 401 with a sign-in hint", async () => {
    const server = await startServer();
    await seed(server);
    const out = await list(server);
    expect(out.status).toBe(401);
    expect(detailOf(out)).toBe(SIGN_IN_NEEDED);
    const reader = await signInAs(server, "invented-reader");
    const seen = await list(server, reader);
    expect(seen.status).toBe(200);
    const id = (JSON.parse(seen.text) as { submissions: { id: string }[] }).submissions[0]?.id;
    expect(
      (await call(server, `/api/v0/submissions/${id}`, { headers: { cookie: reader } })).status,
    ).toBe(200);
    expect((await call(server, `/api/v0/submissions/${id}`)).status).toBe(401);
    const outsider = await signInAs(server, "invented-outsider");
    const refused = await list(server, outsider);
    expect(refused.status).toBe(403);
    expect(detailOf(refused)).toBe(NO_REVIEW_ACCESS);
    // The map's data and suggesting stay open, signed in or not.
    expect((await call(server, "/api/v0/health")).status).toBe(200);
    // Accepting is still the loopback's only, signed in or not.
    const accept = await call(server, `/api/v0/submissions/${id}/accept`, {
      method: "POST",
      headers: { cookie: reader, "content-type": "application/json" },
    });
    expect(accept.status).toBe(403);
  });

  test("a higher review role: read is refused, maintain is let in", async () => {
    const server = await startServer({ reviewRole: "write" });
    expect((await list(server, await signInAs(server, "invented-reader"))).status).toBe(403);
    expect((await list(server, await signInAs(server, "invented-writer"))).status).toBe(200);
  });

  test("the role is cached for 5 minutes, then read again: a person dropped loses the list", async () => {
    const server = await startServer();
    fake.users.set("invented-leaver", {
      id: 104,
      login: "invented-leaver",
      name: null,
      avatar_url: "https://avatars.example/u/104",
    });
    fake.permissions.set("invented-leaver", { permission: "read", role_name: "triage" });
    const cookie = await signInAs(server, "invented-leaver");
    expect((await list(server, cookie)).status).toBe(200);
    fake.permissions.delete("invented-leaver");
    const reads = fake.callsOf("GET", "/collaborators/invented-leaver/permission").length;
    expect((await list(server, cookie)).status).toBe(200);
    expect(fake.callsOf("GET", "/collaborators/invented-leaver/permission").length).toBe(reads);
    clock.advance(ROLE_TTL_MS + 1_000);
    const after = await list(server, cookie);
    expect(after.status).toBe(403);
    expect(detailOf(after)).toBe(NO_REVIEW_ACCESS);
    expect(JSON.parse((await call(server, "/auth/me", { headers: { cookie } })).text).role).toBe(
      "none",
    );
  });

  test("GitHub down when the role is due: refused, kept signed in, and back when GitHub is", async () => {
    const server = await startServer();
    const cookie = await signInAs(server, "invented-reader");
    clock.advance(ROLE_TTL_MS + 1_000);
    fake.fail.permission = { status: 503 };
    const down = await list(server, cookie);
    expect(down.status).toBe(403);
    expect(detailOf(down)).toBe(ROLE_UNAVAILABLE);
    delete fake.fail.permission;
    expect((await list(server, cookie)).status).toBe(200);
  });

  test("an expired user token is refreshed; a refused refresh ends the session", async () => {
    const server = await startServer();
    const cookie = await signInAs(server, "invented-reader");
    const refreshes = () =>
      fake.tokenRequests.filter((r) => r.fields.grant_type === "refresh_token").length;
    const before = refreshes();
    clock.advance(8 * 60 * 60 * 1000);
    expect((await list(server, cookie)).status).toBe(200);
    expect(refreshes()).toBe(before + 1);
    const refresh = fake.tokenRequests.at(-1)?.fields ?? {};
    expect(refresh.client_id).toBe(fake.clientId);
    expect(refresh.refresh_token).toMatch(/^fake-refresh-token-/u);

    fake.revokeRefreshTokens();
    clock.advance(8 * 60 * 60 * 1000);
    const ended = await list(server, cookie);
    expect(ended.status).toBe(401);
    expect(detailOf(ended)).toBe(SIGN_IN_NEEDED);
    expect(
      JSON.parse((await call(server, "/auth/me", { headers: { cookie } })).text).signedIn,
    ).toBe(false);
  });

  test("logout needs the site's own Origin, then ends the session and clears the cookie", async () => {
    const server = await startServer();
    const cookie = await signInAs(server, "invented-reader");
    const refused = await Promise.all(
      [null, "https://evil.example", "https://www.example.org"].map((origin) =>
        call(server, "/auth/logout", {
          method: "POST",
          headers: { cookie, ...(origin === null ? {} : { origin }) },
        }),
      ),
    );
    expect(refused.map((answer) => answer.status)).toEqual([403, 403, 403]);
    expect((await list(server, cookie)).status).toBe(200);
    expect((await call(server, "/auth/logout", { headers: { cookie } })).status).toBe(405);
    const out = await call(server, "/auth/logout", {
      method: "POST",
      headers: { cookie, origin: PUBLIC_URL },
    });
    expect(out.status).toBe(303);
    expect(out.headers.location).toBe("/review");
    expect(setCookies(out)).toContainEqual(
      expect.stringMatching(/^__Host-phlask-session=; .*Max-Age=0/u),
    );
    expect((await list(server, cookie)).status).toBe(401);
  });

  test("/auth/me holds only the safe fields, and sends CORS only to a listed origin", async () => {
    const server = await startServer();
    const out = await call(server, "/auth/me", { headers: { origin: "https://www.example.org" } });
    expect(out.status).toBe(200);
    expect(out.headers["cache-control"]).toBe("no-store");
    expect(JSON.parse(out.text)).toEqual({
      signedIn: false,
      provider: null,
      login: null,
      name: null,
      avatarUrl: null,
      role: null,
      providers: [{ id: "github", loginPath: "/auth/github/login" }],
    });
    expect(Object.keys(out.headers).filter((h) => h.startsWith("access-control-"))).toEqual([]);

    const listed = await startServer({ meOrigins: ["https://www.example.org"] });
    const cookie = await signInAs(listed, "invented-reader");
    const yes = await call(listed, "/auth/me", {
      headers: { cookie, origin: "https://www.example.org" },
    });
    expect(yes.headers["access-control-allow-origin"]).toBe("https://www.example.org");
    expect(yes.headers["access-control-allow-credentials"]).toBe("true");
    expect(yes.headers.vary).toBe("Origin");
    expect(Object.keys(JSON.parse(yes.text)).toSorted()).toEqual([
      "avatarUrl",
      "login",
      "name",
      "provider",
      "providers",
      "role",
      "signedIn",
    ]);
    const pre = await call(listed, "/auth/me", {
      method: "OPTIONS",
      headers: { origin: "https://www.example.org" },
    });
    expect(pre.status).toBe(204);
    expect(pre.headers["access-control-allow-methods"]).toBe("GET");
    const no = await call(listed, "/auth/me", {
      headers: { cookie, origin: "https://evil.example" },
    });
    expect(Object.keys(no.headers).filter((h) => h.startsWith("access-control-"))).toEqual([]);
    // The list itself sends no CORS headers to anyone.
    const listAnswer = await call(listed, "/api/v0/submissions", {
      headers: { cookie, origin: "https://www.example.org" },
    });
    expect(Object.keys(listAnswer.headers).filter((h) => h.startsWith("access-control-"))).toEqual(
      [],
    );
  });

  test("a signed-in person's suggestion stays anonymous: nothing of them in its commit or the API's answer", async () => {
    const server = await startServer();
    const cookie = await signInAs(server, "invented-reader");
    const record = {
      ...structuredClone(SAMPLE_RESOURCES[0]),
      id: 2_100_000_101,
      name: "Invented anonymous place",
    };
    const sent = await call(server, "/api/v0/submissions", {
      method: "POST",
      headers: {
        cookie,
        "content-type": "application/json",
        "x-phlask-form-age": "5000",
        "idempotency-key": crypto.randomUUID(),
      },
      body: JSON.stringify({ changes: [{ op: "upsert", sheet: "resources", record }] }),
    });
    expect(sent.status).toBe(201);
    const id = (JSON.parse(sent.text) as { submission: { id: string } }).submission.id;
    const ref = spawnSync(
      "git",
      [`--git-dir=${repo.gitDir}`, "for-each-ref", "--format=%(refname)", "refs/heads/gitsheets/"],
      { encoding: "utf8" },
    )
      .stdout.split("\n")
      .find((line) => line.endsWith(`/${id}`));
    expect(ref).toBeDefined();
    const commit = spawnSync(
      "git",
      [`--git-dir=${repo.gitDir}`, "log", "-1", "--format=%an%n%ae%n%cn%n%ce%n%B", ref ?? ""],
      { encoding: "utf8" },
    ).stdout;
    const detail = await call(server, `/api/v0/submissions/${id}`, { headers: { cookie } });
    expect(detail.status).toBe(200);
    for (const text of [commit, sent.text, detail.text]) {
      for (const who of ["invented-reader", "Invented reader", "github-101", "avatars.example"]) {
        expect(text).not.toContain(who);
      }
    }
    expect(commit.trim()).not.toBe("");
  });

  test("the loopback local-maintainer rule still works with sign-in on", async () => {
    const server = await startServer();
    const local = await call(server, "/api/v0/submissions", { host: new URL(server.url).host });
    expect(local.status).toBe(200);
    // But not under the public name, even from the loopback.
    expect((await list(server)).status).toBe(401);
  });

  test("the seam: a stub provider's session, its role from a stub resolver, no GitHub token, sees the list", async () => {
    const stub: IdentityProvider = {
      id: "stub",
      authorizeUrl: ({ state }) => `https://idp.example/authorize?state=${state}`,
      finish: async () => ({
        identity: {
          provider: "stub",
          subject: "person-1",
          login: null,
          displayName: "An invented person",
          avatarUrl: null,
        },
        credentials: undefined,
      }),
    };
    const seen: unknown[] = [];
    const resolver: RoleResolver = {
      resolve: async (session) => {
        seen.push(session.credentials);
        return { role: "triage" };
      },
    };
    const server = await startServer({ providers: [stub], roles: { stub: resolver } });
    const login = await call(server, "/auth/stub/login");
    const state = new URL(login.headers.location ?? "").searchParams.get("state");
    const back = await call(server, `/auth/stub/callback?code=any&state=${state}`, {
      headers: { cookie: cookieOf(login, "__Host-phlask-login") ?? "" },
    });
    expect(back.status).toBe(303);
    const cookie = cookieOf(back, "__Host-phlask-session") ?? "";
    sessionIds.push(cookie.split("=")[1] ?? "");
    expect((await list(server, cookie)).status).toBe(200);
    expect(seen).toEqual([undefined]);
    expect(
      JSON.parse((await call(server, "/auth/me", { headers: { cookie } })).text),
    ).toMatchObject({
      provider: "stub",
      role: "triage",
    });
    // No GitHub call was made for it.
    expect(fake.calls.some((c) => c.rest.includes("person-1"))).toBe(false);
  });

  test("a loopback http public address gets plain cookies, not __Host- or Secure", async () => {
    const server = await startServer({ publicUrl: "http://127.0.0.1:4174" });
    const answer = await call(server, "/auth/github/login");
    const line = setCookies(answer)[0] ?? "";
    expect(line).toMatch(/^phlask-login=/u);
    expect(line).not.toContain("Secure");
  });
});

describe("the server refuses to start, naming the setting, never the secret", () => {
  const files = path.join(scratch, "secrets");
  mkdirSync(files, { recursive: true });
  const file = (name: string, text: string) => {
    const where = path.join(files, name);
    writeFileSync(where, text, { mode: 0o600 });
    return where;
  };
  const clientSecret = file("client-secret", `${CLIENT_SECRET}\n`);
  const sessionSecret = file("session-secret", `${SESSION_SECRET}\n`);
  const SHORT = `short-${crypto.randomUUID().slice(0, 8)}`;
  const NOT_A_KEY = `not-a-key-${crypto.randomUUID()}`;
  const base = {
    PHLASK_DATA_UPSTREAM: `git@github.com:${REPO}.git`,
    PHLASK_ALLOWED_HOSTS: HOST,
    PHLASK_PUBLIC_URL: PUBLIC_URL,
    PHLASK_AUTH_PROVIDERS: "github",
    PHLASK_AUTH_GITHUB_CLIENT_ID: "Iv1.inventedclientid",
    PHLASK_AUTH_GITHUB_CLIENT_SECRET_FILE: clientSecret,
    PHLASK_AUTH_SESSION_SECRET_FILE: sessionSecret,
  };
  const run = (env: Record<string, string>) =>
    spawnSync("bun", ["scripts/serve.ts"], {
      cwd: projectRoot,
      encoding: "utf8",
      timeout: 30_000,
      env: {
        PATH: process.env.PATH ?? "",
        HOME: process.env.HOME ?? "",
        PHLASK_DATA_DIR: path.join(scratch, "refused"),
        ...base,
        ...env,
      },
    });

  test("each refusal", () => {
    const refusals: [Record<string, string>, RegExp][] = [
      [
        { PHLASK_AUTH_GITHUB_CLIENT_SECRET_FILE: path.join(files, "missing") },
        /PHLASK_AUTH_GITHUB_CLIENT_SECRET_FILE: the file .*missing cannot be read/u,
      ],
      [
        { PHLASK_AUTH_SESSION_SECRET_FILE: file("short", SHORT) },
        /PHLASK_AUTH_SESSION_SECRET_FILE: the file .*short holds fewer than 32 characters/u,
      ],
      [
        { PHLASK_AUTH_SESSION_SECRET_FILE: file("empty", " \n") },
        /PHLASK_AUTH_SESSION_SECRET_FILE: the file .*empty is empty/u,
      ],
      [{ PHLASK_ALLOWED_HOSTS: "other.example.org" }, /not in PHLASK_ALLOWED_HOSTS/u],
      [{ PHLASK_AUTH_PROVIDERS: "entra" }, /PHLASK_AUTH_PROVIDERS names "entra"/u],
      [
        {
          PHLASK_DATA_SYNC: "on",
          PHLASK_DATA_PULL_REQUESTS: "on",
          PHLASK_GITHUB_APP_ID: "123456",
          PHLASK_GITHUB_APP_PRIVATE_KEY_FILE: file("bad.pem", NOT_A_KEY),
        },
        /PHLASK_GITHUB_APP_PRIVATE_KEY_FILE: the file .*bad.pem holds no usable key/u,
      ],
      [
        {
          PHLASK_DATA_SYNC: "on",
          PHLASK_DATA_PULL_REQUESTS: "on",
          PHLASK_GITHUB_APP_ID: "123456",
          PHLASK_GITHUB_APP_PRIVATE_KEY_FILE: path.join(files, "no.pem"),
        },
        /PHLASK_GITHUB_APP_PRIVATE_KEY_FILE: the file .*no.pem cannot be read/u,
      ],
      [
        {
          PHLASK_DATA_SYNC: "on",
          PHLASK_DATA_PULL_REQUESTS: "on",
          PHLASK_GITHUB_APP_ID: "123456",
          PHLASK_GITHUB_APP_PRIVATE_KEY_FILE: path.join(files, "no.pem"),
          PHLASK_DATA_GITHUB_TOKEN_FILE: clientSecret,
        },
        /both PHLASK_DATA_GITHUB_TOKEN_FILE and the GitHub App/u,
      ],
    ];
    for (const [env, message] of refusals) {
      const result = run(env);
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(message);
      const out = `${result.stdout}${result.stderr}`;
      for (const secret of [CLIENT_SECRET, SESSION_SECRET, SHORT, NOT_A_KEY]) {
        expect(out).not.toContain(secret);
      }
    }
  });
});

test("no secret is in a log, a body, or GitHub's calls but where it belongs", () => {
  const secrets = [CLIENT_SECRET, SESSION_SECRET, ...fake.issued, ...sessionIds].filter(
    (s) => s.length > 8,
  );
  expect(fake.issued.length).toBeGreaterThan(10);
  expect(sessionIds.length).toBeGreaterThan(5);
  expect(allBodies.length).toBeGreaterThan(30);
  expect(allLogs.some((line) => line.startsWith("sign-in:"))).toBe(true);
  for (const secret of secrets) {
    for (const text of [...allLogs, ...allBodies]) {
      expect(text).not.toContain(secret);
    }
  }
  // The client secret travels in the token calls' bodies only.
  for (const each of fake.calls) {
    if (!each.path.startsWith("/login/oauth/access_token")) {
      expect(each.rest).not.toContain(CLIENT_SECRET);
    }
  }
});
