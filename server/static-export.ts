// Builds the static site: the app in static mode plus the data files it
// reads, for one commit of the data. GitHub Pages serves files only, so the
// export reads that commit here with the gitsheets library, the same calls
// the gitsheets CLI makes (`git sheet head`, `git sheet query --ref`), and
// writes each sheet's records whole, as plain JSON (layout:
// src/lib/staticData.ts). No API server is involved: the export needs records,
// not HTTP. The site publishes every field of every record, hidden and closed
// places included, at that commit.
//
// The same app commit and data commit give the same files.

import { readdirSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { openRepo } from "gitsheets";
import { build } from "vite";
import { type Provider, type Resource } from "../src/lib/contracts.gen.ts";
import { placePath } from "../src/lib/places.ts";
import {
  CURRENT_FILE,
  type StaticCurrent,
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

/** By code point, as the data API orders records by path. */
function byPath(a: { path: string }, b: { path: string }): number {
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

/**
 * Every record of `name` at `commit`, whole, in path order. The sheet is
 * opened pinned to the commit id, so every read sees that one tree, however
 * the branch moves meanwhile.
 */
async function readSheet<T>(
  repo: Awaited<ReturnType<typeof openRepo>>,
  name: string,
  commit: string,
): Promise<{ path: string; record: T }[]> {
  const sheet = await repo.openSheet(name, { ref: commit });
  const records = await sheet.queryAll();
  const withPaths = await Promise.all(
    records.map(async (record) => ({
      path: await sheet.pathForRecord(record),
      record: record as T,
    })),
  );
  return withPaths.toSorted(byPath);
}

/** Both sheets at the clone's branch tip, read once as a commit id. */
async function readData(data: DataRepo): Promise<{ resources: Resource[]; providers: Provider[] }> {
  const repo = await openRepo({ gitDir: data.gitDir, branch: data.ref });
  const [resources, providers] = await Promise.all([
    readSheet<Resource>(repo, "resources", data.commit),
    readSheet<Provider>(repo, "providers", data.commit),
  ]);
  // The app finds a place by `<type>/<id>`; refuse data whose paths are made otherwise.
  for (const { path: recordPath, record } of resources) {
    if (recordPath !== placePath(record)) {
      throw new ExportError(
        `A resources record is stored at ${recordPath}, not ${placePath(record)}. The app keys ` +
          "places by <type>/<id>: update placePath in src/lib/places.ts to match the sheet's path template.",
      );
    }
  }
  return {
    resources: resources.map(({ record }) => record),
    providers: providers.map(({ record }) => record),
  };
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

  log(`Reading ${repo.commit.slice(0, 7)} with gitsheets …`);
  const data = await readData(repo);

  const current: StaticCurrent = { source, branch: repo.ref, commit: repo.commit };
  await writeJson(outDir, CURRENT_FILE, current);
  await writeJson(outDir, resourcesFile(repo.commit), data.resources);
  await writeJson(outDir, providersFile(repo.commit), data.providers);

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
