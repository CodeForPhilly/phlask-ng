import { expect, test } from "bun:test";
import { fieldRows, formatValue, pointOf } from "../src/lib/review.ts";
import { SAMPLE_RESOURCES } from "../server/sample-data.ts";

const pantry = structuredClone(
  SAMPLE_RESOURCES.find((resource) => resource.id === 201),
) as unknown as Record<string, unknown>;

test("a new place lists every field, the form's first and in its order, the app's last", () => {
  const rows = fieldRows(null, pantry);
  const keys = rows.map((row) => row.key);
  expect(keys.slice(0, 4)).toEqual(["resourceType", "latitude", "longitude", "name"]);
  expect(keys.indexOf("food.foodType")).toBeLessThan(keys.indexOf("address"));
  // Not in the form, but in the record: after the form's fields, before the app's.
  expect(keys.indexOf("hours")).toBeGreaterThan(keys.indexOf("guidelines"));
  expect(keys.indexOf("hours")).toBeLessThan(keys.indexOf("id"));
  expect(rows.filter((row) => row.automatic).map((row) => row.key)).toEqual(
    [
      "version",
      "dateCreated",
      "lastModified",
      "source.type",
      "verification.verified",
      "verification.lastModified",
      "id",
    ].toSorted((a, b) => keys.indexOf(a) - keys.indexOf(b)),
  );
  expect(rows.every((row) => row.before === null)).toBe(true);
  expect(rows.find((row) => row.key === "food.foodType")).toMatchObject({
    label: "Food: kind of food",
    after: "Shelf-stable food, Fresh food",
  });
  expect(rows.find((row) => row.key === "hours")?.after).toContain("Monday: 9:00 AM to 5:30 PM");
});

test("a change lists only what differs, before and after, with none for a removed value", () => {
  const after = structuredClone(pantry);
  after.name = "Example Community Pantry and Fridge";
  delete after.guidelines;
  after.lastModified = "2026-12-20T15:04:05";
  (after.food as Record<string, unknown>).distributionType = ["PICKUP", "DELIVERY"];
  expect(fieldRows(pantry, after)).toEqual([
    {
      key: "name",
      label: "Name",
      before: "Example Community Pantry",
      after: "Example Community Pantry and Fridge",
      automatic: false,
    },
    {
      key: "food.distributionType",
      label: "Food: how to get it",
      before: "Pick up",
      after: "Pick up, Delivery",
      automatic: false,
    },
    {
      key: "guidelines",
      label: "Guidelines",
      before: "One visit a week.",
      after: null,
      automatic: false,
    },
    {
      key: "lastModified",
      label: "Last changed",
      before: "2026-03-01T15:00:00",
      after: "2026-12-20T15:04:05",
      automatic: true,
    },
  ]);
});

test("values read as people read them", () => {
  expect(formatValue("status", "NONOPERATIONAL")).toBe("Closed or not working");
  expect(formatValue("verification.verified", false)).toBe("No");
  expect(formatValue("food.tags", ["NO_ID_REQUIRED"])).toBe("No ID required");
  expect(formatValue("name", undefined)).toBeNull();
  expect(pointOf(pantry)).toEqual([-75.1402, 39.9668]);
  expect(pointOf(null)).toBeNull();
});
