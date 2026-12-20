// Where the map's data comes from, chosen when the app is built:
//
// - `api` (the default, `bun run dev`): the data API the dev server mounts at
//   `/api`, which reads this checkout's data clone and has whole records.
// - `static` (`bun run build:static`): the files the static export wrote under
//   the site's base path: gitsheets' GeoJSON for the places, and the providers.
//
// Nothing else in the app knows which; it sees the same `MapData` either way.
// The build drops the branch it does not use.

import { createClient } from "gitsheets-api/client";
import { loadApiData } from "./apiData.ts";
import { apiBaseUrl } from "./config.ts";
import { type MapData } from "./places.ts";
import { loadStaticData } from "./staticData.ts";

export function loadMapData(signal?: AbortSignal): Promise<MapData> {
  if (import.meta.env.VITE_DATA_MODE === "static") {
    return loadStaticData(import.meta.env.BASE_URL, signal);
  }
  return loadApiData(createClient({ baseUrl: apiBaseUrl() }), {
    source: import.meta.env.VITE_PHLASK_DATA_SOURCE,
    signal,
  });
}
