// The review screens: the open suggestions, and one suggestion with its
// before and after, the accept check, and Accept and Reject.
// See specs/screens/review.md. Loaded only by the dev and app servers' build.

import { type FormEvent, type ReactNode, useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { type SubmissionDetail, type SubmissionsBody } from "gitsheets-api/client";
import { AccountControl } from "@/components/Account.tsx";
import { PinMap } from "@/components/PinMap.tsx";
import { type Resource } from "@/lib/contracts.gen.ts";
import { loginHref, useSignIn } from "@/lib/account.ts";
import { fieldLabel } from "@/lib/labels.ts";
import {
  ACCEPT_THIS_BY_PULL_REQUEST,
  ACCEPT_THIS_IN_REPOSITORY,
  REVIEW_NEEDS_LOCAL,
  acceptingNote,
  fieldRows,
  pointOf,
} from "@/lib/review.ts";
import { issueKey } from "@/lib/suggestion.ts";
import {
  GitsheetsApiError,
  NO_SERVER_SYNC,
  type ServerSync,
  type SignInState,
  acceptSubmission,
  listSubmissions,
  loadSubmission,
  rejectSubmission,
  serverSync,
} from "@/lib/writes.ts";
import { cn } from "@/lib/utils.ts";

/** Whether the server syncs, and opens pull requests; neither until `/syncz` says so. One read per screen. */
function useServerSync(): ServerSync {
  const [mode, setMode] = useState<ServerSync>(NO_SERVER_SYNC);
  useEffect(() => {
    const controller = new AbortController();
    void serverSync(controller.signal).then((answer) => {
      if (!controller.signal.aborted) {
        setMode(answer);
      }
    });
    return () => controller.abort();
  }, []);
  return mode;
}

/** A pull request's address, when it is one the page may link to. */
function pullRequestUrl(link: { url: string } | null | undefined): string | null {
  return link && link.url.startsWith("https://") ? link.url : null;
}

/** With sign-in on, said to a signed-out person instead of the list (specs/screens/review.md § Signing in). */
export const SIGN_IN_SENTENCE =
  "Only people with access to the data repository can see the suggestions waiting for review.";

const PROVIDER_NAMES: Record<string, string> = { github: "GitHub" };

/**
 * With sign-in on and the list refused for want of it: the sentence and a
 * Sign in button. Who is signed in, and signing out, are the header's
 * (specs/screens/review.md § Signing in, specs/screens/account.md).
 */
function SignInPrompt({ me, returnTo }: { me: SignInState; returnTo: string }) {
  return (
    <div className="mt-3 space-y-3" data-sign-in="signed-out">
      <p>{SIGN_IN_SENTENCE}</p>
      <div className="flex flex-wrap gap-3">
        {me.providers.map((provider) => (
          <a
            key={provider.id}
            href={loginHref(provider.loginPath, returnTo)}
            className="inline-flex min-h-11 items-center rounded-md bg-slate-800 px-4 font-semibold text-white hover:bg-slate-700"
          >
            Sign in with {PROVIDER_NAMES[provider.id] ?? provider.id}
          </a>
        ))}
      </div>
    </div>
  );
}

type Load<T> =
  | { status: "loading" }
  | { status: "error"; message: string; httpStatus: number | null }
  | { status: "ready"; value: T };

/** Loads once, and again on `retry`, as the map page loads its data. */
function useLoad<T>(load: (signal: AbortSignal) => Promise<T>): [Load<T>, () => void] {
  const [state, setState] = useState<Load<T>>({ status: "loading" });
  const run = useCallback(() => {
    const controller = new AbortController();
    load(controller.signal).then(
      (value) => setState({ status: "ready", value }),
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setState({
            status: "error",
            message: problemText(error),
            httpStatus: error instanceof GitsheetsApiError ? error.status : null,
          });
        }
      },
    );
    return controller;
  }, [load]);
  useEffect(() => {
    const controller = run();
    return () => controller.abort();
  }, [run]);
  const retry = useCallback(() => {
    setState({ status: "loading" });
    run();
  }, [run]);
  return [state, retry];
}

function problemText(error: unknown): string {
  if (error instanceof GitsheetsApiError) {
    if (error.code === "submission_not_found") {
      return "There is no open suggestion with this number. It may have been rejected.";
    }
    if (error.status < 500 && error.code !== "http_error") {
      return error.problem.detail || error.message;
    }
  }
  return "The suggestions could not be loaded. Check your connection and try again.";
}

function when(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? iso
    : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function Shell({ title, back, children }: { title: string; back: ReactNode; children: ReactNode }) {
  return (
    <main className="mx-auto min-h-dvh max-w-3xl px-4 py-4 sm:py-8">
      <header className="mb-3 flex min-h-11 flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <nav className="text-sm">{back}</nav>
        <AccountControl className="ml-auto" />
      </header>
      <h1 className="text-2xl font-semibold" tabIndex={-1}>
        {title}
      </h1>
      {children}
    </main>
  );
}

function Failure({ message, retry }: { message: string; retry: () => void }) {
  return (
    <div role="alert" className="mt-4 rounded-lg border border-red-300 p-4">
      <p>{message}</p>
      <button
        type="button"
        onClick={retry}
        className="mt-3 min-h-11 rounded-md bg-slate-800 px-4 text-white hover:bg-slate-700"
      >
        Try again
      </button>
    </div>
  );
}

/** The prompt's sign-in state when the load was refused for want of a sign-in, with sign-in on; else `null`. */
function needsSignIn(state: Load<unknown>, me: SignInState | null): SignInState | null {
  return me !== null && !me.signedIn && state.status === "error" && state.httpStatus === 401
    ? me
    : null;
}

export function ReviewListPage() {
  const [state, retry] = useLoad<SubmissionsBody>(listSubmissions);
  const mode = useServerSync();
  const me = useSignIn();
  const prompt = needsSignIn(state, me);
  return (
    <Shell
      title="Suggestions to review"
      back={
        <Link className="inline-flex min-h-11 items-center underline" to="/">
          Back to the map
        </Link>
      }
    >
      {prompt && <SignInPrompt me={prompt} returnTo="/review" />}
      {!prompt && (
        <p className="mt-1 text-sm text-muted-foreground" data-review-note>
          {acceptingNote(me !== null, mode)}
        </p>
      )}
      {state.status === "loading" && (
        <p role="status" className="mt-4">
          Loading suggestions…
        </p>
      )}
      {state.status === "error" && !prompt && <Failure message={state.message} retry={retry} />}
      {state.status === "ready" &&
        (state.value.submissions.length === 0 ? (
          <p className="mt-4" data-review-empty>
            Nothing to review.
          </p>
        ) : (
          <ul
            className="mt-4 divide-y divide-border rounded-lg border border-border"
            data-review-list
          >
            {state.value.submissions.map((submission) => {
              const pullRequest = mode.pullRequests ? pullRequestUrl(submission.pullRequest) : null;
              return (
                <li key={submission.id} className="flex flex-wrap items-stretch">
                  <Link
                    to={`/review/${submission.id}`}
                    className="flex min-h-11 min-w-0 flex-1 flex-col px-4 py-3 break-words hover:bg-muted"
                    data-submission-id={submission.id}
                  >
                    <span className="font-medium">{submission.subject}</span>
                    <span className="text-sm text-muted-foreground">
                      Sent {when(submission.created)} · number {submission.id}
                    </span>
                  </Link>
                  {pullRequest && submission.pullRequest && (
                    // Beside the row's link, never inside it: a link in a link is not valid HTML.
                    <a
                      href={pullRequest}
                      rel="noreferrer"
                      className="flex min-h-11 items-center px-4 text-sm underline hover:bg-muted"
                      data-review-row-pull-request={submission.id}
                    >
                      Pull request #{submission.pullRequest.number}
                    </a>
                  )}
                </li>
              );
            })}
          </ul>
        ))}
    </Shell>
  );
}

type Decided = { status: "accepted"; path: string | null } | { status: "rejected" };

/** A submission of places: the review screen reads only the members it shows, so new ones do no harm. */
type Detail = SubmissionDetail<Resource>;

function ChangeTable({ change }: { change: Detail["changes"][number] }) {
  const rows = fieldRows(change.before, change.after);
  const isNew = change.before === null;
  return (
    <section className="mt-4" aria-label={`Record ${change.path}`}>
      <h2 className="text-lg font-semibold">
        {change.status === "added"
          ? "A new place"
          : change.status === "deleted"
            ? "Removes a place"
            : "A change to a place"}{" "}
        <code className="text-base font-normal">{change.path}</code>
      </h2>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full border-collapse text-left text-sm" data-review-fields>
          <thead>
            <tr className="border-b border-border">
              <th scope="col" className="py-2 pr-3 font-medium">
                Field
              </th>
              {!isNew && (
                <th scope="col" className="py-2 pr-3 font-medium">
                  Before
                </th>
              )}
              <th scope="col" className="py-2 font-medium">
                {isNew ? "Value" : "After"}
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr
                key={row.key}
                data-field={row.key}
                className={cn(
                  "border-b border-border align-top",
                  row.automatic && "text-muted-foreground",
                )}
              >
                <th scope="row" className="py-2 pr-3 font-normal">
                  {row.label}
                </th>
                {!isNew && (
                  <td className="py-2 pr-3 wrap-anywhere">{row.before ?? <em>none</em>}</td>
                )}
                <td className="py-2 wrap-anywhere">{row.after ?? <em>none</em>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <PinMap
        before={pointOf(change.before)}
        after={pointOf(change.after) ?? pointOf(change.before)}
      />
    </section>
  );
}

function CheckSummary({ check }: { check: Detail["check"] }) {
  if (check === null) {
    return null;
  }
  if (check.ok) {
    return (
      <p className="mt-4 rounded-md border border-green-700 bg-green-50 p-3" data-review-check="ok">
        Ready to accept: no conflicts, and the record passes the data&apos;s rules.
      </p>
    );
  }
  return (
    <div
      className="mt-4 rounded-md border border-amber-600 bg-amber-50 p-3"
      data-review-check="blocked"
    >
      <p className="font-semibold">Not ready to accept.</p>
      <ul className="mt-1 list-disc pl-5 text-sm">
        {check.conflicts.map((conflict) => (
          <li key={`${conflict.path}:${conflict.field ?? ""}`}>
            {conflict.field ? fieldLabel(conflict.field) : conflict.path}: another change to this
            field was accepted since this suggestion was made. Reject it, and suggest it again if it
            is still needed.
          </li>
        ))}
        {check.issues.map((issue, index) => {
          const key = issueKey(issue);
          return (
            // oxlint-disable-next-line react/no-array-index-key -- issues have no id
            <li key={index}>
              {key === "" ? "The record" : fieldLabel(key)}: {issue.message}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function decisionFailure(error: unknown, mode: ServerSync): string {
  if (error instanceof GitsheetsApiError) {
    switch (error.code) {
      case "not_authorized":
        return mode.pullRequests
          ? `${REVIEW_NEEDS_LOCAL} ${ACCEPT_THIS_BY_PULL_REQUEST}`
          : mode.sync
            ? `${REVIEW_NEEDS_LOCAL} ${ACCEPT_THIS_IN_REPOSITORY}`
            : REVIEW_NEEDS_LOCAL;
      case "merge_conflict":
        return "Another change to the same fields was accepted since this suggestion was made, so it cannot be accepted. Reject it.";
      case "validation_failed":
      case "reference_unresolved":
        return `The data's rules refuse this suggestion now: ${error.problem.detail}`;
      case "submission_not_open":
        return "This suggestion was already accepted.";
      case "submission_not_found":
        return "This suggestion is gone: someone rejected it.";
      default:
        break;
    }
  }
  return "That did not work. Check your connection and try again.";
}

export function ReviewDetailPage() {
  const { id = "" } = useParams();
  const load = useCallback((signal: AbortSignal) => loadSubmission(id, signal), [id]);
  const [state, retry] = useLoad<Detail>(load);
  const [message, setMessage] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  /** The last refusal was a 403: with pull requests on, the pull request is where to go. */
  const [refused, setRefused] = useState(false);
  const [decided, setDecided] = useState<Decided | null>(null);
  const mode = useServerSync();
  const me = useSignIn();

  async function decide(event: FormEvent, action: "accept" | "reject") {
    event.preventDefault();
    if (busy || state.status !== "ready") {
      return;
    }
    if (action === "reject" && !window.confirm("Reject this suggestion? It will be deleted.")) {
      return;
    }
    setBusy(true);
    setFailure(null);
    setRefused(false);
    try {
      if (action === "accept") {
        await acceptSubmission(id, message);
        setDecided({ status: "accepted", path: state.value.changes[0]?.path ?? null });
      } else {
        await rejectSubmission(id, reason);
        setDecided({ status: "rejected" });
      }
    } catch (error) {
      setFailure(decisionFailure(error, mode));
      const notAuthorized = error instanceof GitsheetsApiError && error.code === "not_authorized";
      setRefused(notAuthorized);
      if (!notAuthorized) {
        retry();
      }
    } finally {
      setBusy(false);
    }
  }

  const back = (
    <Link className="inline-flex min-h-11 items-center underline" to="/review">
      All suggestions
    </Link>
  );

  if (decided) {
    return (
      <Shell title={decided.status === "accepted" ? "Accepted." : "Rejected."} back={back}>
        <div role="status" className="mt-3 space-y-2" data-review-decided={decided.status}>
          {decided.status === "accepted" && decided.path && (
            <p>
              <Link
                className="inline-flex min-h-11 items-center underline"
                to={`/?place=${encodeURIComponent(decided.path).replaceAll("%2F", "/")}`}
              >
                See it on the map
              </Link>
            </p>
          )}
          <p>
            <Link className="inline-flex min-h-11 items-center underline" to="/review">
              Back to the suggestions
            </Link>
          </p>
        </div>
      </Shell>
    );
  }

  if (state.status !== "ready") {
    const prompt = needsSignIn(state, me);
    return (
      <Shell title="Suggestion" back={back}>
        {prompt && <SignInPrompt me={prompt} returnTo={`/review/${id}`} />}
        {state.status === "loading" ? (
          <p role="status" className="mt-4">
            Loading the suggestion…
          </p>
        ) : (
          !prompt && <Failure message={state.message} retry={retry} />
        )}
      </Shell>
    );
  }

  const detail = state.value;
  const pullRequest = pullRequestUrl(detail.pullRequest);
  return (
    <Shell title={detail.subject} back={back}>
      <p className="mt-1 text-sm text-muted-foreground">
        Sent {when(detail.created)} · number <code>{detail.id}</code>
        {mode.sync && (
          <>
            {" "}
            · branch <code data-review-branch>{detail.ref.replace(/^refs\/heads\//u, "")}</code>
          </>
        )}
        {pullRequest && detail.pullRequest && (
          <>
            {" "}
            ·{" "}
            <a href={pullRequest} className="underline" rel="noreferrer" data-review-pull-request>
              pull request #{detail.pullRequest.number}
            </a>
          </>
        )}
      </p>
      {detail.changes.map((change) => (
        <ChangeTable key={`${change.sheet}/${change.path}`} change={change} />
      ))}
      <CheckSummary check={detail.check} />

      {failure && (
        <p
          role="alert"
          className="mt-4 rounded-md border border-red-300 bg-red-50 p-3 text-red-900"
          data-review-failure
        >
          {failure}
          {refused && mode.pullRequests && pullRequest && detail.pullRequest && (
            <>
              {" "}
              <a
                href={pullRequest}
                rel="noreferrer"
                className="underline"
                data-review-failure-pull-request
              >
                Open pull request #{detail.pullRequest.number} on GitHub
              </a>
            </>
          )}
        </p>
      )}

      <p className="mt-4 text-sm text-muted-foreground" data-review-note>
        {acceptingNote(me !== null, mode)}
      </p>
      <div className="mt-2 grid gap-4 sm:grid-cols-2">
        <form onSubmit={(event) => decide(event, "accept")} className="space-y-2">
          <label htmlFor="accept-message" className="block font-medium">
            Message for the record{" "}
            <span className="font-normal text-muted-foreground">(optional)</span>
          </label>
          <textarea
            id="accept-message"
            rows={2}
            className="block w-full rounded-md border border-border px-3 py-2"
            value={message}
            onChange={(event) => setMessage(event.target.value)}
          />
          <button
            type="submit"
            disabled={busy || detail.check?.ok !== true}
            className="min-h-11 w-full rounded-md bg-green-800 px-4 font-semibold text-white hover:bg-green-700 disabled:opacity-60"
          >
            Accept
          </button>
        </form>
        <form onSubmit={(event) => decide(event, "reject")} className="space-y-2">
          <label htmlFor="reject-reason" className="block font-medium">
            Reason <span className="font-normal text-muted-foreground">(optional, not kept)</span>
          </label>
          <textarea
            id="reject-reason"
            rows={2}
            className="block w-full rounded-md border border-border px-3 py-2"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
          <button
            type="submit"
            disabled={busy}
            className="min-h-11 w-full rounded-md border border-red-800 px-4 font-semibold text-red-800 hover:bg-red-50 disabled:opacity-60"
          >
            Reject
          </button>
        </form>
      </div>
    </Shell>
  );
}
