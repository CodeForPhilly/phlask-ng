import { describe, expect, test } from "bun:test";
import {
  SettingsError,
  describeUpstream,
  githubRepository,
  readDataSettings,
  readServerSettings,
} from "../server/settings.ts";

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

describe("the pull request settings (specs/behaviors/pull-requests.md § Settings)", () => {
  const upstream = "git@github.com:invented-org/invented-data.git";
  const on = {
    PHLASK_DATA_UPSTREAM: upstream,
    PHLASK_DATA_SYNC: "on",
    PHLASK_DATA_PULL_REQUESTS: "on",
    PHLASK_DATA_GITHUB_TOKEN_FILE: "/etc/token/token",
  };

  test("off by default, and off when written so", () => {
    expect(readDataSettings({}, root).pullRequests).toBeNull();
    expect(
      readDataSettings(
        { ...on, PHLASK_DATA_PULL_REQUESTS: "off", PHLASK_DATA_GITHUB_TOKEN_FILE: "" },
        root,
      ).pullRequests,
    ).toBeNull();
  });

  test("on: the repository from the upstream, the token file's path, GitHub's API", () => {
    expect(readDataSettings(on, root).pullRequests).toEqual({
      repo: "invented-org/invented-data",
      tokenFile: "/etc/token/token",
      apiUrl: "https://api.github.com",
      app: null,
    });
    expect(
      readDataSettings(
        {
          ...on,
          PHLASK_DATA_GITHUB_TOKEN_FILE: "keys/token",
          PHLASK_DATA_GITHUB_API: "http://127.0.0.1:9999/",
        },
        root,
      ).pullRequests,
    ).toEqual({
      repo: "invented-org/invented-data",
      tokenFile: "/work/phlask-ng/keys/token",
      apiUrl: "http://127.0.0.1:9999",
      app: null,
    });
  });

  test("the repository is read from an SSH or https address on github.com", () => {
    expect(githubRepository("git@github.com:o/r.git")).toBe("o/r");
    expect(githubRepository("git@github.com:o/r")).toBe("o/r");
    expect(githubRepository("ssh://git@github.com/o/r.git")).toBe("o/r");
    expect(githubRepository("https://github.com/Code-For.Philly/phlask_data.git")).toBe(
      "Code-For.Philly/phlask_data",
    );
    for (const other of [
      null,
      "git@gitlab.com:o/r.git",
      "https://github.example.org/o/r.git",
      "https://github.com/o",
      "https://github.com/o/r/extra",
      "/srv/data.git",
      "file:///srv/data.git",
    ]) {
      expect(githubRepository(other)).toBeNull();
    }
  });

  test("refused at start: without sync, without a token, off GitHub, unused, or a bad API", () => {
    expect(() => readDataSettings({ ...on, PHLASK_DATA_SYNC: "off" }, root)).toThrow(
      /PHLASK_DATA_SYNC is not/u,
    );
    expect(() => readDataSettings({ ...on, PHLASK_DATA_GITHUB_TOKEN_FILE: "" }, root)).toThrow(
      /PHLASK_DATA_GITHUB_TOKEN_FILE is not set/u,
    );
    expect(() =>
      readDataSettings({ ...on, PHLASK_DATA_UPSTREAM: "/srv/invented-data.git" }, root),
    ).toThrow(/not a repository on github.com/u);
    expect(() =>
      readDataSettings({ ...on, PHLASK_DATA_UPSTREAM: "git@gitlab.com:o/r.git" }, root),
    ).toThrow(/not a repository on github.com/u);
    expect(() => readDataSettings({ ...on, PHLASK_DATA_PULL_REQUESTS: "off" }, root)).toThrow(
      /PHLASK_DATA_GITHUB_TOKEN_FILE is set but PHLASK_DATA_PULL_REQUESTS is not on/u,
    );
    expect(() =>
      readDataSettings(
        { PHLASK_DATA_UPSTREAM: upstream, PHLASK_DATA_GITHUB_API: "https://api.github.com" },
        root,
      ),
    ).toThrow(/PHLASK_DATA_GITHUB_API is set but/u);
    expect(() => readDataSettings({ ...on, PHLASK_DATA_PULL_REQUESTS: "yes" }, root)).toThrow(
      SettingsError,
    );
    for (const api of [
      "http://api.github.com",
      "https://user:secret@api.github.com",
      "https://api.github.com/?x=1",
      "not a url",
    ]) {
      expect(() => readDataSettings({ ...on, PHLASK_DATA_GITHUB_API: api }, root)).toThrow(
        /PHLASK_DATA_GITHUB_API must be/u,
      );
    }
  });
});

describe("the GitHub App for pull requests", () => {
  const upstream = "git@github.com:invented-org/invented-data.git";
  const app = {
    PHLASK_DATA_UPSTREAM: upstream,
    PHLASK_DATA_SYNC: "on",
    PHLASK_DATA_PULL_REQUESTS: "on",
    PHLASK_GITHUB_APP_ID: "123456",
    PHLASK_GITHUB_APP_PRIVATE_KEY_FILE: "/etc/phlask-github-app/private-key.pem",
  };

  test("the app in place of the token file", () => {
    expect(readDataSettings(app, root).pullRequests).toEqual({
      repo: "invented-org/invented-data",
      tokenFile: null,
      apiUrl: "https://api.github.com",
      app: { appId: "123456", privateKeyFile: "/etc/phlask-github-app/private-key.pem" },
    });
  });

  test("refused: both credentials, half the app, a bad id, or the app with pull requests off", () => {
    expect(() =>
      readDataSettings({ ...app, PHLASK_DATA_GITHUB_TOKEN_FILE: "/etc/token/token" }, root),
    ).toThrow(/both PHLASK_DATA_GITHUB_TOKEN_FILE and the GitHub App/u);
    expect(() => readDataSettings({ ...app, PHLASK_GITHUB_APP_ID: "" }, root)).toThrow(
      /PHLASK_GITHUB_APP_PRIVATE_KEY_FILE is set without PHLASK_GITHUB_APP_ID/u,
    );
    expect(() =>
      readDataSettings({ ...app, PHLASK_GITHUB_APP_PRIVATE_KEY_FILE: "" }, root),
    ).toThrow(/PHLASK_GITHUB_APP_ID is set without PHLASK_GITHUB_APP_PRIVATE_KEY_FILE/u);
    expect(() => readDataSettings({ ...app, PHLASK_GITHUB_APP_ID: "my-app" }, root)).toThrow(
      /PHLASK_GITHUB_APP_ID is set to "my-app"/u,
    );
    expect(() => readDataSettings({ ...app, PHLASK_DATA_PULL_REQUESTS: "off" }, root)).toThrow(
      /PHLASK_GITHUB_APP_ID is set but PHLASK_DATA_PULL_REQUESTS is not on/u,
    );
  });
});

const read = (env: Record<string, string>) =>
  readServerSettings(env, root, readDataSettings(env, root));

describe("readServerSettings: the public address and sign-in", () => {
  const upstream = "git@github.com:invented-org/invented-data.git";
  const on = {
    PHLASK_DATA_UPSTREAM: upstream,
    PHLASK_PUBLIC_URL: "https://phlask.example.org/",
    PHLASK_AUTH_PROVIDERS: "github",
    PHLASK_AUTH_GITHUB_CLIENT_ID: "Iv1.invented",
    PHLASK_AUTH_GITHUB_CLIENT_SECRET_FILE: "/etc/phlask-github-app/client-secret",
    PHLASK_AUTH_SESSION_SECRET_FILE: "/etc/phlask-auth-session/session-secret",
  };

  test("off by default: nothing set, sign-in off, no public address", () => {
    expect(read({})).toEqual({ publicUrl: null, signIn: null });
    expect(read({ PHLASK_PUBLIC_URL: "https://phlask.example.org" }).publicUrl).toBe(
      "https://phlask.example.org",
    );
  });

  test("on: the defaults, and every setting read", () => {
    expect(read(on)).toEqual({
      publicUrl: "https://phlask.example.org",
      signIn: {
        providers: ["github"],
        sessionSecretFile: "/etc/phlask-auth-session/session-secret",
        reviewRole: "read",
        meOrigins: [],
        repo: "invented-org/invented-data",
        github: {
          clientId: "Iv1.invented",
          clientSecretFile: "/etc/phlask-github-app/client-secret",
          webUrl: "https://github.com",
          apiUrl: "https://api.github.com",
        },
      },
    });
    const all = read({
      ...on,
      PHLASK_AUTH_PROVIDERS: " GitHub ",
      PHLASK_AUTH_REVIEW_ROLE: "Triage",
      PHLASK_AUTH_ME_ORIGINS: "https://www.example.org, http://localhost:5173",
      PHLASK_AUTH_GITHUB_WEB: "http://127.0.0.1:9999/",
      PHLASK_DATA_GITHUB_API: "http://127.0.0.1:9999",
    }).signIn;
    expect(all?.reviewRole).toBe("triage");
    expect(all?.meOrigins).toEqual(["https://www.example.org", "http://localhost:5173"]);
    expect(all?.github?.webUrl).toBe("http://127.0.0.1:9999");
    expect(all?.github?.apiUrl).toBe("http://127.0.0.1:9999");
  });

  test("every refusal names its setting", () => {
    const refusals: [Record<string, string>, RegExp][] = [
      [{ ...on, PHLASK_AUTH_PROVIDERS: "google" }, /PHLASK_AUTH_PROVIDERS names "google"/u],
      [{ ...on, PHLASK_PUBLIC_URL: "" }, /PHLASK_PUBLIC_URL is not set/u],
      [{ ...on, PHLASK_PUBLIC_URL: "http://phlask.example.org" }, /PHLASK_PUBLIC_URL must be/u],
      [
        { ...on, PHLASK_PUBLIC_URL: "https://phlask.example.org/app" },
        /PHLASK_PUBLIC_URL must be/u,
      ],
      [
        { ...on, PHLASK_PUBLIC_URL: "https://a:b@phlask.example.org" },
        /PHLASK_PUBLIC_URL must be/u,
      ],
      [{ ...on, PHLASK_AUTH_GITHUB_CLIENT_ID: "" }, /PHLASK_AUTH_GITHUB_CLIENT_ID is not set/u],
      [
        { ...on, PHLASK_AUTH_GITHUB_CLIENT_ID: "a b" },
        /PHLASK_AUTH_GITHUB_CLIENT_ID is not a client id/u,
      ],
      [
        { ...on, PHLASK_AUTH_GITHUB_CLIENT_SECRET_FILE: "" },
        /PHLASK_AUTH_GITHUB_CLIENT_SECRET_FILE is not set/u,
      ],
      [
        { ...on, PHLASK_AUTH_SESSION_SECRET_FILE: "" },
        /PHLASK_AUTH_SESSION_SECRET_FILE is not set/u,
      ],
      [{ ...on, PHLASK_AUTH_REVIEW_ROLE: "owner" }, /PHLASK_AUTH_REVIEW_ROLE is set to "owner"/u],
      [
        { ...on, PHLASK_AUTH_ME_ORIGINS: "http://www.example.org" },
        /PHLASK_AUTH_ME_ORIGINS must be/u,
      ],
      [
        { ...on, PHLASK_AUTH_ME_ORIGINS: "https://www.example.org/x" },
        /PHLASK_AUTH_ME_ORIGINS must be/u,
      ],
      [{ ...on, PHLASK_AUTH_GITHUB_WEB: "http://github.com" }, /PHLASK_AUTH_GITHUB_WEB must be/u],
      [{ ...on, PHLASK_DATA_UPSTREAM: "/srv/data.git" }, /not a repository on github.com/u],
      [
        { ...on, PHLASK_DATA_GITHUB_API: "http://api.github.com" },
        /PHLASK_DATA_GITHUB_API must be/u,
      ],
    ];
    for (const name of [
      "PHLASK_AUTH_SESSION_SECRET_FILE",
      "PHLASK_AUTH_REVIEW_ROLE",
      "PHLASK_AUTH_ME_ORIGINS",
      "PHLASK_AUTH_GITHUB_CLIENT_ID",
      "PHLASK_AUTH_GITHUB_CLIENT_SECRET_FILE",
      "PHLASK_AUTH_GITHUB_WEB",
    ]) {
      refusals.push([
        { PHLASK_DATA_UPSTREAM: upstream, [name]: "https://x.example" },
        new RegExp(`${name} is set but sign-in is off`, "u"),
      ]);
    }
    for (const [env, message] of refusals) {
      expect(() => read(env)).toThrow(message);
    }
  });

  test("the API setting is taken for sign-in alone, without pull requests", () => {
    expect(() =>
      readDataSettings({ ...on, PHLASK_DATA_GITHUB_API: "https://api.example.org" }, root),
    ).not.toThrow();
  });
});
