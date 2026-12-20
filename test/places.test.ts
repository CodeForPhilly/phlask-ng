import { describe, expect, test } from "bun:test";
import { placePath, pointOf } from "../src/lib/places.ts";

describe("pointOf, the data API's GeoJSON rule", () => {
  test("numbers in range make a point, longitude first", () => {
    expect(pointOf({ latitude: 39.95, longitude: -75.16 })).toEqual([-75.16, 39.95]);
    expect(pointOf({ latitude: 0, longitude: 0 })).toEqual([0, 0]);
    expect(pointOf({ latitude: -90, longitude: 180 })).toEqual([180, -90]);
  });

  test("a record without a usable point has none", () => {
    expect(pointOf({})).toBeNull();
    expect(pointOf({ latitude: 39.95 })).toBeNull();
    expect(pointOf({ latitude: "39.95", longitude: -75.16 })).toBeNull();
    expect(pointOf({ latitude: 90.5, longitude: -75.16 })).toBeNull();
    expect(pointOf({ latitude: 39.95, longitude: -180.5 })).toBeNull();
    expect(pointOf({ latitude: Number.NaN, longitude: -75.16 })).toBeNull();
    expect(pointOf({ latitude: null, longitude: null })).toBeNull();
  });
});

describe("placePath", () => {
  test("renders the resources sheet's path template", () => {
    expect(placePath({ resourceType: "WATER", id: 1176 })).toBe("water/1176");
    expect(placePath({ resourceType: "BATHROOM", id: 7 })).toBe("bathroom/7");
  });
});
