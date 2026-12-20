// The app server: the built app (`bun run build` → dist/) and the data API
// at /api, from one origin, with the same authorize as the dev server. Plain
// node:http, so it runs in Bun or Node. See specs/behaviors/suggestions.md §
// The app server.
//
// - /api/…: the data API (gitsheets-api's Node handler).
// - A file of the build: that file. /assets/ files carry a content hash and
//   are cached for good; everything else is revalidated.
// - Anything else (a GET or HEAD): index.html, so /review/<id> loads.
//
// Requests whose Host is not a loopback name, or a name in `allowedHosts`, are
// refused, as Vite's dev server refuses them: a web page cannot read the data
// through a maintainer's browser by DNS rebinding.

import { createReadStream, statSync } from "node:fs";
import { type IncomingMessage, type ServerResponse, createServer } from "node:http";
import { type AddressInfo } from "node:net";
import path from "node:path";
import { localBackend } from "gitsheets-api";
import { createNodeHandler } from "gitsheets-api/node";
import { API_PREFIX } from "../src/lib/config.ts";
import { authorize } from "./authorize.ts";

export const DEFAULT_PORT = 4174;
export const DEFAULT_HOST = "127.0.0.1";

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

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** The name in a Host header, lower case, without its port. */
export function hostName(host: string | undefined): string {
  const match = /^(\[[0-9a-f:.]+\]|[^:[\]]+)(?::\d+)?$/iu.exec((host ?? "").trim());
  return match ? match[1].toLowerCase() : "";
}

function isFile(file: string): boolean {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

function send(response: ServerResponse, status: number, text: string): void {
  response.writeHead(status, { "content-type": "text/plain; charset=utf-8" });
  response.end(`${text}\n`);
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
  const allowed = new Set([
    ...LOOPBACK_HOSTS,
    ...(options.allowedHosts ?? []).map((name) => name.toLowerCase()),
  ]);
  const api = await createNodeHandler({
    prefix: API_PREFIX,
    backend: localBackend({ gitDir: options.gitDir, branch: options.branch, submodule: null }),
    authorize,
  });

  const server = createServer((request, response) => {
    if (!allowed.has(hostName(request.headers.host))) {
      send(
        response,
        403,
        "This host name is not served. Add it to PHLASK_ALLOWED_HOSTS to serve it.",
      );
      return;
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
    },
  };
}
