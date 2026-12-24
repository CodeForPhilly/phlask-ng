---
status: in-progress
depends: [pending-on-the-map]
pr: null
specs:
  - specs/behaviors/pending.md
  - specs/screens/pending.md
upstream-specs:
  - gitsheets-api: GET /v0/submissions?include=changes (2.21.0)
awaits:
  - a pull request, review and merge
---

# Plan: The map reads the data API's list with changes (v0.5.2)

## Scope

In: `gitsheets` and `gitsheets-api` 2.21.0; the map's one request becomes the data API's `GET /api/v0/submissions?include=changes`, and the app's stand-in route (`/api/phlask/v0/submissions-with-changes`, `server/pending.ts`, its in-memory cache) comes out; the submissions routes' private headers set by the app server; a suggestion whose changes cannot be read (`changes: null`); the points of suggested new places read by ref, only while the filter is on; version 0.5.2.

Out: changing the data API; changing who may read a submission's branch by ref (an open question, below); the dev server's headers (sign-in is never on there).

## Implements

The follow-up [`pending-on-the-map`](pending-on-the-map.md) left in its Decisions: "When the data API takes `?include=changes`, `loadPending` in `src/lib/pending.ts` changes its path, and `point` either goes upstream or the map reads new places' details." The data API takes it in 2.21.0; `point` does not go upstream (the list says which records change, never their contents), so the map reads each suggested new place's record by ref, while the filter is on.

## Decisions

Made here (each in the spec):

- **Headers:** the data API's submissions routes set `Cache-Control: no-store` only. The app server sets `private, no-store`, `Vary: Cookie` and `nosniff` on every answer under `/api/v0/submissions`, sign-in on or off, as the stand-in did.
- **`actor`:** the list carries it; on this server it is `{ "kind": "anonymous" }` for every suggestion, and the same people already read it on the plain list and the detail. Acceptable; the map neither shows nor keeps it.
- **Points:** read only with the filter on, at most 4 at a time, kept for the page's life by head commit and path; a failure is not kept. Opening a suggested place's panel makes no record read: the panel reads the suggestion's detail, and needs no point.
- **Unreadable suggestions:** counted in the filter's number, on no place, and one quiet line with a link to the review list.
- **The dev server and `vite preview`** now show suggestions waiting: they mount the same data API, so the list with `include=changes` is there, with the waiting list open to anyone as it already is there.

## Open question for the operators

With sign-in on, the waiting list's rule covers the `/api/v0/submissions` routes only. A read of the map's data with `?ref=` naming a submission's branch is a plain `read`, open to anyone, so a signed-out visitor who knows a submission's id and the path it changes can read the suggested record. The package's README names exactly this case and shows an `authorize` that refuses both. Recorded in [specs/behaviors/pending.md § What a read by ref shows](../specs/behaviors/pending.md#what-a-read-by-ref-shows); not changed here.

## Approach

1. Bump; run the suite on the bump alone.
2. Specs.
3. `server/app-server.ts`: the stand-in out, the headers in. `src/lib/pending.ts`: `loadPending` through the client, `changes: null`, `loadPoints`. The map page and the filter.
4. Tests: `?include=changes` against the plain list in every sign-in state, with headers; `changes: null` from a record that does not parse pushed onto a submission branch; the call counts for points; the old route's own tests out.
5. The image built and started locally, as CI does. Version 0.5.2.

## Validation

- [ ] Bump alone: what it breaks, listed in Notes
- [ ] `?include=changes` answers as the plain list in every state (sign-in off, signed out, without access, with access, this computer, role unavailable, an unserved host), with `Cache-Control: private, no-store`, `Vary: Cookie` and `nosniff` (`test/pending.integration.test.ts`)
- [ ] `actor` is `{ "kind": "anonymous" }` on every listed suggestion
- [ ] `changes: null` with `changesError` for a submission with a record that does not parse; the answer stays 200
- [ ] A read by ref of a submission's record, signed out, with sign-in on: the answer recorded
- [ ] Browser: one list call on load and none for points with the filter off; two suggested places, two record calls, once; off and on again, none; the unreadable line and its count; the review list still shows the unreadable suggestion
- [ ] The stand-in's path is in no code, test or spec
- [ ] Lint, format, typecheck, tests, both builds
- [ ] The image builds and starts; `/`, `/api/v0/sheets` and `/api/v0/submissions?include=changes` answer 200

## Risks / unknowns

- The headers are set by wrapping the response's `writeHead`, since the data API's Fastify instance takes no hook once built.

## Notes

## Follow-ups
