// Suggestions waiting, for the map (specs/behaviors/pending.md,
// specs/screens/pending.md): the one request for the whole map (the data
// API's list with `include=changes`), which places they are on, the
// suggested new places and their points, and the rows of a suggestion's
// diff. Loaded only by the app server's build: the static build has none of it.

import { type ChangeSummary, type SubmissionWithChanges, createClient } from "gitsheets-api/client";
import { type ResourceType, resourceTypeValues } from "./contracts.gen.ts";
import { apiBaseUrl } from "./config.ts";
import { type Place } from "./places.ts";
import { type FieldRow, fieldRows } from "./review.ts";

export const PENDING_PER_PAGE = 1000;
/** Pages followed at most: 5,000 suggestions. Past it the map says it shows the first 5,000. */
export const PENDING_MAX_PAGES = 5;
/** Record reads for suggested new places' points at a time. */
export const POINT_READS_AT_ONCE = 4;
/** A value in the panel's diff longer than this is cut, with the whole on the suggestion page. */
export const DIFF_VALUE_MAX = 120;
/** The one sheet suggestions change: places. */
const PLACES_SHEET = "resources";

export type PendingChange = ChangeSummary;

/** What the map keeps of a listed submission: never its actor. */
export interface PendingSubmission {
  id: string;
  ref: string;
  commit: string;
  created: string;
  subject: string;
  pullRequest?: { number: number; url: string; state: string } | null;
  /** `null`: its changes could not be read (the data API's `changesError`). */
  changes: PendingChange[] | null;
}

export interface PendingList {
  submissions: PendingSubmission[];
  /** More than the pages followed: the map shows the first ones and says so. */
  capped: boolean;
}

function kept(sub: SubmissionWithChanges): PendingSubmission {
  return {
    id: sub.id,
    ref: sub.ref,
    commit: sub.commit,
    created: sub.created,
    subject: sub.subject,
    pullRequest: sub.pullRequest ?? null,
    changes: Array.isArray(sub.changes) ? sub.changes : null,
  };
}

/**
 * The open suggestions with the records they change, every page up to the
 * cap: the data API's `GET /v0/submissions?include=changes`. `null` when
 * this person may not see them (401, 403), the server has no data API there
 * (it answers with the app's page), or it fails.
 */
export async function loadPending(
  signal?: AbortSignal,
  base: string = apiBaseUrl(),
): Promise<PendingList | null> {
  const client = createClient({ baseUrl: base });
  const submissions: PendingSubmission[] = [];
  try {
    for (let page = 1; page <= PENDING_MAX_PAGES; page += 1) {
      // oxlint-disable-next-line no-await-in-loop -- pages in order, stopping at the last
      const body = await client.submissions({
        include: ["changes"],
        page,
        perPage: PENDING_PER_PAGE,
        signal,
        headers: { accept: "application/json" },
      });
      if (typeof body?.total !== "number" || !Array.isArray(body.submissions)) {
        return null;
      }
      submissions.push(...body.submissions.map(kept));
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
  /** Its point, once read (`loadPoints`); `null` until then, or when it has none. */
  coordinates: [number, number] | null;
  submission: PendingSubmission;
}

export interface PendingIndex {
  /** The suggestions on each place, oldest first. */
  byPath: ReadonlyMap<string, PendingSubmission[]>;
  newPlaces: SuggestedPlace[];
  /** Suggestions that change places, each once; unreadable ones too. */
  count: number;
  /** Suggestions whose changes could not be read. */
  unreadable: number;
  capped: boolean;
}

const TYPE_OF_PATH = new Map(resourceTypeValues.map((type) => [type.toLowerCase(), type]));

/** Which places the suggestions are on, and which add a place. `points`: those read so far. */
export function indexPending(
  list: PendingList,
  places: readonly Place[],
  points: ReadonlyMap<string, [number, number] | null> = new Map(),
): PendingIndex {
  const known = new Set(places.map((place) => place.path));
  const byPath = new Map<string, PendingSubmission[]>();
  const newPlaces: SuggestedPlace[] = [];
  let count = 0;
  let unreadable = 0;
  const oldestFirst = list.submissions.toSorted((a, b) =>
    a.created === b.created ? a.id.localeCompare(b.id) : a.created < b.created ? -1 : 1,
  );
  for (const sub of oldestFirst) {
    if (sub.changes === null) {
      // Suggestions change places only (server/authorize.ts, beforeWrite): it counts.
      count += 1;
      unreadable += 1;
      continue;
    }
    const onPlaces = sub.changes.filter((change) => change.sheet === PLACES_SHEET);
    if (onPlaces.length > 0) {
      count += 1;
    }
    for (const change of onPlaces) {
      if (known.has(change.path)) {
        byPath.set(change.path, [...(byPath.get(change.path) ?? []), sub]);
        continue;
      }
      const type = TYPE_OF_PATH.get(change.path.split("/")[0] ?? "");
      if (change.status === "added" && type) {
        newPlaces.push({
          path: change.path,
          resourceType: type,
          coordinates: points.get(pointKey(sub.commit, change.path)) ?? null,
          submission: sub,
        });
      }
    }
  }
  return { byPath, newPlaces, count, unreadable, capped: list.capped };
}

/** A suggested record's point is kept by the submission's head commit and its path. */
export function pointKey(commit: string, path: string): string {
  return `${commit} ${path}`;
}

/** Points read, or being read, for the page's life. A failed read is dropped, to be asked again. */
const pointReads = new Map<string, Promise<[number, number] | null>>();
let reading = 0;
const waiting: (() => void)[] = [];

/** Runs `read` when fewer than `POINT_READS_AT_ONCE` are running. */
async function inTurn<T>(read: () => Promise<T>): Promise<T> {
  if (reading >= POINT_READS_AT_ONCE) {
    await new Promise<void>((resolve) => waiting.push(resolve));
  }
  reading += 1;
  try {
    return await read();
  } finally {
    reading -= 1;
    waiting.shift()?.();
  }
}

function pointOf(record: Record<string, unknown>): [number, number] | null {
  const { longitude, latitude } = record;
  return typeof longitude === "number" &&
    typeof latitude === "number" &&
    Number.isFinite(longitude) &&
    Number.isFinite(latitude)
    ? [longitude, latitude]
    : null;
}

/**
 * The points of suggested new places, read from each suggested record at its
 * submission's branch (`GET /v0/sheets/resources/records/{path}?ref=`), at
 * most `POINT_READS_AT_ONCE` at a time, each once for the page's life by head
 * commit and path. Only the map's filter asks (specs/behaviors/pending.md §
 * Suggested new places). Resolves with every point it knows, by `pointKey`.
 */
export async function loadPoints(
  places: readonly SuggestedPlace[],
  base: string = apiBaseUrl(),
): Promise<Map<string, [number, number] | null>> {
  const client = createClient({ baseUrl: base });
  const keys = places.map((place) => {
    const key = pointKey(place.submission.commit, place.path);
    if (!pointReads.has(key)) {
      const read = inTurn(() =>
        client.record(PLACES_SHEET, place.path, { ref: place.submission.ref }),
      ).then((body) => pointOf(body.record));
      pointReads.set(key, read);
      read.catch(() => pointReads.delete(key));
    }
    return key;
  });
  const out = new Map<string, [number, number] | null>();
  await Promise.all(
    keys.map(async (key) => {
      try {
        out.set(key, (await pointReads.get(key)) ?? null);
      } catch {
        // Not kept: asked again the next time the filter is turned on.
      }
    }),
  );
  return out;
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
