// What the static site shows where the dev server and the app server take
// suggestions: GitHub Pages serves files only, so it cannot take any.
// See specs/behaviors/suggestions.md § The static site.

export const STATIC_NOTE = "Suggestions are not available on this static preview.";

export function StaticNote({ onClose }: { onClose?: () => void }) {
  return (
    <div
      role="status"
      data-static-note
      className="rounded-lg border border-border bg-background p-4 shadow-lg"
    >
      <p className="font-semibold">{STATIC_NOTE}</p>
      <p className="mt-1 text-sm text-muted-foreground">
        This copy of the map is a set of plain files with no server behind it, so it cannot save
        anything. Suggesting and reviewing places work when the app runs with its server.
      </p>
      {onClose && (
        <button
          type="button"
          onClick={onClose}
          className="mt-3 min-h-11 rounded-md border border-border px-4 hover:bg-muted"
        >
          Close
        </button>
      )}
    </div>
  );
}
