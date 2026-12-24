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

- [x] Bump alone: what it breaks, listed in Notes
- [x] `?include=changes` answers as the plain list in every state (sign-in off, signed out, without access, with access, this computer, role unavailable, an unserved host), with `Cache-Control: private, no-store`, `Vary: Cookie` and `nosniff` (`test/pending.integration.test.ts`)
- [x] `actor` is `{ "kind": "anonymous" }` on every listed suggestion
- [x] `changes: null` with `changesError` for a submission with a record that does not parse; the answer stays 200
- [x] A read by ref of a submission's record, signed out, with sign-in on: the answer recorded
- [x] Browser: one list call on load and none for points with the filter off; two suggested places, two record calls, once; off and on again, none; the unreadable line and its count; the review list still shows the unreadable suggestion
- [x] The stand-in's path is in no code, test or spec
- [x] Lint, format, typecheck, tests, both builds
- [x] The image builds and starts; `/`, `/api/v0/sheets` and `/api/v0/submissions?include=changes` answer 200

## Risks / unknowns

- The headers are set by wrapping the response's `writeHead`, since the data API's Fastify instance takes no hook once built.

## Notes

- **The bump alone** broke `tsc -b` (so `typecheck`, `build` and `build:static`): `server/pending.ts` built its submissions with `changes: PendingChange[]`, whose `status` is a `string`, and 2.21.0 types the list's `changes` as `ChangeSummary[]` with a status union. The file is gone with the stand-in. The tests on the bump alone: 261 of 262 passed; the one failure, `pull requests on: one for each suggestion` (a GitHub call with no `Authorization`), passed alone and in the full run afterwards, and touches nothing the bump changed.
- **Checked against the installed package:** `include=changes` adds `changes: [{ sheet, path, status }]`; `changes: null` with `changesError` for a submission whose record does not parse, still `200`; `include=`, `include=actor` and `include=changes,` are `400 request_invalid`; the client is `submissions({ include: ['changes'] })`; the list's own headers are `Cache-Control: no-store` only. The error kept out of the cache was read in the code (`backend/submissions.js`, `memo` drops a rejection), not tested. The problem for a record that does not parse is `500 config_invalid` ("Sheet config invalid"), with the detail hidden; the README says only "the problem its detail answers with".
- **A read by ref, signed out, sign-in on:** `GET /api/v0/sheets/resources/records/water/2100000501?ref=refs/heads/gitsheets/submissions/main/<id>` answers `200` with the suggested record, while `GET /api/v0/submissions?include=changes` answers `401` (`test/pending.integration.test.ts`). The open question above.
- **Call counts** (`test/pending.browser.test.ts`, React's production build): filter off, one list call and no record call; filter on with two suggested new places, the list again and two record calls, by ref at each submission's branch; off and on again, the list again and no record call.
- **The image**, built and started locally as CI does: `/readyz`, `/`, `/api/v0/sheets` and `/api/v0/submissions?include=changes` all `200`, the last with `{"target":"refs/heads/main","total":0,"submissions":[]}` and the private headers.
- This checkout's own data clone (`.data/phlask-data.git`, from 2026-12-20) predated the contract's geometry marks and made `build:static` fail with `geometry_undeclared`; a fresh clone of the sample data builds. Nothing in the repository changes for it.
- Not verified: a real GitHub, a real phone, the dev server's map against `include=changes` (it mounts the same data API; not run here).

## Follow-ups

- Tracked as: the open question for the operators above (should reads by ref of a submission's branch follow the waiting list's rule with sign-in on).
