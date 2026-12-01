import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import sharp from "sharp";

import { HeavyWorkBusyError } from "portal/heavy-work/gate.js";
import {
  registerImageHeavyWorkKinds,
  remoteHeavyWorkEnabled,
  remoteHeavyWorkFor,
} from "portal/heavy-work/kinds-images.js";
import { createSkyCutoutService } from "portal/sky-cutout/service.js";
import { createSkyTileMirror } from "portal/sky-tiles/mirror.js";
import { hipsTilePixel } from "portal/target-field-image/cutout.js";
import { createTargetFieldImageService } from "portal/target-field-image/service.js";

import { createFakeHipsUpstream } from "./helpers/fake-hips-upstream.mjs";

// The image families on the heavy-work service: the API asks the service
// (here a fake client that calls the registered handler, over a JSON round
// trip like the wire) and answers the very bytes and refusals of the local
// path.

const noSleep = () => Promise.resolve();

/** The handlers `registerImageHeavyWorkKinds` registers, behind a client. */
function serviceSide(services) {
  const handlers = new Map();
  registerImageHeavyWorkKinds(
    (kind, handler) => handlers.set(kind, handler),
    services,
  );
  const calls = [];
  const client = async (kind, payload, options = {}) => {
    calls.push({ kind, payload, options });
    const out = await handlers.get(kind)(JSON.parse(JSON.stringify(payload)), {
      signal: options.signal,
    });
    // A handler's « not ready » (`{ status, retryAfterSeconds }`) is the
    // service's 503, which the client gives back as such.
    if (out?.status)
      return { status: out.status, retryAfterSeconds: out.retryAfterSeconds };
    return {
      status: "ready",
      bytes: out.bytes,
      contentType: out.contentType,
      meta: JSON.parse(JSON.stringify(out.meta ?? {})),
    };
  };
  return { client, calls, handlers };
}

const replying = (answer) => async () => answer;

async function scratch() {
  const directory = await mkdtemp(join(tmpdir(), "heavy-work-images-"));
  return {
    directory,
    close: () =>
      rm(directory, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 50,
      }),
  };
}

test("the service is asked only when the environment gives its address, and never by the service itself", () => {
  assert.equal(remoteHeavyWorkEnabled({}), false);
  assert.equal(
    remoteHeavyWorkEnabled({ ASTRO_PORTAL_HEAVY_WORK_URL: "  " }),
    false,
  );
  const env = { ASTRO_PORTAL_HEAVY_WORK_URL: "http://worker.internal:8080" };
  assert.equal(remoteHeavyWorkEnabled(env), true);
  assert.equal(
    remoteHeavyWorkEnabled({ ...env, ASTRO_PORTAL_HEAVY_WORK_ROLE: "worker" }),
    false,
  );
  assert.equal(
    remoteHeavyWorkEnabled({ ...env, ASTRO_PORTAL_HEAVY_WORK_ROLE: "api" }),
    true,
  );
  // An injected client wins; `null` keeps the local path.
  const client = async () => ({ status: "busy" });
  assert.equal(remoteHeavyWorkFor(client), client);
  assert.equal(remoteHeavyWorkFor(null), null);
  assert.equal(remoteHeavyWorkFor(undefined), null);
});

// -------------------------------------------------------------- sky cutouts

async function solidTile(rgb) {
  return sharp({
    create: { width: 512, height: 512, channels: 3, background: rgb },
  })
    .jpeg()
    .toBuffer();
}

function survey(root) {
  return {
    id: "dss-colour",
    hipsId: "TEST/dss-colour",
    format: "jpg",
    tileWidth: 512,
    maxOrder: 9,
    frame: "equatorial",
    upstreamRoot: root,
    upstreamRoots: [root],
  };
}

function cutoutService(directory, root, options = {}) {
  const mirror = createSkyTileMirror({
    directory: join(directory, "tiles"),
    sleepImpl: noSleep,
    upstreamConnectTimeoutMs: 200,
    upstreamTimeoutMs: 2000,
  });
  const surveys = {
    "dss-colour": survey(root),
    "dss2-red": { ...survey(root), id: "dss2-red" },
    "cta-fram-colour": {
      ...survey(root),
      id: "cta-fram-colour",
      format: "png",
      maxOrder: 5,
    },
  };
  return createSkyCutoutService({
    directory: join(directory, "cutouts"),
    mirror,
    surveys,
    log: () => {},
    ...options,
  });
}

const cutoutQuery = {
  surveyId: "dss-colour",
  raDegrees: 314.0,
  decDegrees: 30.7,
  fieldDegrees: 1.38,
  digits: 3,
  size: 640,
  height: 640,
  projection: "tan",
  rotationDegrees: 0,
  format: "jpg",
};

test("a cutout cut by the service is the very cutout the local path cuts, and the next request reads the shared disk", async () => {
  const tile = await solidTile({ r: 200, g: 120, b: 40 });
  const upstream = await createFakeHipsUpstream({ tileBody: () => tile });
  const own = await scratch();
  const shared = await scratch();
  try {
    const local = cutoutService(own.directory, upstream.url, { remote: null });
    const expected = await local.ensure(cutoutQuery);
    assert.equal(expected.status, "ready");
    assert.equal(expected.complete, true);
    await local.idle();

    const behind = cutoutService(shared.directory, upstream.url, {
      remote: null,
    });
    const { client, calls } = serviceSide({ skyCutout: behind });
    const api = cutoutService(shared.directory, upstream.url, {
      remote: client,
    });
    const remote = await api.ensure(cutoutQuery);
    assert.equal(remote.status, "ready");
    assert.equal(remote.complete, true);
    assert.equal(remote.surveyId, "dss-colour");
    assert.equal(remote.fallback, false);
    assert.equal(remote.etag, expected.etag);
    assert.ok(Buffer.compare(remote.bytes, expected.bytes) === 0);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].kind, "sky-cutout");
    assert.deepEqual(calls[0].payload, cutoutQuery);
    assert.ok(calls[0].options.deadlineMs > 0);

    // The service kept it on the shared disk: the API serves it from there.
    await behind.idle();
    assert.deepEqual(
      await readdir(join(shared.directory, "cutouts", "dss-colour", "1.38")),
      ["314.000_30.700.jpg"],
    );
    const again = await api.ensure(cutoutQuery);
    assert.equal(again.complete, true);
    assert.equal(again.etag, expected.etag);
    assert.equal(calls.length, 1, "the disk answered, not the service");
  } finally {
    await upstream.close();
    await own.close();
    await shared.close();
  }
});

test("a partial cutout comes back from the service with what the headers need, and is kept nowhere", async () => {
  const tile = await solidTile({ r: 30, g: 60, b: 90 });
  const query = {
    ...cutoutQuery,
    raDegrees: 0.05,
    decDegrees: 0.05,
    fieldDegrees: 2,
    digits: 4,
  };
  const centre = hipsTilePixel(
    6,
    Math.sin((query.decDegrees * Math.PI) / 180),
    (query.raDegrees * Math.PI) / 180,
  ).pix;
  const upstream = await createFakeHipsUpstream({
    tileBody: (path) => (path.endsWith(`/Npix${centre}.jpg`) ? null : tile),
  });
  const own = await scratch();
  const shared = await scratch();
  try {
    const local = cutoutService(own.directory, upstream.url, { remote: null });
    const expected = await local.ensure(query);
    assert.equal(expected.complete, false);

    const { client } = serviceSide({
      skyCutout: cutoutService(shared.directory, upstream.url, {
        remote: null,
      }),
    });
    const api = cutoutService(shared.directory, upstream.url, {
      remote: client,
    });
    const remote = await api.ensure(query);
    assert.equal(remote.status, "ready");
    assert.equal(remote.complete, false);
    assert.equal(remote.surveyId, expected.surveyId);
    assert.equal(remote.fallback, expected.fallback);
    assert.equal(remote.etag, expected.etag);
    assert.ok(Buffer.compare(remote.bytes, expected.bytes) === 0);
    await assert.rejects(
      readdir(join(shared.directory, "cutouts", "dss-colour")),
    );
  } finally {
    await upstream.close();
    await own.close();
    await shared.close();
  }
});

test("a cutout the service could not cut from any tile is unavailable, as it is locally", async () => {
  const upstream = await createFakeHipsUpstream({ tileBody: () => null });
  const shared = await scratch();
  try {
    const { client } = serviceSide({
      skyCutout: cutoutService(shared.directory, upstream.url, {
        remote: null,
      }),
    });
    const api = cutoutService(shared.directory, upstream.url, {
      remote: client,
    });
    const result = await api.ensure(cutoutQuery);
    assert.equal(result.status, "unavailable");
    assert.ok(result.retryAfterSeconds >= 1);
  } finally {
    await upstream.close();
    await shared.close();
  }
});

test("a service that is busy, late, silent or refusing answers the codes the cutout route already answers", async () => {
  const shared = await scratch();
  try {
    const askWith = (remote) =>
      cutoutService(shared.directory, "http://127.0.0.1:1/", {
        remote,
      }).ensure(cutoutQuery);
    const busy = await askWith(
      replying({ status: "busy", retryAfterSeconds: 12 }),
    );
    assert.deepEqual(busy, { status: "pending", retryAfterSeconds: 12 });
    const pending = await askWith(replying({ status: "pending" }));
    assert.deepEqual(pending, { status: "pending", retryAfterSeconds: 30 });
    const silent = await askWith(async () => {
      throw new HeavyWorkBusyError("service_unreachable", 9);
    });
    assert.deepEqual(silent, { status: "pending", retryAfterSeconds: 9 });
    const refused = await askWith(
      replying({ status: "unavailable", retryAfterSeconds: 45 }),
    );
    assert.deepEqual(refused, { status: "unavailable", retryAfterSeconds: 45 });
    // A handler's refusal travels as a ready answer that says its outcome.
    const outcome = await askWith(
      replying({
        status: "ready",
        bytes: Buffer.alloc(0),
        meta: { outcome: "pending", retryAfterSeconds: 30 },
      }),
    );
    assert.equal(outcome.status, "pending");
    // Anything else is the caller's error, which the route turns into 503.
    await assert.rejects(
      askWith(async () => {
        throw new Error("boom");
      }),
      /boom/,
    );
  } finally {
    await shared.close();
  }
});

test("the cutout handler refuses a request that is not one", async () => {
  const { handlers } = serviceSide({ skyCutout: { ensure: async () => ({}) } });
  await assert.rejects(
    handlers.get("sky-cutout")({ surveyId: "nope" }, {}),
    (error) =>
      error.code === "invalid_payload" && /invalid request/.test(error.message),
  );
});

// ------------------------------------------------------------ field images

async function jpeg(grey) {
  return sharp({
    create: {
      width: 512,
      height: 512,
      channels: 3,
      background: { r: grey, g: grey, b: grey },
    },
  })
    .jpeg()
    .toBuffer();
}

/** A field image service that cuts from the tiles of a fake upstream
 * (`tileBody`) through its own mirror; nothing else is reachable. */
async function fieldService(directory, upstream, options = {}) {
  const mirror = createSkyTileMirror({
    directory: join(directory, "mirror"),
    sleepImpl: noSleep,
    upstreamConnectTimeoutMs: 200,
    upstreamTimeoutMs: 2000,
  });
  return createTargetFieldImageService({
    directory,
    mirror,
    surveys: { "dss-colour": survey(upstream.url) },
    fetch: async () => {
      throw new Error("no network in this test");
    },
    remote: null,
    ...options,
  });
}

const fieldRequest = {
  targetId: "openngc-ngc7822",
  raDegrees: 0.8973,
  decDegrees: 67.1616,
  fieldDegrees: 0.91,
};

test("a field image cut by the service is the very image the local path cuts, and is kept on the shared disk", async () => {
  const cut = await jpeg(120);
  const upstream = await createFakeHipsUpstream({ tileBody: () => cut });
  const own = await scratch();
  const shared = await scratch();
  try {
    const local = await fieldService(own.directory, upstream);
    const expected = await local.ensure(fieldRequest);
    assert.equal(expected.status, "ready");

    const { client, calls } = serviceSide({
      targetFieldImage: await fieldService(shared.directory, upstream),
    });
    const api = createTargetFieldImageService({
      directory: shared.directory,
      fetch: async () => {
        throw new Error("the API never reaches the survey in this mode");
      },
      remote: client,
    });
    const remote = await api.ensure(fieldRequest);
    assert.equal(remote.status, "ready");
    assert.equal(remote.source, "survey");
    assert.equal(remote.etag, expected.etag);
    assert.ok(Buffer.compare(remote.bytes, expected.bytes) === 0);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].kind, "target-field-image");
    assert.deepEqual(calls[0].payload, {
      ...fieldRequest,
      allowFallback: false,
    });
    assert.deepEqual(await readdir(join(shared.directory, "openngc-ngc7822")), [
      "0.91.jpg",
    ]);
    const again = await api.ensure(fieldRequest);
    assert.equal(again.etag, expected.etag);
    assert.equal(calls.length, 1, "the disk answered, not the service");
  } finally {
    await upstream.close();
    await own.close();
    await shared.close();
  }
});

test("a field image nobody could cut is unavailable, and the service's busy, late or silent answers are too, with their delays", async () => {
  const shared = await scratch();
  const upstream = await createFakeHipsUpstream({ tileBody: () => null });
  try {
    const { client } = serviceSide({
      targetFieldImage: await fieldService(shared.directory, upstream),
    });
    const askWith = (remote) =>
      createTargetFieldImageService({
        directory: shared.directory,
        remote,
      }).ensure(fieldRequest);
    const nothing = await askWith(client);
    assert.equal(nothing.status, "unavailable");
    assert.ok(nothing.retryAfterSeconds >= 1);
    assert.deepEqual(
      await askWith(replying({ status: "busy", retryAfterSeconds: 14 })),
      { status: "unavailable", retryAfterSeconds: 14 },
    );
    assert.deepEqual(await askWith(replying({ status: "pending" })), {
      status: "unavailable",
      retryAfterSeconds: 30,
    });
    assert.deepEqual(
      await askWith(async () => {
        throw new HeavyWorkBusyError("service_unreachable", 6);
      }),
      { status: "unavailable", retryAfterSeconds: 6 },
    );
    await assert.rejects(readdir(join(shared.directory, "openngc-ngc7822")));
  } finally {
    await upstream.close();
    await shared.close();
  }
});

test("a fallback image asked of the service says it is a fallback", async () => {
  const shared = await scratch();
  try {
    const bytes = await jpeg(77);
    const { client } = serviceSide({
      targetFieldImage: {
        ensure: async (asked) => {
          assert.equal(asked.allowFallback, true);
          return { status: "ready", bytes, etag: "x", source: "fallback" };
        },
      },
    });
    const api = createTargetFieldImageService({
      directory: shared.directory,
      remote: client,
    });
    const result = await api.ensure({ ...fieldRequest, allowFallback: true });
    assert.equal(result.source, "fallback");
    assert.ok(Buffer.compare(result.bytes, bytes) === 0);
  } finally {
    await shared.close();
  }
});

test("the field image handler refuses a request that is not one", async () => {
  const { handlers } = serviceSide({
    targetFieldImage: { ensure: async () => ({}) },
  });
  for (const wrong of [
    {},
    { ...fieldRequest, targetId: "" },
    { ...fieldRequest, fieldDegrees: "wide" },
  ])
    await assert.rejects(
      handlers.get("target-field-image")(wrong, {}),
      (error) =>
        error.code === "invalid_payload" &&
        /invalid request/.test(error.message),
    );
});
