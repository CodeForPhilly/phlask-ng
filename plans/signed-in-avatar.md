---
status: in-progress
depends: [github-app-sign-in]
pr: null
specs:
  - specs/screens/account.md
  - specs/screens/review.md
  - specs/behaviors/sign-in.md
  - specs/behaviors/pull-requests.md
  - specs/deployment.md
upstream-specs: []
awaits:
  - a pull request, review and merge
  - on the sandbox, the app's owner adds Contents (read) to the registered app and the organization accepts it on the installation
---

# Plan: The signed-in person in the header, and Contents (read) for the app (v0.4.1)

## Scope

In: who is signed in at the end of every screen's header on the app server's build (avatar, name, Sign out; or a quiet Sign in link; nothing with sign-in off), one `/auth/me` per page load shared by the header and the review screens, the review screen's own "Signed in as" line removed; the GitHub App's Contents (read) permission in the manifest and the installation token's narrowing; fixed `/syncz` phrases for branches the credential cannot read and for a mint the installation refuses; specs and both earlier plans corrected; version 0.4.1.

Out: a menu under the avatar; the static site's display (it still makes no `/auth/me` call); a Content-Security-Policy (the server sends none); anything that changes who may do what.

## Decisions

From the operator, Chris Alfano, 2026-12-23, after signing in on the sandbox: "can we demonstrate a user avatar too?" Earlier the same day he wanted identity usable "where relevant".

Found the same day on the sandbox: opening a pull request as the app was refused with `422 Validation Failed (not all refs are readable)` with only Metadata (read) and Pull requests (write).

Made here (judgment, each in the spec):

- The map has no header, so its control sits last in its navigation corner (bottom right, under "Review suggestions"), not at the top: the top right holds the map's zoom buttons and, on wider screens, the details and suggestion panels.
- No menu: the avatar, the name and a Sign out button side by side. The name is always shown, so the avatar is decorative (`alt=""`).
- The map's Sign in returns to `/review`, since the server's return rule allows only `/review` and `/review/<id>`; the rule is unchanged.
- The installation token is narrowed to exactly `metadata: read, contents: read, pull_requests: write`, metadata named though GitHub grants it anyway, so the request says everything the token can do.
- A mint the installation refuses with `422` (an app whose new permission is not accepted yet asks for Contents) gets its own phrase, so the operator is told what to do; the brief named only the create call's phrases.
- A `422` for unreadable branches stops the pass and is not read back by head: every open in the pass would meet it.

## Approach

1. Specs: `screens/account.md` (new), the review screen's sign-in states, `/auth/me`'s display, the app's permissions, the failures, the headers (no CSP).
2. `src/lib/writes.ts`: `avatarUrl` in the sign-in state, and one shared answer per page load.
3. `src/components/Account.tsx`: the control and the avatar with its fallback; the map loads it only outside the static build.
4. The review screens: a header row, the control at its end; the sign-in bar kept only for the 401 prompt.
5. `server/github-app.ts`: the narrowing; `server/pull-requests.ts`: the phrases.
6. Tests; the manifest, the base's comments and the README; version 0.4.1.

## Validation

- [x] `bun run lint`, `bun run format:check`, `bun run typecheck` pass.
- [x] `bun run test` passes: 208 tests across 20 files (v0.4.0: 194 across 18). Two earlier expectations changed: the mint's body now asks for `metadata: read, contents: read, pull_requests: write`, and the manifest's `default_permissions` hold `contents: read`.
- [x] `bun run build` and `bun run build:static` pass (the static build on a fresh `PHLASK_DATA_DIR`); the server build holds `/auth/me` and the control, the static build neither.
- [x] A real browser render: headless Chrome on the app server's own build (`test/account.browser.test.ts`), looked at in screenshots at 1280 by 800: the header signed out, signed in, signed in without access with the letter fallback, and the map's corner signed in.
- [ ] On the sandbox: the header shows the operator's avatar and name from GitHub's `avatars.githubusercontent.com`; a pull request opens as the app once Contents (read) is accepted on the installation.
- [ ] A phone-sized screen and a screen reader on the real page: not run (the browser test is desktop-sized; the roles, labels and focus order are checked in the DOM).

## Notes

- **Validation counts** (2026-12-23): 14 new tests. `test/account.test.ts` (5): Sign in's return path follows the server's rule; the name falls back to the login; only an http(s) avatar address is kept; sign-in off (the app's page, or no providers) is null; three askers make one `/auth/me` call. `test/account.browser.test.ts` (5, headless Chrome, the real build, the fake GitHub, the browser reaching the server under a public name): sign-in off shows no control or sign-in text on the list or the map, one `/auth/me` each; signed out, the quiet link with `return` for the list, a detail and the map (`/review`), and the page's own 401 prompt; signed in, the avatar's attributes (`alt=""`, lazy, `no-referrer`, 24 px, loaded), the name, the labelled group, a 44-pixel Sign out form posting to `/auth/logout` inside the header and before the heading, no "Signed in as", one Sign out, the back link then Sign out in tab order, one `/auth/me` for header and list, and the map's corner; signed in without access, no name and a picture that 404s: the login, an `aria-hidden` letter, the 403 sentence, no prompt; Sign out from the header lands on `/review` signed out. `test/pull-requests.integration.test.ts` (+3): a token file that cannot read the branches gets its phrase, the pass stops after the one refused open (no read-back, no second open), and both open once it can; the app's phrase for a v0.4.0-narrowed token and for a refusal of this release's token, healed at the next pass; an installation that has not accepted Contents refuses the mint with 422, shown as its phrase, healed once accepted. `test/sign-in.integration.test.ts` (+1): a signed-in person's suggestion has nothing of them in its commit, its answer or its detail. Changed: the mint is narrowed to exactly `{metadata: read, contents: read, pull_requests: write}`; the static tests also find no `/auth/` request and no `/auth/me`, "Sign out" or "Your account" in the static bundle.

## Risks / unknowns

- GitHub's exact answer to a mint asking for a permission the installation lacks is taken from its documentation (`422`); only the status is matched, not the text.
- The `not all refs are readable` text is matched as GitHub sent it on 2026-12-23; if GitHub rewords it, the problem falls back to `GitHub refused the pull request`, and the log still carries GitHub's message.
