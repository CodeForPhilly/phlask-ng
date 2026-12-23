// Sign-in with GitHub, through the GitHub App: the provider and the role
// resolver for server/sign-in.ts. See specs/behaviors/sign-in.md.
//
// The only module that reads a GitHub session's credentials. The client
// secret and every token go in a request body or an Authorization header to
// GitHub's own origins, never in a URL, and are redacted from every message.

import { redactToken } from "./pull-requests.ts";
import {
  type Identity,
  type IdentityProvider,
  ProviderUnavailable,
  type Role,
  type RoleResolver,
  type Session,
  SessionEnded,
} from "./sign-in.ts";

/** Refresh a user token this long before it expires. */
export const REFRESH_MARGIN_MS = 5 * 60 * 1000;
const CALL_TIMEOUT_MS = 20_000;
const BUILT_IN_ROLES = new Set<Role>(["read", "triage", "write", "maintain", "admin"]);

/** A GitHub session's credentials. */
export interface GithubCredentials {
  accessToken: string;
  /** Epoch ms; `null`: the token does not expire. */
  accessExpiresAt: number | null;
  refreshToken: string | null;
  refreshExpiresAt: number | null;
}

export interface GithubSignInOptions {
  clientId: string;
  clientSecret: string;
  /** Where people authorize the app: https://github.com. */
  webUrl: string;
  /** The REST API: https://api.github.com. */
  apiUrl: string;
  /** `owner/name`: the data repository, where the role is read. */
  repo: string;
  now?: () => number;
  timeoutMs?: number;
}

function isCredentials(value: unknown): value is GithubCredentials {
  return typeof (value as GithubCredentials | null)?.accessToken === "string";
}

export class GithubSignIn implements IdentityProvider, RoleResolver {
  readonly id = "github";
  readonly #clientId: string;
  readonly #clientSecret: string;
  readonly #web: URL;
  readonly #api: URL;
  readonly #repo: string;
  readonly #now: () => number;
  readonly #timeoutMs: number;
  /** Tokens seen, for redaction; bounded, oldest dropped. */
  readonly #seen: string[] = [];

  constructor(options: GithubSignInOptions) {
    this.#clientId = options.clientId;
    this.#clientSecret = options.clientSecret;
    this.#web = new URL(options.webUrl.endsWith("/") ? options.webUrl : `${options.webUrl}/`);
    this.#api = new URL(options.apiUrl.endsWith("/") ? options.apiUrl : `${options.apiUrl}/`);
    this.#repo = options.repo;
    this.#now = options.now ?? (() => Date.now());
    this.#timeoutMs = options.timeoutMs ?? CALL_TIMEOUT_MS;
  }

  #remember(token: string | null): void {
    if (token !== null && token !== "") {
      this.#seen.push(token);
      if (this.#seen.length > 200) {
        this.#seen.shift();
      }
    }
  }

  #redact(text: string): string {
    let out = redactToken(text, this.#clientSecret);
    for (const token of this.#seen) {
      out = redactToken(out, token);
    }
    return redactToken(out, null);
  }

  authorizeUrl(input: { state: string; codeChallenge: string; redirectUri: string }): string {
    const url = new URL("login/oauth/authorize", this.#web);
    url.search = new URLSearchParams({
      client_id: this.#clientId,
      redirect_uri: input.redirectUri,
      state: input.state,
      code_challenge: input.codeChallenge,
      code_challenge_method: "S256",
    }).toString();
    return url.href;
  }

  /** `POST login/oauth/access_token` with a form body; the answer as credentials. */
  async #tokenCall(fields: Record<string, string>, what: string): Promise<GithubCredentials> {
    const url = new URL("login/oauth/access_token", this.#web);
    let response: Response;
    try {
      response = await fetch(url, {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/x-www-form-urlencoded",
          "user-agent": "phlask-ng",
        },
        body: new URLSearchParams({
          client_id: this.#clientId,
          client_secret: this.#clientSecret,
          ...fields,
        }).toString(),
        redirect: "manual",
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch (error) {
      throw new ProviderUnavailable(
        this.#redact(`${what}: ${error instanceof Error ? error.message : String(error)}`),
      );
    }
    const text = await response.text().catch(() => "");
    if (response.status >= 500) {
      throw new ProviderUnavailable(`${what}: GitHub answered ${response.status}`);
    }
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      // Not JSON: refused below.
    }
    if (response.status !== 200 || typeof parsed.error === "string") {
      const code = typeof parsed.error === "string" ? parsed.error.slice(0, 60) : "";
      throw new SessionEnded(
        this.#redact(
          `${what}: GitHub refused it (${response.status}${code === "" ? "" : `, ${code}`})`,
        ),
      );
    }
    if (typeof parsed.access_token !== "string" || parsed.access_token === "") {
      throw new SessionEnded(`${what}: the answer holds no token`);
    }
    const now = this.#now();
    const seconds = (value: unknown) =>
      typeof value === "number" && Number.isFinite(value) && value > 0 ? now + value * 1000 : null;
    const credentials: GithubCredentials = {
      accessToken: parsed.access_token,
      accessExpiresAt: seconds(parsed.expires_in),
      refreshToken: typeof parsed.refresh_token === "string" ? parsed.refresh_token : null,
      refreshExpiresAt: seconds(parsed.refresh_token_expires_in),
    };
    this.#remember(credentials.accessToken);
    this.#remember(credentials.refreshToken);
    return credentials;
  }

  /** A REST call with the person's token. */
  async #apiCall(
    pathname: string,
    token: string,
  ): Promise<{ status: number; body: unknown; headers: Headers }> {
    const url = new URL(pathname, this.#api);
    let response: Response;
    try {
      response = await fetch(url, {
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${token}`,
          "user-agent": "phlask-ng",
          "x-github-api-version": "2022-11-28",
        },
        redirect: "manual",
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch (error) {
      throw new ProviderUnavailable(
        this.#redact(
          `GET ${url.pathname}: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
    }
    const text = await response.text().catch(() => "");
    let body: unknown = null;
    try {
      body = JSON.parse(text);
    } catch {
      // Not JSON.
    }
    if (response.status >= 500) {
      throw new ProviderUnavailable(`GET ${url.pathname}: GitHub answered ${response.status}`);
    }
    return { status: response.status, body, headers: response.headers };
  }

  async finish(input: {
    code: string;
    verifier: string;
    redirectUri: string;
  }): Promise<{ identity: Identity; credentials: GithubCredentials }> {
    const credentials = await this.#tokenCall(
      { code: input.code, redirect_uri: input.redirectUri, code_verifier: input.verifier },
      "the code exchange",
    );
    const user = await this.#apiCall("user", credentials.accessToken);
    const body = user.body as {
      id?: unknown;
      login?: unknown;
      name?: unknown;
      avatar_url?: unknown;
    } | null;
    if (user.status !== 200 || typeof body?.id !== "number" || typeof body.login !== "string") {
      throw new SessionEnded(`GET /user: GitHub answered ${user.status}`);
    }
    return {
      identity: {
        provider: this.id,
        subject: String(body.id),
        login: body.login,
        displayName:
          typeof body.name === "string" && body.name.trim() !== "" ? body.name : body.login,
        avatarUrl:
          typeof body.avatar_url === "string" && body.avatar_url.startsWith("https://")
            ? body.avatar_url
            : null,
      },
      credentials,
    };
  }

  /** New credentials from the refresh token; `SessionEnded` when there is none or GitHub refuses it. */
  async refresh(credentials: GithubCredentials): Promise<GithubCredentials> {
    if (
      credentials.refreshToken === null ||
      (credentials.refreshExpiresAt !== null && credentials.refreshExpiresAt <= this.#now())
    ) {
      throw new SessionEnded("the user token expired and there is no refresh token to renew it");
    }
    return this.#tokenCall(
      { grant_type: "refresh_token", refresh_token: credentials.refreshToken },
      "the token refresh",
    );
  }

  /** The credentials, refreshed when they expire within the margin. */
  async #fresh(credentials: GithubCredentials): Promise<GithubCredentials> {
    if (
      credentials.accessExpiresAt !== null &&
      this.#now() >= credentials.accessExpiresAt - REFRESH_MARGIN_MS
    ) {
      return this.refresh(credentials);
    }
    return credentials;
  }

  /** The person's role on the data repository, read with their own token. */
  async resolve(
    session: Readonly<Session>,
  ): Promise<{ role: Role; credentials: GithubCredentials }> {
    if (session.identity.provider !== this.id || !isCredentials(session.credentials)) {
      throw new SessionEnded("the session is not a GitHub one");
    }
    const login = session.identity.login ?? "";
    const [owner, name] = this.#repo.split("/");
    const pathname = `repos/${encodeURIComponent(owner ?? "")}/${encodeURIComponent(name ?? "")}/collaborators/${encodeURIComponent(login)}/permission`;
    let credentials = await this.#fresh(session.credentials);
    let answer = await this.#apiCall(pathname, credentials.accessToken);
    if (answer.status === 401) {
      credentials = await this.refresh(credentials);
      answer = await this.#apiCall(pathname, credentials.accessToken);
      if (answer.status === 401) {
        throw new SessionEnded("GitHub refused the user token");
      }
    }
    const limited =
      answer.status === 429 ||
      (answer.status === 403 &&
        (answer.headers.get("x-ratelimit-remaining") === "0" || answer.headers.has("retry-after")));
    if (limited) {
      throw new ProviderUnavailable("GitHub's rate limit was reached");
    }
    if (answer.status === 403 || answer.status === 404) {
      return { role: "none", credentials };
    }
    if (answer.status !== 200) {
      throw new ProviderUnavailable(`the role read answered ${answer.status}`);
    }
    const body = answer.body as { permission?: unknown; role_name?: unknown } | null;
    const roleName = typeof body?.role_name === "string" ? body.role_name.toLowerCase() : "";
    if (BUILT_IN_ROLES.has(roleName as Role)) {
      return { role: roleName as Role, credentials };
    }
    const permission = typeof body?.permission === "string" ? body.permission.toLowerCase() : "";
    const role: Role =
      permission === "admin" || permission === "write" || permission === "read"
        ? permission
        : "none";
    return { role, credentials };
  }
}
