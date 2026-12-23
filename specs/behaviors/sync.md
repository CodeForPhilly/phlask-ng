# Behavior: Syncing the data with its upstream

## Rule

With `PHLASK_DATA_SYNC=on`, the app server keeps its data clone and the data repository's upstream in step, all the time. Every suggestion, accept and reject is pushed to the upstream as soon as it is committed, and the server fetches the upstream when it starts and every minute, so what a person does in the data repository (merging a suggestion's branch, deleting one, pushing to the branch) reaches the map. Losing the server's volume then loses only what had not been pushed yet.

Sync is off by default. With it off, the server behaves exactly as v0.1.0 did: it commits to its clone and never pushes or fetches ([suggestions.md § Publishing](suggestions.md#publishing)).

Sync never force-pushes, never rewrites a branch, and never deletes a branch on the upstream that the server did not put there. A push that fails never fails the request that made the commit: the commit is in the clone, the push is retried, and the failure is shown.

## Applies To

- The app server (`bun run start`, and so the image and the Kubernetes base): [`server/data-sync.ts`](../../server/data-sync.ts), started by [`scripts/serve.ts`](../../scripts/serve.ts).
- The settings, [`server/settings.ts`](../../server/settings.ts).
- The status answer `/syncz` and the review screens' note ([screens/review.md](../screens/review.md)).
- With `PHLASK_DATA_PULL_REQUESTS=on`, a pull request on GitHub for each suggestion's branch: [pull-requests.md](pull-requests.md).
- Not the dev server (`bun run dev`) or `vite preview`: they never push. Each says so when it starts with sync turned on. Not the static site.

## Details

### Settings

| Setting | Values | Default |
| --- | --- | --- |
| `PHLASK_DATA_SYNC` | `off` or `on` | `off` |
| `PHLASK_DATA_SYNC_INTERVAL` | Seconds between fetches, a whole number. `0` turns the timer off: the server then fetches only when it starts and before each accept | `60` |

- `PHLASK_DATA_SYNC=on` needs `PHLASK_DATA_UPSTREAM`. With no upstream (the sample data) it is a settings error at start, so sync is never silently off.
- `PHLASK_DATA_SYNC_INTERVAL` set while sync is off is a settings error, for the same reason. Any value but `off`, `on` or a whole number of seconds is a settings error.
- The names follow the other data settings (`PHLASK_DATA_*`). The interval is in seconds because that is what a person writes in a ConfigMap.

### What is synced

Only these branches, and only for the branch the server serves (`PHLASK_DATA_REF`, written `<branch>` below):

| Branch | What it is |
| --- | --- |
| `refs/heads/<branch>` | The data the map shows |
| `refs/heads/gitsheets/submissions/<branch>/<id>` | One suggestion each. The name is the data API's own (`gitsheets-api`, `dist/src/backend/submissions.js`, `prefixOf`); `<id>` is 20 hex digits |
| `refs/heads/phlask-ng/diverged/<branch>` | Made by the server only when the branch has diverged (below) |

Other branches on the upstream are never written, and other branches in the clone are never pushed.

The server remembers what it last saw on the upstream in remote-tracking refs (`refs/remotes/origin/…`) in the clone, and fetches into a refs namespace of its own (`refs/phlask-ng/fetched/…`) so it can tell what changed on the upstream since. Both live in the volume.

### Pushing: every write, at once

After each write that commits, the server starts a push, without making the visitor wait for it:

| On the server | On the upstream |
| --- | --- |
| A suggestion is sent | Its branch is pushed |
| A suggestion is accepted | `<branch>` is pushed. The suggestion's branch stays as it is, on both sides: the data API keeps it after an accept and reads it as accepted, because its head is now in `<branch>`'s history (`isAncestor(head, tip)`, `submissions.js`, `build`). It is not pushed again, since it did not change |
| A suggestion is rejected | Its branch is deleted. The data API deletes the local branch on a reject (`update-ref -d`, `submissions.js`, `reject`), and the server mirrors that. The delete names the commit the server last saw there (`--force-with-lease=<ref>:<commit>`, on a delete only), so a branch someone has since added to is kept |

- **Never forced.** Every push of a branch moves it forward only; git refuses anything else and the server never asks it not to. The one conditional option, `--force-with-lease`, is used only on a delete, where it makes the delete *safer* (it happens only if the branch is still where the server saw it).
- **A suggestion already in `<branch>`** (accepted while its own push was still waiting) is not pushed on its own: it travels with `<branch>`.
- **The request never fails for the push.** The visitor's answer depends on the local commit only. A push that fails is logged, counted as waiting, and retried on the next write and the next fetch, until it succeeds. Nothing is ever dropped from the clone because a push failed.
- **An accept fetches first.** Before an accept, the server fetches the upstream (as below), so an accept made on the server lands on top of anything merged in the data repository a moment before, rather than diverging from it. If the fetch fails the accept still goes ahead.

### Fetching: the server follows the upstream

When it starts, every `PHLASK_DATA_SYNC_INTERVAL` seconds, and before each accept, the server fetches `<branch>` and every `gitsheets/submissions/<branch>/*` branch from the upstream, then brings each branch in step. "Seen" means what the server last saw on the upstream; "local" what its clone has.

**`<branch>`:**

| Upstream compared with local | The server |
| --- | --- |
| The same | Nothing |
| Ahead (a person merged or pushed there) | Fast-forwards local to it. The map shows it at its next load |
| Behind (the server accepted something) | Pushes local |
| Both have commits the other lacks | Diverged: below |

**Each suggestion's branch:**

| Upstream | Local | The server |
| --- | --- | --- |
| Has it, never seen before | Lacks it | Copies it in: a suggestion made elsewhere, or by an earlier volume, appears in the review list |
| Has it, as last seen | Lacks it (rejected here) | Deletes it on the upstream (the reject's delete, retried) |
| Has it, changed since last seen | Lacks it | Copies it in again: someone added to it after the reject, so it is back for review |
| Lacks it, had it when last seen | Has it, as seen | Deletes the local branch: deleting a suggestion's branch in the data repository rejects it |
| Lacks it, never seen | Has it | Pushes it, unless it is already in local `<branch>` (accepted) |
| Lacks it, had it when last seen | Has it, with commits since | Pushes it |
| Ahead | Has it | Fast-forwards local: commits a person added there show in the review |
| Behind | Has it | Pushes local |
| Both have commits the other lacks | | Leaves both, and reports the branch as diverged |

### Accepting in the data repository

With sync on, a maintainer who is not on the server's machine accepts a suggestion by merging its branch, `gitsheets/submissions/<branch>/<id>`, into `<branch>` in the data repository: on GitHub, by opening a pull request from that branch and merging it with **Create a merge commit**. At its next fetch the server fast-forwards `<branch>`, and the suggestion's head is then in `<branch>`'s history. That ancestry is exactly what the data API reads as accepted, the same as an accept on the server leaves: the suggestion leaves the open list and the map shows the change.

- The branch itself: GitHub keeps it unless it is deleted after the merge (by hand or by the repository's "Automatically delete head branches"). Kept, the server keeps its copy too, read as accepted. Deleted, the server deletes its copy at the next fetch; the change stays in `<branch>`.
- **Squash and merge, and Rebase and merge, are not an accept.** They write new commits, so the suggestion's own commit never enters `<branch>`: the change reaches the map, but the suggestion stays listed as open. Delete its branch then, which rejects it.
- **Rejecting in the data repository** is deleting the suggestion's branch (closing its pull request with "Delete branch", or by hand). With `PHLASK_DATA_PULL_REQUESTS=on` the server opens each suggestion's pull request itself, and closing it without merging is enough: the server deletes the branch ([pull-requests.md § Closing on GitHub rejects](pull-requests.md#closing-on-github-rejects)).
- Who may accept on the server is unchanged ([suggestions.md § Who may do what](suggestions.md#who-may-do-what)): only a request from the server's own machine. Accepting in the data repository needs write access to it, which is GitHub's rule, not the server's. Sync is not a sign-in.

### When the branch diverges

If `<branch>` has commits on the upstream that the server lacks *and* the server has accepted changes the upstream lacks, the server:

1. **Stops pushing and fast-forwarding `<branch>`.** It never merges or rebases it on its own.
2. **Keeps serving**, from its own `<branch>`. Suggestions are still taken and pushed. Accepts on the server still commit locally.
3. **Pushes its own `<branch>` to `phlask-ng/diverged/<branch>`** on the upstream (forward only), so the accepted changes are not only in the volume. Later accepts move it forward.
4. **Reports it**: `/syncz` says `diverged`, and the log says so at every fetch.

A person resolves it by merging `phlask-ng/diverged/<branch>` into `<branch>` in the data repository (a pull request, merged with a merge commit). At the next fetch the upstream is ahead of the server again, the server fast-forwards, and it deletes `phlask-ng/diverged/<branch>` (with a lease on the commit it pushed there).

A diverged suggestion branch is left on both sides and reported, the same way, until a person brings one in line with the other.

**Why not merge or rebase.** The `gitsheets` library's `sync` would rebase: it replays each local commit onto the upstream as a new single-parent commit (gitsheets `specs/behaviors/push-sync.md`, "Sync", the `rebased` row), and says it is not for a branch whose commits have extra parents. An accept is a two-parent merge commit; replayed, it loses the parent that names the suggestion, so every suggestion accepted on the server would read as open again, and its record change would appear twice in history. The library's sheet-aware `merge` could join the two sides without that loss, but it would write a merge commit onto the map's data that no person reviewed, on the server's own judgment. The data API's own GitHub mirror stops in the same case, for the same reason: it pushes and fast-forwards nothing until a person merges one side into the other with git.

### When pushing fails

| What went wrong | `/syncz` `problem` | Then |
| --- | --- | --- |
| The upstream refused the push for permission (a read-only deploy key, a protected branch, a read-only path) | `the key cannot write` | Retried; the clone keeps everything; fix the key's access |
| The SSH key was refused altogether | `the key was refused` | Retried |
| The upstream could not be reached (network, DNS, timeout, a path that is gone) | `the upstream cannot be reached` | Retried |
| The upstream's branch has moved (not a fast-forward) | `the upstream has changes the server has not fetched yet` | The next fetch brings them in, then the push is made, or the branch is diverged |
| Anything else | `the push failed` | Retried |

Each failure is a log line: the branch, the problem, and git's own message with any credentials in a URL hidden. Git never prompts: `GIT_TERMINAL_PROMPT=0`, and with a deploy key SSH runs in batch mode ([deployment.md § Settings](../deployment.md#settings)). Each network command is stopped after 20 seconds. After a failure that is not about one branch (permission, a key, the network), the rest of that pass waits for the next retry rather than repeating the same failure for every branch.

### Status: `/syncz`

`GET /syncz` (and `HEAD`), outside `/api`, under any `Host`, like the probes ([deployment.md § Health](../deployment.md#health)). It is JSON, `cache-control: no-store`, and carries no records, no paths on disk and no git messages:

```json
{
  "sync": "on",
  "branch": "main",
  "state": "pending",
  "problem": "the key cannot write",
  "lastPushAt": "2026-12-22T15:04:05Z",
  "lastFetchAt": "2026-12-22T15:04:00Z",
  "lastErrorAt": "2026-12-22T15:04:06Z",
  "pending": 2,
  "diverged": [],
  "pullRequests": "off",
  "pullRequestsPending": 0,
  "pullRequestProblem": null,
  "lastPullRequestAt": null,
  "pullRequestCredential": null
}
```

- `state`: `ok` (nothing waiting, last pass clean), `pending` (refs waiting to be pushed or deleted), `failing` (the last pass failed and nothing is known to be waiting, such as a failed fetch), `diverged` (a branch has diverged; `diverged` lists them).
- `pending`: how many branches on the upstream are behind the server's (to push or to delete).
- `problem`: the last pass's problem, one of the phrases above, or `null`.
- Times are ISO 8601 in UTC, or `null` when it has not happened since the server started.
- `pullRequests` and the four fields after it: the pull requests for each suggestion ([pull-requests.md § Status](pull-requests.md#status)). `state`, `problem` and `pending` are about git alone.
- With sync off: `{ "sync": "off" }`.

`/readyz` does not change with sync: a server that cannot push is still ready to serve. A probe should not take it out of service for a network problem it can wait out.

### Starting

- **A new volume** clones the upstream, which copies every branch it has, open suggestions included. So a server that lost its volume comes back with every suggestion that had been pushed, and every accept and reject.
- **An existing volume** is fetched and brought in step, as above, before the server starts listening. A fetch that fails at start is logged and shown, and the server starts anyway, from its clone.
- **Turning sync on for an existing volume** pushes every open suggestion the upstream lacks and copies in every one it has that the server lacks; the server has seen nothing on the upstream yet, so nothing is deleted on either side.
- `bun run data:pull` refuses to run with sync on: the server fetches by itself, and a second process moving the clone's branches under it is not safe.

### One writer

The server's writes and its own branch moves (fast-forwards, copies, deletes) take one lock, so a fetch never moves a branch in the middle of a write. Two servers syncing to the same upstream is not supported (one replica, [deployment.md](../deployment.md#the-data-folder)), though nothing is lost if it happens: each only ever moves branches forward.

## Principles

**Local:**

- **The clone commits first; the upstream gets a copy.** A write succeeds as soon as it is in the clone. Sync is how that copy reaches the upstream, never a condition for the write.
- **People's work on the upstream wins over the server's guesses.** The server fast-forwards to what people did, deletes only what it put there, and stops when it would have to choose.
- **Every failure is visible and nothing is dropped.** A failed push is retried until it succeeds, counted in `/syncz`, and logged each time.
