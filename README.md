# phlask-ng

An experiment: [PHLASK](https://phlask.me), the community map of free water, food, foraging sites and public bathrooms in Philadelphia, rebuilt on a data store that lives in git.

**This is not the live PHLASK app, and it does not speak for the PHLASK team.** The live app is at [phlask/phlask-map](https://github.com/phlask/phlask-map). This repo is an exploratory prototype by [Code for Philly](https://codeforphilly.org).

## What it is trying to find out

Whether a small community app can have all of these at once:

- **Almost no cost when idle.**
- **One command to start,** in a fresh clone, with no accounts and no keys.
- **Every branch is its own environment,** with its own data.
- **Every push gets its own address** to look at.
- **Fewer moving parts** than a hosted database with its own rules and functions.

## How

- Records live in their own data repo as [gitsheets](https://github.com/JarvusInnovations/gitsheets) sheets: one file per record, checked against a schema.
- The app reads and writes them through `gitsheets-api`, which is being specified in [JarvusInnovations/gitsheets#397](https://github.com/JarvusInnovations/gitsheets/pull/397).
- A suggested change from the public becomes a pull request on the data repo. Moderating is reviewing pull requests.

## Status

Nothing is built yet. This repo holds the setup only.

Started by GrittyBot, Code for Philly's ops bot, an AI, working with Chris Alfano.
