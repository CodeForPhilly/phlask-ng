// Reads the data from the data API (the dev server), pinned to one commit:
// first the branch's tip, then the places and providers read at exactly that
// commit, so both answers are cacheable for good and always agree.

import { type Client } from "gitsheets-api/client";
import { type Provider, type Resource } from "./contracts.gen.ts";
import { type MapData } from "./places.ts";

export async function loadApiData(
  client: Client,
  options: { source?: string; signal?: AbortSignal } = {},
): Promise<MapData> {
  const { signal } = options;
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
    source: options.source ?? "",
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
