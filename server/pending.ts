// The map's one request for suggestions waiting: the open submissions, each
// with which records it changes, for whoever may read the waiting list. See
// specs/behaviors/pending.md.
//
// The shape is the proposed upstream `GET /v0/submissions?include=changes`
// (the list's submissions plus `changes: [{ sheet, path, status }]`), less
// `actor`, plus `point` for a suggested new place. Read in-process from the
// data API's backend; each submission's changes are kept in memory by its
// head commit, so N open suggestions cost N reads once.

import { type IncomingMessage, type ServerResponse } from "node:http";
import { type LocalBackend } from "gitsheets-api";
import { API_PREFIX } from "../src/lib/config.ts";
import { type ReviewGate, factsOfRaw, waitingListDecision } from "./authorize.ts";

/** Under the app's own path, never `/api/v0/`: it is not the data API's. */
export const PENDING_PATH = `${API_PREFIX}/phlask/v0/submissions-with-changes`;
/** As the data API's list (gitsheets-api, schemas: DEFAULT_PER_PAGE, MAX_PER_PAGE). */
export const PENDING_DEFAULT_PER_PAGE = 100;
export const PENDING_MAX_PER_PAGE = 1000;
/** On every answer: never kept by a shared cache, never served again, and varying with the session. */
export const PENDING_CACHE_CONTROL = "private, no-store";

export interface PendingChange {
  sheet: string;
  path: string;
  status: string;
  /** A record added on the resources sheet: where its pin would be, `[longitude, latitude]`. */
  point?: [number, number];
}

type ListedSubmission = Awaited<ReturnType<LocalBackend["submissions"]>>["submissions"][number];

export type PendingSubmission = Omit<ListedSubmission, "actor"> & { changes: PendingChange[] };

export interface PendingBody {
  target: string;
  total: number;
  submissions: PendingSubmission[];
}

/** The submissions the map needs, read from the backend and kept by head commit. */
export class PendingChanges {
  readonly #backend: LocalBackend;
  readonly #byCommit = new Map<string, PendingChange[]>();
  /** How many submission details have been read: for tests of the cache. */
  reads = 0;

  constructor(backend: LocalBackend) {
    this.#backend = backend;
  }

  /** One page of the open submissions with their changes. */
  async list(page = 1, perPage = PENDING_DEFAULT_PER_PAGE): Promise<PendingBody> {
    const target = (await this.#backend.resolve()).ref;
    const all: ListedSubmission[] = [];
    for (let at = 1; ; at += 1) {
      // oxlint-disable-next-line no-await-in-loop -- pages in order, until the total is covered
      const answer = await this.#backend.submissions({ page: at, perPage: PENDING_MAX_PER_PAGE });
      all.push(...answer.submissions);
      if (answer.submissions.length === 0 || all.length >= answer.total) {
        break;
      }
    }
    const heads = new Set(all.map((sub) => sub.commit));
    for (const commit of this.#byCommit.keys()) {
      if (!heads.has(commit)) {
        this.#byCommit.delete(commit);
      }
    }
    const shown = all.slice((page - 1) * perPage, page * perPage);
    const submissions: PendingSubmission[] = [];
    for (const sub of shown) {
      // oxlint-disable-next-line no-await-in-loop -- one read at a time, each kept
      const changes = await this.#changes(sub);
      const { actor: _actor, ...rest } = sub;
      submissions.push({ ...rest, changes });
    }
    return { target, total: all.length, submissions };
  }

  async #changes(sub: ListedSubmission): Promise<PendingChange[]> {
    const kept = this.#byCommit.get(sub.commit);
    if (kept !== undefined) {
      return kept;
    }
    this.reads += 1;
    const detail = await this.#backend.submission(sub.id);
    const changes: PendingChange[] = (detail?.changes ?? []).map((change) => {
      const out: PendingChange = { sheet: change.sheet, path: change.path, status: change.status };
      const after = change.after as Record<string, unknown> | null;
      if (
        change.sheet === "resources" &&
        change.before === null &&
        typeof after?.longitude === "number" &&
        typeof after.latitude === "number"
      ) {
        out.point = [after.longitude, after.latitude];
      }
      return out;
    });
    // Only an answer read whole is kept: a submission gone meanwhile is read again next time.
    if (detail !== null) {
      this.#byCommit.set(sub.commit, changes);
    }
    return changes;
  }
}

function sendJson(
  response: ServerResponse,
  status: number,
  body: unknown,
  type: string,
  head: boolean,
): void {
  response.writeHead(status, {
    "content-type": type,
    "cache-control": PENDING_CACHE_CONTROL,
    vary: "Cookie",
    "x-content-type-options": "nosniff",
  });
  response.end(head ? undefined : `${JSON.stringify(body)}\n`);
}

/** A problem document in the data API's shape (gitsheets-api, errors.js, `problem`). */
function problem(code: string, title: string, status: number, detail: string) {
  return { type: `urn:gitsheets:problem:${code}`, title, status, code, detail };
}

/** Reads a paging parameter: absent is the default; anything but an integer in range is `null`. */
function pageParam(value: string | null, fallback: number, max: number): number | null {
  if (value === null) {
    return fallback;
  }
  if (!/^\d+$/u.test(value)) {
    return null;
  }
  const n = Number(value);
  return n >= 1 && n <= max ? n : null;
}

/** Answers the route; the caller has matched the path and checked the host. */
export async function answerPending(
  request: IncomingMessage,
  response: ServerResponse,
  pending: PendingChanges,
  gate?: ReviewGate,
): Promise<void> {
  const head = request.method === "HEAD";
  if (request.method !== "GET" && !head) {
    sendJson(
      response,
      405,
      problem("method_not_allowed", "Method not allowed", 405, "Only GET and HEAD."),
      "application/problem+json",
      head,
    );
    return;
  }
  const decision = await waitingListDecision(factsOfRaw(request), request, gate);
  if (!decision.allow) {
    sendJson(
      response,
      decision.status,
      problem("not_authorized", "Not authorized", decision.status, decision.message),
      "application/problem+json",
      head,
    );
    return;
  }
  const query = new URL(request.url ?? "/", "http://app.invalid").searchParams;
  const page = pageParam(query.get("page"), 1, Number.MAX_SAFE_INTEGER);
  const perPage = pageParam(query.get("perPage"), PENDING_DEFAULT_PER_PAGE, PENDING_MAX_PER_PAGE);
  if (page === null || perPage === null) {
    sendJson(
      response,
      400,
      problem(
        "request_invalid",
        "Request invalid",
        400,
        `page must be a positive integer, and perPage one from 1 to ${PENDING_MAX_PER_PAGE}.`,
      ),
      "application/problem+json",
      head,
    );
    return;
  }
  sendJson(
    response,
    200,
    await pending.list(page, perPage),
    "application/json; charset=utf-8",
    head,
  );
}
