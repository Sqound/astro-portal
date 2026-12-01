import assert from "node:assert/strict";
import test from "node:test";

import { resumeSkyBackdropPreparation } from "portal-app/server/resume-sky-backdrop.js";

// At its start the service reads a tier's preparation state from its own
// route, which makes the route's preparer take over a preparation that a
// restart interrupted (OFFLINE-PACK-RESILIENCE-01).

test("the service asks its own route for the state of the smallest tier, with the warm-up's header", async () => {
  const asked = [];
  const outcome = await resumeSkyBackdropPreparation({
    origin: "http://127.0.0.1:4321",
    headers: { "x-warm-up": "secret" },
    fetchImplementation: async (url, init) => {
      asked.push({ url: String(url), headers: init.headers });
      return Response.json({ state: "running" });
    },
  });
  assert.deepEqual(asked, [
    {
      url: "http://127.0.0.1:4321/api/v1/offline-pack/sky-backdrop/tiers/essential/prepare",
      headers: { Accept: "application/json", "x-warm-up": "secret" },
    },
  ]);
  assert.deepEqual(outcome, { status: 200, state: "running" });
});

test("a route that does not answer, or answers something else, ends it without throwing", async () => {
  const unreachable = await resumeSkyBackdropPreparation({
    origin: "http://127.0.0.1:4321",
    fetchImplementation: async () => {
      throw new TypeError("fetch failed");
    },
  });
  assert.equal(unreachable.status, null);
  assert.ok(unreachable.error);
  const other = await resumeSkyBackdropPreparation({
    origin: "http://127.0.0.1:4321",
    fetchImplementation: async () => new Response("not json", { status: 404 }),
  });
  assert.deepEqual(other, { status: 404, state: null });
});
