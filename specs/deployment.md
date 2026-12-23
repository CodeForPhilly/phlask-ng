# Deployment: the app server in a container

## Rule

The app server (`bun run start`, [behaviors/suggestions.md § The app server](behaviors/suggestions.md#the-app-server)) runs as one container image, `ghcr.io/codeforphilly/phlask-ng`, and can be deployed to Code for Philly's Kubernetes sandbox cluster from the kustomize base in [`deploy/kustomize/base/`](../deploy/kustomize/base/). The image runs the same server the same way a checkout does: the same settings, the same data clone, the same rule for who may do what. Nothing about running in a cluster loosens that rule.

## Applies To

- [`Dockerfile`](../Dockerfile) and [`.dockerignore`](../.dockerignore): the image.
- [`.github/workflows/container-publish.yml`](../.github/workflows/container-publish.yml): publishing it.
- [`deploy/kustomize/base/`](../deploy/kustomize/base/): the Kubernetes objects.
- The app server's health answers and the data settings for a private upstream, which a checkout has too.

## Details

### The image

- Built in stages from the Bun base image of the version in `.tool-versions`, pinned by version. The last stage holds only what the server needs: Bun, `git`, an SSH client, `tini`, CA certificates, the built app (`dist/`), the server's sources, the contracts (the sample data is built from them), and the production packages.
- Runs as a user that is not root, by number (`1000:1000`), so a cluster can check it.
- Its command is the server's entry point, `bun scripts/serve.ts` (what `bun run start` runs), under `tini`, so a stop signal reaches the server and it closes cleanly.
- Holds no `.env`, no data clone, no key and no token. Settings come from the environment.
- Works with a read-only root filesystem when `/tmp` and the data folder are writable.

Defaults baked in:

| Setting | Value | Why |
| --- | --- | --- |
| `HOST` | `0.0.0.0` | A container is reached from outside itself |
| `PORT` | `4174` | The server's own default |
| `PHLASK_DATA_DIR` | `/data` | The volume |

### Settings

The server reads the settings it reads in a checkout ([README: Settings](../README.md#settings)), and more for a private upstream, sync and pull requests:

| Setting | Meaning | Default |
| --- | --- | --- |
| `PHLASK_DATA_UPSTREAM` | The data repository: a URL or a path | unset: the invented sample data, built in the data folder |
| `PHLASK_DATA_REF` | Its branch | `main` |
| `PHLASK_DATA_DIR` | Where the data clone lives | `/data` in the image |
| `HOST`, `PORT` | Where the server listens | `0.0.0.0`, `4174` in the image |
| `PHLASK_ALLOWED_HOSTS` | Host names served besides the loopback names, comma-separated | none: every public request is refused until the deployment names its host |
| `PHLASK_DATA_SSH_KEY` | Path to a private SSH key file for the upstream | unset: git signs in as it otherwise would (a public or local upstream needs nothing) |
| `PHLASK_DATA_SSH_KNOWN_HOSTS` | Path to a `known_hosts` file holding the upstream's host keys | GitHub's published host keys, shipped in [`server/github-known-hosts`](../server/github-known-hosts) |
| `PHLASK_DATA_SYNC` | `on` pushes every write to the upstream and follows it ([behaviors/sync.md](behaviors/sync.md)) | `off`: never pushes or fetches |
| `PHLASK_DATA_SYNC_INTERVAL` | With sync on, seconds between fetches; `0` turns the timer off | `60` |
| `PHLASK_DATA_PULL_REQUESTS` | With sync on, `on` opens a pull request on GitHub for each suggestion ([behaviors/pull-requests.md](behaviors/pull-requests.md)) | `off`: no call to GitHub's API |
| `PHLASK_DATA_GITHUB_TOKEN_FILE` | Path to a file holding the GitHub token for pull requests | unset |
| `PHLASK_DATA_GITHUB_API` | GitHub's API, for a test double | `https://api.github.com` |

**A private upstream signs in with an SSH deploy key**, not a token:

- When `PHLASK_DATA_SSH_KEY` is set, every git command the server and the `data:*` commands run uses that key and no other (`IdentitiesOnly`), no SSH config file, no prompt (`BatchMode`), and checks the host's key against `PHLASK_DATA_SSH_KNOWN_HOSTS` with `StrictHostKeyChecking=yes`. A host whose key is not in the file is refused. There is no setting that turns the check off.
- `PHLASK_DATA_SSH_KEY` set with an upstream that is not an SSH address (`git@host:…` or `ssh://…`), or with no upstream, is a settings error at start, so a key never silently goes unused.
- A key file that is missing when the clone is made stops the server with a message naming the setting and the path, never the key.
- **With `PHLASK_DATA_SYNC=on` the key needs write access** ("Allow write access" on the deploy key): the server pushes suggestions and accepted changes with it. A key without it still clones and fetches, and `/syncz` says `the key cannot write`. With sync off, keep the key read-only.
- Why a key and not a token: a deploy key is read-only (unless write access is given for sync) and reaches one repository; it belongs to the repository, not to a person's account; it does not expire under the server; and it is a file, so it never sits in the process environment, where every git child process would inherit it, nor in a URL, where git and the server's own messages would print it. The `Pages` workflow reads the same repository the same way.

**Pull requests need a token, and the token does nothing else.** A deploy key cannot open a pull request, so `PHLASK_DATA_PULL_REQUESTS=on` needs a GitHub token as well: a fine-grained token on the data repository alone with "Pull requests: Read and write" (and the "Metadata: Read-only" GitHub always adds), or an equivalent GitHub App token. Git keeps using the deploy key: the token goes to GitHub's pull requests API only, never to git, so it needs no Contents access and cannot change the data. It is a file (`PHLASK_DATA_GITHUB_TOKEN_FILE`), for the same reasons the key is, read again before each pass so a rotated Secret is picked up. It is never logged, never in `/syncz` and never in an error; anything shaped like a GitHub token is redacted from GitHub's messages before they are logged ([behaviors/pull-requests.md § Settings](behaviors/pull-requests.md#settings)).

**Nothing sensitive in logs.** The server logs the data's short name, branch and commit, and on a failed clone git's own message. A URL in any of its messages is shown without the user and password part (`https://***@host/…`), in case one was set in `PHLASK_DATA_UPSTREAM`. The key's contents are never read by the server; only `ssh` reads the file.

### The data folder

At start the server makes a bare clone of the upstream in `PHLASK_DATA_DIR` if there is none. With no upstream it first builds the sample repository there. What happens after that depends on `PHLASK_DATA_SYNC`. On a cluster the folder is a volume.

**With sync off** (the default), the server never fetches or pushes after the clone (as in a checkout):

- **Submissions and accepted changes exist only in this volume.** The API commits them to the clone and never pushes ([behaviors/suggestions.md § Publishing](behaviors/suggestions.md#publishing)).
- **Losing the volume loses every open suggestion and every accepted change not yet pushed by a person.** The next start clones the upstream again and serves it as it is upstream. With the sample data, the sample is rebuilt and nothing of value is lost.
- The clone shows the upstream as it was when the volume was first used. To bring in newer upstream data, a person runs `bun scripts/data.ts pull` in the container.

**With sync on** ([behaviors/sync.md](behaviors/sync.md)), the volume is a working copy of the upstream, not the only copy:

- Every suggestion, accept and reject is pushed as soon as it is committed, and the server fetches the upstream at start and every `PHLASK_DATA_SYNC_INTERVAL` seconds.
- **Losing the volume loses only what was waiting to be pushed** (`/syncz` counts it as `pending`): a suggestion sent while the upstream could not be reached or refused the key, an accept made while the branch was diverged and before its side branch was pushed. The next start clones the upstream, open suggestions included.
- People can accept a suggestion by merging its branch in the data repository, and the map follows.
- The volume holds the clone for one upstream. Pointing the deployment at another upstream stops the server at start with the advice to delete the clone, as in a checkout.
- One writer: one replica, replaced by stopping the old pod before the new one starts (`Recreate`), on a `ReadWriteOnce` volume.

### Health

Two answers, outside `/api`, for probes. Both answer `GET` and `HEAD` only, for any `Host` (a probe names the pod's address, which the host check would refuse), and carry no data:

| Path | Answers `200` when | Otherwise |
| --- | --- | --- |
| `/healthz` | The server is answering. It reads nothing. | (it does not answer) |
| `/readyz` | The data clone is readable: its branch resolves to a commit | `503` |
| `/syncz` | Always: JSON saying whether sync is on, and with it on its state, the last push and fetch, and how many branches wait to be pushed ([behaviors/sync.md § Status](behaviors/sync.md#status-syncz)) | (it does not answer) |

`/healthz` is for liveness and startup: a slow or broken data folder should take the pod out of service, not restart it in a loop. `/readyz` is for readiness; it does not depend on sync, since a server that cannot push can still serve. `/syncz` is for people and monitoring, not for probes. The data API's own `/api/v0/health` stays as it is, behind the host check.

### Who may do what, in a cluster

The rule is unchanged ([behaviors/suggestions.md § Who may do what](behaviors/suggestions.md#who-may-do-what)): anyone who reaches the server reads and suggests; only a request from the server's own loopback, under a loopback `Host`, accepts or rejects.

- **Through the public address, nobody can accept or reject.** Requests come through the cluster's gateway, from its address, under the public host name: both checks refuse them, and the review screen explains it. Moderator sign-in is later work.
- **Someone who can `kubectl port-forward` to the pod, or `kubectl exec` into it, can.** Those requests arrive on the pod's own loopback. On the sandbox cluster that is whoever holds the namespace's `deployment-admin` role. With sync off, that role is the only way to moderate a deployed copy.
- **With sync on, anyone with write access to the data repository can moderate there**: merging a suggestion's branch accepts it, deleting the branch rejects it ([behaviors/sync.md § Accepting in the data repository](behaviors/sync.md#accepting-in-the-data-repository)). With pull requests on, the server opens the pull request, and closing it without merging rejects ([behaviors/pull-requests.md](behaviors/pull-requests.md)). If the data repository lets its data branch change only through a pull request merged with a merge commit, accepting on the server cannot push, and GitHub is the place to accept. That is the way for maintainers who are not on the pod. It is GitHub's access rule, not a sign-in to the server, which still lets nobody review through the public address.
- **Reading is not limited, and it is not cheap.** Anyone who reaches the server can load the places and the list of open suggestions as often as they like, and both are computed afresh for every request. With 3,000 places and 40 open suggestions, one request for the list took about 5 seconds of a core, and 20 clients at once took the container to about 440 MiB. There is no rate limit or cache in front; the memory limit bounds the damage, and a pod that reaches it restarts with its volume intact.
- `PHLASK_ALLOWED_HOSTS` must name the deployment's public host name, or every public request is refused with `403`. Naming it lets the server answer that name; it gives requests under it no more than anonymous rights.

### The Kubernetes base

[`deploy/kustomize/base/`](../deploy/kustomize/base/) holds a `Deployment`, a `Service`, a `PersistentVolumeClaim` and a `ConfigMap`, labelled `app.kubernetes.io/name: phlask-ng`. Each file stands on its own (labels and selectors are written in it), because the cluster repository may pick files from the base and compose its own kustomization.

- **No** `Namespace`, `Gateway`, `HTTPRoute` or host name: the cluster repository owns them, and a host per branch is a decision made there.
- **The image tag** is set by the kustomization's `images:` entry, so the cluster repository pins a released tag.
- **Sync is off, and so are pull requests.** The ConfigMap carries a commented example of turning each on; sync needs the deploy key to have write access, pull requests a token.
- **The Secret** `phlask-data-deploy-key`, key `id_ed25519` (the private half of a deploy key on the data repository: read-only, or with write access for sync), is mounted at `/etc/phlask-data-deploy-key` and marked optional, so the base runs on sample data without it. It is not in this repository. A deployment that reads the private data sets `PHLASK_DATA_UPSTREAM` to the SSH address and `PHLASK_DATA_SSH_KEY` to `/etc/phlask-data-deploy-key/id_ed25519`, and seals the Secret for its cluster.
- **The container** runs as `1000:1000`, not root, with no privilege escalation, every capability dropped, a read-only root filesystem, the runtime's default seccomp profile, and no service account token. The volume is made writable for group `1000`.
- **The Secret** `phlask-data-github-token`, key `token` (a GitHub token with "Pull requests: Read and write" on the data repository alone), is mounted at `/etc/phlask-data-github-token` and marked optional, so the base runs without it. It is not in this repository. A deployment that opens pull requests sets `PHLASK_DATA_PULL_REQUESTS` to `on` and `PHLASK_DATA_GITHUB_TOKEN_FILE` to `/etc/phlask-data-github-token/token`, and seals the Secret for its cluster.
- **Probes:** startup and liveness on `/healthz`, readiness on `/readyz`.
- **Resources:** CPU and memory requests and a memory limit, sized from the measured idle and peak memory of the container (recorded in the base).
- **Volume:** `ReadWriteOnce`, on a storage class that keeps the disk when the claim is deleted, since the disk holds the only copy of the suggestions.

### Publishing the image

Pushing a tag `v*` builds the image and pushes `ghcr.io/codeforphilly/phlask-ng:<tag>` with the repository's own `GITHUB_TOKEN`. No other tag is pushed, so a published tag always means one build. Nothing else publishes it.

### Not built

- Moderator sign-in: until then, moderation needs access to the pod, or, with sync on, write access to the data repository.
- Backups of the volume. With sync on the upstream holds everything pushed; with it off, the volume is the only copy.
- Waking the sync from a webhook: the server fetches on its timer only, so a pull request merged or closed on GitHub reaches the server within one interval.
- More than one replica.
- A host name per branch, and preview addresses per push.

## Principles

**Local:**

- **The image is the checkout's server, not a second one.** Every setting and rule above is the server's own; the image only picks defaults.
- **Say what is at risk.** With sync off the volume is the only copy of the suggestions; with it on, what is waiting to be pushed is. The docs say so wherever the volume is described.
- **A credential is a file a person mounts.** Nothing in this repository, the image or the logs holds one.
