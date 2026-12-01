import assert from "node:assert/strict";
import test from "node:test";
import {
  targetIndexWarmUpPath,
  warmTargetIndex,
} from "../dist/server/warm-target-index.js";

// A service that has just become ready asks itself for the offline pack's
// first index page, so that the ranked pool every page is cut from is read
// before a phone asks for all the pages at once.

test("the warm-up asks once for the offline pack's first index page", async () => {
  const asked = [];
  const outcome = await warmTargetIndex({
    origin: "http://127.0.0.1:9",
    headers: { "x-test": "1" },
    fetchImplementation: async (url, init) => {
      asked.push([`${url.pathname}${url.search}`, init.headers["x-test"]]);
      return new Response("{}", { status: 200 });
    },
  });
  assert.equal(outcome.status, 200);
  assert.deepEqual(asked, [[targetIndexWarmUpPath("en"), "1"]]);
  // The pack's own URL template (offline-pack.server.js), first page.
  assert.equal(
    targetIndexWarmUpPath("en"),
    "/api/v1/target-index?locale=en&sort=designation&limit=1000&offset=0",
  );
});

test("a service that cannot be reached is told and never thrown", async () => {
  const lines = [];
  const outcome = await warmTargetIndex({
    origin: "http://127.0.0.1:9",
    fetchImplementation: async () => {
      throw new Error("connect ECONNREFUSED");
    },
    log: (event, message) => lines.push([event, message]),
  });
  assert.equal(outcome.status, null);
  assert.equal(lines.at(-1)[0], "warm-up.target-index-unreachable");
});
