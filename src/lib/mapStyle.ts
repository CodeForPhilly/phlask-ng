// The map's look, in one place: the basemap and the colour and letter of each type.

import { type ResourceType } from "./contracts.gen.ts";

/**
 * The basemap: OpenFreeMap's Positron style, a light, low-contrast vector map
 * that keeps the places readable on top. Keyless and free of usage caps; its
 * tiles carry their own attribution (OpenFreeMap, OpenMapTiles, OpenStreetMap).
 * A shared regional basemap is planned to replace it.
 */
export const BASEMAP_STYLE_URL = "https://tiles.openfreemap.org/styles/positron";

/** Fonts the basemap's glyph server has, for the letters and cluster counts. */
export const LABEL_FONT = ["Noto Sans Bold"];

/** Philadelphia's city limits, south-west and north-east corners: the first view on any screen. */
export const PHILADELPHIA_BOUNDS: [[number, number], [number, number]] = [
  [-75.28, 39.867],
  [-74.955, 40.138],
];

export interface TypeStyle {
  /** Fill colour; white text on it passes WCAG AA (4.5:1). */
  color: string;
  /** Drawn on each point so the type does not depend on colour alone. */
  letter: string;
}

export const typeStyles: Record<ResourceType, TypeStyle> = {
  WATER: { color: "#1565c0", letter: "W" },
  FOOD: { color: "#b45309", letter: "F" },
  FORAGE: { color: "#2e7d32", letter: "G" },
  BATHROOM: { color: "#6a1b9a", letter: "B" },
};

export const CLUSTER_COLOR = "#334155";
