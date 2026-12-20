// Who may do what through the data API, for every server that mounts it: the
// dev server, `vite preview` and the app server. One rule, in one place:
//
//   read, submit              anyone (anonymous); submit also passes the spam checks
//   accept, reject, write     only a request from this computer
//
// There are no accounts. "From this computer" is three checks together: the
// connection comes from a loopback address, the Host header is a loopback
// name, and an Origin header, when there is one, is that same host and port.
// The last two stop a web page the maintainer has open from acting through
// their browser (DNS rebinding, cross-site posts); the first stops anyone
// else on the network. Behind a proxy on the same machine every connection
// is loopback, so only the Host check would refuse: such a deployment needs
// its own rule. See specs/behaviors/suggestions.md § Who may do what.

import { type FastifyRequest } from "fastify";
import { type Action, type Actor, type Authorize } from "gitsheets-api";
import { FORM_AGE_HEADER, FORM_TRAP_HEADER, MIN_FILL_MS } from "../src/lib/spam.ts";

/** What the rule reads from a request. */
export interface RequestFacts {
  /** The connection's peer address. */
  remoteAddress?: string;
  host?: string;
  origin?: string;
  /** `X-Phlask-Form-Age`: milliseconds since the form opened. */
  formAge?: string;
  /** `X-Phlask-Form-Trap`: the hidden box's value. */
  trap?: string;
}

export type Decision =
  | { allow: true; actor: Actor }
  | { allow: false; status: 403; message: string };

export const ANONYMOUS: Actor = { kind: "anonymous" };
/** Who accepts and rejects: the person at this computer. Commits name them `local-maintainer`. */
export const LOCAL_MAINTAINER: Actor = { kind: "person", slug: "local-maintainer" };

export const NOT_LOCAL =
  "Reviewing needs a maintainer running the app on their own computer for now: " +
  "this server lets only someone on the computer it runs on accept or reject suggestions.";
export const LOOKS_AUTOMATED = "This suggestion was refused because it looks automated.";
export const NOT_FROM_FORM =
  "Suggestions are taken from the app's form only. Open the form and send it from there.";
export const TOO_QUICK =
  "This suggestion was sent too soon after the form opened. Wait a few seconds and send it again.";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** `127.0.0.0/8`, `::1`, and IPv4 loopback mapped into IPv6. */
export function isLoopbackAddress(address: string | undefined): boolean {
  if (address === undefined) {
    return false;
  }
  const ipv4 = address.replace(/^::ffff:/iu, "");
  return address === "::1" || /^127(?:\.\d{1,3}){3}$/u.test(ipv4);
}

/** A Host header (or URL host) as a lower-case name and a port, or `null` when it does not parse. */
function splitHost(host: string): { name: string; port: string } | null {
  const match = /^(\[[0-9a-f:.]+\]|[^:[\]]+)(?::(\d+))?$/iu.exec(host.trim());
  return match ? { name: match[1].toLowerCase(), port: match[2] ?? "" } : null;
}

function sameOrigin(origin: string, host: { name: string; port: string }): boolean {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  const defaultPort = url.protocol === "https:" ? "443" : "80";
  return (
    url.hostname.toLowerCase() === host.name && (url.port || defaultPort) === (host.port || "80")
  );
}

/** Whether a request is from someone at this computer, by the three checks above. */
export function isLocal(facts: RequestFacts): boolean {
  if (!isLoopbackAddress(facts.remoteAddress)) {
    return false;
  }
  const host = facts.host === undefined ? null : splitHost(facts.host);
  if (!host || !LOOPBACK_HOSTS.has(host.name)) {
    return false;
  }
  return facts.origin === undefined || facts.origin === "" || sameOrigin(facts.origin, host);
}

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

/** The rule. Pure: everything it needs is in `facts`. */
export function decide(action: Action, facts: RequestFacts): Decision {
  switch (action) {
    case "read":
      return { allow: true, actor: ANONYMOUS };
    case "submit":
      return checkSubmission(facts);
    case "accept":
    case "reject":
    case "write":
      return isLocal(facts)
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

/** The data API's `authorize`: the rule above, refusing with `403` and its message. */
export const authorize: Authorize = async (request, action) => {
  const decision = decide(action, factsOf(request));
  if (decision.allow) {
    return decision.actor;
  }
  throw Object.assign(new Error(decision.message), { status: decision.status });
};
