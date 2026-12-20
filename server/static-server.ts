// A plain static file server for trying the static site as GitHub Pages
// serves it: the files only, under a base path, with no fallback page and no
// rewrites. A folder's address answers with its index.html; a folder named
// without its trailing slash is redirected to it; anything else missing is 404.

import { statSync } from "node:fs";
import path from "node:path";

export interface StaticServer {
  /** The site's address, base path included. */
  url: string;
  /** Every path asked for, with its query, in order. */
  requests: string[];
  stop: () => Promise<void>;
}

export interface StaticServerOptions {
  dir: string;
  /** Such as `/phlask-ng/`; ends in `/`. */
  base: string;
  /** Default: a free port. */
  port?: number;
  hostname?: string;
}

function kind(file: string): "file" | "dir" | null {
  try {
    const stats = statSync(file);
    return stats.isDirectory() ? "dir" : stats.isFile() ? "file" : null;
  } catch {
    return null;
  }
}

const notFound = () => new Response("Not found\n", { status: 404 });

export function startStaticServer(options: StaticServerOptions): StaticServer {
  const root = path.resolve(options.dir);
  const { base } = options;
  const requests: string[] = [];

  const server = Bun.serve({
    port: options.port ?? 0,
    hostname: options.hostname ?? "127.0.0.1",
    fetch(request) {
      const url = new URL(request.url);
      requests.push(`${url.pathname}${url.search}`);
      if (`${url.pathname}/` === base) {
        return Response.redirect(`${base}${url.search}`, 301);
      }
      if (!url.pathname.startsWith(base)) {
        return notFound();
      }
      let relative: string;
      try {
        relative = decodeURIComponent(url.pathname.slice(base.length));
      } catch {
        return notFound();
      }
      if (relative.split("/").some((part) => part === "..")) {
        return notFound();
      }
      const file = path.join(root, relative);
      const found = kind(file);
      if (found === "dir") {
        if (!url.pathname.endsWith("/")) {
          return Response.redirect(`${url.pathname}/${url.search}`, 301);
        }
        const index = path.join(file, "index.html");
        return kind(index) === "file" ? new Response(Bun.file(index)) : notFound();
      }
      return found === "file" ? new Response(Bun.file(file)) : notFound();
    },
  });

  return {
    url: `http://${server.hostname}:${server.port}${base}`,
    requests,
    stop: async () => {
      await server.stop(true);
    },
  };
}
