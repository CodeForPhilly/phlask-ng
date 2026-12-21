---
status: in-progress
depends: []
specs:
  - specs/behaviors/suggestions.md
  - specs/screens/suggest.md
  - specs/screens/review.md
upstream-specs:
  - gitsheets:specs/api/http.md
awaits:
  - "gitsheets-api with writes (JarvusInnovations/gitsheets#397), published: built from a tarball of its pull request branch until then (gitsheets itself is published, 2.19.0)"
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

1. **Dependencies.** The published `gitsheets` 2.19.0. `gitsheets-api` from a tarball of its pull request branch, copied into a gitignored `vendor-dev/`; its `gitsheets: "*"` takes the published 2.19.0, so one `gitsheets` installs and no `overrides` entry is needed. The tarball dependency lands last, in one commit of its own, to be replaced with the published version.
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
- [x] `sharp` loads under Bun.

## Risks / unknowns

- **Unreleased API.** The tarball may differ from what is published; the swap is one commit and the tests say whether anything moved.
- **Remote address behind a proxy.** Loopback trust breaks behind a proxy on the same host; the `Host` check is the backstop, and the spec says such a deployment needs its own rule.
- **A stale sample clone.** A checkout that ran the app before has a sample repository without the policy. The dev server's warning says to delete `.data`.

## Notes

- **Still `in-progress`** only because of `awaits:`: everything is built and checked on the published `gitsheets` 2.19.0 and a tarball of the unreleased `gitsheets-api`. The last commit on the branch is the temporary dependency commit; replacing it with the published `gitsheets-api`, and running the checks again, closes the plan.
- **One `gitsheets`.** `gitsheets-api` declares `gitsheets: "*"`, which the published 2.19.0 satisfies, so one copy installs. (On the earlier pre-release pair it did not, and an `overrides` entry forced it; that entry is gone.)
- **Updated to the API's later head** (2026-12-21): `authorize` gets a `target` and is required by `createNodeHandler` (the app passes its own everywhere, the test helper included); "from this computer" is the API's exported `isLocalRequest`, not a copy; `beforeWrite` keeps a submission to the resources sheet; issues are the exported `ValidationIssue`, placed by `path` and `change`; one client, with the spam headers per call; the review screen typed `SubmissionDetail<Resource>`.
- **`sharp`** (the API's photo re-encoder) is installed as the API's dependency and loads under Bun 1.5.0 (libvips 8.18.8, sharp 0.35.6), though this feature sends no photos.
- **Spam checks travel as headers** because `authorize` runs before the body is read and the adapters refuse a body something else has read; the API has no hook between the two.
- **"Another address" in the browser test** is `review.localhost`: Chrome resolves it to this machine and Vite allows it, but the rule trusts only the three loopback names. Listening on the network for the test would have exposed the dev server on a public interface on the development host. The unit tests cover a non-loopback peer address.
- **Validation counts** (2026-12-20): lint clean; format clean; types clean; `bun run test` 97 pass, 0 fail across 13 files; `bun run build` and `bun run build:static` pass; the browser test passed 10 of 10 runs in a row.
- **Validation counts** (2026-12-21, published `gitsheets` 2.19.0 and the API's later head): lint clean; format clean; types clean; `bun run test` 100 pass, 0 fail across 13 files; `bun run build` and `bun run build:static` pass; the suggest and review browser test passed 5 of 5 runs in a row.

## Follow-ups

- Tracked as: the tarball dependency commit, swapped for the published `gitsheets-api` before merge.
- Tracked as: README "Not built yet" (photos, sign-in, pushing accepted changes upstream, hours and providers and open tags in the form, a deployed server).
- Tracked as: the operator's report, for the real data repository's `[gitsheet.submissions]` table, which only its maintainers may add.
