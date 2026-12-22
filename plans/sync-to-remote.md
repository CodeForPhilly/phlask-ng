---
status: in-progress
depends: [server-on-sandbox]
pr: null
specs:
  - specs/behaviors/sync.md
  - specs/deployment.md
  - specs/behaviors/suggestions.md
  - specs/screens/review.md
upstream-specs:
  - gitsheets:specs/behaviors/push-sync.md
awaits:
  - an image build and one end-to-end pass in a container (Docker was not usable here)
  - a pull request, review and merge
  - a trial on the sandbox cluster with a write deploy key on a copy of the data repository
---

# Plan: Sync the data with its upstream (v0.2.0)

## Scope

In: a setting, off by default, that makes the app server push every suggestion, accept and reject to the data's upstream at once and follow the upstream on a timer; accepting by merging a suggestion's branch in the data repository; divergence; failures that never fail a request and are retried and shown; `/syncz`; the review screens' note; the ConfigMap's commented example; the spec, the README, the version (0.2.0).

Out: a webhook to wake the sync; sign-in; pull requests opened by the server (the data API's GitHub mirror does that, with a token); more than one replica; backups; tagging the release; a deploy key with write access (a person makes it).

Asked by Chris Alfano, 2026-12-22: "there should be an option to turning on pushing/syncing and when that's on everything should be aggressively synced to the remote."

## Implements

- [specs/behaviors/sync.md](../specs/behaviors/sync.md): all of it.
- [specs/deployment.md](../specs/deployment.md): the two settings, the deploy key's write access, the data folder with sync on, `/syncz`, the base.
- [specs/behaviors/suggestions.md § Publishing](../specs/behaviors/suggestions.md#publishing), § Who may do what, § The app server.
- [specs/screens/review.md](../specs/screens/review.md): the note and the branch with sync on.

## Approach

1. **Spec** first: `specs/behaviors/sync.md`, and the lines in the other specs that said the server never pushes.
2. **Settings**: `PHLASK_DATA_SYNC` (`off`, `on`) and `PHLASK_DATA_SYNC_INTERVAL` (seconds, `0` off) in `server/settings.ts`, each refused when it would go unused.
3. **Sync**: `server/data-sync.ts`. Plain git against `origin` (the bare clone's own remote), a fetch into `refs/phlask-ng/fetched/…`, what was last seen in `refs/remotes/origin/…`, the three-way rules of the spec, pushes that only move forward, lease-guarded deletes, one lock shared with the API's writes (the backend is wrapped), a queue of passes, the status.
4. **Server**: `startAppServer` takes the sync, wraps the backend, answers `/syncz`, fetches before an accept; `scripts/serve.ts` makes it and runs the first pass before listening; `data:pull` refuses with sync on; the dev server says it does not sync.
5. **Review screens**: read `/syncz`; the note and the branch with sync on.
6. **Tests** on local bare repositories as the upstream, set to refuse anything but a fast-forward (`receive.denyNonFastForwards`), and a spy on every git command.
7. **Deploy files, README, version** 0.2.0.

## Validation

- [x] `bun run lint`, `bun run format:check`, `bun run typecheck` pass.
- [x] `bun run test` passes: 137 tests across 15 files (v0.1.0: 114 across 14).
- [x] `bun run build` and `bun run build:static` pass (the static build on a fresh sample; see Notes).
- [x] `kubectl kustomize deploy/kustomize/base` renders the same four objects, with no sync setting.
- [x] `bun scripts/serve.ts` (the image's command) end to end, outside a container, against a bare upstream over a file path with sync on and a 2-second interval: a synthetic suggestion `201` and its branch on the upstream within a second; a person's `--no-ff` merge of it pushed upstream; within one interval `main` fast-forwarded, the open list empty, the place `200`, `/syncz` `ok`, `pending` 0; `SIGTERM` stopped it.
- [ ] The image builds and the same pass runs in a container. Not run: this user cannot reach the Docker daemon (`permission denied` on `/var/run/docker.sock`).
- [ ] On the sandbox cluster, with a deploy key with write access on a copy of the data repository: a suggestion's branch appears there, a merge there reaches the map.

## Risks / unknowns

- **Squash and rebase merges on GitHub are not accepts.** The data API reads "accepted" by ancestry. Said in the spec and the README; the repository could allow only merge commits.
- **A write key on the pod.** With sync on, whoever can read the Secret can push to the data repository (forward only on a protected branch, anything otherwise). Branch protection on the data repository's `main`, allowing the deploy key, would bound it.
- **Public branches from the public.** Every suggestion becomes a branch in the data repository as soon as it is sent. No pull request is opened, so nobody is notified, but anyone who can read the repository sees it.

## Notes

- **The setting's name.** `PHLASK_DATA_SYNC` (`off`, `on`), as suggested, beside the other `PHLASK_DATA_*` settings; `PHLASK_DATA_SYNC_INTERVAL` in seconds (default 60, `0` no timer), since a person writes it in a ConfigMap. Each is refused at start when it would go unused, as `PHLASK_DATA_SSH_KEY` is.
- **What gitsheets-api does with a submission's branch.** Its name is `refs/heads/gitsheets/submissions/<branch>/<id>` (`node_modules/gitsheets-api/dist/src/backend/submissions.js` line 97, `prefixOf`). An accept merges and leaves the branch where it is; the submission reads `accepted` because its head is an ancestor of the target's tip (same file, line 253, `isAncestor(head, tip)` in `build`). A reject deletes the branch with a compare-and-swap on its head (line 573, `update-ref -d` in `reject`). The sync mirrors exactly that: nothing to push for a branch after an accept, a delete after a reject.
- **Why not the data API's GitHub mirror.** gitsheets-api 2.20.1 ships a mirror (`localBackend({ github })`) that pushes submission branches, opens pull requests and follows merges. It needs a GitHub token with Contents and Pull requests access and calls GitHub's API for every pull request; it cannot run on a deploy key, and it only takes an `https://` or local remote (`github/git-remote.js`, `parseRemote`), not SSH. The sync here is git alone, so it works with the deploy key the deployment already has and with any git host. Its rules follow the mirror's where they meet (forward-only pushes, a diverged target left for a person, an accepted submission not pushed on its own).
- **Why the divergence rule.** gitsheets `Repository.sync` replays local commits onto the remote as single-parent commits (gitsheets `specs/behaviors/push-sync.md`, the `rebased` row) and says it is not for branches with extra parents. An accept is a two-parent merge: replayed, the submissions accepted on the server would read open again. A sheet-aware `merge` would be safe for the records but would write a merge no person reviewed. So the server stops, keeps serving, carries its accepts on `phlask-ng/diverged/<branch>` and reports.
- **Fetching before an accept** keeps the common case (a merge on GitHub a moment before an accept on the server) from diverging at all; a test covers it.
- **One lock.** The API's write methods are wrapped (`DataSync.wrap`) so they and the sync's branch moves share one lock. The API's own write queue is keyed on the backend object and not exported, so the sync cannot join it; wrapping the backend puts the lock inside the queue's tasks, which needs nothing from the package.
- **No force.** Every push is `git push --porcelain -- origin <oid>:<ref>`; a delete is `--force-with-lease=<ref>:<oid> -- origin :<ref>`, the only lease, on a deletion refspec only. The test upstreams set `receive.denyNonFastForwards`, and a test checks every push the sync ran.
- **The worktree's own sample clone was stale.** `bun run build:static` failed on `.data/sample-data.git` from 2026-12-20, made before the contract marked latitude and longitude (`geometry_undeclared`); with a fresh `PHLASK_DATA_DIR` it passes. Not a change of this branch.
- **Validation counts** (2026-12-22): lint clean (61 files); format clean; types clean; `bun run test` 137 pass, 0 fail across 15 files: 3 new settings tests, 2 failure-wording tests, 1 base test, the `/syncz`-when-off checks in the app server test, and 17 sync integration tests.

## Follow-ups

- Tracked as: unchecked validation boxes above: the image pass in a container, the sandbox trial.
- Tracked as: README "Not built yet": waking the sync from a webhook; pull requests opened for each suggestion (the data API's mirror, with a token, would do it).
- Tracked as: plan risk "Squash and rebase merges": allow only merge commits on the data repository once sync is on.
- Tracked as: plan risk "A write key on the pod": branch protection on the data repository's `main` that allows the deploy key.
