import {
  type ExpressionSpecification,
  type GeoJSONSource,
  GeolocateControl,
  type MapLayerMouseEvent,
  Map as MapLibreMap,
  NavigationControl,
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
    properties: { path: string; resourceType: string };
  }[];
}

interface Props {
  features: MapFeatures;
  selectedPath: string | null;
  onSelect: (path: string) => void;
}

const SOURCE = "places";
const CLUSTERS = "place-clusters";
const CLUSTER_COUNT = "place-cluster-count";
const POINTS = "place-points";
const POINT_LETTERS = "place-letters";
const SELECTED = "place-selected";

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
  map.addLayer({
    id: POINTS,
    type: "circle",
    source: SOURCE,
    filter: ["!", ["has", "point_count"]],
    paint: {
      "circle-color": typeMatch((style) => style.color),
      "circle-radius": 11,
      "circle-stroke-color": "#ffffff",
      "circle-stroke-width": 2,
    },
  });
  map.addLayer({
    id: POINT_LETTERS,
    type: "symbol",
    source: SOURCE,
    filter: ["!", ["has", "point_count"]],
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
  for (const feature of map.queryRenderedFeatures({ layers: [CLUSTERS, POINTS] })) {
    const props = feature.properties;
    const key = props.cluster_id === undefined ? `p:${props.path}` : `c:${props.cluster_id}`;
    if (!seen.has(key)) {
      seen.add(key);
      total += typeof props.point_count === "number" ? props.point_count : 1;
    }
  }
  return total;
}

export function ResourceMap({ features, selectedPath, onSelect }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const onSelectRef = useRef(onSelect);
  const featuresRef = useRef(features);

  useEffect(() => {
    onSelectRef.current = onSelect;
  }, [onSelect]);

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

      map.on("load", () => {
        addLayers(map, featuresRef.current);
        setReady(true);
      });
      map.on("idle", () => {
        if (map.getSource(SOURCE)) {
          element.dataset.renderedPlaces = String(renderedPlaces(map));
        }
      });
      map.on("click", CLUSTERS, async (event: MapLayerMouseEvent) => {
        const feature = event.features?.[0];
        const source = map.getSource<GeoJSONSource>(SOURCE);
        if (!feature || !source || feature.geometry.type !== "Point") {
          return;
        }
        const zoom = await source.getClusterExpansionZoom(feature.properties.cluster_id as number);
        map.easeTo({ center: feature.geometry.coordinates as [number, number], zoom });
      });
      map.on("click", POINTS, (event: MapLayerMouseEvent) => {
        const path = event.features?.[0]?.properties.path;
        if (typeof path === "string") {
          onSelectRef.current(path);
        }
      });
      for (const layer of [CLUSTERS, POINTS]) {
        map.on("mouseenter", layer, () => {
          map.getCanvas().style.cursor = "pointer";
        });
        map.on("mouseleave", layer, () => {
          map.getCanvas().style.cursor = "";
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
    };
  }, []);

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
      aria-label="Map of places. Choose a point to see its details."
      data-map-ready={ready ? "true" : "false"}
    />
  );
}
