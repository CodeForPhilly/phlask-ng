// The resources contract, bundled with the app, and a check of a record
// against it. The check knows the keywords the contract uses, the same set
// scripts/generate-types.ts accepts, and reports problems in the shape the
// data API's `issues` have, so the form shows both the same way. It is a
// courtesy to the person filling the form: the data API checks again, against
// the contract the data repository adopted, and its answer wins.

import resourcesContract from "../../contracts/phlask.me/resources/v1.json" with { type: "json" };

export interface Schema {
  type?: string;
  description?: string;
  enum?: readonly string[];
  properties?: Record<string, Schema>;
  required?: readonly string[];
  items?: Schema;
  definitions?: Record<string, Schema>;
  $ref?: string;
  minLength?: number;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  uniqueItems?: boolean;
  pattern?: string;
  format?: string;
}

export const resourceSchema = resourcesContract as Schema;

/** One problem with a record, as the data API reports it (its `issues`). */
export interface Issue {
  /** Where in the record: property names and array indexes, as strings. */
  path: string[];
  message: string;
  /** The JSON Schema keyword that failed: `required`, `minLength`, `enum`, … */
  code?: string;
  /** For `required`: the missing property (the API names it in `message` only). */
  property?: string;
}

function resolve(schema: Schema, root: Schema): Schema {
  if (schema.$ref === undefined) {
    return schema;
  }
  const match = /^#\/definitions\/(\w+)$/u.exec(schema.$ref);
  const target = match ? root.definitions?.[match[1]] : undefined;
  if (!target) {
    throw new Error(`The contract's reference ${schema.$ref} does not resolve`);
  }
  return target;
}

function typeMatches(type: string, value: unknown): boolean {
  switch (type) {
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "boolean":
      return typeof value === "boolean";
    case "array":
      return Array.isArray(value);
    case "object":
      return typeof value === "object" && value !== null && !Array.isArray(value);
    default:
      return true;
  }
}

const DATE = /^\d{4}-\d{2}-\d{2}$/u;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/iu;

function formatMatches(format: string, value: string): boolean {
  if (format === "date") {
    return DATE.test(value) && !Number.isNaN(Date.parse(value));
  }
  if (format === "date-time") {
    return DATE_TIME.test(value) && !Number.isNaN(Date.parse(value));
  }
  return true;
}

/** Every problem with `value` against `schema`, in the order of the schema's properties. */
export function validate(
  value: unknown,
  schema: Schema = resourceSchema,
  root: Schema = resourceSchema,
  path: string[] = [],
): Issue[] {
  const node = resolve(schema, root);
  const issues: Issue[] = [];
  const at = (code: string, message: string): Issue => ({ path, code, message });

  if (node.type !== undefined && !typeMatches(node.type, value)) {
    return [at("type", `${JSON.stringify(value)} is not of type "${node.type}"`)];
  }
  if (node.enum !== undefined && !node.enum.includes(value as string)) {
    issues.push(at("enum", `${JSON.stringify(value)} is not one of ${node.enum.join(", ")}`));
  }
  if (typeof value === "string") {
    if (node.minLength !== undefined && [...value].length < node.minLength) {
      issues.push(at("minLength", `"${value}" is shorter than ${node.minLength} character`));
    }
    if (node.pattern !== undefined && !new RegExp(node.pattern, "u").test(value)) {
      issues.push(at("pattern", `"${value}" does not match "${node.pattern}"`));
    }
    if (node.format !== undefined && !formatMatches(node.format, value)) {
      issues.push(at("format", `"${value}" is not a "${node.format}"`));
    }
  }
  if (typeof value === "number") {
    if (node.minimum !== undefined && value < node.minimum) {
      issues.push(at("minimum", `${value} is less than the minimum of ${node.minimum}`));
    }
    if (node.maximum !== undefined && value > node.maximum) {
      issues.push(at("maximum", `${value} is greater than the maximum of ${node.maximum}`));
    }
  }
  if (Array.isArray(value)) {
    if (node.minItems !== undefined && value.length < node.minItems) {
      issues.push(at("minItems", `the list has fewer than ${node.minItems} item`));
    }
    if (
      node.uniqueItems === true &&
      new Set(value.map((item) => JSON.stringify(item))).size < value.length
    ) {
      issues.push(at("uniqueItems", "the list has the same item twice"));
    }
    if (node.items !== undefined) {
      const items = node.items;
      value.forEach((item, index) => {
        issues.push(...validate(item, items, root, [...path, String(index)]));
      });
    }
  }
  if (typeMatches("object", value) && node.properties !== undefined) {
    const record = value as Record<string, unknown>;
    for (const property of node.required ?? []) {
      if (!Object.hasOwn(record, property)) {
        issues.push({
          path,
          code: "required",
          property,
          message: `"${property}" is a required property`,
        });
      }
    }
    for (const [property, propertySchema] of Object.entries(node.properties)) {
      if (Object.hasOwn(record, property)) {
        issues.push(...validate(record[property], propertySchema, root, [...path, property]));
      }
    }
  }
  return issues;
}

/** The schema at a path of property names, or `undefined` when the contract has none there. */
export function schemaAt(
  path: readonly string[],
  root: Schema = resourceSchema,
): Schema | undefined {
  let node: Schema | undefined = root;
  for (const part of path) {
    node = node?.properties?.[part];
    if (node === undefined) {
      return undefined;
    }
    node = resolve(node, root);
  }
  return node;
}

/** Whether the contract requires `property` of the object at `path`. */
export function isRequired(path: readonly string[], root: Schema = resourceSchema): boolean {
  const parent = schemaAt(path.slice(0, -1), root);
  return parent?.required?.includes(path.at(-1) ?? "") ?? false;
}
