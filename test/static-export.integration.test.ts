// Runs the static export on the invented sample data and checks what it
// wrote: the file set, the data stamp, the places as gitsheets' GeoJSON (the
// same bytes as `gitsheets query resources --format=geojson`), whole records
// (hidden and closed places included), and that the app reads from the files
// the same MapData it reads from the data API.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { openRepo } from "gitsheets";
import { DataRepoError } from "../server/data-repo.ts";
import { SAMPLE_PROVIDERS, SAMPLE_RESOURCES } from "../server/sample-data.ts";
import { readDataSettings } from "../server/settings.ts";
import {
  ExportError,
  type ExportResult,
  checkOutDir,
  exportStaticSite,
  normalizeBase,
} from "../server/static-export.ts";
import { loadApiData } from "../src/lib/apiData.ts";
import { type Provider } from "../src/lib/contracts.gen.ts";
import { type ResourceFeatures } from "../src/lib/places.ts";
import {
  CURRENT_FILE,
  type StaticCurrent,
  loadStaticData,
  providersFile,
  resourcesFile,
} from "../src/lib/staticData.ts";
import { withApi } from "./support/injectApi.ts";

const projectRoot = path.resolve(import.meta.dirname, "..");
mkdirSync(path.join(projectRoot, ".data/test"), { recursive: true });
const scratch = mkdtempSync(path.join(projectRoot, ".data/test/export-"));
const outDir = path.join(scratch, "site");
const sampleSettings = () =>
  readDataSettings({ PHLASK_DATA_DIR: path.join(scratch, "data") }, projectRoot);
let result: ExportResult;

const readJson = <T>(file: string): T =>
  JSON.parse(readFileSync(path.join(outDir, file), "utf8")) as T;

/** A fetch that answers the site's paths from the output folder. */
const fromDisk = (async (input: string | URL | Request) => {
  const url = new URL(String(input));
  const file = path.join(outDir, url.pathname.replace(/^\/phlask-ng\//u, ""));
  try {
    return new Response(readFileSync(file));
  } catch {
    return new Response("Not found", { status: 404 });
  }
}) as typeof fetch;

beforeAll(async () => {
  // No upstream: the export builds and reads the sample repository, as the dev server does.
  result = await exportStaticSite({
    settings: sampleSettings(),
    outDir,
    base: "/phlask-ng",
    viteLogLevel: "silent",
  });
}, 120_000);

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

describe("the static export of the sample data", () => {
  test("writes the app and three data files, and nothing else", () => {
    const { commit } = result.current;
    expect(commit).toMatch(/^[0-9a-f]{40}$/u);
    expect(result.base).toBe("/phlask-ng/");
    const data = result.files.filter((file) => file.startsWith("data/"));
    expect(data).toEqual([resourcesFile(commit), providersFile(commit), CURRENT_FILE].toSorted());
    const app = result.files.filter((file) => !file.startsWith("data/"));
    expect(app).toContain("index.html");
    expect(app).toContain("favicon.svg");
    expect(
      app.every(
        (file) => file === "index.html" || file === "favicon.svg" || file.startsWith("assets/"),
      ),
    ).toBe(true);
    expect(app.some((file) => /^assets\/maplibre-gl-worker-.+\.js$/u.test(file))).toBe(true);
  });

  test("the app is built for the base path and reads files, not the API", () => {
    const html = readFileSync(path.join(outDir, "index.html"), "utf8");
    expect(html).toContain('src="/phlask-ng/assets/');
    expect(html).toContain('href="/phlask-ng/favicon.svg"');
    const code = result.files
      .filter((file) => file.endsWith(".js"))
      .map((file) => readFileSync(path.join(outDir, file), "utf8"))
      .join("\n");
    expect(code).not.toContain("/v0/health");
  });

  test("the app holds no suggestion form, review screens or write calls, only the note", () => {
    const code = result.files
      .filter((file) => file.endsWith(".js"))
      .map((file) => readFileSync(path.join(outDir, file), "utf8"))
      .join("\n");
    for (const write of [
      "/v0/submissions",
      "/v0/records",
      "Send for review",
      "Message for the record",
      // Who is signed in: no /auth/me call and no control (specs/screens/account.md).
      "/auth/me",
      "Sign out",
      "Your account",
      // Suggestions waiting on the map: no request, no filter, no panel section (specs/screens/pending.md).
      "suggestions could not be read",
      "Pending suggestions",
      "Suggestions waiting",
    ]) {
      expect(code).not.toContain(write);
    }
    expect(code).toContain("Suggestions are not available on this static preview.");
  });

  test("the stamp names the sample data, its branch and commit", () => {
    expect(readJson<StaticCurrent>(CURRENT_FILE)).toEqual({
      source: "sample data",
      branch: "main",
      commit: result.current.commit,
    });
    expect(result.sample).toBe(true);
  });

  test("gitsheets finds the point where the resources contract marks it", async () => {
    const settings = sampleSettings();
    const repo = await openRepo({ gitDir: settings.gitDir, branch: settings.ref });
    const sheet = await repo.openSheet("resources", { ref: result.current.commit });
    expect(await sheet.geometry()).toEqual({
      form: "pair",
      latitude: "latitude",
      longitude: "longitude",
    });
  });

  test("the places are gitsheets' own GeoJSON: the bytes `gitsheets query --format=geojson` prints", () => {
    const { commit } = result.current;
    const written = readFileSync(path.join(outDir, resourcesFile(commit)), "utf8");
    const cli = execFileSync(
      path.join(projectRoot, "node_modules/.bin/gitsheets"),
      ["query", "resources", "--format=geojson", "--ref", commit],
      {
        encoding: "utf8",
        env: { ...process.env, GIT_DIR: sampleSettings().gitDir },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    expect(written).toBe(cli);
    // One feature per line, as gitsheets writes them.
    expect(written.split("\n")).toHaveLength(SAMPLE_RESOURCES.length + 3);
  });

  test("every record is a feature, keyed by its path, whole, with its point; hidden and closed ones included", () => {
    const collection = readJson<ResourceFeatures>(resourcesFile(result.current.commit));
    expect(collection.type).toBe("FeatureCollection");
    expect(Object.keys(collection).toSorted()).toEqual(["features", "type"]);
    const paths = collection.features.map((feature) => feature.id);
    expect(paths.toSorted()).toEqual(
      SAMPLE_RESOURCES.map((r) => `${r.resourceType.toLowerCase()}/${r.id}`).toSorted(),
    );
    const byPath = new Map(collection.features.map((feature) => [feature.id, feature]));
    const filler = byPath.get("water/101");
    expect(filler?.geometry).toEqual({ type: "Point", coordinates: [-75.1652, 39.9526] });
    // The record is whole, the latitude and longitude kept.
    expect(filler?.properties.latitude).toBe(39.9526);
    expect(filler?.properties.longitude).toBe(-75.1652);
    expect(byPath.get("food/203")?.properties.status).toBe("HIDDEN");
    expect(byPath.get("water/103")?.properties.status).toBe("NONOPERATIONAL");
    const pantry = byPath.get("food/201")?.properties;
    expect(pantry?.hours).toHaveLength(5);
    expect(pantry?.zipCode).toBe("19123");
    expect(pantry?.food?.organizationName).toBe("Example Food Network");
    expect(pantry?.source).toEqual({ type: "MANUAL" });
    expect(collection.features.every((feature) => feature.geometry !== null)).toBe(true);
    expect(result.resources).toBe(SAMPLE_RESOURCES.length);
    expect(result.invalidGeometry).toBe(0);
  });

  test("the providers are a plain array of whole records, in path order", () => {
    const providers = readJson<Provider[]>(providersFile(result.current.commit));
    expect(providers.map((provider) => provider.slug)).toEqual(
      SAMPLE_PROVIDERS.map((provider) => provider.slug),
    );
    expect(result.providers).toBe(SAMPLE_PROVIDERS.length);
  });

  test("the app's static reader reads the files back", async () => {
    const data = await loadStaticData("http://pages.invalid/phlask-ng/", undefined, fromDisk);
    expect(data.source).toBe("sample data");
    expect(data.commit).toBe(result.current.commit);
    expect(data.places).toHaveLength(SAMPLE_RESOURCES.length);
    expect(data.places.every((place) => place.coordinates !== null)).toBe(true);
    expect(data.providers.get("example-food-network")?.name).toBe("Example Food Network");
  });

  test("API mode and static mode give the app the same MapData, in the same order", async () => {
    const settings = sampleSettings();
    const fromApi = await withApi({ gitDir: settings.gitDir, branch: settings.ref }, (client) =>
      loadApiData(client, { source: "sample data" }),
    );
    const fromFiles = await loadStaticData("http://pages.invalid/phlask-ng/", undefined, fromDisk);
    expect(fromFiles.commit).toBe(fromApi.commit);
    expect(fromFiles.places.map((place) => place.path)).toEqual(
      fromApi.places.map((place) => place.path),
    );
    expect(fromFiles).toEqual(fromApi);
  });

  test("the same app and data commits give the same files", async () => {
    const again = path.join(scratch, "again");
    const second = await exportStaticSite({
      settings: sampleSettings(),
      outDir: again,
      base: "/phlask-ng/",
      viteLogLevel: "silent",
    });
    expect(second.files).toEqual(result.files);
    for (const file of result.files) {
      expect(readFileSync(path.join(again, file))).toEqual(readFileSync(path.join(outDir, file)));
    }
  }, 120_000);
});

describe("the export refuses what it cannot do", () => {
  test("a branch the data does not have stops it with a plain message", async () => {
    const failure = exportStaticSite({
      settings: readDataSettings(
        { PHLASK_DATA_DIR: path.join(scratch, "data"), PHLASK_DATA_REF: "nope" },
        projectRoot,
      ),
      outDir: path.join(scratch, "no-branch"),
      base: "/",
    });
    await expect(failure).rejects.toBeInstanceOf(DataRepoError);
    await expect(failure).rejects.toThrow(/has no branch "nope"/u);
  });

  test("an output folder that is the project, or holds it, is refused", () => {
    const root = "/work/phlask-ng";
    expect(() => checkOutDir(root, root)).toThrow(ExportError);
    expect(() => checkOutDir("/work", root)).toThrow(ExportError);
    expect(() => checkOutDir("/", root)).toThrow(ExportError);
    expect(() => checkOutDir("/work/phlask-ng/dist", root)).not.toThrow();
    expect(() => checkOutDir("/work/site", root)).not.toThrow();
  });

  test("a base path the router cannot use is refused", () => {
    expect(normalizeBase("/")).toBe("/");
    expect(normalizeBase("/phlask-ng")).toBe("/phlask-ng/");
    for (const bad of ["./", "phlask-ng/", "/a/../b/", "https://example.org/"]) {
      expect(() => normalizeBase(bad)).toThrow(ExportError);
    }
  });
});
