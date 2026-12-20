import { describe, expect, test } from "bun:test";
import {
  bathroomTagValues,
  entryTypeValues,
  foodDistributionTypeValues,
  foodOrganizationTypeValues,
  foodTypeValues,
  forageTypeValues,
  resourceTypeValues,
  sourceTypeValues,
  statusValues,
  waterDispenserTypeValues,
  waterTagValues,
} from "../src/lib/contracts.gen.ts";
import {
  bathroomTagLabels,
  displayName,
  entryTypeLabels,
  foodDistributionLabels,
  foodOrganizationLabels,
  foodTypeLabels,
  forageTypeLabels,
  formatAddress,
  formatHours,
  humanize,
  labelFor,
  placeNouns,
  resourceTypeLabels,
  sourceTypeLabels,
  statusLabels,
  waterDispenserLabels,
  waterTagLabels,
} from "../src/lib/labels.ts";

describe("label tables", () => {
  test("every enumerated value in the contracts has exactly one label", () => {
    const pairs: [readonly string[], Record<string, string>][] = [
      [resourceTypeValues, resourceTypeLabels],
      [resourceTypeValues, placeNouns],
      [statusValues, statusLabels],
      [entryTypeValues, entryTypeLabels],
      [sourceTypeValues, sourceTypeLabels],
      [waterDispenserTypeValues, waterDispenserLabels],
      [waterTagValues, waterTagLabels],
      [foodTypeValues, foodTypeLabels],
      [foodDistributionTypeValues, foodDistributionLabels],
      [foodOrganizationTypeValues, foodOrganizationLabels],
      [forageTypeValues, forageTypeLabels],
      [bathroomTagValues, bathroomTagLabels],
    ];
    for (const [values, table] of pairs) {
      expect(Object.keys(table).toSorted()).toEqual([...values].toSorted());
      for (const label of Object.values(table)) {
        expect(label).not.toMatch(/_/u);
      }
    }
  });
});

describe("humanize", () => {
  test("turns an open-ended code into words", () => {
    expect(humanize("NO_ID_REQUIRED")).toBe("No ID required");
    expect(humanize("ACCEPTS_SNAP")).toBe("Accepts SNAP");
    expect(humanize("ID_CHECK")).toBe("ID check");
    expect(humanize("MEDICINAL")).toBe("Medicinal");
    expect(humanize("")).toBe("");
  });

  test("labelFor prefers the table, then falls back", () => {
    expect(labelFor(waterTagLabels, "BYOB")).toBe("Bring your own bottle");
    expect(labelFor(waterTagLabels, "COLD_WATER")).toBe("Cold water");
    expect(labelFor(waterTagLabels, "toString")).toBe("Tostring");
  });
});

describe("displayName", () => {
  test("uses the name when there is one", () => {
    expect(displayName({ name: "Fountain", resourceType: "WATER", address: "1 A St" })).toBe(
      "Fountain",
    );
  });

  test("makes one from the type and address for unnamed places", () => {
    expect(displayName({ resourceType: "BATHROOM", address: "1 A St" })).toBe("Bathroom at 1 A St");
    expect(displayName({ resourceType: "FORAGE" })).toBe("Foraging site with no name");
  });
});

describe("formatAddress", () => {
  test("joins the parts that are there", () => {
    expect(
      formatAddress({ address: "1 A St", city: "Philadelphia", state: "PA", zipCode: "19103" }),
    ).toBe("1 A St, Philadelphia, PA 19103");
    expect(formatAddress({ address: "1 A St", state: "PA" })).toBe("1 A St");
    expect(formatAddress({ city: "Philadelphia", state: "PA" })).toBe("Philadelphia, PA");
    expect(formatAddress({ state: "PA" })).toBeNull();
  });

  test("does not repeat a city the street address already has", () => {
    expect(
      formatAddress({
        address: "1 A St, Philadelphia, PA 19103",
        city: "Philadelphia",
        state: "PA",
      }),
    ).toBe("1 A St, Philadelphia, PA 19103");
  });
});

describe("formatHours", () => {
  const point = (day: number, hour: number, minute = 0) => ({
    date: "2026-03-01",
    day,
    hour,
    minute,
    truncated: false,
  });

  test("one line a day, Sunday first, in 12-hour time", () => {
    expect(
      formatHours([
        { open: point(2, 13), close: point(2, 17) },
        { open: point(0, 0), close: point(0, 12, 30) },
        { open: point(2, 8, 5), close: point(2, 11) },
      ]),
    ).toEqual(["Sunday: 12:00 AM to 12:30 PM", "Tuesday: 8:05 AM to 11:00 AM, 1:00 PM to 5:00 PM"]);
  });
});
