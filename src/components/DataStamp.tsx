interface Props {
  /** "sample data", or the data repository's name; empty when not known. */
  source: string;
  branch: string | null;
  commit: string;
}

/** Names the data this page shows: its branch and commit. Every branch of the app can show its own. */
export function DataStamp({ source, branch, commit }: Props) {
  return (
    <p className="pointer-events-auto rounded bg-background/90 px-2 py-0.5 font-mono text-xs text-muted-foreground shadow">
      <span className="sr-only">Data: </span>
      {source && <span>{source} · </span>}
      {branch ?? "detached"} @ <span title={commit}>{commit.slice(0, 7)}</span>
    </p>
  );
}
