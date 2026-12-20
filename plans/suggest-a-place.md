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
  - "gitsheets-api with writes (JarvusInnovations/gitsheets#397), published: built from tarballs of its pull request branch until then"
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

1. **Dependencies.** Install `gitsheets` and `gitsheets-api` from the tarballs, copied into a gitignored `vendor-dev/`, with an `overrides` entry so the API uses the same `gitsheets` (its `gitsheets: "*"` does not take a pre-release). These package changes land last, in one commit of their own, to be replaced with the published versions.
2. **Contract-driven form model** in `src/lib/`: the contract imported as JSON; a validator for the keywords the type generator already accepts; the form's fields per type derived from the contract's properties; building the record (new) or the merge patch (edit); mapping issues (the app's and the API's) to fields and plain words.
3. **`server/authorize.ts`**: one pure decision function over the action and the request's address, `Host`, `Origin` and the two spam headers, and the `Authorize` built from it. Used in `vite.config.ts` (dev and preview) and in the app server.
4. **Sample data**: add the `[gitsheet.submissions]` table; drop the `[gitsheet.geometry]` table the new API ignores. The dev server warns when the data takes no suggestions.
5. **UI**: the map gets a picking mode (click sets the pin, a draggable marker, the map's centre reported); the form panel; the review pages; routes in `App.tsx` that, in a static build, become the note so the write code is not bundled.
6. **App server**: `server/app-server.ts` (Node `http` with `createNodeHandler`, static files and an `index.html` fallback) and `scripts/serve.ts` for `bun run start`.
7. **Tests**: unit tests for the form model and for `authorize`; an integration test for the app server; a browser test that suggests, reviews, accepts and sees the place, rejects one, and shows a server-side issue next to its field; the static build test checks the bundle holds no submissions route.
8. **Docs**: README "Suggesting and reviewing changes".

## Validation

- [ ] `bun run lint`, `bun run format:check`, `bun run typecheck` pass.
- [ ] `bun run test` passes, including the new unit, integration and browser tests.
- [ ] `bun run build` and `bun run build:static` pass; the static build's JavaScript holds no `v0/submissions` and no `v0/records` write call.
- [ ] The browser test passes 10 times in a row.
- [ ] A new place suggested on the sample data shows in `/review`, is accepted, and shows on the map.
- [ ] A rejected suggestion leaves the list and its detail is `404`.
- [ ] A suggestion the data's own rule refuses shows the API's issue next to the field.
- [ ] `accept` from a non-loopback address or `Host` is refused, and the review page explains the `403`.
- [ ] A submission without the fill-time header, or with the honeypot filled, is refused.
- [ ] `sharp` loads under Bun.

## Risks / unknowns

- **Unreleased API.** The tarballs may differ from what is published; the swap is one commit and the tests say whether anything moved.
- **Remote address behind a proxy.** Loopback trust breaks behind a proxy on the same host; the `Host` check is the backstop, and the spec says such a deployment needs its own rule.
- **A stale sample clone.** A checkout that ran the app before has a sample repository without the policy. The dev server's warning says to delete `.data`.

## Notes

## Follow-ups
