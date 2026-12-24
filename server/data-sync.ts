// Syncing the data clone with its upstream, when PHLASK_DATA_SYNC is on: every
// write is pushed at once, and the server fetches the upstream on a timer and
// follows what people did there. See specs/behaviors/sync.md.
//
// Three sets of refs in the bare clone, for the served branch <b> and its
// submission branches (refs/heads/gitsheets/submissions/<b>/<id>, the data
// API's own names):
//
//   refs/heads/…                 local: what the server serves and writes
//   refs/remotes/origin/…        seen: what the upstream held when last
//                                fetched or pushed
//   refs/phlask-ng/fetched/…     what the last fetch brought, compared with
//                                seen to tell what changed on the upstream
//
// A pass is a fetch (optional), then the local moves under the write lock
// (fast-forwards, copies in, deletes), then the pushes. Pushes only ever move
// a branch forward; git refuses anything else and nothing here asks it not to.
// A delete carries a lease on the commit last seen, so it removes only what
// the server saw there.

import { execFile } from "node:child_process";
import { type LocalBackend, localBackend } from "gitsheets-api";
import {
  type ChangedRecord,
  type OpenSubmission,
  PULL_REQUESTS_OFF,
  type PullRequestContent,
  type PullRequestStatus,
  type PullRequests,
} from "./pull-requests.ts";
import { redactUrls } from "./settings.ts";

/** The bare clone's own remote: `git clone` names the upstream `origin`. */
const REMOTE = "origin";
/** Each command that talks to the upstream is stopped after this long. */
export const NETWORK_TIMEOUT_MS = 20_000;

const SUBMISSION_ID = /^[0-9a-f]{20}$/u;
const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;

/** The data API's submission branches for `branch` (gitsheets-api, backend/submissions.js, `prefixOf`). */
export function submissionPrefix(branch: string): string {
  return `refs/heads/gitsheets/submissions/${branch}/`;
}

/** Where the server puts its own `branch` on the upstream while the two have diverged. */
export function divergedBranch(branch: string): string {
  return `refs/heads/phlask-ng/diverged/${branch}`;
}

/** A local ref's remote-tracking name: what the server last saw of it on the upstream. */
function seenRef(ref: string): string {
  return ref.replace(/^refs\/heads\//u, `refs/remotes/${REMOTE}/`);
}

const FETCHED = "refs/phlask-ng/fetched";

/** The plain-language problems /syncz reports (specs/behaviors/sync.md § When pushing fails). */
export type SyncProblem =
  | "the key cannot write"
  | "the key was refused"
  | "the upstream's identity cannot be checked"
  | "the upstream cannot be reached"
  | "the upstream has changes the server has not fetched yet"
  | "the fetch failed"
  | "the push failed";

export interface SyncStatus extends PullRequestStatus {
  sync: "on";
  branch: string;
  state: "ok" | "pending" | "failing" | "diverged";
  problem: SyncProblem | null;
  lastPushAt: string | null;
  lastFetchAt: string | null;
  lastErrorAt: string | null;
  /** Branches on the upstream behind the server's: to push, or to delete. */
  pending: number;
  /** Branches that have commits on both sides that the other lacks. */
  diverged: string[];
}

export interface DataSyncOptions {
  gitDir: string;
  /** The served branch (`PHLASK_DATA_REF`). */
  branch: string;
  /** Between fetches; 0: only at start and before each accept. */
  intervalMs: number;
  log?: (line: string) => void;
  /** Sees every git command's arguments before it runs. For tests. */
  onGit?: (args: readonly string[]) => void;
  /**
   * A pull request for each suggestion (PHLASK_DATA_PULL_REQUESTS=on): run
   * after each pass's pushes. Absent: off. specs/behaviors/pull-requests.md.
   */
  pullRequests?: PullRequests;
}

class GitFailure extends Error {
  override name = "GitFailure";
}

/** A git failure in plain words, and whether it is about one branch only. */
export function classifyFailure(
  message: string,
  operation: "push" | "fetch",
): { problem: SyncProblem; oneBranch: boolean } {
  if (/\[rejected\]|non-fast-forward|fetch first|stale info/u.test(message)) {
    return { problem: "the upstream has changes the server has not fetched yet", oneBranch: true };
  }
  if (/Host key verification failed/u.test(message)) {
    return { problem: "the upstream's identity cannot be checked", oneBranch: false };
  }
  if (/Permission denied \(publickey/u.test(message)) {
    return { problem: "the key was refused", oneBranch: false };
  }
  if (
    /read[- ]only|denied to deploy key|Permission to \S+ denied|insufficient permission|unable to create temporary|unpacker error|unpack failed|protected branch|hook declined|Permission denied|write access/iu.test(
      message,
    )
  ) {
    return {
      problem: operation === "push" ? "the key cannot write" : "the key was refused",
      oneBranch: false,
    };
  }
  if (
    /timed out|Could not resolve|Connection refused|Connection reset|Network is unreachable|No route to host|does not appear to be a git repository|Could not read from remote|unable to access|not found|No such file or directory/iu.test(
      message,
    )
  ) {
    return { problem: "the upstream cannot be reached", oneBranch: false };
  }
  return {
    problem: operation === "push" ? "the push failed" : "the fetch failed",
    oneBranch: operation === "push",
  };
}

/** Runs `step` for each item in turn: ref moves and pushes must not overlap, and stay in order. */
async function inTurn<T>(items: Iterable<T>, step: (item: T) => Promise<void>): Promise<void> {
  for (const item of items) {
    // oxlint-disable-next-line no-await-in-loop -- one ref at a time, in order
    await step(item);
  }
}

/** One task at a time, in arrival order. */
class Lock {
  #tail: Promise<unknown> = Promise.resolve();
  run<T>(task: () => Promise<T>): Promise<T> {
    const result = this.#tail.then(task, task);
    this.#tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

type Refs = Map<string, string>;

export class DataSync {
  readonly gitDir: string;
  readonly branch: string;
  readonly intervalMs: number;
  readonly #log: (line: string) => void;
  readonly #onGit: ((args: readonly string[]) => void) | undefined;
  readonly #pullRequests: PullRequests | undefined;
  /**
   * A reader of the clone, the sync's own, for what a suggestion's pull
   * request says. Not the data API's backend: the first pass runs at start,
   * before the API is mounted, and v0.4.1's pull requests opened there had
   * nothing to read (specs/behaviors/pull-requests.md § The pull request).
   */
  #reader: LocalBackend | undefined;
  /** The data API's writes and the sync's local branch moves. */
  readonly #lock = new Lock();
  /** Passes run one at a time; a pass already waiting covers a new request. */
  #passes: Promise<void> = Promise.resolve();
  #waiting: { fetch: boolean; done: Promise<void> } | null = null;
  #timer: ReturnType<typeof setInterval> | undefined;
  #stopped = false;

  #lastPushAt: string | null = null;
  #lastFetchAt: string | null = null;
  #lastErrorAt: string | null = null;
  #problem: SyncProblem | null = null;
  #pending = 0;
  #diverged: string[] = [];

  constructor(options: DataSyncOptions) {
    this.gitDir = options.gitDir;
    this.branch = options.branch;
    this.intervalMs = options.intervalMs;
    this.#log = options.log ?? (() => {});
    this.#onGit = options.onGit;
    this.#pullRequests = options.pullRequests;
  }

  /** A fetch, the moves it calls for, then every push still waiting. Never throws. */
  sync(): Promise<void> {
    return this.#schedule(true);
  }

  /** Every push still waiting, with no fetch: what a write starts. Never throws. */
  push(): Promise<void> {
    return this.#schedule(false);
  }

  /** Fetch on the timer, when it has one. */
  start(): void {
    if (this.#timer !== undefined || this.intervalMs <= 0 || this.#stopped) {
      return;
    }
    this.#timer = setInterval(() => void this.sync(), this.intervalMs);
    this.#timer.unref();
  }

  /** Stops the timer and waits for the pass running now. */
  async stop(): Promise<void> {
    this.#stopped = true;
    clearInterval(this.#timer);
    this.#timer = undefined;
    await this.settled();
  }

  /** Resolves once no pass is running or waiting. */
  async settled(): Promise<void> {
    let seen: Promise<void> | undefined;
    while (seen !== this.#passes) {
      seen = this.#passes;
      // oxlint-disable-next-line no-await-in-loop -- a pass may queue another
      await seen;
    }
  }

  status(): SyncStatus {
    const state =
      this.#diverged.length > 0
        ? "diverged"
        : this.#pending > 0
          ? "pending"
          : this.#problem !== null
            ? "failing"
            : "ok";
    return {
      sync: "on",
      branch: this.branch,
      state,
      problem: this.#problem,
      lastPushAt: this.#lastPushAt,
      lastFetchAt: this.#lastFetchAt,
      lastErrorAt: this.#lastErrorAt,
      pending: this.#pending,
      diverged: [...this.#diverged],
      ...(this.#pullRequests?.status() ?? PULL_REQUESTS_OFF),
    };
  }

  /**
   * The data API's backend, with its writes under the sync's lock and a push
   * started after each. The visitor's answer never waits for the push. An
   * accept fetches first, so it lands on top of what was merged upstream.
   */
  wrap(inner: LocalBackend): LocalBackend {
    const pullRequests = this.#pullRequests;
    return {
      ...inner,
      // With pull requests on, each submission carries the data API's own
      // `pullRequest` field: the one last seen, or null.
      ...(pullRequests === undefined
        ? {}
        : {
            submissions: async (opts) => {
              const result = await inner.submissions(opts);
              return {
                ...result,
                // Set in place on every call, so it is always the link known now.
                submissions: result.submissions.map((sub) =>
                  Object.assign(sub, { pullRequest: pullRequests.link(sub.id) }),
                ),
              };
            },
            submission: async (id) => {
              const detail = await inner.submission(id);
              return detail === null ? null : { ...detail, pullRequest: pullRequests.link(id) };
            },
          }),
      write: async (input, actor) => {
        const result = await this.#lock.run(() => inner.write(input, actor));
        void this.push();
        return result;
      },
      submit: async (input, actor, id) => {
        const result = await this.#lock.run(() => inner.submit(input, actor, id));
        void this.push();
        return result;
      },
      accept: async (id, actor, commit) => {
        await this.sync();
        const result = await this.#lock.run(() => inner.accept(id, actor, commit));
        void this.push();
        return result;
      },
      reject: async (id, actor, reason) => {
        await this.#lock.run(() => inner.reject(id, actor, reason));
        this.#pullRequests?.rejected(id);
        void this.push();
      },
    };
  }

  #schedule(fetch: boolean): Promise<void> {
    const waiting = this.#waiting;
    if (waiting !== null) {
      // Not started yet: it will see this request's commits too.
      waiting.fetch ||= fetch;
      return waiting.done;
    }
    const entry: { fetch: boolean; done: Promise<void> } = { fetch, done: Promise.resolve() };
    entry.done = this.#passes.then(async () => {
      if (this.#waiting === entry) {
        this.#waiting = null;
      }
      await this.#pass(entry.fetch);
    });
    this.#waiting = entry;
    this.#passes = entry.done;
    return entry.done;
  }

  // --- git ------------------------------------------------------------------

  #git(args: string[], network = false): Promise<string> {
    this.#onGit?.(args);
    return new Promise((resolve, reject) => {
      execFile(
        "git",
        [`--git-dir=${this.gitDir}`, ...args],
        {
          encoding: "utf8",
          // No prompts: a missing credential fails at once. With a deploy key,
          // GIT_SSH_COMMAND (scripts/serve.ts) runs ssh in batch mode too.
          env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" },
          timeout: network ? NETWORK_TIMEOUT_MS : 0,
          killSignal: "SIGKILL",
          maxBuffer: 64 * 1024 * 1024,
        },
        (error, stdout, stderr) => {
          if (error === null) {
            resolve(stdout);
            return;
          }
          // One line, for the log: git's own lines joined.
          const output = `${stderr}\n${stdout}`
            .split("\n")
            .map((line) => line.trim())
            .filter((line) => line !== "")
            .join(" / ");
          const message = error.killed
            ? `timed out after ${NETWORK_TIMEOUT_MS / 1000} s`
            : output || error.message;
          reject(new GitFailure(redactUrls(message)));
        },
      );
    });
  }

  async #refs(prefix: string): Promise<Refs> {
    const out = await this.#git([
      "for-each-ref",
      "--format=%(refname)%00%(objectname)",
      prefix.endsWith("/") ? prefix : `${prefix}/`,
    ]);
    const refs: Refs = new Map();
    for (const line of out.split("\n")) {
      const [name, oid] = line.split("\u0000");
      const id = name?.slice(prefix.length) ?? "";
      if (name?.startsWith(prefix) && SUBMISSION_ID.test(id) && OBJECT_ID.test(oid ?? "")) {
        refs.set(id, oid);
      }
    }
    return refs;
  }

  async #resolve(ref: string): Promise<string | null> {
    try {
      const oid = (await this.#git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])).trim();
      return OBJECT_ID.test(oid) ? oid : null;
    } catch {
      return null;
    }
  }

  /** Whether `a` is in `b`'s history (or is `b`). */
  async #isAncestor(a: string, b: string): Promise<boolean> {
    if (a === b) {
      return true;
    }
    try {
      await this.#git(["merge-base", "--is-ancestor", a, b]);
      return true;
    } catch {
      return false;
    }
  }

  /** Points `ref` at `oid`, only if it is at `old` now (`null`: only if it does not exist). */
  async #setRef(ref: string, oid: string, old: string | null): Promise<void> {
    await this.#git(["update-ref", ref, oid, old ?? "0".repeat(oid.length)]);
  }

  /** Deletes `ref`, only if it is at `old` when given. */
  async #deleteRef(ref: string, old?: string): Promise<void> {
    await this.#git(["update-ref", "-d", ref, ...(old === undefined ? [] : [old])]);
  }

  async #setSeen(ref: string, oid: string | null): Promise<void> {
    if (oid === null) {
      await this.#deleteRef(seenRef(ref));
    } else {
      await this.#git(["update-ref", seenRef(ref), oid]);
    }
  }

  // --- a pass -----------------------------------------------------------------

  async #pass(fetch: boolean): Promise<void> {
    const problems: SyncProblem[] = [];
    try {
      if (fetch && !(await this.#fetch(problems))) {
        return;
      }
      if (fetch) {
        await this.#lock.run(() => this.#follow());
      }
      await this.#pushAll(problems, fetch);
      await this.#pullRequestStep(problems);
    } catch (error) {
      // A local git command failed (the clone itself): say so, and try again next time.
      this.#log(`sync: the pass stopped: ${String(error)}`);
      problems.push(fetch ? "the fetch failed" : "the push failed");
    } finally {
      await this.#count().catch(() => undefined);
      this.#problem = problems[0] ?? null;
      if (problems.length > 0) {
        this.#lastErrorAt = this.#now();
      }
    }
  }

  #now(): string {
    return new Date().toISOString().replace(/\.\d{3}Z$/u, "Z");
  }

  async #fetch(problems: SyncProblem[]): Promise<boolean> {
    const b = this.branch;
    try {
      await this.#git(
        [
          "fetch",
          "--prune",
          "--no-tags",
          "--no-write-fetch-head",
          "--",
          REMOTE,
          // `+` here updates the server's own record of the upstream, never a branch.
          `+refs/heads/${b}:${FETCHED}/heads/${b}`,
          `+${submissionPrefix(b)}*:${FETCHED}/submissions/${b}/*`,
        ],
        true,
      );
      this.#lastFetchAt = this.#now();
      return true;
    } catch (error) {
      const message = String(error instanceof Error ? error.message : error);
      const { problem } = classifyFailure(message, "fetch");
      problems.push(problem);
      this.#log(`sync: could not fetch from the upstream: ${problem}. git said: ${message}`);
      return false;
    }
  }

  /** After a fetch, under the lock: bring local branches up to what people did upstream. */
  async #follow(): Promise<void> {
    const b = this.branch;
    const target = `refs/heads/${b}`;
    const local = await this.#resolve(target);
    const remote = await this.#resolve(`${FETCHED}/heads/${b}`);
    if (local !== null && remote !== null && local !== remote) {
      if (await this.#isAncestor(local, remote)) {
        await this.#setRef(target, remote, local);
        this.#log(`sync: ${b} fast-forwarded to ${remote.slice(0, 7)} from the upstream`);
      }
    }
    if (remote !== null) {
      await this.#setSeen(target, remote);
    }

    const prefix = submissionPrefix(b);
    const locals = await this.#refs(prefix);
    const seen = await this.#refs(seenRef(prefix));
    const fetched = await this.#refs(`${FETCHED}/submissions/${b}/`);
    await inTurn(new Set([...locals.keys(), ...seen.keys(), ...fetched.keys()]), async (id) => {
      const ref = `${prefix}${id}`;
      const l = locals.get(id) ?? null;
      const s = seen.get(id) ?? null;
      const r = fetched.get(id) ?? null;
      if (l === null && r !== null && s !== r) {
        // New upstream, or changed there after a reject here: it is for review.
        await this.#setRef(ref, r, null);
        this.#log(`sync: suggestion ${id} copied in from the upstream`);
      } else if (l !== null && r === null && s !== null && (await this.#isAncestor(l, s))) {
        // Deleted upstream, and nothing new here since: rejected (or merged and tidied) there.
        await this.#deleteRef(ref, l);
        this.#log(`sync: suggestion ${id} was deleted on the upstream, so its branch here is too`);
      } else if (l !== null && r !== null && l !== r && (await this.#isAncestor(l, r))) {
        await this.#setRef(ref, r, l);
        this.#log(`sync: suggestion ${id} fast-forwarded from the upstream`);
      }
      await this.#setSeen(ref, r);
    });
  }

  /** Push what the upstream lacks and delete what was rejected here. Fills `problems`. */
  async #pushAll(problems: SyncProblem[], fetched: boolean): Promise<void> {
    const b = this.branch;
    const target = `refs/heads/${b}`;
    const local = await this.#resolve(target);
    const seen = await this.#resolve(seenRef(target));
    let stop = false;
    const attempt = async (what: string, step: () => Promise<void>) => {
      if (stop) {
        return;
      }
      try {
        await step();
      } catch (error) {
        const message = String(error instanceof Error ? error.message : error);
        const { problem, oneBranch } = classifyFailure(message, "push");
        problems.push(problem);
        this.#log(`sync: could not push ${what}: ${problem}. git said: ${message}`);
        stop = !oneBranch;
      }
    };

    // The served branch, and the side branch while it is diverged.
    if (local !== null) {
      const ahead = seen === null || (local !== seen && (await this.#isAncestor(seen, local)));
      const diverged =
        seen !== null && local !== seen && !ahead && !(await this.#isAncestor(local, seen));
      if (ahead) {
        await attempt(target, async () => {
          await this.#pushRef(local, target);
          await this.#setSeen(target, local);
        });
      } else if (diverged) {
        if (fetched) {
          this.#log(
            `sync: ${b} has diverged from the upstream: each has commits the other lacks. ` +
              `Nothing is pushed to ${b} until a person merges ${divergedBranch(b).slice(11)} into it.`,
          );
        }
        const side = divergedBranch(b);
        const sideSeen = await this.#resolve(seenRef(side));
        if (sideSeen !== local) {
          await attempt(side, async () => {
            await this.#pushRef(local, side);
            await this.#setSeen(side, local);
          });
        }
      } else {
        // In step: the side branch, if the server made one, has been merged.
        const side = divergedBranch(b);
        const sideSeen = await this.#resolve(seenRef(side));
        if (sideSeen !== null && (await this.#isAncestor(sideSeen, local))) {
          await attempt(side, async () => {
            await this.#deleteRemote(side, sideSeen);
            await this.#setSeen(side, null);
          });
        }
      }
    }

    // The submission branches.
    const prefix = submissionPrefix(b);
    const locals = await this.#refs(prefix);
    const seenSubs = await this.#refs(seenRef(prefix));
    await inTurn(new Set([...locals.keys(), ...seenSubs.keys()]), async (id) => {
      const ref = `${prefix}${id}`;
      const l = locals.get(id) ?? null;
      const s = seenSubs.get(id) ?? null;
      if (l === s) {
        return;
      }
      if (l === null && s !== null) {
        await attempt(ref, async () => {
          await this.#deleteRemote(ref, s);
          await this.#setSeen(ref, null);
        });
      } else if (l !== null && s === null) {
        // Accepted before its own push: it travels with the served branch.
        if (local !== null && (await this.#isAncestor(l, local))) {
          return;
        }
        await attempt(ref, async () => {
          await this.#pushRef(l, ref);
          await this.#setSeen(ref, l);
        });
      } else if (l !== null && s !== null && (await this.#isAncestor(s, l))) {
        await attempt(ref, async () => {
          await this.#pushRef(l, ref);
          await this.#setSeen(ref, l);
        });
      }
    });
  }

  /**
   * With pull requests on: open what is missing, close what was rejected
   * here, and reject what was closed on GitHub without merging: its local
   * branch is deleted only if still at the head GitHub showed, then the
   * delete is pushed with the usual lease.
   */
  async #pullRequestStep(problems: SyncProblem[]): Promise<void> {
    const pullRequests = this.#pullRequests;
    if (pullRequests === undefined) {
      return;
    }
    const { reject } = await pullRequests.step(await this.#openSubmissions(), (id) =>
      this.#describe(id),
    );
    if (reject.length === 0) {
      return;
    }
    const prefix = submissionPrefix(this.branch);
    await this.#lock.run(() =>
      inTurn(reject, async ({ id, head }) => {
        try {
          await this.#deleteRef(`${prefix}${id}`, head);
          this.#log(`sync: suggestion ${id} was closed on GitHub, so its branch is deleted`);
        } catch {
          this.#log(`sync: suggestion ${id} has moved since its pull request closed; kept`);
        }
      }),
    );
    await this.#pushAll(problems, false);
  }

  /** What a suggestion changes, read from the clone, for its pull request; `changes: null` when it cannot be read. */
  async #describe(id: string): Promise<PullRequestContent> {
    this.#reader ??= localBackend({ gitDir: this.gitDir, branch: this.branch, submodule: null });
    try {
      const detail = await this.#reader.submission(id);
      if (detail === null) {
        return { changes: null, subject: null };
      }
      const changes: ChangedRecord[] = detail.changes.map((change) => ({
        sheet: change.sheet,
        path: change.path,
        status: change.status,
        before: change.before,
        after: change.after,
      }));
      return { changes, subject: detail.subject };
    } catch {
      return { changes: null, subject: null };
    }
  }

  /** The open suggestions (not in the data branch's history), and whether the upstream has each as here. */
  async #openSubmissions(): Promise<OpenSubmission[]> {
    const b = this.branch;
    const tip = await this.#resolve(`refs/heads/${b}`);
    const prefix = submissionPrefix(b);
    const locals = await this.#refs(prefix);
    const seen = await this.#refs(seenRef(prefix));
    const open: OpenSubmission[] = [];
    await inTurn(locals, async ([id, head]) => {
      if (tip !== null && (await this.#isAncestor(head, tip))) {
        return;
      }
      open.push({ id, head, onUpstream: seen.get(id) === head });
    });
    return open;
  }

  /** Moves `ref` on the upstream to `oid`, forward only. */
  async #pushRef(oid: string, ref: string): Promise<void> {
    await this.#git(["push", "--porcelain", "--", REMOTE, `${oid}:${ref}`], true);
    this.#lastPushAt = this.#now();
    this.#log(`sync: pushed ${ref} (${oid.slice(0, 7)})`);
  }

  /** Deletes `ref` on the upstream, only if it is still at `expected`. */
  async #deleteRemote(ref: string, expected: string): Promise<void> {
    try {
      await this.#git(
        ["push", "--porcelain", `--force-with-lease=${ref}:${expected}`, "--", REMOTE, `:${ref}`],
        true,
      );
      this.#lastPushAt = this.#now();
      this.#log(`sync: deleted ${ref} on the upstream`);
    } catch (error) {
      // Already gone there: nothing left to do.
      if (!/remote ref does not exist/u.test(String(error))) {
        throw error;
      }
    }
  }

  /** What is waiting, and what has diverged, for the status. */
  async #count(): Promise<void> {
    const b = this.branch;
    const target = `refs/heads/${b}`;
    const local = await this.#resolve(target);
    const seen = await this.#resolve(seenRef(target));
    let pending = 0;
    const diverged: string[] = [];
    if (local !== null && local !== seen) {
      if (seen === null || !(await this.#isAncestor(local, seen))) {
        pending += 1;
        if (seen !== null && !(await this.#isAncestor(seen, local))) {
          diverged.push(b);
        }
      }
    }
    const prefix = submissionPrefix(b);
    const locals = await this.#refs(prefix);
    const seenSubs = await this.#refs(seenRef(prefix));
    await inTurn(new Set([...locals.keys(), ...seenSubs.keys()]), async (id) => {
      const l = locals.get(id) ?? null;
      const s = seenSubs.get(id) ?? null;
      if (l === s) {
        return;
      }
      if (l === null) {
        pending += 1;
      } else if (s === null) {
        if (local === null || !(await this.#isAncestor(l, local))) {
          pending += 1;
        }
      } else if (!(await this.#isAncestor(l, s))) {
        pending += 1;
        if (!(await this.#isAncestor(s, l))) {
          diverged.push(`${prefix.slice(11)}${id}`);
        }
      }
    });
    this.#pending = pending;
    this.#diverged = diverged;
  }
}
