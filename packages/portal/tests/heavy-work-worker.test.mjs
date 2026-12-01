import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import {
  createHeavyWorkGate,
  resetHeavyWorkGate,
  runHeavyWork,
} from "portal/heavy-work/gate.js";
import { heavyWorkKindModules } from "portal/heavy-work/kinds.js";
import {
  createHeavyWorkServer,
  heavyWorkMemoryLine,
  heavyWorkOutcome,
  heavyWorkServerSettings,
  loadHeavyWorkKindModules,
  registerHeavyWorkKind,
  registeredHeavyWorkKinds,
  sameHeavyWorkToken,
  unregisterHeavyWorkKind,
  useReentrantHeavyWorkGate,
} from "portal/heavy-work/worker-server.js";

const token = ["test", "only", "shared", "value"].join("-");
const quietLog = { info() {}, warn() {}, error() {} };

async function startService(options = {}) {
  const service = createHeavyWorkServer({ token, log: quietLog, ...options });
  const { port } = await service.listen(0, "127.0.0.1");
  return { service, base: `http://127.0.0.1:${port}` };
}

const post = (base, kind, body, { auth = token, signal } = {}) =>
  fetch(`${base}/work/${kind}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(auth === null ? {} : { authorization: `Bearer ${auth}` }),
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
    signal,
  });

const later = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test.afterEach(() => {
  unregisterHeavyWorkKind();
  resetHeavyWorkGate();
});

test("the registry of kinds names each family's module and functions", () => {
  assert.ok(Array.isArray(heavyWorkKindModules));
  for (const entry of heavyWorkKindModules) {
    const module = typeof entry === "string" ? entry : entry.module;
    assert.match(module, /^\.\/[a-z-]+\.js$/);
  }
});

test("a kind is registered once, under a plain name", () => {
  registerHeavyWorkKind("sky-cutout", async () => ({ bytes: Buffer.alloc(1) }));
  assert.deepEqual(registeredHeavyWorkKinds(), ["sky-cutout"]);
  assert.throws(() => registerHeavyWorkKind("sky-cutout", () => {}));
  assert.throws(() => registerHeavyWorkKind("Sky/Cutout", () => {}), TypeError);
  assert.throws(() => registerHeavyWorkKind("x", "not a function"), TypeError);
});

test("the service does not start without a token", () => {
  assert.throws(() => createHeavyWorkServer({ log: quietLog }), /token/);
  assert.throws(() => createHeavyWorkServer({ token: "  ", log: quietLog }));
  assert.equal(heavyWorkServerSettings({}).token, "");
  assert.equal(heavyWorkServerSettings({}).port, 8788);
});

test("the token is compared whole, and never matches an empty one", () => {
  assert.equal(sameHeavyWorkToken(token, token), true);
  assert.equal(sameHeavyWorkToken(`${token}x`, token), false);
  assert.equal(sameHeavyWorkToken("", token), false);
  assert.equal(sameHeavyWorkToken("", ""), false);
});

test("GET /healthz answers without a credential", async () => {
  const { service, base } = await startService();
  try {
    const response = await fetch(`${base}/healthz`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: "ok" });
  } finally {
    await service.stop();
  }
});

test("a work's bytes, type and metadata come back as the handler gave them", async () => {
  const bytes = Buffer.from(
    Array.from({ length: 70_000 }, (_, index) => (index * 7) % 256),
  );
  let seen = null;
  registerHeavyWorkKind("echo", async (payload, context) => {
    seen = { payload, deadlineMs: context.deadlineMs, signal: context.signal };
    return {
      bytes,
      contentType: "image/jpeg",
      meta: { survey: "DSS2 couleur", partial: false, size: [512, 384] },
    };
  });
  const { service, base } = await startService();
  try {
    const response = await fetch(`${base}/work/echo`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "x-heavy-work-deadline-ms": "25000",
      },
      body: JSON.stringify({ ra: 10.5, dec: -3 }),
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "image/jpeg");
    assert.deepEqual(JSON.parse(response.headers.get("x-heavy-work-meta")), {
      survey: "DSS2 couleur",
      partial: false,
      size: [512, 384],
    });
    assert.ok(Buffer.from(await response.arrayBuffer()).equals(bytes));
    assert.deepEqual(seen.payload, { ra: 10.5, dec: -3 });
    assert.equal(seen.deadlineMs, 25000);
    assert.equal(seen.signal.aborted, false);
  } finally {
    await service.stop();
  }
});

test("a missing or wrong token is refused with 401 and nothing more", async () => {
  registerHeavyWorkKind("echo", async () => ({ bytes: Buffer.from("x") }));
  let called = 0;
  registerHeavyWorkKind("count", async () => {
    called += 1;
    return { bytes: Buffer.from("x") };
  });
  const { service, base } = await startService();
  try {
    for (const auth of [null, "wrong", ""]) {
      const response = await post(base, "count", {}, { auth });
      assert.equal(response.status, 401);
      assert.equal(await response.text(), "");
    }
    // An unknown kind says nothing either without the token.
    assert.equal(
      (await post(base, "nothing", {}, { auth: "wrong" })).status,
      401,
    );
    assert.equal(called, 0);
  } finally {
    await service.stop();
  }
});

test("an unknown kind is 404, another route 404", async () => {
  const { service, base } = await startService();
  try {
    const response = await post(base, "nothing", {});
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { error: "unknown_kind" });
    assert.equal((await fetch(`${base}/work/nothing`)).status, 404);
    assert.equal((await fetch(`${base}/`)).status, 404);
  } finally {
    await service.stop();
  }
});

test("a body over the bound is 413, a body that is not JSON 400", async () => {
  registerHeavyWorkKind("echo", async () => ({ bytes: Buffer.from("x") }));
  const { service, base } = await startService({ maxBodyBytes: 64 });
  try {
    const large = await post(base, "echo", { text: "x".repeat(200) });
    assert.equal(large.status, 413);
    assert.equal((await post(base, "echo", "{not json")).status, 400);
    assert.equal((await post(base, "echo", { ok: 1 })).status, 200);
  } finally {
    await service.stop();
  }
});

test("pending, unavailable and busy answers carry their Retry-After", async () => {
  registerHeavyWorkKind("pending", async () => {
    throw heavyWorkOutcome("pending", 7);
  });
  registerHeavyWorkKind("unavailable", async () => {
    throw heavyWorkOutcome("unavailable", 30);
  });
  registerHeavyWorkKind("busy", async () => ({
    status: "busy",
    retryAfterSeconds: 3,
  }));
  const { service, base } = await startService();
  try {
    for (const [kind, seconds] of [
      ["pending", 7],
      ["unavailable", 30],
      ["busy", 3],
    ]) {
      const response = await post(base, kind, {});
      assert.equal(response.status, 503);
      assert.equal(response.headers.get("x-heavy-work-status"), kind);
      assert.equal(response.headers.get("retry-after"), String(seconds));
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.deepEqual(await response.json(), {
        status: kind,
        retryAfterSeconds: seconds,
      });
    }
  } finally {
    await service.stop();
  }
});

test("an empty answer and its metadata are relayed as they are", async () => {
  registerHeavyWorkKind("refusal", async () => ({
    bytes: Buffer.alloc(0),
    contentType: "application/octet-stream",
    meta: { outcome: "pending", retryAfterSeconds: 6 },
  }));
  const { service, base } = await startService();
  try {
    const response = await post(base, "refusal", {});
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-length"), "0");
    assert.deepEqual(JSON.parse(response.headers.get("x-heavy-work-meta")), {
      outcome: "pending",
      retryAfterSeconds: 6,
    });
    assert.equal((await response.arrayBuffer()).byteLength, 0);
  } finally {
    await service.stop();
  }
});

test("a request a handler refuses as no request is 400, not 500", async () => {
  registerHeavyWorkKind("strict", async () => {
    throw Object.assign(new Error("Invalid payload: capture."), {
      code: "invalid_payload",
    });
  });
  const { registerImageHeavyWorkKinds } =
    await import("portal/heavy-work/kinds-images.js");
  const { registerMediaHeavyWorkKinds } =
    await import("portal/heavy-work/kinds-media.js");
  registerImageHeavyWorkKinds(registerHeavyWorkKind);
  await registerMediaHeavyWorkKinds({
    register: registerHeavyWorkKind,
    roots: [],
  });
  const { service, base } = await startService();
  try {
    for (const kind of [
      "strict",
      "sky-cutout",
      "target-field-image",
      "rotated-image",
      "shared-copy",
      "selected-photo-copy",
    ])
      for (const body of [{}, { surveyId: "nope", path: "relative.jpg" }]) {
        const response = await post(base, kind, body);
        assert.equal(response.status, 400, `${kind} ${JSON.stringify(body)}`);
        assert.deepEqual(await response.json(), { error: "invalid_payload" });
      }
  } finally {
    await service.stop();
  }
});

test("an image family's refusal reaches the client as its status, over the wire", async () => {
  const { registerImageHeavyWorkKinds } =
    await import("portal/heavy-work/kinds-images.js");
  const { remoteHeavyWork } = await import("portal/heavy-work/remote.js");
  registerImageHeavyWorkKinds(registerHeavyWorkKind, {
    skyCutout: {
      ensure: async () => ({ status: "pending", retryAfterSeconds: 9 }),
    },
    targetFieldImage: {
      ensure: async () => ({ status: "unavailable", retryAfterSeconds: 40 }),
    },
  });
  const { service, base } = await startService();
  try {
    const cutout = await remoteHeavyWork(
      "sky-cutout",
      {
        surveyId: "dss-colour",
        raDegrees: 83.8,
        decDegrees: -5.4,
        fieldDegrees: 1,
        size: 256,
        projection: "TAN",
        format: "jpg",
      },
      { url: base, token },
    );
    assert.deepEqual(cutout, { status: "pending", retryAfterSeconds: 9 });
    const field = await remoteHeavyWork(
      "target-field-image",
      { targetId: "m42", raDegrees: 83.8, decDegrees: -5.4, fieldDegrees: 1 },
      { url: base, token },
    );
    assert.deepEqual(field, { status: "unavailable", retryAfterSeconds: 40 });
  } finally {
    await service.stop();
  }
});

test("a handler's failure is 500 without its message", async () => {
  const lines = [];
  registerHeavyWorkKind("fails", async () => {
    throw new Error("/data/private/secret-path.jpg is broken");
  });
  const { service, base } = await startService({
    log: { ...quietLog, warn: (event, message) => lines.push(message) },
  });
  try {
    const response = await post(base, "fails", {});
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { error: "work_failed" });
    assert.equal(lines.length, 1);
    assert.doesNotMatch(lines[0], /secret-path/);
  } finally {
    await service.stop();
  }
});

test("a full gate refuses the work as busy, as in the process", async () => {
  const gate = createHeavyWorkGate({ slots: 1, maxWaiting: 0 });
  let release;
  const held = new Promise((resolve) => (release = resolve));
  registerHeavyWorkKind("slow", async () => {
    await held;
    return { bytes: Buffer.from("done") };
  });
  const { service, base } = await startService({ gate });
  try {
    const first = post(base, "slow", {});
    await later(50);
    const refused = await post(base, "slow", {});
    assert.equal(refused.status, 503);
    const body = await refused.json();
    assert.equal(body.status, "busy");
    assert.ok(body.retryAfterSeconds >= 2);
    assert.equal(gate.stats().refused, 1);
    release();
    assert.equal(await (await first).text(), "done");
  } finally {
    await service.stop();
  }
});

test("a handler that gates its own decoding runs in its place, without blocking", async () => {
  resetHeavyWorkGate();
  process.env.ASTRO_PORTAL_HEAVY_WORK_SLOTS = "1";
  try {
    const gate = useReentrantHeavyWorkGate();
    assert.equal(useReentrantHeavyWorkGate(), gate);
    registerHeavyWorkKind("nested", async () => {
      const inner = await runHeavyWork("decode", async () => "decoded");
      return { bytes: Buffer.from(inner) };
    });
    const { service, base } = await startService({ gate });
    try {
      const answers = await Promise.all(
        [1, 2, 3].map(() => post(base, "nested", {}).then((r) => r.text())),
      );
      assert.deepEqual(answers, ["decoded", "decoded", "decoded"]);
      assert.equal(gate.stats().slots, 1);
      assert.equal(gate.stats().started, 3);
    } finally {
      await service.stop();
    }
  } finally {
    delete process.env.ASTRO_PORTAL_HEAVY_WORK_SLOTS;
  }
});

test("a request whose client went away aborts the handler's signal", async () => {
  let aborted;
  const wasAborted = new Promise((resolve) => (aborted = resolve));
  registerHeavyWorkKind("cancellable", async (payload, { signal }) => {
    await new Promise((resolve) =>
      signal.addEventListener("abort", resolve, { once: true }),
    );
    aborted(true);
    throw new Error("cancelled");
  });
  const { service, base } = await startService();
  try {
    const controller = new AbortController();
    const asked = post(base, "cancellable", {}, { signal: controller.signal });
    await later(50);
    controller.abort();
    await assert.rejects(asked);
    assert.equal(await wasAborted, true);
  } finally {
    await service.stop();
  }
});

test("a request still waiting in the gate leaves it when its client goes", async () => {
  const gate = createHeavyWorkGate({ slots: 1, maxWaiting: 4 });
  let release;
  const held = new Promise((resolve) => (release = resolve));
  let runs = 0;
  registerHeavyWorkKind("slow", async () => {
    runs += 1;
    await held;
    return { bytes: Buffer.from("done") };
  });
  const { service, base } = await startService({ gate });
  try {
    const first = post(base, "slow", {});
    await later(50);
    const controller = new AbortController();
    const second = post(base, "slow", {}, { signal: controller.signal });
    await later(50);
    assert.equal(gate.stats().waiting, 1);
    controller.abort();
    await assert.rejects(second);
    await later(50);
    assert.equal(gate.stats().waiting, 0);
    assert.equal(gate.stats().abandoned, 1);
    release();
    await (await first).text();
    assert.equal(runs, 1);
  } finally {
    await service.stop();
  }
});

test("stopping lets the work in flight finish, then refuses", async () => {
  let release;
  const held = new Promise((resolve) => (release = resolve));
  registerHeavyWorkKind("slow", async () => {
    await held;
    return { bytes: Buffer.from("finished") };
  });
  const { service, base } = await startService({ drainMs: 5_000 });
  const asked = post(base, "slow", {});
  await later(50);
  assert.equal(service.inFlight(), 1);
  const stopped = service.stop();
  await later(50);
  release();
  const response = await asked;
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "finished");
  assert.deepEqual(await stopped, { drained: true });
  await assert.rejects(fetch(`${base}/healthz`));
});

test("stopping is bounded in time when a work does not finish", async () => {
  registerHeavyWorkKind("stuck", () => new Promise(() => {}));
  const { service, base } = await startService({ drainMs: 200 });
  const asked = post(base, "stuck", {});
  await later(50);
  const started = Date.now();
  assert.deepEqual(await service.stop(), { drained: false });
  assert.ok(Date.now() - started < 2_000);
  await assert.rejects(asked);
});

test("the memory line has the API's fields, numbers only", () => {
  const usage = {
    rss: 300 * 1048576,
    heapUsed: 80 * 1048576,
    external: 20 * 1048576,
  };
  const heavy = {
    running: 1,
    slots: 2,
    waiting: 3,
    maxWaiting: 32,
    started: 10,
    refused: 2,
    peakWaiting: 4,
  };
  const first = heavyWorkMemoryLine({ usage, heavy });
  assert.equal(
    first.line,
    "rssMB=300 heapMB=80 externalMB=20 heavyRunning=1/2 heavyWaiting=3/32 heavyStarted=10 heavyRefused=2 heavyPeakWaiting=4",
  );
  const second = heavyWorkMemoryLine({
    usage,
    heavy: { ...heavy, started: 15, refused: 2 },
    previous: first.totals,
  });
  assert.match(second.line, /heavyStarted=5 heavyRefused=0/);
  assert.equal(
    heavyWorkMemoryLine({ usage }).line,
    "rssMB=300 heapMB=80 externalMB=20",
  );
});

test("the kinds' modules load in order, a missing one is skipped", async () => {
  const directory = await mkdtemp(join(tmpdir(), "heavy-work-kinds-"));
  try {
    await writeFile(
      join(directory, "one.mjs"),
      `import { registerHeavyWorkKind } from "${import.meta.resolve("portal/heavy-work/worker-server.js")}";
registerHeavyWorkKind("one", async () => ({ bytes: Buffer.from("1") }));
export function start({ log }) { log.info("one", "started"); return () => {}; }
`,
    );
    await writeFile(
      join(directory, "broken.mjs"),
      `import "./does-not-exist-either.mjs";\n`,
    );
    const warnings = [];
    const log = {
      ...quietLog,
      warn: (event, message) => warnings.push(message),
    };
    const base = pathToFileURL(`${directory}/`).href;
    const starts = await loadHeavyWorkKindModules(
      ["./missing.mjs", "./one.mjs"],
      {
        base,
        log,
      },
    );
    assert.equal(starts.length, 1);
    assert.deepEqual(registeredHeavyWorkKinds(), ["one"]);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /missing\.mjs/);
    // A module that exists but cannot load stops the start.
    await assert.rejects(
      loadHeavyWorkKindModules(["./broken.mjs"], { base, log }),
      (error) => error.code === "ERR_MODULE_NOT_FOUND",
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("an entry may name the module's registering and starting functions", async () => {
  const directory = await mkdtemp(join(tmpdir(), "heavy-work-kinds-"));
  try {
    await writeFile(
      join(directory, "images.mjs"),
      `export function registerImages(register) {
  register("picture", async () => ({ bytes: Buffer.from("p") }));
}
export function startLine({ log }) { return async () => {}; }
export function registerByOptions({ register }) {
  register("copy", async () => ({ bytes: Buffer.from("c") }));
}
`,
    );
    const base = pathToFileURL(`${directory}/`).href;
    const gate = createHeavyWorkGate({ slots: 1, maxWaiting: 0 });
    const starts = await loadHeavyWorkKindModules(
      [
        {
          module: "./images.mjs",
          register: "registerImages",
          start: "startLine",
          gated: false,
        },
      ],
      { base, log: quietLog },
    );
    assert.equal(starts.length, 1);
    assert.equal(typeof (await starts[0]({ log: quietLog })), "function");
    await loadHeavyWorkKindModules(
      [
        {
          module: "./images.mjs",
          register: "registerByOptions",
          registerWith: "options",
        },
      ],
      { base, log: quietLog },
    );
    assert.deepEqual(registeredHeavyWorkKinds(), ["copy", "picture"]);
    // Not gated: the handler runs although the gate has no free place.
    await gate.run("other", async () => {
      const { service, base: url } = await startService({ gate });
      try {
        assert.equal(await (await post(url, "picture", {})).text(), "p");
      } finally {
        await service.stop();
      }
    });
    await assert.rejects(
      loadHeavyWorkKindModules(
        [{ module: "./images.mjs", register: "registerOther" }],
        { base, log: quietLog },
      ),
      /registerOther/,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
