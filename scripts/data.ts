// The data commands. Bun reads .env before this runs.
//
//   bun run data:pull     update this checkout's data clone from its upstream
//   bun run data:status   say which data this checkout serves
//   bun run data:sample   rebuild the invented sample repository, or build one
//                         at a path you give: bun run data:sample -- ../my-data.git

import path from "node:path";
import { DataRepoError, ensureDataRepo, pullDataRepo } from "../server/data-repo.ts";
import { buildSampleRepo } from "../server/sample-data.ts";
import {
  SettingsError,
  describeUpstream,
  gitSshCommand,
  readDataSettings,
  redactUrls,
} from "../server/settings.ts";

const projectRoot = path.resolve(import.meta.dirname, "..");
const log = (line: string) => console.error(line);

async function main(command: string | undefined, arg: string | undefined): Promise<void> {
  const settings = readDataSettings(process.env, projectRoot);
  const source = describeUpstream(settings);
  // The deploy key, when one is set (specs/deployment.md § Settings), for every git command.
  const sshCommand = gitSshCommand(settings);
  if (sshCommand !== null) {
    process.env.GIT_SSH_COMMAND = sshCommand;
  }

  switch (command) {
    case "pull": {
      if (settings.sync !== null) {
        // Another process moving the clone's branches under the server is not safe.
        log(
          "PHLASK_DATA_SYNC is on, so the app server fetches the upstream by itself " +
            "(specs/behaviors/sync.md). data:pull does nothing with sync on; restart the server to fetch now.",
        );
        process.exitCode = 1;
        return;
      }
      const { repo, before, outcome } = await pullDataRepo(settings, log);
      const short = repo.commit.slice(0, 7);
      if (before !== null && before !== repo.commit) {
        log(`Updated ${source} ${repo.ref}: ${before.slice(0, 7)} → ${short} (${outcome})`);
      } else {
        log(`${source} ${repo.ref} is at ${short} (${outcome})`);
      }
      return;
    }
    case "status": {
      const repo = await ensureDataRepo(settings, log);
      log(`Data: ${source}, branch ${repo.ref}, commit ${repo.commit.slice(0, 7)}`);
      log(`Clone: ${path.relative(projectRoot, repo.gitDir)} (from ${redactUrls(repo.upstream)})`);
      return;
    }
    case "sample": {
      if (arg !== undefined) {
        const target = path.resolve(arg);
        const commit = await buildSampleRepo(target, projectRoot);
        log(`Built a sample data repository at ${target} (${commit.slice(0, 7)}).`);
        return;
      }
      const commit = await buildSampleRepo(settings.sampleDir, projectRoot);
      log(
        `Rebuilt the sample repository at ${path.relative(projectRoot, settings.sampleDir)} (${commit.slice(0, 7)}).`,
      );
      if (settings.upstream === null) {
        log(
          `To serve it, delete ${path.relative(projectRoot, settings.gitDir)} and start the app again.`,
        );
      }
      return;
    }
    default:
      log("Usage: bun scripts/data.ts pull | status | sample [path]");
      process.exitCode = 2;
  }
}

try {
  await main(process.argv[2], process.argv[3]);
} catch (error) {
  if (error instanceof DataRepoError || error instanceof SettingsError) {
    log(error.message);
    process.exitCode = 1;
  } else {
    throw error;
  }
}
