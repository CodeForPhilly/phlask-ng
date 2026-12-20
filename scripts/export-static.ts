// Builds the static site: the app in static mode plus the data files, for the
// data the settings name (PHLASK_DATA_UPSTREAM, PHLASK_DATA_REF,
// PHLASK_DATA_DIR, as for `bun run dev`). Bun reads .env before this runs.
//
//   bun run export:static                      into dist/, served under /phlask-ng/
//   bun run export:static -- --base / --out site
//
// `bun run build:static` checks the types first, then runs this.

import { gzipSync } from "node:zlib";
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { DataRepoError } from "../server/data-repo.ts";
import { SettingsError, readDataSettings } from "../server/settings.ts";
import { DEFAULT_BASE, ExportError, exportStaticSite } from "../server/static-export.ts";

const projectRoot = path.resolve(import.meta.dirname, "..");
const log = (line: string) => console.error(line);

function kb(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)} KiB`;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      out: { type: "string", default: "dist" },
      base: { type: "string", default: DEFAULT_BASE },
    },
  });
  const started = performance.now();
  const result = await exportStaticSite({
    settings: readDataSettings(process.env, projectRoot),
    outDir: path.resolve(values.out),
    base: values.base,
    viteLogLevel: "info",
    log,
  });
  const seconds = ((performance.now() - started) / 1000).toFixed(1);

  log("");
  log(`Static site in ${path.relative(process.cwd(), result.outDir) || "."}, for ${result.base}`);
  log(
    `Data: ${result.current.source}, branch ${result.current.branch ?? "(none)"} at ${result.current.commit.slice(0, 7)}: ` +
      `${result.resources} resources (gitsheets' GeoJSON), ${result.providers} providers, whole records`,
  );
  if (result.invalidGeometry > 0) {
    log(
      `${result.invalidGeometry} resources hold coordinates gitsheets could not make a point of; ` +
        "they are written with no point. Run: gitsheets check resources",
    );
  }
  for (const file of result.files.filter((name) => name.startsWith("data/"))) {
    const bytes = readFileSync(path.join(result.outDir, file));
    log(`  ${file}  ${kb(bytes.length)} (gzip ${kb(gzipSync(bytes).length)})`);
  }
  if (result.sample) {
    log("This is invented sample data. Set PHLASK_DATA_UPSTREAM to export real data.");
  } else {
    log("This site publishes every field of every record at that commit.");
  }
  log(`Done in ${seconds} s. To try it: bun run preview:static`);
}

try {
  await main();
} catch (error) {
  if (
    error instanceof DataRepoError ||
    error instanceof SettingsError ||
    error instanceof ExportError
  ) {
    log(error.message);
    process.exitCode = 1;
  } else {
    throw error;
  }
}
