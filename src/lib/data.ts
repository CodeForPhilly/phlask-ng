// Loads what the map needs from the data API, pinned to one commit: first the
// branch's tip, then the places and providers read at exactly that commit, so
// both answers are cacheable for good and always agree with each other.

import { type Client, createClient } from "gitsheets-api/client";
import { API_PREFIX } from "./config.ts";
import { type Provider, type Resource } from "./contracts.gen.ts";

export interface Place {
  /** The record's path in its sheet, such as `water/1176`: its id in the API and in URLs. */
  path: string;
  resource: Resource;
  /** `[longitude, latitude]`, or `null` when the record has no usable point. */
  coordinates: [number, number] | null;
}

export interface MapData {
  /** The data branch the API serves. */
  branch: string | null;
  /** The commit everything was read at. */
  commit: string;
  places: Place[];
  providers: ReadonlyMap<string, Provider>;
}

export const apiClient: Client = createClient({ baseUrl: API_PREFIX });

export async function loadMapData(
  signal?: AbortSignal,
  client: Client = apiClient,
): Promise<MapData> {
  const health = await client.health({ signal });
  if (health.commit === null) {
    throw new Error(`The data branch ${health.branch ?? ""} has no commits yet.`);
  }
  const ref = health.commit;
  const [geojson, providers] = await Promise.all([
    client.recordsGeojson<Resource>("resources", { ref, signal }),
    client.recordsNdjson<Provider>("providers", { ref, signal }),
  ]);
  return {
    branch: health.branch,
    commit: ref,
    places: geojson.features.map((feature) => ({
      path: feature.id,
      resource: feature.properties,
      coordinates: feature.geometry?.coordinates ?? null,
    })),
    providers: new Map(providers.records.map((provider) => [provider.slug, provider])),
  };
}
