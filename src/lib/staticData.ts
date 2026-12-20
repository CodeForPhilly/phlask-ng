// Reads the data from the static site's files, which the static export
// (scripts/export-static.ts) wrote under the site's base path:
//
//   data/current.json                        which data the site shows:
//                                            { source, branch, commit }
//   data/commits/<commit>/resources.geojson  every resources record, as
//                                            gitsheets' own GeoJSON (the same
//                                            bytes as `gitsheets query resources
//                                            --format=geojson --ref <commit>`)
//   data/commits/<commit>/providers.json     every providers record, whole, as
//                                            a JSON array in path order
//
// The places are read from the GeoJSON features as the API reader reads them:
// gitsheets made each point and each path, not the app.
// `current.json` changes with every deploy; the files under a commit never do.

import { type Provider } from "./contracts.gen.ts";
import { type MapData, type ResourceFeatures, placesOf } from "./places.ts";

export const STATIC_DATA_DIR = "data";
export const CURRENT_FILE = `${STATIC_DATA_DIR}/current.json`;

export function resourcesFile(commit: string): string {
  return `${STATIC_DATA_DIR}/commits/${commit}/resources.geojson`;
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
    getJson<ResourceFeatures>(`${baseUrl}${resourcesFile(current.commit)}`, { signal }, fetchFn),
    getJson<Provider[]>(`${baseUrl}${providersFile(current.commit)}`, { signal }, fetchFn),
  ]);
  return {
    source: current.source,
    branch: current.branch,
    commit: current.commit,
    places: placesOf(resources),
    providers: new Map(providers.map((provider) => [provider.slug, provider])),
  };
}
