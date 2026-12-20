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
  type WriteBody,
  createClient,
} from "gitsheets-api/client";
import { apiBaseUrl } from "./config.ts";
import { type Issue } from "./contract.ts";
import { FORM_AGE_HEADER, FORM_TRAP_HEADER, MIN_FILL_MS } from "./spam.ts";

export { GitsheetsApiError };

function client(headers?: Record<string, string>): Client {
  return createClient({ baseUrl: apiBaseUrl(), ...(headers ? { headers } : {}) });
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
  return client(headers).submit(options.body, {
    idempotencyKey: options.idempotencyKey,
    ...(options.signal ? { signal: options.signal } : {}),
  });
}

export function listSubmissions(signal?: AbortSignal): Promise<SubmissionsBody> {
  return client().submissions({ perPage: 100, ...(signal ? { signal } : {}) });
}

export function loadSubmission(id: string, signal?: AbortSignal): Promise<SubmissionDetail> {
  return client().submission(id, signal ? { signal } : {});
}

export function acceptSubmission(id: string, message: string): Promise<AcceptResult> {
  const text = message.trim();
  return client().accept(id, text === "" ? {} : { message: text });
}

export function rejectSubmission(id: string, reason: string): Promise<RejectResult> {
  const text = reason.trim();
  return client().reject(id, text === "" ? {} : { reason: text });
}

/** A problem's validation issues, when it has them (`422`). The client types them loosely. */
export function issuesOf(error: unknown): Issue[] {
  if (!(error instanceof GitsheetsApiError)) {
    return [];
  }
  const issues = error.problem.issues;
  if (!Array.isArray(issues)) {
    return [];
  }
  return issues
    .filter(
      (issue): issue is { path: unknown[]; message: string; code?: unknown } =>
        typeof issue === "object" &&
        issue !== null &&
        Array.isArray((issue as { path?: unknown }).path) &&
        typeof (issue as { message?: unknown }).message === "string",
    )
    .map((issue) => {
      const mapped: Issue = { path: issue.path.map(String), message: issue.message };
      if (typeof issue.code === "string") {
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
