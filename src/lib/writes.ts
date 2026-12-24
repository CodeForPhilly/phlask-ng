// The app's writes through the data API: sending a suggestion, and the
// review calls. Only the form and the review pages import this module, and
// the static build has neither, so it never ships there.

import {
  type AcceptResult,
  type Client,
  GitsheetsApiError,
  type RejectResult,
  type SubmissionDetail,
  type SubmissionsBody,
  type SubmitResult,
  type ValidationIssue,
  type WriteBody,
  createClient,
} from "gitsheets-api/client";
import { apiBaseUrl } from "./config.ts";
import { type Resource } from "./contracts.gen.ts";
import { type Issue } from "./contract.ts";
import { FORM_AGE_HEADER, FORM_TRAP_HEADER, MIN_FILL_MS } from "./spam.ts";

export { GitsheetsApiError };

let shared: Client | undefined;

/** One client for every call; a call's own headers go with that call. */
function client(): Client {
  shared ??= createClient({ baseUrl: apiBaseUrl() });
  return shared;
}

/** A key for one form: the same form sent twice makes one submission. */
export function idempotencyKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return `form-${[...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

export interface SendOptions {
  body: WriteBody;
  idempotencyKey: string;
  /** `Date.now()` when the form opened. */
  openedAt: number;
  /** The honeypot's value. */
  trap: string;
  signal?: AbortSignal;
  /** For tests: how to wait. */
  sleep?: (ms: number) => Promise<void>;
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Sends a suggestion as a submission. Waits out the shortest fill time first,
 * so a person who is quick is never refused, then says how long the form was
 * open and what the honeypot holds (src/lib/spam.ts).
 */
export async function sendSuggestion(
  options: SendOptions,
): Promise<SubmitResult & { created: boolean }> {
  const elapsed = Date.now() - options.openedAt;
  if (elapsed < MIN_FILL_MS) {
    await (options.sleep ?? wait)(MIN_FILL_MS - elapsed);
  }
  const headers: Record<string, string> = {
    [FORM_AGE_HEADER]: String(Math.max(Date.now() - options.openedAt, MIN_FILL_MS)),
  };
  if (options.trap !== "") {
    headers[FORM_TRAP_HEADER] = options.trap;
  }
  return client().submit(options.body, {
    headers,
    idempotencyKey: options.idempotencyKey,
    ...(options.signal ? { signal: options.signal } : {}),
  });
}

export function listSubmissions(signal?: AbortSignal): Promise<SubmissionsBody> {
  return client().submissions({ perPage: 100, ...(signal ? { signal } : {}) });
}

export function loadSubmission(
  id: string,
  signal?: AbortSignal,
): Promise<SubmissionDetail<Resource>> {
  return client().submission<Resource>(id, signal ? { signal } : {});
}

export function acceptSubmission(id: string, message: string): Promise<AcceptResult> {
  const text = message.trim();
  return client().accept(id, text === "" ? {} : { message: text });
}

export function rejectSubmission(id: string, reason: string): Promise<RejectResult> {
  const text = reason.trim();
  return client().reject(id, text === "" ? {} : { reason: text });
}

/**
 * A `422`'s validation issues about the form's record. The form sends one
 * change, so an issue that names another change (`issue.change`) is not
 * about a field: it is listed at the top with the record's other problems.
 */
export function issuesOf(error: unknown): Issue[] {
  if (!(error instanceof GitsheetsApiError)) {
    return [];
  }
  const issues: ValidationIssue[] = error.problem.issues ?? [];
  return issues.map((issue) => {
    if (issue.change !== undefined && issue.change !== 0) {
      return { path: [], message: issue.message };
    }
    const mapped: Issue = { path: issue.path, message: issue.message };
    if (issue.code !== undefined) {
      mapped.code = issue.code;
    }
    return mapped;
  });
}

/** What went wrong with a write, in plain words, for anything that is not a field's problem. */
export function writeFailure(error: unknown): string {
  if (error instanceof GitsheetsApiError) {
    switch (error.code) {
      case "not_authorized":
        return error.problem.detail;
      case "sheet_not_writable":
        return "This data does not take suggestions.";
      case "validation_failed":
      case "reference_unresolved":
        return "The data's rules refused this suggestion. The problems are listed below.";
      default:
        if (error.status >= 500 || error.code === "http_error") {
          break;
        }
        return error.problem.detail || error.message;
    }
  }
  return "Your suggestion could not be sent. Check your connection and try again.";
}

/** Where the server says whether it syncs with the data repository (specs/behaviors/sync.md § Status). */
export const SYNC_PATH = "/syncz";

/** What the review screens read at `/syncz` (specs/screens/review.md § Data Requirements). */
export interface ServerSync {
  /** The server pushes to the data repository and follows it. */
  sync: boolean;
  /** The server opens a pull request on GitHub for each suggestion. */
  pullRequests: boolean;
}

/** Neither: what the screens assume until `/syncz` answers, or when it cannot be read. */
export const NO_SERVER_SYNC: ServerSync = { sync: false, pullRequests: false };

/**
 * Whether the server pushes to the data repository and follows it, so a
 * suggestion can be accepted there too, and whether it opens a pull request
 * for each. Both `false` whenever it cannot tell: the dev server answers the
 * path with the app's page, and another origin sends no CORS headers.
 */
export async function serverSync(
  signal?: AbortSignal,
  origin: string | undefined = import.meta.env.VITE_API_ORIGIN,
): Promise<ServerSync> {
  try {
    const response = await fetch(`${(origin ?? "").replace(/\/+$/u, "")}${SYNC_PATH}`, {
      signal,
      headers: { accept: "application/json" },
    });
    if (!response.ok) {
      return NO_SERVER_SYNC;
    }
    const body = (await response.json()) as { sync?: unknown; pullRequests?: unknown };
    const sync = body.sync === "on";
    return { sync, pullRequests: sync && body.pullRequests === "on" };
  } catch {
    return NO_SERVER_SYNC;
  }
}

/** Whether the server syncs with the data repository: `serverSync`'s first flag. */
export async function serverSyncs(
  signal?: AbortSignal,
  origin: string | undefined = import.meta.env.VITE_API_ORIGIN,
): Promise<boolean> {
  return (await serverSync(signal, origin)).sync;
}

/** Where the server says who is signed in (specs/behaviors/sign-in.md § /auth/me). */
export const ME_PATH = "/auth/me";

/** What /auth/me says, when sign-in is on. Display only: the server decides access. */
export interface SignInState {
  signedIn: boolean;
  provider: string | null;
  login: string | null;
  name: string | null;
  /** The person's picture, an http(s) address; `null` when there is none, or it is not one. */
  avatarUrl: string | null;
  role: string | null;
  providers: { id: string; loginPath: string }[];
}

/** An http(s) address, or `null`: anything else is not put in an image's `src`. */
function imageUrl(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * Whether sign-in is on, and who is signed in; `null` when it is off or the
 * server cannot tell (with it off the server answers the path with the app's
 * page, and the dev server always does).
 */
export async function signInState(signal?: AbortSignal): Promise<SignInState | null> {
  try {
    const response = await fetch(ME_PATH, {
      signal,
      headers: { accept: "application/json" },
      credentials: "same-origin",
    });
    if (!response.ok || !(response.headers.get("content-type") ?? "").includes("json")) {
      return null;
    }
    const body = (await response.json()) as Partial<SignInState>;
    if (typeof body.signedIn !== "boolean" || !Array.isArray(body.providers)) {
      return null;
    }
    return {
      signedIn: body.signedIn,
      provider: typeof body.provider === "string" ? body.provider : null,
      login: typeof body.login === "string" ? body.login : null,
      name: typeof body.name === "string" ? body.name : null,
      avatarUrl: imageUrl(body.avatarUrl),
      role: typeof body.role === "string" ? body.role : null,
      providers: body.providers.filter(
        (p): p is { id: string; loginPath: string } =>
          typeof p?.id === "string" &&
          typeof p.loginPath === "string" &&
          p.loginPath.startsWith("/auth/"),
      ),
    };
  } catch {
    return null;
  }
}

let pageSignIn: Promise<SignInState | null> | null = null;

/**
 * The page's one answer from /auth/me (specs/screens/account.md § Data
 * Requirements): asked the first time, then shared by every part of the page
 * until the next full load. Never aborted, since another part may be waiting.
 */
export function pageSignInState(): Promise<SignInState | null> {
  pageSignIn ??= signInState();
  return pageSignIn;
}
