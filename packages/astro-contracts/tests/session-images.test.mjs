// The contract of the photos and sketches of a night (NUIT-IMAGES-01): the
// image, its upload metadata, its changes, the list with the limits and the
// refusals. Additive: nothing of an existing schema changes.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { assertInvalid, assertValid } from "./schema-assert.mjs";

const schema = JSON.parse(
  await readFile(
    new URL("../schemas/api/session-image.schema.json", import.meta.url),
    "utf8",
  ),
);
const at = (pointer) => ({
  ...schema,
  $ref: `#/$defs/${pointer}`,
  oneOf: undefined,
});

const image = {
  id: "5d6e7f80-91a2-4b3c-8d4e-5f60718293a4",
  sessionId: "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
  clientId: "client-0001-aaaa",
  kind: "sketch",
  caption: "M42 à l'oculaire, 25 mm",
  takenAt: "2026-11-21T19:42:00.000Z",
  position: 0,
  contentType: "image/jpeg",
  byteSize: 1_800_000,
  width: 3000,
  height: 2000,
  visibility: "private",
  createdAt: "2026-11-21T20:00:00.000Z",
  updatedAt: "2026-11-21T20:00:00.000Z",
};

test("session-image.schema.json: an image, always private, with no place and no digest", () => {
  assertValid(at("image"), image);
  assertValid(at("image"), { ...image, caption: null, takenAt: null });
  assertInvalid(at("image"), { ...image, visibility: "public" });
  assertInvalid(at("image"), { ...image, kind: "capture" });
  assertInvalid(at("image"), { ...image, contentType: "image/heic" });
  assertInvalid(at("image"), { ...image, latitude: 12.58 });
  assertInvalid(at("image"), { ...image, sha256: "a".repeat(64) });
  assertInvalid(at("image"), { ...image, caption: "x".repeat(141) });
});

test("session-image.schema.json: the upload metadata and the changes", () => {
  assertValid(at("uploadMetadata"), {
    clientId: "client-0001-aaaa",
    kind: "photo",
  });
  assertValid(at("uploadMetadata"), {
    clientId: "A1_b2-c3d4",
    kind: "sketch",
    caption: "Le montage",
    takenAt: "2026-11-21T19:42:00Z",
  });
  assertInvalid(at("uploadMetadata"), { kind: "photo" });
  assertInvalid(at("uploadMetadata"), { clientId: "short", kind: "photo" });
  assertInvalid(at("uploadMetadata"), {
    clientId: "client-0001-aaaa",
    kind: "video",
  });
  assertInvalid(at("uploadMetadata"), {
    clientId: "client-0001-aaaa",
    kind: "photo",
    path: "/x",
  });
  assertValid(at("changes"), { caption: null });
  assertValid(at("changes"), { position: 2, kind: "photo" });
  assertInvalid(at("changes"), { position: -1 });
  assertInvalid(at("changes"), { sha256: "x" });
});

test("session-image.schema.json: the list with its limits, the deletion and the refusals", () => {
  assertValid(at("list"), {
    images: [image],
    limits: { maxPerNight: 6, maxBytes: 10_485_760 },
  });
  assertValid(at("list"), {
    images: [],
    limits: { maxPerNight: 6, maxBytes: 10_485_760 },
  });
  assertInvalid(at("list"), { images: [image] });
  assertValid(at("deleted"), { deleted: true, id: image.id });
  for (const code of [
    "entitlement_read_only",
    "session_not_found",
    "image_not_found",
    "invalid_request",
    "file_too_large",
    "unsupported_image_type",
    "invalid_image",
    "night_image_limit_reached",
    "storage_quota_reached",
    "session_read_only",
  ])
    assertValid(at("refusal"), { error: { code, message: "x" } });
  assertValid(at("refusal"), {
    error: { code: "night_image_limit_reached", message: "x" },
    limit: 6,
  });
  assertValid(at("refusal"), {
    error: { code: "storage_quota_reached", message: "x" },
    storage: { usedBytes: 10, quotaBytes: 5 },
  });
  assertInvalid(at("refusal"), { error: { code: "teapot", message: "x" } });
});

test("the contract says what these images are not", () => {
  for (const sentence of [
    "NOT an astro capture",
    "never public",
    "removes every metadata",
    "HEIC is not read",
    "not counted by `capture.count_limit`",
  ])
    assert.ok(schema.description.includes(sentence), sentence);
});
