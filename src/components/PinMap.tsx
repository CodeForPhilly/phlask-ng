// A small map of a suggestion's pin: where it is after, and where it was
// before when a change moves it. Each marker says which it is in words, not
// by colour alone.

import { LngLatBounds, Map as MapLibreMap, Marker, setWorkerUrl } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import { useEffect, useRef, useState } from "react";
import { BASEMAP_STYLE_URL } from "@/lib/mapStyle.ts";

setWorkerUrl(workerUrl);

interface Props {
  before: [number, number] | null;
  after: [number, number] | null;
}

function label(text: string, className: string): HTMLElement {
  const element = document.createElement("div");
  element.className = `rounded-full border-2 border-white px-2 py-0.5 text-xs font-semibold text-white shadow ${className}`;
  element.textContent = text;
  return element;
}

export function PinMap({ before, after }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const [failed] = useState(() => document.createElement("canvas").getContext("webgl2") === null);
  const moved =
    before !== null && after !== null && (before[0] !== after[0] || before[1] !== after[1]);
  const [bLng, bLat] = before ?? [];
  const [aLng, aLat] = after ?? [];

  useEffect(() => {
    const element = container.current;
    if (!element || failed) {
      return undefined;
    }
    const points: [number, number][] = [];
    if (aLng !== undefined && aLat !== undefined) {
      points.push([aLng, aLat]);
    }
    if (moved && bLng !== undefined && bLat !== undefined) {
      points.push([bLng, bLat]);
    }
    if (points.length === 0) {
      return undefined;
    }
    const map = new MapLibreMap({
      container: element,
      style: BASEMAP_STYLE_URL,
      center: points[0],
      zoom: 15,
      attributionControl: { compact: true },
    });
    if (points.length > 1) {
      const bounds = new LngLatBounds(points[0], points[0]);
      bounds.extend(points[1]);
      map.fitBounds(bounds, { padding: 48, maxZoom: 17, duration: 0 });
    }
    if (moved && bLng !== undefined && bLat !== undefined) {
      new Marker({ element: label("Before", "bg-slate-500") }).setLngLat([bLng, bLat]).addTo(map);
    }
    new Marker({ element: label(moved ? "After" : "Pin", "bg-red-600") })
      .setLngLat(points[0])
      .addTo(map);
    return () => {
      try {
        map.remove();
      } catch {
        // The GL context was already gone.
      }
    };
  }, [aLng, aLat, bLng, bLat, moved, failed]);

  if (after === null && before === null) {
    return null;
  }
  return (
    <figure className="mt-2">
      {failed ? (
        <p className="text-sm text-muted-foreground">This browser cannot draw the map.</p>
      ) : (
        <div
          ref={container}
          className="h-48 w-full overflow-hidden rounded-lg border border-border"
          role="img"
          aria-label={moved ? "Map of the pin before and after the change" : "Map of the pin"}
        />
      )}
      <figcaption className="mt-1 text-sm text-muted-foreground">
        {moved
          ? `Moved from ${bLat}, ${bLng} (grey, "Before") to ${aLat}, ${aLng} (red, "After").`
          : after
            ? `At ${aLat}, ${aLng}.`
            : null}
      </figcaption>
    </figure>
  );
}
