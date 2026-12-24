// What the review screen shows of a submission's change: the record's fields
// before and after, named and valued as people read them.
// See specs/screens/review.md.

import { type Hours, type ResourceType } from "./contracts.gen.ts";
import { fieldLabel, formatHours, labelFor, optionLabels } from "./labels.ts";
import { formFields } from "./suggestion.ts";
import { type ServerSync } from "./writes.ts";

export interface FieldRow {
  /** The field's path with dots: `water.dispenserType`. */
  key: string;
  label: string;
  before: string | null;
  after: string | null;
  /** Set by the app, not the visitor: listed after the rest. */
  automatic: boolean;
}

/** Fields the app sets on every suggestion; a reviewer reads them last. */
const AUTOMATIC = new Set(["id", "version", "dateCreated", "lastModified"]);
const AUTOMATIC_PARENTS = new Set(["source", "verification"]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The record's fields by dotted path; objects are opened, lists stay whole. */
export function flatten(record: Record<string, unknown> | null, prefix = ""): Map<string, unknown> {
  const fields = new Map<string, unknown>();
  for (const [key, value] of Object.entries(record ?? {})) {
    const path = `${prefix}${key}`;
    if (isPlainObject(value)) {
      for (const [inner, innerValue] of flatten(value, `${path}.`)) {
        fields.set(inner, innerValue);
      }
    } else {
      fields.set(path, value);
    }
  }
  return fields;
}

/** A value as a person reads it: codes by their labels, lists joined, yes and no. */
export function formatValue(key: string, value: unknown): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  const table = optionLabels[key];
  if (key === "hours" && Array.isArray(value)) {
    return formatHours(value as Hours[]).join("; ");
  }
  if (Array.isArray(value)) {
    return value
      .map((item) =>
        typeof item === "string" ? labelFor(table ?? {}, item) : JSON.stringify(item),
      )
      .join(", ");
  }
  if (typeof value === "boolean") {
    return value ? "Yes" : "No";
  }
  if (typeof value === "string") {
    return table ? labelFor(table, value) : value;
  }
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

/** "Water: kind of tap" for a type's detail; the plain label for anything else. */
function rowLabel(key: string): string {
  const parts = key.split(".");
  const label = fieldLabel(key);
  if (parts.length === 1 || AUTOMATIC_PARENTS.has(parts[0])) {
    return label;
  }
  return `${fieldLabel(parts[0])}: ${label.charAt(0).toLowerCase()}${label.slice(1)}`;
}

function isAutomatic(key: string): boolean {
  return AUTOMATIC.has(key) || AUTOMATIC_PARENTS.has(key.split(".")[0]);
}

/** A record as a submission's detail gives it: a `Resource`, or any object a data repository holds. */
type AnyRecord = object | null;

/**
 * The rows for one changed record. A new record lists every field; a change
 * lists only the fields that differ. The form's fields come first, in the
 * form's order, then any others the record has, then the fields the app sets.
 */
export function fieldRows(beforeRecord: AnyRecord, afterRecord: AnyRecord): FieldRow[] {
  const before = beforeRecord as Record<string, unknown> | null;
  const after = afterRecord as Record<string, unknown> | null;
  const old = flatten(before);
  const now = flatten(after);
  const keys = [...new Set([...now.keys(), ...old.keys()])];
  const rows = keys
    .filter(
      (key) => before === null || JSON.stringify(old.get(key)) !== JSON.stringify(now.get(key)),
    )
    .map((key) => ({
      key,
      label: rowLabel(key),
      before: before === null ? null : formatValue(key, old.get(key)),
      after: formatValue(key, now.get(key)),
      automatic: isAutomatic(key),
    }));
  const type = (after?.resourceType ?? before?.resourceType ?? "") as ResourceType | "";
  const order = new Map(formFields(type).map((field, index) => [field.key, index]));
  const rank = (row: FieldRow) => (row.automatic ? 2 : order.has(row.key) ? 0 : 1);
  // A stable sort: rows of one rank keep the record's order.
  return rows.toSorted(
    (a, b) =>
      rank(a) - rank(b) || (rank(a) === 0 ? (order.get(a.key) ?? 0) - (order.get(b.key) ?? 0) : 0),
  );
}

/** `[longitude, latitude]` of a record, or `null` when it has no usable point. */
export function pointOf(record: AnyRecord): [number, number] | null {
  const lat = (record as Record<string, unknown> | null)?.latitude;
  const lng = (record as Record<string, unknown> | null)?.longitude;
  return typeof lat === "number" && typeof lng === "number" ? [lng, lat] : null;
}

// What the review screens say about accepting (specs/screens/review.md §
// How accepting works), here so tests can read the very words.

/** What the server says when someone not at its computer tries to accept or reject. */
export const REVIEW_NEEDS_LOCAL =
  "Reviewing needs a maintainer running the app on their own computer for now. This server only lets someone on the computer it runs on accept or reject suggestions.";

/** With sync on, said after the note on the list (specs/screens/review.md). */
export const ACCEPT_IN_REPOSITORY =
  "A maintainer can also accept one by merging its branch in the data repository, or reject it by deleting the branch.";

/** With sync on and pull requests off, said after a refusal to accept or reject. */
export const ACCEPT_THIS_IN_REPOSITORY =
  "You can also accept this suggestion by merging its branch in the data repository, or reject it by deleting the branch.";

/** With pull requests on, the line on how accepting works (specs/screens/review.md § How accepting works). */
export const ACCEPT_BY_PULL_REQUEST =
  "Each suggestion has a pull request in the data repository on GitHub. Merging it with a merge commit accepts the suggestion; closing it rejects the suggestion. The Accept and Reject buttons here work only for a maintainer running the app on the server's own computer.";

/** With pull requests on, said after a refusal to accept or reject. */
export const ACCEPT_THIS_BY_PULL_REQUEST =
  "To accept this suggestion, merge its pull request on GitHub with a merge commit. To reject it, close the pull request.";

/** With sign-in off, the line starts with this. */
const ANYONE_CAN_READ = "Anyone can read these.";
const MAINTAINERS_NOTE =
  "Only a maintainer running the app on their own computer can accept or reject them, for now.";

/** The line on how suggestions are accepted, by the server's mode (specs/screens/review.md § How accepting works). */
export function acceptingNote(signInOn: boolean, mode: ServerSync): string {
  const how = mode.pullRequests
    ? ACCEPT_BY_PULL_REQUEST
    : mode.sync
      ? `${MAINTAINERS_NOTE} ${ACCEPT_IN_REPOSITORY}`
      : MAINTAINERS_NOTE;
  return signInOn ? how : `${ANYONE_CAN_READ} ${how}`;
}
