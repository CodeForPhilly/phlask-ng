// The places as the app holds them, whichever way they were read: from the
// data API (`apiData.ts`) or from the static site's files (`staticData.ts`).
// Both read the same thing, one commit's records as the API returns them.

import { type FeatureCollection } from "gitsheets-api/client";
import { type Provider, type Resource } from "./contracts.gen.ts";

/** One commit's records: what both data sources return. */
export interface SheetData {
  /** The data branch. */
  branch: string | null;
  /** The commit everything was read at. */
  commit: string;
  /** The `resources` sheet as the API's GeoJSON: each feature's id is the record path. */
  resources: FeatureCollection<Resource>["features"];
  /** The `providers` sheet's records. */
  providers: Provider[];
}

export interface Place {
  /** The record's path in its sheet, such as `water/1176`: its id in the API and in URLs. */
  path: string;
  resource: Resource;
  /** `[longitude, latitude]`, or `null` when the record has no usable point. */
  coordinates: [number, number] | null;
}

export interface MapData {
  /** A short name for the data: "sample data", or the data repository's name. Empty when not known. */
  source: string;
  /** The data branch. */
  branch: string | null;
  /** The commit everything was read at. */
  commit: string;
  places: Place[];
  providers: ReadonlyMap<string, Provider>;
}

export function toMapData(data: SheetData, source: string): MapData {
  return {
    source,
    branch: data.branch,
    commit: data.commit,
    places: data.resources.map((feature) => ({
      path: feature.id,
      resource: feature.properties,
      coordinates: feature.geometry?.coordinates ?? null,
    })),
    providers: new Map(data.providers.map((provider) => [provider.slug, provider])),
  };
}
