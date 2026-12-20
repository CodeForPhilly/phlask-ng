// Loads what the map needs from the data API the dev server mounts at `/api`.

import { createClient } from "gitsheets-api/client";
import { loadApiData } from "./apiData.ts";
import { API_PREFIX } from "./config.ts";
import { type MapData } from "./places.ts";

export function loadMapData(signal?: AbortSignal): Promise<MapData> {
  return loadApiData(createClient({ baseUrl: API_PREFIX }), {
    source: import.meta.env.VITE_PHLASK_DATA_SOURCE,
    signal,
  });
}
