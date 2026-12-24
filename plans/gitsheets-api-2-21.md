---
status: in-progress
depends: [pending-on-the-map]
pr: null
specs:
  - specs/behaviors/pending.md
  - specs/screens/pending.md
  - specs/behaviors/sign-in.md
  - specs/behaviors/suggestions.md
upstream-specs:
  - gitsheets-api: GET /v0/submissions?include=changes (2.21.0)
awaits:
  - a pull request, review and merge
---

# Plan: The map reads the data API's list with changes (v0.5.2)

## Scope

In: `gitsheets` and `gitsheets-api` 2.21.0; the map's one request becomes the data API's `GET /api/v0/submissions?include=changes`, and the app's stand-in route (`/api/phlask/v0/submissions-with-changes`, `server/pending.ts`, its in-memory cache) comes out; the submissions routes' private headers set by the app server; a suggestion whose changes cannot be read (`changes: null`); the points of suggested new places read by ref, only while the filter is on; reads by ref at a submission decided by the waiting list's rule; version 0.5.2.

Out: changing the data API; the dev server's headers (sign-in is never on there).

## Implements

The follow-up [`pending-on-the-map`](pending-on-the-map.md) left in its Decisions: "When the data API takes `?include=changes`, `loadPending` in `src/lib/pending.ts` changes its path, and `point` either goes upstream or the map reads new places' details." The data API takes it in 2.21.0; `point` does not go upstream (the list says which records change, never their contents), so the map reads each suggested new place's record by ref, while the filter is on.

## Decisions

Made here (each in the spec):

- **Headers:** the data API's submissions routes set `Cache-Control: no-store` only. The app server sets `private, no-store`, `Vary: Cookie` and `nosniff` on every answer under `/api/v0/submissions`, sign-in on or off, as the stand-in did.
- **`actor`:** the list carries it; on this server it is `{ "kind": "anonymous" }` for every suggestion, and the same people already read it on the plain list and the detail. Acceptable; the map neither shows nor keeps it.
- **Points:** read only with the filter on, at most 4 at a time, kept for the page's life by head commit and path; a failure is not kept. Opening a suggested place's panel makes no record read: the panel reads the suggestion's detail, and needs no point.
- **Unreadable suggestions:** counted in the filter's number, on no place, and one quiet line with a link to the review list.
- **The dev server and `vite preview`** now show suggestions waiting: they mount the same data API, so the list with `include=changes` is there, with the waiting list open to anyone as it already is there.

## Reads by ref at a submission

Found while building this: with sign-in on, the waiting list's rule covered the `/api/v0/submissions` routes only, so a read with `?ref=` at a submission's branch was a plain `read`, and a signed-out visitor could read the suggested record. The package's README names this case. Closed in this plan, on the rule already set for the waiting list: a suggestion's proposed records are the waiting list's content, so they get the same rule.

- The data API hands `authorize` the `ref` exactly as the request wrote it, not normalized, then resolves it itself. Its local backend resolves a submission's branch as `refs/heads/gitsheets/submissions/main/<id>`, `heads/gitsheets/…` and `gitsheets/submissions/…`, and its head commit by full id, by an abbreviation down to 7 characters, and in upper case. All of these read the suggested record anonymously before this change (probed against the app server).
- So a rule on the ref's spelling cannot close it, but the package gives `authorize` enough: the raw `ref`. The app server resolves it with the same backend and asks git (`merge-base --is-ancestor`) whether the bound branch's tip contains the commit. Public: no ref, the branch by name, a commit the tip contains, a ref that names nothing. Anything else, and any name of a submission's branch, is the waiting list's ([specs/behaviors/pending.md § What a read by ref shows](../specs/behaviors/pending.md#what-a-read-by-ref-shows)). Fails closed. This also covers refs the server keeps for sync (`refs/phlask-ng/…`), which point at submission heads.
- Routes covered: the records list, one record, an attachment, the sheets list (all `?ref=`), and `GET /api/v0/refs/{ref}`. A repeated `?ref=` is refused by the data API (`400`), so `authorize` seeing no ref there is harmless.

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
- [x] Reads by ref at a submission (one record, the records list, an attachment, the sheets list, the ref lookup): sign-in off 200; sign-in on 401 signed out, 403 without access, 200 with access and from this computer; private headers on each (`test/pending.integration.test.ts`)
- [x] Every spelling refused signed out: `heads/…`, bare `gitsheets/submissions/…`, the head commit full, upper case, 12 and 7 characters; a submission's branch name that resolves to nothing is 401 too
- [x] No ref, `ref=main`, `refs/heads/main`, `heads/main`, an abbreviated commit on main, `/v0/refs/main` and a ref that names nothing: byte for byte the data API's own, status and headers too, for an anonymous visitor on both servers
- [x] Browser: one list call on load and none for points with the filter off; two suggested places, two record calls, once; off and on again, none; the unreadable line and its count; the review list still shows the unreadable suggestion
- [x] The stand-in's path is in no code, test or spec
- [x] Lint, format, typecheck, tests, both builds
- [x] The image builds and starts; `/`, `/api/v0/sheets` and `/api/v0/submissions?include=changes` answer 200

## Risks / unknowns

- The headers are set by wrapping the response's `writeHead`, since the data API's Fastify instance takes no hook once built.

## Notes

- **The bump alone** broke `tsc -b` (so `typecheck`, `build` and `build:static`): `server/pending.ts` built its submissions with `changes: PendingChange[]`, whose `status` is a `string`, and 2.21.0 types the list's `changes` as `ChangeSummary[]` with a status union. The file is gone with the stand-in. The tests on the bump alone: 261 of 262 passed; the one failure, `pull requests on: one for each suggestion` (a GitHub call with no `Authorization`), passed alone and in the full run afterwards, and touches nothing the bump changed.
- **Checked against the installed package:** `include=changes` adds `changes: [{ sheet, path, status }]`; `changes: null` with `changesError` for a submission whose record does not parse, still `200`; `include=`, `include=actor` and `include=changes,` are `400 request_invalid`; the client is `submissions({ include: ['changes'] })`; the list's own headers are `Cache-Control: no-store` only. The error kept out of the cache was read in the code (`backend/submissions.js`, `memo` drops a rejection), not tested. The problem for a record that does not parse is `500 config_invalid` ("Sheet config invalid"), with the detail hidden; the README says only "the problem its detail answers with".
- **A read by ref, signed out, sign-in on,** before the rule: `GET /api/v0/sheets/resources/records/water/2100000501?ref=refs/heads/gitsheets/submissions/main/<id>` answered `200` with the suggested record while the list answered `401`. After: `401`, with the list's message and the private headers.
- **Call counts** (`test/pending.browser.test.ts`, React's production build): filter off, one list call and no record call; filter on with two suggested new places, the list again and two record calls, by ref at each submission's branch; off and on again, the list again and no record call.
- **The image**, built and started locally as CI does: `/readyz`, `/`, `/api/v0/sheets` and `/api/v0/submissions?include=changes` all `200`, the last with `{"target":"refs/heads/main","total":0,"submissions":[]}` and the private headers.
- This checkout's own data clone (`.data/phlask-data.git`, from 2026-12-20) predated the contract's geometry marks and made `build:static` fail with `geometry_undeclared`; a fresh clone of the sample data builds. Nothing in the repository changes for it.
- Not verified: a real GitHub, a real phone, the dev server's map against `include=changes` (it mounts the same data API; not run here).

## Follow-ups

None.
