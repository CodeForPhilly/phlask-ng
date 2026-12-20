// Starts the app the way `bun run dev` does, on a synthetic data repository,
// opens it in headless Chrome and checks the map draws the places it should.
// Needs Chrome (CHROME_PATH, default /usr/bin/google-chrome) and the network
// for the basemap.

import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { SAMPLE_RESOURCES, buildSampleRepo } from "../server/sample-data.ts";
import { Browser } from "./support/chrome.ts";
import { type DevServer, projectRoot, startDevServer } from "./support/devServer.ts";

mkdirSync(path.join(projectRoot, ".data/test"), { recursive: true });
const scratch = mkdtempSync(path.join(projectRoot, ".data/test/smoke-"));
const operational = SAMPLE_RESOURCES.filter((resource) => resource.status === "OPERATIONAL").length;
const closed = SAMPLE_RESOURCES.filter((resource) => resource.status === "NONOPERATIONAL").length;

let server: DevServer | undefined;
let browser: Browser | undefined;

beforeAll(async () => {
  const upstream = path.join(scratch, "upstream.git");
  await buildSampleRepo(upstream, projectRoot);
  server = await startDevServer({
    PHLASK_DATA_UPSTREAM: upstream,
    PHLASK_DATA_REF: "main",
    PHLASK_DATA_DIR: path.join(scratch, "data"),
  });
  browser = await Browser.launch(scratch);
}, 120_000);

afterAll(async () => {
  await browser?.close();
  await server?.stop();
  rmSync(scratch, { recursive: true, force: true });
});

function page() {
  if (!browser || !server) {
    throw new Error("The browser or the dev server did not start");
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
    throw new Error(
      `${String(error)}\nPage console:\n${logs}\nDev server:\n${server?.output() ?? ""}`,
      { cause: error },
    );
  }
}

test(
  "the map boots and draws every open place",
  () =>
    report(async () => {
      const { page: p, url } = page();
      await p.setViewport(1280, 800);
      await p.goto(`${url}/`);
      await p.waitFor(`document.querySelector("[data-map-ready=true]") !== null`, 60_000);
      await p.waitFor(`${renderedPlaces} === "${operational}"`, 30_000);
      expect(await p.evaluate<string>(shownStatus)).toBe(`${operational} places shown`);
      const stamp = await p.evaluate<string>(`document.querySelector(".font-mono")?.textContent`);
      expect(stamp).toMatch(/main @ [0-9a-f]{7}/u);
    }),
  90_000,
);

test(
  "the closed-places toggle adds them to the map",
  () =>
    report(async () => {
      const { page: p } = page();
      await p.evaluate(`document.querySelector("input[type=checkbox]").click()`);
      await p.waitFor(`${renderedPlaces} === "${operational + closed}"`, 30_000);
      expect(await p.evaluate<string>(`location.search`)).toBe("?closed=1");
    }),
  60_000,
);

test(
  "a place in the URL opens its details",
  () =>
    report(async () => {
      const { page: p, url } = page();
      await p.goto(`${url}/?place=food/201`);
      const heading = await p.waitFor<string>(
        `document.querySelector("#place-heading")?.textContent`,
        30_000,
      );
      expect(heading).toBe("Example Community Pantry");
      const text = await p.evaluate<string>(`document.querySelector("aside").innerText`);
      expect(text).toContain("Fresh food");
      expect(text).toContain("Example Food Network");
      expect(text).toContain("Monday: 9:00 AM to 5:30 PM");
    }),
  60_000,
);

test("the map read the places as GeoJSON from the API, pinned to one commit", () => {
  const { page: p } = page();
  const geojson = p.requests
    .filter((request) => /^https?:/u.test(request))
    .map((request) => new URL(request))
    .filter((request) => request.pathname.endsWith("/v0/sheets/resources/records"));
  expect(geojson.length).toBeGreaterThan(0);
  for (const request of geojson) {
    expect(request.searchParams.get("format")).toBe("geojson");
    expect(request.searchParams.get("ref")).toMatch(/^[0-9a-f]{40}$/u);
  }
});
