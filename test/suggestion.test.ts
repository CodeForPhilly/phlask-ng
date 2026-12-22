import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { resourceSchema, validate } from "../src/lib/contract.ts";
import { type Resource, resourceTypeValues } from "../src/lib/contracts.gen.ts";
import { optionLabels } from "../src/lib/labels.ts";
import {
  ID_RANGE,
  commonFields,
  describeProblems,
  detailFields,
  editedRecord,
  emptyValues,
  formFields,
  mergePatch,
  newId,
  newRecord,
  subjectFor,
  timestamps,
  valuesFromResource,
} from "../src/lib/suggestion.ts";
import { SAMPLE_RESOURCES } from "../server/sample-data.ts";

const NOW = new Date("2026-12-20T15:04:05.678Z");
const contractFile = JSON.parse(
  readFileSync(
    path.resolve(import.meta.dirname, "../contracts/phlask.me/resources/v1.json"),
    "utf8",
  ),
) as { required: string[] };

function sample(id: number): Resource {
  const found = SAMPLE_RESOURCES.find((resource) => resource.id === id);
  if (!found) {
    throw new Error(`no sample ${id}`);
  }
  return structuredClone(found);
}

describe("the form's fields come from the contract", () => {
  test("required marks follow the contract's required list", () => {
    for (const field of commonFields) {
      expect(field.required).toBe(contractFile.required.includes(field.key));
    }
    const required = commonFields.filter((field) => field.required).map((field) => field.key);
    expect(required).toEqual([
      "resourceType",
      "latitude",
      "longitude",
      "entryType",
      "status",
      "state",
    ]);
  });

  test("type choices are the contract's enumeration, labelled", () => {
    const type = commonFields.find((field) => field.key === "resourceType");
    expect(type?.kind).toBe("radio");
    expect(type?.options.map((option) => option.value)).toEqual([...resourceTypeValues]);
    expect(type?.options.find((option) => option.value === "WATER")?.label).toBe("Water source");
  });

  test("a visitor may not pick HIDDEN", () => {
    const status = commonFields.find((field) => field.key === "status");
    expect(status?.options.map((option) => option.value)).toEqual([
      "NONOPERATIONAL",
      "OPERATIONAL",
    ]);
  });

  test("each type's details are its contract object's fields, less free-form tag lists", () => {
    expect(detailFields("WATER").map((field) => [field.key, field.kind])).toEqual([
      ["water.dispenserType", "checkboxes"],
      ["water.tags", "checkboxes"],
    ]);
    expect(detailFields("FOOD").map((field) => [field.key, field.kind])).toEqual([
      ["food.foodType", "checkboxes"],
      ["food.distributionType", "checkboxes"],
      ["food.organizationName", "text"],
      ["food.organizationUrl", "text"],
      ["food.organizationType", "choice"],
    ]);
    expect(detailFields("FORAGE").map((field) => field.key)).toEqual(["forage.forageType"]);
    expect(detailFields("BATHROOM").map((field) => field.key)).toEqual(["bathroom.tags"]);
  });

  test("every enumerated field the form shows has a label for every value", () => {
    for (const type of resourceTypeValues) {
      for (const field of formFields(type).filter((f) => f.options.length > 0)) {
        const table = optionLabels[field.key];
        expect(table).toBeDefined();
        for (const option of field.options) {
          expect(Object.hasOwn(table, option.value)).toBe(true);
        }
      }
    }
  });

  test("a type's details come before the address", () => {
    const keys = formFields("BATHROOM").map((field) => field.key);
    expect(keys.indexOf("bathroom.tags")).toBeLessThan(keys.indexOf("address"));
    expect(keys.indexOf("bathroom.tags")).toBeGreaterThan(keys.indexOf("status"));
  });
});

describe("a new place", () => {
  const filled = {
    ...emptyValues(),
    resourceType: "WATER",
    latitude: " 39.95 ",
    longitude: "-75.16",
    name: "  Test fountain ",
    entryType: "OPEN",
    description: "",
    "water.dispenserType": ["SINK", "BOTTLE_FILLER"],
    "water.tags": [],
  };

  test("is a whole, valid record with the values the app sets", () => {
    const record = newRecord(filled, { id: 1_234_567_890, now: NOW });
    expect(record).toEqual({
      id: 1_234_567_890,
      version: 1,
      dateCreated: "2026-12-20T15:04:05Z",
      lastModified: "2026-12-20T15:04:05",
      source: { type: "MANUAL" },
      verification: { verified: false, lastModified: "2026-12-20T15:04:05Z" },
      resourceType: "WATER",
      latitude: 39.95,
      longitude: -75.16,
      name: "Test fountain",
      entryType: "OPEN",
      status: "OPERATIONAL",
      city: "Philadelphia",
      state: "PA",
      // In the contract's order, not the order ticked.
      water: { dispenserType: ["BOTTLE_FILLER", "SINK"] },
    });
    expect(validate(record)).toEqual([]);
  });

  test("an empty form names every required field, next to its field", () => {
    const record = newRecord({}, { id: 1_234_567_890, now: NOW });
    const problems = describeProblems(validate(record), formFields(""));
    expect(problems.general).toEqual([]);
    expect(problems.fields).toEqual({
      resourceType: "Choose one.",
      latitude: "Set the pin: tap the map, use your location, or type the latitude and longitude.",
      longitude: "Set the pin: tap the map, use your location, or type the latitude and longitude.",
      entryType: "Choose one.",
      status: "Choose one.",
      state: "Fill this in.",
    });
  });

  test("a pin off the globe and a word for a number are explained", () => {
    const record = newRecord(
      { ...filled, latitude: "95", longitude: "west" },
      { id: 1_234_567_890, now: NOW },
    );
    const problems = describeProblems(validate(record), formFields("WATER"));
    expect(problems.fields.latitude).toBe("Enter a number from -90 to 90.");
    expect(problems.fields.longitude).toBe("Enter a number.");
  });

  test("timestamps match the contract's formats", () => {
    const { dateTime, local } = timestamps(NOW);
    const pattern = new RegExp(
      (resourceSchema.properties?.lastModified.pattern ?? "") as string,
      "u",
    );
    expect(pattern.test(local)).toBe(true);
    expect(validate(dateTime, { type: "string", format: "date-time" })).toEqual([]);
  });

  test("ids are drawn above the old database's and skip taken ones", () => {
    const values = [0, 0.5, 0.999_999_999_999];
    const ids = values.map((value) => newId(new Set(), () => value));
    expect(ids[0]).toBe(ID_RANGE.min);
    expect(ids[2]).toBe(ID_RANGE.max);
    const draws = [0, 0.5];
    expect(newId(new Set([ID_RANGE.min]), () => draws.shift() ?? 0.5)).toBe(ids[1]);
    for (let i = 0; i < 100; i++) {
      const id = newId(new Set());
      expect(Number.isSafeInteger(id) && id >= ID_RANGE.min && id <= ID_RANGE.max).toBe(true);
    }
  });

  test("the subject says what is suggested", () => {
    expect(subjectFor(newRecord(filled, { id: 1, now: NOW }))).toBe(
      "Suggest a new water source: Test fountain",
    );
  });
});

describe("an edit", () => {
  test("the form starts from the record", () => {
    const values = valuesFromResource(sample(201));
    expect(values.name).toBe("Example Community Pantry");
    expect(values.latitude).toBe("39.9668");
    expect(values["food.foodType"]).toEqual(["NON_PERISHABLE", "PERISHABLE"]);
    expect(values["water.dispenserType"]).toBeUndefined();
  });

  test("the patch holds only what changed, nulls for what was cleared, and the time", () => {
    const original = sample(201);
    const values = {
      ...valuesFromResource(original),
      name: "Example Community Pantry and Fridge",
      guidelines: "",
      "food.distributionType": [],
      "food.organizationType": "",
    };
    const after = editedRecord(original, values, NOW);
    const patch = mergePatch(original as unknown as Record<string, unknown>, after);
    expect(patch).toEqual({
      name: "Example Community Pantry and Fridge",
      guidelines: null,
      lastModified: "2026-12-20T15:04:05",
      food: { distributionType: null, organizationType: null },
    });
    // Fields the form does not show stay: hours, providers, the open food tags.
    expect(after.hours).toEqual(original.hours);
    expect(after.providers).toEqual(["example-food-network"]);
    expect((after.food as { tags: string[] }).tags).toEqual(["NO_ID_REQUIRED"]);
    expect(validate(after)).toEqual([]);
  });

  test("a details object emptied is removed as a whole", () => {
    const original = sample(401);
    const after = editedRecord(
      original,
      { ...valuesFromResource(original), "bathroom.tags": [] },
      NOW,
    );
    expect(mergePatch(original as unknown as Record<string, unknown>, after)).toEqual({
      bathroom: null,
      lastModified: "2026-12-20T15:04:05",
    });
  });

  test("an unchanged form changes nothing, not even the time", () => {
    const original = sample(101);
    const after = editedRecord(original, valuesFromResource(original), NOW);
    expect(mergePatch(original as unknown as Record<string, unknown>, after)).toEqual({});
  });

  test("the type cannot change", () => {
    const original = sample(101);
    const after = editedRecord(
      original,
      { ...valuesFromResource(original), resourceType: "FOOD" },
      NOW,
    );
    expect(after.resourceType).toBe("WATER");
  });

  test("the subject names the place and its path", () => {
    const original = sample(101);
    expect(subjectFor({}, { resource: original, path: "water/101" })).toBe(
      "Suggest an edit to Example Square bottle filler (water/101)",
    );
  });
});

describe("the data API's issues", () => {
  // As gitsheets-api answers a 422: missing properties at the parent's path,
  // list indexes as strings, keywords the app's contract lacks.
  const issues = [
    {
      path: [],
      message: '"state" is a required property',
      source: "json-schema",
      code: "required",
    },
    { path: ["water", "dispenserType", "0"], message: '"NOPE" is not one of …', code: "enum" },
    { path: ["name"], message: '"xxxx" is longer than 40 characters', code: "maxLength" },
    { path: ["gpId"], message: '"" is shorter than 1 character', code: "minLength" },
    { path: [], message: "a rule on the whole record", code: "custom" },
  ];

  test("land on their fields in plain words, and the rest at the top", () => {
    const problems = describeProblems(issues, formFields("WATER"));
    expect(problems.fields).toEqual({
      state: "Fill this in.",
      "water.dispenserType": "Choose one of the options.",
      name: "Use 40 characters or fewer.",
    });
    expect(problems.general).toEqual([
      'Google Places id: "" is shorter than 1 character',
      "The record: a rule on the whole record",
    ]);
  });
});
