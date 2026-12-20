// Builds the static site: the app in static mode plus the data files it
// reads, for one commit of the data. GitHub Pages serves files only, so the
// data API runs here, once, in this process: the export mounts gitsheets-api
// over this checkout's data clone, asks it what the app would ask, and writes
// the answers as files (layout: src/lib/staticData.ts). Records are written
// whole, as the API returns them: the site publishes every field of every
// record, hidden and closed places included, at that commit.
//
// The same app commit and data commit give the same files.

import { readdirSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import Fastify from "fastify";
import { gitsheetsApi, localBackend } from "gitsheets-api";
import { type Client, createClient } from "gitsheets-api/client";
import { build } from "vite";
import { readApiData } from "../src/lib/apiData.ts";
import {
  CURRENT_FILE,
  type StaticCurrent,
  type StaticResources,
  providersFile,
  resourcesFile,
} from "../src/lib/staticData.ts";
import { type DataRepo, ensureDataRepo } from "./data-repo.ts";
import { type DataSettings, describeUpstream } from "./settings.ts";

/** Where the site is served on GitHub Pages for this repository. */
export const DEFAULT_BASE = "/phlask-ng/";

export class ExportError extends Error {
  override name = "ExportError";
}

export interface ExportOptions {
  settings: DataSettings;
  /** The folder to write the site into. Emptied first. */
  outDir: string;
  /** The path the site is served under, such as `/phlask-ng/` or `/`. */
  base: string;
  /** Vite's own output. Default: warnings only. */
  viteLogLevel?: "info" | "warn" | "error" | "silent";
  log?: (line: string) => void;
}

export interface ExportResult {
  outDir: string;
  base: string;
  current: StaticCurrent;
  sample: boolean;
  /** Resources written. */
  resources: number;
  /** Providers written. */
  providers: number;
  /** Every file in the site, relative to `outDir`, sorted. */
  files: string[];
}

/** `/phlask-ng` → `/phlask-ng/`. Refuses a relative or odd base, which the router could not use. */
export function normalizeBase(raw: string): string {
  const base = raw.trim().endsWith("/") ? raw.trim() : `${raw.trim()}/`;
  if (!/^\/(?:[\w.~-]+\/)*$/u.test(base) || base.split("/").some((part) => /^\.+$/u.test(part))) {
    throw new ExportError(
      `The base path "${raw}" will not work. Give a path from the site's root, such as /phlask-ng/ or /.`,
    );
  }
  return base;
}

/** Refuses an output folder that would empty the project or a folder holding it. */
export function checkOutDir(outDir: string, projectRoot: string): void {
  const relative = path.relative(outDir, projectRoot);
  if (relative === "" || !relative.startsWith("..")) {
    throw new ExportError(
      `The output folder ${outDir} is the project or holds it, and the export empties it first. ` +
        "Choose a folder of its own, such as dist.",
    );
  }
}

/** A `fetch` that sends each request to the Fastify instance in this process: no port, no network. */
function injectFetch(app: ReturnType<typeof Fastify>): typeof fetch {
  const handler = async (input: string | URL | Request): Promise<Response> => {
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
  return handler as typeof fetch;
}

/** Runs `read` against gitsheets-api mounted over `repo` in this process. */
async function withApi<T>(repo: DataRepo, read: (client: Client) => Promise<T>): Promise<T> {
  const app = Fastify();
  await app.register(gitsheetsApi, {
    prefix: "/api",
    backend: localBackend({ gitDir: repo.gitDir, branch: repo.ref, submodule: null }),
  });
  await app.ready();
  try {
    return await read(
      createClient({ baseUrl: "http://export.invalid/api", fetch: injectFetch(app) }),
    );
  } finally {
    await app.close();
  }
}

function listFiles(dir: string, prefix = ""): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? listFiles(path.join(dir, entry.name), `${prefix}${entry.name}/`)
      : [`${prefix}${entry.name}`],
  );
}

async function writeJson(outDir: string, file: string, value: unknown): Promise<void> {
  const target = path.join(outDir, file);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, `${JSON.stringify(value)}\n`);
}

export async function exportStaticSite(options: ExportOptions): Promise<ExportResult> {
  const { settings } = options;
  const log = options.log ?? (() => {});
  const base = normalizeBase(options.base);
  const outDir = path.resolve(options.outDir);
  checkOutDir(outDir, settings.projectRoot);

  // The data first, so broken settings stop the export before anything is built.
  const repo = await ensureDataRepo(settings, log);
  const source = describeUpstream(settings);
  log(`Data: ${source}, branch ${repo.ref} at ${repo.commit.slice(0, 7)}`);

  log(`Building the app in static mode for ${base} …`);
  await build({
    configFile: path.join(settings.projectRoot, "vite.config.ts"),
    root: settings.projectRoot,
    base,
    mode: "static",
    logLevel: options.viteLogLevel ?? "warn",
    build: { outDir, emptyOutDir: true },
  });

  log("Reading the data through gitsheets-api …");
  const data = await withApi(repo, (client) => readApiData(client));
  if (data.commit !== repo.commit) {
    throw new ExportError(
      `The data API read ${data.commit.slice(0, 7)}, not ${repo.commit.slice(0, 7)}: the data clone changed during the export. Run it again.`,
    );
  }

  const current: StaticCurrent = { source, branch: data.branch, commit: data.commit };
  const resources: StaticResources = { type: "FeatureCollection", features: data.resources };
  await writeJson(outDir, CURRENT_FILE, current);
  await writeJson(outDir, resourcesFile(data.commit), resources);
  await writeJson(outDir, providersFile(data.commit), data.providers);

  return {
    outDir,
    base,
    current,
    sample: repo.sample,
    resources: data.resources.length,
    providers: data.providers.length,
    files: listFiles(outDir).toSorted(),
  };
}
