---
status: in-progress
depends: [demo-polish]
pr: null
specs:
  - specs/behaviors/pending.md
  - specs/screens/pending.md
  - specs/behaviors/suggestions.md
upstream-specs:
  - gitsheets-api: GET /v0/submissions?include=changes (proposed)
awaits:
  - a pull request, review and merge
---

# Plan: Suggestions waiting, on the map (v0.5.0)

## Scope

In: for whoever may read the waiting list, a ring on places with suggestions waiting, a Pending suggestions filter, suggested new places as pins of their own, and each suggestion's diff in a place's panel; one route for the whole map; version 0.5.0.

Out: accepting or rejecting from the panel; the dev server (no route there); a webhook or polling for freshness.

## Decisions

The operator, Chris Alfano, 2026-12-24 (relayed): "when you're signed in, the details panel for an entry shows any pending suggestions associated with in as inline diffs and either a link to the full suggestion page or inline actions. Also when signed in, have an option on the map to filter down to showing only features with pending suggestions". The coordinator's plan chose links over inline actions, and set the data's shape: one call for the map, paths only; details per place.

Made here (each in the spec):

- **Sign-in off:** anyone sees it, because anyone may read the list then. One rule for the list, the detail and the route.
- **The route** is `/api/phlask/v0/submissions-with-changes`, the shape of the proposed upstream `GET /v0/submissions?include=changes`, plus `point` for a suggested new place (the map cannot draw one otherwise without a call per suggestion), less `actor`. **When the data API takes `?include=changes`, `loadPending` in `src/lib/pending.ts` changes its path, and `point` either goes upstream or the map reads new places' details.**
- **Cache:** each submission's changed paths in memory, keyed by its head commit.
- **The diff's fields** are those the panel shows anyone, plus the pin's latitude and longitude.
- **The filter in the URL** (`?pending=1`), like the other filters.
- **Cap:** 5 pages of 1000.

## Approach

1. Specs.
2. `server/pending.ts`, the route in `server/app-server.ts`, the shared decision in `server/authorize.ts`.
3. `src/lib/pending.ts`, the filter, the map's layers, the panel's section, the suggested place's panel.
4. Tests: server (authorization in every state against the list, headers, the cache, the public endpoints unchanged), browser (panel, filter alone and with a type filter, the new place's pin, signed out), call counts; screenshots at 1280 and 390.
5. Version 0.5.0.

## Validation

- [ ] Route authorization equals the list's in every state
- [ ] Cache: a second load makes no new read
- [ ] Public endpoints byte-for-byte unchanged for an anonymous visitor
- [ ] Browser: panel diff, filter, combined filter, new place, signed out, call counts
- [ ] Lint, format, typecheck, tests, both builds
