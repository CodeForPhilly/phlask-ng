// A stand-in for GitHub's pull requests API, on 127.0.0.1, for the pull
// request tests (specs/behaviors/pull-requests.md). It records every call,
// keeps pull requests in memory, reads each head's commit from a local bare
// repository standing in for the data repository, and can be told to fail
// (any status, any headers) or to be down. Invented data only.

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

export class FakeGithub {
  readonly repo: string;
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
