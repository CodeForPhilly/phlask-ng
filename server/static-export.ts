// Builds the static site: the app in static mode plus the data files it
// reads, for one commit of the data. GitHub Pages serves files only, so the
// export reads that commit here with the gitsheets library, the same calls
// the gitsheets CLI makes (`gitsheets head`, `gitsheets query --ref`), and
// writes the files whole (layout: src/lib/staticData.ts). The places are
// gitsheets' own GeoJSON (`sheet.queryGeoJSON()`, what `gitsheets query
// resources --format=geojson --ref <commit>` prints), streamed to the file as
// gitsheets encodes it; the points come from the fields the resources contract
// marks with `x-gitsheets-role`. The providers are a plain array of records.
// No API server is involved: the export needs records, not HTTP. The site
// publishes every field of every record, hidden and closed places included, at
// that commit.
//
// The same app commit and data commit give the same files.

import { createWriteStream, readdirSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { openRepo } from "gitsheets";
import { build } from "vite";
import { type Provider } from "../src/lib/contracts.gen.ts";
import {
  CURRENT_FILE,
  type StaticCurrent,
  providersFile,
  resourcesFile,
} from "../src/lib/staticData.ts";
import { ensureDataRepo } from "./data-repo.ts";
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
  /** Resources written: features in the GeoJSON. */
  resources: number;
  /** Of those, how many gitsheets wrote with no point (`geometry: null`) though they hold coordinates it could not use. */
  invalidGeometry: number;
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

type Repo = Awaited<ReturnType<typeof openRepo>>;

/** By code point, as the data API orders records by path. */
function byPath(a: { path: string }, b: { path: string }): number {
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

/**
 * Every providers record at `commit`, whole, in path order. The sheet is
 * opened pinned to the commit id, so every read sees that one tree, however
 * the branch moves meanwhile.
 */
async function readProviders(repo: Repo, commit: string): Promise<Provider[]> {
  const sheet = await repo.openSheet("providers", { ref: commit });
  const records = await sheet.queryAll();
  const withPaths = await Promise.all(
    records.map(async (record) => ({
      path: await sheet.pathForRecord(record),
      record: record as unknown as Provider,
    })),
  );
  return withPaths.toSorted(byPath).map(({ record }) => record);
}

/**
 * Writes the resources sheet at `commit` to `target` as gitsheets' GeoJSON,
 * chunk by chunk as gitsheets encodes it, ending in a newline as the CLI does.
 * gitsheets writes one feature per chunk, between the collection's opening and
 * its close, so the chunks count the features.
 */
async function writeResourcesGeoJSON(
  repo: Repo,
  commit: string,
  target: string,
): Promise<{ features: number; invalidGeometry: number }> {
  const sheet = await repo.openSheet("resources", { ref: commit });
  let chunks = 0;
  let invalidGeometry = 0;
  async function* geojson(): AsyncGenerator<string> {
    for await (const chunk of sheet.queryGeoJSON(
      {},
      {
        onInvalidGeometry: () => {
          invalidGeometry++;
        },
      },
    )) {
      chunks++;
      yield chunk;
    }
    yield "\n";
  }
  await mkdir(path.dirname(target), { recursive: true });
  await pipeline(Readable.from(geojson()), createWriteStream(target));
  return { features: chunks - 2, invalidGeometry };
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
  const data = await openRepo({ gitDir: repo.gitDir, branch: repo.ref });
  const current: StaticCurrent = { source, branch: repo.ref, commit: repo.commit };
  const [resources, providers] = await Promise.all([
    writeResourcesGeoJSON(data, repo.commit, path.join(outDir, resourcesFile(repo.commit))),
    readProviders(data, repo.commit),
  ]);
  await writeJson(outDir, providersFile(repo.commit), providers);
  await writeJson(outDir, CURRENT_FILE, current);

  return {
    outDir,
    base,
    current,
    sample: repo.sample,
    resources: resources.features,
    invalidGeometry: resources.invalidGeometry,
    providers: providers.length,
    files: listFiles(outDir).toSorted(),
  };
}
