// A pull request on GitHub for each suggestion, when PHLASK_DATA_PULL_REQUESTS
// is on. See specs/behaviors/pull-requests.md.
//
// HTTP only: git stays in data-sync.ts, which pushes the branches with the
// deploy key, runs `step` after each pass's pushes with the open
// suggestions, and deletes the ones `step` says were rejected on GitHub. The
// token goes to GitHub's pull requests API and nowhere else, and is redacted
// from every message that leaves this file.
//
// Nothing is kept on disk: each pass lists the open pull requests and asks
// GitHub by head before it opens one, so a failure, a restart or a new
// volume heals at the next pass, and a head never gets a second one.
//
// Conventions follow the data API's own GitHub mirror (gitsheets-api 2.20.1,
// dist/src/github/): the title made inert and cut to 100 characters,
// `maintainer_can_modify: false`, a 422 on open read back by head, a 422 on
// close taken as done, same-repository heads only, rate limits read from
// Retry-After and X-RateLimit-*, redirects never followed with the token.

import { readFile } from "node:fs/promises";

/** Each call is stopped after this long. */
export const CALL_TIMEOUT_MS = 20_000;
/** At most this many calls in one pass; what is left waits for the next. */
export const MAX_CALLS_PER_PASS = 6;
/** How long to wait after a rate limit that named no time. */
export const RATE_LIMIT_DEFAULT_WAIT_MS = 60_000;
/** The comment on a pull request closed after a reject on the server. */
export const REJECT_COMMENT =
  "Rejected in the phlask-ng review on the server. The suggestion's branch is deleted.";
/** The line that tells a reviewer on GitHub what to do. */
export const REVIEW_LINE = "Merge with a merge commit to accept. Close without merging to reject.";

const TITLE_MAX = 100;

/** The plain-language problems /syncz reports (specs/behaviors/pull-requests.md § Failures). */
export type PullRequestProblem =
  | "the token was refused"
  | "the token cannot open pull requests"
  | `rate limited until ${string}`
  | "GitHub could not be reached"
  | "GitHub refused the pull request"
  | "the app cannot read the branches (grant it Contents: read)"
  | "the token cannot read the branches (grant it Contents: read)"
  | "the app is not granted the permissions it asks for (accept them on the installation)"
  | "the token file cannot be read"
  | "the app could not get an installation token"
  | "the pull request call failed";

/** Which credential the calls use (specs/behaviors/pull-requests.md § The token, or the app): its kind, never its value. */
export type PullRequestCredential = "token-file" | "github-app";

/** The data API's own field for a submission's pull request (gitsheets-api, wire.d.ts, `PullRequestLink`). */
export interface PullRequestLink {
  number: number;
  url: string;
  state: "open" | "closed" | "merged";
}

export interface PullRequestStatus {
  pullRequests: "on" | "off";
  pullRequestsPending: number;
  pullRequestProblem: PullRequestProblem | null;
  lastPullRequestAt: string | null;
  pullRequestCredential: PullRequestCredential | null;
}

export const PULL_REQUESTS_OFF: PullRequestStatus = {
  pullRequests: "off",
  pullRequestsPending: 0,
  pullRequestProblem: null,
  lastPullRequestAt: null,
  pullRequestCredential: null,
};

/** An open suggestion, as the sync sees it after a pass's pushes. */
export interface OpenSubmission {
  id: string;
  /** The local branch's commit. */
  head: string;
  /** Whether the upstream has the branch where the clone has it. */
  onUpstream: boolean;
}

export interface PullRequestsOptions {
  /** `owner/name` on GitHub. */
  repo: string;
  /** The data branch: every pull request's base. */
  branch: string;
  /** GitHub's REST API base, such as https://api.github.com. */
  apiUrl: string;
  /** Reads the token (or mints one, for the app); called before each pass that calls GitHub. */
  token: () => Promise<string>;
  /** What `token` is, for /syncz and the problem it reports. Default `token-file`. */
  credential?: PullRequestCredential;
  /** `https://<host>`, for the review link in the body; `null`: no link. */
  reviewBaseUrl?: string | null;
  /** Milliseconds since the epoch. For tests. */
  now?: () => number;
  log?: (line: string) => void;
  maxCallsPerPass?: number;
  timeoutMs?: number;
}

/** Reads a token file: its contents, trimmed. Throws, naming only the path, when it is missing or empty. */
export async function readTokenFile(file: string): Promise<string> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch {
    throw new Error(`the token file ${file} cannot be read`);
  }
  const token = text.trim();
  if (token === "") {
    throw new Error(`the token file ${file} is empty`);
  }
  return token;
}

/** Shapes of GitHub credentials, redacted even when not the configured token (as gitsheets-api's redact.js). */
const TOKEN_SHAPES = [
  /\bgh[pousr]_[A-Za-z0-9_]{16,}\b/gu,
  /\bgithub_pat_[A-Za-z0-9_]{16,}\b/gu,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/gu,
  /(authorization:\s*)(?:basic|bearer|token)\s+\S+/giu,
];

/** `text` with `token` (and the forms it travels in) and anything shaped like a GitHub token replaced. */
export function redactToken(text: string, token: string | null): string {
  let out = text;
  if (token !== null && token.length >= 4) {
    const forms = [
      token,
      encodeURIComponent(token),
      Buffer.from(`x-access-token:${token}`, "utf8").toString("base64"),
    ].toSorted((a, b) => b.length - a.length);
    for (const form of forms) {
      out = out.split(form).join("[redacted]");
    }
  }
  for (const shape of TOKEN_SHAPES) {
    out = out.replace(shape, (_match, prefix: unknown) =>
      typeof prefix === "string" ? `${prefix}[redacted]` : "[redacted]",
    );
  }
  return out;
}

/** What GitHub would act on in text, made inert (gitsheets-api, github/text.js, `neutralize`). */
export function neutralize(text: string): string {
  return (
    text
      // oxlint-disable-next-line no-control-regex -- control characters are what is removed
      .replaceAll(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/gu, " ")
      .replaceAll("@", "\uff20")
      .replaceAll("#", "\uff03")
      .replaceAll("<", "\u2039")
      .replaceAll(">", "\u203a")
      .replaceAll("://", ":\u2215\u2215")
      .replaceAll(/\b(GH)-(?=\d)/giu, "$1\u2011")
  );
}

/** The pull request's title: the submission's subject, inert, one line, at most 100 characters. */
export function pullRequestTitle(subject: string | null, id: string): string {
  const one = neutralize(subject ?? "")
    .replaceAll(/\s+/gu, " ")
    .trim();
  if (one === "") {
    return `Submission ${id}`;
  }
  const chars = [...one];
  return chars.length > TITLE_MAX ? `${chars.slice(0, TITLE_MAX - 1).join("")}…` : one;
}

/** The pull request's body: made here, never from the visitor's words. */
export function pullRequestBody(id: string, reviewBaseUrl: string | null): string {
  const lines = [
    `A suggestion sent through the map and taken by the phlask-ng server, submission \`${id}\`.`,
    "",
  ];
  if (reviewBaseUrl !== null) {
    lines.push(`Review it on the map: ${reviewBaseUrl}/review/${id}`, "");
  }
  lines.push(
    REVIEW_LINE,
    "",
    "Squash and rebase merges do not accept it: the suggestion stays open.",
  );
  return lines.join("\n");
}

/** A failed call; its message is already redacted. */
class CallFailure extends Error {
  override name = "CallFailure";
  readonly kind:
    | "refused"
    | "forbidden"
    | "rate"
    | "unreachable"
    | "invalid"
    | "unreadable"
    | "other";
  readonly status: number | null;
  readonly retryAt: number | null;
  constructor(
    message: string,
    kind: CallFailure["kind"],
    status: number | null,
    retryAt: number | null = null,
  ) {
    super(message);
    this.kind = kind;
    this.status = status;
    this.retryAt = retryAt;
  }
}

/** Whether a thrown error carries this HTTP status (a GithubAppError from a mint, say). */
function isStatus(error: unknown, status: number): boolean {
  return (
    error instanceof Error && "status" in error && (error as { status: unknown }).status === status
  );
}

/** The pass's budget of calls is spent: stop quietly. */
class BudgetSpent extends Error {
  override name = "BudgetSpent";
}

interface GithubPull {
  number: number;
  html_url: string;
  state: string;
  merged_at?: string | null;
  merged?: boolean;
  head: { ref: string; sha: string; repo?: { full_name?: string } | null };
  base: { ref: string };
}

function isPull(value: unknown): value is GithubPull {
  const pr = value as GithubPull | null;
  return (
    typeof pr === "object" &&
    pr !== null &&
    typeof pr.number === "number" &&
    typeof pr.html_url === "string" &&
    typeof pr.state === "string" &&
    typeof pr.head?.ref === "string" &&
    typeof pr.head.sha === "string" &&
    typeof pr.base?.ref === "string"
  );
}

function isMerged(pr: GithubPull): boolean {
  return pr.merged === true || (typeof pr.merged_at === "string" && pr.merged_at !== "");
}

interface Known extends PullRequestLink {
  /** The head GitHub showed for it. */
  head: string;
}

export class PullRequests {
  readonly repo: string;
  readonly branch: string;
  readonly #api: URL;
  readonly #token: () => Promise<string>;
  readonly #credential: PullRequestCredential;
  readonly #reviewBaseUrl: string | null;
  readonly #now: () => number;
  readonly #log: (line: string) => void;
  readonly #maxCalls: number;
  readonly #timeoutMs: number;

  /** Open pull requests by submission id, and merged ones at a head (squashed: not to be asked again). */
  #known = new Map<string, Known>();
  /** Rejects on the server whose pull request is still to close: its number when known, and whether the comment is made. */
  #closes = new Map<string, { number: number | null; commented: boolean }>();
  #lastToken: string | null = null;
  #backoffUntil = 0;
  #problem: PullRequestProblem | null = null;
  #lastOkAt: string | null = null;
  #pending = 0;

  constructor(options: PullRequestsOptions) {
    this.repo = options.repo;
    this.branch = options.branch;
    this.#api = new URL(options.apiUrl.endsWith("/") ? options.apiUrl : `${options.apiUrl}/`);
    this.#token = options.token;
    this.#credential = options.credential ?? "token-file";
    this.#reviewBaseUrl = options.reviewBaseUrl ?? null;
    this.#now = options.now ?? (() => Date.now());
    this.#log = options.log ?? (() => {});
    this.#maxCalls = options.maxCallsPerPass ?? MAX_CALLS_PER_PASS;
    this.#timeoutMs = options.timeoutMs ?? CALL_TIMEOUT_MS;
  }

  /** The suggestion's branch name on GitHub (no refs/heads/). */
  branchName(id: string): string {
    return `gitsheets/submissions/${this.branch}/${id}`;
  }

  status(): PullRequestStatus {
    return {
      pullRequests: "on",
      pullRequestsPending: this.#pending,
      pullRequestProblem: this.#problem,
      lastPullRequestAt: this.#lastOkAt,
      pullRequestCredential: this.#credential,
    };
  }

  /** The submission's pull request as last seen, or `null`: the data API's `pullRequest` field. */
  link(id: string): PullRequestLink | null {
    const known = this.#known.get(id);
    return known === undefined
      ? null
      : { number: known.number, url: known.url, state: known.state };
  }

  /** A reject on the server: close the suggestion's pull request at the next pass. */
  rejected(id: string): void {
    const known = this.#known.get(id);
    this.#closes.set(id, {
      number: known?.state === "open" ? known.number : null,
      commented: false,
    });
    this.#known.delete(id);
  }

  #iso(ms: number): string {
    return new Date(ms).toISOString().replace(/\.\d{3}Z$/u, "Z");
  }

  /**
   * One pass: list the open pull requests, close the ones rejected on the
   * server, then open what is missing and find what was closed on GitHub.
   * Never throws. Resolves to the suggestions to reject: closed on GitHub,
   * not merged, at the head the clone has.
   */
  async step(
    subs: readonly OpenSubmission[],
    subject: (id: string) => Promise<string | null>,
  ): Promise<{ reject: OpenSubmission[] }> {
    const reject: OpenSubmission[] = [];
    const problems: PullRequestProblem[] = [];
    const open = new Map(subs.map((sub) => [sub.id, sub]));
    for (const id of this.#known.keys()) {
      if (!open.has(id)) {
        this.#known.delete(id);
      }
    }
    try {
      if (this.#now() < this.#backoffUntil) {
        problems.push(`rate limited until ${this.#iso(this.#backoffUntil)}`);
        return { reject };
      }
      let token: string;
      try {
        token = await this.#token();
      } catch (error) {
        problems.push(
          this.#credential !== "github-app"
            ? "the token file cannot be read"
            : isStatus(error, 422)
              ? "the app is not granted the permissions it asks for (accept them on the installation)"
              : "the app could not get an installation token",
        );
        this.#log(`pull requests: ${redactToken(String(error), this.#lastToken)}`);
        return { reject };
      }
      this.#lastToken = token;
      await this.#calls(token, subs, subject, reject, problems);
    } finally {
      // A suggestion rejected in this pass is deleted next, so it waits for nothing.
      this.#pending =
        subs.filter((sub) => !reject.includes(sub) && this.#waiting(sub)).length +
        this.#closes.size;
      this.#problem = problems[0] ?? null;
      if (problems.length === 0) {
        this.#lastOkAt = this.#iso(this.#now());
      }
    }
    return { reject };
  }

  async #calls(
    token: string,
    subs: readonly OpenSubmission[],
    subject: (id: string) => Promise<string | null>,
    reject: OpenSubmission[],
    problems: PullRequestProblem[],
  ): Promise<void> {
    let calls = 0;
    const call = async (
      method: string,
      path: string,
      body?: unknown,
      okStatuses: number[] = [],
    ): Promise<unknown> => {
      if (calls >= this.#maxCalls) {
        throw new BudgetSpent();
      }
      calls += 1;
      return this.#request(token, method, path, body, okStatuses);
    };
    const fail = (what: string, error: unknown): boolean => {
      if (error instanceof BudgetSpent) {
        return true;
      }
      const failure =
        error instanceof CallFailure
          ? error
          : new CallFailure(redactToken(String(error), token), "other", null);
      const problem = this.#problemOf(failure);
      problems.push(problem);
      this.#log(`pull requests: could not ${what}: ${problem}. GitHub said: ${failure.message}`);
      // Only a refused open is about one suggestion; anything else stops the pass,
      // branches the token cannot read included (every open would meet it).
      return failure.kind !== "invalid";
    };

    // The open pull requests into the data branch, from this repository's suggestion branches.
    let listed: GithubPull[];
    try {
      const query = new URLSearchParams({ state: "open", base: this.branch, per_page: "100" });
      listed = this.#pulls(await call("GET", `${this.#repoPath()}/pulls?${query}`));
    } catch (error) {
      fail("list the open pull requests", error);
      return;
    }
    const openNow = new Map<string, GithubPull>();
    for (const pr of listed) {
      const id = this.#idOf(pr);
      if (id !== null && pr.state === "open") {
        openNow.set(id, pr);
      }
    }
    for (const [id, known] of this.#known) {
      if (known.state === "open" && !openNow.has(id)) {
        this.#known.delete(id);
      }
    }
    for (const [id, pr] of openNow) {
      if (subs.some((sub) => sub.id === id)) {
        this.#remember(id, pr, "open");
      }
    }

    // Rejected on the server: comment once, then close.
    // Deleting the entry being visited is safe in a Map's iteration.
    for (const [id, close] of this.#closes) {
      try {
        const found =
          close.number ??
          openNow.get(id)?.number ??
          // oxlint-disable-next-line no-await-in-loop -- one call at a time, within the budget
          (await this.#lastUnmerged(call, id));
        if (found !== null) {
          close.number = found;
          if (!close.commented) {
            // oxlint-disable-next-line no-await-in-loop -- in order: the comment, then the close
            await call("POST", `${this.#repoPath()}/issues/${found}/comments`, {
              body: REJECT_COMMENT,
            });
            close.commented = true;
          }
          // oxlint-disable-next-line no-await-in-loop -- in order
          await call("PATCH", `${this.#repoPath()}/pulls/${found}`, { state: "closed" }, [422]);
          this.#log(`pull requests: closed #${found}, suggestion ${id} was rejected here`);
        }
        this.#closes.delete(id);
      } catch (error) {
        if (fail(`close the pull request of suggestion ${id}`, error)) {
          return;
        }
      }
    }

    // Every open suggestion on the upstream with no open pull request.
    const candidates = subs
      .filter((sub) => sub.onUpstream && this.#waiting(sub))
      .toSorted((a, b) => a.id.localeCompare(b.id));
    for (const sub of candidates) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- one call at a time, within the budget
        await this.#ensure(call, sub, subject, reject);
      } catch (error) {
        if (fail(`open the pull request of suggestion ${sub.id}`, error)) {
          return;
        }
      }
    }
  }

  /** For one open suggestion with no open pull request: reject it, leave it, or open one. */
  async #ensure(
    call: (method: string, path: string, body?: unknown) => Promise<unknown>,
    sub: OpenSubmission,
    subject: (id: string) => Promise<string | null>,
    reject: OpenSubmission[],
  ): Promise<void> {
    const mine = await this.#byHead(call, sub.id);
    const open = mine.find((pr) => pr.state === "open");
    if (open !== undefined) {
      this.#remember(sub.id, open, "open");
      return;
    }
    const atHead = mine.filter((pr) => pr.head.sha === sub.head);
    const merged = atHead.find(isMerged);
    if (merged !== undefined) {
      // Squashed or rebased on GitHub: not an accept, and nothing to open.
      this.#remember(sub.id, merged, "merged");
      return;
    }
    const closed = atHead.find((pr) => pr.state === "closed");
    if (closed !== undefined) {
      this.#log(
        `pull requests: #${closed.number} was closed without merging, so suggestion ${sub.id} is rejected`,
      );
      reject.push(sub);
      return;
    }
    let created: GithubPull | null = null;
    try {
      const answer = await call("POST", `${this.#repoPath()}/pulls`, {
        title: pullRequestTitle(await subject(sub.id), sub.id),
        body: pullRequestBody(sub.id, this.#reviewBaseUrl),
        head: this.branchName(sub.id),
        base: this.branch,
        maintainer_can_modify: false,
      });
      created = isPull(answer) ? answer : null;
    } catch (error) {
      // 422: one exists for this head already (an open that landed, its answer lost).
      // Not when the branches cannot be read: nothing was opened.
      if (!(error instanceof CallFailure) || error.status !== 422 || error.kind !== "invalid") {
        throw error;
      }
      created = (await this.#byHead(call, sub.id)).find((pr) => pr.state === "open") ?? null;
      if (created === null) {
        throw error;
      }
    }
    if (created === null) {
      throw new CallFailure("the answer to opening a pull request is not one", "other", null);
    }
    this.#remember(sub.id, created, "open");
    this.#log(`pull requests: opened #${created.number} for suggestion ${sub.id}`);
  }

  /** Every pull request, any state, from the suggestion's branch in this repository into the data branch. */
  async #byHead(
    call: (method: string, path: string) => Promise<unknown>,
    id: string,
  ): Promise<GithubPull[]> {
    const owner = this.repo.split("/")[0] ?? "";
    const query = new URLSearchParams({
      state: "all",
      head: `${owner}:${this.branchName(id)}`,
      per_page: "100",
    });
    const pulls = this.#pulls(await call("GET", `${this.#repoPath()}/pulls?${query}`));
    return pulls.filter((pr) => this.#idOf(pr) === id).toSorted((a, b) => b.number - a.number);
  }

  /** The newest pull request of the suggestion's branch that was not merged, for a close. */
  async #lastUnmerged(
    call: (method: string, path: string) => Promise<unknown>,
    id: string,
  ): Promise<number | null> {
    return (await this.#byHead(call, id)).find((pr) => !isMerged(pr))?.number ?? null;
  }

  /** Whether an open suggestion still waits for its pull request. */
  #waiting(sub: OpenSubmission): boolean {
    const known = this.#known.get(sub.id);
    if (known === undefined) {
      return true;
    }
    return known.state === "merged" ? known.head !== sub.head : known.state !== "open";
  }

  #remember(id: string, pr: GithubPull, state: Known["state"]): void {
    this.#known.set(id, { number: pr.number, url: pr.html_url, state, head: pr.head.sha });
  }

  #repoPath(): string {
    const [owner, name] = this.repo.split("/");
    return `repos/${encodeURIComponent(owner ?? "")}/${encodeURIComponent(name ?? "")}`;
  }

  #pulls(data: unknown): GithubPull[] {
    if (!Array.isArray(data)) {
      throw new CallFailure("the answer to listing pull requests is not a list", "other", null);
    }
    return data.filter(isPull);
  }

  /** The submission id a pull request is for: same repository, a suggestion branch of the data branch, into it. */
  #idOf(pr: GithubPull): string | null {
    const full = pr.head.repo?.full_name;
    if (typeof full !== "string" || full.toLowerCase() !== this.repo.toLowerCase()) {
      return null;
    }
    if (pr.base.ref !== this.branch) {
      return null;
    }
    const prefix = `gitsheets/submissions/${this.branch}/`;
    if (!pr.head.ref.startsWith(prefix)) {
      return null;
    }
    const id = pr.head.ref.slice(prefix.length);
    return /^[0-9a-f]{20}$/u.test(id) ? id : null;
  }

  #problemOf(failure: CallFailure): PullRequestProblem {
    switch (failure.kind) {
      case "refused":
        return "the token was refused";
      case "forbidden":
        return "the token cannot open pull requests";
      case "rate": {
        const until = failure.retryAt ?? this.#now() + RATE_LIMIT_DEFAULT_WAIT_MS;
        this.#backoffUntil = Math.max(this.#backoffUntil, until);
        return `rate limited until ${this.#iso(this.#backoffUntil)}`;
      }
      case "unreachable":
        return "GitHub could not be reached";
      case "invalid":
        return "GitHub refused the pull request";
      case "unreadable":
        return this.#credential === "github-app"
          ? "the app cannot read the branches (grant it Contents: read)"
          : "the token cannot read the branches (grant it Contents: read)";
      default:
        return "the pull request call failed";
    }
  }

  /** One request to the API's origin, with the token; resolves to the parsed body of a 2xx (or an ok status). */
  async #request(
    token: string,
    method: string,
    path: string,
    body: unknown,
    okStatuses: number[],
  ): Promise<unknown> {
    const url = new URL(path, this.#api);
    if (url.origin !== this.#api.origin) {
      throw new CallFailure(`refusing a request outside ${this.#api.origin}`, "other", null);
    }
    const where = `${method} ${url.pathname}`;
    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${token}`,
          "user-agent": "phlask-ng",
          "x-github-api-version": "2022-11-28",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: "manual",
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new CallFailure(redactToken(`${where}: ${message}`, token), "unreachable", null);
    }
    const text = await response.text().catch(() => "");
    const status = response.status;
    if (status >= 200 && status < 300) {
      if (status === 204 || text === "") {
        return null;
      }
      try {
        return JSON.parse(text) as unknown;
      } catch {
        throw new CallFailure(`${where}: the answer is not JSON`, "other", status);
      }
    }
    if (okStatuses.includes(status)) {
      return null;
    }
    let reason = text;
    try {
      const parsed = JSON.parse(text) as { message?: unknown; errors?: { message?: unknown }[] };
      reason = typeof parsed.message === "string" ? parsed.message : "";
      const more = (parsed.errors ?? [])
        .map((e) => (typeof e?.message === "string" ? e.message : ""))
        .filter((m) => m !== "");
      if (more.length > 0) {
        reason = `${reason} (${more.join("; ")})`;
      }
    } catch {
      // Not JSON: the text as it is.
    }
    const message = redactToken(
      `${where}: ${status} ${reason.replaceAll(/\s+/gu, " ").trim().slice(0, 300)}`.trim(),
      token,
    );
    if (status >= 300 && status < 400) {
      throw new CallFailure(
        `${message} (a redirect, not followed with the token)`,
        "other",
        status,
      );
    }
    if (status === 401) {
      throw new CallFailure(message, "refused", status);
    }
    if (status === 403 || status === 429) {
      const retryAt = this.#retryAt(response.headers, text, status);
      if (retryAt !== undefined) {
        throw new CallFailure(message, "rate", status, retryAt);
      }
      throw new CallFailure(message, "forbidden", status);
    }
    if (status === 404) {
      throw new CallFailure(message, "forbidden", status);
    }
    if (status === 422) {
      // GitHub's answer when the token cannot read the head or base branch
      // (no Contents: read), as seen on 2026-12-23.
      throw new CallFailure(
        message,
        /not all refs are readable/iu.test(reason) ? "unreadable" : "invalid",
        status,
      );
    }
    if (status >= 500) {
      throw new CallFailure(message, "unreachable", status);
    }
    throw new CallFailure(message, "other", status);
  }

  /** A rate limit's end in epoch ms (`null`: limited, no time given), or `undefined` when it is not one. */
  #retryAt(headers: Headers, text: string, status: number): number | null | undefined {
    const retryAfter = headers.get("retry-after")?.trim() ?? "";
    if (/^\d+$/u.test(retryAfter)) {
      return this.#now() + Number(retryAfter) * 1000;
    }
    if (headers.get("x-ratelimit-remaining")?.trim() === "0") {
      const reset = headers.get("x-ratelimit-reset")?.trim() ?? "";
      return /^\d+$/u.test(reset) ? Number(reset) * 1000 : null;
    }
    if (status === 429 || /rate limit/iu.test(text)) {
      return null;
    }
    return undefined;
  }
}
