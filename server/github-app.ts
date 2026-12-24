// The GitHub App acting as itself: installation tokens for the pull request
// calls, when PHLASK_GITHUB_APP_ID and PHLASK_GITHUB_APP_PRIVATE_KEY_FILE are
// set. See specs/behaviors/pull-requests.md § The token, or the app.
//
// Follows gitsheets-api's `githubAppToken` (dist/src/github/app-token.js):
// an RS256 JWT issued 60 s in the past and expiring 9 minutes ahead, a token
// renewed 5 minutes before its `expires_at`, one mint shared by calls made at
// once. Not that helper itself: it needs the installation id, reads the
// clock directly (the renewal is tested with a clock moved by hand), and does
// not narrow the token; its JWT function is not exported.
//
// The private key, the JWT and the token never leave this file but in the
// Authorization header of a call to the API's origin; every message is
// redacted.

import { type KeyObject, createPrivateKey, sign } from "node:crypto";
import { redactToken } from "./pull-requests.ts";

/**
 * Who a GitHub call acts as (specs/behaviors/sign-in.md § Seams): the app
 * (an installation token), a token file (v0.3.0's personal token), or, in
 * the next release, the signed-in person (a GitHub user token, only for a
 * GitHub sign-in). `kind` is what `/syncz` names; `token` never is.
 */
export interface GithubActor {
  kind: "github-app" | "token-file" | "person";
  token: () => Promise<string>;
}

/**
 * What an installation token is narrowed to: exactly what the pull request
 * calls need (specs/behaviors/pull-requests.md § The token's permissions).
 * Contents (read) because GitHub will not open a pull request for a token
 * that cannot read its branches ("not all refs are readable", seen on
 * 2026-12-23); never write: git pushes with the deploy key.
 */
export const APP_TOKEN_PERMISSIONS: Readonly<Record<string, "read" | "write">> = {
  metadata: "read",
  contents: "read",
  pull_requests: "write",
};

/** Renew this long before `expires_at`. */
export const RENEW_MARGIN_MS = 5 * 60 * 1000;
/** Assumed when GitHub gives no readable `expires_at`: GitHub's documented hour. */
export const ASSUMED_LIFETIME_MS = 60 * 60 * 1000;
const CALL_TIMEOUT_MS = 20_000;

/** A failed mint; its message is redacted and names no secret. */
export class GithubAppError extends Error {
  override name = "GithubAppError";
  readonly status: number | null;
  constructor(message: string, status: number | null = null) {
    super(message);
    this.status = status;
  }
}

/** Reads a PEM private key; throws naming nothing of the key. */
export function readPrivateKey(pem: string): KeyObject {
  try {
    const key = createPrivateKey(pem);
    if (key.asymmetricKeyType !== "rsa") {
      throw new Error("not RSA");
    }
    return key;
  } catch {
    throw new GithubAppError("the private key is not an RSA private key in PEM form");
  }
}

const b64url = (data: string | Buffer) => Buffer.from(data).toString("base64url");

/** The app's JWT: RS256, issued 60 s in the past, expiring 9 minutes ahead, `iss` the app id. */
export function appJwt(appId: string, key: KeyObject, nowMs: number): string {
  const now = Math.floor(nowMs / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = b64url(JSON.stringify({ iat: now - 60, exp: now + 9 * 60, iss: appId }));
  const signature = sign("sha256", Buffer.from(`${header}.${payload}`), key);
  return `${header}.${payload}.${b64url(signature)}`;
}

export interface GithubAppTokensOptions {
  appId: string;
  privateKey: KeyObject;
  /** `owner/name`: the one repository the token is narrowed to, and whose installation is looked up. */
  repo: string;
  apiUrl: string;
  /** The permissions a token is narrowed to. Default: `APP_TOKEN_PERMISSIONS`. */
  permissions?: Record<string, "read" | "write">;
  now?: () => number;
}

/** Installation tokens for one repository, minted and cached. */
export class GithubAppTokens implements GithubActor {
  readonly kind = "github-app";
  readonly #appId: string;
  readonly #key: KeyObject;
  readonly #repo: string;
  readonly #api: URL;
  readonly #permissions: Record<string, "read" | "write">;
  readonly #now: () => number;
  #installationId: number | null = null;
  #cached: { token: string; renewAt: number } | null = null;
  #inflight: Promise<string> | null = null;
  /** Every token and JWT made, for redaction. */
  readonly #secrets = new Set<string>();

  constructor(options: GithubAppTokensOptions) {
    this.#appId = options.appId;
    this.#key = options.privateKey;
    this.#repo = options.repo;
    this.#api = new URL(options.apiUrl.endsWith("/") ? options.apiUrl : `${options.apiUrl}/`);
    this.#permissions = { ...(options.permissions ?? APP_TOKEN_PERMISSIONS) };
    this.#now = options.now ?? (() => Date.now());
  }

  /** A token good for 5 minutes more: the cached one, or a new one. */
  token = async (): Promise<string> => {
    if (this.#cached !== null && this.#now() < this.#cached.renewAt) {
      return this.#cached.token;
    }
    if (this.#inflight === null) {
      this.#inflight = this.#mint().finally(() => {
        this.#inflight = null;
      });
    }
    return this.#inflight;
  };

  #redact(text: string): string {
    let out = text;
    for (const secret of this.#secrets) {
      out = redactToken(out, secret);
    }
    return redactToken(out, null);
  }

  async #call(method: string, pathname: string, body?: unknown): Promise<unknown> {
    const jwt = appJwt(this.#appId, this.#key, this.#now());
    this.#secrets.add(jwt);
    const url = new URL(pathname, this.#api);
    const where = `${method} ${url.pathname}`;
    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${jwt}`,
          "user-agent": "phlask-ng",
          "x-github-api-version": "2022-11-28",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: "manual",
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      });
    } catch (error) {
      throw new GithubAppError(
        this.#redact(`${where}: ${error instanceof Error ? error.message : String(error)}`),
      );
    }
    const text = await response.text().catch(() => "");
    if (response.status < 200 || response.status >= 300) {
      let reason = text;
      try {
        const parsed = JSON.parse(text) as { message?: unknown };
        reason = typeof parsed.message === "string" ? parsed.message : "";
      } catch {
        // Not JSON: the text as it is.
      }
      throw new GithubAppError(
        this.#redact(
          `${where}: ${response.status} ${reason.replaceAll(/\s+/gu, " ").slice(0, 200)}`.trim(),
        ),
        response.status,
      );
    }
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new GithubAppError(`${where}: the answer is not JSON`, response.status);
    }
  }

  async #lookUp(): Promise<number> {
    const [owner, name] = this.#repo.split("/");
    const answer = (await this.#call(
      "GET",
      `repos/${encodeURIComponent(owner ?? "")}/${encodeURIComponent(name ?? "")}/installation`,
    )) as { id?: unknown };
    if (typeof answer?.id !== "number" || !Number.isInteger(answer.id)) {
      throw new GithubAppError("the installation lookup gave no installation id");
    }
    return answer.id;
  }

  async #mint(): Promise<string> {
    this.#installationId ??= await this.#lookUp();
    let answer: { token?: unknown; expires_at?: unknown };
    const body = {
      repositories: [this.#repo.split("/")[1] ?? ""],
      permissions: this.#permissions,
    };
    try {
      answer = (await this.#call(
        "POST",
        `app/installations/${this.#installationId}/access_tokens`,
        body,
      )) as typeof answer;
    } catch (error) {
      // Uninstalled and installed again: a new id. Look it up once more.
      if (!(error instanceof GithubAppError) || error.status !== 404) {
        throw error;
      }
      this.#installationId = await this.#lookUp();
      answer = (await this.#call(
        "POST",
        `app/installations/${this.#installationId}/access_tokens`,
        body,
      )) as typeof answer;
    }
    if (typeof answer?.token !== "string" || answer.token === "") {
      throw new GithubAppError("the answer to minting a token holds no token");
    }
    this.#secrets.add(answer.token);
    const expires =
      typeof answer.expires_at === "string" ? Date.parse(answer.expires_at) : Number.NaN;
    const expiresAt = Number.isNaN(expires) ? this.#now() + ASSUMED_LIFETIME_MS : expires;
    this.#cached = { token: answer.token, renewAt: expiresAt - RENEW_MARGIN_MS };
    return answer.token;
  }
}
