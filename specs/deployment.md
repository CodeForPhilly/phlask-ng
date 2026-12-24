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
- The server's sources include the plain modules it imports from `src/lib`, copied as a folder. The image's build resolves every import reachable from the entry point and fails when one is missing, and CI builds the image and starts it on the sample data for every pull request. `v0.5.0` passed every test and its image would not start, because a new import's file was not in the image (2026-12-24).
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
| `PHLASK_COMMIT_AUTHOR_NAME` | The author of every suggestion's commit ([behaviors/suggestions.md § Publishing](behaviors/suggestions.md#publishing)): one line, no `<` or `>` | `PHLASK map` |
| `PHLASK_COMMIT_AUTHOR_EMAIL` | That author's address: one line, `local@domain`, no `<` or `>` | `phlask-map@noreply.invalid` |
| `PHLASK_PUBLIC_URL` | The server's public base URL: the sign-in callback, and the review link in pull requests | unset: the review link uses the first allowed host |
| `PHLASK_GITHUB_APP_ID`, `PHLASK_GITHUB_APP_PRIVATE_KEY_FILE` | With pull requests on, open them as the GitHub App instead of with the token file ([behaviors/pull-requests.md § The token, or the app](behaviors/pull-requests.md#the-token-or-the-app)) | unset |
| `PHLASK_AUTH_PROVIDERS` | `github`: sign-in to see the waiting list ([behaviors/sign-in.md](behaviors/sign-in.md)) | unset: sign-in off, the list open as in v0.3.0 |
| `PHLASK_AUTH_GITHUB_CLIENT_ID`, `PHLASK_AUTH_GITHUB_CLIENT_SECRET_FILE`, `PHLASK_AUTH_SESSION_SECRET_FILE` | The app's client id, and files holding its client secret and a session secret | unset |
| `PHLASK_AUTH_REVIEW_ROLE` | The least role on the data repository that sees the waiting list | `read` |
| `PHLASK_AUTH_ME_ORIGINS` | Origins allowed to read `/auth/me` from a browser | none |
| `PHLASK_AUTH_GITHUB_WEB` | GitHub's web address, for a test double | `https://github.com` |

**A private upstream signs in with an SSH deploy key**, not a token:

- When `PHLASK_DATA_SSH_KEY` is set, every git command the server and the `data:*` commands run uses that key and no other (`IdentitiesOnly`), no SSH config file, no prompt (`BatchMode`), and checks the host's key against `PHLASK_DATA_SSH_KNOWN_HOSTS` with `StrictHostKeyChecking=yes`. A host whose key is not in the file is refused. There is no setting that turns the check off.
- `PHLASK_DATA_SSH_KEY` set with an upstream that is not an SSH address (`git@host:…` or `ssh://…`), or with no upstream, is a settings error at start, so a key never silently goes unused.
- A key file that is missing when the clone is made stops the server with a message naming the setting and the path, never the key.
- **With `PHLASK_DATA_SYNC=on` the key needs write access** ("Allow write access" on the deploy key): the server pushes suggestions and accepted changes with it. A key without it still clones and fetches, and `/syncz` says `the key cannot write`. With sync off, keep the key read-only.
- Why a key and not a token: a deploy key is read-only (unless write access is given for sync) and reaches one repository; it belongs to the repository, not to a person's account; it does not expire under the server; and it is a file, so it never sits in the process environment, where every git child process would inherit it, nor in a URL, where git and the server's own messages would print it. The `Pages` workflow reads the same repository the same way.

**Pull requests need a token, and the token does nothing else.** A deploy key cannot open a pull request, so `PHLASK_DATA_PULL_REQUESTS=on` needs a GitHub token as well: a fine-grained token on the data repository alone with "Pull requests: Read and write" and "Contents: Read-only" (and the "Metadata: Read-only" GitHub always adds), or the GitHub App with the same. Git keeps using the deploy key: the token goes to GitHub's pull requests API only, never to git, so it needs Contents to read only (GitHub refuses to open a pull request whose branches the token cannot read: [The GitHub App](#the-github-app)) and cannot change the data. It is a file (`PHLASK_DATA_GITHUB_TOKEN_FILE`), for the same reasons the key is, read again before each pass so a rotated Secret is picked up. It is never logged, never in `/syncz` and never in an error; anything shaped like a GitHub token is redacted from GitHub's messages before they are logged ([behaviors/pull-requests.md § Settings](behaviors/pull-requests.md#settings)).

**The commit author is the app, never a person.** Suggestions are anonymous, so their commits are authored by the app: `PHLASK map <phlask-map@noreply.invalid>` unless a deployment names itself otherwise. The default address is on `.invalid`, a top-level domain reserved never to exist (RFC 2606, RFC 6761), so it is plainly no one's mailbox and mail to it goes nowhere; it is the same host the data API already uses for its no-reply addresses (`gitsheets-api@noreply.invalid`, `anonymous@noreply.invalid`). Do not set a person's name or address here: it would be on every suggestion, and a suggestion is not theirs. A value with a line break, `<` or `>`, or an address without `@`, is a settings error at start.

**Nothing sensitive in logs.** The server logs the data's short name, branch and commit, and on a failed clone git's own message. A URL in any of its messages is shown without the user and password part (`https://***@host/…`), in case one was set in `PHLASK_DATA_UPSTREAM`. The key's contents are never read by the server; only `ssh` reads the file.

**Sign-in and the app hold three more secrets,** each a file from a Secret, read once at start, never logged: the app's client secret, its private key, and a session secret. The app id and client id are not secret and go in the ConfigMap. Sessions are kept in memory: a pod restart signs everyone out, and nothing else is lost ([behaviors/sign-in.md § Sessions](behaviors/sign-in.md#sessions)).

### The GitHub App

One GitHub App, owned by the organization, installed on the data repository alone, does both sign-in and opening pull requests. [`deploy/github-app-manifest.example.json`](../deploy/github-app-manifest.example.json) registers it in one step with GitHub's manifest flow ([GitHub: Registering a GitHub App from a manifest](https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-from-a-manifest)). It asks for this release's permissions only:

| Permission | Why |
| --- | --- |
| Metadata: Read-only | Reading a person's role on the data repository |
| Contents: Read-only | Opening a pull request: GitHub checks that the app can read its head and base branches |
| Pull requests: Read and write | Listing, opening, commenting on and closing the suggestions' pull requests |

**Contents: Read-only, found on 2026-12-23.** v0.4.0's manifest asked for Metadata and Pull requests only. On the sandbox that day, `POST /repos/{owner}/{repo}/pulls` with the app's installation token was refused with `422 Validation Failed (not all refs are readable)`: GitHub will not open a pull request for a token that cannot read both branches. The manifest now asks for `"contents": "read"`, and the server's installation tokens are narrowed to Metadata (read), Contents (read) and Pull requests (write). Read only: the push itself still goes over SSH with the deploy key, and merging (Contents: write) is the next release. `/syncz` names the problem: `the app cannot read the branches (grant it Contents: read)` ([behaviors/pull-requests.md § Failures](behaviors/pull-requests.md#failures)).

**For an app already registered** without it: the app's owner adds "Contents: Read-only" on the app's settings page (**Permissions & events**, **Repository permissions**) and saves; the organization's owner then reviews and accepts the new permission on the installation (GitHub sends them a request; until it is accepted the installation keeps its old permissions, and the server's mint, which asks for Contents, is refused: `/syncz` says `the app is not granted the permissions it asks for (accept them on the installation)`). No restart is needed: the next pass mints a new token and opens what is missing.

No Contents write (git stays on the deploy key; merging is the next release), no events, and the webhook is off (`hook_attributes.active: false`). `request_oauth_on_install` is `false`: GitHub's page does not call it recommended, and with it on, GitHub sends the installer to the callback with no `state` the server made, so the callback would refuse it anyway. "Expire user authorization tokens" stays on (GitHub's default, and what GitHub recommends).

**To register and install it** (a person, with owner rights on the organization):

1. Copy the example and replace every `https://phlask.example.org` with the deployment's `PHLASK_PUBLIC_URL`. `callback_urls` must be exactly `<PHLASK_PUBLIC_URL>/auth/github/callback`. Keep `public: false`.
2. Save this as a local HTML file next to it, put the manifest's JSON in the `value` (or paste it into the box), open the file in a browser signed in to GitHub, and press the button:

   ```html
   <form action="https://github.com/organizations/ORGANIZATION/settings/apps/new?state=ANY-RANDOM-WORD" method="post">
     <textarea name="manifest" rows="20" cols="80">PASTE THE MANIFEST JSON HERE</textarea>
     <button type="submit">Create the GitHub App</button>
   </form>
   ```

   (`ORGANIZATION` is the organization's login.) GitHub shows the app's settings for a last look; create it.
3. GitHub redirects to the manifest's `redirect_url` (`<PHLASK_PUBLIC_URL>/github-app-registered`) with `?code=…&state=…`. The server has no route for it and shows the app's page (or, if it is not deployed yet, nothing loads); either is fine: check `state` is your word, and copy `code` from the address bar. Within one hour (GitHub's limit for the whole flow), exchange it, on your own computer:

   ```sh
   curl -sS -X POST -H 'Accept: application/vnd.github+json' \
     https://api.github.com/app-manifests/CODE/conversions > app.json
   ```

   `app.json` holds `id`, `client_id`, `client_secret` and `pem` (the private key), among others ([GitHub: Create a GitHub App from a manifest](https://docs.github.com/en/rest/apps/apps#create-a-github-app-from-a-manifest)).
4. Install the app: on its page (`https://github.com/apps/<slug>`), **Install**, choose the organization, **Only select repositories**, and pick the data repository alone.
5. Seal two Secrets for the cluster, from `app.json`, and then delete `app.json`:

   | Secret | Key | Value |
   | --- | --- | --- |
   | `phlask-github-app` | `private-key.pem` | `pem` |
   | `phlask-github-app` | `client-secret` | `client_secret` |
   | `phlask-auth-session` | `session-secret` | 48 random characters, made fresh (`openssl rand -base64 36`) |

6. In the ConfigMap: `PHLASK_PUBLIC_URL`, `PHLASK_GITHUB_APP_ID` (`id`), `PHLASK_AUTH_GITHUB_CLIENT_ID` (`client_id`), and the file settings as the base's comments show. For pull requests as the app, remove `PHLASK_DATA_GITHUB_TOKEN_FILE` in the same change (the server refuses both), then revoke the old personal token.

Rotating: the private key and client secret are regenerated on the app's settings page (GitHub keeps more than one valid while you swap), resealed, and the pod restarted. A new session secret signs everyone out.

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

### Headers

The app server sends no Content-Security-Policy, on any answer, and nothing in this repository adds one (a gateway in front could). So the signed-in person's avatar, an image from GitHub's `avatars.githubusercontent.com` ([screens/account.md](screens/account.md)), needs nothing allowed. If a policy is added later, its `img-src` must name `https://avatars.githubusercontent.com` when sign-in is on, and only then. The avatar is fetched with `referrerpolicy="no-referrer"`, so GitHub is not told which page showed it.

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

- **Through the public address, nobody can accept or reject.** Requests come through the cluster's gateway, from its address, under the public host name: both checks refuse them, and the review screen explains it. With sign-in on, a signed-in person with access to the data repository sees the waiting list; accepting and rejecting as that person is the next release.
- **Someone who can `kubectl port-forward` to the pod, or `kubectl exec` into it, can.** Those requests arrive on the pod's own loopback. On the sandbox cluster that is whoever holds the namespace's `deployment-admin` role. With sync off, that role is the only way to moderate a deployed copy.
- **With sync on, anyone with write access to the data repository can moderate there**: merging a suggestion's branch accepts it, deleting the branch rejects it ([behaviors/sync.md § Accepting in the data repository](behaviors/sync.md#accepting-in-the-data-repository)). With pull requests on, the server opens the pull request, and closing it without merging rejects ([behaviors/pull-requests.md](behaviors/pull-requests.md)). If the data repository lets its data branch change only through a pull request merged with a merge commit, accepting on the server cannot push, and GitHub is the place to accept. That is the way for maintainers who are not on the pod. It is GitHub's access rule, not a sign-in to the server, which still lets nobody review through the public address.
- **Reading is not limited, and it is not cheap.** Anyone who reaches the server can load the places, and (with sign-in off) the list of open suggestions, as often as they like, and both are computed afresh for every request. With 3,000 places and 40 open suggestions, one request for the list took about 5 seconds of a core, and 20 clients at once took the container to about 440 MiB. There is no rate limit or cache in front; the memory limit bounds the damage, and a pod that reaches it restarts with its volume intact.
- `PHLASK_ALLOWED_HOSTS` must name the deployment's public host name, or every public request is refused with `403`. Naming it lets the server answer that name; it gives requests under it no more than anonymous rights.

### The Kubernetes base

[`deploy/kustomize/base/`](../deploy/kustomize/base/) holds a `Deployment`, a `Service`, a `PersistentVolumeClaim` and a `ConfigMap`, labelled `app.kubernetes.io/name: phlask-ng`. Each file stands on its own (labels and selectors are written in it), because the cluster repository may pick files from the base and compose its own kustomization.

- **No** `Namespace`, `Gateway`, `HTTPRoute` or host name: the cluster repository owns them, and a host per branch is a decision made there.
- **The image tag** is set by the kustomization's `images:` entry, so the cluster repository pins a released tag.
- **Sync is off, and so are pull requests and sign-in.** The ConfigMap carries a commented example of turning each on; sync needs the deploy key to have write access, pull requests a token or the GitHub App, sign-in the GitHub App and a session secret.
- **The Secret** `phlask-data-deploy-key`, key `id_ed25519` (the private half of a deploy key on the data repository: read-only, or with write access for sync), is mounted at `/etc/phlask-data-deploy-key` and marked optional, so the base runs on sample data without it. It is not in this repository. A deployment that reads the private data sets `PHLASK_DATA_UPSTREAM` to the SSH address and `PHLASK_DATA_SSH_KEY` to `/etc/phlask-data-deploy-key/id_ed25519`, and seals the Secret for its cluster.
- **The container** runs as `1000:1000`, not root, with no privilege escalation, every capability dropped, a read-only root filesystem, the runtime's default seccomp profile, and no service account token. The volume is made writable for group `1000`.
- **The Secret** `phlask-data-github-token`, key `token` (a GitHub token with "Pull requests: Read and write" and "Contents: Read-only" on the data repository alone), is mounted at `/etc/phlask-data-github-token` and marked optional, so the base runs without it. It is not in this repository. A deployment that opens pull requests sets `PHLASK_DATA_PULL_REQUESTS` to `on` and `PHLASK_DATA_GITHUB_TOKEN_FILE` to `/etc/phlask-data-github-token/token`, and seals the Secret for its cluster.
- **The Secrets** `phlask-github-app` (keys `private-key.pem` and `client-secret`) and `phlask-auth-session` (key `session-secret`) are mounted at `/etc/phlask-github-app` and `/etc/phlask-auth-session`, optional, and read only when the settings name them ([The GitHub App](#the-github-app)). They are not in this repository.
- **Probes:** startup and liveness on `/healthz`, readiness on `/readyz`.
- **Resources:** CPU and memory requests and a memory limit, sized from the measured idle and peak memory of the container (recorded in the base).
- **Volume:** `ReadWriteOnce`, on a storage class that keeps the disk when the claim is deleted, since the disk holds the only copy of the suggestions.

### Publishing the image

Pushing a tag `v*` builds the image and pushes `ghcr.io/codeforphilly/phlask-ng:<tag>` with the repository's own `GITHUB_TOKEN`. No other tag is pushed, so a published tag always means one build. Nothing else publishes it.

### Not built

- Accepting and rejecting in the app as the signed-in person (the next release): until then, moderation needs access to the pod, or, with sync on, write access to the data repository.
- Git over HTTPS with the app, and retiring the deploy key (the next release).
- Sessions that survive a restart.
- Backups of the volume. With sync on the upstream holds everything pushed; with it off, the volume is the only copy.
- Waking the sync from a webhook: the server fetches on its timer only, so a pull request merged or closed on GitHub reaches the server within one interval.
- More than one replica.
- A host name per branch, and preview addresses per push.

## Principles

**Local:**

- **The image is the checkout's server, not a second one.** Every setting and rule above is the server's own; the image only picks defaults.
- **Say what is at risk.** With sync off the volume is the only copy of the suggestions; with it on, what is waiting to be pushed is. The docs say so wherever the volume is described.
- **A credential is a file a person mounts.** Nothing in this repository, the image or the logs holds one.
