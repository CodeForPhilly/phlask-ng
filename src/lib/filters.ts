// Which places the map shows. The state lives in the URL, so a view can be
// shared: `?hide=FOOD,FORAGE` hides types, `?closed=1` adds closed places,
// `?pending=1` keeps only places with suggestions waiting (for those who may
// see them: specs/screens/pending.md), `?place=water/1176` opens one place.

import { type Resource, type ResourceType, resourceTypeValues } from "./contracts.gen.ts";

export interface Filters {
  /** The types shown. */
  types: ReadonlySet<ResourceType>;
  /** Also show places marked closed or not working. */
  showClosed: boolean;
  /** Only places with suggestions waiting, and suggested new places; honoured only for those who see them. */
  pending?: boolean;
}

export const DEFAULT_FILTERS: Filters = {
  types: new Set(resourceTypeValues),
  showClosed: false,
  pending: false,
};

const HIDE = "hide";
const CLOSED = "closed";
const PENDING = "pending";
export const PLACE = "place";

function isResourceType(value: string): value is ResourceType {
  return (resourceTypeValues as readonly string[]).includes(value);
}

export function readFilters(params: URLSearchParams): Filters {
  const hidden = new Set(
    (params.get(HIDE) ?? "")
      .split(",")
      .map((value) => value.trim().toUpperCase())
      .filter(isResourceType),
  );
  return {
    types: new Set(resourceTypeValues.filter((type) => !hidden.has(type))),
    showClosed: params.get(CLOSED) === "1",
    pending: params.get(PENDING) === "1",
  };
}

/** A copy of `params` with `filters` written in, other parameters kept. */
export function writeFilters(params: URLSearchParams, filters: Filters): URLSearchParams {
  const next = new URLSearchParams(params);
  const hidden = resourceTypeValues.filter((type) => !filters.types.has(type));
  if (hidden.length === 0) {
    next.delete(HIDE);
  } else {
    next.set(HIDE, hidden.join(","));
  }
  if (filters.showClosed) {
    next.set(CLOSED, "1");
  } else {
    next.delete(CLOSED);
  }
  if (filters.pending) {
    next.set(PENDING, "1");
  } else {
    next.delete(PENDING);
  }
  return next;
}

/** Hidden places never show; closed ones only when asked for. */
export function statusShown(status: Resource["status"], filters: Filters): boolean {
  return status === "OPERATIONAL" || (status === "NONOPERATIONAL" && filters.showClosed);
}

export function isShown(
  resource: Pick<Resource, "resourceType" | "status">,
  filters: Filters,
): boolean {
  return filters.types.has(resource.resourceType) && statusShown(resource.status, filters);
}

/** How many places of each type the status filter lets through, whether or not the type is shown. */
export function countByType(
  resources: Iterable<Pick<Resource, "resourceType" | "status">>,
  filters: Filters,
): Record<ResourceType, number> {
  const counts = Object.fromEntries(resourceTypeValues.map((type) => [type, 0])) as Record<
    ResourceType,
    number
  >;
  for (const resource of resources) {
    if (statusShown(resource.status, filters)) {
      counts[resource.resourceType] += 1;
    }
  }
  return counts;
}

/** How many places are closed or not working, for the toggle's label. */
export function countClosed(resources: Iterable<Pick<Resource, "status">>): number {
  let count = 0;
  for (const resource of resources) {
    if (resource.status === "NONOPERATIONAL") {
      count += 1;
    }
  }
  return count;
}
