// Who is signed in, as the browser reads it (specs/screens/account.md): where
// Sign in returns to, the name shown, the avatar's address, and one /auth/me
// per page load. The page itself is checked in test/account.browser.test.ts.

import { afterEach, expect, test } from "bun:test";
import { loginHref, returnPath, shownName } from "../src/lib/account.ts";
import { type SignInState, pageSignInState, signInState } from "../src/lib/writes.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Answers every fetch with this body as JSON (or as HTML), counting the calls. */
function answer(body: unknown, type = "application/json"): { calls: string[] } {
  const seen = { calls: [] as string[] };
  globalThis.fetch = (async (input: string | URL | Request) => {
    seen.calls.push(String(input));
    return new Response(typeof body === "string" ? body : JSON.stringify(body), {
      headers: { "content-type": type },
    });
  }) as typeof fetch;
  return seen;
}

const signedIn = {
  signedIn: true,
  provider: "github",
  login: "invented-person",
  name: "Invented Person",
  avatarUrl: "https://avatars.githubusercontent.com/u/1234?v=4",
  role: "read",
  providers: [{ id: "github", loginPath: "/auth/github/login" }],
};

test("Sign in returns to the page only where the server's rule allows, else to the list", () => {
  const id = "0123456789abcdef0123";
  expect(returnPath("/review")).toBe("/review");
  expect(returnPath(`/review/${id}`)).toBe(`/review/${id}`);
  for (const other of [
    "/",
    "/review/",
    "/review/xyz",
    "//evil.example/review",
    `/review/${id}/x`,
  ]) {
    expect(returnPath(other)).toBe("/review");
  }
  expect(loginHref("/auth/github/login", `/review/${id}`)).toBe(
    `/auth/github/login?return=%2Freview%2F${id}`,
  );
});

test("the name shown is the person's name, or their login when they have none", () => {
  const base = signedIn as SignInState;
  expect(shownName(base)).toBe("Invented Person");
  expect(shownName({ ...base, name: null })).toBe("invented-person");
  expect(shownName({ ...base, name: "  " })).toBe("invented-person");
});

test("the avatar's address is kept only when it is http(s)", async () => {
  answer(signedIn);
  expect((await signInState())?.avatarUrl).toBe(signedIn.avatarUrl);
  for (const bad of [null, 42, "javascript:alert(1)", "data:image/png;base64,AAAA", "not a url"]) {
    answer({ ...signedIn, avatarUrl: bad });
    // oxlint-disable-next-line no-await-in-loop -- each answer replaces the last
    expect((await signInState())?.avatarUrl).toBeNull();
  }
});

test("sign-in off: the app's page, or no providers, is no sign-in at all", async () => {
  answer("<!doctype html><title>app</title>", "text/html");
  expect(await signInState()).toBeNull();
  answer({ signedIn: false });
  expect(await signInState()).toBeNull();
});

test("one /auth/me per page load, however many parts of the page ask", async () => {
  const seen = answer(signedIn);
  const all = await Promise.all([pageSignInState(), pageSignInState(), pageSignInState()]);
  expect(await pageSignInState()).toBe(all[0] ?? null);
  expect(all[0]?.login).toBe("invented-person");
  expect(seen.calls).toEqual(["/auth/me"]);
});
