import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

// The star catalogue of the sky annotations ships with the service: a start
// with no network at all (every connection but the machine's own refused,
// helpers/no-network-guard.mjs) finds it, says so, and never tries to reach
// the catalogue's author.
const fixture = fileURLToPath(
  new URL("./helpers/start-server-fixture.mjs", import.meta.url),
);
const guard = fileURLToPath(
  new URL("./helpers/no-network-guard.mjs", import.meta.url),
);
const root = fileURLToPath(new URL("../../..", import.meta.url));
const pause = (milliseconds) =>
  new Promise((resolvePromise) => setTimeout(resolvePromise, milliseconds));

test("a start without network finds the shipped star catalogue and asks no host", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "astro-start-offline-"));
  await mkdir(join(directory, "static-data"), { recursive: true });
  const environment = { ...process.env };
  for (const key of Object.keys(environment))
    if (key.startsWith("ASTRO_PORTAL_")) delete environment[key];
  const child = spawn(process.execPath, ["--import", guard, fixture], {
    // The service reads `examples/` from the directory it runs from.
    cwd: root,
    env: {
      ...environment,
      ASTRO_PORTAL_DATABASE_PATH: join(directory, "db", "portal.sqlite"),
      ASTRO_PORTAL_BACKUP_DIR: join(directory, "backups"),
      ASTRO_PORTAL_BACKUP_MEDIA_DIR: join(directory, "captures"),
      ASTRO_PORTAL_RUNTIME_DIR: join(directory, "runtime"),
      ASTRO_PORTAL_STATIC_DATA_DIR: join(directory, "static-data"),
      ASTRO_PORTAL_AUTH_MODE: "password",
      ASTRO_PORTAL_SIGN_IN_KEY: randomBytes(32).toString("base64"),
      NODE_ENV: "production",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  t.after(async () => {
    child.kill("SIGKILL");
    await rm(directory, { recursive: true, force: true });
  });
  const started = performance.now();
  while (!/hyg-catalogue[^\n]*(?:present|missing)/.test(output)) {
    if (performance.now() - started > 90_000)
      throw new Error(`the catalogue's step never ended:\n${output}`);
    await pause(50);
  }
  assert.match(output, /hyg-catalogue[^\n]*present, 13537197 bytes/);
  assert.doesNotMatch(output, /NETWORK-ATTEMPT/);
});
