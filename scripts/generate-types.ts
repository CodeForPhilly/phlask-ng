// Writes src/lib/contracts.gen.ts: TypeScript types for the records, made from
// the JSON Schema contracts in contracts/. Run `bun run types:generate` after a
// contract changes; test/contracts-gen.test.ts fails while the file is stale.
//
// It reads only the parts of JSON Schema the contracts use, and stops with an
// error on anything else, so a new keyword is never silently dropped. `x-`
// keywords are annotations for tools (gitsheets reads `x-gitsheets-role` to find
// a record's point): they never change a value's type, so it skips them.

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");

/** The contracts to read, and the name of each one's record type. */
export const CONTRACTS = [
  { file: "contracts/phlask.me/resources/v1.json", typeName: "Resource" },
  { file: "contracts/phlask.me/providers/v1.json", typeName: "Provider" },
] as const;

export const OUTPUT = "src/lib/contracts.gen.ts";

interface Schema {
  type?: string;
  description?: string;
  enum?: string[];
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  definitions?: Record<string, Schema>;
  $ref?: string;
  [key: string]: unknown;
}

/** Keywords that only constrain values; a type cannot express them. */
const CONSTRAINTS = new Set([
  "$schema",
  "$id",
  "title",
  "description",
  "minLength",
  "minimum",
  "maximum",
  "minItems",
  "uniqueItems",
  "pattern",
  "format",
]);
const SHAPE = new Set(["type", "enum", "properties", "required", "items", "definitions", "$ref"]);

function pascal(name: string): string {
  return name.charAt(0).toUpperCase() + name.slice(1);
}

function camel(name: string): string {
  return name.charAt(0).toLowerCase() + name.slice(1);
}

/** `water` + `tags` is `WaterTags`; `food` + `foodType` is `FoodType`, not `FoodFoodType`. */
function nestedName(parent: string | null, prop: string): string {
  if (parent === null || prop.toLowerCase().startsWith(parent.toLowerCase())) {
    return pascal(prop);
  }
  return pascal(parent) + pascal(prop);
}

function comment(text: string | undefined, indent: string): string {
  return text === undefined ? "" : `${indent}/** ${text} */\n`;
}

class Generator {
  declarations: string[] = [];
  names = new Set<string>();

  claim(name: string, where: string): string {
    if (this.names.has(name)) {
      throw new Error(`${where}: the name ${name} is already taken`);
    }
    this.names.add(name);
    return name;
  }

  check(schema: Schema, where: string): void {
    for (const key of Object.keys(schema)) {
      if (!key.startsWith("x-") && !CONSTRAINTS.has(key) && !SHAPE.has(key)) {
        throw new Error(`${where}: the keyword ${key} is not supported by the type generator`);
      }
    }
  }

  /** The TypeScript type for a schema, declaring named types for enums and objects on the way. */
  typeOf(schema: Schema, name: string, where: string): string {
    this.check(schema, where);
    if (schema.$ref !== undefined) {
      const match = /^#\/definitions\/(\w+)$/u.exec(schema.$ref);
      if (!match) {
        throw new Error(`${where}: only local #/definitions references are supported`);
      }
      return pascal(match[1]);
    }
    if (schema.enum !== undefined) {
      const typeName = this.claim(name, where);
      const values = schema.enum.map((value) => JSON.stringify(value)).join(", ");
      this.declarations.push(
        `export const ${camel(typeName)}Values = [${values}] as const;\n` +
          `export type ${typeName} = (typeof ${camel(typeName)}Values)[number];\n`,
      );
      return typeName;
    }
    switch (schema.type) {
      case "string":
        return "string";
      case "integer":
      case "number":
        return "number";
      case "boolean":
        return "boolean";
      case "array": {
        if (schema.items === undefined) {
          throw new Error(`${where}: an array needs items`);
        }
        // One value of an enum list is singular: `tags` holds `WaterTag`s.
        const itemName =
          schema.items.enum !== undefined && name.endsWith("s") ? name.slice(0, -1) : name;
        const item = this.typeOf(schema.items, itemName, `${where}/items`);
        return `${item}[]`;
      }
      case "object":
        return this.declareObject(schema, name, where);
      default:
        throw new Error(`${where}: the type ${String(schema.type)} is not supported`);
    }
  }

  declareObject(schema: Schema, name: string, where: string, description?: string): string {
    const typeName = this.claim(name, where);
    const required = new Set(schema.required ?? []);
    const lines: string[] = [];
    for (const [prop, propSchema] of Object.entries(schema.properties ?? {})) {
      const parent = name === this.rootName ? null : name;
      const type = this.typeOf(propSchema, nestedName(parent, prop), `${where}/properties/${prop}`);
      const optional = required.has(prop) ? "" : "?";
      lines.push(`${comment(propSchema.description, "  ")}  ${prop}${optional}: ${type};`);
    }
    this.declarations.push(
      `${comment(description ?? schema.description, "")}export interface ${typeName} {\n${lines.join("\n")}\n}\n`,
    );
    return typeName;
  }

  rootName = "";

  contract(schema: Schema, typeName: string, file: string): void {
    this.rootName = typeName;
    for (const [defName, defSchema] of Object.entries(schema.definitions ?? {})) {
      this.declareObject(defSchema, pascal(defName), `${file}#/definitions/${defName}`);
    }
    this.declareObject(schema, typeName, file);
  }
}

/** The generated file's text. */
export function generate(): string {
  const generator = new Generator();
  for (const { file, typeName } of CONTRACTS) {
    const schema = JSON.parse(readFileSync(path.join(root, file), "utf8")) as Schema;
    generator.contract(schema, typeName, file);
  }
  const sources = CONTRACTS.map(({ file }) => file).join(", ");
  const text =
    `// Generated from ${sources} by scripts/generate-types.ts.\n` +
    `// Do not edit: change the contract, then run \`bun run types:generate\`.\n\n` +
    generator.declarations.join("\n");
  return format(text);
}

/** Formats with the repo's own oxfmt, so the file passes format:check as written. */
function format(text: string): string {
  const oxfmt = path.join(root, "node_modules/.bin/oxfmt");
  const result = spawnSync(oxfmt, ["--stdin-filepath", OUTPUT], { input: text, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`oxfmt failed on the generated types: ${result.stderr}`);
  }
  return result.stdout;
}

if (import.meta.main) {
  writeFileSync(path.join(root, OUTPUT), generate());
  console.error(`Wrote ${OUTPUT}`);
}
