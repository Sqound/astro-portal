// The contract of `placement` on POST /v1/uploads (`replace` | `add`, absent
// or null = the service's own rule), the refusal code of an unknown value, and
// `replacesSha256` (the image takes the place of a variant of `captureId`).
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import { registerExternalSchema, schemaErrors } from "./schema-assert.mjs";

const schemasDirectory = new URL("../schemas/api/", import.meta.url);
const documents = {};
for (const name of await readdir(schemasDirectory)) {
  if (!name.endsWith(".schema.json")) continue;
  documents[name] = JSON.parse(
    await readFile(new URL(name, schemasDirectory), "utf8"),
  );
  registerExternalSchema(name, documents[name]);
}
const fixture = JSON.parse(
  await readFile(
    new URL("../fixtures/captures/upload-placement.json", import.meta.url),
    "utf8",
  ),
);

function definition(reference) {
  const [file, pointer = ""] = reference.split("#");
  let schema = documents[file];
  assert.ok(schema, `unknown schema ${file}`);
  for (const segment of pointer.split("/").filter(Boolean)) {
    schema = schema[segment];
    assert.ok(schema, `unknown definition ${reference}`);
  }
  return { ...schema, $defs: documents[file].$defs };
}
const errors = (reference, value) => schemaErrors(definition(reference), value);
const metadata = "capture.schema.json#/$defs/uploadMetadata";
const example = (name) => structuredClone(fixture.examples[name].body);

test("the fixture: every example satisfies the schema it names", () => {
  for (const [name, { schema, body }] of Object.entries(fixture.examples))
    assert.deepEqual(errors(schema, body), [], name);
  assert.equal(Object.keys(fixture.examples).length, 6);
});

test("placement is replace, add, or absent/null; anything else is refused", () => {
  const body = example("replace");
  for (const placement of ["replace", "add", null])
    assert.deepEqual(
      errors(metadata, { ...body, placement }),
      [],
      String(placement),
    );
  const { placement: _gone, ...without } = body;
  assert.deepEqual(errors(metadata, without), []);
  for (const placement of ["swap", "", "REPLACE", 1, true])
    assert.notDeepEqual(
      errors(metadata, { ...body, placement }),
      [],
      String(placement),
    );
});

test("the refusal codes: invalid_placement and capture_variant_limit_reached are listed", () => {
  const codes =
    documents["capture.schema.json"].$defs.refusal.properties.error.properties
      .code.enum;
  assert.ok(codes.includes("invalid_placement"));
  assert.ok(codes.includes("capture_variant_limit_reached"));
});

test("replacesSha256 is a lowercase digest or null; the answers name the variant replaced", () => {
  const body = example("replaceVariant");
  assert.deepEqual(errors(metadata, body), []);
  assert.deepEqual(errors(metadata, { ...body, replacesSha256: null }), []);
  for (const replacesSha256 of ["F7".repeat(32), "f7", "", 7, true])
    assert.notDeepEqual(
      errors(metadata, { ...body, replacesSha256 }),
      [],
      String(replacesSha256),
    );
  const defs = documents["capture.schema.json"].$defs;
  for (const answer of ["uploadResponse", "uploadFinalizeResponse"])
    assert.equal(
      defs[answer].properties.replacedImageId.type,
      "string",
      answer,
    );
  assert.ok(
    defs.refusal.properties.error.properties.code.enum.includes("main_image"),
  );
  const accepted =
    documents["upload-check.schema.json"].$defs.accepted.properties;
  assert.equal(accepted.replacesImageId.type, "string");
});
