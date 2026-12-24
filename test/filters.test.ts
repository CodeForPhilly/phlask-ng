import { describe, expect, test } from "bun:test";
import { type Resource } from "../src/lib/contracts.gen.ts";
import {
  DEFAULT_FILTERS,
  countByType,
  countClosed,
  isShown,
  readFilters,
  writeFilters,
} from "../src/lib/filters.ts";

type Bit = Pick<Resource, "resourceType" | "status">;

const places: Bit[] = [
  { resourceType: "WATER", status: "OPERATIONAL" },
  { resourceType: "WATER", status: "NONOPERATIONAL" },
  { resourceType: "FOOD", status: "OPERATIONAL" },
  { resourceType: "FOOD", status: "HIDDEN" },
  { resourceType: "BATHROOM", status: "OPERATIONAL" },
];

describe("isShown", () => {
  test("by default: every type, open places only, never hidden ones", () => {
    expect(places.filter((place) => isShown(place, DEFAULT_FILTERS))).toHaveLength(3);
  });

  test("closed places when asked for; hidden ones still never", () => {
    const filters = { ...DEFAULT_FILTERS, showClosed: true };
    expect(places.filter((place) => isShown(place, filters))).toHaveLength(4);
    expect(isShown({ resourceType: "FOOD", status: "HIDDEN" }, filters)).toBe(false);
  });

  test("a type turned off is not shown", () => {
    const filters = { ...DEFAULT_FILTERS, types: new Set(["FOOD", "BATHROOM"] as const) };
    expect(places.filter((place) => isShown(place, filters))).toHaveLength(2);
  });
});

describe("counts", () => {
  test("per type, by status only, so a hidden type still shows its count", () => {
    const filters = { types: new Set<Resource["resourceType"]>(), showClosed: false };
    expect(countByType(places, filters)).toEqual({ BATHROOM: 1, FOOD: 1, FORAGE: 0, WATER: 1 });
    expect(countByType(places, { ...filters, showClosed: true }).WATER).toBe(2);
    expect(countClosed(places)).toBe(1);
  });
});

describe("URL state", () => {
  test("reads the defaults from an empty query", () => {
    expect(readFilters(new URLSearchParams())).toEqual(DEFAULT_FILTERS);
  });

  test("round-trips and keeps other parameters", () => {
    const params = new URLSearchParams("place=water%2F101&zoom=3");
    const filters = {
      types: new Set(["WATER", "FORAGE"] as const),
      showClosed: true,
      pending: false,
    };
    const written = writeFilters(params, filters);
    expect(written.get("hide")).toBe("BATHROOM,FOOD");
    expect(written.get("closed")).toBe("1");
    expect(written.get("place")).toBe("water/101");
    expect(written.get("zoom")).toBe("3");
    expect(readFilters(written)).toEqual(filters);
    expect(params.has("hide")).toBe(false);
  });

  test("defaults write nothing", () => {
    const written = writeFilters(new URLSearchParams("hide=FOOD&closed=1"), DEFAULT_FILTERS);
    expect(written.toString()).toBe("");
  });

  test("ignores unknown or odd values", () => {
    expect(readFilters(new URLSearchParams("hide=food, NOPE,,&closed=yes&pending=yes"))).toEqual({
      types: new Set(["BATHROOM", "FORAGE", "WATER"]),
      showClosed: false,
      pending: false,
    });
  });

  test("pending=1 keeps only places with suggestions waiting, and round-trips", () => {
    const filters = readFilters(new URLSearchParams("pending=1&hide=FOOD"));
    expect(filters.pending).toBe(true);
    expect(writeFilters(new URLSearchParams(), filters).get("pending")).toBe("1");
    expect(writeFilters(new URLSearchParams("pending=1"), DEFAULT_FILTERS).has("pending")).toBe(
      false,
    );
  });
});
