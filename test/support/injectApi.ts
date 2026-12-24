// The data API as the dev server mounts it, in this process with no port:
// a typed client whose requests go straight to a Fastify instance. For tests
// that compare what the API answers with what the static site holds.

import Fastify from "fastify";
import { gitsheetsApi, localBackend } from "gitsheets-api";
import { type Client, createClient } from "gitsheets-api/client";
import { authorize, beforeWrite } from "../../server/authorize.ts";

export async function withApi<T>(
  binding: { gitDir: string; branch: string },
  /** `client`, typed; `get`, the raw answer to a GET of any path (`/api/v0/health`). */
  read: (client: Client, get: (url: string) => Promise<Response>) => Promise<T>,
): Promise<T> {
  const app = Fastify();
  await app.register(gitsheetsApi, {
    prefix: "/api",
    backend: localBackend({ gitDir: binding.gitDir, branch: binding.branch, submodule: null }),
    authorize,
    beforeWrite,
  });
  await app.ready();
  const inject = async (input: string | URL | Request): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const reply = await app.inject({ method: "GET", url: `${url.pathname}${url.search}` });
    const headers = new Headers();
    for (const [name, value] of Object.entries(reply.headers)) {
      if (value !== undefined) {
        headers.set(name, Array.isArray(value) ? value.join(", ") : String(value));
      }
    }
    return new Response(reply.statusCode === 304 ? null : reply.rawPayload, {
      status: reply.statusCode,
      headers,
    });
  };
  try {
    return await read(
      createClient({ baseUrl: "http://api.invalid/api", fetch: inject as typeof fetch }),
      inject,
    );
  } finally {
    await app.close();
  }
}
