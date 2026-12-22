// Suggesting and reviewing, end to end, the way `bun run dev` runs the app:
// on a synthetic data repository whose resources sheet takes suggestions and
// adds one rule of its own (a name of at most 40 characters), in headless
// Chrome on a phone-sized screen. A visitor suggests a place by tapping the
// map; a maintainer finds it in the review list, accepts it, and sees it on
// the map. A suggested edit is refused when accepted under another host name,
// then rejected. A name the data's own rule refuses is shown next to the name.
// Needs Chrome (CHROME_PATH, default /usr/bin/google-chrome) and the network
// for the basemap. Set SCREENSHOT_DIR to keep screenshots.

import { afterAll, beforeAll, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { openRepo } from "gitsheets";
import { SAMPLE_RESOURCES, buildSampleRepo } from "../server/sample-data.ts";
import { MIN_FILL_MS } from "../src/lib/spam.ts";
import { Browser, type Page } from "./support/chrome.ts";
import { type DevServer, projectRoot, startDevServer } from "./support/devServer.ts";

mkdirSync(path.join(projectRoot, ".data/test"), { recursive: true });
const scratch = mkdtempSync(path.join(projectRoot, ".data/test/suggest-"));
const PORT = 5391;
const operational = SAMPLE_RESOURCES.filter((resource) => resource.status === "OPERATIONAL").length;
const NAME = "Test Garden fountain";
const EDITED = "Example Square bottle filler, east gate";
const screenshots = process.env.SCREENSHOT_DIR;

let server: DevServer | undefined;
let browser: Browser | undefined;
const sent: { id?: string; editId?: string; placeId?: string } = {};

beforeAll(async () => {
  const upstream = path.join(scratch, "upstream.git");
  await buildSampleRepo(upstream, projectRoot);
  // The data's own rule, on top of the contract the app carries.
  const config = execFileSync(
    "git",
    ["--git-dir", upstream, "show", "main:.gitsheets/resources.toml"],
    {
      encoding: "utf8",
    },
  );
  const repo = await openRepo({ gitDir: upstream, branch: "main" });
  await repo.transact(
    {
      message: "Names of at most 40 characters",
      author: { name: "test", email: "test@noreply.invalid" },
    },
    async (tx) => {
      tx.writeFile(
        ".gitsheets/resources.toml",
        `${config}\n[gitsheet.schema.properties.name]\nmaxLength = 40\n`,
      );
    },
  );
  server = await startDevServer(
    {
      PHLASK_DATA_UPSTREAM: upstream,
      PHLASK_DATA_REF: "main",
      PHLASK_DATA_DIR: path.join(scratch, "data"),
    },
    60_000,
    { port: PORT },
  );
  browser = await Browser.launch(scratch);
}, 120_000);

afterAll(async () => {
  await browser?.close();
  await server?.stop();
  rmSync(scratch, { recursive: true, force: true });
});

function page(): { page: Page; url: string } {
  if (!browser || !server) {
    throw new Error("The browser or the dev server did not start");
  }
  return { page: browser.page, url: server.url };
}

async function report<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    const logs = browser?.page.logs.join("\n") ?? "";
    throw new Error(
      `${String(error)}\nPage console:\n${logs}\nDev server:\n${server?.output() ?? ""}`,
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

const panel = "document.querySelector('[data-suggest-panel]')";
const renderedPlaces = `document.querySelector("[data-rendered-places]")?.dataset.renderedPlaces`;

/** Types into a form field as React sees it. */
function fill(p: Page, selector: string, value: string): Promise<boolean> {
  return p.evaluate<boolean>(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    if (!element) throw new Error("no " + ${JSON.stringify(selector)});
    const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(element, ${JSON.stringify(value)});
    element.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  })()`);
}

function clickSelector(p: Page, selector: string): Promise<boolean> {
  return p.evaluate<boolean>(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    if (!element) throw new Error("no " + ${JSON.stringify(selector)});
    element.click();
    return true;
  })()`);
}

function clickText(p: Page, tag: string, text: string): Promise<boolean> {
  return p.evaluate<boolean>(`(() => {
    const element = [...document.querySelectorAll(${JSON.stringify(tag)})].find((e) => e.textContent.trim() === ${JSON.stringify(text)});
    if (!element) throw new Error("no " + ${JSON.stringify(`${tag} ${text}`)});
    element.click();
    return true;
  })()`);
}

/** Requests the page made to the submissions route. */
function submissionRequests(p: Page): string[] {
  return p.requests.filter((request) => /\/api\/v0\/submissions(?:\?|$)/u.test(request));
}

async function sendAndWait(p: Page): Promise<string> {
  await clickText(p, "button", "Send for review");
  return p.waitFor<string>(
    `document.querySelector("[data-suggestion-sent]")?.dataset.suggestionSent`,
    MIN_FILL_MS + 30_000,
  );
}

test(
  "a visitor suggests a place by tapping the map, after the form names what is missing",
  () =>
    report(async () => {
      const { page: p, url } = page();
      await p.setViewport(390, 844, true);
      await p.goto(`${url}/`);
      await p.waitFor(`document.querySelector("[data-map-ready=true]") !== null`, 60_000);
      await p.waitFor(`${renderedPlaces} === "${operational}"`, 30_000);

      await clickText(p, "button", "Suggest a place");
      await p.waitFor(`${panel}?.dataset.suggestPanel === "new"`);
      expect(
        await p.evaluate<string>(`document.querySelector("[data-picking]").dataset.picking`),
      ).toBe("true");

      // Sent empty: the app's own check names each required field, and nothing is sent.
      const before = submissionRequests(p).length;
      await clickText(p, "button", "Send for review");
      const problems = await p.waitFor<string>(
        `document.querySelector("[data-suggestion-problems]")?.innerText`,
      );
      expect(problems).toContain("Type of place: Choose one.");
      expect(problems).toContain("Latitude: Set the pin");
      expect(problems).toContain("Who can use it: Choose one.");
      expect(
        await p.evaluate<boolean>(
          `document.activeElement?.hasAttribute("data-suggestion-problems")`,
        ),
      ).toBe(true);
      expect(
        await p.evaluate<string>(
          `document.querySelector('[data-suggest-panel] [name="latitude"]').getAttribute("aria-invalid")`,
        ),
      ).toBe("true");
      expect(submissionRequests(p).length).toBe(before);

      await clickSelector(p, '[data-suggest-panel] [name="resourceType"][value="WATER"]');
      // Tap the map above the form.
      await p.click(195, 160);
      const latitude = await p.waitFor<string>(
        `document.querySelector('[data-suggest-panel] [name="latitude"]').value`,
      );
      expect(Number(latitude)).toBeGreaterThan(39.8);
      expect(Number(latitude)).toBeLessThan(40.2);
      await p.waitFor(`document.querySelector("[data-suggestion-pin]") !== null`);

      await fill(p, '[data-suggest-panel] [name="name"]', NAME);
      await clickSelector(p, '[data-suggest-panel] [name="entryType"][value="OPEN"]');
      await clickSelector(
        p,
        '[data-suggest-panel] [name="water.dispenserType"][value="BOTTLE_FILLER"]',
      );
      await fill(
        p,
        '[data-suggest-panel] [name="description"]',
        "Invented for a test. By the garden gate.",
      );
      await shoot(p, "suggest-form-phone.png");

      sent.id = await sendAndWait(p);
      expect(sent.id).toMatch(/^[0-9a-f]{20}$/u);
      expect(await p.evaluate<string>(`${panel}.innerText`)).toContain(
        "Thanks. A maintainer will review your suggestion before it appears on the map.",
      );
      await shoot(p, "suggest-sent-phone.png");
      // Not on the map until it is accepted.
      expect(await p.evaluate<string>(renderedPlaces)).toBe(`${operational}`);
    }),
  120_000,
);

test(
  "a maintainer finds it in the review list, accepts it, and it is on the map",
  () =>
    report(async () => {
      const { page: p, url } = page();
      if (!sent.id) {
        throw new Error("The first test sent nothing");
      }
      await p.goto(`${url}/review`);
      await p.waitFor(
        `document.querySelector('[data-submission-id="${sent.id}"]') !== null`,
        30_000,
      );
      await clickSelector(p, `[data-submission-id="${sent.id}"]`);
      await p.waitFor(`document.querySelector('[data-review-check="ok"]') !== null`, 30_000);
      const nameRow = await p.evaluate<string>(
        `document.querySelector('[data-field="name"]').innerText`,
      );
      expect(nameRow).toContain(NAME);
      const tapRow = await p.evaluate<string>(
        `document.querySelector('[data-field="water.dispenserType"]').innerText`,
      );
      expect(tapRow).toContain("Water: kind of tap");
      expect(tapRow).toContain("Bottle filler");
      const id = await p.evaluate<string>(`document.querySelector('[data-field="id"]').innerText`);
      sent.placeId = /(\d{10})/u.exec(id)?.[1];
      expect(sent.placeId).toBeDefined();
      await p.waitFor(`document.querySelector("figure .maplibregl-canvas") !== null`, 30_000);
      await shoot(p, "review-detail-phone.png");

      await fill(p, "#accept-message", "Add the test fountain");
      await clickText(p, "button", "Accept");
      await p.waitFor(
        `document.querySelector('[data-review-decided="accepted"]') !== null`,
        30_000,
      );
      await clickText(p, "a", "See it on the map");
      const heading = await p.waitFor<string>(
        `document.querySelector("#place-heading")?.textContent`,
        60_000,
      );
      expect(heading).toBe(NAME);

      await p.goto(`${url}/`);
      await p.waitFor(`document.querySelector("[data-map-ready=true]") !== null`, 60_000);
      await p.waitFor(`${renderedPlaces} === "${operational + 1}"`, 30_000);

      await p.goto(`${url}/review`);
      await p.waitFor(`document.querySelector("[data-review-empty]") !== null`, 30_000);
    }),
  120_000,
);

test(
  "a suggested edit cannot be accepted under another host name, and is rejected",
  () =>
    report(async () => {
      const { page: p, url } = page();
      await p.goto(`${url}/?place=water/101`);
      await p.waitFor(
        `document.querySelector("#place-heading")?.textContent === "Example Square bottle filler"`,
        60_000,
      );
      await clickText(p, "button", "Suggest an edit");
      await p.waitFor(`${panel}?.dataset.suggestPanel === "edit"`);
      expect(
        await p.evaluate<string>(
          `document.querySelector('[data-suggest-panel] [name="name"]').value`,
        ),
      ).toBe("Example Square bottle filler");
      expect(
        await p.evaluate<boolean>(
          `document.querySelector('[data-suggest-panel] [name="resourceType"][value="WATER"]').disabled`,
        ),
      ).toBe(true);
      await fill(p, '[data-suggest-panel] [name="name"]', EDITED);
      sent.editId = await sendAndWait(p);

      {
        // The same review page under another host name. Chrome sends *.localhost to this
        // machine and the dev server serves it, but the rule trusts only the loopback
        // names, as it would refuse a proxy on this machine forwarding a public name.
        const other = url.replace("//localhost", "//review.localhost");
        await p.goto(`${other}/review/${sent.editId}`);
        await p.waitFor(`document.querySelector('[data-review-check="ok"]') !== null`, 30_000);
        const row = await p.evaluate<string>(
          `document.querySelector('[data-field="name"]').innerText`,
        );
        expect(row).toContain("Example Square bottle filler");
        expect(row).toContain(EDITED);
        await clickText(p, "button", "Accept");
        const failure = await p.waitFor<string>(
          `document.querySelector("[data-review-failure]")?.textContent`,
          30_000,
        );
        expect(failure).toContain(
          "Reviewing needs a maintainer running the app on their own computer for now.",
        );
      }

      await p.goto(`${url}/review/${sent.editId}`);
      await p.waitFor(`document.querySelector('[data-review-check="ok"]') !== null`, 30_000);
      await p.evaluate(`window.confirm = () => true`);
      await fill(p, "#reject-reason", "Testing");
      await clickText(p, "button", "Reject");
      await p.waitFor(
        `document.querySelector('[data-review-decided="rejected"]') !== null`,
        30_000,
      );

      await p.goto(`${url}/review`);
      await p.waitFor(`document.querySelector("[data-review-empty]") !== null`, 30_000);
      await p.goto(`${url}/review/${sent.editId}`);
      const gone = await p.waitFor<string>(
        `document.querySelector("[role=alert]")?.textContent`,
        30_000,
      );
      expect(gone).toContain("It may have been rejected.");
    }),
  120_000,
);

test(
  "a name the data's own rule refuses is shown next to the name",
  () =>
    report(async () => {
      const { page: p, url } = page();
      await p.goto(`${url}/?suggest=new`);
      await p.waitFor(`${panel}?.dataset.suggestPanel === "new"`, 60_000);
      await clickSelector(p, '[data-suggest-panel] [name="resourceType"][value="BATHROOM"]');
      await fill(p, '[data-suggest-panel] [name="latitude"]', "39.96");
      await fill(p, '[data-suggest-panel] [name="longitude"]', "-75.17");
      await clickSelector(p, '[data-suggest-panel] [name="entryType"][value="UNSURE"]');
      // Long enough for the contract the app carries, too long for this data's rule.
      await fill(
        p,
        '[data-suggest-panel] [name="name"]',
        "A very long name for a test bathroom near the station",
      );
      const before = submissionRequests(p).length;
      await clickText(p, "button", "Send for review");
      const problems = await p.waitFor<string>(
        `document.querySelector("[data-suggestion-problems]")?.innerText`,
        30_000,
      );
      expect(problems).toContain("The data's rules refused this suggestion.");
      expect(problems).toContain("Name: Use 40 characters or fewer.");
      expect(submissionRequests(p).length).toBe(before + 1);
      const name = await p.evaluate<{ invalid: string | null; error: string | undefined }>(`(() => {
        const input = document.querySelector('[data-suggest-panel] [name="name"]');
        return {
          invalid: input.getAttribute("aria-invalid"),
          error: document.getElementById(input.getAttribute("aria-describedby"))?.textContent,
        };
      })()`);
      expect(name).toEqual({ invalid: "true", error: "Use 40 characters or fewer." });

      // Nothing was left to review.
      await p.goto(`${url}/review`);
      await p.waitFor(`document.querySelector("[data-review-empty]") !== null`, 30_000);
    }),
  120_000,
);
