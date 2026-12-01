// The series of poses (CAPTURES-SERIES-1) in the contract: an upload may
// declare its series, a capture, an image and the night's online answer
// carry it; a malformed series is refused. Invented data only.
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
function definition(reference) {
  const [file, pointer = ""] = reference.split("#");
  let schema = documents[file];
  for (const segment of pointer.split("/").filter(Boolean))
    schema = schema[segment];
  assert.ok(schema, reference);
  return { ...schema, $defs: documents[file].$defs };
}
const errors = (reference, value) => schemaErrors(definition(reference), value);
const LONG = {
  filter: "IRCUT",
  exposureSeconds: 30,
  gain: 200,
  binning: 1,
  frames: 429,
  totalSeconds: 12870,
};

test("an upload declares its series, or none", () => {
  const body = {
    originalName: "IRCUT_30s_g200_raw_strong.png",
    sha256: "a".repeat(64),
    byteSize: 13000000,
    sessionId: "5e8f1a2b-3c4d-4e5f-a6b7-8c9d0e1f2a3b",
    targetId: "m45",
    source: "astro-sync",
  };
  const metadata = "capture.schema.json#/$defs/uploadMetadata";
  assert.deepEqual(errors(metadata, body), []);
  assert.deepEqual(errors(metadata, { ...body, series: LONG }), []);
  assert.deepEqual(errors(metadata, { ...body, series: null }), []);
  assert.deepEqual(
    errors(metadata, { ...body, series: { exposureSeconds: 10 } }),
    [],
  );
  for (const series of [
    { filter: "IRCUT" },
    { ...LONG, exposureSeconds: 0 },
    { ...LONG, gain: 1.5 },
    { ...LONG, binning: 0 },
    { ...LONG, colour: true },
  ])
    assert.notDeepEqual(errors(metadata, { ...body, series }), []);
});

test("a capture of a series says its series, its generated title and whether it is the main one", () => {
  const series = "capture.schema.json#/$defs/series";
  assert.deepEqual(errors(series, LONG), []);
  const online =
    documents["session-online.schema.json"].$defs.capture.properties;
  for (const field of ["series", "generatedTitle", "targetMain"])
    assert.ok(online[field], field);
  const owner =
    documents["manage-captures.schema.json"].$defs.capture.properties;
  for (const field of [
    "series",
    "generatedTitle",
    "targetMain",
    "splitFromId",
    "seriesCount",
    "separated",
  ])
    assert.ok(owner[field], field);
  assert.ok(documents["manage-captures.schema.json"].$defs.seriesSeparation);
  assert.ok(
    documents["capture-variant.schema.json"].$defs.variant.properties.series,
  );
});
