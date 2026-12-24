// Suggestions waiting, on the map (specs/screens/pending.md), on the app
// server's own build in headless Chrome, with sign-in, sync and pull requests
// on, against the fake GitHub on 127.0.0.1 and a local bare repository:
// invented people and records only. A signed-in person with access sees the
// rings, the Pending suggestions filter (alone and with a type filter), each
// suggestion's diff in a place's panel with its links and a conflict mark,
// and a suggested new place as its own pin with its own panel. Signed out,
// or signed in without access, none of it shows and nothing about
// suggestions is sent. Call counts: one list (the data API's, with
// `include=changes`) on load, one detail per suggestion on the place opened,
// none for a place without one; the points of suggested new places read by
// ref only with the filter on, each once. A suggestion whose changes cannot
// be read (a record that does not parse, pushed onto its branch upstream) is
// counted, drawn nowhere, and named in one line under the filter. The browser
// reaches the server as phlask.test. Needs Chrome (CHROME_PATH, default
// /usr/bin/google-chrome). Set SCREENSHOT_DIR to keep screenshots at 1280
// and 390 wide.

import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import path from "node:path";
import { build } from "vite";
import { type AppServer, startAppServer } from "../server/app-server.ts";
import { ensureDataRepo } from "../server/data-repo.ts";
import { DataSync, submissionPrefix } from "../server/data-sync.ts";
import { GithubSignIn } from "../server/github-sign-in.ts";
import { PullRequests, readTokenFile } from "../server/pull-requests.ts";
import { SAMPLE_RESOURCES, buildSampleRepo } from "../server/sample-data.ts";
import { readDataSettings } from "../server/settings.ts";
import { SignIn } from "../server/sign-in.ts";
import { DIFF_VALUE_MAX } from "../src/lib/pending.ts";
import { Browser, type Page } from "./support/chrome.ts";
import { projectRoot } from "./support/devServer.ts";
import { FakeGithub } from "./support/fakeGithub.ts";
import { measure } from "./support/phone.ts";
import { pushUnparseable } from "./support/unparseable.ts";

mkdirSync(path.join(projectRoot, ".data/test"), { recursive: true });
const scratch = mkdtempSync(path.join(projectRoot, ".data/test/pending-browser-"));
const dist = path.join(scratch, "dist");
const HOST = "phlask.test";
const REPO = "invented-org/invented-data";
const CLIENT_SECRET = `test-client-secret-${crypto.randomUUID()}`;
const screenshots = process.env.SCREENSHOT_DIR;
const tokenFile = path.join(scratch, "token");
writeFileSync(tokenFile, `test-token-${crypto.randomUUID()}\n`, { mode: 0o600 });
const upstream = path.join(scratch, "upstream.git");
const BRANCH_PREFIX = submissionPrefix("main").slice("refs/heads/".length);
const LONG = `Invented. ${"A long description of the bottle filler, its gate and the path to it. ".repeat(4)}`;
const NEW_ID = 2_100_000_601;
const NEW_FOOD_ID = 2_100_000_602;

const fake = new FakeGithub(REPO, (branch) => {
  const result = Bun.spawnSync([
    "git",
    `--git-dir=${upstream}`,
    "rev-parse",
    "--verify",
    "--quiet",
    `refs/heads/${branch}^{commit}`,
  ]);
  return result.exitCode === 0 ? result.stdout.toString().trim() : null;
}).start();
fake.clientId = "Iv1.inventedclientid";
fake.clientSecret = CLIENT_SECRET;
fake.users.set("invented-reader", {
  id: 401,
  login: "invented-reader",
  name: "Invented Reader",
  avatar_url: "",
});
fake.users.set("invented-outsider", {
  id: 402,
  login: "invented-outsider",
  name: null,
  avatar_url: "",
});
fake.permissions.set("invented-reader", { permission: "read", role_name: "read" });

let server: AppServer | undefined;
let sync: DataSync | undefined;
let browser: Browser | undefined;
const ids = {
  nameEdit: "",
  longEdit: "",
  conflicted: "",
  accepted: "",
  food: "",
  added: "",
  addedFood: "",
  broken: "",
};
const sessions = { reader: "", outsider: "" };

beforeAll(async () => {
  // React's production build, as the app ships: Bun's test runner sets NODE_ENV=test, which
  // gives the development build, whose StrictMode runs each effect twice and would double the
  // call counts this file checks.
  const testEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    await build({
      configFile: path.join(projectRoot, "vite.config.ts"),
      root: projectRoot,
      logLevel: "silent",
      build: { outDir: dist, emptyOutDir: true },
    });
  } finally {
    process.env.NODE_ENV = testEnv;
  }
  await buildSampleRepo(upstream, projectRoot);
  const settings = readDataSettings(
    {
      PHLASK_DATA_UPSTREAM: upstream,
      PHLASK_DATA_DIR: path.join(scratch, "data"),
      PHLASK_DATA_SYNC: "on",
      PHLASK_DATA_SYNC_INTERVAL: "0",
    },
    projectRoot,
  );
  const repo = await ensureDataRepo(settings);
  sync = new DataSync({
    gitDir: repo.gitDir,
    branch: repo.ref,
    intervalMs: 0,
    pullRequests: new PullRequests({
      repo: REPO,
      branch: repo.ref,
      apiUrl: fake.url,
      token: () => readTokenFile(tokenFile),
      reviewBaseUrl: `http://${HOST}`,
      timeoutMs: 2_000,
    }),
  });
  await sync.sync();
  const provider = new GithubSignIn({
    clientId: fake.clientId,
    clientSecret: CLIENT_SECRET,
    webUrl: fake.url,
    apiUrl: fake.url,
    repo: REPO,
    timeoutMs: 2_000,
  });
  server = await startAppServer({
    distDir: dist,
    gitDir: repo.gitDir,
    branch: repo.ref,
    port: 0,
    allowedHosts: [HOST],
    sync,
    signIn: new SignIn({
      providers: [provider],
      roles: { github: provider },
      reviewRole: "read",
      publicUrl: "http://127.0.0.1:9",
      sessionSecret: `test-session-secret-${crypto.randomUUID()}`,
      log: () => {},
    }),
  });
  // Two suggestions on one place, the second with a long description.
  ids.nameEdit = await suggest({
    op: "patch",
    path: "water/101",
    patch: { name: "Example Square bottle filler, east gate", lastModified: "2026-12-24T10:00:00" },
  });
  await new Promise((resolve) => setTimeout(resolve, 1100));
  ids.longEdit = await suggest({
    op: "patch",
    path: "water/101",
    patch: { description: LONG, lastModified: "2026-12-24T10:05:00" },
  });
  // A conflict: two edits of one place, the later accepted.
  ids.conflicted = await suggest({
    op: "patch",
    path: "water/103",
    patch: { status: "OPERATIONAL", lastModified: "2026-12-24T10:10:00" },
  });
  ids.accepted = await suggest({
    op: "patch",
    path: "water/103",
    patch: { guidelines: "Invented: bring a bottle.", lastModified: "2026-12-24T10:15:00" },
  });
  await sync.settled();
  const accept = await fetch(new URL(`/api/v0/submissions/${ids.accepted}/accept`, server.url), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  expect(accept.status).toBe(200);
  // One edit on a food site, and a suggested new bathroom.
  ids.food = await suggest({
    op: "patch",
    path: "food/201",
    patch: { guidelines: "Invented: bring your own bag.", lastModified: "2026-12-24T10:20:00" },
  });
  ids.added = await suggest({
    op: "upsert",
    record: {
      ...structuredClone(SAMPLE_RESOURCES[0]),
      id: NEW_ID,
      resourceType: "BATHROOM",
      name: "Invented new restroom",
      water: undefined,
      bathroom: { tags: ["WHEELCHAIR_ACCESSIBLE"] },
      latitude: 39.9585,
      longitude: -75.1905,
    },
  });
  // A second suggested new place, a food site.
  ids.addedFood = await suggest({
    op: "upsert",
    record: {
      ...structuredClone(SAMPLE_RESOURCES[0]),
      id: NEW_FOOD_ID,
      resourceType: "FOOD",
      name: "Invented new pantry",
      water: undefined,
      food: { foodType: ["PREPARED"], distributionType: ["EAT_ON_SITE"] },
      latitude: 39.9601,
      longitude: -75.1702,
    },
  });
  // An edit of water/102 whose branch then gets a record that does not parse, pushed upstream.
  ids.broken = await suggest({
    op: "patch",
    path: "water/102",
    patch: { guidelines: "Invented: ring the bell.", lastModified: "2026-12-24T10:25:00" },
  });
  await sync.settled();
  pushUnparseable(upstream, `refs/heads/${BRANCH_PREFIX}${ids.broken}`);
  await sync.sync();
  sessions.reader = await sessionFor("invented-reader");
  sessions.outsider = await sessionFor("invented-outsider");
  browser = await Browser.launch(scratch, [`--host-resolver-rules=MAP ${HOST} 127.0.0.1`]);
}, 240_000);

afterAll(async () => {
  await browser?.close();
  await server?.stop();
  fake.stop();
  rmSync(scratch, { recursive: true, force: true });
});

async function suggest(change: Record<string, unknown>): Promise<string> {
  const response = await fetch(new URL("/api/v0/submissions", server?.url), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-phlask-form-age": "5000",
      "idempotency-key": crypto.randomUUID(),
    },
    body: JSON.stringify({ changes: [{ sheet: "resources", ...change }] }),
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as { submission: { id: string } }).submission.id;
}

function get(pathname: string, cookie = "") {
  return new Promise<{ status: number; headers: Record<string, string | string[] | undefined> }>(
    (resolve, reject) => {
      const req = httpRequest(
        {
          host: "127.0.0.1",
          port: new URL(server?.url ?? "").port,
          path: pathname,
          headers: { host: HOST, ...(cookie ? { cookie } : {}) },
        },
        (res) => {
          res.resume();
          res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers }));
        },
      );
      req.on("error", reject);
      req.end();
    },
  );
}

const cookieNamed = (headers: Record<string, string | string[] | undefined>, name: string) =>
  ((headers["set-cookie"] as string[] | undefined) ?? [])
    .find((line) => line.startsWith(`${name}=`))
    ?.split(";")[0] ?? "";

async function sessionFor(login: string): Promise<string> {
  const start = await get("/auth/github/login");
  fake.nextUser = login;
  const back = new URL(
    (await fetch(String(start.headers.location), { redirect: "manual" })).headers.get("location") ??
      "",
  );
  const done = await get(
    `${back.pathname}${back.search}`,
    cookieNamed(start.headers, "phlask-login"),
  );
  return cookieNamed(done.headers, "phlask-session").split("=")[1] ?? "";
}

function page(): Page {
  if (!browser) {
    throw new Error("the browser did not start");
  }
  return browser.page;
}

const base = () => `http://${HOST}:${new URL(server?.url ?? "").port}`;
const map = `document.querySelector("[data-map-ready=true]")`;
const attr = (name: string) => `${map}?.getAttribute(${JSON.stringify(name)})`;

async function report<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    const html = await browser?.page
      .evaluate<string>(`document.querySelector("main")?.outerHTML.slice(0, 6000) ?? ""`)
      .catch(() => "");
    throw new Error(
      `${String(error)}\nPage:\n${html}\nConsole:\n${browser?.page.logs.join("\n") ?? ""}`,
      {
        cause: error,
      },
    );
  }
}

/** Opens a map URL as `who`, waits until `ready`, and returns the URLs of the requests this load made. */
async function open(
  url: string,
  who: "reader" | "outsider" | "nobody",
  ready: string,
  width = 1280,
): Promise<() => string[]> {
  const p = page();
  await p.setViewport(width, width === 1280 ? 800 : 844, width !== 1280);
  await p.send("Network.clearBrowserCookies");
  if (who !== "nobody") {
    await p.send("Network.setCookie", {
      name: "phlask-session",
      value: sessions[who],
      domain: HOST,
      path: "/",
    });
  }
  const from = p.requests.length;
  await p.goto(`${base()}${url}`);
  await p.waitFor(`${map} !== null && (${ready})`, 30_000);
  // Any request still to come (the lazy panel, its details).
  await new Promise((resolve) => setTimeout(resolve, 1200));
  return () => p.requests.slice(from);
}

const LIST = "/api/v0/submissions?include=changes";
/** The map's one request: the data API's list with changes, any page. */
const lists = (urls: string[]) =>
  urls.filter((url) => {
    const u = new URL(url);
    return u.pathname === "/api/v0/submissions" && u.searchParams.get("include") === "changes";
  });
const details = (urls: string[]) =>
  urls
    .map((url) => new URL(url).pathname)
    .filter((name) => /^\/api\/v0\/submissions\/[0-9a-f]{20}$/u.test(name));
/** Reads of a suggested record by ref: path and ref. */
const records = (urls: string[]) =>
  urls
    .map((url) => new URL(url))
    .filter((u) => u.pathname.startsWith("/api/v0/sheets/resources/records/"))
    .map(
      (u) =>
        `${u.pathname.slice("/api/v0/sheets/resources/records/".length)}@${u.searchParams.get("ref") ?? ""}`,
    );
const refOf = (id: string) => `refs/heads/${BRANCH_PREFIX}${id}`;

async function shoot(name: string, width: number): Promise<void> {
  if (screenshots) {
    mkdirSync(screenshots, { recursive: true });
    writeFileSync(path.join(screenshots, `${name}-${width}.png`), await page().screenshot());
  }
}

test(
  "signed in with access: a ring on each place with suggestions, the filter with its count, one request",
  () =>
    report(async () => {
      const requests = await open(
        "/",
        "reader",
        `document.querySelector("[data-pending-count]") !== null`,
      );
      const p = page();
      expect(
        await p.evaluate<string>(`document.querySelector("[data-pending-count]").textContent`),
      ).toBe("7");
      // Filter off: the two open places ringed (water/103 is closed, hidden without "Include
      // closed"; water/102's suggestion cannot be read, so it has no ring), no suggested pin.
      expect(await p.evaluate<string>(attr("data-ringed-count"))).toBe("2");
      expect(await p.evaluate<string>(attr("data-suggested-paths"))).toBe("");
      expect(await p.evaluate<string>(`${map}.getAttribute("aria-label")`)).toContain(
        "Places with a ring have suggestions waiting.",
      );
      // The unreadable one: counted above, named in one quiet line, with the review list linked.
      expect(
        await p.evaluate<[string, string | null, string | null]>(`(() => {
          const line = document.querySelector("[data-pending-unreadable]");
          return [line.textContent, line.querySelector("a")?.getAttribute("href"), line.getAttribute("role")];
        })()`),
      ).toEqual(["1 suggestion could not be read; see the review list", "/review", null]);
      const urls = requests();
      expect(lists(urls).length).toBe(1);
      expect(details(urls)).toEqual([]);
      // Filter off: no point is read.
      expect(records(urls)).toEqual([]);
    }),
  90_000,
);

test(
  "a place with two suggestions: both, oldest first, as diffs, long text cut, with their links; one detail call each",
  () =>
    report(async () => {
      const requests = await open(
        "/?place=water/101",
        "reader",
        `document.querySelectorAll("[data-pending-diff]").length === 2`,
      );
      const p = page();
      const section = await p.evaluate<Record<string, unknown>>(`(() => {
        const s = document.querySelector("[data-pending-section]");
        const items = [...s.querySelectorAll("[data-pending-suggestion]")];
        return {
          heading: s.querySelector("h3").textContent,
          order: items.map((li) => li.getAttribute("data-pending-suggestion")),
          first: [...items[0].querySelectorAll("[data-field]")].map((d) => [d.getAttribute("data-field"), d.querySelector("[data-before]")?.textContent, d.querySelector("[data-after]")?.textContent]),
          secondAfter: items[1].querySelector('[data-field="description"] [data-after]').textContent,
          links: items.map((li) => [...li.querySelectorAll("a")].map((a) => [a.textContent, a.getAttribute("href"), Math.round(a.getBoundingClientRect().height)])),
          buttons: [...s.querySelectorAll("button")].map((b) => b.textContent),
        };
      })()`);
      expect(section.heading).toBe("Suggestions waiting (2)");
      expect(section.order).toEqual([ids.nameEdit, ids.longEdit]);
      expect(section.first).toEqual([
        [
          "name",
          "Before: Example Square bottle filler",
          "After: Example Square bottle filler, east gate",
        ],
      ]);
      const after = String(section.secondAfter).replace(/^After: /u, "");
      expect(after.endsWith("…")).toBe(true);
      expect([...after].length).toBe(DIFF_VALUE_MAX);
      const prs = [ids.nameEdit, ids.longEdit].map(
        (id) => fake.pullsFor(`${BRANCH_PREFIX}${id}`)[0],
      );
      expect(section.links).toEqual(
        [ids.nameEdit, ids.longEdit].map((id, index) => [
          ["See the whole suggestion", `/review/${id}`, 44],
          [`Pull request #${prs[index]?.number}`, prs[index]?.html_url, 44],
        ]),
      );
      // No accept or reject here.
      expect(section.buttons).toEqual([]);
      expect(details(requests()).toSorted()).toEqual(
        [ids.nameEdit, ids.longEdit].map((id) => `/api/v0/submissions/${id}`).toSorted(),
      );
      await shoot("panel-two-suggestions", 1280);
    }),
  90_000,
);

test(
  "a conflict with a change accepted since is marked in words; a place without suggestions makes no call",
  () =>
    report(async () => {
      await open(
        "/?place=water/103",
        "reader",
        `document.querySelector("[data-pending-diff]") !== null`,
      );
      const p = page();
      expect(
        await p.evaluate<string>(
          `document.querySelector("[data-pending-conflict]")?.textContent ?? ""`,
        ),
      ).toContain("Conflicts with a change accepted since it was sent");
      const none = await open(
        "/?place=water/102",
        "reader",
        `document.querySelector('[aria-label="Close details"]') !== null && document.querySelector("[data-pending-count]") !== null`,
      );
      expect(
        await p.evaluate<boolean>(`document.querySelector("[data-pending-section]") === null`),
      ).toBe(true);
      expect(details(none())).toEqual([]);
      await open(
        "/?place=food/201",
        "reader",
        `document.querySelector("[data-pending-diff]") !== null`,
      );
      await shoot("panel-one-edit", 1280);
    }),
  90_000,
);

test(
  "the filter alone, then with a type filter: AND; the empty state; turning it on reads the list again",
  () =>
    report(async () => {
      const p = page();
      const requests = await open(
        "/",
        "reader",
        `document.querySelector("[data-pending-filter] input") !== null`,
      );
      expect(records(requests())).toEqual([]);
      await p.evaluate(`document.querySelector("[data-pending-filter] input").click()`);
      await p.waitFor(`${attr("data-feature-count")} === "4"`);
      await new Promise((resolve) => setTimeout(resolve, 800));
      expect(await p.evaluate<string>(`location.search`)).toBe("?pending=1");
      // Two places and the two suggested new places; the list read again, and each suggested
      // record read once, by ref at its submission's branch.
      expect(
        (await p.evaluate<string>(attr("data-suggested-paths"))).split(" ").toSorted(),
      ).toEqual([`bathroom/${NEW_ID}`, `food/${NEW_FOOD_ID}`]);
      expect(
        await p.evaluate<string>(`document.querySelector("summary [role=status]").textContent`),
      ).toBe("4 places shown");
      expect(lists(requests()).length).toBe(2);
      expect(records(requests()).toSorted()).toEqual(
        [
          `bathroom/${NEW_ID}@${refOf(ids.added)}`,
          `food/${NEW_FOOD_ID}@${refOf(ids.addedFood)}`,
        ].toSorted(),
      );
      // Off and on again: the list read again, no point read again.
      await p.evaluate(`document.querySelector("[data-pending-filter] input").click()`);
      await p.waitFor(`${attr("data-suggested-paths")} === ""`);
      await p.evaluate(`document.querySelector("[data-pending-filter] input").click()`);
      await p.waitFor(`${attr("data-feature-count")} === "4"`);
      await new Promise((resolve) => setTimeout(resolve, 800));
      expect(lists(requests()).length).toBe(3);
      expect(records(requests()).length).toBe(2);
      await shoot("filter-on", 1280);
      if (screenshots) {
        // Close up, for a person to see the ring and the plus pin: wheel in on the cluster.
        const at = await p.evaluate<[number, number]>(`(() => {
          const r = document.querySelector(".maplibregl-canvas").getBoundingClientRect();
          return [r.left + r.width * 0.436, r.top + r.height * 0.656];
        })()`);
        for (let step = 0; step < 5; step += 1) {
          // oxlint-disable-next-line no-await-in-loop -- one wheel step at a time
          await p.send("Input.dispatchMouseEvent", {
            type: "mouseWheel",
            x: at[0],
            y: at[1],
            deltaX: 0,
            deltaY: -300,
          });
          // oxlint-disable-next-line no-await-in-loop -- let the map follow
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
        await new Promise((resolve) => setTimeout(resolve, 2500));
        await shoot("filter-on-close-up", 1280);
      }

      // With Water hidden: the food site and the two suggested places.
      await open("/?pending=1&hide=WATER", "reader", `${attr("data-feature-count")} === "3"`);
      expect(
        (await p.evaluate<string>(attr("data-suggested-paths"))).split(" ").toSorted(),
      ).toEqual([`bathroom/${NEW_ID}`, `food/${NEW_FOOD_ID}`]);
      // Only bathrooms: the suggested bathroom alone.
      await open(
        "/?pending=1&hide=WATER,FOOD,FORAGE",
        "reader",
        `${attr("data-feature-count")} === "1"`,
      );
      expect(await p.evaluate<string>(attr("data-suggested-paths"))).toBe(`bathroom/${NEW_ID}`);
      // Only foraging sites: none has a suggestion.
      await open(
        "/?pending=1&hide=WATER,FOOD,BATHROOM",
        "reader",
        `document.querySelector("[data-pending-empty]") !== null`,
      );
      expect(
        await p.evaluate<string>(`document.querySelector("[data-pending-empty]").textContent`),
      ).toBe("No suggestions waiting among the places shown");
      expect(await p.evaluate<string>(attr("data-feature-count"))).toBe("0");
    }),
  90_000,
);

test(
  "a suggested new place: its own pin with the filter on, and a panel of its fields, all new, with the links",
  () =>
    report(async () => {
      const p = page();
      const requests = await open(
        `/?pending=1&place=bathroom/${NEW_ID}`,
        "reader",
        `document.querySelector("[data-suggested-panel] [data-pending-diff]") !== null`,
      );
      const panel = await p.evaluate<Record<string, unknown>>(`(() => {
        const a = document.querySelector("[data-suggested-panel]");
        return {
          heading: a.querySelector("h2").textContent,
          sub: a.querySelector("h2 + p").textContent,
          before: a.querySelectorAll("[data-before]").length,
          name: a.querySelector('[data-field="name"] dd').textContent,
          links: [...a.querySelectorAll("a")].map((x) => x.textContent),
        };
      })()`);
      expect(panel).toMatchObject({
        heading: "Invented new restroom",
        sub: "Suggested new bathroom · not on the map yet",
        before: 0,
        name: "New: Invented new restroom",
      });
      expect((panel.links as string[])[0]).toBe("See the whole suggestion");
      expect(details(requests())).toEqual([`/api/v0/submissions/${ids.added}`]);
      await shoot("suggested-new-place", 1280);
      // With the filter off, the pin does not show.
      await open("/", "reader", `document.querySelector("[data-pending-count]") !== null`);
      expect(await p.evaluate<string>(attr("data-suggested-paths"))).toBe("");
    }),
  90_000,
);

for (const who of ["nobody", "outsider"] as const) {
  test(
    `${who === "nobody" ? "signed out" : "signed in without access"}: no ring, no filter, no section, nothing sent`,
    () =>
      report(async () => {
        const p = page();
        const requests = await open(
          "/?place=water/101&pending=1",
          who,
          `document.querySelector('[aria-label="Close details"]') !== null && document.querySelector("[data-account]") !== null`,
        );
        // Let the route answer and anything that would follow it.
        await new Promise((resolve) => setTimeout(resolve, 800));
        expect(
          await p.evaluate<boolean>(
            `document.querySelector("[data-pending-filter], [data-pending-section]") === null`,
          ),
        ).toBe(true);
        expect(await p.evaluate<string>(attr("data-ringed-count"))).toBe("0");
        expect(await p.evaluate<string>(attr("data-suggested-paths"))).toBe("");
        // ?pending=1 does nothing: every place shows.
        expect(Number(await p.evaluate<string>(attr("data-feature-count")))).toBeGreaterThan(4);
        expect(await p.evaluate<string>(`${map}.getAttribute("aria-label")`)).not.toContain("ring");
        expect(details(requests())).toEqual([]);
        expect(records(requests())).toEqual([]);
        expect(
          await p.evaluate<boolean>(`document.querySelector("[data-pending-unreadable]") === null`),
        ).toBe(true);
        // The list refused it: 401 signed out, 403 without access, private.
        const answer = await get(
          LIST,
          who === "outsider" ? `phlask-session=${sessions.outsider}` : "",
        );
        expect(answer.status).toBe(who === "outsider" ? 403 : 401);
        expect(answer.headers["cache-control"]).toBe("private, no-store");
        expect(answer.headers.vary).toBe("Cookie");
        if (who === "nobody") {
          await shoot("signed-out", 1280);
        }
      }),
    90_000,
  );
}

test(
  "the unreadable suggestion is on the review list as before, and its place shows no section",
  () =>
    report(async () => {
      const p = page();
      await p.setViewport(1280, 800, false);
      await p.send("Network.clearBrowserCookies");
      await p.send("Network.setCookie", {
        name: "phlask-session",
        value: sessions.reader,
        domain: HOST,
        path: "/",
      });
      await p.goto(`${base()}/review`);
      await p.waitFor(`document.querySelector("[data-review-list]") !== null`, 30_000);
      expect(
        await p.evaluate<boolean>(
          `document.querySelector('[data-submission-id="${ids.broken}"]') !== null`,
        ),
      ).toBe(true);
    }),
  90_000,
);

test(
  "at 390 wide: the panel's diff and the filter fit, with 44 px targets and nothing scrolling sideways",
  () =>
    report(async () => {
      const p = page();
      const checks: [string, string, "reader" | "nobody", string, string?][] = [
        [
          "panel-two-suggestions",
          "/?place=water/101",
          "reader",
          `document.querySelectorAll("[data-pending-diff]").length === 2`,
        ],
        [
          "panel-one-edit",
          "/?place=food/201",
          "reader",
          `document.querySelector("[data-pending-diff]") !== null`,
        ],
        [
          "filter-on",
          "/?pending=1",
          "reader",
          `document.querySelector("[data-pending-filter]") !== null || document.querySelector("details summary") !== null`,
          "open",
        ],
        [
          "suggested-new-place",
          `/?pending=1&place=bathroom/${NEW_ID}`,
          "reader",
          `document.querySelector("[data-suggested-panel] [data-pending-diff]") !== null`,
        ],
        [
          "signed-out",
          "/?place=water/101",
          "nobody",
          `document.querySelector('[aria-label="Close details"]') !== null`,
        ],
      ];
      for (const [name, url, who, ready, legend] of checks) {
        // oxlint-disable-next-line no-await-in-loop -- one page at a time
        await open(url, who, ready, 390);
        if (legend === "open") {
          // oxlint-disable-next-line no-await-in-loop -- in order
          await p.evaluate(`document.querySelector("details").open = true`);
          // oxlint-disable-next-line no-await-in-loop -- in order
          await p.waitFor(`document.querySelector("[data-pending-filter] input") !== null`);
        }
        // oxlint-disable-next-line no-await-in-loop -- in order
        const result = await measure(p);
        const panelTargets = result.smallTargets.filter((box) => !box.what.includes("maplibregl"));
        expect({
          name,
          overflowX: result.overflowX,
          small: panelTargets,
          sideways: result.scrollsSideways,
        }).toEqual({
          name,
          overflowX: 0,
          small: [],
          sideways: [],
        });
        // oxlint-disable-next-line no-await-in-loop -- in order
        await shoot(name, 390);
      }
    }),
  120_000,
);
