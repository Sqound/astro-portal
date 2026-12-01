import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { createServer as createTcpServer } from "node:net";
import test from "node:test";

import {
  HeavyWorkBusyError,
  createHeavyWorkGate,
  isHeavyWorkBusy,
  resetHeavyWorkGate,
} from "portal/heavy-work/gate.js";
import {
  HeavyWorkBusyError as ReExported,
  heavyWorkServiceUrl,
  isRemoteHeavyWorkEnabled,
  remoteHeavyWork,
} from "portal/heavy-work/remote.js";
import {
  createHeavyWorkServer,
  heavyWorkOutcome,
  registerHeavyWorkKind,
  unregisterHeavyWorkKind,
} from "portal/heavy-work/worker-server.js";

const token = ["test", "only", "shared", "value"].join("-");
const quietLog = { info() {}, warn() {}, error() {} };
const later = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function startService(options = {}) {
  const service = createHeavyWorkServer({ token, log: quietLog, ...options });
  const { port } = await service.listen(0, "127.0.0.1");
  return { service, url: `http://127.0.0.1:${port}` };
}

async function listening(server) {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${server.address().port}`;
}

async function rejectsBusy(promise, reason) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof HeavyWorkBusyError);
    assert.ok(isHeavyWorkBusy(error));
    assert.equal(error.reason, reason);
    assert.ok(error.retryAfterSeconds >= 1);
    return true;
  });
}

test.afterEach(() => {
  unregisterHeavyWorkKind();
  resetHeavyWorkGate();
});

test("the service is used only when its address is set", () => {
  assert.equal(isRemoteHeavyWorkEnabled({}), false);
  assert.equal(
    isRemoteHeavyWorkEnabled({ ASTRO_PORTAL_HEAVY_WORK_URL: "  " }),
    false,
  );
  assert.equal(
    isRemoteHeavyWorkEnabled({
      ASTRO_PORTAL_HEAVY_WORK_URL: "http://traitements:8788/",
    }),
    true,
  );
  assert.equal(
    heavyWorkServiceUrl({
      ASTRO_PORTAL_HEAVY_WORK_URL: "http://traitements:8788/",
    }),
    "http://traitements:8788",
  );
  assert.equal(ReExported, HeavyWorkBusyError);
});

test("a work's bytes come back identical, with their type and metadata", async () => {
  const bytes = randomBytes(300_000);
  let received = null;
  registerHeavyWorkKind("picture", async (payload, { deadlineMs }) => {
    received = { payload, deadlineMs };
    return {
      bytes,
      contentType: "image/png",
      meta: { survey: "Pan-STARRS", note: "champ réduit", partial: true },
    };
  });
  const { service, url } = await startService();
  try {
    const answer = await remoteHeavyWork(
      "picture",
      { ra: 83.82, dec: -5.39, fovDeg: 1.2 },
      { url, token, deadlineMs: 10_000 },
    );
    assert.equal(answer.status, "ready");
    assert.ok(Buffer.isBuffer(answer.bytes));
    assert.ok(answer.bytes.equals(bytes));
    assert.equal(answer.contentType, "image/png");
    assert.deepEqual(answer.meta, {
      survey: "Pan-STARRS",
      note: "champ réduit",
      partial: true,
    });
    assert.deepEqual(received, {
      payload: { ra: 83.82, dec: -5.39, fovDeg: 1.2 },
      deadlineMs: 10_000,
    });
  } finally {
    await service.stop();
  }
});

test("the environment gives the address and the token", async () => {
  registerHeavyWorkKind("picture", async () => ({ bytes: Buffer.from("ok") }));
  const { service, url } = await startService();
  const saved = { ...process.env };
  process.env.ASTRO_PORTAL_HEAVY_WORK_URL = `${url}/`;
  process.env.ASTRO_PORTAL_HEAVY_WORK_TOKEN = token;
  try {
    const answer = await remoteHeavyWork("picture", {});
    assert.equal(answer.bytes.toString(), "ok");
  } finally {
    process.env.ASTRO_PORTAL_HEAVY_WORK_URL =
      saved.ASTRO_PORTAL_HEAVY_WORK_URL ?? "";
    process.env.ASTRO_PORTAL_HEAVY_WORK_TOKEN =
      saved.ASTRO_PORTAL_HEAVY_WORK_TOKEN ?? "";
    if (saved.ASTRO_PORTAL_HEAVY_WORK_URL === undefined)
      delete process.env.ASTRO_PORTAL_HEAVY_WORK_URL;
    if (saved.ASTRO_PORTAL_HEAVY_WORK_TOKEN === undefined)
      delete process.env.ASTRO_PORTAL_HEAVY_WORK_TOKEN;
    await service.stop();
  }
});

test("busy, pending and unavailable come back as answers, not errors", async () => {
  registerHeavyWorkKind("pending", async () => {
    throw heavyWorkOutcome("pending", 8);
  });
  registerHeavyWorkKind("unavailable", async () => ({
    status: "unavailable",
    retryAfterSeconds: 30,
  }));
  registerHeavyWorkKind("busy", async () => {
    throw new HeavyWorkBusyError("queue_full", 4);
  });
  const { service, url } = await startService();
  try {
    assert.deepEqual(await remoteHeavyWork("pending", {}, { url, token }), {
      status: "pending",
      retryAfterSeconds: 8,
    });
    assert.deepEqual(await remoteHeavyWork("unavailable", {}, { url, token }), {
      status: "unavailable",
      retryAfterSeconds: 30,
    });
    assert.deepEqual(await remoteHeavyWork("busy", {}, { url, token }), {
      status: "busy",
      retryAfterSeconds: 4,
    });
  } finally {
    await service.stop();
  }
});

test("a full gate on the service is a busy answer", async () => {
  const gate = createHeavyWorkGate({ slots: 1, maxWaiting: 0 });
  let release;
  const held = new Promise((resolve) => (release = resolve));
  registerHeavyWorkKind("slow", async () => {
    await held;
    return { bytes: Buffer.from("done") };
  });
  const { service, url } = await startService({ gate });
  try {
    const first = remoteHeavyWork("slow", {}, { url, token });
    await later(50);
    const refused = await remoteHeavyWork("slow", {}, { url, token });
    assert.equal(refused.status, "busy");
    assert.ok(refused.retryAfterSeconds >= 2);
    release();
    assert.equal((await first).bytes.toString(), "done");
  } finally {
    await service.stop();
  }
});

test("a missing or wrong token, or an unknown kind, is a refusal error", async () => {
  registerHeavyWorkKind("picture", async () => ({ bytes: Buffer.from("x") }));
  const { service, url } = await startService();
  try {
    for (const [kind, used, status] of [
      ["picture", "wrong", 401],
      ["picture", "", 401],
      ["picture", undefined, 401],
      ["nothing", token, 404],
    ]) {
      await assert.rejects(
        remoteHeavyWork(kind, {}, { url, token: used ?? null }),
        (error) =>
          error instanceof HeavyWorkBusyError &&
          error.reason === "remote_error" &&
          error.httpStatus === status,
      );
    }
  } finally {
    await service.stop();
  }
});

test("an unexpected 5xx is a refusal error with its Retry-After", async () => {
  const server = createServer((request, response) => {
    request.resume();
    response.writeHead(502, { "retry-after": "9" });
    response.end("bad gateway");
  });
  const url = await listening(server);
  try {
    await assert.rejects(
      remoteHeavyWork("picture", {}, { url, token }),
      (error) =>
        error.reason === "remote_error" &&
        error.httpStatus === 502 &&
        error.retryAfterSeconds === 9,
    );
  } finally {
    server.close();
  }
});

test("a malformed answer is a refusal error", async () => {
  const server = createServer((request, response) => {
    request.resume();
    response.writeHead(200, { "x-heavy-work-meta": "{not json" });
    response.end("x");
  });
  const url = await listening(server);
  try {
    await rejectsBusy(
      remoteHeavyWork("picture", {}, { url, token }),
      "bad_answer",
    );
  } finally {
    server.close();
  }
});

test("an unreachable service is a refusal error", async () => {
  const server = createServer();
  const url = await listening(server);
  await new Promise((resolve) => server.close(resolve));
  await rejectsBusy(
    remoteHeavyWork("picture", {}, { url, token }),
    "unreachable",
  );
  await rejectsBusy(
    remoteHeavyWork("picture", {}, { url: null, token }),
    "unreachable",
  );
});

test("a silent service is a refusal error once the deadline passes", async () => {
  const sockets = new Set();
  const silent = createTcpServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
  });
  await new Promise((resolve) => silent.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${silent.address().port}`;
  try {
    const started = Date.now();
    await rejectsBusy(
      remoteHeavyWork("picture", {}, { url, token, deadlineMs: 300 }),
      "deadline",
    );
    const elapsed = Date.now() - started;
    assert.ok(elapsed >= 280 && elapsed < 3_000, `${elapsed} ms`);
  } finally {
    for (const socket of sockets) socket.destroy();
    silent.close();
  }
});

test("a work past the deadline is a refusal error, and its handler is told", async () => {
  let told;
  const wasTold = new Promise((resolve) => (told = resolve));
  registerHeavyWorkKind("long", async (payload, { signal }) => {
    await new Promise((resolve) =>
      signal.addEventListener("abort", resolve, { once: true }),
    );
    told(true);
    return { bytes: Buffer.from("late") };
  });
  const { service, url } = await startService();
  try {
    await rejectsBusy(
      remoteHeavyWork("long", {}, { url, token, deadlineMs: 200 }),
      "deadline",
    );
    assert.equal(await wasTold, true);
  } finally {
    await service.stop();
  }
});

test("a work whose handler ignores the signal finishes after the deadline", async () => {
  let finished;
  const done = new Promise((resolve) => (finished = resolve));
  registerHeavyWorkKind("kept", async () => {
    await later(300);
    finished(true);
    return { bytes: Buffer.from("kept") };
  });
  const { service, url } = await startService();
  try {
    await rejectsBusy(
      remoteHeavyWork("kept", {}, { url, token, deadlineMs: 100 }),
      "deadline",
    );
    assert.equal(await done, true);
  } finally {
    await service.stop();
  }
});

test("the caller's signal cancels the request and the work", async () => {
  let told;
  const wasTold = new Promise((resolve) => (told = resolve));
  registerHeavyWorkKind("long", async (payload, { signal }) => {
    await new Promise((resolve) =>
      signal.addEventListener("abort", resolve, { once: true }),
    );
    told(true);
    throw new Error("cancelled");
  });
  const { service, url } = await startService();
  try {
    const controller = new AbortController();
    const asked = remoteHeavyWork(
      "long",
      {},
      {
        url,
        token,
        signal: controller.signal,
      },
    );
    await later(50);
    controller.abort();
    await rejectsBusy(asked, "aborted");
    assert.equal(await wasTold, true);
    const gone = new AbortController();
    gone.abort();
    await rejectsBusy(
      remoteHeavyWork("long", {}, { url, token, signal: gone.signal }),
      "aborted",
    );
  } finally {
    await service.stop();
  }
});

test("a stopping service finishes its work and takes no new one", async () => {
  let release;
  const held = new Promise((resolve) => (release = resolve));
  registerHeavyWorkKind("slow", async () => {
    await held;
    return { bytes: Buffer.from("finished") };
  });
  const { service, url } = await startService({ drainMs: 5_000 });
  const agent = remoteHeavyWork("slow", {}, { url, token });
  await later(50);
  const stopped = service.stop();
  // The connection in flight finishes; a new one is no longer accepted.
  await rejectsBusy(remoteHeavyWork("slow", {}, { url, token }), "unreachable");
  release();
  assert.equal((await agent).bytes.toString(), "finished");
  assert.deepEqual(await stopped, { drained: true });
});
