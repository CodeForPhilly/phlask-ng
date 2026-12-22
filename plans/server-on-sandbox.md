---
status: in-progress
depends: [suggest-a-place]
pr: null
specs:
  - specs/deployment.md
  - specs/behaviors/suggestions.md
upstream-specs: []
awaits:
  - a v* tag and the published image
  - the cfp-sandbox-cluster pull request
---

# Plan: The app server on the sandbox cluster

## Scope

In: a container image of the app server (`bun run start`); a workflow that publishes it on a `v*` tag; a kustomize base (Deployment, Service, PersistentVolumeClaim, ConfigMap) for Code for Philly's sandbox cluster; health answers for probes; a deploy key for a private data upstream, with the host key checked; credentials kept out of the server's messages; the spec, the README and this plan.

Out: the cluster repository's files (namespace, gateway, route, the sealed Secret, the holo source and lens), tagging a release, publishing the image, moderator sign-in, pushing accepted changes upstream, backups of the volume, a host per branch.

## Implements

- [specs/deployment.md](../specs/deployment.md): the image, the settings for a private upstream, the data folder, health, who may do what in a cluster, the base, publishing.
- [specs/behaviors/suggestions.md § The app server](../specs/behaviors/suggestions.md#the-app-server): the health answers.

## Approach

1. **Spec** first: `specs/deployment.md`, linked from the specs index and the app server's section.
2. **Deploy key**: `PHLASK_DATA_SSH_KEY` and `PHLASK_DATA_SSH_KNOWN_HOSTS` in `server/settings.ts`, a `GIT_SSH_COMMAND` with `StrictHostKeyChecking=yes` set by `scripts/serve.ts` and `scripts/data.ts` before any git runs, GitHub's published host keys in `server/github-known-hosts`; URLs in messages without credentials.
3. **Health**: `/healthz` and `/readyz` in `server/app-server.ts`, before the host check.
4. **Packages**: the browser-only packages move to `devDependencies`, so the image's production install holds only what the server needs.
5. **Image**: a multi-stage `Dockerfile` on `oven/bun:<.tool-versions>-slim`, `tini`, user `1000:1000`, and a `.dockerignore`.
6. **Workflow**: `.github/workflows/container-publish.yml`, on `v*` tags, after codeforphilly-ng's.
7. **Base**: `deploy/kustomize/base/`, each file standing alone.
8. **Tests and docs**: unit tests for the settings and the SSH command, integration tests for health, consistency tests for the image and the base; README "Run it as a container" and "Deploy".

## Validation

- [x] `bun run lint`, `bun run format:check`, `bun run typecheck` pass.
- [x] `bun run test` passes.
- [x] `bun run build` and `bun run build:static` pass.
- [x] `kubectl kustomize deploy/kustomize/base` renders four objects.
- [ ] `kubectl apply --dry-run=client` accepts them. Not run: client dry-run still asks a server for its API list, and no cluster was to be contacted.
- [x] The image builds, and runs on the sample data with a named volume, a read-only root filesystem and every capability dropped: the map page and `/review` answer `200`, `/healthz` and `/readyz` answer `200`, a host it was not told to serve is refused `403`.
- [x] A synthetic suggestion is `201`; after the container restarts it is still listed as open, and the clone is not copied again.
- [x] Accept and reject from outside the container are `403`, under a loopback `Host` too; from inside it (as through `kubectl port-forward`) accept is `200`.
- [x] A deploy key reaches GitHub with its host key checked: a throwaway key, mounted root-owned `0440` as a Secret is, is offered and refused (`Permission denied (publickey)`); with an empty known-hosts file the clone stops at `Host key verification failed`; a missing key file and a key with no SSH upstream stop the server with a plain message.
- [x] Idle and peak memory measured (recorded in the base's `deployment.yaml`).
- [ ] A `v*` tag is pushed and the workflow publishes `ghcr.io/codeforphilly/phlask-ng:<tag>`; the package is made public (or the cluster given a pull secret).
- [ ] A pull request on cfp-sandbox-cluster: the namespace, `_gateways/phlask-ng.yaml` (Gateway and HTTPRoute), the holo source pinned to the tag, the lens and mapping, and `PHLASK_ALLOWED_HOSTS` set to the host.
- [ ] A person makes the deploy key, adds its public half to CodeForPhilly/phlask-data (read-only), and seals the `phlask-data-deploy-key` Secret for the cluster.
- [ ] A real suggestion against `phlask-data` on the cluster (once its `[gitsheet.submissions]` table is in), reviewed through `kubectl port-forward`.

## Risks / unknowns

- **The volume is the only copy.** Nothing pushes and nothing backs it up. Losing it loses every suggestion and accepted change since the first start. Said in the spec, the README and the volume claim's comment.
- **Moderation through `kubectl`.** The loopback rule holds in a pod, so `port-forward` and `exec` are the only way to review, and whoever holds the namespace's `deployment-admin` role can. That is the rule working, not a gap, but it makes that role the moderator role until sign-in exists.
- **Every read is computed afresh, and nothing limits reads.** On 3,000 invented places a map load took 0.4 to 1.6 seconds and the open-suggestions list (40 open) 4.5 to 5 seconds, each on a core; 20 clients at once took the container to 436 MiB. Anyone who reaches the host can ask as often as they like. The memory limit bounds it; a cache or a rate limit in front would be the fix (upstream, in `gitsheets-api`, or here).
- **No offline schema check** of the manifests: they render, but were not validated against the cluster's API.

## Notes

- **A deploy key, not a token.** A deploy key is read-only, reaches one repository, belongs to the repository rather than a person, does not expire under the server, and is a file: it never sits in the process environment (where every git child would inherit it) or in a URL (where messages would print it). The Pages workflow already reads the data this way. GitHub's host keys are checked with `StrictHostKeyChecking=yes` against the published keys (checked against `api.github.com/meta` on 2026-12-22).
- **Debian slim, not Alpine.** `gitsheets` loads a native core (`@gitsheets/core-napi-linux-x64-gnu`) built for glibc.
- **`--omit=peer`** in the image's production install leaves out Vite (an optional peer of `gitsheets-api`): the production packages drop from 97 MB to 54 MB. Moving the browser-only packages to `devDependencies` had already dropped them from 169 MB.
- **Image size**: 403 MB (Bun 159 MB and Debian 79 MB from the base; git, ssh and tini 106 MB, git's Perl most of it; packages 54 MB on disk; the app 2 MB).
- **Health outside `/api` and before the host check**, because a kubelet probe sends the pod's address as `Host`, which the check refuses. The data API's own `/api/v0/health` stays behind it.
- **No CPU limit**: a limit would only throttle reads that already take a core for seconds; memory is the resource that took a node down, and it is limited.
- **Only the version tag is published**, not `:latest`, so nothing can follow a moving tag; the build has no layer cache from a previous image as a result.
- **The cluster may pick files**: cfp-sandbox-cluster composes its own kustomization from codeforphilly-ng's files, so each file here carries its own labels and selectors.
- **Client dry-run needs a server.** `kubectl apply --dry-run=client` asks a server for its API list before it checks anything; with no cluster configured it stops at `connection refused` on `localhost:8080`. It was not pointed at a cluster.
- **Validation counts** (2026-12-22): lint clean (59 files); format clean; types clean; `bun run test` 114 pass, 0 fail across 14 files (develop: 100 across 13); `bun run build` and `bun run build:static` pass; `kubectl kustomize` renders a ConfigMap, a Service, a PersistentVolumeClaim and a Deployment.
- **The container run** (image `phlask-ng:local-test`, named volume, `--read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges`, `PHLASK_ALLOWED_HOSTS=localhost`): first start built the sample and cloned it; `/` `200`, `/review` `200`, `/healthz` `200`, `/readyz` `200`, the places `200` (12), a host not named `403`; one synthetic suggestion `201`; `docker restart`, no second clone, the suggestion listed `open`; accept and reject from the host, under `Host: localhost`, `403` with the review screen's message; accept from inside the container `200`, 13 places; `bun scripts/data.ts pull` and `status` run in the container; `docker stop` exits `0` in 0.3 s. Container, volume and image tag removed afterwards.

## Follow-ups

- Tracked as: unchecked validation boxes above: the tag and image, the cluster pull request, the sealed deploy key, a real suggestion on the cluster.
- Tracked as: README "Not built yet": backups of the data volume; moderator sign-in; pushing accepted changes upstream.
- Tracked as: plan risk "Every read is computed afresh": a cache or rate limit for the places and the review list.
