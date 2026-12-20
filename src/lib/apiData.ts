// Reads the data from the data API, pinned to one commit: first the branch's
// tip, then the places and providers read at exactly that commit, so both
// answers are cacheable for good and always agree with each other.
//
// The static export reads through `readApiData` too, in its own process.

import { type Client } from "gitsheets-api/client";
import { type Provider, type Resource } from "./contracts.gen.ts";
import { type MapData, type SheetData, toMapData } from "./places.ts";

/** Every resource and provider, whole, as the API returns them, at the branch's tip. */
export async function readApiData(client: Client, signal?: AbortSignal): Promise<SheetData> {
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
    resources: geojson.features,
    providers: providers.records,
  };
}

export async function loadApiData(
  client: Client,
  options: { source?: string; signal?: AbortSignal } = {},
): Promise<MapData> {
  return toMapData(await readApiData(client, options.signal), options.source ?? "");
}
