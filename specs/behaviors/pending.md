# Behavior: Suggestions waiting, on the map

## Rule

Whoever may read the waiting list ([suggestions.md § Who may do what](suggestions.md#who-may-do-what)) also sees, on the map, which places have suggestions waiting and what they would change. Nobody else is sent anything about them. The map learns it in **one** request for the whole map, the data API's own list with `include=changes`, which says, for each open suggestion, which records it changes and nothing of their contents; a place's panel then reads the detail of only the suggestions on that place, and the Pending suggestions filter reads the point of only the suggested new places, each with the data API's own routes.

## Applies To

- The app server (`bun run start`): the data API's list and detail, mounted by [`server/app-server.ts`](../../server/app-server.ts), with the headers below.
- The dev server and `vite preview`: they mount the same data API through the package's Vite plugin, with the same `authorize` and sign-in off, so the map there shows suggestions waiting to anyone, as their waiting list is open to anyone.
- The map ([screens/pending.md](../screens/pending.md)).
- **Not the static site:** its build has none of this code and makes no new request ([suggestions.md § The static site](suggestions.md#the-static-site)).

## Details

### Who sees it

Exactly who may read the waiting list (`GET /api/v0/submissions`): it is the waiting list's own route, so the rule cannot drift. The same rule decides a read of a suggestion's records by ref ([What a read by ref shows](#what-a-read-by-ref-shows)). `include=changes` changes what each submission carries, not who may ask.

| The server | Who gets the suggestions | Everyone else |
| --- | --- | --- |
| Sign-in off (the default) | Anyone: the waiting list is open to anyone with sign-in off, and the map follows the same rule | (nobody) |
| Sign-in on | A request from the server's own computer, or a signed-in person whose role on the data repository meets `PHLASK_AUTH_REVIEW_ROLE` (default `read`) | `401` signed out, `403` signed in without the role or when the role cannot be checked, each with the list's own message |

The choice for sign-in off is consistency: the list, its `include=changes` form and the detail answer the same people. A deployment that wants the waiting list private turns sign-in on, and then the map's marks are private too.

**What about the sender.** The data API's list carries each submission's `actor`. Every suggestion is sent as `{ "kind": "anonymous" }` ([suggestions.md § Who may do what](suggestions.md#who-may-do-what); a signed-in person's suggestion too, [sign-in.md](sign-in.md#who-may-see-the-waiting-list)), so on this server the list's `actor` is `{ "kind": "anonymous" }` for every suggestion: it says nothing about who sent it. It goes only to those who may already read the plain list and the detail, which carry the same `actor`. The map neither shows nor keeps it, and the panel shows no actor, author or committer.

### The request

`GET /api/v0/submissions?include=changes&page=<n>&perPage=1000`: the data API's list, `GET /v0/submissions?page=&perPage=&include=` in the `gitsheets-api` package's README, from version 2.21.0. Each submission is the list's, plus `changes`: for each record it changes, `sheet`, `path` and `status` (`added`, `modified`, `deleted`, `renamed`), the detail's `changes` without the records or the check.

```json
{
  "target": "refs/heads/main",
  "total": 2,
  "submissions": [
    {
      "id": "60dc53a5c6ca7acd9126",
      "ref": "refs/heads/gitsheets/submissions/main/60dc53a5c6ca7acd9126",
      "status": "open",
      "commit": "…",
      "created": "2026-12-24T15:04:05Z",
      "actor": { "kind": "anonymous" },
      "changes": [{ "sheet": "resources", "path": "water/101", "status": "modified" }]
    },
    {
      "id": "4b1e0c9d2a7f3e5b8c61",
      "changes": null,
      "changesError": { "type": "…", "title": "…", "status": 422, "code": "…", "detail": "…" }
    }
  ]
}
```

(Members not needed here are left out of the example.)

- **A submission whose changes cannot be read** (a record file pushed to its branch that does not parse, say) has `"changes": null` and `changesError`, the problem its detail answers with. The answer is still `200`, and the rest of the page is unaffected.
- No point for a suggested new place: the list says which records a suggestion changes, never their contents, and the map does not ask the data API for more ([Suggested new places](#suggested-new-places)).
- `pullRequest` is there when the server opens pull requests ([pull-requests.md § The review screens](pull-requests.md#the-review-screens)), as on the plain list.
- An `include` name other than `changes`, or an empty one, is `400 request_invalid`; paging out of range is `400`, as on the plain list.
- The list never runs the accept check. The data API keeps each submission's changes by its base and head commits; an error is never kept.

**Headers.** On the app server, every answer of `/api/v0/submissions` and `/api/v0/submissions/{id}` and the routes under it (and of a read by ref that is the waiting list's, [What a read by ref shows](#what-a-read-by-ref-shows)), `200` or a refusal, with `include` or without, sign-in on or off, carries `Cache-Control: private, no-store` (no shared cache keeps it, and no browser cache serves it again), `Vary: Cookie` (the answer depends on the session; any `Vary` the data API set is kept, with `Cookie` added) and `X-Content-Type-Options: nosniff`. The data API sets `Cache-Control: no-store` on its own; the app server replaces it there. Every other route's headers are the data API's own.

### The client

One function, `loadPending` in [`src/lib/pending.ts`](../../src/lib/pending.ts), makes the request, through the data API's own client (`submissions({ include: ["changes"] })`).

- It asks for `perPage=1000` and follows the pages to the end, **at most 5 pages: 5,000 suggestions**. Past that the map shows the first 5,000 and says so ([screens/pending.md](../screens/pending.md#the-filter)).
- `401`, `403`, an answer that is not the list (a server without the data API answers with the app's page), or a network failure: the map shows nothing about suggestions, as if there were none, and says nothing. Only a `200` shows anything.
- A suggestion with `changes: null` is kept: it counts in the filter's number, is on no place and is no suggested new place, and the map says how many such there are ([screens/pending.md § The filter](../screens/pending.md#the-filter)). The review list shows it as it shows every open suggestion.
- A place's panel reads `GET /api/v0/submissions/{id}`, the data API's own detail, once for each suggestion on that place, when the panel opens. A place with no suggestion makes no call.

### Suggested new places

A change that adds a record on the `resources` sheet at a path no place has is a suggested new place. Its pin needs the point the suggestion gives it, which the list does not carry. The map reads it from the data API's record route at the submission's branch:

`GET /api/v0/sheets/resources/records/{path}?ref=<the submission's ref>`

- **Only while the Pending suggestions filter is on.** With the filter off, no such call is made, on load or after: the pins are not drawn then. A suggested place's panel needs no point (it reads the suggestion's detail, as above), so opening it makes no such call either.
- **At most 4 at a time**, the rest waiting their turn.
- **Kept for the page's life**, in memory, by the submission's head `commit` and the path: the record a commit names never changes. Turning the filter off and on again reads the list again and no record already read; a suggestion with commits added since is read again. An answer that fails (an error status, a network failure) is not kept, and is asked again the next time the filter is turned on.
- The point is the record's `longitude` and `latitude`, both numbers; a record without them is not drawn and is not asked for again.
- **Who may make them:** the map makes them only once it has the list, so only for those who may read the waiting list, and a read at a submission's branch is decided by the waiting list's rule: see [What a read by ref shows](#what-a-read-by-ref-shows).

### What a read by ref shows

A suggestion's proposed records are the waiting list's content, however they are reached. The data API's reads take `?ref=` (the records list, one record, an attachment, the sheets list), and `GET /api/v0/refs/{ref}` says which commit a ref names. A ref can name a submission's branch (`refs/heads/gitsheets/submissions/main/<id>`, or `heads/gitsheets/…`, or `gitsheets/submissions/…`: the data API resolves all three), or its head commit by id (full, abbreviated to 7 characters, in either case), or any other ref the server keeps that points there. So the rule is by what the ref reaches, not how it is spelled:

- **Public:** no `ref`; a ref naming the bound branch (`main`, `heads/main`, `refs/heads/main`); a ref that resolves to a commit the bound branch's tip contains (its tip, any earlier commit of it, an accepted suggestion's commits once merged); a ref that resolves to nothing (the data API answers `400` or `404`, and shows nothing). Exactly as before, for anyone.
- **The waiting list's:** anything else, and any ref naming a submission's branch whatever it resolves to. With sign-in off, anyone, as the waiting list. With sign-in on, decided by the waiting list's rule ([Who sees it](#who-sees-it)): the server's own computer or a signed-in person with the review role; otherwise `401` signed out, `403` without the role or when the role cannot be checked, with the list's messages.
- When it cannot be told (git fails), the read is the waiting list's: it fails closed.
- The data API hands `authorize` the `ref` as the request wrote it; the app server resolves it with the same backend the data API resolves it with, and asks git whether the bound branch's tip contains the commit. A commit found there is kept in memory, since the branch only moves forward.
- **Headers:** an answer to a read at a ref that is the waiting list's carries the private headers of [The request](#the-request) (`Cache-Control: private, no-store`, `Vary: Cookie`, `nosniff`), sign-in on or off. A public read's headers are the data API's own.

The map's own reads by ref ([Suggested new places](#suggested-new-places)) are made only by those who may read the list, so they are answered.

### Freshness

- The list is read when the map loads and each time the filter is turned on. The panel's details are read each time a place's panel opens. A suggested new place's point is read once for its head commit, while the filter is on. There is no timer and no polling.
- A suggestion accepted or rejected on GitHub (its pull request merged or closed, [pull-requests.md](pull-requests.md)) leaves the server's list at the server's next fetch, `PHLASK_DATA_SYNC_INTERVAL` (60 seconds by default) at most, and leaves the map at the visitor's next load, or the next time they turn the filter on, after that. With sync off, a suggestion leaves when a maintainer accepts or rejects it on the server, and the map follows at its next load.

## Principles

**Local:**

- **The waiting list's rule, once.** The map's request is the waiting list's own route; a test holds `include=changes` to the plain list's answer in every state.
- **Paths, not contents, for the whole map.** The one request for the map says which records are touched; contents are read for the place a person opens, and points only for the suggested new places the filter draws.
- **Nothing about the sender.** The map shows no actor, author or committer, and no time beyond when it was sent; the list's `actor` is anonymous for every suggestion and goes no further than the list.
