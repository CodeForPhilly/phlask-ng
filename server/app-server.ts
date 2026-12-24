// The app server: the built app (`bun run build` → dist/) and the data API
// at /api, from one origin, with the same authorize as the dev server. Plain
// node:http, so it runs in Bun or Node. See specs/behaviors/suggestions.md §
// The app server.
//
// - /api/…: the data API (gitsheets-api's Node handler). The waiting list's
//   answers (/api/v0/submissions…, and a read by a ref the bound branch has
//   not reached, such as a submission's) are made private: no shared or
//   browser cache keeps them, and they vary with the session
//   (specs/behaviors/pending.md § The request, § What a read by ref shows).
// - A file of the build: that file. /assets/ files carry a content hash and
//   are cached for good; everything else is revalidated.
// - Anything else (a GET or HEAD): index.html, so /review/<id> loads.
// - /auth/…: sign-in, when it is on (specs/behaviors/sign-in.md); with it
//   off, nothing is different: such a path gets index.html like any other.
// - /healthz and /readyz: for probes, under any Host, with no data
//   (specs/deployment.md § Health). /syncz: the sync's state, the same way
//   (specs/behaviors/sync.md § Status).
//
// Requests whose Host is not a loopback name, or a name in `allowedHosts`, are
// refused, as Vite's dev server refuses them: a web page cannot read the data
// through a maintainer's browser by DNS rebinding.

import { createReadStream, statSync } from "node:fs";
import { type IncomingMessage, type ServerResponse, createServer } from "node:http";
import { type AddressInfo } from "node:net";
import path from "node:path";
import { type LocalBackend, isLoopbackHost, localBackend, parseHost } from "gitsheets-api";
import { createNodeHandler } from "gitsheets-api/node";
import { API_PREFIX } from "../src/lib/config.ts";
import { beforeWrite, makeAuthorize } from "./authorize.ts";
import { branchTip } from "./data-repo.ts";
import { type DataSync } from "./data-sync.ts";
import { DEFAULT_COMMIT_AUTHOR } from "./settings.ts";
import { type SignIn } from "./sign-in.ts";
import { type RefRule, refRule } from "./submission-refs.ts";

export const DEFAULT_PORT = 4174;
export const DEFAULT_HOST = "127.0.0.1";
/** Liveness: the server answers. Reads nothing. */
export const LIVE_PATH = "/healthz";
/** Readiness: the data clone's branch resolves to a commit. */
export const READY_PATH = "/readyz";
/** The sync's state, as JSON: specs/behaviors/sync.md § Status. */
export const SYNC_PATH = "/syncz";
/** The waiting list's routes: the list, with `include=changes` too, and each submission. */
export const SUBMISSIONS_PATH = `${API_PREFIX}/v0/submissions`;
/** On every answer of the waiting list's routes: never kept by a shared cache, never served again. */
export const PRIVATE_CACHE_CONTROL = "private, no-store";

export interface AppServerOptions {
  /** The built app: dist/ from `bun run build`. */
  distDir: string;
  /** The data clone and the branch to serve and write. */
  gitDir: string;
  branch: string;
  /** Default 127.0.0.1: this computer only. */
  host?: string;
  /** Default 4174; 0 picks a free port. */
  port?: number;
  /** Host names served besides localhost, 127.0.0.1 and [::1]. */
  allowedHosts?: readonly string[];
  /**
   * Sync with the upstream (PHLASK_DATA_SYNC=on): the API's writes go through
   * it, its timer starts with the server and stops with it. Absent: off.
   */
  sync?: DataSync;
  /**
   * Sign-in (PHLASK_AUTH_PROVIDERS): the /auth routes, and the waiting list
   * gated on a role. Absent: off, and the server is v0.3.0's.
   */
  signIn?: SignIn;
  /**
   * The author of every suggestion's commit (PHLASK_COMMIT_AUTHOR_NAME,
   * PHLASK_COMMIT_AUTHOR_EMAIL): the app, never a person. Default
   * `PHLASK map <phlask-map@noreply.invalid>`.
   */
  commitAuthor?: { name: string; email: string };
}

/**
 * The backend, with a suggestion's commit authored by the app
 * (specs/behaviors/suggestions.md § Publishing). Only a submission by the
 * anonymous actor, which every suggestion is: an accept or a reject keeps
 * the data API's author, `local-maintainer`.
 */
export function withSuggestionAuthor(
  inner: LocalBackend,
  author: { name: string; email: string },
): LocalBackend {
  return {
    ...inner,
    submit: (input, actor, id) =>
      inner.submit(
        actor.kind === "anonymous" ? { ...input, commit: { ...input.commit, author } } : input,
        actor,
        id,
      ),
  };
}

export interface AppServer {
  url: string;
  stop: () => Promise<void>;
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".geojson": "application/geo+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

/** Whether a request is for one of the waiting list's routes, by its decoded path. */
export function isSubmissionsPath(url: string | undefined): boolean {
  let pathname: string;
  try {
    pathname = decodeURIComponent(new URL(url ?? "/", "http://app.invalid").pathname);
  } catch {
    return false;
  }
  return pathname === SUBMISSIONS_PATH || pathname.startsWith(`${SUBMISSIONS_PATH}/`);
}

/** The ref a data API read names: `?ref=` once, or the ref `/v0/refs/{ref}` resolves; else `null`. */
export function readRef(method: string | undefined, url: string | undefined): string | null {
  if (method !== "GET" && method !== "HEAD") {
    return null;
  }
  const parsed = new URL(url ?? "/", "http://app.invalid");
  const refsPrefix = `${API_PREFIX}/v0/refs/`;
  if (parsed.pathname.startsWith(refsPrefix)) {
    try {
      const ref = parsed.pathname
        .slice(refsPrefix.length)
        .split("/")
        .map(decodeURIComponent)
        .join("/");
      return ref === "" ? null : ref;
    } catch {
      return null;
    }
  }
  if (!parsed.pathname.startsWith(`${API_PREFIX}/v0/`)) {
    return null;
  }
  const refs = parsed.searchParams.getAll("ref");
  return refs.length === 1 && refs[0] !== "" ? (refs[0] ?? null) : null;
}

/** Whether a request reads the data at a ref the rule does not find public. */
async function readsWaitingRef(request: IncomingMessage, refs: RefRule): Promise<boolean> {
  const ref = readRef(request.method, request.url);
  return ref !== null && !(await refs.isPublic(ref));
}

const PRIVATE_HEADERS = new Set(["cache-control", "vary", "x-content-type-options"]);

/**
 * Makes every answer on `response` private, whatever status the data API
 * answers with: `Cache-Control: private, no-store` in place of its own,
 * `Cookie` added to any `Vary` it set, and `nosniff`. The data API's Fastify
 * instance takes no hook once built, so this wraps `writeHead`, which Fastify
 * calls with its headers as an object.
 */
export function keepPrivate(response: ServerResponse): void {
  const writeHead = response.writeHead.bind(response) as (...args: unknown[]) => ServerResponse;
  response.writeHead = ((...args: unknown[]) => {
    const vary = new Set<string>();
    const collect = (value: unknown) => {
      for (const name of String(value ?? "").split(",")) {
        if (name.trim() !== "") {
          vary.add(name.trim());
        }
      }
    };
    collect(response.getHeader("vary"));
    for (const arg of args.slice(1)) {
      if (arg !== null && typeof arg === "object" && !Array.isArray(arg)) {
        const headers = arg as Record<string, unknown>;
        for (const key of Object.keys(headers)) {
          if (PRIVATE_HEADERS.has(key.toLowerCase())) {
            if (key.toLowerCase() === "vary") {
              collect(headers[key]);
            }
            delete headers[key];
          }
        }
      }
    }
    if (![...vary].some((name) => name.toLowerCase() === "cookie")) {
      vary.add("Cookie");
    }
    response.setHeader("cache-control", PRIVATE_CACHE_CONTROL);
    response.setHeader("vary", [...vary].join(", "));
    response.setHeader("x-content-type-options", "nosniff");
    return writeHead(...args);
  }) as typeof response.writeHead;
}

function isFile(file: string): boolean {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

function send(response: ServerResponse, status: number, text: string, head = false): void {
  response.writeHead(status, {
    "content-type": "text/plain; charset=utf-8",
    "cache-control": "no-store",
  });
  response.end(head ? undefined : `${text}\n`);
}

/**
 * The probes' answers, before the host check: a probe names the pod's
 * address. Neither carries data. `true` when the request was one of them.
 */
async function answerHealth(
  request: IncomingMessage,
  response: ServerResponse,
  gitDir: string,
  branch: string,
  sync: DataSync | undefined,
): Promise<boolean> {
  const pathname = (request.url ?? "/").split("?")[0];
  if (pathname !== LIVE_PATH && pathname !== READY_PATH && pathname !== SYNC_PATH) {
    return false;
  }
  const head = request.method === "HEAD";
  if (request.method !== "GET" && !head) {
    send(response, 405, "Method not allowed");
    return true;
  }
  if (pathname === LIVE_PATH) {
    send(response, 200, "ok", head);
    return true;
  }
  if (pathname === SYNC_PATH) {
    response.writeHead(200, {
      "content-type": "application/json",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    response.end(head ? undefined : `${JSON.stringify(sync?.status() ?? { sync: "off" })}\n`);
    return true;
  }
  const ready = (await branchTip(gitDir, branch)) !== null;
  send(
    response,
    ready ? 200 : 503,
    ready ? "ok" : "not ready: the data clone cannot be read",
    head,
  );
  return true;
}

function serveFile(
  request: IncomingMessage,
  response: ServerResponse,
  file: string,
  immutable: boolean,
) {
  response.writeHead(200, {
    "content-type": TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream",
    "content-length": statSync(file).size,
    "cache-control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
    "x-content-type-options": "nosniff",
  });
  if (request.method === "HEAD") {
    response.end();
    return;
  }
  createReadStream(file).pipe(response);
}

export async function startAppServer(options: AppServerOptions): Promise<AppServer> {
  const root = path.resolve(options.distDir);
  const index = path.join(root, "index.html");
  if (!isFile(index)) {
    throw new Error(`${index} is missing. Build the app first: bun run build`);
  }
  const allowed = new Set((options.allowedHosts ?? []).map((name) => name.toLowerCase()));
  const served = (host: string | undefined) =>
    isLoopbackHost(host) || allowed.has(parseHost(host ?? "")?.name ?? "");
  const backend = withSuggestionAuthor(
    localBackend({ gitDir: options.gitDir, branch: options.branch, submodule: null }),
    options.commitAuthor ?? DEFAULT_COMMIT_AUTHOR,
  );
  const apiBackend = options.sync === undefined ? backend : options.sync.wrap(backend);
  // Which reads by ref show suggestions (specs/behaviors/pending.md § What a read by ref shows).
  const refs = refRule(backend, options.gitDir);
  const api = await createNodeHandler({
    prefix: API_PREFIX,
    backend: apiBackend,
    authorize: makeAuthorize(options.signIn, refs),
    beforeWrite,
  });

  const server = createServer(async (request, response) => {
    if (await answerHealth(request, response, options.gitDir, options.branch, options.sync)) {
      return;
    }
    if (!served(request.headers.host)) {
      send(
        response,
        403,
        "This host name is not served. Add it to PHLASK_ALLOWED_HOSTS to serve it.",
      );
      return;
    }
    if (options.signIn !== undefined && (await options.signIn.handle(request, response))) {
      return;
    }
    if (isSubmissionsPath(request.url) || (await readsWaitingRef(request, refs))) {
      keepPrivate(response);
    }
    api(request, response, () => {
      if (request.method !== "GET" && request.method !== "HEAD") {
        send(response, 405, "Method not allowed");
        return;
      }
      let pathname: string;
      try {
        pathname = decodeURIComponent(new URL(request.url ?? "/", "http://app.invalid").pathname);
      } catch {
        send(response, 400, "Bad request");
        return;
      }
      const file = path.join(root, pathname);
      if (file.startsWith(`${root}${path.sep}`) && isFile(file)) {
        serveFile(request, response, file, pathname.startsWith("/assets/"));
        return;
      }
      serveFile(request, response, index, false);
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? DEFAULT_PORT, options.host ?? DEFAULT_HOST, () => resolve());
  });
  options.sync?.start();
  const address = server.address() as AddressInfo;
  const shownHost = address.family === "IPv6" ? `[${address.address}]` : address.address;
  return {
    url: `http://${shownHost}:${address.port}`,
    stop: async () => {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
      await api.close();
      await options.sync?.stop();
    },
  };
}
