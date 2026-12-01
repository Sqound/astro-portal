import assert from "node:assert/strict";
import test from "node:test";

import {
  NIGHT_IMAGE_ACCEPT,
  NIGHT_IMAGE_LIMITS_FALLBACK,
  changeNightImage,
  checkNightImageFile,
  deleteNightImage,
  isNightImageClientId,
  listNightImages,
  newNightImageClientId,
  nightImageCountKey,
  nightImageCountOfLine,
  nightImageFileUrl,
  nightImageRefusalKey,
  nightImageThumbnailUrl,
  nightImageTypeOf,
  normalizeNightImageCaption,
  nightImagesPath,
  reduceNightImage,
  sortNightImages,
  uploadNightImage,
} from "../dist/night-images/night-images-client.js";
import { message, messages } from "../dist/i18n.js";

// NUIT-IMAGES-CODE-02: the web's data layer of the photos and sketches of a
// night: the reads and the writes of the routes, the checks of a file before it
// leaves, and the words of the refusals. No component, no browser: a fake
// `fetch`.

const image = (over = {}) => ({
  id: "img-1",
  sessionId: "session-1",
  clientId: "IMG00000001",
  kind: "photo",
  caption: null,
  takenAt: null,
  position: 0,
  contentType: "image/jpeg",
  byteSize: 1000,
  width: 64,
  height: 48,
  visibility: "private",
  createdAt: "2026-11-21T20:00:00.000Z",
  updatedAt: "2026-11-21T20:00:00.000Z",
  ...over,
});

const reply = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

function fakeEnv(answer) {
  const calls = [];
  return {
    calls,
    env: {
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        return answer(url, init);
      },
      csrf: () => "csrf-token",
      headers: () => ({ "X-Astro-Client-Instance": "instance-1" }),
    },
  };
}

const file = (name, type, size = 10) =>
  new File([new Uint8Array(size)], name, { type });

test("the addresses are the contract's", () => {
  assert.equal(nightImagesPath("s 1"), "/api/v1/sessions/s%201/images");
  assert.equal(
    nightImageFileUrl("session-1", "img-1"),
    "/api/v1/sessions/session-1/images/img-1/file",
  );
  assert.equal(
    nightImageThumbnailUrl("session-1", "img-1"),
    "/api/v1/sessions/session-1/images/img-1/thumbnail",
  );
  assert.equal(NIGHT_IMAGE_ACCEPT, "image/jpeg,image/png,image/webp");
});

test("the list answers the images in order and the limits the service said", async () => {
  const { env, calls } = fakeEnv(() =>
    reply(200, {
      images: [
        image({ id: "b", position: 1 }),
        image({ id: "a", position: 0 }),
      ],
      limits: { maxPerNight: 4, maxBytes: 5000000 },
    }),
  );
  const result = await listNightImages("session-1", env);
  assert.deepEqual(
    result.images.map((i) => i.id),
    ["a", "b"],
  );
  assert.deepEqual(result.limits, { maxPerNight: 4, maxBytes: 5000000 });
  assert.equal(calls[0].init.method, "GET");
  assert.equal(calls[0].init.headers["x-astro-csrf"], undefined);
  assert.equal(calls[0].init.headers["X-Astro-Client-Instance"], "instance-1");
  // Limits missing: the service's own constants.
  const bare = await listNightImages(
    "session-1",
    fakeEnv(() => reply(200, { images: [] })).env,
  );
  assert.deepEqual(bare.limits, NIGHT_IMAGE_LIMITS_FALLBACK);
});

test("an upload is a multipart form with the metadata part then the file, the CSRF token, and one clientId", async () => {
  const { env, calls } = fakeEnv(() =>
    reply(201, image({ clientId: "IMG00000009", kind: "sketch" })),
  );
  const picked = file("croquis.png", "image/png");
  const result = await uploadNightImage(
    "session-1",
    picked,
    {
      kind: "sketch",
      caption: "  Croquis de M42  ",
      takenAt: "2026-11-21T19:40:00.000Z",
      clientId: "IMG00000009",
    },
    env,
  );
  assert.equal(result.alreadyKept, false);
  assert.equal(result.clientId, "IMG00000009");
  assert.equal(result.image.kind, "sketch");
  const { url, init } = calls[0];
  assert.equal(url, "/api/v1/sessions/session-1/images");
  assert.equal(init.method, "POST");
  assert.equal(init.headers["x-astro-csrf"], "csrf-token");
  // No content-type: the browser writes the boundary itself.
  assert.equal(init.headers["content-type"], undefined);
  assert.ok(init.body instanceof FormData);
  const entries = [...init.body.keys()];
  assert.deepEqual(entries, ["metadata", "file"]);
  assert.deepEqual(JSON.parse(init.body.get("metadata")), {
    clientId: "IMG00000009",
    kind: "sketch",
    caption: "Croquis de M42",
    takenAt: "2026-11-21T19:40:00.000Z",
  });
  assert.equal(init.body.get("file").name, "croquis.png");
});

test("a clientId is chosen when none is given, and the service's 200 says the image was already there", async () => {
  const { env, calls } = fakeEnv(() => reply(200, image()));
  const result = await uploadNightImage(
    "session-1",
    file("a.jpg", "image/jpeg"),
    {},
    env,
  );
  assert.equal(result.alreadyKept, true);
  const metadata = JSON.parse(calls[0].init.body.get("metadata"));
  assert.ok(isNightImageClientId(metadata.clientId));
  assert.equal(metadata.kind, "photo");
  assert.equal("caption" in metadata, false);
  assert.ok(isNightImageClientId(newNightImageClientId()));
  assert.ok(isNightImageClientId(newNightImageClientId({})));
  assert.ok(
    isNightImageClientId(
      newNightImageClientId({ getRandomValues: (b) => b.fill(7) }),
    ),
  );
});

test("each refusal of the contract is an Error with its code, its status and the key of its message", async () => {
  const refusals = {
    entitlement_read_only: [403, "nightImagesRefusalSubscriptionEnded"],
    session_not_found: [404, "nightImagesRefusalNightInTrash"],
    invalid_request: [400, "nightImagesRefusalOther"],
    file_too_large: [413, "nightImagesRefusalTooLarge"],
    unsupported_image_type: [415, "nightImagesRefusalUnreadable"],
    invalid_image: [422, "nightImagesRefusalUnreadable"],
    night_image_limit_reached: [409, "nightImagesRefusalNightFull"],
    storage_quota_reached: [409, "nightImagesRefusalSpaceFull"],
    session_read_only: [409, "nightImagesRefusalReadOnlyNight"],
  };
  for (const [code, [status, key]] of Object.entries(refusals)) {
    const { env } = fakeEnv(() =>
      reply(status, {
        error: { code, message: code },
        limit: 6,
        field: code === "invalid_request" ? "kind" : undefined,
        storage:
          code === "storage_quota_reached"
            ? { usedBytes: 9, quotaBytes: 10 }
            : undefined,
      }),
    );
    await assert.rejects(
      uploadNightImage("session-1", file("a.jpg", "image/jpeg"), {}, env),
      (error) => {
        assert.equal(error.code, code);
        assert.equal(error.status, status);
        assert.equal(error.reason, key);
        if (code === "night_image_limit_reached") assert.equal(error.limit, 6);
        if (code === "invalid_request") assert.equal(error.field, "kind");
        if (code === "storage_quota_reached")
          assert.equal(error.storage.quotaBytes, 10);
        return true;
      },
    );
  }
});

test("a change sends only the fields given, a cleared caption is null, and nothing to change is refused before any call", async () => {
  const { env, calls } = fakeEnv(() => reply(200, image({ kind: "sketch" })));
  const changed = await changeNightImage(
    "session-1",
    "img-1",
    { kind: "sketch", caption: "   ", position: 2 },
    env,
  );
  assert.equal(changed.kind, "sketch");
  assert.equal(calls[0].init.method, "PATCH");
  assert.equal(calls[0].init.headers["content-type"], "application/json");
  assert.equal(calls[0].init.headers["x-astro-csrf"], "csrf-token");
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    kind: "sketch",
    caption: null,
    position: 2,
  });
  await changeNightImage("session-1", "img-1", { takenAt: null }, env);
  assert.deepEqual(JSON.parse(calls[1].init.body), { takenAt: null });
  await assert.rejects(
    changeNightImage("session-1", "img-1", { kind: "video" }, env),
    /Nothing to change/,
  );
  assert.equal(calls.length, 2);
});

test("a deletion is a DELETE with the CSRF token and answers deleted; an image already gone is image_not_found", async () => {
  const { env, calls } = fakeEnv(() =>
    reply(200, { deleted: true, id: "img-1" }),
  );
  assert.deepEqual(await deleteNightImage("session-1", "img-1", env), {
    deleted: true,
    id: "img-1",
  });
  assert.equal(calls[0].init.method, "DELETE");
  assert.equal(calls[0].url, "/api/v1/sessions/session-1/images/img-1");
  assert.equal(calls[0].init.headers["x-astro-csrf"], "csrf-token");
  await assert.rejects(
    deleteNightImage(
      "session-1",
      "img-1",
      fakeEnv(() =>
        reply(404, { error: { code: "image_not_found", message: "gone" } }),
      ).env,
    ),
    (error) => error.code === "image_not_found" && error.status === 404,
  );
});

test("a file is checked before it leaves: type, size against the service's limits, count of the night", () => {
  const limits = { maxPerNight: 2, maxBytes: 1000 };
  assert.deepEqual(
    checkNightImageFile(file("a.jpg", "image/jpeg", 10), {
      limits,
      currentCount: 1,
    }),
    { ok: true },
  );
  assert.deepEqual(
    checkNightImageFile(file("a.jpg", "image/jpeg", 10), {
      limits,
      currentCount: 2,
    }),
    { ok: false, reason: "night_full" },
  );
  assert.deepEqual(
    checkNightImageFile(file("photo.heic", "image/heic"), { limits }),
    {
      ok: false,
      reason: "unsupported_type",
    },
  );
  // A system that gives no type for a HEIC: the name says.
  assert.equal(
    nightImageTypeOf({ name: "IMG_0001.HEIC", type: "" }),
    "image/heic",
  );
  assert.deepEqual(
    checkNightImageFile({ name: "IMG_0001.HEIC", type: "", size: 5 }),
    {
      ok: false,
      reason: "unsupported_type",
    },
  );
  assert.deepEqual(checkNightImageFile(file("notes.pdf", "application/pdf")), {
    ok: false,
    reason: "unsupported_type",
  });
  assert.deepEqual(
    checkNightImageFile(file("big.jpg", "image/jpeg", 5000), { limits }),
    { ok: false, reason: "too_large", reducible: true },
  );
  assert.equal(nightImageTypeOf({ name: "x.JPG", type: "" }), "image/jpeg");
  assert.equal(
    nightImageTypeOf({ name: "x.jpg", type: "image/jpg" }),
    "image/jpeg",
  );
});

test("the caption is trimmed, null when empty and cut at 140 letters; the order is the night's", () => {
  assert.equal(normalizeNightImageCaption("  Le montage "), "Le montage");
  assert.equal(normalizeNightImageCaption("   "), null);
  assert.equal(normalizeNightImageCaption(undefined), null);
  assert.equal(
    Array.from(normalizeNightImageCaption("é".repeat(200))).length,
    140,
  );
  assert.deepEqual(
    sortNightImages([
      image({ id: "c", position: 1 }),
      image({ id: "b", position: 0, createdAt: "2026-11-21T20:05:00.000Z" }),
      image({ id: "a", position: 0 }),
    ]).map((i) => i.id),
    ["a", "b", "c"],
  );
});

test("the count of the Journal's line, and the plural key of each language", () => {
  assert.equal(nightImageCountOfLine({ imageCount: 3 }), 3);
  assert.equal(nightImageCountOfLine({ imageCount: 0 }), 0);
  assert.equal(nightImageCountOfLine({}), 0);
  assert.equal(nightImageCountOfLine({ imageCount: "3" }), 0);
  assert.equal(nightImageCountKey("en", 1), "nightImagesCountOne");
  assert.equal(nightImageCountKey("en", 3), "nightImagesCountOther");
  assert.equal(nightImageCountKey("ru", 3), "nightImagesCountFew");
  assert.equal(nightImageCountKey("ru", 5), "nightImagesCountMany");
  assert.equal(nightImageCountKey("ja", 3), "nightImagesCountOther");
});

test("the words of the images of a night exist in the ten languages, with the same placeholders, F1 word for word", () => {
  const locales = Object.keys(messages);
  assert.equal(locales.length >= 10, true);
  const keys = Object.keys(messages.en).filter((key) =>
    key.startsWith("nightImages"),
  );
  assert.equal(keys.length >= 40, true);
  for (const locale of [
    "en",
    "fr",
    "de",
    "es",
    "it",
    "ja",
    "pt-BR",
    "ru",
    "zh-Hans",
    "zh-Hant",
  ]) {
    for (const key of keys) {
      const text = messages[locale][key];
      assert.equal(typeof text, "string", `${locale} ${key}`);
      assert.ok(text.trim(), `${locale} ${key}`);
      assert.equal(text.includes(";"), false, `${locale} ${key}`);
      assert.equal(text.includes("—"), false, `${locale} ${key}`);
      for (const name of messages.en[key].match(/\{\w+\}/g) || [])
        if (key !== "nightImagesCountFew" && key !== "nightImagesCountMany")
          assert.ok(text.includes(name), `${locale} ${key} keeps ${name}`);
    }
  }
  assert.equal(
    message("fr", "nightImagesInterestBody"),
    "Ajoutez une photo de votre montage, du ciel ou du lieu, ou un croquis fait à l’oculaire. Ce ne sont pas des captures : elles restent privées et gardent le souvenir de la nuit.",
  );
  assert.equal(
    message("en", "nightImagesInterestBody"),
    "Add a photo of your setup, the sky or the place, or a sketch made at the eyepiece. They are not captures: they stay private and keep the memory of the night.",
  );
  assert.equal(
    message("fr", "nightImagesPrivacyLine"),
    "Le lieu enregistré dans la photo est retiré. L’image reste privée.",
  );
  // « vous » in French, tutoiement in German, Spanish and Italian.
  assert.match(message("fr", "nightImagesRefusalSpaceFull"), /Votre espace/);
  assert.match(message("de", "nightImagesRefusalSpaceFull"), /Dein Bereich/);
  assert.match(message("es", "nightImagesRefusalSpaceFull"), /Tu espacio/);
  assert.match(message("it", "nightImagesRefusalSpaceFull"), /Il tuo spazio/);
  // Every key a refusal can name exists.
  for (const code of [
    "file_too_large",
    "unsupported_image_type",
    "night_image_limit_reached",
    "storage_quota_reached",
    "session_not_found",
    "session_read_only",
    "entitlement_read_only",
    "something_new",
  ])
    assert.ok(messages.en[nightImageRefusalKey(code)], code);
  assert.equal(nightImageRefusalKey(null), null);
});

test("an image over the size limit is reduced by the canvas, a JPEG of the pixels only; with no canvas it goes as it is", async () => {
  const original = file("grande.png", "image/png", 5000);
  const attempts = [];
  const canvasEnv = {
    decode: async () => ({ width: 8000, height: 6000 }),
    encode: async (bitmap, width, height, quality) => {
      attempts.push({ width, height, quality });
      // Light enough on the second attempt only.
      return { size: attempts.length < 2 ? 2000 : 500 };
    },
    file: (blob, name) => ({ name, size: blob.size, type: "image/jpeg" }),
  };
  const reduced = await reduceNightImage(
    original,
    { maxBytes: 1000, maxSide: 4096 },
    canvasEnv,
  );
  assert.equal(reduced.name, "grande.jpg");
  assert.equal(reduced.type, "image/jpeg");
  assert.equal(attempts[0].width, 4096);
  assert.equal(attempts[0].height, 3072);
  assert.ok(attempts[1].quality < attempts[0].quality);
  // Never light enough: refused in words.
  await assert.rejects(
    reduceNightImage(
      original,
      { maxBytes: 1 },
      { ...canvasEnv, encode: async () => ({ size: 999 }) },
    ),
    (error) => error.code === "file_too_large",
  );
  // No canvas (no document in Node): the same file.
  assert.equal(await reduceNightImage(original, { maxBytes: 1000 }), original);
});
