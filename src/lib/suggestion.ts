// The suggestion form's model: which fields it shows for each type of place,
// read from the resources contract; the record (a new place) or the merge
// patch (an edit) it sends; and the problems, the app's own or the data API's,
// in plain words next to the fields they belong to.
// See specs/behaviors/suggestions.md.

import { type Issue, type Schema, isRequired, schemaAt, validate } from "./contract.ts";
import { type Resource, type ResourceType } from "./contracts.gen.ts";
import { displayName, fieldLabel, labelFor, optionLabels, placeNouns } from "./labels.ts";

export type FieldKind = "radio" | "choice" | "checkboxes" | "text" | "textarea" | "number";

export interface FieldOption {
  value: string;
  label: string;
}

export interface Field {
  /** The field's path in the record, with dots: `name`, `water.dispenserType`. */
  key: string;
  path: string[];
  label: string;
  kind: FieldKind;
  /** The contract requires it. */
  required: boolean;
  /** For radio, choice and checkboxes: the contract's values, labelled. */
  options: FieldOption[];
}

/** The form's values by field key: text as typed, checkboxes as the values ticked. */
export type FormValues = Record<string, string | string[]>;

/** The statuses a visitor may pick. `HIDDEN` is a maintainer's decision. */
const VISITOR_STATUSES: ReadonlySet<string> = new Set(["OPERATIONAL", "NONOPERATIONAL"]);

/** The fields every type has, in the form's order, and how each is shown when the contract leaves a choice. */
const COMMON: readonly { key: string; kind?: FieldKind }[] = [
  { key: "resourceType", kind: "radio" },
  { key: "latitude" },
  { key: "longitude" },
  { key: "name" },
  { key: "entryType", kind: "radio" },
  { key: "status", kind: "radio" },
  { key: "address" },
  { key: "city" },
  { key: "state" },
  { key: "zipCode" },
  { key: "description", kind: "textarea" },
  { key: "guidelines", kind: "textarea" },
];

/** Builds a field from the contract, or `null` for a list the contract leaves open (free-form tags). */
function fieldFor(path: string[], kind?: FieldKind): Field | null {
  const schema = schemaAt(path);
  if (schema === undefined) {
    throw new Error(`The resources contract has no field ${path.join(".")}`);
  }
  const key = path.join(".");
  let values: readonly string[] = [];
  let shownAs: FieldKind;
  if (schema.type === "array") {
    if (schema.items?.enum === undefined) {
      return null;
    }
    shownAs = "checkboxes";
    values = schema.items.enum;
  } else if (schema.enum !== undefined) {
    shownAs = kind ?? "choice";
    values =
      key === "status" ? schema.enum.filter((value) => VISITOR_STATUSES.has(value)) : schema.enum;
  } else if (schema.type === "number" || schema.type === "integer") {
    shownAs = "number";
  } else {
    shownAs = kind ?? "text";
  }
  const table = optionLabels[key] ?? {};
  return {
    key,
    path,
    label: fieldLabel(key),
    kind: shownAs,
    required: isRequired(path),
    options: values.map((value) => ({ value, label: labelFor(table, value) })),
  };
}

/** The name of a type's details object in the record: `WATER` → `water`. */
export function detailsKey(type: ResourceType): string {
  return type.toLowerCase();
}

/** The fields of a type's details object, as the contract defines them. */
export function detailFields(type: ResourceType): Field[] {
  const object = detailsKey(type);
  const properties = schemaAt([object])?.properties ?? {};
  return Object.keys(properties)
    .map((property) => fieldFor([object, property]))
    .filter((field): field is Field => field !== null);
}

export const commonFields: readonly Field[] = COMMON.map(
  ({ key, kind }) => fieldFor([key], kind) as Field,
);

/** Every field the form shows for a type (or none picked yet), in order. */
export function formFields(type: ResourceType | ""): Field[] {
  if (type === "") {
    return [...commonFields];
  }
  const details = detailFields(type);
  const at = commonFields.findIndex((field) => field.key === "address");
  return [...commonFields.slice(0, at), ...details, ...commonFields.slice(at)];
}

function isEmptyObject(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === 0
  );
}

function getPath(record: Record<string, unknown>, path: readonly string[]): unknown {
  let node: unknown = record;
  for (const part of path) {
    if (typeof node !== "object" || node === null) {
      return undefined;
    }
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

function setPath(record: Record<string, unknown>, path: readonly string[], value: unknown): void {
  const [head, ...rest] = path;
  if (rest.length === 0) {
    if (value === undefined) {
      delete record[head];
    } else {
      record[head] = value;
    }
    return;
  }
  const child = record[head];
  if (typeof child !== "object" || child === null || Array.isArray(child)) {
    if (value === undefined) {
      return;
    }
    record[head] = {};
  }
  setPath(record[head] as Record<string, unknown>, rest, value);
  if (isEmptyObject(record[head])) {
    delete record[head];
  }
}

/** The form's value for a field, as the record holds it: trimmed, and `undefined` when empty. */
export function recordValue(field: Field, raw: string | string[] | undefined): unknown {
  if (field.kind === "checkboxes") {
    const ticked = Array.isArray(raw) ? raw : [];
    const ordered = field.options
      .map((option) => option.value)
      .filter((value) => ticked.includes(value));
    return ordered.length === 0 ? undefined : ordered;
  }
  const text = (typeof raw === "string" ? raw : "").trim();
  if (text === "") {
    return undefined;
  }
  if (field.kind === "number") {
    const number = Number(text);
    // Not a number: kept as typed, so the check says so.
    return Number.isFinite(number) ? number : text;
  }
  return text;
}

/** The form's values for a record, for an edit. */
export function valuesFromResource(resource: Resource): FormValues {
  const record = resource as unknown as Record<string, unknown>;
  const values: FormValues = {};
  for (const field of formFields(resource.resourceType)) {
    const value = getPath(record, field.path);
    if (Array.isArray(value)) {
      values[field.key] = value.map(String);
    } else if (value !== undefined && value !== null) {
      values[field.key] = String(value);
    }
  }
  return values;
}

/** An empty form for a new place: working, in Philadelphia, PA. */
export function emptyValues(): FormValues {
  return { status: "OPERATIONAL", city: "Philadelphia", state: "PA" };
}

/** Writes the form's fields into a copy of `base`, dropping a details object left empty. */
function applyForm(
  base: Record<string, unknown>,
  values: FormValues,
  type: ResourceType | "",
): Record<string, unknown> {
  const record = structuredClone(base);
  for (const field of formFields(type)) {
    const value = recordValue(field, values[field.key]);
    const current = getPath(record, field.path);
    // The same values ticked in another order is no change: keep the record's order.
    const sameList =
      Array.isArray(value) &&
      Array.isArray(current) &&
      value.length === current.length &&
      value.every((item) => current.includes(item));
    if (!sameList) {
      setPath(record, field.path, value);
    }
  }
  return record;
}

/** `now` as the contract's two timestamp forms. */
export function timestamps(now: Date): { dateTime: string; local: string } {
  const iso = now.toISOString().replace(/\.\d{3}Z$/u, "Z");
  return { dateTime: iso, local: iso.slice(0, -1) };
}

/** The lowest and highest id a suggestion may draw: above every id the old database gave. */
export const ID_RANGE = { min: 1_000_000_000, max: 9_999_999_999 } as const;

/** A random id in `ID_RANGE` that no loaded place has. */
export function newId(taken: ReadonlySet<number>, random: () => number = secureRandom): number {
  for (;;) {
    const id = ID_RANGE.min + Math.floor(random() * (ID_RANGE.max - ID_RANGE.min + 1));
    if (!taken.has(id)) {
      return id;
    }
  }
}

/** A uniform number in [0, 1) from the browser's (or Bun's) cryptographic source. */
function secureRandom(): number {
  const [high, low] = crypto.getRandomValues(new Uint32Array(2));
  // 53 random bits.
  return ((high >>> 5) * 67_108_864 + (low >>> 6)) / 9_007_199_254_740_992;
}

/** The record for a new place: the form's fields and the values the app sets itself. */
export function newRecord(
  values: FormValues,
  options: { id: number; now: Date },
): Record<string, unknown> {
  const { dateTime, local } = timestamps(options.now);
  const type = (values.resourceType ?? "") as ResourceType | "";
  return applyForm(
    {
      id: options.id,
      version: 1,
      dateCreated: dateTime,
      lastModified: local,
      source: { type: "MANUAL" },
      verification: { verified: false, lastModified: dateTime },
    },
    values,
    type,
  );
}

/** The record after an edit: the original with the form's fields written over it. Its type does not change. */
export function editedRecord(
  original: Resource,
  values: FormValues,
  now: Date,
): Record<string, unknown> {
  const record = applyForm(
    original as unknown as Record<string, unknown>,
    { ...values, resourceType: original.resourceType },
    original.resourceType,
  );
  if (!isEqual(record, original)) {
    record.lastModified = timestamps(now).local;
  }
  return record;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isEqual(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, index) => isEqual(item, b[index]));
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length &&
      keys.every((key) => Object.hasOwn(b, key) && isEqual(a[key], b[key]))
    );
  }
  return a === b;
}

/**
 * The RFC 7396 merge patch that turns `before` into `after`: changed values,
 * `null` for what was removed, nested objects patched field by field. Lists
 * are replaced whole, as merge patches do.
 */
export function mergePatch(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  for (const key of Object.keys(before)) {
    if (!Object.hasOwn(after, key)) {
      patch[key] = null;
    }
  }
  for (const [key, value] of Object.entries(after)) {
    const old = before[key];
    if (isPlainObject(value) && isPlainObject(old)) {
      const inner = mergePatch(old, value);
      if (Object.keys(inner).length > 0) {
        patch[key] = inner;
      }
    } else if (!isEqual(old, value)) {
      patch[key] = value;
    }
  }
  return patch;
}

/** The commit subject for a suggestion: what it is, in a line. */
export function subjectFor(
  record: Record<string, unknown>,
  original?: { resource: Resource; path: string },
): string {
  if (original) {
    return `Suggest an edit to ${displayName(original.resource)} (${original.path})`;
  }
  const type = record.resourceType as ResourceType | undefined;
  const noun = type ? placeNouns[type].toLowerCase() : "place";
  const name = typeof record.name === "string" ? `: ${record.name}` : "";
  return `Suggest a new ${noun}${name}`;
}

/** Checks a record against the contract the app carries. */
export function checkRecord(record: Record<string, unknown>): Issue[] {
  return validate(record);
}

/**
 * The property a `required` issue is about. The app's own check names it in
 * `property`. The data API's issue has `path` at the object that lacks it and
 * names it only in `message` (JarvusInnovations/gitsheets#412), so until the
 * API reports it, it is read from the message, and an issue whose message
 * does not match stays on the object (shown at the top of the form).
 */
function missingProperty(issue: Issue): string | undefined {
  return issue.property ?? /^"([^"]+)" is a required property/u.exec(issue.message)?.[1];
}

/** The field key an issue points at: the missing property for `required`, list indexes dropped. */
export function issueKey(issue: Issue): string {
  const property = issue.code === "required" ? missingProperty(issue) : undefined;
  const path = property === undefined ? issue.path : [...issue.path, property];
  return path.filter((part) => !/^\d+$/u.test(part)).join(".");
}

const PIN_KEYS = new Set(["latitude", "longitude"]);

/** A plain-words message for an issue on a field of the form. */
export function plainMessage(issue: Issue, field: Field): string {
  const schema: Schema | undefined = schemaAt(field.path);
  switch (issue.code) {
    case "required":
    case "minLength":
    case "minItems":
      if (PIN_KEYS.has(field.key)) {
        return "Set the pin: tap the map, use your location, or type the latitude and longitude.";
      }
      if (field.kind === "checkboxes") {
        return "Choose at least one.";
      }
      if (field.kind === "radio" || field.kind === "choice") {
        return "Choose one.";
      }
      return "Fill this in.";
    case "type":
      return field.kind === "number" ? "Enter a number." : "This value is the wrong kind.";
    case "minimum":
    case "maximum":
      if (schema?.minimum !== undefined && schema.maximum !== undefined) {
        return `Enter a number from ${schema.minimum} to ${schema.maximum}.`;
      }
      return issue.code === "minimum" ? "This number is too small." : "This number is too large.";
    case "enum":
      return "Choose one of the options.";
    case "maxLength": {
      const most = /longer than (\d+)/u.exec(issue.message)?.[1];
      return most === undefined ? "This is too long." : `Use ${most} characters or fewer.`;
    }
    case "pattern":
      return "This is not in the form the data needs.";
    default:
      return `The data's rules refused this: ${issue.message}`;
  }
}

export interface Problems {
  /** By field key: the first problem with each field the form shows. */
  fields: Record<string, string>;
  /** Problems with no field in the form, as `Label: message`. */
  general: string[];
}

/** Sorts issues into the form's fields and the rest. */
export function describeProblems(issues: readonly Issue[], fields: readonly Field[]): Problems {
  const byKey = new Map(fields.map((field) => [field.key, field]));
  const problems: Problems = { fields: {}, general: [] };
  for (const issue of issues) {
    const key = issueKey(issue);
    const field = byKey.get(key);
    if (field) {
      problems.fields[key] ??= plainMessage(issue, field);
    } else {
      problems.general.push(`${key === "" ? "The record" : fieldLabel(key)}: ${issue.message}`);
    }
  }
  return problems;
}
