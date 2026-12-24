import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { DataStamp } from "@/components/DataStamp.tsx";
import { DetailsPanel } from "@/components/DetailsPanel.tsx";
import { Legend } from "@/components/Legend.tsx";
import { type LngLat, type MapFeatures, ResourceMap } from "@/components/ResourceMap.tsx";
import { StaticNote } from "@/components/StaticNote.tsx";
import { type ResourceType } from "@/lib/contracts.gen.ts";
import { loadMapData } from "@/lib/data.ts";
import { type PendingIndex, type PendingList, type SuggestedPlace } from "@/lib/pending.ts";
import { type MapData, type Place } from "@/lib/places.ts";
import {
  PLACE,
  countByType,
  countClosed,
  isShown,
  readFilters,
  writeFilters,
} from "@/lib/filters.ts";

/** `?suggest=new` opens the form for a new place, `?place=<path>&suggest=edit` for an edit. */
const SUGGEST = "suggest";

// The form, loaded when first opened. A static build has no form at all: the
// condition is a constant there, so the bundler drops the import and every
// write call with it (specs/behaviors/suggestions.md § The static site).
const SuggestPanel =
  import.meta.env.VITE_DATA_MODE === "static"
    ? null
    : lazy(async () => ({
        default: (await import("@/components/SuggestPanel.tsx")).SuggestPanel,
      }));

// Who is signed in (specs/screens/account.md), on the app server's build only:
// a static build has no /auth/me call at all, by the same constant.
const AccountControl =
  import.meta.env.VITE_DATA_MODE === "static"
    ? null
    : lazy(async () => ({
        default: (await import("@/components/Account.tsx")).AccountControl,
      }));

// Suggestions waiting (specs/screens/pending.md), on the app server's build
// only, and shown only when the server answers: the static build has none of
// it and makes no request, by the same constant.
const loadPendingLib =
  import.meta.env.VITE_DATA_MODE === "static" ? null : () => import("@/lib/pending.ts");
const PendingSection =
  import.meta.env.VITE_DATA_MODE === "static"
    ? null
    : lazy(async () => ({
        default: (await import("@/components/Pending.tsx")).PendingSection,
      }));
const PendingFilter =
  import.meta.env.VITE_DATA_MODE === "static"
    ? null
    : lazy(async () => ({
        default: (await import("@/components/Pending.tsx")).PendingFilter,
      }));
const SuggestedPlacePanel =
  import.meta.env.VITE_DATA_MODE === "static"
    ? null
    : lazy(async () => ({
        default: (await import("@/components/Pending.tsx")).SuggestedPlacePanel,
      }));

type Points = ReadonlyMap<string, [number, number] | null>;

interface PendingState {
  list: PendingList;
  index: (places: readonly Place[], points?: Points) => PendingIndex;
  points: (places: readonly SuggestedPlace[]) => Promise<Points>;
}

/**
 * The suggestions waiting, read on load and each time the filter is turned
 * on; `null` while unknown and whenever this person may not see them.
 */
function usePending(filterOn: boolean): PendingState | null {
  const [state, setState] = useState<PendingState | null>(null);
  const loaded = useRef(false);
  useEffect(() => {
    if (!loadPendingLib || (loaded.current && !filterOn)) {
      return;
    }
    loaded.current = true;
    let done = false;
    const controller = new AbortController();
    void loadPendingLib().then(async (lib) => {
      const list = await lib.loadPending(controller.signal);
      done = true;
      if (!controller.signal.aborted) {
        setState(
          list === null
            ? null
            : {
                list,
                index: (places, points) => lib.indexPending(list, places, points),
                points: (places) => lib.loadPoints(places),
              },
        );
      }
    });
    return () => {
      controller.abort();
      // Cancelled before it answered (React's development double run): the next run loads.
      if (!done) {
        loaded.current = false;
      }
    };
  }, [filterOn]);
  return state;
}

/**
 * The points of the suggested new places, read only while the filter is on
 * (specs/behaviors/pending.md § Suggested new places). Each is read once for
 * the page's life: turning the filter on again asks for none already read.
 */
function usePoints(
  state: PendingState | null,
  newPlaces: readonly SuggestedPlace[] | undefined,
  filterOn: boolean,
): Points {
  const [points, setPoints] = useState<Points>(new Map());
  useEffect(() => {
    if (!filterOn || !state || !newPlaces || newPlaces.length === 0) {
      return;
    }
    let live = true;
    void state.points(newPlaces).then((found) => {
      if (live && found.size > 0) {
        setPoints((now) => new Map([...now, ...found]));
      }
    });
    return () => {
      live = false;
    };
  }, [filterOn, state, newPlaces]);
  return points;
}

/** Space the form covers, so the map's middle is the middle of what shows. */
function formPadding(): { bottom?: number; right?: number } {
  return window.matchMedia("(min-width: 640px)").matches
    ? { right: 26 * 16 + 56 }
    : { bottom: Math.round(window.innerHeight * 0.55) };
}

type LoadState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; data: MapData };

export function MapPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [state, setState] = useState<LoadState>({ status: "loading" });

  const load = useCallback(() => {
    const controller = new AbortController();
    loadMapData(controller.signal).then(
      (data) => setState({ status: "ready", data }),
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setState({
            status: "error",
            message: error instanceof Error ? error.message : String(error),
          });
        }
      },
    );
    return controller;
  }, []);

  useEffect(() => {
    const controller = load();
    return () => controller.abort();
  }, [load]);

  const filters = useMemo(() => readFilters(searchParams), [searchParams]);
  const selectedPath = searchParams.get(PLACE);
  const data = state.status === "ready" ? state.data : null;
  const pendingState = usePending(filters.pending === true);
  const pendingPaths = useMemo(
    () => (data && pendingState ? pendingState.index(data.places) : null),
    [data, pendingState],
  );
  const points = usePoints(pendingState, pendingPaths?.newPlaces, filters.pending === true);
  const pending = useMemo(
    () => (data && pendingState ? pendingState.index(data.places, points) : null),
    [data, pendingState, points],
  );
  // The filter counts only for those who see suggestions.
  const pendingOn = pending !== null && filters.pending === true;

  const shown = useMemo(
    () =>
      data
        ? data.places.filter(
            (place) =>
              place.coordinates !== null &&
              isShown(place.resource, filters) &&
              (!pendingOn || pending.byPath.has(place.path)),
          )
        : [],
    [data, filters, pending, pendingOn],
  );
  const suggestedShown = useMemo(
    () =>
      pendingOn
        ? pending.newPlaces.filter(
            (place): place is SuggestedPlace & { coordinates: [number, number] } =>
              place.coordinates !== null && filters.types.has(place.resourceType),
          )
        : [],
    [pending, pendingOn, filters],
  );
  const features = useMemo<MapFeatures>(
    () => ({
      type: "FeatureCollection",
      features: [
        ...shown.map((place) => ({
          type: "Feature" as const,
          geometry: { type: "Point" as const, coordinates: place.coordinates as [number, number] },
          properties: {
            path: place.path,
            resourceType: place.resource.resourceType,
            pending: pending?.byPath.has(place.path) ?? false,
          },
        })),
        ...suggestedShown.map((place) => ({
          type: "Feature" as const,
          geometry: { type: "Point" as const, coordinates: place.coordinates },
          properties: {
            path: place.path,
            resourceType: place.resourceType,
            kind: "suggested" as const,
          },
        })),
      ],
    }),
    [shown, suggestedShown, pending],
  );
  const located = useMemo(
    () => data?.places.filter((place) => place.coordinates !== null) ?? [],
    [data],
  );
  const counts = useMemo(
    () =>
      countByType(
        located.map((place) => place.resource),
        filters,
      ),
    [located, filters],
  );
  const closedCount = useMemo(() => countClosed(located.map((place) => place.resource)), [located]);
  const selected = data?.places.find((place) => place.path === selectedPath) ?? null;
  const selectedSuggested =
    selected === null
      ? (pending?.newPlaces.find((place) => place.path === selectedPath) ?? null)
      : null;
  const selectedPending = selected ? (pending?.byPath.get(selected.path) ?? []) : [];
  const suggestMode = searchParams.get(SUGGEST);
  const suggesting = suggestMode === "new" || (suggestMode === "edit" && selected !== null);
  const takenIds = useMemo(
    () => new Set(data?.places.map((place) => place.resource.id) ?? []),
    [data],
  );

  // The form's pin, the function that takes a spot picked on the map, and the map's middle.
  const [pin, setPin] = useState<LngLat | null>(null);
  const picker = useRef<((lngLat: LngLat) => void) | null>(null);
  const center = useRef<LngLat | null>(null);
  const onPickerChange = useCallback((next: ((lngLat: LngLat) => void) | null) => {
    picker.current = next;
  }, []);
  const onPick = useCallback((lngLat: LngLat) => picker.current?.(lngLat), []);
  const onCenter = useCallback((lngLat: LngLat) => {
    center.current = lngLat;
  }, []);
  const mapCenter = useCallback(() => center.current, []);

  const update = useCallback(
    (change: (params: URLSearchParams) => URLSearchParams) =>
      setSearchParams((current) => change(current)),
    [setSearchParams],
  );

  const toggleType = (type: ResourceType) =>
    update((params) => {
      const types = new Set(filters.types);
      if (types.has(type)) {
        types.delete(type);
      } else {
        types.add(type);
      }
      return writeFilters(params, { ...filters, types });
    });
  const toggleClosed = (showClosed: boolean) =>
    update((params) => writeFilters(params, { ...filters, showClosed }));
  const togglePending = (on: boolean) =>
    update((params) => writeFilters(params, { ...filters, pending: on }));
  const select = useCallback(
    (path: string) =>
      update((params) => {
        const next = new URLSearchParams(params);
        next.set(PLACE, path);
        return next;
      }),
    [update],
  );
  const closeDetails = useCallback(
    () =>
      update((params) => {
        const next = new URLSearchParams(params);
        next.delete(PLACE);
        return next;
      }),
    [update],
  );
  const openSuggest = useCallback(
    (mode: "new" | "edit") =>
      update((params) => {
        const next = new URLSearchParams(params);
        if (mode === "new") {
          next.delete(PLACE);
        }
        next.set(SUGGEST, mode);
        return next;
      }),
    [update],
  );
  // Back to the map, or to the place's details after an edit.
  const closeSuggest = useCallback(
    () =>
      update((params) => {
        const next = new URLSearchParams(params);
        next.delete(SUGGEST);
        return next;
      }),
    [update],
  );
  const suggestEdit = useCallback(() => openSuggest("edit"), [openSuggest]);

  return (
    <main className="relative h-dvh w-full overflow-hidden">
      <h1 className="sr-only">
        PHLASK experiment: free water, food, foraging and bathrooms in Philadelphia
      </h1>
      <ResourceMap
        features={features}
        selectedPath={suggesting ? null : selectedPath}
        onSelect={select}
        onPick={suggesting && SuggestPanel ? onPick : undefined}
        pin={suggesting ? pin : null}
        onCenter={onCenter}
        padding={suggesting && SuggestPanel ? formPadding() : undefined}
        note={
          pending
            ? `Places with a ring have suggestions waiting.${pendingOn ? " Pins with a plus are suggested new places." : ""}`
            : undefined
        }
      />

      <div className="absolute top-3 left-3 z-10">
        {data && (
          <Legend
            filters={filters}
            counts={counts}
            closedCount={closedCount}
            shownCount={shown.length + suggestedShown.length}
            onToggleType={toggleType}
            onToggleClosed={toggleClosed}
          >
            {pending && PendingFilter && (
              <Suspense fallback={null}>
                <PendingFilter
                  on={pendingOn}
                  count={pending.count}
                  unreadable={pending.unreadable}
                  capped={pending.capped}
                  shown={shown.length + suggestedShown.length}
                  onToggle={togglePending}
                />
              </Suspense>
            )}
          </Legend>
        )}
      </div>

      {state.status === "loading" && (
        <p
          role="status"
          className="absolute top-3 left-3 z-10 rounded-lg border border-border bg-background px-3 py-2 shadow"
        >
          Loading places…
        </p>
      )}

      {state.status === "error" && (
        <div
          role="alert"
          className="absolute inset-x-3 top-3 z-20 mx-auto max-w-md rounded-lg border border-red-300 bg-background p-4 shadow-lg"
        >
          <p className="font-semibold">The places could not be loaded.</p>
          <p className="mt-1 text-sm break-words text-muted-foreground">{state.message}</p>
          <button
            type="button"
            className="mt-3 min-h-11 rounded-md bg-slate-800 px-4 text-white hover:bg-slate-700"
            onClick={() => {
              setState({ status: "loading" });
              load();
            }}
          >
            Try again
          </button>
        </div>
      )}

      {data && selectedPath !== null && !selected && !selectedSuggested && (
        <div
          role="alert"
          className="absolute inset-x-3 bottom-10 z-10 mx-auto max-w-md rounded-lg bg-background p-3 shadow-lg"
        >
          No place has the record id <code>{selectedPath}</code> in this data.{" "}
          <button type="button" className="underline" onClick={closeDetails}>
            Dismiss
          </button>
        </div>
      )}

      {data && selected && !suggesting && (
        <DetailsPanel
          key={selected.path}
          place={selected}
          providers={data.providers}
          onClose={closeDetails}
          onSuggestEdit={SuggestPanel ? suggestEdit : undefined}
        >
          {PendingSection && selectedPending.length > 0 && (
            <Suspense fallback={null}>
              <PendingSection path={selected.path} submissions={selectedPending} />
            </Suspense>
          )}
        </DetailsPanel>
      )}

      {data && selectedSuggested && !suggesting && SuggestedPlacePanel && (
        <Suspense fallback={null}>
          <SuggestedPlacePanel
            key={selectedSuggested.path}
            place={selectedSuggested}
            onClose={closeDetails}
          />
        </Suspense>
      )}

      {data && suggesting && SuggestPanel && (
        <Suspense
          fallback={
            <p
              role="status"
              className="absolute inset-x-3 bottom-3 z-20 rounded-lg bg-background p-3 shadow-lg"
            >
              Opening the form…
            </p>
          }
        >
          <SuggestPanel
            key={suggestMode === "edit" ? `edit:${selectedPath}` : "new"}
            original={suggestMode === "edit" ? selected : null}
            takenIds={takenIds}
            onPickerChange={onPickerChange}
            onPinChange={setPin}
            mapCenter={mapCenter}
            onClose={closeSuggest}
          />
        </Suspense>
      )}

      {suggesting && !SuggestPanel && (
        <div className="absolute inset-x-3 bottom-10 z-20 mx-auto max-w-md">
          <StaticNote onClose={closeSuggest} />
        </div>
      )}

      {data && !suggesting && (
        <div
          className="absolute right-2 bottom-14 z-0 flex flex-col items-end gap-2 sm:bottom-8"
          data-map-corner
        >
          <button
            type="button"
            onClick={() => openSuggest("new")}
            className="min-h-11 rounded-full bg-slate-800 px-4 font-semibold text-white shadow-lg hover:bg-slate-700"
          >
            Suggest a place
          </button>
          {SuggestPanel && (
            <Link
              to="/review"
              className="inline-flex min-h-11 items-center rounded bg-background/90 px-2 text-sm underline shadow"
            >
              Review suggestions
            </Link>
          )}
          {AccountControl && (
            <Suspense fallback={null}>
              <AccountControl className="rounded-lg bg-background/90 px-2 shadow" />
            </Suspense>
          )}
        </div>
      )}

      {data && (
        <div
          className="pointer-events-none absolute bottom-14 left-2 z-0 sm:bottom-2"
          data-data-stamp
        >
          <DataStamp source={data.source} branch={data.branch} commit={data.commit} />
        </div>
      )}
    </main>
  );
}
