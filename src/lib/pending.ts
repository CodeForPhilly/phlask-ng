// Suggestions waiting, for the map (specs/behaviors/pending.md,
// specs/screens/pending.md): the one request for the whole map, which places
// they are on, the suggested new places, and the rows of a suggestion's diff.
// Loaded only by the app server's build: the static build has none of it.

import { type ResourceType, resourceTypeValues } from "./contracts.gen.ts";
import { apiBaseUrl } from "./config.ts";
import { type Place } from "./places.ts";
import { type FieldRow, fieldRows } from "./review.ts";

/**
 * The one request. When the data API takes `?include=changes`, this becomes
 * `/v0/submissions?include=changes`: the only line to change.
 */
export const PENDING_ROUTE = "/phlask/v0/submissions-with-changes";
export const PENDING_PER_PAGE = 1000;
/** Pages followed at most: 5,000 suggestions. Past it the map says it shows the first 5,000. */
export const PENDING_MAX_PAGES = 5;
/** A value in the panel's diff longer than this is cut, with the whole on the suggestion page. */
export const DIFF_VALUE_MAX = 120;

export interface PendingChange {
  sheet: string;
  path: string;
  status: string;
  point?: [number, number];
}

export interface PendingSubmission {
  id: string;
  created: string;
  subject: string;
  pullRequest?: { number: number; url: string; state: string } | null;
  changes: PendingChange[];
}

export interface PendingList {
  submissions: PendingSubmission[];
  /** More than the pages followed: the map shows the first ones and says so. */
  capped: boolean;
}

/**
 * The open suggestions with the records they change, every page up to the
 * cap; `null` when this person may not see them (401, 403), the server has
 * no such route (the dev server answers with the app's page), or it fails.
 */
export async function loadPending(
  signal?: AbortSignal,
  base: string = apiBaseUrl(),
): Promise<PendingList | null> {
  const submissions: PendingSubmission[] = [];
  try {
    for (let page = 1; page <= PENDING_MAX_PAGES; page += 1) {
      // oxlint-disable-next-line no-await-in-loop -- pages in order, stopping at the last
      const response = await fetch(
        `${base}${PENDING_ROUTE}?page=${page}&perPage=${PENDING_PER_PAGE}`,
        { signal, headers: { accept: "application/json" }, credentials: "same-origin" },
      );
      if (!response.ok || !(response.headers.get("content-type") ?? "").includes("json")) {
        return null;
      }
      // oxlint-disable-next-line no-await-in-loop -- the answer of this page
      const body = (await response.json()) as { total?: unknown; submissions?: unknown };
      if (typeof body.total !== "number" || !Array.isArray(body.submissions)) {
        return null;
      }
      submissions.push(...(body.submissions as PendingSubmission[]));
      if (submissions.length >= body.total || body.submissions.length === 0) {
        return { submissions, capped: false };
      }
    }
    return { submissions, capped: true };
  } catch {
    return null;
  }
}

/** A suggested new place: a record added at a path no place has. */
export interface SuggestedPlace {
  path: string;
  resourceType: ResourceType;
  coordinates: [number, number];
  submission: PendingSubmission;
}

export interface PendingIndex {
  /** The suggestions on each place, oldest first. */
  byPath: ReadonlyMap<string, PendingSubmission[]>;
  newPlaces: SuggestedPlace[];
  /** Suggestions that change places, each once. */
  count: number;
  capped: boolean;
}

const TYPE_OF_PATH = new Map(resourceTypeValues.map((type) => [type.toLowerCase(), type]));

/** Which places the suggestions are on, and which add a place. */
export function indexPending(list: PendingList, places: readonly Place[]): PendingIndex {
  const known = new Set(places.map((place) => place.path));
  const byPath = new Map<string, PendingSubmission[]>();
  const newPlaces: SuggestedPlace[] = [];
  let count = 0;
  const oldestFirst = list.submissions.toSorted((a, b) =>
    a.created === b.created ? a.id.localeCompare(b.id) : a.created < b.created ? -1 : 1,
  );
  for (const sub of oldestFirst) {
    const onPlaces = sub.changes.filter((change) => change.sheet === "resources");
    if (onPlaces.length > 0) {
      count += 1;
    }
    for (const change of onPlaces) {
      if (known.has(change.path)) {
        byPath.set(change.path, [...(byPath.get(change.path) ?? []), sub]);
        continue;
      }
      const type = TYPE_OF_PATH.get(change.path.split("/")[0] ?? "");
      if (change.status === "added" && change.point && type) {
        newPlaces.push({
          path: change.path,
          resourceType: type,
          coordinates: change.point,
          submission: sub,
        });
      }
    }
  }
  return { byPath, newPlaces, count, capped: list.capped };
}

/** Fields a place's panel shows anyone (specs/screens/pending.md § In a place's panel). */
const PUBLIC_FIELDS = new Set([
  "name",
  "status",
  "address",
  "city",
  "state",
  "zipCode",
  "description",
  "guidelines",
  "hours",
  "entryType",
  "providers",
  "latitude",
  "longitude",
]);
const PUBLIC_PARENTS = new Set(["water", "food", "forage", "bathroom"]);

function isPublic(key: string): boolean {
  return PUBLIC_FIELDS.has(key) || PUBLIC_PARENTS.has(key.split(".")[0] ?? "");
}

function cut(value: string | null): string | null {
  if (value === null) {
    return null;
  }
  const chars = [...value];
  return chars.length > DIFF_VALUE_MAX ? `${chars.slice(0, DIFF_VALUE_MAX - 1).join("")}…` : value;
}

/** A suggestion's diff for the panel: the public fields that differ, values cut; and whether it changes others. */
export function diffRows(
  before: object | null,
  after: object | null,
): { rows: FieldRow[]; hidden: boolean } {
  const all = fieldRows(before, after);
  const rows = all
    .filter((row) => !row.automatic && isPublic(row.key))
    .map((row) => Object.assign(row, { before: cut(row.before), after: cut(row.after) }));
  const hidden = all.some((row) => !row.automatic && !isPublic(row.key));
  return { rows, hidden };
}
