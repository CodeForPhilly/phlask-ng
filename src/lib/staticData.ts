// Reads the data from the static site's files, which the static export
// (scripts/export-static.ts) wrote under the site's base path:
//
//   data/current.json                       which data the site shows:
//                                           { source, branch, commit }
//   data/commits/<commit>/resources.json    the resources sheet, as the API's
//                                           GeoJSON FeatureCollection
//   data/commits/<commit>/providers.json    the providers sheet, a JSON array
//                                           of the records
//
// The API answers these with query strings (`?format=geojson&ref=<commit>`),
// which a file host cannot, so the files have this small layout of their own.
// `current.json` changes with every deploy; the files under a commit never do.

import { type Provider } from "./contracts.gen.ts";
import { type MapData, type SheetData, toMapData } from "./places.ts";

export const STATIC_DATA_DIR = "data";
export const CURRENT_FILE = `${STATIC_DATA_DIR}/current.json`;

export function resourcesFile(commit: string): string {
  return `${STATIC_DATA_DIR}/commits/${commit}/resources.json`;
}

export function providersFile(commit: string): string {
  return `${STATIC_DATA_DIR}/commits/${commit}/providers.json`;
}

/** `data/current.json` */
export interface StaticCurrent {
  /** A short name for the data: "sample data", or the data repository's name. */
  source: string;
  /** The data branch the export read. */
  branch: string | null;
  /** The commit the export read, in full. */
  commit: string;
}

/** `data/commits/<commit>/resources.json` */
export interface StaticResources {
  type: "FeatureCollection";
  features: SheetData["resources"];
}

async function getJson<T>(url: string, init: RequestInit, fetchFn: typeof fetch): Promise<T> {
  const response = await fetchFn(url, init);
  if (!response.ok) {
    throw new Error(`Could not load ${url}: ${response.status} ${response.statusText}`.trim());
  }
  return (await response.json()) as T;
}

/** `baseUrl` is the site's base path (or a full URL), ending in `/`. */
export async function loadStaticData(
  baseUrl: string,
  signal?: AbortSignal,
  fetchFn: typeof fetch = fetch,
): Promise<MapData> {
  // Revalidated every time, so a new deploy shows at once; the files it
  // names never change, so they may come from the cache.
  const current = await getJson<StaticCurrent>(
    `${baseUrl}${CURRENT_FILE}`,
    { signal, cache: "no-cache" },
    fetchFn,
  );
  const [resources, providers] = await Promise.all([
    getJson<StaticResources>(`${baseUrl}${resourcesFile(current.commit)}`, { signal }, fetchFn),
    getJson<Provider[]>(`${baseUrl}${providersFile(current.commit)}`, { signal }, fetchFn),
  ]);
  return toMapData(
    {
      branch: current.branch,
      commit: current.commit,
      resources: resources.features,
      providers,
    },
    current.source,
  );
}
