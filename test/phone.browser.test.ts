// The app at phone size (specs/screens/*.md § Small screens): every screen of
// the app server's build at 390x844 and 360x640, with sign-in off and on
// (signed out and signed in), in headless Chrome as a phone (touch, mobile
// viewport). Each screen is measured in the page (test/support/phone.ts): no
// sideways scroll, no fixed control over another, no tap target under 44 px,
// no text cut off. Assertions, not pixel snapshots. Against the fake GitHub on
// 127.0.0.1, invented people and records only; the browser reaches the
// servers as phlask.test. Needs Chrome (CHROME_PATH, default
// /usr/bin/google-chrome); the basemap's network is not needed for what is
// checked. Set SCREENSHOT_DIR to keep a screenshot of every screen at 390x844.
// Set PHONE_REPORT=1 to print every measurement, PHONE_ALL_SIZES=1 to keep
// screenshots at 360x640 too.

import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import path from "node:path";
import { build } from "vite";
import { type AppServer, startAppServer } from "../server/app-server.ts";
import { ensureDataRepo } from "../server/data-repo.ts";
import { GithubSignIn } from "../server/github-sign-in.ts";
import { SAMPLE_RESOURCES } from "../server/sample-data.ts";
import { readDataSettings } from "../server/settings.ts";
import { SignIn } from "../server/sign-in.ts";
import { Browser, type Page } from "./support/chrome.ts";
import { projectRoot } from "./support/devServer.ts";
import { FakeGithub } from "./support/fakeGithub.ts";
import { type PhoneReport, measure } from "./support/phone.ts";

mkdirSync(path.join(projectRoot, ".data/test"), { recursive: true });
const scratch = mkdtempSync(path.join(projectRoot, ".data/test/phone-"));
const dist = path.join(scratch, "dist");
const HOST = "phlask.test";
const REPO = "invented-org/invented-data";
const CLIENT_SECRET = `test-client-secret-${crypto.randomUUID()}`;
const screenshots = process.env.SCREENSHOT_DIR;
const printReports = process.env.PHONE_REPORT === "1";

const fake = new FakeGithub(REPO, () => null).start();
fake.clientId = "Iv1.inventedclientid";
fake.clientSecret = CLIENT_SECRET;
// A long name, to see that it is cut with its title kept.
fake.users.set("invented-reviewer", {
  id: 201,
  login: "invented-reviewer",
  name: "Invented Reviewer With A Rather Long Name",
  avatar_url: "",
});
fake.permissions.set("invented-reviewer", { permission: "read", role_name: "read" });

let on: AppServer | undefined;
let off: AppServer | undefined;
let browser: Browser | undefined;
let submissionId = "";
let session = "";

beforeAll(async () => {
  await build({
    configFile: path.join(projectRoot, "vite.config.ts"),
    root: projectRoot,
    logLevel: "silent",
    build: { outDir: dist, emptyOutDir: true },
  });
  const settings = readDataSettings({ PHLASK_DATA_DIR: path.join(scratch, "data") }, projectRoot);
  const repo = await ensureDataRepo(settings);
  const provider = new GithubSignIn({
    clientId: fake.clientId,
    clientSecret: CLIENT_SECRET,
    webUrl: fake.url,
    apiUrl: fake.url,
    repo: REPO,
    timeoutMs: 2_000,
  });
  const common = { distDir: dist, gitDir: repo.gitDir, branch: repo.ref, port: 0 };
  on = await startAppServer({
    ...common,
    allowedHosts: [HOST],
    signIn: new SignIn({
      providers: [provider],
      roles: { github: provider },
      reviewRole: "read",
      publicUrl: "http://127.0.0.1:9",
      sessionSecret: `test-session-secret-${crypto.randomUUID()}`,
      log: () => {},
    }),
  });
  off = await startAppServer({ ...common, allowedHosts: [HOST] });
  submissionId = await seed(off);
  session = await sessionFor("invented-reviewer");
  browser = await Browser.launch(scratch, [`--host-resolver-rules=MAP ${HOST} 127.0.0.1`]);
}, 180_000);

afterAll(async () => {
  await browser?.close();
  await on?.stop();
  await off?.stop();
  fake.stop();
  rmSync(scratch, { recursive: true, force: true });
});

/** One suggestion waiting: an edit with a long name, so the list and the detail have something to wrap. */
async function seed(server: AppServer): Promise<string> {
  const response = await fetch(new URL("/api/v0/submissions", server.url), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-phlask-form-age": "5000",
      "idempotency-key": crypto.randomUUID(),
    },
    body: JSON.stringify({
      message: `Suggest an edit to ${SAMPLE_RESOURCES[0]?.name} (water/101)`,
      changes: [
        {
          op: "patch",
          sheet: "resources",
          path: "water/101",
          patch: {
            name: "Example Square bottle filler by the north gate, next to the playground entrance",
            description:
              "Invented. A longer description with a long unbroken address-like token: https://example.invalid/a/very/long/path/that/does/not/break/easily/on/a/phone",
            lastModified: "2026-12-24T10:00:00",
          },
        },
      ],
    }),
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as { submission: { id: string } }).submission.id;
}

function get(server: AppServer, pathname: string, cookie = "") {
  return new Promise<{ status: number; headers: Record<string, string | string[] | undefined> }>(
    (resolve, reject) => {
      const req = httpRequest(
        {
          host: "127.0.0.1",
          port: new URL(server.url).port,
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
  if (!on) {
    throw new Error("the server did not start");
  }
  const start = await get(on, "/auth/github/login");
  fake.nextUser = login;
  const back = new URL(
    (await fetch(String(start.headers.location), { redirect: "manual" })).headers.get("location") ??
      "",
  );
  const done = await get(
    on,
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

const base = (server: AppServer | undefined) => `http://${HOST}:${new URL(server?.url ?? "").port}`;

/** The map's fixed controls, which must not cover one another. */
const MAP_FIXED = [
  "main > div.absolute.top-3.left-3 > details",
  ".maplibregl-ctrl-top-right .maplibregl-ctrl-group",
  ".maplibregl-ctrl-bottom-right .maplibregl-ctrl-attrib",
  ".maplibregl-ctrl-bottom-left .maplibregl-ctrl",
  "[data-map-corner] > *",
  "[data-data-stamp]",
];

interface Screen {
  name: string;
  server: () => AppServer | undefined;
  path: () => string;
  signedIn?: boolean;
  ready: string;
  fixed?: string[];
}

const corner = `[...document.querySelectorAll("a")].some((a) => a.textContent === "Review suggestions")`;
const controls = `document.querySelector(".maplibregl-ctrl-top-right .maplibregl-ctrl-group") !== null`;

const SCREENS: Screen[] = [
  {
    name: "map",
    server: () => off,
    path: () => "/",
    ready: `${corner} && ${controls}`,
    fixed: MAP_FIXED,
  },
  {
    name: "map-signed-out",
    server: () => on,
    path: () => "/",
    ready: `${corner} && ${controls} && document.querySelector("[data-account]") !== null`,
    fixed: MAP_FIXED,
  },
  {
    name: "map-signed-in",
    server: () => on,
    path: () => "/",
    signedIn: true,
    ready: `${corner} && ${controls} && document.querySelector("[data-account=signed-in]") !== null`,
    fixed: MAP_FIXED,
  },
  {
    name: "place-details",
    server: () => off,
    path: () => "/?place=water/101",
    ready: `document.querySelector('[aria-label="Close details"]') !== null`,
  },
  {
    name: "suggest-form",
    server: () => off,
    path: () => "/?suggest=new",
    ready: `document.querySelector("form textarea, form input[type=text]") !== null`,
  },
  {
    name: "review-list",
    server: () => off,
    path: () => "/review",
    ready: `document.querySelector("[data-review-list]") !== null`,
  },
  {
    name: "review-list-signed-out",
    server: () => on,
    path: () => "/review",
    ready: `document.querySelector("[data-sign-in]") !== null && document.querySelector("[data-account]") !== null`,
  },
  {
    name: "review-list-signed-in",
    server: () => on,
    path: () => "/review",
    signedIn: true,
    ready: `document.querySelector("[data-review-list]") !== null && document.querySelector("[data-account=signed-in]") !== null`,
  },
  {
    name: "review-detail",
    server: () => off,
    path: () => `/review/${submissionId}`,
    ready: `document.querySelector("[data-review-fields]") !== null && document.querySelector("[data-review-check]") !== null`,
  },
  {
    name: "review-detail-signed-in",
    server: () => on,
    path: () => `/review/${submissionId}`,
    signedIn: true,
    ready: `document.querySelector("[data-review-fields]") !== null && document.querySelector("[data-account=signed-in]") !== null`,
  },
];

const SIZES: [number, number][] = [
  [390, 844],
  [360, 640],
];

/** Opens a screen at a size and measures it. */
async function visit(screen: Screen, [width, height]: [number, number]): Promise<PhoneReport> {
  const p = page();
  await p.setViewport(width, height, true);
  await p.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await p.send("Network.clearBrowserCookies");
  if (screen.signedIn) {
    await p.send("Network.setCookie", {
      name: "phlask-session",
      value: session,
      domain: HOST,
      path: "/",
    });
  }
  await p.goto(`${base(screen.server())}${screen.path()}`);
  try {
    await p.waitFor(screen.ready, 30_000);
  } catch (error) {
    const html = await p
      .evaluate<string>(`document.querySelector("main")?.outerHTML ?? ""`)
      .catch(() => "");
    throw new Error(`${String(error)}\n${html}\n${p.logs.join("\n")}`, { cause: error });
  }
  // Fonts, the map's controls and the account control settle.
  await new Promise((resolve) => setTimeout(resolve, 800));
  const report = await measure(p, screen.fixed ?? []);
  if (printReports) {
    console.log(`${screen.name} ${width}x${height}`, JSON.stringify(report, null, 1));
  }
  if (screenshots && (width === 390 || process.env.PHONE_ALL_SIZES === "1")) {
    mkdirSync(screenshots, { recursive: true });
    writeFileSync(
      path.join(screenshots, `${screen.name}-${width}x${height}.png`),
      await p.screenshot(),
    );
  }
  return report;
}

for (const screen of SCREENS) {
  test(`${screen.name}: no sideways scroll, nothing overlapping, tap targets of 44 px, no text cut off`, async () => {
    for (const size of SIZES) {
      // oxlint-disable-next-line no-await-in-loop -- one browser, one size at a time
      const report = await visit(screen, size);
      const where = `${screen.name} at ${size.join("x")}`;
      // Every check at once, so a failure lists all that is wrong at this size.
      const { overflowX, overlaps, smallTargets, cutText, scrollsSideways } = report;
      expect({ where, overflowX, overlaps, smallTargets, cutText, scrollsSideways }).toEqual({
        where,
        overflowX: 0,
        overlaps: [],
        smallTargets: [],
        cutText: [],
        scrollsSideways: [],
      });
    }
  }, 90_000);
}
