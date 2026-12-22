import { describe, expect, test } from "bun:test";
import { SettingsError, describeUpstream, readDataSettings } from "../server/settings.ts";

const root = "/work/phlask-ng";

describe("readDataSettings", () => {
  test("no settings: sample data on main, clone under .data", () => {
    const settings = readDataSettings({}, root);
    expect(settings.upstream).toBeNull();
    expect(settings.ref).toBe("main");
    expect(settings.gitDir).toBe("/work/phlask-ng/.data/phlask-data.git");
    expect(settings.sampleDir).toBe("/work/phlask-ng/.data/sample-data.git");
  });

  test("the data directory can move", () => {
    const settings = readDataSettings({ PHLASK_DATA_DIR: "../data-for-tests" }, root);
    expect(settings.gitDir).toBe("/work/data-for-tests/phlask-data.git");
    expect(settings.sampleDir).toBe("/work/data-for-tests/sample-data.git");
  });

  test("blank values count as unset", () => {
    const settings = readDataSettings({ PHLASK_DATA_UPSTREAM: "  ", PHLASK_DATA_REF: "" }, root);
    expect(settings.upstream).toBeNull();
    expect(settings.ref).toBe("main");
  });

  test("URLs are kept as written", () => {
    for (const url of [
      "https://github.com/CodeForPhilly/phlask-data.git",
      "ssh://git@example.org/data.git",
      "git@github.com:CodeForPhilly/phlask-data.git",
      "file:///srv/data.git",
    ]) {
      expect(readDataSettings({ PHLASK_DATA_UPSTREAM: url }, root).upstream).toBe(url);
    }
  });

  test("paths are taken from the project root", () => {
    expect(readDataSettings({ PHLASK_DATA_UPSTREAM: "../phlask-data" }, root).upstream).toBe(
      "/work/phlask-data",
    );
    expect(readDataSettings({ PHLASK_DATA_UPSTREAM: "/srv/data" }, root).upstream).toBe(
      "/srv/data",
    );
  });

  test("a branch may be given in full", () => {
    expect(readDataSettings({ PHLASK_DATA_REF: "refs/heads/review/x" }, root).ref).toBe("review/x");
  });

  test("a commit id or a malformed name is refused with a plain message", () => {
    expect(() =>
      readDataSettings({ PHLASK_DATA_REF: "0123456789abcdef0123456789abcdef01234567" }, root),
    ).toThrow(/must name a branch/u);
    for (const bad of ["main~1", "HEAD^", "a..b", "-x", "has space", "x.lock", "main@{1}"]) {
      expect(() => readDataSettings({ PHLASK_DATA_REF: bad }, root)).toThrow(SettingsError);
    }
  });
});

describe("describeUpstream", () => {
  test("names the repository without its path", () => {
    expect(describeUpstream(readDataSettings({}, root))).toBe("sample data");
    expect(
      describeUpstream(
        readDataSettings(
          { PHLASK_DATA_UPSTREAM: "https://github.com/CodeForPhilly/phlask-data.git" },
          root,
        ),
      ),
    ).toBe("phlask-data");
    expect(
      describeUpstream(
        readDataSettings({ PHLASK_DATA_UPSTREAM: "git@github.com:org/data.git" }, root),
      ),
    ).toBe("data");
    expect(
      describeUpstream(readDataSettings({ PHLASK_DATA_UPSTREAM: "/srv/my-data/" }, root)),
    ).toBe("my-data");
  });
});

describe("the sync settings (specs/behaviors/sync.md § Settings)", () => {
  const upstream = "git@github.com:CodeForPhilly/phlask-data.git";

  test("off by default, and off when written so", () => {
    expect(readDataSettings({}, root).sync).toBeNull();
    expect(readDataSettings({ PHLASK_DATA_UPSTREAM: upstream }, root).sync).toBeNull();
    expect(
      readDataSettings({ PHLASK_DATA_UPSTREAM: upstream, PHLASK_DATA_SYNC: "off" }, root).sync,
    ).toBeNull();
  });

  test("on: a fetch every 60 seconds unless the interval says otherwise", () => {
    expect(
      readDataSettings({ PHLASK_DATA_UPSTREAM: upstream, PHLASK_DATA_SYNC: "on" }, root).sync,
    ).toEqual({ intervalMs: 60_000 });
    expect(
      readDataSettings(
        {
          PHLASK_DATA_UPSTREAM: upstream,
          PHLASK_DATA_SYNC: " ON ",
          PHLASK_DATA_SYNC_INTERVAL: "15",
        },
        root,
      ).sync,
    ).toEqual({ intervalMs: 15_000 });
    expect(
      readDataSettings(
        { PHLASK_DATA_UPSTREAM: upstream, PHLASK_DATA_SYNC: "on", PHLASK_DATA_SYNC_INTERVAL: "0" },
        root,
      ).sync,
    ).toEqual({ intervalMs: 0 });
  });

  test("a setting that would go unused, or a value it cannot read, stops the start", () => {
    expect(() => readDataSettings({ PHLASK_DATA_SYNC: "on" }, root)).toThrow(
      /PHLASK_DATA_UPSTREAM is not set/u,
    );
    expect(() =>
      readDataSettings({ PHLASK_DATA_UPSTREAM: upstream, PHLASK_DATA_SYNC_INTERVAL: "60" }, root),
    ).toThrow(/PHLASK_DATA_SYNC is not on/u);
    for (const value of ["yes", "true", "1"]) {
      expect(() =>
        readDataSettings({ PHLASK_DATA_UPSTREAM: upstream, PHLASK_DATA_SYNC: value }, root),
      ).toThrow(SettingsError);
    }
    for (const value of ["-5", "1.5", "1m", "soon"]) {
      expect(() =>
        readDataSettings(
          {
            PHLASK_DATA_UPSTREAM: upstream,
            PHLASK_DATA_SYNC: "on",
            PHLASK_DATA_SYNC_INTERVAL: value,
          },
          root,
        ),
      ).toThrow(/whole number of seconds/u);
    }
  });
});
