// Suggestions waiting, in a place's panel and in a suggested new place's own
// panel (specs/screens/pending.md): each suggestion's diff, read from the
// data API's detail when the panel opens, with links to the suggestion page
// and its pull request. No accept or reject here. Loaded only by the app
// server's build, and only for those who may see the waiting list.

import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { type SubmissionDetail } from "gitsheets-api/client";
import { type Resource } from "@/lib/contracts.gen.ts";
import { displayName, placeNouns } from "@/lib/labels.ts";
import { type PendingSubmission, type SuggestedPlace, diffRows } from "@/lib/pending.ts";
import { loadSubmission } from "@/lib/writes.ts";
import { TypeMarker } from "./TypeMarker.tsx";

type Detail = SubmissionDetail<Resource>;
type Loaded = { status: "loading" } | { status: "ready"; detail: Detail } | { status: "error" };

function when(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? iso
    : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/** Each suggestion's detail, read once when the panel opens: one call per suggestion. */
function useDetails(ids: readonly string[]): Record<string, Loaded> {
  const [loaded, setLoaded] = useState<Record<string, Loaded>>({});
  const key = ids.join(",");
  useEffect(() => {
    const controller = new AbortController();
    const list = key === "" ? [] : key.split(",");
    for (const id of list) {
      loadSubmission(id, controller.signal).then(
        (detail) => setLoaded((now) => ({ ...now, [id]: { status: "ready", detail } })),
        () => {
          if (!controller.signal.aborted) {
            setLoaded((now) => ({ ...now, [id]: { status: "error" } }));
          }
        },
      );
    }
    return () => controller.abort();
  }, [key]);
  return loaded;
}

function Links({ submission }: { submission: PendingSubmission }) {
  const pr = submission.pullRequest;
  return (
    <p className="mt-1 flex flex-wrap gap-x-4">
      <Link
        to={`/review/${submission.id}`}
        className="inline-flex min-h-11 items-center underline"
        data-pending-review-link
      >
        See the whole suggestion
      </Link>
      {pr && pr.url.startsWith("https://") && (
        <a
          href={pr.url}
          rel="noreferrer"
          className="inline-flex min-h-11 items-center underline"
          data-pending-pull-request
        >
          Pull request #{pr.number}
        </a>
      )}
    </p>
  );
}

/** One suggestion: when it was sent, its diff on this record, a conflict mark, and its links. */
function Suggestion({
  submission,
  path,
  loaded,
}: {
  submission: PendingSubmission;
  path: string;
  loaded: Loaded | undefined;
}) {
  const detail = loaded?.status === "ready" ? loaded.detail : null;
  const change = detail?.changes.find((c) => c.sheet === "resources" && c.path === path);
  const diff = change ? diffRows(change.before, change.after) : null;
  const isNew = change?.before === null;
  const conflicts = (detail?.check?.conflicts.length ?? 0) > 0;
  return (
    <li className="py-3" data-pending-suggestion={submission.id}>
      <p className="text-sm text-muted-foreground">Sent {when(submission.created)}</p>
      {conflicts && (
        <p className="mt-1 text-sm font-semibold text-amber-900" data-pending-conflict>
          <span aria-hidden="true">⚠ </span>Conflicts with a change accepted since it was sent
        </p>
      )}
      {(!loaded || loaded.status === "loading") && (
        <p role="status" className="mt-1 text-sm">
          Loading the suggestions…
        </p>
      )}
      {loaded?.status === "error" && (
        <p className="mt-1 text-sm">This suggestion could not be loaded.</p>
      )}
      {diff && (
        <dl className="mt-1 space-y-2" data-pending-diff>
          {diff.rows.map((row) => (
            <div key={row.key} data-field={row.key}>
              <dt className="text-sm font-medium">{row.label}</dt>
              {isNew ? (
                <dd className="wrap-anywhere">
                  <span className="sr-only">New: </span>
                  {row.after ?? <em>none</em>}
                </dd>
              ) : (
                <>
                  <dd className="text-sm wrap-anywhere text-muted-foreground" data-before>
                    <span className="font-medium">Before:</span> {row.before ?? <em>none</em>}
                  </dd>
                  <dd className="wrap-anywhere" data-after>
                    <span className="text-sm font-medium">After:</span> {row.after ?? <em>none</em>}
                  </dd>
                </>
              )}
            </div>
          ))}
          {diff.rows.length === 0 && !diff.hidden && (
            <div>
              <dd className="text-sm">No field a visitor sees changes.</dd>
            </div>
          )}
        </dl>
      )}
      {diff?.hidden && (
        <p className="mt-1 text-sm text-muted-foreground">It also changes fields not shown here.</p>
      )}
      <Links submission={submission} />
    </li>
  );
}

/** A place's suggestions waiting, oldest first, under its details. */
export function PendingSection({
  path,
  submissions,
}: {
  path: string;
  submissions: readonly PendingSubmission[];
}) {
  const loaded = useDetails(submissions.map((sub) => sub.id));
  return (
    <section
      aria-labelledby="pending-heading"
      className="border-t border-border px-4 py-3"
      data-pending-section
    >
      <h3 id="pending-heading" className="font-semibold">
        Suggestions waiting ({submissions.length})
      </h3>
      <ul className="divide-y divide-border">
        {submissions.map((sub) => (
          <Suggestion key={sub.id} submission={sub} path={path} loaded={loaded[sub.id]} />
        ))}
      </ul>
    </section>
  );
}

/** A suggested new place's own panel: its suggested fields, all new, and the same links. */
export function SuggestedPlacePanel({
  place,
  onClose,
}: {
  place: SuggestedPlace;
  onClose: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const loaded = useDetails([place.submission.id]);
  const entry = loaded[place.submission.id];
  const after =
    entry?.status === "ready"
      ? (entry.detail.changes.find((c) => c.path === place.path)?.after ?? null)
      : null;
  const noun = placeNouns[place.resourceType];
  const name = after ? displayName(after) : null;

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
      aria-labelledby="suggested-heading"
      className="absolute inset-x-0 bottom-0 z-10 max-h-[60dvh] overflow-y-auto rounded-t-2xl border-t border-border bg-background shadow-2xl sm:inset-x-auto sm:top-3 sm:right-14 sm:bottom-auto sm:max-h-[calc(100dvh-1.5rem)] sm:w-96 sm:rounded-2xl sm:border"
      data-suggested-panel={place.path}
    >
      <div className="sticky top-0 flex items-start gap-3 border-b border-border bg-background px-4 pt-4 pb-3">
        <TypeMarker type={place.resourceType} className="mt-0.5" />
        <div className="min-w-0 flex-1">
          <h2
            id="suggested-heading"
            ref={heading}
            tabIndex={-1}
            className="text-lg leading-snug font-semibold wrap-anywhere"
          >
            {after?.name ?? name ?? `Suggested ${noun.toLowerCase()}`}
          </h2>
          <p className="text-sm text-muted-foreground">
            Suggested new {noun.toLowerCase()} · not on the map yet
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
      <PendingSectionFor place={place} loaded={entry} />
    </aside>
  );
}

function PendingSectionFor({
  place,
  loaded,
}: {
  place: SuggestedPlace;
  loaded: Loaded | undefined;
}) {
  return (
    <section className="px-4 py-1" data-pending-section>
      <ul>
        <Suggestion submission={place.submission} path={place.path} loaded={loaded} />
      </ul>
    </section>
  );
}

/** The Pending suggestions filter, in the map's filters (specs/screens/pending.md § The filter). */
export function PendingFilter({
  on,
  count,
  unreadable,
  capped,
  shown,
  onToggle,
}: {
  on: boolean;
  /** Suggestions that change places. */
  count: number;
  /** Suggestions whose changes could not be read: counted, drawn nowhere. */
  unreadable: number;
  capped: boolean;
  /** With the filter on: how many places (and suggested new places) the other filters let through. */
  shown: number;
  onToggle: (on: boolean) => void;
}) {
  return (
    <div className="mt-1 border-t border-border pt-1" data-pending-filter>
      <label className="flex min-h-11 cursor-pointer items-center gap-2 rounded-md px-2 hover:bg-muted">
        <input
          type="checkbox"
          className="size-4 accent-slate-700"
          checked={on}
          onChange={(event) => onToggle(event.target.checked)}
        />
        <span className="flex-1 text-sm">Pending suggestions</span>
        <span className="text-sm tabular-nums" data-pending-count>
          {capped ? `${count.toLocaleString()}+` : count.toLocaleString()}
        </span>
      </label>
      <p className="px-2 text-xs text-muted-foreground">
        Places with a ring have suggestions waiting.
        {capped && ` Showing the first ${count.toLocaleString()}.`}
      </p>
      {unreadable > 0 && (
        <p className="px-2 text-xs text-muted-foreground" data-pending-unreadable>
          {unreadable === 1
            ? "1 suggestion could not be read"
            : `${unreadable.toLocaleString()} suggestions could not be read`}
          ; see{" "}
          <Link to="/review" className="underline">
            the review list
          </Link>
        </p>
      )}
      {on && shown === 0 && (
        <p role="status" className="px-2 pt-1 text-sm font-medium" data-pending-empty>
          {count === 0 ? "No suggestions waiting" : "No suggestions waiting among the places shown"}
        </p>
      )}
    </div>
  );
}
