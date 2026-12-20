// The places as the app holds them, whichever way they were read: from the
// data API (`apiData.ts`) or from the static site's files (`staticData.ts`).
// Both read whole records at one commit and hand the map the same MapData.

import { type Provider, type Resource } from "./contracts.gen.ts";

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
  /** By key (slug). */
  providers: ReadonlyMap<string, Provider>;
}

/**
 * The places sheet as GeoJSON, as gitsheets encodes it (`sheet.queryGeoJSON()`,
 * `gitsheets query resources --format=geojson`, and the data API's
 * `format=geojson`): a feature per record, `id` the record's path, the record
 * whole as `properties`, and `geometry` the point gitsheets made from the
 * fields the contract marks (`x-gitsheets-role`), or `null` when the record
 * has no usable point.
 */
export interface ResourceFeatures {
  type: "FeatureCollection";
  features: {
    type: "Feature";
    id: string;
    geometry: { type: "Point"; coordinates: [number, number] } | null;
    properties: Resource;
  }[];
}

/** The places, in the order gitsheets wrote them, keyed by the path gitsheets gave each one. */
export function placesOf(collection: ResourceFeatures): Place[] {
  return collection.features.map((feature) => ({
    path: feature.id,
    resource: feature.properties,
    coordinates: feature.geometry?.coordinates ?? null,
  }));
}
