# Screen: Review suggestions

## Route

- `/review`: the open suggestions.
- `/review/<id>`: one suggestion.

In the static build both show the note in [behaviors/suggestions.md § The static site](../behaviors/suggestions.md#the-static-site).

## Data Requirements

From the data API: `GET /v0/submissions` (the list) and `GET /v0/submissions/{id}` (the detail: each record before and after, `check`, and `pullRequest` when the server opens pull requests). Both are reads, open to anyone ([behaviors/suggestions.md § Who may do what](../behaviors/suggestions.md#who-may-do-what)). Accepting and rejecting are `POST /v0/submissions/{id}/accept` and `/reject`.

From the server, outside the API: `GET /syncz`, only to know whether sync is on ([behaviors/sync.md § Status](../behaviors/sync.md#status-syncz)). When it cannot be read (the dev server answers it with the app's page; another origin sends no CORS headers), sync is taken to be off.

## Display Rules

### The list

- A heading, "Suggestions to review", and a link back to the map.
- A line saying that only a maintainer running the app on their own computer can accept or reject, for now. With sync on, a second sentence: "A maintainer can also accept one by merging its branch in the data repository, or reject it by deleting the branch."
- One row per open submission, newest first: its subject, when it was sent, and whether it adds a place or changes one when the subject says so. Each row is a link to its detail.
- No open submissions: "Nothing to review."
- The list's loading and error states, with a "Try again" button.

### The detail

- The subject, when it was sent, its id, and a link back to the list. With sync on, also its branch (`gitsheets/submissions/<branch>/<id>`), so a maintainer can find it in the data repository. When the submission carries a `pullRequest` (pull requests on, [behaviors/pull-requests.md](../behaviors/pull-requests.md#the-review-screens)), after the branch: "pull request #<number>", a link to its address.
- For each record it changes: whether it is a new place or a change to one, its path, and a table of fields:
  - New place: every field the record has, with its value.
  - Change: only the fields that differ, each with its value before and after.
  - Fields are named with the form's labels, nested fields by their parent too ("Water: kind of tap"); codes are shown with their labels; a field with no value shows "none".
  - Fields the app sets itself (id, dates, version, source, verification) are listed after the others.
- A small map with the pin: the suggested point, and for a change that moves it, the old point too, each marker labelled in text ("before", "after") as well as by colour.
- What an accept would find now (`check`):
  - Ready: "Ready to accept: no conflicts, and the record passes the data's rules."
  - Conflicts: each conflicting field, with "Another change to this field was accepted since this suggestion was made. Reject it, and suggest it again if it is still needed."
  - Issues: each issue's field and message.
- An optional note for the accept ("Message for the record") and an optional reason for the reject, then **Accept** and **Reject** buttons. Accept is disabled when the check is not ready.
- When the API refuses `accept` or `reject` with `403`: "Reviewing needs a maintainer running the app on their own computer for now. This server only lets someone on the computer it runs on accept or reject suggestions." With sync on, followed by: "You can also accept this suggestion by merging its branch in the data repository, or reject it by deleting the branch." The detail stays as it was.
- Other refusals (`409 merge_conflict`, `422`, `409 submission_not_open`, `404`): the reason in plain words, and the check is loaded again.
- After an accept: "Accepted." with links to the place on the map and back to the list. After a reject: "Rejected." with a link back to the list.

## Actions

- **Accept**: `accept` with the message, if any. Asks for no confirmation: the accept is a merge commit that can be reverted in the data repository.
- **Reject**: `reject` with the reason, if any. Asks to confirm, because a rejected submission's branch is deleted.
- **Try again** on a loading error.

## Navigation

From the map (a "Review suggestions" link in the map's corner, dev and app server only), to the list, to a detail, back to the list, and from an accepted place to the map at that place (`/?place=<path>`), which loads the data again and shows it.

## Principles

**Local:**

- **Show the reviewer exactly what lands.** The table shows the record as the API holds it, codes and all behind their labels, not a summary of the form.
- **Refusals are explained, not hidden.** The buttons show even where the server will refuse them, and the refusal says why.
