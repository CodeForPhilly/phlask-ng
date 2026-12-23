// The page's sign-in state for display (specs/screens/account.md): one
// /auth/me per page load, shared by the header and the review screens, and
// where Sign in sends a person back to. Display only: the server decides.

import { useEffect, useState } from "react";
import { type SignInState, pageSignInState } from "./writes.ts";

/** The paths the server sends a person back to after signing in (server/sign-in.ts, RETURN_PATH). */
const RETURN_PATH = /^\/review(?:\/[0-9a-f]{20})?$/u;
const DEFAULT_RETURN = "/review";

/** What /auth/me says, once per page load; `null` while loading and whenever sign-in is off. */
export function useSignIn(): SignInState | null {
  const [state, setState] = useState<SignInState | null>(null);
  useEffect(() => {
    let live = true;
    void pageSignInState().then((value) => {
      if (live) {
        setState(value);
      }
    });
    return () => {
      live = false;
    };
  }, []);
  return state;
}

/** Where Sign in returns to: this page when the server allows it, else the list. */
export function returnPath(pathname: string): string {
  return RETURN_PATH.test(pathname) ? pathname : DEFAULT_RETURN;
}

/** The provider's login path with `return` set. */
export function loginHref(loginPath: string, returnTo: string): string {
  return `${loginPath}?return=${encodeURIComponent(returnTo)}`;
}

/** The person's name as shown: their name, or their login when they have none. */
export function shownName(me: SignInState): string {
  return me.name?.trim() || me.login || "";
}
