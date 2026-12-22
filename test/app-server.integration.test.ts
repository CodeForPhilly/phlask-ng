// The app server (`bun run start`) on a synthetic data repository and a
// small stand-in for dist/: files, the index.html fallback, the API at /api
// with the same authorize, and the Host check. Asserts on its own answers,
// not on what else reaches the port.

import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import path from "node:path";
import { type AppServer, startAppServer } from "../server/app-server.ts";
import { NOT_LOCAL } from "../server/authorize.ts";
import { buildSampleRepo } from "../server/sample-data.ts";
import { projectRoot } from "./support/devServer.ts";

mkdirSync(path.join(projectRoot, ".data/test"), { recursive: true });
const scratch = mkdtempSync(path.join(projectRoot, ".data/test/app-server-"));
let server: AppServer | undefined;

beforeAll(async () => {
  const gitDir = path.join(scratch, "data.git");
  await buildSampleRepo(gitDir, projectRoot);
  const dist = path.join(scratch, "dist");
  mkdirSync(path.join(dist, "assets"), { recursive: true });
  writeFileSync(path.join(dist, "index.html"), "<!doctype html><title>app</title>\n");
  writeFileSync(path.join(dist, "assets", "index-abc123.js"), "console.log(1);\n");
  writeFileSync(path.join(scratch, "secret.txt"), "outside dist\n");
  server = await startAppServer({
    distDir: dist,
    gitDir,
    branch: "main",
    port: 0,
    allowedHosts: ["phlask.example.org"],
  });
});

afterAll(async () => {
  await server?.stop();
  rmSync(scratch, { recursive: true, force: true });
});

/** A request with the Host header given, which fetch would not let us set. */
function call(
  pathname: string,
  options: { method?: string; host?: string; body?: string } = {},
): Promise<{ status: number; headers: Record<string, unknown>; body: string }> {
  const url = new URL(server?.url ?? "http://127.0.0.1:1");
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: url.hostname,
        port: url.port,
        path: pathname,
        method: options.method ?? "GET",
        headers: {
          host: options.host ?? url.host,
          ...(options.body === undefined ? {} : { "content-type": "application/json" }),
        },
      },
      (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          body += chunk;
        });
        response.on("end", () =>
          resolve({ status: response.statusCode ?? 0, headers: response.headers, body }),
        );
      },
    );
    req.on("error", reject);
    req.end(options.body);
  });
}

test("listens on this computer only by default", () => {
  expect(server?.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/u);
});

test("serves the build's files, hashed assets for good", async () => {
  const index = await call("/");
  expect(index.status).toBe(200);
  expect(index.body).toContain("<title>app</title>");
  expect(index.headers["cache-control"]).toBe("no-cache");
  const asset = await call("/assets/index-abc123.js");
  expect(asset.headers["content-type"]).toBe("text/javascript; charset=utf-8");
  expect(asset.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
});

test("any other page is the app, so links into it load", async () => {
  const review = await call("/review/0123456789abcdef0123");
  expect(review.status).toBe(200);
  expect(review.body).toContain("<title>app</title>");
  // Never a file outside the build.
  const outside = await call("/../secret.txt");
  expect(outside.body).not.toContain("outside dist");
  const encoded = await call("/%2e%2e/secret.txt");
  expect(encoded.body).not.toContain("outside dist");
  expect((await call("/", { method: "POST" })).status).toBe(405);
});

test("serves the data API at /api", async () => {
  const health = await call("/api/v0/health");
  expect(health.status).toBe(200);
  expect(JSON.parse(health.body)).toMatchObject({ status: "ok", branch: "main" });
  const sheets = JSON.parse((await call("/api/v0/sheets")).body) as {
    sheets: { name: string; policy?: { submissions: unknown } }[];
  };
  expect(sheets.sheets.find((sheet) => sheet.name === "resources")?.policy?.submissions).toEqual({
    mode: "submission",
    allow: ["create", "update"],
  });
});

test("uses the same rule: reviewing only from this computer", async () => {
  const local = await call("/api/v0/submissions/00000000000000000000/reject", {
    method: "POST",
  });
  expect(JSON.parse(local.body)).toMatchObject({ code: "submission_not_found" });
  // An allowed public name, as a proxy on this machine would forward it.
  const proxied = await call("/api/v0/submissions/00000000000000000000/reject", {
    method: "POST",
    host: "phlask.example.org",
  });
  expect(proxied.status).toBe(403);
  expect(JSON.parse(proxied.body)).toMatchObject({ code: "not_authorized", detail: NOT_LOCAL });
});

test("refuses host names it was not told to serve", async () => {
  const rebound = await call("/api/v0/health", { host: "attacker.example:4174" });
  expect(rebound.status).toBe(403);
  expect((await call("/", { host: "PHLASK.example.org" })).status).toBe(200);
});

test("answers the probes under any host, with no data", async () => {
  const answers = await Promise.all(
    ["10.2.3.4:4174", "attacker.example", "127.0.0.1"].flatMap((host) => [
      call("/healthz", { host }),
      call("/readyz", { host }),
    ]),
  );
  for (const answer of answers) {
    expect(answer.status).toBe(200);
    expect(answer.body).toBe("ok\n");
    expect(answer.headers["cache-control"]).toBe("no-store");
  }
  const head = await call("/readyz?probe=1", { method: "HEAD", host: "10.2.3.4" });
  expect(head.status).toBe(200);
  expect(head.body).toBe("");
  expect((await call("/healthz", { method: "POST", host: "10.2.3.4" })).status).toBe(405);
  // With sync off, /syncz says so, under any host too, and carries nothing else.
  const syncs = await Promise.all(
    ["10.2.3.4:4174", "attacker.example"].map((host) => call("/syncz", { host })),
  );
  for (const sync of syncs) {
    expect(sync.status).toBe(200);
    expect(JSON.parse(sync.body)).toEqual({ sync: "off" });
    expect(sync.headers["content-type"]).toBe("application/json");
    expect(sync.headers["cache-control"]).toBe("no-store");
  }
  expect((await call("/syncz", { method: "HEAD", host: "10.2.3.4" })).body).toBe("");
  // Only those paths skip the host check.
  expect((await call("/healthz/x", { host: "10.2.3.4" })).status).toBe(403);
});

test("is not ready when the data clone cannot be read, and still live", async () => {
  const gitDir = path.join(scratch, "gone.git");
  await buildSampleRepo(gitDir, projectRoot);
  const other = await startAppServer({
    distDir: path.join(scratch, "dist"),
    gitDir,
    branch: "main",
    port: 0,
  });
  try {
    const url = new URL(other.url);
    const get = async (pathname: string) => {
      const response = await fetch(new URL(pathname, url));
      return { status: response.status, body: await response.text() };
    };
    expect((await get("/readyz")).status).toBe(200);
    rmSync(gitDir, { recursive: true, force: true });
    const ready = await get("/readyz");
    expect(ready.status).toBe(503);
    expect(ready.body).not.toContain(scratch);
    expect((await get("/healthz")).status).toBe(200);
  } finally {
    await other.stop();
  }
});
