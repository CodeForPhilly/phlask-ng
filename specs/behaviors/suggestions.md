# Behavior: Suggestions and review

## Rule

A visitor, with no account, suggests a new place or a correction to a place. A suggestion is a **submission** in the data API (`gitsheets-api`): one commit on its own branch of the data repository, which does not change the data the map shows. A maintainer reviews it and accepts it (a merge commit onto the data branch, after which the map shows it) or rejects it (its branch is deleted).

The data API is the authority on what a valid record is. The app checks the same contract first, so a visitor sees mistakes before sending, but the API's answer always wins.

## Applies To

- The map page: the "Suggest a place" button, and "Suggest an edit" in a place's details ([screens/suggest.md](../screens/suggest.md)).
- The review screens at `/review` and `/review/<id>` ([screens/review.md](../screens/review.md)).
- The suggestions waiting, shown on the map to those who may read the waiting list ([pending.md](pending.md), [screens/pending.md](../screens/pending.md)).
- The servers that mount the data API: the dev server (`bun run dev`), `vite preview`, and the app server (`bun run start`).
- The static site, which has none of it.

## Details

### A new place

The app writes one `upsert` change on the `resources` sheet, as a submission, with an `Idempotency-Key` made once per form (a random UUID), so sending the same form twice makes one submission.

The record is built from the form and these values the app sets itself:

| Field | Value |
| --- | --- |
| `id` | A random integer from 1,000,000,000 to 9,999,999,999, drawn once per form in the browser; drawn again if a place the map loaded has it |
| `dateCreated` | Now, ISO 8601 in UTC (`2026-12-20T15:04:05Z`) |
| `lastModified` | Now, ISO 8601 in UTC with no offset (`2026-12-20T15:04:05`), as the contract's pattern requires |
| `version` | `1` |
| `source` | `{ type: "MANUAL" }` |
| `verification` | `{ verified: false, lastModified: <now, as dateCreated> }` |

**The record's path.** The resources sheet's path template is `${{ resourceType.toLowerCase() }}/${{ id }}`, and its config says the id alone is unique. The data API renders the path from the record; it has no hook that could choose an id on the server. So the browser chooses the id:

- Not the next free number: two suggestions waiting for review at once would take the same number, and two places of different types would then share an id without any check noticing (`water/1500`, `food/1500`).
- A random number in a range the old database's ids (a few thousand) never reach. Two suggestions colliding is about one chance in nine billion per pair. Were it to happen with a record of the same type, the review shows the change as a change to an existing place, not a new one, so a reviewer sees it.

### A correction

The app writes one `patch` change on the record's path: an RFC 7396 merge patch holding only the fields the visitor changed (a field cleared is `null`; a type's details object left empty is `null`), plus `lastModified` set to now. A form with no change sends nothing and says so.

- `resourceType` cannot change: it is part of the record's path, and the API refuses a patch that would move a record.
- Fields the form does not show (hours, providers, photos, Google Places id, the free-form food and forage tags, `verification`, `version`) are left as they are.
- Two corrections of the same place both set `lastModified`, so accepting the second conflicts with the first. The review shows the conflict before a maintainer tries; the second is then rejected and suggested again.

### What the form covers

Every field comes from the resources contract ([`contracts/phlask.me/resources/v1.json`](../../contracts/phlask.me/resources/v1.json)): its required list, its enumerations, its ranges and lengths. Labels come from [`src/lib/labels.ts`](../../src/lib/labels.ts); a value a contract adds without a label is shown made readable from its code.

- Always: type (`resourceType`), the pin (`latitude`, `longitude`), name, address, city, state, ZIP code, description, guidelines, who can use it (`entryType`), and whether it works (`status`: `OPERATIONAL` or `NONOPERATIONAL`; `HIDDEN` is a maintainer's decision and is not offered).
- For the type picked, its details object (`water`, `food`, `forage` or `bathroom`): a list of enumerated values is a set of checkboxes, an enumerated value a choice, a string a text box. A list whose values the contract leaves open (food and forage `tags`) is not offered in this version.
- City defaults to `Philadelphia` and state to `PA`, both editable; state is required by the contract.

Text is trimmed; an empty box means the field is absent, as the contract requires (records never hold empty strings, arrays or tables).

### Checking

Before sending, the app checks the record against the contract, with the keywords the contract uses (`type`, `required`, `enum`, `minLength`, `minimum`, `maximum`, `minItems`, `uniqueItems`, `pattern`, `format`). Each problem is shown next to its field, in plain words.

The API's `422` answers carry `issues`, each with a `path` into the record and the index of the change it belongs to (`change`). They are shown the same way: an issue of the form's one change whose path (or, for a missing required field, the field it names) is a field of the form is shown next to that field; any other is listed at the top of the form with the API's own message. The API reports a missing required field at the object that lacks it and names the field only in its message (JarvusInnovations/gitsheets#412), so the app reads the name from the message until the API reports it. A data repository may add rules of its own (a sheet's `[gitsheet.schema]`), so this happens even when the app's check passed.

### Who may do what

Two hooks in [`server/authorize.ts`](../../server/authorize.ts) decide for every server that mounts the API. `authorize` sees each request before its body is read and decides who may act:

| Action | Who |
| --- | --- |
| `read` of the map's data (no `ref`, or at the bound branch or a commit it contains) | Anyone, as `{ kind: "anonymous" }` |
| `read` of the list and details of open submissions, and of the data by a `ref` the bound branch has not reached, such as a submission's branch or head commit (the waiting list) | Anyone, as `{ kind: "anonymous" }`, with sign-in off (the default, and always on the dev server and `vite preview`). With sign-in on (the app server, `PHLASK_AUTH_PROVIDERS`), a request from this computer, or a signed-in person whose role on the data repository meets `PHLASK_AUTH_REVIEW_ROLE` ([sign-in.md § Who may see the waiting list](sign-in.md#who-may-see-the-waiting-list)) |
| `submit` | Anyone, as `{ kind: "anonymous" }`, when the spam checks below pass |
| `accept`, `reject`, `write` (direct writes) | Only a request from this computer: its connection comes from a loopback address (`127.0.0.1`, `::1`, `::ffff:127.0.0.1`), its `Host` is a loopback name (`localhost`, `127.0.0.1`, `[::1]`, any port), and its `Origin`, when it has one, is the same host and port. The actor is `{ kind: "person", slug: "local-maintainer" }` |

"A request from this computer" is the data API's own check (`isLocalRequest`, the checks its `localAuthorize` makes), not a copy of it. An anonymous actor is returned only for `read` and `submit`; the API never lets one accept or reject.

`beforeWrite` sees what a write would change, once its body is read: a submission whose changes touch any sheet but `resources` is refused with `403`. The data's policy already keeps other sheets from taking suggestions; this keeps the app's rule from depending on it.

Accepting and rejecting need no account and allow none: a maintainer reviews by running the app on their own computer. With sync on ([sync.md](sync.md)), a maintainer who is not on the server's machine accepts by merging the suggestion's branch in the data repository, and rejects by deleting it ([sync.md § Accepting in the data repository](sync.md#accepting-in-the-data-repository)); the server's own rule is the same either way. The `Host` and `Origin` checks stop a web page the maintainer visits from accepting through their browser (DNS rebinding, cross-site posts). Behind a proxy on the same machine every connection is loopback, so the `Host` check is what refuses those; such a deployment needs its own rule before it is used.

The app never sends a direct write (`POST /v0/records`).

### Spam and abuse

The API does not limit how often anyone submits, and does not screen content. Two cheap checks, made by `authorize` on `submit` from request headers (it runs before the body is read, so it cannot see the record):

- **Honeypot.** The form has a text box hidden from people and from screen readers. The app sends its value as `X-Phlask-Form-Trap` when it is not empty, and such a submission is refused.
- **Fill time.** The app sends the milliseconds since the form opened as `X-Phlask-Form-Age`. A submission without it, or with less than 3 seconds, is refused. The app waits out the rest of the 3 seconds before sending, so a quick person is never refused.

Both are refused with `403` and a plain message. They stop only scripts that fill the form blindly or post without reading the app; anyone who reads this spec can send the headers. **Not protected:** a person or script sending many suggestions, offensive or false content, and the size of the review queue. A reviewer is the only screen.

### The data's policy

A sheet takes submissions only when its config has a `[gitsheet.submissions]` table. The resources sheet's is:

```toml
[gitsheet.submissions]
mode = 'submission'
allow = ['create', 'update']
```

`create` lets a suggestion add a place and `update` lets it correct one; `delete` is not allowed. The providers sheet has no table and takes no writes. There is no `[gitsheet.attachments]` table, so the API refuses photos. The sample data has this config; the real data repository adopts it by a commit of its own.

When the data's resources sheet has no such table, the dev server says so when it starts, and the form says suggestions are turned off for this data when the API refuses with `sheet_not_writable`.

### Publishing

The API commits to the server's data clone. What happens next is the server's `PHLASK_DATA_SYNC` setting:

- **Off** (the default, and always for the dev server and `vite preview`): nothing is pushed. A submission, and an accepted change, stays in the clone until someone pushes it.
- **On** (the app server only): each submission's branch is pushed as soon as it is made; an accept pushes the data branch; a reject deletes the submission's branch on the upstream too. The server fetches the upstream at start and on a timer, so a suggestion merged or deleted in the data repository is accepted or rejected on the server as well. All of it is in [sync.md](sync.md).
- **On, with `PHLASK_DATA_PULL_REQUESTS=on`:** each suggestion's branch also gets a pull request on GitHub; merging it with a merge commit accepts, closing it without merging rejects ([pull-requests.md](pull-requests.md)).

Every commit names its author by a pseudonym at a no-reply address and carries nothing about the request:

- **A suggestion,** on the app server: the app's own name, `PHLASK_COMMIT_AUTHOR_NAME` and `PHLASK_COMMIT_AUTHOR_EMAIL` ([deployment.md § Settings](../deployment.md#settings)), by default `PHLASK map <phlask-map@noreply.invalid>`. Never the signed-in person, whoever sends it: a suggestion is anonymous ([sign-in.md](sign-in.md)). On the dev server and `vite preview`, whose commits are never pushed, the data API's own `Anonymous`.
- **An accept or a reject** on the server's own computer: `local-maintainer`.
- **The committer** of every commit the data API makes: the data API's own `gitsheets-api`.

The server also sets the same name and address as the data clone's `user.name` and `user.email` when it starts, so git and gitsheets never fall back to a made-up identity of their own (before v0.4.2, gitsheets logged `no commit author configured … falling back to Anonymous <anonymous@gitsheets.local>` at the first review check, the trial merge that makes no commit).

### The static site

The static site (`vite build --mode static`) has no API, so it takes no suggestions:

- The "Suggest a place" button opens a note: "Suggestions are not available on this static preview." There is no "Suggest an edit" in a place's details.
- `/review` and `/review/<id>` show the same note.
- The static build holds no code that calls a write route or the submissions routes.

### The app server

`bun run start` serves the built app (`dist/`, from `bun run build`) and the data API at `/api` from one origin, with the same `authorize`. It reads the same data settings as the dev server and makes the data clone the same way. It listens on `127.0.0.1` at port `4174` unless `HOST` or `PORT` says otherwise. Any path that is not a file of the build and not under `/api` answers with the app's `index.html`, so links such as `/review/<id>` load.

It also answers `/healthz` and `/readyz` for probes, and `/syncz` with the sync's state ([sync.md § Status](sync.md#status-syncz)), under any `Host`, with no data. Running it in a container and on a cluster is [deployment.md](../deployment.md).

### Where the API is

The app calls the API at `/api` on its own origin. `VITE_API_ORIGIN`, set when building in `api` mode, puts another origin in front (`https://data.example.org` makes it `https://data.example.org/api`). The API sends no CORS headers, so a separate origin works only once the server in front of it adds them; serving the app and the API from one origin, as `bun run start` does, needs none.

## Principles

**Local:**

- **The data repository is the authority.** The app checks what the contract says so people see mistakes early, but never refuses what the API would take on the app's own rules, and always shows what the API refused.
- **Honest over clever.** Every protection is described as exactly as strong as it is. A check that a script can skip is called weak, and what is not protected is written down.
- **No accounts for suggesting.** A visitor suggests with no sign-in, and a signed-in person's suggestion is as anonymous as anyone's. Sign-in ([sign-in.md](sign-in.md)), when it is on, decides who sees the waiting list; until the next release, the only person trusted to accept or reject on the server is the one at the keyboard of the machine that runs it.
