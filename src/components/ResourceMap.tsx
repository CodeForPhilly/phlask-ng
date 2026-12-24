import {
  type ExpressionSpecification,
  type GeoJSONSource,
  GeolocateControl,
  type MapLayerMouseEvent,
  Map as MapLibreMap,
  type MapMouseEvent,
  Marker,
  NavigationControl,
  type PaddingOptions,
  setWorkerUrl,
} from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import { useEffect, useRef, useState } from "react";
import { resourceTypeValues } from "@/lib/contracts.gen.ts";
import {
  BASEMAP_STYLE_URL,
  CLUSTER_COLOR,
  LABEL_FONT,
  PHILADELPHIA_BOUNDS,
  typeStyles,
} from "@/lib/mapStyle.ts";

// Bundlers move MapLibre's worker; point the library at the bundled copy.
setWorkerUrl(workerUrl);

export interface MapFeatures {
  type: "FeatureCollection";
  features: {
    type: "Feature";
    geometry: { type: "Point"; coordinates: [number, number] };
    properties: {
      path: string;
      resourceType: string;
      /** A place with suggestions waiting: ringed (specs/screens/pending.md § The mark). */
      pending?: boolean;
      /** `suggested`: a suggested new place, drawn as its own kind of pin. */
      kind?: "place" | "suggested";
    };
  }[];
}

/** `[longitude, latitude]` */
export type LngLat = [number, number];

interface Props {
  features: MapFeatures;
  selectedPath: string | null;
  onSelect: (path: string) => void;
  /**
   * Picking mode, while the suggestion form is open: a click or tap anywhere
   * sets the pin (instead of opening a place), and so does dragging the marker.
   */
  onPick?: (lngLat: LngLat) => void;
  /** The pin to show as a draggable marker, or `null` for none. */
  pin?: LngLat | null;
  /** Where the map's middle is after every move, inside `padding`. */
  onCenter?: (lngLat: LngLat) => void;
  /** Space a panel covers, in pixels, so the middle is the middle of what shows. */
  padding?: Partial<PaddingOptions>;
  /** Said after the map's own label: what the rings and the plus pins mean, when they show. */
  note?: string;
}

const SOURCE = "places";
const CLUSTERS = "place-clusters";
const CLUSTER_COUNT = "place-cluster-count";
const POINTS = "place-points";
const POINT_LETTERS = "place-letters";
const SELECTED = "place-selected";
const PENDING_RING = "place-pending-ring";
const SUGGESTED = "place-suggested";
const SUGGESTED_PLUS = "place-suggested-plus";

const IS_SUGGESTED = ["==", ["get", "kind"], "suggested"] as unknown as ExpressionSpecification;
const NOT_SUGGESTED = ["!=", ["get", "kind"], "suggested"] as unknown as ExpressionSpecification;

const typeMatch = (pick: (style: (typeof typeStyles)[keyof typeof typeStyles]) => string) =>
  [
    "match",
    ["get", "resourceType"],
    ...resourceTypeValues.flatMap((type) => [type, pick(typeStyles[type])]),
    "#000000",
  ] as unknown as ExpressionSpecification;

function hasWebGL2(): boolean {
  return document.createElement("canvas").getContext("webgl2") !== null;
}

function addLayers(map: MapLibreMap, features: MapFeatures) {
  map.addSource(SOURCE, {
    type: "geojson",
    data: features,
    cluster: true,
    clusterRadius: 45,
    clusterMaxZoom: 15,
  });
  map.addLayer({
    id: CLUSTERS,
    type: "circle",
    source: SOURCE,
    filter: ["has", "point_count"],
    paint: {
      "circle-color": CLUSTER_COLOR,
      "circle-radius": ["step", ["get", "point_count"], 14, 10, 18, 50, 24, 200, 30],
      "circle-stroke-color": "#ffffff",
      "circle-stroke-width": 2,
    },
  });
  map.addLayer({
    id: CLUSTER_COUNT,
    type: "symbol",
    source: SOURCE,
    filter: ["has", "point_count"],
    layout: {
      "text-field": ["get", "point_count_abbreviated"],
      "text-font": LABEL_FONT,
      "text-size": 13,
      "text-allow-overlap": true,
    },
    paint: { "text-color": "#ffffff" },
  });
  map.addLayer({
    id: SELECTED,
    type: "circle",
    source: SOURCE,
    filter: ["==", ["get", "path"], ""],
    paint: {
      "circle-radius": 17,
      "circle-color": "rgba(0, 0, 0, 0)",
      "circle-stroke-color": "#111827",
      "circle-stroke-width": 3,
    },
  });
  // A dark ring outside the white edge: a shape, not a colour.
  map.addLayer({
    id: PENDING_RING,
    type: "circle",
    source: SOURCE,
    filter: [
      "all",
      ["!", ["has", "point_count"]],
      NOT_SUGGESTED,
      ["==", ["get", "pending"], true],
    ] as unknown as ExpressionSpecification,
    paint: {
      "circle-radius": 16,
      "circle-color": "rgba(0, 0, 0, 0)",
      "circle-stroke-color": "#111827",
      "circle-stroke-width": 3,
    },
  });
  map.addLayer({
    id: POINTS,
    type: "circle",
    source: SOURCE,
    filter: [
      "all",
      ["!", ["has", "point_count"]],
      NOT_SUGGESTED,
    ] as unknown as ExpressionSpecification,
    paint: {
      "circle-color": typeMatch((style) => style.color),
      "circle-radius": 11,
      "circle-stroke-color": "#ffffff",
      "circle-stroke-width": 2,
    },
  });
  // A suggested new place: a white disc, a thick edge in the type's colour, and a plus.
  map.addLayer({
    id: SUGGESTED,
    type: "circle",
    source: SOURCE,
    filter: [
      "all",
      ["!", ["has", "point_count"]],
      IS_SUGGESTED,
    ] as unknown as ExpressionSpecification,
    paint: {
      "circle-color": "#ffffff",
      "circle-radius": 11,
      "circle-stroke-color": typeMatch((style) => style.color),
      "circle-stroke-width": 4,
    },
  });
  map.addLayer({
    id: SUGGESTED_PLUS,
    type: "symbol",
    source: SOURCE,
    filter: [
      "all",
      ["!", ["has", "point_count"]],
      IS_SUGGESTED,
    ] as unknown as ExpressionSpecification,
    layout: {
      "text-field": "+",
      "text-font": LABEL_FONT,
      "text-size": 16,
      "text-allow-overlap": true,
      "text-ignore-placement": true,
    },
    paint: { "text-color": typeMatch((style) => style.color) },
  });
  map.addLayer({
    id: POINT_LETTERS,
    type: "symbol",
    source: SOURCE,
    filter: [
      "all",
      ["!", ["has", "point_count"]],
      NOT_SUGGESTED,
    ] as unknown as ExpressionSpecification,
    layout: {
      "text-field": typeMatch((style) => style.letter),
      "text-font": LABEL_FONT,
      "text-size": 12,
      "text-allow-overlap": true,
      "text-ignore-placement": true,
    },
    paint: { "text-color": "#ffffff" },
  });
}

/**
 * How many places the map is drawing now: single points plus the places inside
 * each cluster. The smoke test reads it from the container's `data-rendered-places`.
 */
function renderedPlaces(map: MapLibreMap): number {
  const seen = new Set<string>();
  let total = 0;
  for (const feature of map.queryRenderedFeatures({ layers: [CLUSTERS, POINTS, SUGGESTED] })) {
    const props = feature.properties;
    const key = props.cluster_id === undefined ? `p:${props.path}` : `c:${props.cluster_id}`;
    if (!seen.has(key)) {
      seen.add(key);
      total += typeof props.point_count === "number" ? props.point_count : 1;
    }
  }
  return total;
}

export function ResourceMap({
  features,
  selectedPath,
  onSelect,
  onPick,
  pin,
  onCenter,
  padding,
  note,
}: Props) {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const markerRef = useRef<Marker | null>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const onSelectRef = useRef(onSelect);
  const onPickRef = useRef(onPick);
  const onCenterRef = useRef(onCenter);
  const featuresRef = useRef(features);

  useEffect(() => {
    onSelectRef.current = onSelect;
    onPickRef.current = onPick;
    onCenterRef.current = onCenter;
  }, [onSelect, onPick, onCenter]);

  // Create the map once. The timer lets React's development double-mount
  // cancel a timer instead of building and tearing down a whole map.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const element = container.current;
      if (!element || mapRef.current) {
        return;
      }
      if (!hasWebGL2()) {
        setFailed("This browser cannot draw the map: it needs WebGL 2.");
        return;
      }
      const map = new MapLibreMap({
        container: element,
        style: BASEMAP_STYLE_URL,
        bounds: PHILADELPHIA_BOUNDS,
        fitBoundsOptions: { padding: 16 },
        attributionControl: { compact: true },
      });
      mapRef.current = map;
      map.addControl(new NavigationControl(), "top-right");
      map.addControl(
        new GeolocateControl({ positionOptions: { enableHighAccuracy: true } }),
        "top-right",
      );

      const reportCenter = () => {
        const center = map.getCenter();
        onCenterRef.current?.([center.lng, center.lat]);
      };
      map.on("load", () => {
        addLayers(map, featuresRef.current);
        setReady(true);
        reportCenter();
      });
      map.on("moveend", reportCenter);
      map.on("click", (event: MapMouseEvent) => {
        onPickRef.current?.([event.lngLat.lng, event.lngLat.lat]);
      });
      map.on("idle", () => {
        if (map.getSource(SOURCE)) {
          element.dataset.renderedPlaces = String(renderedPlaces(map));
        }
      });
      map.on("click", CLUSTERS, async (event: MapLayerMouseEvent) => {
        const feature = event.features?.[0];
        const source = map.getSource<GeoJSONSource>(SOURCE);
        if (onPickRef.current || !feature || !source || feature.geometry.type !== "Point") {
          return;
        }
        const zoom = await source.getClusterExpansionZoom(feature.properties.cluster_id as number);
        map.easeTo({ center: feature.geometry.coordinates as [number, number], zoom });
      });
      for (const layer of [POINTS, SUGGESTED]) {
        map.on("click", layer, (event: MapLayerMouseEvent) => {
          const path = event.features?.[0]?.properties.path;
          if (!onPickRef.current && typeof path === "string") {
            onSelectRef.current(path);
          }
        });
      }
      for (const layer of [CLUSTERS, POINTS, SUGGESTED]) {
        map.on("mouseenter", layer, () => {
          map.getCanvas().style.cursor = onPickRef.current ? "crosshair" : "pointer";
        });
        map.on("mouseleave", layer, () => {
          map.getCanvas().style.cursor = onPickRef.current ? "crosshair" : "";
        });
      }
    }, 0);

    return () => {
      window.clearTimeout(timer);
      try {
        mapRef.current?.remove();
      } catch {
        // The GL context was already gone.
      }
      mapRef.current = null;
      markerRef.current = null;
    };
  }, []);

  const picking = onPick !== undefined;
  useEffect(() => {
    const map = mapRef.current;
    if (ready && map) {
      map.getCanvas().style.cursor = picking ? "crosshair" : "";
    }
  }, [picking, ready]);

  // The pin: one draggable marker, moved to follow the form; brought into view when it is off screen.
  const pinLng = pin?.[0];
  const pinLat = pin?.[1];
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) {
      return;
    }
    if (pinLng === undefined || pinLat === undefined) {
      markerRef.current?.remove();
      markerRef.current = null;
      return;
    }
    if (!markerRef.current) {
      const marker = new Marker({ draggable: true, color: "#dc2626" });
      marker.getElement().setAttribute("aria-label", "The suggested place's pin");
      marker.getElement().dataset.suggestionPin = "true";
      marker.on("dragend", () => {
        const at = marker.getLngLat();
        onPickRef.current?.([at.lng, at.lat]);
      });
      markerRef.current = marker;
    }
    markerRef.current.setLngLat([pinLng, pinLat]).addTo(map);
    if (!map.getBounds().contains([pinLng, pinLat])) {
      map.easeTo({ center: [pinLng, pinLat], zoom: Math.max(map.getZoom(), 15) });
    }
  }, [pinLng, pinLat, ready]);

  const padTop = padding?.top ?? 0;
  const padRight = padding?.right ?? 0;
  const padBottom = padding?.bottom ?? 0;
  const padLeft = padding?.left ?? 0;
  useEffect(() => {
    if (ready) {
      mapRef.current?.easeTo({
        padding: { top: padTop, right: padRight, bottom: padBottom, left: padLeft },
        duration: 0,
      });
    }
  }, [padTop, padRight, padBottom, padLeft, ready]);

  useEffect(() => {
    featuresRef.current = features;
    if (ready) {
      mapRef.current?.getSource<GeoJSONSource>(SOURCE)?.setData(features);
    }
  }, [features, ready]);

  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) {
      return;
    }
    map.setFilter(SELECTED, ["==", ["get", "path"], selectedPath ?? ""]);
    const selected = features.features.find((feature) => feature.properties.path === selectedPath);
    if (selected && !map.getBounds().contains(selected.geometry.coordinates)) {
      map.easeTo({ center: selected.geometry.coordinates, zoom: Math.max(map.getZoom(), 16) });
    }
  }, [selectedPath, features, ready]);

  if (failed) {
    return (
      <div role="alert" className="flex h-full items-center justify-center p-6 text-center">
        {failed}
      </div>
    );
  }

  return (
    <div
      ref={container}
      className="h-full w-full"
      role="region"
      aria-label={
        picking
          ? "Map. Choose a spot to put the suggested place's pin there."
          : `Map of places. Choose a point to see its details.${note ? ` ${note}` : ""}`
      }
      data-map-ready={ready ? "true" : "false"}
      data-picking={picking ? "true" : "false"}
      // What the map is given, for tests: how many pins, how many ringed, which suggested.
      data-feature-count={features.features.length}
      data-ringed-count={features.features.filter((f) => f.properties.pending).length}
      data-suggested-paths={features.features
        .filter((f) => f.properties.kind === "suggested")
        .map((f) => f.properties.path)
        .join(" ")}
    />
  );
}
