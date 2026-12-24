// Who may do what through the data API, for every server that mounts it: the
// dev server, `vite preview` and the app server. One rule, in one place:
//
//   read, submit              anyone (anonymous); submit also passes the spam checks
//   accept, reject, write     only a request from this computer
//
// With sign-in on (the app server, PHLASK_AUTH_PROVIDERS; `makeAuthorize`
// with a gate), reading the waiting list (the submissions routes, and a read
// by `ref` at anything the bound branch has not reached, such as a
// submission's branch or its head commit: server/submission-refs.ts) also
// needs a request from this computer, or a signed-in person whose role on
// the data repository meets the setting: specs/behaviors/sign-in.md § Who
// may see the waiting list. The rule reads the role only, never a provider's
// token. With no gate (the default, the dev server, `vite preview`) it is
// v0.3.0's rule exactly.
//
// Accepting and rejecting need no account. "From this computer" is the data API's own local
// check (`isLocalRequest`, what its `localAuthorize` uses), three checks
// together: the connection comes from a loopback address, the Host header is
// a loopback name, and an Origin header, when there is one, is that same host
// and port. The last two stop a web page the maintainer has open from acting
// through their browser (DNS rebinding, cross-site posts); the first stops
// anyone else on the network. Behind a proxy on the same machine every
// connection is loopback, so only the Host check would refuse: such a
// deployment needs its own rule. See specs/behaviors/suggestions.md § Who
// may do what.
//
// `beforeWrite` adds what `authorize` cannot see, since it runs before the
// body is read: a suggestion changes only the resources sheet.

import { type IncomingMessage } from "node:http";
import { type FastifyRequest } from "fastify";
import {
  type Action,
  type Actor,
  type Authorize,
  type AuthorizeTarget,
  type BeforeWrite,
  type RequestFacts as LocalFacts,
  isLocalRequest,
} from "gitsheets-api";
import { FORM_AGE_HEADER, FORM_TRAP_HEADER, MIN_FILL_MS } from "../src/lib/spam.ts";
import { type Access, type Role, meetsRole } from "./sign-in.ts";
import { type RefRule, namesSubmissionBranch } from "./submission-refs.ts";

/** What the rule reads from a request: the data API's local facts, and the two spam headers. */
export interface RequestFacts extends LocalFacts {
  /** `X-Phlask-Form-Age`: milliseconds since the form opened. */
  formAge?: string;
  /** `X-Phlask-Form-Trap`: the hidden box's value. */
  trap?: string;
}

export type Decision =
  | { allow: true; actor: Actor }
  | { allow: false; status: 401 | 403; message: string };

/** What `authorize` asks the sign-in, when it is on. */
export interface ReviewGate {
  /** The least role that sees the waiting list. */
  readonly reviewRole: Role;
  access(request: IncomingMessage): Promise<Access>;
}

export const SIGN_IN_NEEDED = "Sign in to see the suggestions waiting for review.";
export const NO_REVIEW_ACCESS = "You need access to the data repository to review suggestions.";
export const ROLE_UNAVAILABLE =
  "Your access to the data repository could not be checked just now. Try again in a minute.";

export const ANONYMOUS: Actor = { kind: "anonymous" };
/** Who accepts and rejects: the person at this computer. Commits name them `local-maintainer`. */
export const LOCAL_MAINTAINER: Actor = { kind: "person", slug: "local-maintainer" };

export const NOT_LOCAL =
  "Reviewing needs a maintainer running the app on their own computer for now: " +
  "this server lets only someone on the computer it runs on accept or reject suggestions.";
export const LOOKS_AUTOMATED = "This suggestion was refused because it looks automated.";
export const NOT_FROM_FORM =
  "Suggestions are taken from the app's form only. Open the form and send it from there.";
export const ONLY_PLACES = "Suggestions can change places only.";
/** The one sheet a suggestion may change. */
export const SUGGESTION_SHEET = "resources";
export const TOO_QUICK =
  "This suggestion was sent too soon after the form opened. Wait a few seconds and send it again.";

/** The spam checks on a submission: the honeypot is empty and the form was open long enough. */
function checkSubmission(facts: RequestFacts): Decision {
  if (facts.trap !== undefined && facts.trap.trim() !== "") {
    return { allow: false, status: 403, message: LOOKS_AUTOMATED };
  }
  if (facts.formAge === undefined || !/^\d+$/u.test(facts.formAge.trim())) {
    return { allow: false, status: 403, message: NOT_FROM_FORM };
  }
  if (Number(facts.formAge) < MIN_FILL_MS) {
    return { allow: false, status: 403, message: TOO_QUICK };
  }
  return { allow: true, actor: ANONYMOUS };
}

/** A person's actor slug: `<provider>-<subject>`, in the characters the data API takes. */
export function personSlug(provider: string, subject: string): string {
  return `${provider}-${subject}`.replaceAll(/[^A-Za-z0-9._-]/gu, "_");
}

/** Who may read the waiting list with sign-in on, given what the sign-in knows. */
export function decideWaitingList(
  facts: RequestFacts,
  access: Access | null,
  reviewRole: Role,
): Decision {
  if (isLocalRequest(facts, "read")) {
    return { allow: true, actor: LOCAL_MAINTAINER };
  }
  if (access === null || access.kind === "signed-out") {
    return { allow: false, status: 401, message: SIGN_IN_NEEDED };
  }
  if (access.kind === "unavailable") {
    return { allow: false, status: 403, message: ROLE_UNAVAILABLE };
  }
  if (!meetsRole(access.role, reviewRole)) {
    return { allow: false, status: 403, message: NO_REVIEW_ACCESS };
  }
  return {
    allow: true,
    actor: { kind: "person", slug: personSlug(access.identity.provider, access.identity.subject) },
  };
}

/** The rule with sign-in off (v0.3.0's). Pure: everything it needs is in `facts`. */
export function decide(action: Action, facts: RequestFacts): Decision {
  switch (action) {
    case "read":
      return { allow: true, actor: ANONYMOUS };
    case "submit":
      return checkSubmission(facts);
    case "accept":
    case "reject":
    case "write":
      return isLocalRequest(facts, action)
        ? { allow: true, actor: LOCAL_MAINTAINER }
        : { allow: false, status: 403, message: NOT_LOCAL };
    default:
      return { allow: false, status: 403, message: `Unknown action ${String(action)}.` };
  }
}

function header(request: FastifyRequest, name: string): string | undefined {
  const value = request.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

export function factsOf(request: FastifyRequest): RequestFacts {
  return {
    remoteAddress: request.raw.socket?.remoteAddress,
    host: header(request, "host"),
    origin: header(request, "origin"),
    formAge: header(request, FORM_AGE_HEADER),
    trap: header(request, FORM_TRAP_HEADER),
  };
}

/**
 * Who may read the waiting list: with no gate (sign-in off) anyone, as the
 * rule's `read`; with one, `decideWaitingList`. The data API's list (with
 * `include=changes` too, the map's one request: specs/behaviors/pending.md §
 * Who sees it) and detail ask this.
 */
export async function waitingListDecision(
  facts: RequestFacts,
  raw: IncomingMessage,
  gate?: ReviewGate,
): Promise<Decision> {
  if (gate === undefined) {
    return decide("read", facts);
  }
  const access = isLocalRequest(facts, "read") ? null : await gate.access(raw);
  return decideWaitingList(facts, access, gate.reviewRole);
}

/** Whether a request is one of the waiting list's reads: by the route it matched, not its raw path. */
export function isWaitingListRead(request: FastifyRequest, action: Action): boolean {
  if (action !== "read" || request.is404) {
    return false;
  }
  const route = request.routeOptions?.url ?? "";
  return /\/v0\/submissions(?:\/|$)/u.test(route);
}

/**
 * Whether a read by `ref` shows the waiting list's content: a ref the rule
 * does not find public. With no rule, a submission's branch by name.
 */
export async function isSubmissionRefRead(
  action: Action,
  target: AuthorizeTarget | undefined,
  refs?: RefRule,
): Promise<boolean> {
  const ref = target?.ref;
  if (action !== "read" || ref === undefined) {
    return false;
  }
  return refs === undefined ? namesSubmissionBranch(ref) : !(await refs.isPublic(ref));
}

/**
 * The data API's `authorize`: the rule above, refusing with its status and
 * message. With a gate (sign-in on), the waiting list's reads ask it: the
 * submissions routes, and reads by a ref `refs` does not find public.
 */
export function makeAuthorize(gate?: ReviewGate, refs?: RefRule): Authorize {
  return async (request, action, target) => {
    const facts = factsOf(request);
    let decision: Decision;
    if (
      gate !== undefined &&
      (isWaitingListRead(request, action) || (await isSubmissionRefRead(action, target, refs)))
    ) {
      decision = await waitingListDecision(facts, request.raw, gate);
    } else {
      decision = decide(action, facts);
    }
    if (decision.allow) {
      return decision.actor;
    }
    throw Object.assign(new Error(decision.message), { status: decision.status });
  };
}

/** The rule with sign-in off: the dev server's, `vite preview`'s, and the app server's by default. */
export const authorize: Authorize = makeAuthorize();

/** The data API's `beforeWrite`: a suggestion (a `submit`) changes the resources sheet only. */
export const beforeWrite: BeforeWrite = (_request, { action, changes }) => {
  if (action === "submit" && changes.some((change) => change.sheet !== SUGGESTION_SHEET)) {
    throw Object.assign(new Error(ONLY_PLACES), { status: 403 });
  }
};
