// Runs the static export on the invented sample data and checks what it
// wrote: the file set, the data stamp, whole records (hidden and closed places
// included), and that the app reads from the files the same MapData it reads
// from the data API.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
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
import { type Provider, type Resource } from "../src/lib/contracts.gen.ts";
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

  test("the stamp names the sample data, its branch and commit", () => {
    expect(readJson<StaticCurrent>(CURRENT_FILE)).toEqual({
      source: "sample data",
      branch: "main",
      commit: result.current.commit,
    });
    expect(result.sample).toBe(true);
  });

  test("every record is written whole, as a plain array in path order, hidden and closed ones included", () => {
    const records = readJson<Resource[]>(resourcesFile(result.current.commit));
    const paths = records.map((r) => `${r.resourceType.toLowerCase()}/${r.id}`);
    expect(paths).toEqual(paths.toSorted());
    expect(paths.toSorted()).toEqual(
      SAMPLE_RESOURCES.map((r) => `${r.resourceType.toLowerCase()}/${r.id}`).toSorted(),
    );
    expect(Object.keys(records[0] ?? {})).not.toContain("type");
    const byId = new Map(records.map((record, index) => [paths[index], record]));
    expect(byId.get("food/203")?.status).toBe("HIDDEN");
    expect(byId.get("water/103")?.status).toBe("NONOPERATIONAL");
    const pantry = byId.get("food/201");
    expect(pantry?.hours).toHaveLength(5);
    expect(pantry?.zipCode).toBe("19123");
    expect(pantry?.food?.organizationName).toBe("Example Food Network");
    expect(pantry?.source).toEqual({ type: "MANUAL" });

    const providers = readJson<Provider[]>(providersFile(result.current.commit));
    expect(providers.map((provider) => provider.slug)).toEqual(
      SAMPLE_PROVIDERS.map((provider) => provider.slug),
    );
    expect(result.resources).toBe(SAMPLE_RESOURCES.length);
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
