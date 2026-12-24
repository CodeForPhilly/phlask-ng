import { type ReactNode, useState } from "react";
import { type ResourceType, resourceTypeValues } from "@/lib/contracts.gen.ts";
import { type Filters } from "@/lib/filters.ts";
import { resourceTypeLabels } from "@/lib/labels.ts";
import { cn } from "@/lib/utils.ts";
import { TypeMarker } from "./TypeMarker.tsx";

interface Props {
  filters: Filters;
  counts: Record<ResourceType, number>;
  closedCount: number;
  shownCount: number;
  onToggleType: (type: ResourceType) => void;
  onToggleClosed: (showClosed: boolean) => void;
  /** After the filters: the Pending suggestions filter, for those who see it (specs/screens/pending.md). */
  children?: ReactNode;
}

export function Legend({
  filters,
  counts,
  closedCount,
  shownCount,
  onToggleType,
  onToggleClosed,
  children,
}: Props) {
  // Open on wide screens; on a phone, closed until asked for, so the map shows.
  const [open, setOpen] = useState(() => window.matchMedia("(min-width: 640px)").matches);

  return (
    <details
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
      className="group w-64 max-w-[calc(100vw-5rem)] rounded-lg border border-border bg-background/95 shadow-lg backdrop-blur"
    >
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 rounded-lg px-3 py-2 font-semibold">
        <span>
          <span className="sr-only">Map filters. </span>
          <span role="status">
            {shownCount === 1 ? "1 place shown" : `${shownCount.toLocaleString()} places shown`}
          </span>
        </span>
        <span
          aria-hidden="true"
          className="text-muted-foreground transition-transform group-open:rotate-180 motion-reduce:transition-none"
        >
          ▾
        </span>
      </summary>
      <div className="border-t border-border px-3 pt-2 pb-3">
        <h2 id="legend-heading" className="mb-1 text-sm font-medium text-muted-foreground">
          Show on the map
        </h2>
        <ul aria-labelledby="legend-heading" className="space-y-1">
          {resourceTypeValues.map((type) => {
            const on = filters.types.has(type);
            return (
              <li key={type}>
                <button
                  type="button"
                  aria-pressed={on}
                  onClick={() => onToggleType(type)}
                  className={cn(
                    "flex min-h-11 w-full items-center gap-2 rounded-md px-2 text-left hover:bg-muted",
                    !on && "text-muted-foreground",
                  )}
                >
                  <TypeMarker type={type} className={cn(!on && "opacity-40")} />
                  <span className={cn("flex-1", !on && "line-through")}>
                    {resourceTypeLabels[type]}
                  </span>
                  <span className="text-sm tabular-nums">{counts[type].toLocaleString()}</span>
                  <span className="sr-only">{on ? ", shown" : ", hidden"}</span>
                </button>
              </li>
            );
          })}
        </ul>
        <label className="mt-2 flex min-h-11 cursor-pointer items-center gap-2 rounded-md px-2 hover:bg-muted">
          <input
            type="checkbox"
            className="size-4 accent-slate-700"
            checked={filters.showClosed}
            onChange={(event) => onToggleClosed(event.target.checked)}
          />
          <span className="flex-1 text-sm">Include closed or not working</span>
          <span className="text-sm tabular-nums">{closedCount.toLocaleString()}</span>
        </label>
        {children}
      </div>
    </details>
  );
}
