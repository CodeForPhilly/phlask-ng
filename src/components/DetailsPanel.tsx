import { type ReactNode, useEffect, useRef } from "react";
import { type Provider } from "@/lib/contracts.gen.ts";
import { type Place } from "@/lib/places.ts";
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
  labelFor,
  placeNouns,
  statusLabels,
  waterDispenserLabels,
  waterTagLabels,
} from "@/lib/labels.ts";
import { cn } from "@/lib/utils.ts";
import { TypeMarker } from "./TypeMarker.tsx";

interface Props {
  place: Place;
  providers: ReadonlyMap<string, Provider>;
  onClose: () => void;
  /** Opens the suggestion form for this place; absent where suggestions are not taken (the static site). */
  onSuggestEdit?: () => void;
  /** After the details: the place's suggestions waiting, for those who see them (specs/screens/pending.md). */
  children?: ReactNode;
}

function Row({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="py-1.5">
      <dt className="text-sm font-medium text-muted-foreground">{term}</dt>
      <dd className="mt-0.5">{children}</dd>
    </div>
  );
}

function List({
  table,
  codes,
}: {
  table: Readonly<Record<string, string>>;
  codes: readonly string[];
}) {
  return <>{codes.map((code) => labelFor(table, code)).join(", ")}</>;
}

/** The type's own details, as label rows. */
function TypeDetails({ place }: { place: Place }) {
  const { water, food, forage, bathroom } = place.resource;
  const rows: ReactNode[] = [];
  if (water?.dispenserType) {
    rows.push(
      <Row key="dispenser" term="Kind of tap">
        <List table={waterDispenserLabels} codes={water.dispenserType} />
      </Row>,
    );
  }
  if (water?.tags) {
    rows.push(
      <Row key="water-tags" term="Features">
        <List table={waterTagLabels} codes={water.tags} />
      </Row>,
    );
  }
  if (food?.foodType) {
    rows.push(
      <Row key="food-type" term="Food">
        <List table={foodTypeLabels} codes={food.foodType} />
      </Row>,
    );
  }
  if (food?.distributionType) {
    rows.push(
      <Row key="distribution" term="How to get it">
        <List table={foodDistributionLabels} codes={food.distributionType} />
      </Row>,
    );
  }
  if (food?.organizationName || food?.organizationType) {
    rows.push(
      <Row key="organization" term="Run by">
        {food.organizationUrl && food.organizationName ? (
          <a
            className="underline"
            href={food.organizationUrl}
            rel="noreferrer noopener"
            target="_blank"
          >
            {food.organizationName}
          </a>
        ) : (
          food.organizationName
        )}
        {food.organizationType && (
          <span className="text-muted-foreground">
            {food.organizationName ? " · " : ""}
            {labelFor(foodOrganizationLabels, food.organizationType)}
          </span>
        )}
      </Row>,
    );
  }
  if (food?.tags) {
    rows.push(
      <Row key="food-tags" term="Notes">
        <List table={{}} codes={food.tags} />
      </Row>,
    );
  }
  if (forage?.forageType) {
    rows.push(
      <Row key="forage-type" term="What grows here">
        <List table={forageTypeLabels} codes={forage.forageType} />
      </Row>,
    );
  }
  if (forage?.tags) {
    rows.push(
      <Row key="forage-tags" term="Notes">
        <List table={{}} codes={forage.tags} />
      </Row>,
    );
  }
  if (bathroom?.tags) {
    rows.push(
      <Row key="bathroom-tags" term="Features">
        <List table={bathroomTagLabels} codes={bathroom.tags} />
      </Row>,
    );
  }
  return <>{rows}</>;
}

export function DetailsPanel({ place, providers, onClose, onSuggestEdit, children }: Props) {
  const heading = useRef<HTMLHeadingElement>(null);
  const { resource } = place;
  const name = displayName(resource);
  const address = formatAddress(resource);
  const hours = resource.hours ? formatHours(resource.hours) : [];
  const providerNames = (resource.providers ?? []).map((slug) => providers.get(slug)?.name ?? slug);

  // Move focus to the panel when it opens, so keyboard and screen reader users land on it.
  // The page gives each place its own panel (a `key`), so this runs once per place.
  useEffect(() => {
    heading.current?.focus();
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <aside
      aria-labelledby="place-heading"
      className={cn(
        "absolute inset-x-0 bottom-0 z-10 max-h-[60dvh] overflow-y-auto rounded-t-2xl border-t border-border bg-background shadow-2xl",
        "sm:inset-x-auto sm:top-3 sm:right-14 sm:bottom-auto sm:max-h-[calc(100dvh-1.5rem)] sm:w-96 sm:rounded-2xl sm:border",
      )}
    >
      <div className="sticky top-0 flex items-start gap-3 border-b border-border bg-background px-4 pt-4 pb-3">
        <TypeMarker type={resource.resourceType} className="mt-0.5" />
        <div className="min-w-0 flex-1">
          <h2
            id="place-heading"
            ref={heading}
            tabIndex={-1}
            className="text-lg leading-snug font-semibold"
          >
            {name}
          </h2>
          <p className="text-sm text-muted-foreground">
            {placeNouns[resource.resourceType]} ·{" "}
            <span className={cn(resource.status !== "OPERATIONAL" && "font-semibold text-red-800")}>
              {statusLabels[resource.status]}
            </span>
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="-m-1 flex size-11 shrink-0 items-center justify-center rounded-full text-2xl leading-none hover:bg-muted"
          aria-label="Close details"
        >
          <span aria-hidden="true">×</span>
        </button>
      </div>
      <dl className="px-4 py-2">
        {address && <Row term="Address">{address}</Row>}
        {resource.description && (
          <Row term="About">
            <p className="whitespace-pre-line">{resource.description}</p>
          </Row>
        )}
        {resource.guidelines && (
          <Row term="Guidelines">
            <p className="whitespace-pre-line">{resource.guidelines}</p>
          </Row>
        )}
        {hours.length > 0 && (
          <Row term="Hours">
            <ul>
              {hours.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </Row>
        )}
        <Row term="Who can use it">{entryTypeLabels[resource.entryType]}</Row>
        <TypeDetails place={place} />
        {providerNames.length > 0 && <Row term="Listed by">{providerNames.join(", ")}</Row>}
        <Row term="Checked">{resource.verification.verified ? "Yes" : "Not yet"}</Row>
        <Row term="Record">
          <code className="text-sm">{place.path}</code>
        </Row>
      </dl>
      {children}
      {onSuggestEdit && (
        <div className="border-t border-border px-4 py-3">
          <button
            type="button"
            onClick={onSuggestEdit}
            className="min-h-11 rounded-md border border-border px-4 hover:bg-muted"
          >
            Suggest an edit
          </button>
        </div>
      )}
    </aside>
  );
}
