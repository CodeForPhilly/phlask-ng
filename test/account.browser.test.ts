// Who is signed in, in the header (specs/screens/account.md), on the app
// server's own build in headless Chrome: sign-in off shows nothing new;
// signed out, a quiet Sign in link back to the page; signed in, the avatar,
// the name and Sign out, with a letter when the picture fails; signed in
// without access, the same header and the review screen's refusal. One
// /auth/me per page load. Against the fake GitHub on 127.0.0.1, invented
// people only. The browser reaches the server as phlask.test (mapped to
// 127.0.0.1), so it is not "this computer" to the server; the session is
// made over plain HTTP the way sign-in makes it, and handed to the browser.
// Needs Chrome (CHROME_PATH, default /usr/bin/google-chrome) and openssl; the basemap's
// network is not needed for what is checked. Set SCREENSHOT_DIR to keep
// screenshots.

import { afterAll, beforeAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import path from "node:path";
import { build } from "vite";
import { type AppServer, startAppServer } from "../server/app-server.ts";
import { NO_REVIEW_ACCESS } from "../server/authorize.ts";
import { ensureDataRepo } from "../server/data-repo.ts";
import { GithubSignIn } from "../server/github-sign-in.ts";
import { SAMPLE_RESOURCES } from "../server/sample-data.ts";
import { readDataSettings } from "../server/settings.ts";
import { SignIn } from "../server/sign-in.ts";
import { Browser, type Page } from "./support/chrome.ts";
import { projectRoot } from "./support/devServer.ts";
import { FakeGithub } from "./support/fakeGithub.ts";

mkdirSync(path.join(projectRoot, ".data/test"), { recursive: true });
const scratch = mkdtempSync(path.join(projectRoot, ".data/test/account-"));
const dist = path.join(scratch, "dist");
const HOST = "phlask.test";
const REPO = "invented-org/invented-data";
const CLIENT_SECRET = `test-client-secret-${crypto.randomUUID()}`;
const SESSION_SECRET = `test-session-secret-${crypto.randomUUID()}`;
const screenshots = process.env.SCREENSHOT_DIR;
/** A 1x1 PNG, for the avatar that loads. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNoAAAAggCBd81ytgAAAABJRU5ErkJggg==",
  "base64",
);

const fake = new FakeGithub(REPO, () => null).start();
fake.clientId = "Iv1.inventedclientid";
fake.clientSecret = CLIENT_SECRET;
// The server keeps only https avatars (GitHub's are), so the pictures are served over
// TLS, with a certificate made for this run that the test's Chrome is told to accept.
const made = spawnSync(
  "openssl",
  [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-days",
    "1",
    "-subj",
    "/CN=127.0.0.1",
    "-keyout",
    path.join(scratch, "pictures.key"),
    "-out",
    path.join(scratch, "pictures.crt"),
  ],
  { encoding: "utf8" },
);
if (made.status !== 0) {
  throw new Error(`openssl could not make the test certificate:\n${made.stderr}`);
}
const pictures = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  tls: {
    key: readFileSync(path.join(scratch, "pictures.key"), "utf8"),
    cert: readFileSync(path.join(scratch, "pictures.crt"), "utf8"),
  },
  fetch: (request) =>
    new URL(request.url).pathname === "/u/101.png"
      ? new Response(PNG, { headers: { "content-type": "image/png" } })
      : new Response("no such picture", { status: 404 }),
});
const picturesUrl = `https://127.0.0.1:${pictures.port}`;
fake.users.set("invented-reader", {
  id: 101,
  login: "invented-reader",
  name: "Invented Reader",
  avatar_url: `${picturesUrl}/u/101.png`,
});
fake.users.set("invented-outsider", {
  id: 102,
  login: "invented-outsider",
  name: null,
  avatar_url: `${picturesUrl}/u/102.png`,
});
fake.permissions.set("invented-reader", { permission: "read", role_name: "read" });

let on: AppServer | undefined;
let off: AppServer | undefined;
let browser: Browser | undefined;
let submissionId = "";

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
      // Loopback http: plain cookie names, which the browser takes over http.
      publicUrl: "http://127.0.0.1:9",
      sessionSecret: SESSION_SECRET,
      log: () => {},
    }),
  });
  off = await startAppServer({ ...common, allowedHosts: [HOST] });
  submissionId = await seed(on);
  browser = await Browser.launch(scratch, [
    `--host-resolver-rules=MAP ${HOST} 127.0.0.1`,
    // Only for the pictures' certificate, made above for this run.
    "--ignore-certificate-errors",
  ]);
}, 180_000);

afterAll(async () => {
  await browser?.close();
  await on?.stop();
  await off?.stop();
  void pictures.stop(true);
  fake.stop();
  rmSync(scratch, { recursive: true, force: true });
});

/** One suggestion waiting, from the loopback, so the list and a detail have something. */
async function seed(server: AppServer): Promise<string> {
  const record = { ...structuredClone(SAMPLE_RESOURCES[0]), id: 2_100_000_201, name: "Invented" };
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

interface Answer {
  status: number;
  headers: Record<string, string | string[] | undefined>;
}

/** A GET under the public name, with a cookie. */
function get(server: AppServer, pathname: string, cookie = ""): Promise<Answer> {
  return new Promise((resolve, reject) => {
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
  });
}

const cookieNamed = (answer: Answer, name: string): string =>
  ((answer.headers["set-cookie"] as string[] | undefined) ?? [])
    .find((line) => line.startsWith(`${name}=`))
    ?.split(";")[0] ?? "";

/** Signs `login` in the way a browser would, and returns the session's cookie value. */
async function sessionFor(login: string): Promise<string> {
  if (!on) {
    throw new Error("the server did not start");
  }
  const start = await get(on, "/auth/github/login");
  const loginCookie = cookieNamed(start, "phlask-login");
  fake.nextUser = login;
  const back = new URL(
    (await fetch(String(start.headers.location), { redirect: "manual" })).headers.get("location") ??
      "",
  );
  const done = await get(on, `${back.pathname}${back.search}`, loginCookie);
  expect(done.status).toBe(303);
  return cookieNamed(done, "phlask-session").split("=")[1] ?? "";
}

function page(): Page {
  if (!browser) {
    throw new Error("the browser did not start");
  }
  return browser.page;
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

/** Opens a page, waits until `ready`, and counts the /auth/me calls this load made. */
async function open(url: string, ready: string): Promise<{ meCalls: () => number }> {
  const p = page();
  const from = p.requests.length;
  const meCalls = () =>
    p.requests.slice(from).filter((request) => new URL(request).pathname === "/auth/me").length;
  await p.goto(url);
  await p.waitFor(ready, 30_000);
  // The map loads the control with its corner: wait for its one call, then a little for any second.
  for (let waited = 0; meCalls() === 0 && waited < 10_000; waited += 100) {
    // oxlint-disable-next-line no-await-in-loop -- polling
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  await new Promise((resolve) => setTimeout(resolve, 500));
  return { meCalls };
}

const account = (selector = "") =>
  `document.querySelector(${JSON.stringify(`[data-account]${selector}`)})`;
const listShown = `document.querySelector("[data-review-list], [data-review-empty], [data-sign-in], [role=alert]") !== null`;
const cornerShown = `[...document.querySelectorAll("a")].some((a) => a.textContent === "Review suggestions")`;

async function setSession(value: string, domain = HOST): Promise<void> {
  const p = page();
  await p.send("Network.clearBrowserCookies");
  if (value !== "") {
    await p.send("Network.setCookie", { name: "phlask-session", value, domain, path: "/" });
  }
}

test(
  "sign-in off: the header shows nothing new, on the list and the map",
  () =>
    report(async () => {
      const p = page();
      await p.setViewport(1280, 800);
      const url = `http://${HOST}:${new URL(off?.url ?? "").port}`;
      // The list is open with sign-in off.
      const list = await open(`${url}/review`, listShown);
      expect(await p.evaluate<boolean>(`${account()} === null`)).toBe(true);
      expect(await p.evaluate<boolean>(`document.querySelector("[data-sign-in]") === null`)).toBe(
        true,
      );
      expect(await p.evaluate<string>(`document.querySelector("main").innerText`)).not.toMatch(
        /Sign in|Sign out|Signed in/u,
      );
      expect(list.meCalls()).toBe(1);
      const map = await open(`${url}/`, cornerShown);
      expect(await p.evaluate<boolean>(`${account()} === null`)).toBe(true);
      expect(map.meCalls()).toBe(1);
    }),
  90_000,
);

test(
  "signed out: a quiet Sign in link that returns to the page, or to the list from the map",
  () =>
    report(async () => {
      const p = page();
      await setSession("");
      const url = `http://${HOST}:${new URL(on?.url ?? "").port}`;
      const list = await open(
        `${url}/review`,
        account(`[data-account="signed-out"]`) + " !== null",
      );
      const href = (selector: string) =>
        p.evaluate<string>(
          `document.querySelector(${JSON.stringify(selector)}).getAttribute("href")`,
        );
      expect(await href("[data-account] a")).toBe("/auth/github/login?return=%2Freview");
      expect(await p.evaluate<string>(`${account()}.innerText.trim()`)).toBe("Sign in");
      // The page's own prompt explains the 401, with its button.
      expect(
        await p.evaluate<string>(`document.querySelector("[data-sign-in]").innerText`),
      ).toContain("Only people with access to the data repository");
      expect(list.meCalls()).toBe(1);
      await shoot(p, "account-signed-out.png");

      await open(`${url}/review/${submissionId}`, account() + " !== null");
      expect(await href("[data-account] a")).toBe(
        `/auth/github/login?return=%2Freview%2F${submissionId}`,
      );
      await open(`${url}/`, `${cornerShown} && ${account()} !== null`);
      expect(await href("[data-account] a")).toBe("/auth/github/login?return=%2Freview");
    }),
  90_000,
);

test(
  "signed in: the avatar, the name and Sign out at the header's end; one /auth/me for header and list",
  () =>
    report(async () => {
      const p = page();
      await setSession(await sessionFor("invented-reader"));
      const url = `http://${HOST}:${new URL(on?.url ?? "").port}`;
      const list = await open(
        `${url}/review`,
        `${account(`[data-account="signed-in"]`)} !== null && document.querySelector("[data-review-list]") !== null && document.querySelector("[data-avatar=image]")?.complete`,
      );
      const image = await p.evaluate<Record<string, unknown>>(`(() => {
        const img = document.querySelector("[data-avatar=image]");
        return { alt: img.getAttribute("alt"), loading: img.getAttribute("loading"),
          referrer: img.getAttribute("referrerpolicy"), width: img.getBoundingClientRect().width,
          natural: img.naturalWidth, src: img.getAttribute("src") };
      })()`);
      expect(image).toEqual({
        alt: "",
        loading: "lazy",
        referrer: "no-referrer",
        width: 24,
        natural: 1,
        src: `${picturesUrl}/u/101.png`,
      });
      expect(
        await p.evaluate<string>(`document.querySelector("[data-account-name]").textContent`),
      ).toBe("Invented Reader");
      const control = await p.evaluate<Record<string, unknown>>(`(() => {
        const group = document.querySelector("[data-account]");
        const form = group.querySelector("form");
        const button = form.querySelector("button");
        return { role: group.getAttribute("role"), label: group.getAttribute("aria-label"),
          method: form.getAttribute("method"), action: form.getAttribute("action"),
          button: button.textContent, type: button.type, height: button.getBoundingClientRect().height,
          inHeader: group.closest("header") !== null,
          beforeHeading: !!(group.compareDocumentPosition(document.querySelector("h1")) & Node.DOCUMENT_POSITION_FOLLOWING) };
      })()`);
      expect(control).toMatchObject({
        role: "group",
        label: "Your account",
        method: "post",
        action: "/auth/logout",
        button: "Sign out",
        type: "submit",
        inHeader: true,
        beforeHeading: true,
      });
      expect(control.height as number).toBeGreaterThanOrEqual(44);
      // The old line is gone: who is signed in is said once, in the header.
      const text = await p.evaluate<string>(`document.querySelector("main").innerText`);
      expect(text).not.toContain("Signed in as");
      expect(text.match(/Sign out/gu)?.length).toBe(1);
      expect(list.meCalls()).toBe(1);
      await shoot(p, "account-signed-in.png");

      // Keyboard: the back link, then Sign out, then the list.
      const order = await p.evaluate<string[]>(
        `[...document.querySelectorAll("a[href], button, input, textarea, select")].filter((e) => !e.disabled).map((e) => e.textContent.trim()).slice(0, 2)`,
      );
      expect(order).toEqual(["Back to the map", "Sign out"]);

      await open(`${url}/`, `${cornerShown} && ${account(`[data-account="signed-in"]`)} !== null`);
      expect(
        await p.evaluate<string>(`document.querySelector("[data-account-name]").textContent`),
      ).toBe("Invented Reader");
      await shoot(p, "account-map-signed-in.png");
    }),
  90_000,
);

test(
  "signed in without access, no name and a picture that fails: the login, a letter, and the refusal",
  () =>
    report(async () => {
      const p = page();
      await setSession(await sessionFor("invented-outsider"));
      const url = `http://${HOST}:${new URL(on?.url ?? "").port}`;
      await open(
        `${url}/review`,
        `document.querySelector("[data-avatar=fallback]") !== null && document.querySelector("[role=alert]") !== null`,
      );
      expect(
        await p.evaluate<string>(`document.querySelector("[data-account-name]").textContent`),
      ).toBe("invented-outsider");
      const letter = await p.evaluate<Record<string, unknown>>(`(() => {
        const span = document.querySelector("[data-avatar=fallback]");
        return { text: span.textContent, hidden: span.getAttribute("aria-hidden"),
          width: span.getBoundingClientRect().width };
      })()`);
      expect(letter).toEqual({ text: "i", hidden: "true", width: 24 });
      expect(
        await p.evaluate<string>(`document.querySelector("[role=alert]").innerText`),
      ).toContain(NO_REVIEW_ACCESS);
      expect(await p.evaluate<boolean>(`document.querySelector("[data-sign-in]") === null`)).toBe(
        true,
      );
      await shoot(p, "account-no-access.png");
    }),
  60_000,
);

test(
  "Sign out works from the header: back to the list, signed out",
  () =>
    report(async () => {
      const p = page();
      // From the server's own name, whose Origin the logout takes.
      if (!on) {
        throw new Error("the server did not start");
      }
      await setSession(await sessionFor("invented-reader"), "127.0.0.1");
      await open(`${on.url}/review`, `${account(`[data-account="signed-in"]`)} !== null`);
      await p.evaluate(`document.querySelector("[data-account-sign-out]").click()`);
      await p.waitFor(`${account(`[data-account="signed-out"]`)} !== null`, 30_000);
      expect(await p.evaluate<string>(`location.pathname`)).toBe("/review");
    }),
  60_000,
);
