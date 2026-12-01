import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import sharp from "sharp";
import { HeavyWorkBusyError } from "../dist/heavy-work/gate.js";
import {
  handleSelectedPhotoCopy,
  handleSharedCopy,
  heavyWorkIsRemote,
  patientHeavyWork,
  registerMediaHeavyWorkKinds,
  routedSharedCopy,
  setHeavyWorkRemoteForTests,
} from "../dist/heavy-work/kinds-media.js";
import {
  reduceSelectedPhoto,
  reducedSelectedPhoto,
} from "../dist/offline-pack/target-photo-reduction.js";

// The media kinds of the heavy-work service: the client's patience, the
// registration, the handlers' guards, and a reduced copy that has the same
// bytes made here or by the service.

test.afterEach(() => {
  delete process.env.ASTRO_PORTAL_HEAVY_WORK_URL;
  delete process.env.ASTRO_PORTAL_HEAVY_WORK_ROLE;
  setHeavyWorkRemoteForTests(null);
});

const instantly = async () => {};

test("the service's address makes a process remote, except the service itself", () => {
  assert.equal(heavyWorkIsRemote({}), false);
  assert.equal(
    heavyWorkIsRemote({ ASTRO_PORTAL_HEAVY_WORK_URL: "http://w" }),
    true,
  );
  assert.equal(
    heavyWorkIsRemote({
      ASTRO_PORTAL_HEAVY_WORK_URL: "http://w",
      ASTRO_PORTAL_HEAVY_WORK_ROLE: "worker",
    }),
    false,
  );
});

test("a patient request waits the time the service names and tries a bounded number of times", async () => {
  const pauses = [];
  let calls = 0;
  const ready = { status: "ready", bytes: Buffer.from("x"), meta: {} };
  const result = await patientHeavyWork(
    "k",
    {},
    {
      call: async () => {
        calls += 1;
        if (calls === 1) return { status: "pending", retryAfterSeconds: 3 };
        if (calls === 2) throw new HeavyWorkBusyError("wait_exceeded", 8);
        return ready;
      },
      sleep: async (ms) => pauses.push(ms),
    },
  );
  assert.equal(result, ready);
  assert.deepEqual(pauses, [3000, 8000]);

  calls = 0;
  await assert.rejects(
    patientHeavyWork(
      "k",
      {},
      {
        attempts: 3,
        sleep: instantly,
        call: async () => {
          calls += 1;
          return { status: "unavailable", retryAfterSeconds: 2 };
        },
      },
    ),
    (error) => error.retryAfterSeconds === 2,
  );
  assert.equal(calls, 3);
  // An error that is not a refusal is not retried.
  calls = 0;
  await assert.rejects(
    patientHeavyWork(
      "k",
      {},
      {
        sleep: instantly,
        call: async () => {
          calls += 1;
          throw new Error("boom");
        },
      },
    ),
    /boom/,
  );
  assert.equal(calls, 1);
});

test("the three kinds register on the service", async () => {
  const registered = new Map();
  await registerMediaHeavyWorkKinds({
    register: (kind, handler) => registered.set(kind, handler),
    roots: [],
    store: {},
  });
  assert.deepEqual([...registered.keys()].sort(), [
    "rotated-image",
    "selected-photo-copy",
    "shared-copy",
  ]);
  for (const handler of registered.values())
    assert.equal(typeof handler, "function");
  // The handlers refuse what is not a request of theirs.
  await assert.rejects(registered.get("rotated-image")({}), /Invalid payload/);
  await assert.rejects(
    registered.get("rotated-image")({
      tenantId: "t",
      sha256: "a".repeat(64),
      file: "original",
      turn: 90,
    }),
    /Invalid payload/,
  );
  await assert.rejects(
    handleSharedCopy({ tenantId: "t", sha256: "nope" }),
    /Invalid payload/,
  );
});

test("a selected photograph is read only from the folders and under the names of the catalogue", async () => {
  const root = await mkdtemp(join(tmpdir(), "astro-kinds-media-"));
  try {
    const path = join(root, "noirlab-synthetic.jpg");
    await writeFile(
      path,
      await sharp({
        create: { width: 300, height: 200, channels: 3, background: "#123" },
      })
        .jpeg()
        .toBuffer(),
    );
    const made = await handleSelectedPhotoCopy({ path }, { roots: [root] });
    assert.equal(made.contentType, "image/jpeg");
    assert.deepEqual(made.bytes, await reduceSelectedPhoto(path));
    for (const bad of [
      { path: "relative/noirlab-a.jpg" },
      { path: join(root, "other.jpg") },
      { path: join(root, "..", "noirlab-a.jpg") },
      { path: 12 },
      {},
    ])
      await assert.rejects(
        handleSelectedPhotoCopy(bad, { roots: [root] }),
        /Invalid payload/,
        JSON.stringify(bad),
      );
    await assert.rejects(
      handleSelectedPhotoCopy({ path }, { roots: [join(root, "elsewhere")] }),
      /folder/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a reduced copy has the same bytes made here or by the service", async () => {
  const root = await mkdtemp(join(tmpdir(), "astro-kinds-media-"));
  try {
    const path = join(root, "noirlab-synthetic.jpg");
    await writeFile(
      path,
      await sharp({
        create: {
          width: 2600,
          height: 1700,
          channels: 3,
          background: "#123",
          noise: { type: "gaussian", mean: 90, sigma: 30 },
        },
      })
        .jpeg({ quality: 95 })
        .toBuffer(),
    );
    const here = await reducedSelectedPhoto(path);
    process.env.ASTRO_PORTAL_HEAVY_WORK_URL = "http://worker.test";
    const calls = [];
    setHeavyWorkRemoteForTests(async (kind, payload, options) => {
      calls.push({ kind, payload, options });
      return { status: "ready", ...(await handleSelectedPhotoCopy(payload)) };
    });
    const remote = await reducedSelectedPhoto(path);
    assert.deepEqual(remote, here);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].kind, "selected-photo-copy");
    assert.deepEqual(calls[0].payload, { path });
    // `local: true` keeps the work in the process whatever the address.
    const forced = await reducedSelectedPhoto(path, { local: true });
    assert.deepEqual(forced, here);
    assert.equal(calls.length, 1);
    const meta = await sharp(here).metadata();
    assert.equal(Math.max(meta.width, meta.height), 2000);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("routedSharedCopy answers as ensureSharedCopy does", async () => {
  process.env.ASTRO_PORTAL_HEAVY_WORK_URL = "http://worker.test";
  const outcome = async (meta) => {
    setHeavyWorkRemoteForTests(async () => ({
      status: "ready",
      bytes: Buffer.alloc(0),
      meta,
    }));
    try {
      return await routedSharedCopy({
        tenantId: "t",
        sha256: "a".repeat(64),
        originalName: "a.jpg",
      });
    } catch (error) {
      return error.code;
    }
  };
  assert.deepEqual(await outcome({ outcome: "written" }), {
    path: null,
    created: true,
  });
  assert.equal(await outcome({ outcome: "not_showable" }), "not_showable");
  assert.equal(await outcome({ outcome: "failed" }), "shared_copy_failed");
  assert.equal(await outcome({}), "shared_copy_failed");
});
