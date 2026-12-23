// Sign-in on the app server, when PHLASK_AUTH_PROVIDERS is set: sessions,
// the /auth routes, /auth/me, and the access check `authorize` asks for the
// waiting list. See specs/behaviors/sign-in.md.
//
// Provider-neutral. A provider (`IdentityProvider`) starts and finishes a
// sign-in and refreshes its own credentials; a `RoleResolver` turns a
// session into a role on the data repository. GitHub is the only one of
// each (server/github-sign-in.ts). Nothing here reads a provider's
// credentials: they ride in the session as `unknown`.
//
// The cookie holds a random id and nothing else; the store keeps the
// session under an HMAC of that id with the session secret, so a store's
// contents hold no usable cookie. The store is in memory: a restart signs
// everyone out. `SessionStore` is the seam for one on the volume.

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { type IncomingMessage, type ServerResponse } from "node:http";
import { isLoopbackHost, isSameOrigin } from "gitsheets-api";
import { type RepositoryRole } from "./settings.ts";

/** A role on the data repository; `none` is below them all. */
export type Role = "none" | RepositoryRole;
export const ROLE_ORDER: readonly Role[] = ["none", "read", "triage", "write", "maintain", "admin"];

/** Whether `role` is `needed` or above it. */
export function meetsRole(role: Role, needed: Role): boolean {
  return ROLE_ORDER.indexOf(role) >= ROLE_ORDER.indexOf(needed) && role !== "none";
}

/** Who a session is, the same shape for every provider. */
export interface Identity {
  /** The provider's id, such as `github`. */
  provider: string;
  /** The provider's stable id for the person (GitHub: the numeric user id). */
  subject: string;
  /** A handle, when the provider has one (GitHub: the login). */
  login: string | null;
  displayName: string;
  avatarUrl: string | null;
}

export interface Session {
  identity: Identity;
  role: Role;
  /** When the role was read, in epoch ms; `-Infinity`: never, read it at the next request. */
  roleReadAt: number;
  createdAt: number;
  expiresAt: number;
  /** The provider's own credentials. Only the provider's module reads them. */
  credentials: unknown;
}

/** Where sessions are kept, by key (an HMAC of the cookie's id). */
export interface SessionStore {
  get(key: string): Promise<Session | undefined>;
  set(key: string, session: Session): Promise<void>;
  delete(key: string): Promise<void>;
}

/** Sessions in memory: lost when the server stops. */
export class MemorySessionStore implements SessionStore {
  readonly #sessions = new Map<string, Session>();
  readonly #now: () => number;
  constructor(now: () => number = () => Date.now()) {
    this.#now = now;
  }
  get size(): number {
    return this.#sessions.size;
  }
  async get(key: string): Promise<Session | undefined> {
    const session = this.#sessions.get(key);
    if (session !== undefined && session.expiresAt <= this.#now()) {
      this.#sessions.delete(key);
      return undefined;
    }
    return session;
  }
  async set(key: string, session: Session): Promise<void> {
    for (const [other, kept] of this.#sessions) {
      if (kept.expiresAt <= this.#now()) {
        this.#sessions.delete(other);
      }
    }
    this.#sessions.set(key, session);
  }
  async delete(key: string): Promise<void> {
    this.#sessions.delete(key);
  }
}

/** The provider refused the credentials (a refused code, refresh or token): sign in again. */
export class SessionEnded extends Error {
  override name = "SessionEnded";
}

/** The provider could not be reached, or answered with a server error. */
export class ProviderUnavailable extends Error {
  override name = "ProviderUnavailable";
}

/** A sign-in provider (specs/behaviors/sign-in.md § Seams for other providers). */
export interface IdentityProvider {
  readonly id: string;
  /** Where to send the browser to sign in. */
  authorizeUrl(input: { state: string; codeChallenge: string; redirectUri: string }): string;
  /** The callback's code to an identity and the provider's credentials. Throws `SessionEnded` or `ProviderUnavailable`. */
  finish(input: {
    code: string;
    verifier: string;
    redirectUri: string;
  }): Promise<{ identity: Identity; credentials: unknown }>;
  /** Fresh credentials for old ones. Throws `SessionEnded` when the provider refuses. */
  refresh?(credentials: unknown): Promise<unknown>;
}

/** A session to its role on the data repository. Throws `SessionEnded` or `ProviderUnavailable`. */
export interface RoleResolver {
  resolve(session: Readonly<Session>): Promise<{ role: Role; credentials?: unknown }>;
}

/** What the sign-in knows of a request, for `authorize` and /auth/me. */
export type Access =
  | { kind: "signed-out" }
  | { kind: "signed-in"; identity: Identity; role: Role }
  /** Signed in, but the role is due to be read again and could not be. */
  | { kind: "unavailable"; identity: Identity; role: Role };

/** How long a role is used before it is read again. */
export const ROLE_TTL_MS = 5 * 60 * 1000;
/** How long a session lasts from sign-in. */
export const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
/** How long a started sign-in waits for its callback. */
export const LOGIN_TTL_MS = 10 * 60 * 1000;
/** At most this many sign-ins wait at once; the oldest are dropped. */
export const MAX_PENDING_LOGINS = 1000;

export const SIGN_IN_PREFIX = "/auth/";
export const ME_PATH = "/auth/me";
export const LOGOUT_PATH = "/auth/logout";

export interface SignInOptions {
  providers: readonly IdentityProvider[];
  /** The role resolver for each provider, by its id. */
  roles: Readonly<Record<string, RoleResolver>>;
  /** The least role that sees the waiting list. */
  reviewRole: RepositoryRole;
  /** `PHLASK_PUBLIC_URL`, without a trailing slash. */
  publicUrl: string;
  sessionSecret: string;
  /** Origins allowed to read /auth/me from a browser. */
  meOrigins?: readonly string[];
  store?: SessionStore;
  now?: () => number;
  log?: (line: string) => void;
}

interface PendingLogin {
  provider: string;
  state: string;
  verifier: string;
  returnTo: string;
  expiresAt: number;
}

const RETURN_PATH = /^\/review(?:\/[0-9a-f]{20})?$/u;

function randomToken(): string {
  return randomBytes(32).toString("base64url");
}

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

function cookiesOf(request: IncomingMessage): Map<string, string> {
  const cookies = new Map<string, string>();
  for (const part of (request.headers.cookie ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0) {
      const name = part.slice(0, at).trim();
      if (!cookies.has(name)) {
        cookies.set(name, part.slice(at + 1).trim());
      }
    }
  }
  return cookies;
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** A short plain page, for the callback's refusals. */
function sendPage(
  response: ServerResponse,
  status: number,
  message: string,
  headers: Record<string, string | string[]> = {},
): void {
  response.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...headers,
  });
  response.end(
    `<!doctype html><html lang="en"><meta charset="utf-8"><title>Sign-in</title>` +
      `<main><p>${escapeHtml(message)}</p><p><a href="/review">Back to the suggestions</a></p></main></html>\n`,
  );
}

function sendText(response: ServerResponse, status: number, text: string, headers = {}): void {
  response.writeHead(status, {
    "content-type": "text/plain; charset=utf-8",
    "cache-control": "no-store",
    ...headers,
  });
  response.end(`${text}\n`);
}

export class SignIn {
  readonly reviewRole: RepositoryRole;
  readonly #providers: Map<string, IdentityProvider>;
  readonly #roles: Readonly<Record<string, RoleResolver>>;
  readonly #publicUrl: string;
  readonly #publicOrigin: string;
  readonly #secret: string;
  readonly #meOrigins: Set<string>;
  readonly #store: SessionStore;
  readonly #now: () => number;
  readonly #log: (line: string) => void;
  readonly #secure: boolean;
  readonly #pending = new Map<string, PendingLogin>();
  /** Role reads under way, by session key: one at a time, since a refresh retires the old token. */
  readonly #reading = new Map<string, Promise<Access>>();

  constructor(options: SignInOptions) {
    this.reviewRole = options.reviewRole;
    this.#providers = new Map(options.providers.map((provider) => [provider.id, provider]));
    this.#roles = options.roles;
    this.#publicUrl = options.publicUrl.replace(/\/+$/u, "");
    this.#publicOrigin = new URL(this.#publicUrl).origin;
    this.#secret = options.sessionSecret;
    this.#meOrigins = new Set(options.meOrigins ?? []);
    this.#now = options.now ?? (() => Date.now());
    this.#store = options.store ?? new MemorySessionStore(this.#now);
    this.#log = options.log ?? (() => {});
    // __Host- and Secure need https; a loopback http address (a contributor's machine) gets neither.
    this.#secure = new URL(this.#publicUrl).protocol === "https:";
  }

  get sessionCookie(): string {
    return this.#secure ? "__Host-phlask-session" : "phlask-session";
  }

  get loginCookie(): string {
    return this.#secure ? "__Host-phlask-login" : "phlask-login";
  }

  #key(kind: string, id: string): string {
    return createHmac("sha256", this.#secret).update(`${kind}\0${id}`).digest("hex");
  }

  #cookie(name: string, value: string, maxAgeSeconds: number): string {
    return [
      `${name}=${value}`,
      "Path=/",
      "HttpOnly",
      "SameSite=Lax",
      `Max-Age=${maxAgeSeconds}`,
      ...(this.#secure ? ["Secure"] : []),
    ].join("; ");
  }

  async #find(request: IncomingMessage): Promise<{ key: string; session: Session } | null> {
    const id = cookiesOf(request).get(this.sessionCookie);
    if (id === undefined || !/^[A-Za-z0-9_-]{43}$/u.test(id)) {
      return null;
    }
    const key = this.#key("session", id);
    const session = await this.#store.get(key);
    if (session === undefined) {
      return null;
    }
    if (session.expiresAt <= this.#now()) {
      await this.#store.delete(key);
      return null;
    }
    return { key, session };
  }

  /** Who the request is, its role read again first when it is due. */
  async access(request: IncomingMessage): Promise<Access> {
    const found = await this.#find(request);
    if (found === null) {
      return { kind: "signed-out" };
    }
    const { key, session } = found;
    if (this.#now() - session.roleReadAt < ROLE_TTL_MS) {
      return { kind: "signed-in", identity: session.identity, role: session.role };
    }
    let reading = this.#reading.get(key);
    if (reading === undefined) {
      reading = this.#readRole(key, session).finally(() => this.#reading.delete(key));
      this.#reading.set(key, reading);
    }
    return reading;
  }

  async #readRole(key: string, session: Session): Promise<Access> {
    const resolver = this.#roles[session.identity.provider];
    if (resolver === undefined) {
      await this.#store.delete(key);
      return { kind: "signed-out" };
    }
    try {
      const answer = await resolver.resolve(session);
      const updated: Session = {
        ...session,
        role: answer.role,
        roleReadAt: this.#now(),
        credentials: answer.credentials ?? session.credentials,
      };
      await this.#store.set(key, updated);
      return { kind: "signed-in", identity: updated.identity, role: updated.role };
    } catch (error) {
      if (error instanceof SessionEnded) {
        await this.#store.delete(key);
        this.#log(`sign-in: a session ended: ${error.message}`);
        return { kind: "signed-out" };
      }
      this.#log(
        `sign-in: the role could not be read: ${error instanceof Error ? error.message : "unknown"}`,
      );
      return { kind: "unavailable", identity: session.identity, role: session.role };
    }
  }

  /** Answers a request under /auth/; `false` when it is not one. */
  async handle(request: IncomingMessage, response: ServerResponse): Promise<boolean> {
    let url: URL;
    try {
      url = new URL(request.url ?? "/", "http://app.invalid");
    } catch {
      return false;
    }
    const pathname = url.pathname;
    if (!pathname.startsWith(SIGN_IN_PREFIX)) {
      return false;
    }
    const method = request.method ?? "GET";
    if (pathname === ME_PATH) {
      await this.#me(request, response, method);
      return true;
    }
    if (pathname === LOGOUT_PATH) {
      if (method !== "POST") {
        sendText(response, 405, "Method not allowed", { allow: "POST" });
        return true;
      }
      await this.#logout(request, response);
      return true;
    }
    const match = /^\/auth\/([a-z]+)\/(login|callback)$/u.exec(pathname);
    const provider = match === null ? undefined : this.#providers.get(match[1] ?? "");
    if (match === null || provider === undefined) {
      sendText(response, 404, "Not found");
      return true;
    }
    if (method !== "GET" && method !== "HEAD") {
      sendText(response, 405, "Method not allowed", { allow: "GET" });
      return true;
    }
    if (match[2] === "login") {
      this.#login(provider, url, response);
    } else {
      await this.#callback(provider, url, request, response);
    }
    return true;
  }

  #redirectUri(provider: IdentityProvider): string {
    return `${this.#publicUrl}/auth/${provider.id}/callback`;
  }

  #login(provider: IdentityProvider, url: URL, response: ServerResponse): void {
    const wanted = url.searchParams.get("return") ?? "";
    const returnTo = RETURN_PATH.test(wanted) ? wanted : "/review";
    const id = randomToken();
    const state = randomToken();
    const verifier = randomToken();
    const now = this.#now();
    for (const [key, login] of this.#pending) {
      if (login.expiresAt <= now) {
        this.#pending.delete(key);
      }
    }
    while (this.#pending.size >= MAX_PENDING_LOGINS) {
      const oldest = this.#pending.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      this.#pending.delete(oldest);
    }
    this.#pending.set(this.#key("login", id), {
      provider: provider.id,
      state,
      verifier,
      returnTo,
      expiresAt: now + LOGIN_TTL_MS,
    });
    const codeChallenge = createHash("sha256").update(verifier).digest("base64url");
    response.writeHead(302, {
      location: provider.authorizeUrl({
        state,
        codeChallenge,
        redirectUri: this.#redirectUri(provider),
      }),
      "cache-control": "no-store",
      "set-cookie": this.#cookie(this.loginCookie, id, LOGIN_TTL_MS / 1000),
    });
    response.end();
  }

  async #callback(
    provider: IdentityProvider,
    url: URL,
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const clear = this.#cookie(this.loginCookie, "", 0);
    const cookies = cookiesOf(request);
    const id = cookies.get(this.loginCookie) ?? "";
    const key = id === "" ? null : this.#key("login", id);
    const pending = key === null ? undefined : this.#pending.get(key);
    if (key !== null) {
      this.#pending.delete(key);
    }
    const refuse = (status: number, message: string) =>
      sendPage(response, status, message, { "set-cookie": clear });
    if (
      pending === undefined ||
      pending.provider !== provider.id ||
      pending.expiresAt <= this.#now()
    ) {
      refuse(400, "This sign-in has expired, or was started in another browser. Sign in again.");
      return;
    }
    if (url.searchParams.has("error")) {
      refuse(400, "The sign-in was not completed on GitHub. Sign in again to try once more.");
      return;
    }
    const state = url.searchParams.get("state") ?? "";
    if (!sameText(state, pending.state)) {
      refuse(400, "This sign-in could not be checked, so it was refused. Sign in again.");
      return;
    }
    const code = url.searchParams.get("code") ?? "";
    if (code === "" || code.length > 512) {
      refuse(400, "GitHub sent no sign-in code. Sign in again.");
      return;
    }
    let finished: { identity: Identity; credentials: unknown };
    try {
      finished = await provider.finish({
        code,
        verifier: pending.verifier,
        redirectUri: this.#redirectUri(provider),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "unknown";
      this.#log(`sign-in: could not finish a sign-in: ${message}`);
      if (error instanceof ProviderUnavailable) {
        refuse(502, "GitHub could not be reached to finish the sign-in. Try again in a minute.");
      } else {
        refuse(400, "GitHub refused the sign-in. Sign in again.");
      }
      return;
    }
    const now = this.#now();
    let session: Session = {
      identity: finished.identity,
      role: "none",
      roleReadAt: Number.NEGATIVE_INFINITY,
      createdAt: now,
      expiresAt: now + SESSION_TTL_MS,
      credentials: finished.credentials,
    };
    const resolver = this.#roles[provider.id];
    if (resolver !== undefined) {
      try {
        const answer = await resolver.resolve(session);
        session = {
          ...session,
          role: answer.role,
          roleReadAt: this.#now(),
          credentials: answer.credentials ?? session.credentials,
        };
      } catch (error) {
        if (error instanceof SessionEnded) {
          this.#log(`sign-in: refused at the first role read: ${error.message}`);
          refuse(400, "GitHub refused the sign-in. Sign in again.");
          return;
        }
        // Read again at the next request.
        this.#log(
          `sign-in: the role could not be read at sign-in: ${error instanceof Error ? error.message : "unknown"}`,
        );
      }
    }
    const old = cookies.get(this.sessionCookie);
    if (old !== undefined) {
      await this.#store.delete(this.#key("session", old));
    }
    const sessionId = randomToken();
    await this.#store.set(this.#key("session", sessionId), session);
    this.#log(`sign-in: ${session.identity.provider} person signed in, role ${session.role}`);
    response.writeHead(303, {
      location: pending.returnTo,
      "cache-control": "no-store",
      "set-cookie": [this.#cookie(this.sessionCookie, sessionId, SESSION_TTL_MS / 1000), clear],
    });
    response.end();
  }

  /** The `Origin` is this server's: its public origin, or the request's own loopback host. */
  #ownOrigin(request: IncomingMessage): boolean {
    const origin = request.headers.origin;
    const host = request.headers.host;
    if (typeof origin !== "string" || origin === "") {
      return false;
    }
    if (origin === this.#publicOrigin) {
      return true;
    }
    return typeof host === "string" && isLoopbackHost(host) && isSameOrigin(origin, host);
  }

  async #logout(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (!this.#ownOrigin(request)) {
      sendText(response, 403, "Signing out is taken from this site's own pages only.");
      return;
    }
    const found = await this.#find(request);
    if (found !== null) {
      await this.#store.delete(found.key);
    }
    response.writeHead(303, {
      location: "/review",
      "cache-control": "no-store",
      "set-cookie": this.#cookie(this.sessionCookie, "", 0),
    });
    response.end();
  }

  #cors(request: IncomingMessage): Record<string, string> {
    const origin = request.headers.origin;
    if (typeof origin !== "string" || !this.#meOrigins.has(origin)) {
      return {};
    }
    return {
      "access-control-allow-origin": origin,
      "access-control-allow-credentials": "true",
      vary: "Origin",
    };
  }

  async #me(request: IncomingMessage, response: ServerResponse, method: string): Promise<void> {
    const cors = this.#cors(request);
    if (method === "OPTIONS") {
      response.writeHead(204, {
        allow: "GET, HEAD, OPTIONS",
        ...cors,
        ...(Object.keys(cors).length > 0
          ? { "access-control-allow-methods": "GET", "access-control-max-age": "600" }
          : {}),
      });
      response.end();
      return;
    }
    if (method !== "GET" && method !== "HEAD") {
      sendText(response, 405, "Method not allowed", { allow: "GET, HEAD, OPTIONS" });
      return;
    }
    const access = await this.access(request);
    const signedIn = access.kind !== "signed-out";
    const body = {
      signedIn,
      provider: signedIn ? access.identity.provider : null,
      login: signedIn ? access.identity.login : null,
      name: signedIn ? access.identity.displayName : null,
      avatarUrl: signedIn ? access.identity.avatarUrl : null,
      role: signedIn ? access.role : null,
      providers: [...this.#providers.keys()].map((id) => ({
        id,
        loginPath: `/auth/${id}/login`,
      })),
    };
    response.writeHead(200, {
      "content-type": "application/json",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...cors,
    });
    response.end(method === "HEAD" ? undefined : `${JSON.stringify(body)}\n`);
  }
}
