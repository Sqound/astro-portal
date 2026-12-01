// The contract of the files attached to a capture (LINEAR-VARIANT-01): the
// linear file of « Sans traitement » is a file to download, never an image.
// Its upload (`role: linear`), the check that answers it, its list, its
// refusals and its place in the owner's capture and in « what is online for a
// night ».
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  assertInvalid,
  assertValid,
  registerExternalSchema,
} from "./schema-assert.mjs";

const read = async (name) =>
  JSON.parse(
    await readFile(new URL(`../schemas/api/${name}`, import.meta.url), "utf8"),
  );

async function at(file, pointer) {
  for (const name of [
    "capture.schema.json",
    "capture-variant.schema.json",
    "capture-attachment.schema.json",
    "capabilities.schema.json",
  ])
    registerExternalSchema(name, await read(name));
  const document = await read(file);
  return pointer
    ? { ...document, $ref: `#/$defs/${pointer}`, oneOf: undefined }
    : document;
}

const sha = (letter) => letter.repeat(64);
const captureId = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const linear = {
  id: "5d6e7f80-91a2-4b3c-8d4e-5f60718293a4",
  captureId,
  role: "linear",
  originalName: "NGC7000_linear.tif",
  contentType: "image/tiff",
  byteSize: 19_000_000,
  sha256: sha("c"),
  width: 2946,
  height: 2955,
  bitDepth: 16,
  createdAt: "2026-11-07T10:28:00.000Z",
};
const storage = {
  usedBytes: 1,
  quotaBytes: 10,
  maxFileBytes: 10,
  captureCount: 1,
  captureCountLimit: 3,
  variantLimit: 0,
};

test("capture-attachment.schema.json: a linear file, its list, its refusals", async () => {
  const attachment = await at("capture-attachment.schema.json", "attachment");
  assertValid(attachment, linear);
  // The header is not always read (another format, not read yet).
  assertValid(attachment, {
    ...linear,
    contentType: "application/octet-stream",
    width: null,
    height: null,
    bitDepth: null,
  });
  assertInvalid(attachment, { ...linear, role: "variant" });
  assertInvalid(attachment, { ...linear, public: false });
  assertInvalid(attachment, { ...linear, thumbnail: true });
  const { bitDepth: _bitDepth, ...withoutDepth } = linear;
  assertInvalid(attachment, withoutDepth);

  const list = await at("capture-attachment.schema.json", "list");
  assertValid(list, { attachments: [] });
  assertValid(list, { attachments: [linear] });
  assertInvalid(list, {});

  const refusal = await at("capture-attachment.schema.json", "refusal");
  assertValid(refusal, {
    error: { code: "attachment_not_found", message: "Not found." },
  });
  assertValid(refusal, {
    error: { code: "web_session_required", message: "From the web." },
  });
  assertInvalid(refusal, {
    error: { code: "main_image", message: "Not a variant." },
  });
});

test("capture.schema.json: an upload declares role linear, its answer carries the attachment", async () => {
  const metadata = await at("capture.schema.json", "uploadMetadata");
  assertValid(metadata, {
    originalName: "NGC7000_linear.tif",
    sha256: sha("c"),
    byteSize: 19_000_000,
    captureId,
    role: "linear",
    source: "astro-sync",
  });
  assertInvalid(metadata, {
    originalName: "x.tif",
    sha256: sha("c"),
    byteSize: 1,
    role: "attachment",
  });

  const uploadSession = await at("capture.schema.json", "uploadSession");
  assertValid(uploadSession, {
    uploadId: "8a25c9d2-7f0b-4b3a-9c9e-2f7e6f0b1a3d",
    offset: 19_000_000,
    byteSize: 19_000_000,
    chunkSize: 8_388_608,
    completed: true,
    expiresAt: null,
    captureId,
    present: true,
    attachmentId: linear.id,
  });
  // The attachment of the answer is the attachment resource itself.
  const schema = await read("capture.schema.json");
  assert.equal(
    schema.$defs.uploadResponse.properties.attachment.$ref,
    "capture-attachment.schema.json#/$defs/attachment",
  );
  assert.equal(
    schema.$defs.uploadFinalizeResponse.properties.attachment.$ref,
    "capture-attachment.schema.json#/$defs/attachment",
  );
});

test("upload-check.schema.json: present names an image or an attached file, never both; accepted adds an attachment", async () => {
  const check = await at("upload-check.schema.json");
  assertValid(check, {
    result: "present",
    captureId,
    attachmentId: linear.id,
    storage,
  });
  assertValid(check, {
    result: "present",
    captureId,
    imageId: "img",
    main: true,
    storage,
  });
  assertInvalid(check, { result: "present", captureId, storage });
  assertInvalid(check, {
    result: "present",
    captureId,
    imageId: "img",
    main: false,
    attachmentId: linear.id,
    storage,
  });
  assertInvalid(check, {
    result: "present",
    captureId,
    attachmentId: linear.id,
    main: false,
    storage,
  });
  assertValid(check, { result: "accepted", adds: "attachment", storage });
});

test("manage-captures.schema.json and session-online.schema.json carry the capture's files beside its images", async () => {
  const manage = await read("manage-captures.schema.json");
  assert.equal(
    manage.$defs.capture.properties.attachments.items.$ref,
    "capture-attachment.schema.json#/$defs/attachment",
  );
  // Additive: an answer written before the files still validates.
  assert.ok(!manage.$defs.capture.required.includes("attachments"));
  const online = await at("session-online.schema.json", "capture");
  const base = {
    id: captureId,
    targetIds: ["ngc7000"],
    source: "astro-sync",
    stage: "finalized",
    visibility: "private",
    uploaded: true,
    createdAt: "2026-11-07T10:27:00.000Z",
    mainImage: null,
    imageCount: 0,
    images: [],
  };
  assertValid(online, base);
  const file = {
    id: linear.id,
    role: "linear",
    sha256: linear.sha256,
    byteSize: linear.byteSize,
    originalName: linear.originalName,
    createdAt: linear.createdAt,
  };
  assertValid(online, { ...base, attachments: [file] });
  assertInvalid(online, {
    ...base,
    attachments: [{ ...file, role: "progression" }],
  });
});
