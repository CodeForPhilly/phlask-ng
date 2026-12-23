// Builds the static site from the invented sample data, serves it from a
// plain static file server under /phlask-ng/ (as GitHub Pages does), opens it
// in headless Chrome and checks the map, the legend, a deep link after a hard
// reload, that the places come from the GeoJSON file, and that nothing asks
// for the data API. Needs Chrome (CHROME_PATH,
// default /usr/bin/google-chrome) and the network for the basemap.

import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { SAMPLE_RESOURCES } from "../server/sample-data.ts";
import { readDataSettings } from "../server/settings.ts";
import { exportStaticSite } from "../server/static-export.ts";
import { type StaticServer, startStaticServer } from "../server/static-server.ts";
import { Browser } from "./support/chrome.ts";
import { projectRoot } from "./support/devServer.ts";

mkdirSync(path.join(projectRoot, ".data/test"), { recursive: true });
const scratch = mkdtempSync(path.join(projectRoot, ".data/test/static-"));
const BASE = "/phlask-ng/";
const operational = SAMPLE_RESOURCES.filter((resource) => resource.status === "OPERATIONAL");
const closed = SAMPLE_RESOURCES.filter((resource) => resource.status === "NONOPERATIONAL").length;
const openWater = operational.filter((resource) => resource.resourceType === "WATER").length;

let server: StaticServer | undefined;
let browser: Browser | undefined;

beforeAll(async () => {
  const outDir = path.join(scratch, "site");
  await exportStaticSite({
    settings: readDataSettings({ PHLASK_DATA_DIR: path.join(scratch, "data") }, projectRoot),
    outDir,
    base: BASE,
    viteLogLevel: "silent",
  });
  server = startStaticServer({ dir: outDir, base: BASE });
  browser = await Browser.launch(scratch);
}, 120_000);

afterAll(async () => {
  await browser?.close();
  await server?.stop();
  rmSync(scratch, { recursive: true, force: true });
});

function page() {
  if (!browser || !server) {
    throw new Error("The browser or the static server did not start");
  }
  return { page: browser.page, url: server.url };
}

const renderedPlaces = `document.querySelector("[data-rendered-places]")?.dataset.renderedPlaces`;
const shownStatus = `document.querySelector("summary [role=status]")?.textContent`;

async function report<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    const logs = browser?.page.logs.join("\n") ?? "";
    const requests = server?.requests.join("\n") ?? "";
    throw new Error(`${String(error)}\nPage console:\n${logs}\nRequests:\n${requests}`, {
      cause: error,
    });
  }
}

test(
  "the static site boots under its base path and draws every open place",
  () =>
    report(async () => {
      const { page: p, url } = page();
      await p.setViewport(1280, 800);
      await p.goto(url);
      await p.waitFor(`document.querySelector("[data-map-ready=true]") !== null`, 60_000);
      await p.waitFor(`${renderedPlaces} === "${operational.length}"`, 30_000);
      expect(await p.evaluate<string>(shownStatus)).toBe(`${operational.length} places shown`);
      const stamp = await p.evaluate<string>(`document.querySelector(".font-mono")?.textContent`);
      expect(stamp).toMatch(/^Data: sample data · main @ [0-9a-f]{7}$/u);
    }),
  90_000,
);

test(
  "the legend turns a type off and on, and adds closed places",
  () =>
    report(async () => {
      const { page: p } = page();
      const water = `[...document.querySelectorAll("button[aria-pressed]")].find((b) => b.textContent.includes("Water"))`;
      await p.evaluate(`${water}.click()`);
      await p.waitFor(`${renderedPlaces} === "${operational.length - openWater}"`, 30_000);
      expect(await p.evaluate<string>(`location.pathname + location.search`)).toBe(
        `${BASE}?hide=WATER`,
      );
      await p.evaluate(`${water}.click()`);
      await p.waitFor(`${renderedPlaces} === "${operational.length}"`, 30_000);
      await p.evaluate(`document.querySelector("input[type=checkbox]").click()`);
      await p.waitFor(`${renderedPlaces} === "${operational.length + closed}"`, 30_000);
      expect(await p.evaluate<string>(`location.search`)).toBe("?closed=1");
    }),
  60_000,
);

test(
  "a link to a place opens it, and still does after a hard reload",
  () =>
    report(async () => {
      const { page: p, url } = page();
      const heading = `document.querySelector("#place-heading")?.textContent`;
      await p.goto(`${url}?place=food/201`);
      expect(await p.waitFor<string>(heading, 30_000)).toBe("Example Community Pantry");
      await p.evaluate(`document.querySelector("#place-heading").id = "stale"`);
      await p.reload();
      expect(await p.waitFor<string>(heading, 30_000)).toBe("Example Community Pantry");
      const text = await p.evaluate<string>(`document.querySelector("aside").innerText`);
      expect(text).toContain("Fresh food");
      expect(text).toContain("Example Food Network");
      expect(text).toContain("Monday: 9:00 AM to 5:30 PM");
      expect(await p.evaluate<string>(`location.pathname`)).toBe(BASE);
    }),
  60_000,
);

test(
  "suggesting says it is not available here, and a place offers no edit",
  () =>
    report(async () => {
      const { page: p } = page();
      const details = await p.evaluate<string>(`document.querySelector("aside").innerText`);
      expect(details).not.toContain("Suggest an edit");
      await p.evaluate(`document.querySelector('[aria-label="Close details"]').click()`);
      await p.waitFor(`document.querySelector("#place-heading") === null`);
      await p.evaluate(
        `[...document.querySelectorAll("button")].find((b) => b.textContent === "Suggest a place").click()`,
      );
      const note = await p.waitFor<string>(
        `document.querySelector("[data-static-note]")?.innerText`,
      );
      expect(note).toContain("Suggestions are not available on this static preview.");
      expect(await p.evaluate<boolean>(`document.querySelector("form") === null`)).toBe(true);
      expect(
        await p.evaluate<boolean>(
          `[...document.querySelectorAll("a")].some((a) => a.textContent === "Review suggestions")`,
        ),
      ).toBe(false);
    }),
  60_000,
);

// Checked against the requests the page itself made (Chrome's own log, workers included),
// not against everything the server received: any program on the machine can connect to
// a new local port. On one developer host a port-watching service sent `GET /` to each new
// listener a few seconds after it opened, which failed this test about one run in four.
test("the app asked only for files under the base path, and for nothing at an /api or /auth path", () => {
  const { page: p, url } = page();
  const origin = new URL(url).origin;
  const fromPage = p.requests
    .filter((request) => /^https?:/u.test(request))
    .map((request) => new URL(request));
  const local = fromPage
    .filter((request) => request.origin === origin)
    .map((request) => `${request.pathname}${request.search}`);
  expect(local).toContain(`${BASE}data/current.json`);
  // The places come from gitsheets' GeoJSON, the providers from their plain array
  // (each page load above asks for both).
  const commitFiles = local.filter((request) => request.startsWith(`${BASE}data/commits/`));
  expect(
    [
      ...new Set(commitFiles.map((request) => request.replace(/[0-9a-f]{40}/u, "<commit>"))),
    ].toSorted(),
  ).toEqual([
    `${BASE}data/commits/<commit>/providers.json`,
    `${BASE}data/commits/<commit>/resources.geojson`,
  ]);
  expect(local.filter((request) => !request.startsWith(BASE))).toEqual([]);
  const apiRequests = fromPage
    .filter((request) => /\/api(?:\/|$)/u.test(request.pathname))
    .map((request) => request.href);
  expect(apiRequests).toEqual([]);
  // Nor who is signed in: the static build has no account control (specs/screens/account.md).
  expect(fromPage.filter((request) => request.pathname.includes("/auth/"))).toEqual([]);
});
