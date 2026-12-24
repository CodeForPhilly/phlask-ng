# Behavior: Suggestions waiting, on the map

## Rule

Whoever may read the waiting list ([suggestions.md § Who may do what](suggestions.md#who-may-do-what)) also sees, on the map, which places have suggestions waiting and what they would change. Nobody else is sent anything about them. The map learns it in **one** request for the whole map, which says, for each open suggestion, which records it changes and nothing of their contents; a place's panel then reads the detail of only the suggestions on that place, with the data API's own route.

## Applies To

- The app server (`bun run start`): the route below, in [`server/pending.ts`](../../server/pending.ts), mounted by [`server/app-server.ts`](../../server/app-server.ts).
- The map ([screens/pending.md](../screens/pending.md)).
- **Not the dev server or `vite preview`:** they mount the data API through the package's Vite plugin, which takes no route of the app's own. The map there asks, gets the app's page back, and shows nothing about suggestions, as with sign-in off it shows no account control.
- **Not the static site:** its build has none of this code and makes no new request ([suggestions.md § The static site](suggestions.md#the-static-site)).

## Details

### Who sees it

Exactly who may read the waiting list (`GET /api/v0/submissions`), decided by the same function, so the two cannot drift:

| The server | Who gets the suggestions | Everyone else |
| --- | --- | --- |
| Sign-in off (the default) | Anyone: the waiting list is open to anyone with sign-in off, and the map follows the same rule | (nobody) |
| Sign-in on | A request from the server's own computer, or a signed-in person whose role on the data repository meets `PHLASK_AUTH_REVIEW_ROLE` (default `read`) | `401` signed out, `403` signed in without the role or when the role cannot be checked, each with the list's own message |

The choice for sign-in off is consistency: the list, the detail and this route answer the same people. A deployment that wants the waiting list private turns sign-in on, and then the map's marks are private too.

Nothing about who sent a suggestion is in the route's answer, the detail the panel reads, or the page: the route leaves out `actor`, and the panel shows no actor, author or committer.

### The route

`GET /api/phlask/v0/submissions-with-changes` (and `HEAD`), on the app server. Under the app's own path, not `/api/v0/`, so it cannot be taken for the data API's.

The data API's list (`GET /api/v0/submissions`) says which suggestions are open but not which records each changes; its detail says that and much more (each record before and after, and a trial merge). The upstream form proposed for the data API is `GET /v0/submissions?include=changes`; until it exists, this route answers exactly that shape:

```json
{
  "target": "refs/heads/main",
  "total": 2,
  "submissions": [
    {
      "id": "60dc53a5c6ca7acd9126",
      "ref": "refs/heads/gitsheets/submissions/main/60dc53a5c6ca7acd9126",
      "target": "refs/heads/main",
      "status": "open",
      "commit": "…",
      "base": "…",
      "created": "2026-12-24T15:04:05Z",
      "subject": "Suggest an edit to Example Square bottle filler (water/101)",
      "sheets": ["resources"],
      "pullRequest": { "number": 12, "url": "https://github.com/…/pull/12", "state": "open" },
      "changes": [{ "sheet": "resources", "path": "water/101", "status": "modified" }]
    }
  ]
}
```

- Each submission is the list's, less `actor` (nothing about the sender), plus `changes`: for each record it changes, `sheet`, `path` and `status` (`added`, `modified`, `deleted`, `renamed`). No record's contents, no check.
- **One addition the upstream form would not have:** a change that adds a record on the `resources` sheet also carries `point`, `[longitude, latitude]` from the suggested record, when it has both as numbers. The map needs it to draw a suggested new place without reading that suggestion's detail; it is where the suggestion would put a public pin, and says nothing about the sender.
- `pullRequest` is there when the server opens pull requests ([pull-requests.md § The review screens](pull-requests.md#the-review-screens)), as on the list.
- **Paging** as the list's: `page` (default 1) and `perPage` (default 100, at most 1000), newest first, `total` all open suggestions. A value out of range is `400`.
- `GET` and `HEAD` only; anything else is `405`.

**Headers** on every answer, `200` or a refusal: `Cache-Control: private, no-store` (no shared cache keeps it, and no browser cache serves it again), `Vary: Cookie` (the answer depends on the session), `X-Content-Type-Options: nosniff`. A `200` is `application/json`; a refusal is `application/problem+json` in the data API's shape (`type`, `title`, `status`, `code: "not_authorized"`, `detail`), with the status and the message the list would give.

### What it costs

The route reads the list in-process (the data API's backend, not over HTTP) and, for each open suggestion, which records it changes: the backend's detail, in-process. Each submission's answer is kept in memory, keyed by the submission's head commit, which never changes for that answer (a commit's tree is fixed); a suggestion with commits added gets a new key. So a list of N open suggestions costs N reads once, and none after while they stay as they are. Entries whose commit is no longer an open suggestion's head are dropped at each request. Nothing is kept on disk; a restart reads them again.

### The client

One function, `loadPending` in [`src/lib/pending.ts`](../../src/lib/pending.ts), makes the request. When the data API takes `?include=changes`, switching is a change to the path in that one function.

- It asks for `perPage=1000` and follows the pages to the end, **at most 5 pages: 5,000 suggestions**. Past that the map shows the first 5,000 and says so ([screens/pending.md](../screens/pending.md#the-filter)).
- `401`, `403`, an answer that is not JSON (the dev server's page), or a network failure: the map shows nothing about suggestions, as if there were none, and says nothing. Only a `200` shows anything.
- A place's panel reads `GET /api/v0/submissions/{id}`, the data API's own detail, once for each suggestion on that place, when the panel opens. A place with no suggestion makes no call.

### Freshness

- The list is read when the map loads and each time the filter is turned on. The panel's details are read each time a place's panel opens. There is no timer and no polling.
- A suggestion accepted or rejected on GitHub (its pull request merged or closed, [pull-requests.md](pull-requests.md)) leaves the server's list at the server's next fetch, `PHLASK_DATA_SYNC_INTERVAL` (60 seconds by default) at most, and leaves the map at the visitor's next load, or the next time they turn the filter on, after that. With sync off, a suggestion leaves when a maintainer accepts or rejects it on the server, and the map follows at its next load.

## Principles

**Local:**

- **The waiting list's rule, once.** The route asks the function the data API's `authorize` asks; a test holds the two to the same answer in every state.
- **Paths, not contents, for the whole map.** The one request for the map says which records are touched; contents are read for the place a person opens.
- **Nothing about the sender.** No actor, no author, no time beyond when it was sent.
