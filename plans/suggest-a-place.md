---
status: done
depends: []
pr: 4
specs:
  - specs/behaviors/suggestions.md
  - specs/screens/suggest.md
  - specs/screens/review.md
upstream-specs:
  - gitsheets:specs/api/http.md
awaits: []
---

# Plan: Suggest a place, and review suggestions

## Scope

In: suggesting a new place and a correction from the map; the review list and detail with accept and reject; the server's `authorize`; the sample data's `[gitsheet.submissions]` policy; the honeypot and fill-time checks; the static site's note; `VITE_API_ORIGIN`; a small app server (`bun run start`) that serves the build and the API from one origin.

Out, each written up in the README's "Not built yet" or the closeout's follow-ups: photos, sign-in, rate limiting, pushing accepted changes to the data repository's upstream, opening hours and providers in the form, the free-form food and forage tags, CORS, a deployment.

## Implements

- [specs/behaviors/suggestions.md](../specs/behaviors/suggestions.md): record building and the id, the correction patch, contract-driven checks, the issue mapping, `authorize`, the spam checks, the sample policy, the static site, `VITE_API_ORIGIN`, the app server.
- [specs/screens/suggest.md](../specs/screens/suggest.md): the form panel, pin setting, errors, the sent states.
- [specs/screens/review.md](../specs/screens/review.md): the list, the detail with before and after and the pin map, accept and reject, the `403` explanation.

## Approach

1. **Dependencies.** The published `gitsheets-api` 2.20.1 and `gitsheets` 2.20.1, pinned exactly; one `gitsheets` installs and no `overrides` entry is needed. (Until 2.20.1 was published the branch built on a local tarball of the API's pull request; see Notes.)
2. **Contract-driven form model** in `src/lib/`: the contract imported as JSON; a validator for the keywords the type generator already accepts; the form's fields per type derived from the contract's properties; building the record (new) or the merge patch (edit); mapping issues (the app's and the API's) to fields and plain words.
3. **`server/authorize.ts`**: one pure decision function over the action and the request's address, `Host`, `Origin` and the two spam headers, using the data API's `isLocalRequest` for "from this computer", and the `Authorize` built from it; a `beforeWrite` that keeps a submission to the resources sheet. Both used in `vite.config.ts` (dev and preview) and in the app server.
4. **Sample data**: add the `[gitsheet.submissions]` table; drop the `[gitsheet.geometry]` table the new API ignores. The dev server warns when the data takes no suggestions.
5. **UI**: the map gets a picking mode (click sets the pin, a draggable marker, the map's centre reported); the form panel; the review pages; routes in `App.tsx` that, in a static build, become the note so the write code is not bundled.
6. **App server**: `server/app-server.ts` (Node `http` with `createNodeHandler`, static files and an `index.html` fallback) and `scripts/serve.ts` for `bun run start`.
7. **Tests**: unit tests for the form model and for `authorize`; an integration test for the app server; a browser test that suggests, reviews, accepts and sees the place, rejects one, and shows a server-side issue next to its field; the static build test checks the bundle holds no submissions route.
8. **Docs**: README "Suggesting and reviewing changes".

## Validation

- [x] `bun run lint`, `bun run format:check`, `bun run typecheck` pass.
- [x] `bun run test` passes, including the new unit, integration and browser tests.
- [x] `bun run build` and `bun run build:static` pass; the static build's JavaScript holds no `v0/submissions` and no `v0/records` write call.
- [x] The browser test passes 10 times in a row.
- [x] A new place suggested on the sample data shows in `/review`, is accepted, and shows on the map.
- [x] A rejected suggestion leaves the list and its detail is `404`.
- [x] A suggestion the data's own rule refuses shows the API's issue next to the field.
- [x] `accept` from a non-loopback address or `Host` is refused, and the review page explains the `403`.
- [x] A submission without the fill-time header, or with the honeypot filled, is refused.
- [x] A submission that touches a sheet other than `resources` is refused by `beforeWrite` with `403`.
- [ ] `sharp` loads under Bun.

## Risks / unknowns

- **Unreleased API.** The tarball may differ from what is published; the swap is one commit and the tests say whether anything moved. Resolved at closeout: nothing moved (see Notes).
- **Remote address behind a proxy.** Loopback trust breaks behind a proxy on the same host; the `Host` check is the backstop, and the spec says such a deployment needs its own rule.
- **A stale sample clone.** A checkout that ran the app before has a sample repository without the policy. The dev server's warning says to delete `.data`.

## Notes

- **The `awaits:` is resolved.** `gitsheets-api` 2.20.1, the first published version with writes, and `gitsheets` 2.20.1 are on npm. Both are pinned exactly. The tarball commit stays in the history (it was pushed); the commit after it swaps in the published packages, and the README's tarball section and the `vendor-dev` ignore entry are gone.
- **One `gitsheets`.** `gitsheets-api` 2.20.1 declares `gitsheets: ^2.20.1`, so `gitsheets` moved from 2.19.0 to 2.20.1 with it, and one copy installs (`node_modules/gitsheets` only). No `overrides` entry.
- **Updated to the API's later head** (2026-12-21): `authorize` gets a `target` and is required by `createNodeHandler` (the app passes its own everywhere, the test helper included); "from this computer" is the API's exported `isLocalRequest`, not a copy; `beforeWrite` keeps a submission to the resources sheet; issues are the exported `ValidationIssue`, placed by `path` and `change`; one client, with the spam headers per call; the review screen typed `SubmissionDetail<Resource>`.
- **`sharp` no longer applies**, so its box is unchecked. While the app ran on the tarball, `sharp` was the API's photo re-encoder and loaded under Bun 1.5.0 (libvips 8.18.8, sharp 0.35.6). In 2.20.1 the API needs no image library: the `gitsheets` library strips photo metadata under a sheet's `[gitsheet.attachments]` policy (`metadata = 'strip'`, the default) and refuses a malformed file with `422 attachment_malformed`. `sharp` is no longer installed. This feature sends no photos.
- **Nothing moved between the tarball and 2.20.1** for this app: no type error, no failing test, and no code change beyond the dependency pins. No workaround was waiting on the release. The one fallback kept is reading a missing required field's name from the API's message (JarvusInnovations/gitsheets#412, still open).
- **Spam checks travel as headers** because `authorize` runs before the body is read and the adapters refuse a body something else has read; the API has no hook between the two.
- **"Another address" in the browser test** is `review.localhost`: Chrome resolves it to this machine and Vite allows it, but the rule trusts only the three loopback names. Listening on the network for the test would have exposed the dev server on a public interface on the development host. The unit tests cover a non-loopback peer address.
- **Validation counts** (2026-12-20): lint clean; format clean; types clean; `bun run test` 97 pass, 0 fail across 13 files; `bun run build` and `bun run build:static` pass; the browser test passed 10 of 10 runs in a row.
- **Validation counts** (2026-12-21, published `gitsheets` 2.19.0 and the API's later head): lint clean; format clean; types clean; `bun run test` 100 pass, 0 fail across 13 files; `bun run build` and `bun run build:static` pass; the suggest and review browser test passed 5 of 5 runs in a row.
- **Validation counts at closeout** (2026-12-21, published `gitsheets-api` 2.20.1 and `gitsheets` 2.20.1): `bun install --frozen-lockfile` passes with no `node_modules` and an empty Bun cache, as CI runs it; lint clean; format clean; types clean; `bun run test` 100 pass, 0 fail across 13 files; `bun run build` and `bun run build:static` pass, and the static build's files hold no `v0/submissions` or `v0/records`; the suggest and review browser test passed 10 of 10 runs in a row. By hand, `bin/dev` on fresh sample data: one new place submitted (`201`), listed as open, accepted (`200`), and a two-parent merge commit on the data copy's `main` adds `resources/water/<id>.toml`; an accept with a non-loopback `Host` is `403`.

## Follow-ups

- Tracked as: README "Not built yet": photos in the suggestion form (it needs a `[gitsheet.attachments]` table in the data and a file input).
- Tracked as: README "Not built yet": moderator sign-in. Accept and reject are allowed only from the computer the server runs on.
- Tracked as: README "Not built yet": a deployed copy with a server, and preview addresses for each push. Behind a proxy it needs its own rule (a sign-in) first.
- Tracked as: README "The data's policy": the real data repository (CodeForPhilly/phlask-data) needs its own `[gitsheet.submissions]` table before it takes suggestions, which only its maintainers may add.
- Tracked as: an optional mirror of submissions to GitHub pull requests on the data repository, which `gitsheets-api` offers. Not used here.
- Tracked as: README "Not built yet": pushing accepted changes upstream; hours, providers and the free-form tags in the form.
