// A stand-in for GitHub's pull requests API, on 127.0.0.1, for the pull
// request tests (specs/behaviors/pull-requests.md). It records every call,
// keeps pull requests in memory, reads each head's commit from a local bare
// repository standing in for the data repository, and can be told to fail
// (any status, any headers) or to be down. Invented data only.
//
// For sign-in and the GitHub App (specs/behaviors/sign-in.md) it also plays
// GitHub's web flow (the authorize redirect, the code exchange with PKCE and
// the client secret, the refresh), `GET /user`, the collaborator permission
// endpoint, the installation lookup and the installation token mint (the
// JWT's signature checked with a public key the test makes), each of which
// can be told to fail (`fail`). Its clock is the test's (`now`).
//
// Permissions as GitHub enforced them on 2026-12-23: a mint asking for more
// than the installation grants is refused with 422, and opening a pull
// request with a token that cannot read the branches (an installation token
// without Contents: read, or any token while `refsUnreadable` is set) is
// refused with "422 Validation Failed (not all refs are readable)".

import { type KeyObject, createHash, verify } from "node:crypto";
import { type Server } from "bun";

export interface FakeCall {
  method: string;
  path: string;
  query: Record<string, string>;
  body: unknown;
  /** The Authorization header as sent. */
  authorization: string | null;
  /** Everything else about the call, as text: the URL, the other headers, the body. */
  rest: string;
}

export interface FakePull {
  number: number;
  state: "open" | "closed";
  merged: boolean;
  merged_at: string | null;
  title: string;
  body: string;
  maintainer_can_modify: boolean;
  html_url: string;
  head: { ref: string; sha: string; repo: { full_name: string } };
  base: { ref: string };
}

export interface FakeAnswer {
  status: number;
  headers?: Record<string, string>;
  body?: unknown;
}

/** The calls that can be told to fail one by one. */
export type FakeRoute =
  | "authorize"
  | "token"
  | "refresh"
  | "user"
  | "permission"
  | "installation"
  | "mint";

export interface FakeUser {
  id: number;
  login: string;
  name: string | null;
  avatar_url: string;
}

/** A permission's level: none 0, read 1, write 2. */
const level = (value: string | undefined): number => ["read", "write"].indexOf(value ?? "") + 1;

/** A user access token lasts 8 hours, a refresh token about 6 months (GitHub's documented values). */
export const USER_TOKEN_SECONDS = 28_800;
export const REFRESH_TOKEN_SECONDS = 15_897_600;

export class FakeGithub {
  readonly repo: string;
  /** The app's registration, as the test sets it. */
  clientId = "";
  clientSecret = "";
  appId = "";
  appPublicKey: KeyObject | null = null;
  readonly installationId = 4242;
  /** What the installation grants; a mint asking for more is refused with 422. */
  installationPermissions: Record<string, "read" | "write"> = {
    metadata: "read",
    contents: "read",
    pull_requests: "write",
  };
  /** Every open is refused as if the token could not read the branches (a token file without Contents: read). */
  refsUnreadable = false;
  /** The fake's clock: token expiry. */
  now: () => number = () => Date.now();
  /** People, by login. */
  readonly users = new Map<string, FakeUser>();
  /** Their access to the repository, by login; absent: not a collaborator (404). */
  readonly permissions = new Map<string, { permission: string; role_name: string }>();
  /** Who authorizes the app at the next authorize redirect. */
  nextUser: string | null = null;
  /** Answer these calls with this while set. */
  readonly fail: Partial<Record<FakeRoute, FakeAnswer>> = {};
  /** The code exchanges and refreshes as sent: their form fields, and the URL they were sent to. */
  readonly tokenRequests: { url: string; fields: Record<string, string> }[] = [];
  /** The installation token mints' bodies. */
  readonly mints: unknown[] = [];
  /** Every token handed out, for the tests' "never shown" checks. */
  readonly issued: string[] = [];
  readonly #codes = new Map<
    string,
    { login: string; challenge: string; method: string; redirectUri: string }
  >();
  readonly #access = new Map<string, { login: string; expiresAt: number; pair: number }>();
  readonly #refresh = new Map<string, { login: string; expiresAt: number; pair: number }>();
  readonly #installationTokens = new Map<
    string,
    { expiresAt: number; permissions: Record<string, string> }
  >();
  #pairs = 0;
  readonly calls: FakeCall[] = [];
  readonly pulls: FakePull[] = [];
  readonly comments: { number: number; body: string }[] = [];
  /** Answers every call with this while set. */
  failAll: FakeAnswer | null = null;
  /** Answers the next calls with these, in turn, before anything else. */
  readonly next: FakeAnswer[] = [];
  /** Opens the pull request, then answers 422 as if one already existed (an answer lost). */
  createThen422 = false;
  /** Answers every open with 422 and opens nothing. */
  refuseCreate = false;
  #server: Server<undefined> | null = null;
  #port = 0;
  #numbers = 0;
  readonly #headOf: (branch: string) => string | null;

  constructor(repo: string, headOf: (branch: string) => string | null) {
    this.repo = repo;
    this.#headOf = headOf;
  }

  get url(): string {
    return `http://127.0.0.1:${this.#port}`;
  }

  start(): this {
    this.#server = Bun.serve({
      hostname: "127.0.0.1",
      port: this.#port,
      fetch: (request) => this.#answer(request),
    });
    this.#port = this.#server.port ?? 0;
    return this;
  }

  /** Nothing listens: calls fail to connect. */
  down(): void {
    void this.#server?.stop(true);
    this.#server = null;
  }

  up(): void {
    this.start();
  }

  stop(): void {
    this.down();
  }

  /** A person closes (or merges) a pull request on GitHub. */
  close(number: number, merged = false): void {
    const pr = this.pulls.find((p) => p.number === number);
    if (pr === undefined) {
      throw new Error(`no pull request #${number}`);
    }
    pr.state = "closed";
    pr.merged = merged;
    pr.merged_at = merged ? "2026-12-23T12:00:00Z" : null;
  }

  /** The pull requests opened for a head branch. */
  pullsFor(branch: string): FakePull[] {
    return this.pulls.filter((p) => p.head.ref === branch);
  }

  callsOf(method: string, pathEnd: string): FakeCall[] {
    return this.calls.filter((c) => c.method === method && c.path.endsWith(pathEnd));
  }

  /** Every refresh token stops working (as if the person revoked the app). */
  revokeRefreshTokens(): void {
    this.#refresh.clear();
  }

  /** Whether an installation token is one the fake minted and still good. */
  isInstallationToken(token: string): boolean {
    const found = this.#installationTokens.get(token);
    return found !== undefined && found.expiresAt > this.now();
  }

  /** Whether a call's token cannot read the branches: GitHub's "not all refs are readable". */
  #cannotReadRefs(authorization: string | null): boolean {
    if (this.refsUnreadable) {
      return true;
    }
    const token = /^Bearer (.+)$/u.exec(authorization ?? "")?.[1] ?? "";
    const installation = this.#installationTokens.get(token);
    return installation !== undefined && installation.permissions.contents === undefined;
  }

  #issue(login: string): Record<string, unknown> {
    this.#pairs += 1;
    const access = `fake-user-token-${crypto.randomUUID()}`;
    const refresh = `fake-refresh-token-${crypto.randomUUID()}`;
    this.issued.push(access, refresh);
    this.#access.set(access, {
      login,
      expiresAt: this.now() + USER_TOKEN_SECONDS * 1000,
      pair: this.#pairs,
    });
    this.#refresh.set(refresh, {
      login,
      expiresAt: this.now() + REFRESH_TOKEN_SECONDS * 1000,
      pair: this.#pairs,
    });
    return {
      access_token: access,
      expires_in: USER_TOKEN_SECONDS,
      refresh_token: refresh,
      refresh_token_expires_in: REFRESH_TOKEN_SECONDS,
      scope: "",
      token_type: "bearer",
    };
  }

  /** The login a Bearer user token belongs to, while it is good. */
  #userOf(authorization: string | null): string | null {
    const token = /^Bearer (.+)$/u.exec(authorization ?? "")?.[1] ?? "";
    const found = this.#access.get(token);
    return found !== undefined && found.expiresAt > this.now() ? found.login : null;
  }

  /** Whether a Bearer JWT is the app's: RS256, signed with its key, `iss` its id, in date. */
  #isAppJwt(authorization: string | null): boolean {
    const jwt = /^Bearer (.+)$/u.exec(authorization ?? "")?.[1] ?? "";
    const [header, payload, signature] = jwt.split(".");
    if (this.appPublicKey === null || !header || !payload || !signature) {
      return false;
    }
    const ok = verify(
      "sha256",
      Buffer.from(`${header}.${payload}`),
      this.appPublicKey,
      Buffer.from(signature, "base64url"),
    );
    if (!ok) {
      return false;
    }
    const head = JSON.parse(Buffer.from(header, "base64url").toString("utf8")) as { alg?: string };
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      iat?: number;
      exp?: number;
      iss?: string;
    };
    const now = Math.floor(this.now() / 1000);
    return (
      head.alg === "RS256" &&
      claims.iss === this.appId &&
      typeof claims.iat === "number" &&
      typeof claims.exp === "number" &&
      claims.iat <= now + 60 &&
      claims.exp > now &&
      claims.exp - claims.iat <= 11 * 60
    );
  }

  /** The sign-in and app routes; `null` when the request is none of them. */
  #answerApp(request: Request, url: URL, text: string, body: unknown): Response | null {
    const authorization = request.headers.get("authorization");
    const base = `/repos/${this.repo}`;
    const route: FakeRoute | null =
      request.method === "GET" && url.pathname === "/login/oauth/authorize"
        ? "authorize"
        : request.method === "POST" && url.pathname === "/login/oauth/access_token"
          ? new URLSearchParams(text).get("grant_type") === "refresh_token"
            ? "refresh"
            : "token"
          : request.method === "GET" && url.pathname === "/user"
            ? "user"
            : request.method === "GET" &&
                url.pathname.startsWith(`${base}/collaborators/`) &&
                url.pathname.endsWith("/permission")
              ? "permission"
              : request.method === "GET" && url.pathname === `${base}/installation`
                ? "installation"
                : request.method === "POST" &&
                    /^\/app\/installations\/\d+\/access_tokens$/u.test(url.pathname)
                  ? "mint"
                  : null;
    if (route === null) {
      return null;
    }
    const canned = this.fail[route];
    if (canned !== undefined) {
      return Response.json(canned.body ?? { message: "canned" }, {
        status: canned.status,
        headers: canned.headers,
      });
    }
    switch (route) {
      case "authorize": {
        const q = url.searchParams;
        const redirect = q.get("redirect_uri") ?? "";
        if (q.get("client_id") !== this.clientId || this.nextUser === null || redirect === "") {
          return new Response("no such app, or nobody to sign in", { status: 404 });
        }
        const code = `fake-code-${crypto.randomUUID()}`;
        this.#codes.set(code, {
          login: this.nextUser,
          challenge: q.get("code_challenge") ?? "",
          method: q.get("code_challenge_method") ?? "",
          redirectUri: redirect,
        });
        const back = new URL(redirect);
        back.searchParams.set("code", code);
        back.searchParams.set("state", q.get("state") ?? "");
        return new Response(null, { status: 302, headers: { location: back.href } });
      }
      case "token":
      case "refresh": {
        const fields = Object.fromEntries(new URLSearchParams(text));
        this.tokenRequests.push({ url: request.url, fields });
        if (fields.client_id !== this.clientId || fields.client_secret !== this.clientSecret) {
          return Response.json({ error: "incorrect_client_credentials" });
        }
        if (route === "refresh") {
          const found = this.#refresh.get(fields.refresh_token ?? "");
          this.#refresh.delete(fields.refresh_token ?? "");
          if (found === undefined || found.expiresAt <= this.now()) {
            return Response.json({ error: "bad_refresh_token" });
          }
          // The old pair stops working.
          for (const [token, access] of this.#access) {
            if (access.pair === found.pair) {
              this.#access.delete(token);
            }
          }
          return Response.json(this.#issue(found.login));
        }
        const code = this.#codes.get(fields.code ?? "");
        this.#codes.delete(fields.code ?? "");
        const challenge = createHash("sha256")
          .update(fields.code_verifier ?? "")
          .digest("base64url");
        if (
          code === undefined ||
          code.redirectUri !== fields.redirect_uri ||
          code.method !== "S256" ||
          code.challenge !== challenge
        ) {
          return Response.json({ error: "bad_verification_code" });
        }
        return Response.json(this.#issue(code.login));
      }
      case "user": {
        const login = this.#userOf(authorization);
        const user = login === null ? undefined : this.users.get(login);
        return user === undefined
          ? Response.json({ message: "Bad credentials" }, { status: 401 })
          : Response.json(user);
      }
      case "permission": {
        if (this.#userOf(authorization) === null) {
          return Response.json({ message: "Bad credentials" }, { status: 401 });
        }
        const login = decodeURIComponent(url.pathname.split("/").at(-2) ?? "");
        const access = this.permissions.get(login);
        return access === undefined
          ? Response.json({ message: "Not Found" }, { status: 404 })
          : Response.json({ ...access, user: { login } });
      }
      case "installation":
        return this.#isAppJwt(authorization)
          ? Response.json({ id: this.installationId, app_id: Number(this.appId) })
          : Response.json({ message: "A JSON web token could not be decoded" }, { status: 401 });
      case "mint": {
        if (!this.#isAppJwt(authorization)) {
          return Response.json(
            { message: "A JSON web token could not be decoded" },
            { status: 401 },
          );
        }
        if (url.pathname !== `/app/installations/${this.installationId}/access_tokens`) {
          return Response.json({ message: "Not Found" }, { status: 404 });
        }
        this.mints.push(body);
        const granted = this.installationPermissions;
        const asked =
          (body as { permissions?: Record<string, string> } | null)?.permissions ?? granted;
        if (Object.entries(asked).some(([name, value]) => level(granted[name]) < level(value))) {
          return Response.json(
            { message: "The permissions requested are not granted to this installation." },
            { status: 422 },
          );
        }
        const token = `fake-installation-token-${crypto.randomUUID()}`;
        const expiresAt = this.now() + 60 * 60 * 1000;
        this.issued.push(token);
        this.#installationTokens.set(token, { expiresAt, permissions: { ...asked } });
        return Response.json(
          { token, expires_at: new Date(expiresAt).toISOString().replace(/\.\d{3}Z$/u, "Z") },
          { status: 201 },
        );
      }
      default:
        return null;
    }
  }

  async #answer(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const text = await request.text();
    let body: unknown = null;
    try {
      body = text === "" ? null : JSON.parse(text);
    } catch {
      body = text;
    }
    const others = [...request.headers.entries()]
      .filter(([name]) => name !== "authorization")
      .map(([name, value]) => `${name}: ${value}`)
      .join("\n");
    this.calls.push({
      method: request.method,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      body,
      authorization: request.headers.get("authorization"),
      rest: `${request.url}\n${others}\n${text}`,
    });
    const app = this.#answerApp(request, url, text, body);
    if (app !== null) {
      return app;
    }
    const canned = this.next.shift() ?? this.failAll;
    if (canned !== null && canned !== undefined) {
      return Response.json(canned.body ?? { message: "canned" }, {
        status: canned.status,
        headers: canned.headers,
      });
    }
    const base = `/repos/${this.repo}`;
    if (!url.pathname.startsWith(`${base}/`)) {
      return Response.json({ message: "Not Found" }, { status: 404 });
    }
    const rest = url.pathname.slice(base.length);
    const owner = this.repo.split("/")[0];

    if (request.method === "GET" && rest === "/pulls") {
      this.#closeDeletedHeads();
      const state = url.searchParams.get("state") ?? "open";
      const baseRef = url.searchParams.get("base");
      const head = url.searchParams.get("head");
      const list = this.pulls.filter(
        (p) =>
          (state === "all" || p.state === state) &&
          (baseRef === null || p.base.ref === baseRef) &&
          (head === null || `${owner}:${p.head.ref}` === head),
      );
      return Response.json(list);
    }
    if (request.method === "POST" && rest === "/pulls") {
      const input = body as {
        title: string;
        body: string;
        head: string;
        base: string;
        maintainer_can_modify: boolean;
      };
      if (this.#cannotReadRefs(request.headers.get("authorization"))) {
        return Response.json(
          {
            message: "Validation Failed",
            errors: [
              { resource: "PullRequest", code: "custom", message: "not all refs are readable" },
            ],
            documentation_url: "https://docs.github.com/rest/pulls/pulls#create-a-pull-request",
            status: "422",
          },
          { status: 422 },
        );
      }
      const exists = this.pulls.some((p) => p.state === "open" && p.head.ref === input.head);
      const sha = this.#headOf(input.head);
      if (this.refuseCreate || exists || sha === null) {
        return Response.json(
          { message: "Validation Failed", errors: [{ message: "A pull request already exists." }] },
          { status: 422 },
        );
      }
      this.#numbers += 1;
      const pr: FakePull = {
        number: this.#numbers,
        state: "open",
        merged: false,
        merged_at: null,
        title: input.title,
        body: input.body,
        maintainer_can_modify: input.maintainer_can_modify,
        html_url: `https://github.com/${this.repo}/pull/${this.#numbers}`,
        head: { ref: input.head, sha, repo: { full_name: this.repo } },
        base: { ref: input.base },
      };
      this.pulls.push(pr);
      if (this.createThen422) {
        return Response.json({ message: "Validation Failed" }, { status: 422 });
      }
      return Response.json(pr, { status: 201 });
    }
    const patch = /^\/pulls\/(\d+)$/u.exec(rest);
    if (request.method === "PATCH" && patch !== null) {
      const pr = this.pulls.find((p) => p.number === Number(patch[1]));
      if (pr === undefined) {
        return Response.json({ message: "Not Found" }, { status: 404 });
      }
      if ((body as { state?: string }).state === "closed") {
        pr.state = "closed";
      }
      return Response.json(pr);
    }
    const comment = /^\/issues\/(\d+)\/comments$/u.exec(rest);
    if (request.method === "POST" && comment !== null) {
      this.comments.push({ number: Number(comment[1]), body: (body as { body: string }).body });
      return Response.json({ id: this.comments.length }, { status: 201 });
    }
    return Response.json({ message: "Not Found" }, { status: 404 });
  }

  /** GitHub closes an open pull request whose head branch is deleted. */
  #closeDeletedHeads(): void {
    for (const pr of this.pulls) {
      if (pr.state === "open" && this.#headOf(pr.head.ref) === null) {
        pr.state = "closed";
      }
    }
  }
}
