// The GitHub App's installation tokens (specs/behaviors/pull-requests.md §
// The token, or the app), against the fake GitHub on 127.0.0.1, which checks
// each JWT's signature with the public half of a key made in this test. The
// clock is moved by hand.

import { afterAll, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import {
  GithubAppError,
  GithubAppTokens,
  RENEW_MARGIN_MS,
  readPrivateKey,
} from "../server/github-app.ts";
import { FakeGithub } from "./support/fakeGithub.ts";

const REPO = "invented-org/invented-data";
const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = keys.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const fake = new FakeGithub(REPO, () => null).start();
fake.appId = "123456";
fake.appPublicKey = keys.publicKey;
let at = Date.UTC(2026, 11, 23, 15, 0, 0);
fake.now = () => at;

afterAll(() => fake.stop());

function tokens(): GithubAppTokens {
  return new GithubAppTokens({
    appId: fake.appId,
    privateKey: readPrivateKey(pem),
    repo: REPO,
    apiUrl: fake.url,
    now: () => at,
  });
}

const lookups = () => fake.callsOf("GET", `/repos/${REPO}/installation`).length;
const mints = () => fake.callsOf("POST", "/access_tokens").length;

test("mints once, caches, and renews 5 minutes before the hour is up", async () => {
  const app = tokens();
  const [lookupsBefore, mintsBefore] = [lookups(), mints()];
  const first = await app.token();
  expect(fake.isInstallationToken(first)).toBe(true);
  expect(lookups()).toBe(lookupsBefore + 1);
  expect(mints()).toBe(mintsBefore + 1);
  // The JWT the fake verified named the app and was signed RS256.
  const jwt = (fake.callsOf("POST", "/access_tokens").at(-1)?.authorization ?? "").slice(7);
  const claims = JSON.parse(Buffer.from(jwt.split(".")[1] ?? "", "base64url").toString()) as {
    iat: number;
    exp: number;
    iss: string;
  };
  expect(claims.iss).toBe(fake.appId);
  expect(claims.iat).toBe(Math.floor(at / 1000) - 60);
  expect(claims.exp).toBe(Math.floor(at / 1000) + 540);

  at += 60 * 60 * 1000 - RENEW_MARGIN_MS - 1_000;
  expect(await app.token()).toBe(first);
  expect(mints()).toBe(mintsBefore + 1);
  at += 2_000;
  const second = await app.token();
  expect(second).not.toBe(first);
  expect(mints()).toBe(mintsBefore + 2);
  // The installation id is kept.
  expect(lookups()).toBe(lookupsBefore + 1);
});

test("calls at once share one mint", async () => {
  const app = tokens();
  const before = mints();
  const all = await Promise.all([app.token(), app.token(), app.token()]);
  expect(new Set(all).size).toBe(1);
  expect(mints()).toBe(before + 1);
});

test("a JWT signed with another key is refused, and the error names no secret", async () => {
  const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const app = new GithubAppTokens({
    appId: fake.appId,
    privateKey: other.privateKey,
    repo: REPO,
    apiUrl: fake.url,
    now: () => at,
  });
  let caught: unknown;
  try {
    await app.token();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(GithubAppError);
  const message = (caught as Error).message;
  expect(message).toContain("401");
  expect(message).not.toMatch(/eyJ[A-Za-z0-9_-]{8,}/u);
  expect(message).not.toContain("PRIVATE KEY");
});

test("a mint that answers 404 looks the installation up again", async () => {
  const app = tokens();
  await app.token();
  const before = lookups();
  at += 60 * 60 * 1000;
  fake.fail.mint = { status: 404, body: { message: "Not Found" } };
  const failing = app.token();
  // The first mint 404s, the lookup runs again, and the second mint (still failing) is refused.
  await expect(failing).rejects.toThrow(/404/u);
  expect(lookups()).toBe(before + 1);
  delete fake.fail.mint;
  expect(fake.isInstallationToken(await app.token())).toBe(true);
});

test("a key that is not an RSA private key in PEM is refused, naming nothing of it", () => {
  expect(() => readPrivateKey("not a key")).toThrow(/not an RSA private key/u);
  const ec = generateKeyPairSync("ec", { namedCurve: "P-256" })
    .privateKey.export({ type: "pkcs8", format: "pem" })
    .toString();
  expect(() => readPrivateKey(ec)).toThrow(/not an RSA private key/u);
});
