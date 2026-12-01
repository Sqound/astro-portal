// The HYG star catalogue of the sky annotations: shipped with the service
// (`examples/star-catalogue/`, never fetched) and read without ever keeping an
// empty answer.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import {
  HYG_CATALOG_BYTES,
  HYG_CATALOG_LICENCE,
  HYG_CATALOG_SHA256,
  HYG_CATALOG_SOURCE,
} from "../dist/sky-annotations/hyg-catalog.js";
import { createHygStarsSource } from "../dist/sky-annotations/hyg-stars-source.js";

const CSV = [
  "id,hip,hd,hr,gl,bf,proper,ra,dec,dist,pmra,pmdec,rv,mag",
  "1,3881,4881,,,,,0.83,41.08,1,0,0,0,7.1",
  "2,,,,,,Mirach,1.16,35.62,1,0,0,0,2.05",
  "3,,,,,,,1.3,40.2,1,0,0,0,11.2",
].join("\n");
const sha256 = (text) => createHash("sha256").update(text).digest("hex");

async function inDirectory(fn) {
  const directory = await mkdtemp(join(tmpdir(), "astro-hyg-"));
  try {
    await fn(directory);
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
}

const shipped = fileURLToPath(
  new URL("../../../examples/star-catalogue/", import.meta.url),
);

test("the catalogue ships with the service: the author's file, unchanged, with its licence and credits", async () => {
  const bytes = gunzipSync(await readFile(join(shipped, "hyg_v41.csv.gz")));
  assert.equal(bytes.length, HYG_CATALOG_BYTES);
  assert.equal(
    createHash("sha256").update(bytes).digest("hex"),
    HYG_CATALOG_SHA256,
  );
  assert.match(
    HYG_CATALOG_SOURCE,
    /^https:\/\/github\.com\/astronexus\/HYG-Database\/blob\/[0-9a-f]{40}\/hyg\/CURRENT\/hygdata_v41\.csv$/,
  );
  assert.match(HYG_CATALOG_LICENCE, /CC BY-SA 4\.0/);
  const credits = await readFile(join(shipped, "CREDITS.md"), "utf8");
  for (const words of [
    "David Nash",
    "CC BY-SA 4.0",
    HYG_CATALOG_SHA256,
    HYG_CATALOG_SOURCE.match(/[0-9a-f]{40}/)[0],
  ])
    assert.ok(credits.includes(words), words);
});

test("the shipped file is read as it is: the named stars are there", async () => {
  const stars = createHygStarsSource({
    path: join(shipped, "hyg_v41.csv.gz"),
  });
  const found = await stars();
  assert.ok(found.length > 100_000, `${found.length} stars`);
  const labels = new Set(
    found.filter((star) => star.named).map((star) => star.label),
  );
  for (const name of ["Sirius", "Vega", "Mirach"])
    assert.ok(labels.has(name), name);
});

test("no code of the service fetches the catalogue any more", async () => {
  for (const file of [
    "../src/sky-annotations/hyg-catalog.js",
    "../src/sky-annotations/hyg-stars-source.js",
    "../../portal-app/src/server/start.js",
    "../../portal-app/src/lib/config.server.js",
  ]) {
    const source = await readFile(new URL(file, import.meta.url), "utf8");
    assert.doesNotMatch(source, /raw\.githubusercontent\.com/, file);
    assert.doesNotMatch(source, /HYG_DOWNLOAD|ensureHygCatalog/, file);
  }
});

test("without the file the source answers null, says so once, remembers nothing, and finds the file when it comes", async () => {
  await inDirectory(async (directory) => {
    const path = join(directory, "hyg_v41.csv");
    const lines = [];
    let reads = 0;
    const stars = createHygStarsSource({
      path,
      read: async (...rest) => {
        reads += 1;
        return readFile(...rest);
      },
      log: (line) => lines.push(line),
    });
    assert.equal(await stars(), null);
    assert.equal(await stars(), null);
    assert.equal(reads, 2, "the disk is asked again: no empty answer is kept");
    assert.equal(lines.length, 1, "one warning");
    assert.equal(lines[0].level, "warning");
    assert.equal(lines[0].event, "sky-annotations.stars-unavailable");
    assert.match(lines[0].message, /ENOENT/);
    // A file that is not HYG is no catalogue either.
    await writeFile(path, "<html>an error page</html>");
    assert.equal(await stars(), null);
    assert.equal(lines.length, 1);
    // The catalogue arrives while the server runs.
    await writeFile(path, CSV);
    const found = await stars();
    assert.deepEqual(
      found.map((star) => [star.label, star.named]),
      [
        ["HD 4881", false],
        ["Mirach", true],
        ["", false],
      ],
    );
    assert.equal(lines.at(-1).event, "sky-annotations.stars-available");
    // Read once it was read.
    const readsBefore = reads;
    await rm(path);
    assert.equal(await stars(), found);
    assert.equal(reads, readsBefore);
  });
});

test("the whole catalogue is read in slices, and two requests at once read it once", async () => {
  await inDirectory(async (directory) => {
    const path = join(directory, "hyg_v41.csv");
    const rows = Array.from(
      { length: 9000 },
      (_, index) =>
        `${index},${index + 1},,,,,,1.5,10,1,0,0,0,${5 + (index % 8)}`,
    );
    await writeFile(
      path,
      ["id,hip,hd,hr,gl,bf,proper,ra,dec,dist,pmra,pmdec,rv,mag", ...rows].join(
        "\n",
      ),
    );
    let reads = 0;
    const stars = createHygStarsSource({
      path,
      read: async (...rest) => {
        reads += 1;
        return readFile(...rest);
      },
    });
    const [first, second] = await Promise.all([stars(), stars()]);
    assert.equal(first.length, 9000);
    assert.equal(first, second);
    assert.equal(reads, 1);
  });
});
