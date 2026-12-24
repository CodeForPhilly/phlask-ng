// What a suggestion's pull request says: its title and its body, from the
// records the suggestion changes. See specs/behaviors/pull-requests.md § The
// pull request.
//
// The names, addresses and values are a stranger's words. In the title they
// are put on one line, cut, and made inert as the data API's own GitHub
// mirror makes a title (gitsheets-api, github/text.js); in the body they sit
// in a fenced code block, where GitHub renders no markdown, mention, reference
// or link, with a fence no run of backticks inside can close.

import { type Resource, type ResourceType } from "../src/lib/contracts.gen.ts";
import { formatAddress, placeNouns } from "../src/lib/labels.ts";
import { fieldRows } from "../src/lib/review.ts";

/** A whole title, at most. */
export const TITLE_MAX = 100;
/** A name or an address in a title, at most. */
export const TITLE_PART_MAX = 60;
/** One value in the body's summary, at most. */
export const VALUE_MAX = 200;
/** Field lines in the body's summary, at most. */
export const SUMMARY_FIELDS_MAX = 20;

/** One record a suggestion changes, as the data API's submission detail gives it. */
export interface ChangedRecord {
  sheet: string;
  path: string;
  status: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
}

/** What the server could read of a suggestion: its records (`null`: not readable) and its subject. */
export interface PullRequestContent {
  changes: readonly ChangedRecord[] | null;
  subject: string | null;
}

/** What GitHub would act on in text, made inert (gitsheets-api, github/text.js, `neutralize`). */
export function neutralize(text: string): string {
  return (
    text
      // oxlint-disable-next-line no-control-regex -- control characters are what is removed
      .replaceAll(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/gu, " ")
      .replaceAll("@", "\uff20")
      .replaceAll("#", "\uff03")
      .replaceAll("<", "\u2039")
      .replaceAll(">", "\u203a")
      .replaceAll("://", ":\u2215\u2215")
      .replaceAll(/\b(GH)-(?=\d)/giu, "$1\u2011")
  );
}

/** `text` cut to `max` characters (code points), with `…` when cut. */
function cut(text: string, max: number): string {
  const chars = [...text];
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : text;
}

/** A stranger's text on one line: control characters and line breaks to spaces, white space run together, cut. */
export function oneLine(text: string, max: number): string {
  return cut(
    text
      // oxlint-disable-next-line no-control-regex -- control characters are what is removed
      .replaceAll(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/gu, " ")
      .replaceAll(/\s+/gu, " ")
      .trim(),
    max,
  );
}

/** A string field of a record, on one line, or `undefined` when it has none. */
function field(record: Record<string, unknown> | null, key: string, max: number) {
  const value = record?.[key];
  if (typeof value !== "string") {
    return undefined;
  }
  const line = oneLine(value, max);
  return line === "" ? undefined : line;
}

function typeOf(change: ChangedRecord): ResourceType | null {
  const type = (change.after ?? change.before)?.resourceType;
  return typeof type === "string" && Object.hasOwn(placeNouns, type)
    ? (type as ResourceType)
    : null;
}

/** The place's type in words, in lower case: `water source`; `place` for a type the app does not know. */
function nounOf(change: ChangedRecord): string {
  const type = typeOf(change);
  return type === null ? "place" : placeNouns[type].toLowerCase();
}

/** The records of a suggestion the title and summary describe: those of the resources sheet. */
function placesOf(content: PullRequestContent): ChangedRecord[] {
  return (content.changes ?? []).filter(
    (change) => change.sheet === "resources" && (change.before !== null || change.after !== null),
  );
}

/** The title's words for one record, before they are made inert. */
function titleOf(change: ChangedRecord): string {
  const path = oneLine(change.path, TITLE_PART_MAX);
  const name =
    field(change.after, "name", TITLE_PART_MAX) ?? field(change.before, "name", TITLE_PART_MAX);
  const address =
    field(change.after, "address", TITLE_PART_MAX) ??
    field(change.before, "address", TITLE_PART_MAX);
  if (change.after === null) {
    return name === undefined ? `Suggest removing ${path}` : `Suggest removing ${name} (${path})`;
  }
  if (change.before === null) {
    const noun = nounOf(change);
    if (name !== undefined) {
      return `Suggest a new ${noun}: ${name}`;
    }
    return address === undefined
      ? `Suggest a new ${noun} (${path})`
      : `Suggest a new ${noun} at ${address}`;
  }
  const what = name ?? address;
  return what === undefined ? `Suggest an edit to ${path}` : `Suggest an edit to ${what} (${path})`;
}

/**
 * The pull request's title: what the suggestion does, from its records; the
 * subject when they cannot be read; `Submission <id>` only when both fail.
 * One line, inert, at most 100 characters.
 */
export function pullRequestTitle(content: PullRequestContent, id: string): string {
  const places = placesOf(content);
  const first = places[0];
  const words =
    first === undefined
      ? (content.subject ?? "")
      : `${titleOf(first)}${places.length > 1 ? `, and ${places.length - 1} more` : ""}`;
  const one = neutralize(words).replaceAll(/\s+/gu, " ").trim();
  return one === "" ? `Submission ${id}` : cut(one, TITLE_MAX);
}

/** The summary's lines: each record, then its fields, at most 20 field lines in all. */
export function summaryLines(content: PullRequestContent): string[] {
  const lines: string[] = [];
  let left = SUMMARY_FIELDS_MAX;
  let more = 0;
  for (const change of placesOf(content)) {
    const path = oneLine(change.path, VALUE_MAX);
    /** A label and its value, or its value before and after. */
    let fields: [string, ...string[]][];
    if (change.after === null) {
      lines.push(`Removes ${path}`);
      continue;
    }
    if (change.before === null) {
      const type = typeOf(change);
      const address = formatAddress(
        change.after as Pick<Resource, "address" | "city" | "state" | "zipCode">,
      );
      lines.push(`A new ${nounOf(change)} at ${path}`);
      fields = [
        ["Type", type === null ? "none" : placeNouns[type]],
        ["Name", field(change.after, "name", VALUE_MAX) ?? "none"],
        ["Address", address === null ? "none" : address],
      ];
    } else {
      lines.push(`A change to ${path}`);
      fields = fieldRows(change.before, change.after)
        .filter((row) => !row.automatic)
        .map((row) => [row.label, row.before ?? "none", row.after ?? "none"]);
    }
    for (const [label, ...values] of fields) {
      if (left === 0) {
        more += 1;
        continue;
      }
      left -= 1;
      // Before and after are cut each, so a long first value leaves the second readable.
      const shown = values.map((value) => oneLine(value, VALUE_MAX)).join(" -> ");
      lines.push(`${oneLine(label, VALUE_MAX)}: ${shown}`);
    }
  }
  if (more > 0) {
    lines.push(`and ${more} more field${more === 1 ? "" : "s"}`);
  }
  return lines;
}

/** `lines` as a fenced code block whose fence is longer than any run of backticks in them. */
export function codeBlock(lines: readonly string[]): string {
  const body = lines.join("\n");
  const longest = Math.max(0, ...[...body.matchAll(/`+/gu)].map((match) => match[0].length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}text\n${body}\n${fence}`;
}
