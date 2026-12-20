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
 * A place's point, by the data API's own rule for GeoJSON: both fields hold
 * numbers, latitude in [-90, 90] and longitude in [-180, 180]. Otherwise
 * `null`: the record is kept but has no point on the map.
 */
export function pointOf(record: {
  latitude?: unknown;
  longitude?: unknown;
}): [number, number] | null {
  const { latitude, longitude } = record;
  if (
    typeof latitude !== "number" ||
    typeof longitude !== "number" ||
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    latitude < -90 ||
    latitude > 90 ||
    longitude < -180 ||
    longitude > 180
  ) {
    return null;
  }
  return [longitude, latitude];
}

/**
 * A resource's path in its sheet, as the sheet's path template renders it:
 * `<type in lower case>/<id>`. The static export checks every record against
 * the template, so the two cannot drift apart unnoticed.
 */
export function placePath(resource: Pick<Resource, "resourceType" | "id">): string {
  return `${resource.resourceType.toLowerCase()}/${resource.id}`;
}
