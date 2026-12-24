// How the review screens say a suggestion is accepted (specs/screens/review.md
// § How accepting works), on the app server's own build in headless Chrome,
// in each of the server's modes: pull requests on (each suggestion links its
// pull request, and a refused Accept says to merge it on GitHub), sync on with
// pull requests off, and sync off. The mode comes from the one /syncz read;
// the list asks nothing per suggestion. Against the fake GitHub on 127.0.0.1
// and a local bare repository, invented records only. The browser reaches the
// servers as phlask.test (mapped to 127.0.0.1), so it is not "this computer"
// and Accept is refused with 403. Needs Chrome (CHROME_PATH, default
// /usr/bin/google-chrome). Set SCREENSHOT_DIR to keep screenshots.

import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { build } from "vite";
import { type AppServer, startAppServer } from "../server/app-server.ts";
import { ensureDataRepo } from "../server/data-repo.ts";
import { DataSync, submissionPrefix } from "../server/data-sync.ts";
import { PullRequests, readTokenFile } from "../server/pull-requests.ts";
import { SAMPLE_RESOURCES, buildSampleRepo } from "../server/sample-data.ts";
import { readDataSettings } from "../server/settings.ts";
import {
  ACCEPT_BY_PULL_REQUEST,
  ACCEPT_IN_REPOSITORY,
  ACCEPT_THIS_BY_PULL_REQUEST,
  ACCEPT_THIS_IN_REPOSITORY,
  REVIEW_NEEDS_LOCAL,
} from "../src/lib/review.ts";
import { Browser, type Page } from "./support/chrome.ts";
import { projectRoot } from "./support/devServer.ts";
import { FakeGithub } from "./support/fakeGithub.ts";

mkdirSync(path.join(projectRoot, ".data/test"), { recursive: true });
const scratch = mkdtempSync(path.join(projectRoot, ".data/test/review-modes-"));
const dist = path.join(scratch, "dist");
const HOST = "phlask.test";
const REPO = "invented-org/invented-data";
const screenshots = process.env.SCREENSHOT_DIR;
const tokenFile = path.join(scratch, "token");
writeFileSync(tokenFile, `test-token-${crypto.randomUUID()}\n`, { mode: 0o600 });
const LOCAL_ONLY =
  "Only a maintainer running the app on their own computer can accept or reject them, for now.";

interface Mode {
  server: AppServer;
  sync?: DataSync;
  id: string;
}

const modes: Partial<Record<"pullRequests" | "syncOnly" | "off", Mode>> = {};
const syncs: DataSync[] = [];
let fake: FakeGithub | undefined;
let browser: Browser | undefined;

/** One suggestion waiting, from the loopback. */
async function seed(server: AppServer, name: string): Promise<string> {
  const record = { ...structuredClone(SAMPLE_RESOURCES[0]), id: 2_100_000_301, name };
  const response = await fetch(new URL("/api/v0/submissions", server.url), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-phlask-form-age": "5000",
      "idempotency-key": crypto.randomUUID(),
    },
    body: JSON.stringify({ changes: [{ op: "upsert", sheet: "resources", record }] }),
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as { submission: { id: string } }).submission.id;
}

/** A server on its own data, syncing with its own upstream when `sync`, opening pull requests when `pulls`. */
async function startMode(name: string, sync: boolean, pulls: boolean): Promise<Mode> {
  const upstream = path.join(scratch, `${name}-upstream.git`);
  await buildSampleRepo(upstream, projectRoot);
  const settings = readDataSettings(
    {
      PHLASK_DATA_UPSTREAM: upstream,
      PHLASK_DATA_DIR: path.join(scratch, `${name}-data`),
      ...(sync ? { PHLASK_DATA_SYNC: "on", PHLASK_DATA_SYNC_INTERVAL: "0" } : {}),
    },
    projectRoot,
  );
  const repo = await ensureDataRepo(settings);
  let dataSync: DataSync | undefined;
  if (sync) {
    dataSync = new DataSync({
      gitDir: repo.gitDir,
      branch: repo.ref,
      intervalMs: 0,
      pullRequests: pulls
        ? new PullRequests({
            repo: REPO,
            branch: repo.ref,
            apiUrl: fake?.url ?? "",
            token: () => readTokenFile(tokenFile),
            reviewBaseUrl: `http://${HOST}`,
            timeoutMs: 2_000,
          })
        : undefined,
    });
    syncs.push(dataSync);
    await dataSync.sync();
  }
  const server = await startAppServer({
    distDir: dist,
    gitDir: repo.gitDir,
    branch: repo.ref,
    port: 0,
    allowedHosts: [HOST],
    sync: dataSync,
  });
  const id = await seed(server, `Invented ${name} place`);
  await dataSync?.settled();
  return { server, sync: dataSync, id };
}

beforeAll(async () => {
  await build({
    configFile: path.join(projectRoot, "vite.config.ts"),
    root: projectRoot,
    logLevel: "silent",
    build: { outDir: dist, emptyOutDir: true },
  });
  // The fake's heads are the pull-request mode's upstream branches.
  const upstreamOf = path.join(scratch, "pullRequests-upstream.git");
  fake = new FakeGithub(REPO, (branch) => {
    const result = Bun.spawnSync([
      "git",
      `--git-dir=${upstreamOf}`,
      "rev-parse",
      "--verify",
      "--quiet",
      `refs/heads/${branch}^{commit}`,
    ]);
    return result.exitCode === 0 ? result.stdout.toString().trim() : null;
  }).start();
  modes.pullRequests = await startMode("pullRequests", true, true);
  modes.syncOnly = await startMode("syncOnly", true, false);
  modes.off = await startMode("off", false, false);
  browser = await Browser.launch(scratch, [`--host-resolver-rules=MAP ${HOST} 127.0.0.1`]);
}, 180_000);

afterAll(async () => {
  await browser?.close();
  await Promise.all(Object.values(modes).map((mode) => mode?.server.stop()));
  fake?.stop();
  rmSync(scratch, { recursive: true, force: true });
});

function page(): Page {
  if (!browser) {
    throw new Error("the browser did not start");
  }
  return browser.page;
}

function urlOf(mode: Mode | undefined): string {
  if (!mode) {
    throw new Error("the server did not start");
  }
  return `http://${HOST}:${new URL(mode.server.url).port}`;
}

async function report<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    const html = await browser?.page
      .evaluate<string>(`document.querySelector("main")?.outerHTML ?? ""`)
      .catch(() => "");
    throw new Error(
      `${String(error)}\nPage:\n${html}\nPage console:\n${browser?.page.logs.join("\n") ?? ""}`,
      {
        cause: error,
      },
    );
  }
}

async function shoot(p: Page, name: string): Promise<void> {
  if (screenshots) {
    mkdirSync(screenshots, { recursive: true });
    writeFileSync(path.join(screenshots, name), await p.screenshot());
  }
}

const note = `(document.querySelector("[data-review-note]")?.textContent ?? "")`;

/** Opens a page, waits until the note says `expected`, and returns the requests this load made. */
async function open(url: string, expected: string, ready = "true"): Promise<() => URL[]> {
  const p = page();
  const from = p.requests.length;
  await p.goto(url);
  await p.waitFor(`${note} === ${JSON.stringify(expected)} && (${ready})`, 30_000);
  // A little longer, for any request still to come.
  await new Promise((resolve) => setTimeout(resolve, 500));
  return () => p.requests.slice(from).map((request) => new URL(request));
}

/** Clicks Accept (refused: the browser is not on the server's computer) and returns the refusal's text. */
async function refusedAccept(): Promise<string> {
  const p = page();
  await p.waitFor(
    `document.querySelector("button[type=submit]:not([disabled])")?.textContent === "Accept"`,
  );
  await p.evaluate(
    `[...document.querySelectorAll("button")].find((b) => b.textContent === "Accept").click()`,
  );
  return p.waitFor<string>(`document.querySelector("[data-review-failure]")?.textContent`);
}

test(
  "pull requests on: the list says merging accepts and closing rejects, and links each pull request",
  () =>
    report(async () => {
      const p = page();
      await p.setViewport(1280, 800);
      const mode = modes.pullRequests;
      const pr = fake?.pullsFor(
        `${submissionPrefix("main").slice("refs/heads/".length)}${mode?.id}`,
      )[0];
      expect(pr).toBeDefined();
      const requests = await open(
        `${urlOf(mode)}/review`,
        `Anyone can read these. ${ACCEPT_BY_PULL_REQUEST}`,
        `document.querySelector("[data-review-row-pull-request]") !== null`,
      );
      const link = await p.evaluate<Record<string, unknown>>(`(() => {
        const a = document.querySelector("[data-review-row-pull-request]");
        const row = document.querySelector("[data-submission-id]");
        return { href: a.getAttribute("href"), text: a.textContent, nested: a.parentElement.closest("a") !== null,
          inRow: row.contains(a), sameItem: a.closest("li") === row.closest("li"),
          height: a.getBoundingClientRect().height };
      })()`);
      expect(link).toMatchObject({
        href: pr?.html_url,
        text: `Pull request #${pr?.number}`,
        nested: false,
        inRow: false,
        sameItem: true,
      });
      expect(link.height as number).toBeGreaterThanOrEqual(44);
      // One /syncz, the list, and nothing per suggestion.
      const paths = requests().map((url) => url.pathname);
      // One read per screen; the test's build is React's development one, whose
      // StrictMode runs each effect twice, so at most two.
      expect(paths.filter((name) => name === "/syncz").length).toBeLessThanOrEqual(2);
      expect(paths.filter((name) => name.startsWith("/api/v0/submissions/")).length).toBe(0);
      await shoot(p, "review-list-pull-requests.png");
    }),
  60_000,
);

test(
  "pull requests on: the detail says the same, and a refused Accept says to merge the pull request, with its link",
  () =>
    report(async () => {
      const p = page();
      const mode = modes.pullRequests;
      const pr = fake?.pullsFor(
        `${submissionPrefix("main").slice("refs/heads/".length)}${mode?.id}`,
      )[0];
      await open(
        `${urlOf(mode)}/review/${mode?.id}`,
        `Anyone can read these. ${ACCEPT_BY_PULL_REQUEST}`,
        `document.querySelector("[data-review-pull-request]") !== null`,
      );
      const failure = await refusedAccept();
      expect(failure).toBe(
        `${REVIEW_NEEDS_LOCAL} ${ACCEPT_THIS_BY_PULL_REQUEST} Open pull request #${pr?.number} on GitHub`,
      );
      expect(
        await p.evaluate<string>(
          `document.querySelector("[data-review-failure-pull-request]").getAttribute("href")`,
        ),
      ).toBe(pr?.html_url ?? "");
      // The buttons stay as they are.
      expect(
        await p.evaluate<string[]>(
          `[...document.querySelectorAll("form button")].map((b) => b.textContent)`,
        ),
      ).toEqual(["Accept", "Reject"]);
      await shoot(p, "review-detail-pull-requests-refused.png");
    }),
  60_000,
);

test(
  "pull requests off, sync on: the sentence as before with the branch sentence, no pull request links",
  () =>
    report(async () => {
      const p = page();
      const mode = modes.syncOnly;
      await open(
        `${urlOf(mode)}/review`,
        `Anyone can read these. ${LOCAL_ONLY} ${ACCEPT_IN_REPOSITORY}`,
        `document.querySelector("[data-review-list]") !== null`,
      );
      expect(
        await p.evaluate<boolean>(
          `document.querySelector("[data-review-row-pull-request]") === null`,
        ),
      ).toBe(true);
      await open(
        `${urlOf(mode)}/review/${mode?.id}`,
        `Anyone can read these. ${LOCAL_ONLY} ${ACCEPT_IN_REPOSITORY}`,
        `document.querySelector("[data-review-branch]") !== null`,
      );
      expect(await refusedAccept()).toBe(`${REVIEW_NEEDS_LOCAL} ${ACCEPT_THIS_IN_REPOSITORY}`);
      expect(
        await p.evaluate<boolean>(
          `document.querySelector("[data-review-pull-request], [data-review-failure-pull-request]") === null`,
        ),
      ).toBe(true);
    }),
  60_000,
);

test(
  "sync off: the one sentence, and a refusal that says only that",
  () =>
    report(async () => {
      const mode = modes.off;
      await open(
        `${urlOf(mode)}/review`,
        `Anyone can read these. ${LOCAL_ONLY}`,
        `document.querySelector("[data-review-list]") !== null`,
      );
      await open(`${urlOf(mode)}/review/${mode?.id}`, `Anyone can read these. ${LOCAL_ONLY}`);
      expect(await refusedAccept()).toBe(REVIEW_NEEDS_LOCAL);
    }),
  60_000,
);
