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

- [ ] `bun run lint`, `bun run format:check`, `bun run typecheck` pass.
- [ ] `bun run test` passes.
- [ ] `bun run build` and `bun run build:static` pass; the static build holds no `/auth/me` call.
- [ ] On the sandbox: the header shows the operator's avatar and name; a pull request opens as the app once Contents (read) is accepted.

## Risks / unknowns

- GitHub's exact answer to a mint asking for a permission the installation lacks is taken from its documentation (`422`); only the status is matched, not the text.
- The `not all refs are readable` text is matched as GitHub sent it on 2026-12-23; if GitHub rewords it, the problem falls back to `GitHub refused the pull request`, and the log still carries GitHub's message.
