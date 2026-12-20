# Contracts

The JSON Schema contracts for PHLASK's records. This repo is their source of truth.

- One file per sheet and version: `contracts/<namespace>/<sheet>/v<N>.json`.
- The data repo, `phlask-data`, adopts each one with `gitsheets contracts adopt`, from this repo at a pinned commit. It then checks every write against it.
- A published version does not change. A change to a sheet's shape is a new version.
- The `phlask.me` namespace is a placeholder until the project picks one.

There are two: `resources` and `providers`. They were written from the data as it stood on December 20, 2026. Their enumerations list the values seen then, so the live app may allow more.

A resource names its providers in its own `providers` field, a list of provider keys. There is no separate sheet for the links.

On 2026-12-20, before anything used them, `resources/v1` was amended in place to add `providers`, and `resource-providers/v1` was withdrawn.
