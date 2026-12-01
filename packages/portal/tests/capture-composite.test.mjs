// « Composer une planche », the server's half:
// the settings checked strictly, the geometry shared with the browser's
// preview, and the file itself — a grid of the shared copies on black, the
// captions, the title, the product's mark in the bottom right corner —
// rendered with `sharp` in PNG or TIFF, one at a time, within its time
// limit. The route is tested at the root (`tests/api-v1-capture-composite`).
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import sharp from "sharp";
import { HeavyWorkBusyError } from "portal/heavy-work/gate.js";

const {
  COMPOSITE_MAX_IMAGES,
  CompositeError,
  compositeColumns,
  compositeLayout,
  estimatedCompositeBytes,
  parseCompositeRequest,
} = await import("portal/captures/composite-layout.js");
const { acquireCompositeSlot, createCaptureCompositeService, renderComposite } =
  await import("portal/captures/capture-composite.js");
const { compositeCaption } =
  await import("portal/components/manage/captures-list.js");
const { capturesCopyFor } =
  await import("portal/components/manage/captures-copy.js");

const directory = await mkdtemp(join(tmpdir(), "astro-composite-unit-"));
test.after(() => rm(directory, { recursive: true, force: true }));

const ids = (n) => Array.from({ length: n }, (_, i) => `capture-${i + 1}`);

/** A shared copy: a coloured field with a few white stars. */
async function sharedCopy(name, colour, width = 900, height = 600) {
  const stars = Array.from(
    { length: 40 },
    (_, i) =>
      `<circle cx="${(i * 97) % width}" cy="${(i * 53) % height}" r="2" fill="#fff"/>`,
  ).join("");
  const path = join(directory, `${name}.jpg`);
  await writeFile(
    path,
    await sharp(
      Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="${colour}"/>${stars}</svg>`,
      ),
    )
      .jpeg({ quality: 92 })
      .toBuffer(),
  );
  return path;
}

// ——— the settings ———

test("the settings are checked strictly: 1 to 16 distinct captures, the four grids, three captions, two sizes, PNG or TIFF, never JPEG", () => {
  assert.deepEqual(parseCompositeRequest({ captureIds: ["a", "b"] }), {
    captureIds: ["a", "b"],
    grid: "auto",
    caption: "both",
    title: "",
    size: "screen",
    format: "png",
    keep: false,
  });
  const refused = (body, code = "invalid_request") =>
    assert.throws(
      () => parseCompositeRequest(body),
      (error) => error instanceof CompositeError && error.code === code,
      JSON.stringify(body),
    );
  refused(
    { captureIds: ids(COMPOSITE_MAX_IMAGES + 1) },
    "composite_too_many_images",
  );
  refused({ captureIds: [] });
  refused({ captureIds: ["a", "a"] });
  refused({ captureIds: ["a"], format: "jpeg" });
  refused({ captureIds: ["a"], grid: "5" });
  refused({ captureIds: ["a"], caption: "all" });
  refused({ captureIds: ["a"], size: "huge" });
  refused({ captureIds: ["a"], title: "x".repeat(81) });
  refused({ captureIds: ["a"], keep: "yes" });
  refused({ captureIds: ["a"], keep: true, format: "tiff" });
  refused({ captureIds: ["a"], brand: false });
  refused(null);
  assert.equal(
    parseCompositeRequest({
      captureIds: ids(16),
      grid: 4,
      title: "  Mes   nébuleuses ",
    }).title,
    "Mes nébuleuses",
  );
});

// ——— the geometry ———

test("the grid: automatic is the smallest square (6 → 3 × 2, 16 → 4 × 4), a fixed grid gives the columns, an incomplete last row is centred", () => {
  assert.equal(compositeColumns(1), 1);
  assert.equal(compositeColumns(4), 2);
  assert.equal(compositeColumns(6), 3);
  assert.equal(compositeColumns(16), 4);
  assert.equal(compositeColumns(6, "2"), 2);
  assert.equal(compositeColumns(3, "4"), 3);
  const layout = compositeLayout({ count: 5, grid: "3", width: 4096 });
  assert.equal(layout.columns, 3);
  assert.equal(layout.rows, 2);
  assert.equal(layout.width, 4096);
  // The two tiles of the last row sit in the middle.
  const [first, , third, fourth, fifth] = layout.cells;
  assert.equal(
    fourth.left - first.left,
    Math.round((layout.cell + Math.round(4096 / 70)) / 2),
  );
  assert.ok(Math.abs(4096 - (fifth.left + layout.cell) - fourth.left) <= 2);
  assert.ok(third.left + layout.cell <= 4096 - layout.margin);
  // Every tile and the mark fit on the composite.
  for (const cell of layout.cells)
    assert.ok(cell.top + layout.cell + layout.caption.height <= layout.height);
  assert.ok(layout.mark.top + layout.mark.height <= layout.height);
  // A title adds its band, no caption removes theirs.
  const titled = compositeLayout({
    count: 5,
    grid: "3",
    width: 4096,
    title: "M",
  });
  const bare = compositeLayout({
    count: 5,
    grid: "3",
    width: 4096,
    caption: "none",
  });
  assert.ok(titled.height > layout.height);
  assert.ok(bare.height < layout.height);
  assert.equal(bare.caption, null);
});

test("the estimate grows with the size and the format, and says megabytes before anything is made", () => {
  const screen = compositeLayout({ count: 16, width: 4096 });
  const print = compositeLayout({ count: 16, width: 8192 });
  const png = estimatedCompositeBytes(screen, "png");
  assert.ok(png > 10 * 1024 * 1024 && png < 60 * 1024 * 1024, String(png));
  assert.ok(estimatedCompositeBytes(screen, "tiff") > png);
  assert.ok(estimatedCompositeBytes(print, "png") > 3.5 * png);
});

// ——— the captions ———

test("a caption says what the card says: the name, then the designation; a personal target its name alone; a capture without a target its own title", () => {
  const copy = capturesCopyFor("fr");
  assert.deepEqual(
    compositeCaption(
      {
        targets: [
          { id: "M45", source: "catalogue", designation: "M45", aliases: [] },
        ],
        detail: { targets: [{ designation: "M45", name: "Pléiades" }] },
      },
      copy,
    ),
    { name: "Pléiades", designation: "M45" },
  );
  assert.deepEqual(
    compositeCaption(
      {
        targets: [{ id: "p", source: "personal", name: "Ma comète" }],
        detail: {},
      },
      copy,
    ),
    { name: "Ma comète", designation: "" },
  );
  assert.deepEqual(
    compositeCaption(
      {
        targets: [],
        detail: {},
        metadata: { title: { value: "Planche du 7 nov. 2026" } },
      },
      copy,
    ),
    { name: "Planche du 7 nov. 2026", designation: "" },
  );
  assert.deepEqual(compositeCaption({ targets: [], detail: {} }, copy), {
    name: copy.noTarget,
    designation: "",
  });
});

// ——— the file ———

const tilesOf = async (n) => {
  const colours = ["#3a1c4a", "#4a1c1c", "#1c2a4a", "#2a3a1c"];
  const tiles = [];
  for (let i = 0; i < n; i += 1) {
    const path = await sharedCopy(
      `tile-${n}-${i}`,
      colours[i % colours.length],
    );
    tiles.push({
      name: `Nébuleuse ${i + 1}`,
      designation: `NGC ${7000 + i}`,
      read: (use) => use(path),
    });
  }
  return tiles;
};

for (const [count, grid, format] of [
  [4, "2", "png"],
  [16, "4", "tiff"],
]) {
  test(`a ${grid} × ${grid} composite in ${format.toUpperCase()}: its size, a black ground, the tiles, the title and the mark`, async () => {
    const layout = compositeLayout({
      count,
      grid,
      title: "Mes nébuleuses",
      width: 4096,
    });
    const output = join(
      directory,
      `composite-${count}.${format === "tiff" ? "tif" : "png"}`,
    );
    await renderComposite({
      tiles: await tilesOf(count),
      layout,
      title: "Mes nébuleuses",
      format,
      output,
    });
    const image = sharp(output);
    const meta = await image.metadata();
    assert.equal(meta.format, format === "tiff" ? "tiff" : "png");
    assert.equal(meta.width, 4096);
    assert.equal(meta.height, layout.height);
    assert.equal(meta.channels, 3);
    // `stats()` reads the whole input: a region is read as raw pixels.
    const region = async (left, top, width, height) => {
      const data = await sharp(output)
        .extract({ left, top, width, height })
        .raw()
        .toBuffer();
      return [0, 1, 2].map((channel) => {
        let max = 0;
        let sum = 0;
        for (let i = channel; i < data.length; i += 3) {
          max = Math.max(max, data[i]);
          sum += data[i];
        }
        return { max, mean: sum / (data.length / 3) };
      });
    };
    const pixel = async (left, top, width = 1, height = 1) =>
      (await region(left, top, width, height)).map((c) => c.max);
    // The ground: black in the margins and between the tiles.
    assert.deepEqual(await pixel(2, 2), [0, 0, 0]);
    assert.deepEqual(
      await pixel(4090, Math.round(layout.height / 2)),
      [0, 0, 0],
    );
    // A tile: its colour, not black.
    const { left, top } = layout.cells[0];
    const tile = await pixel(left + 5, top + 5, 4, 4);
    assert.ok(Math.max(...tile) > 20, String(tile));
    // The caption under it and the title above: light text on black.
    const caption = await pixel(
      left,
      top + layout.cell,
      layout.cell,
      layout.caption.height,
    );
    assert.ok(Math.min(...caption) > 180, `caption ${caption}`);
    const title = await pixel(0, layout.title.top, 4096, layout.title.height);
    assert.ok(Math.min(...title) > 180, `title ${title}`);
    // The mark: grey, small, in the bottom right corner, nothing brighter.
    const markBox = {
      left: layout.mark.right - layout.mark.height * 8,
      top: layout.mark.top,
      width: layout.mark.height * 8,
      height: layout.mark.height,
    };
    const mark = await region(
      markBox.left,
      markBox.top,
      markBox.width,
      markBox.height,
    );
    for (const channel of mark) {
      assert.ok(
        channel.max >= 0x40 && channel.max <= 0x70,
        `mark ${channel.max}`,
      );
    }
    assert.ok(Math.abs(mark[0].mean - mark[2].mean) < 1, "a grey mark");
  });
}

test("one composite at a time in a process: the slot is refused while held, then free again", () => {
  const free = acquireCompositeSlot();
  assert.equal(typeof free, "function");
  assert.equal(acquireCompositeSlot(), null);
  free();
  free();
  const again = acquireCompositeSlot();
  assert.equal(typeof again, "function");
  again();
});

/** An owner's captures over local shared copies, for the service. */
async function fakeOwner(count) {
  const tiles = await tilesOf(count);
  const paths = new Map();
  const captures = new Map();
  for (const [index, id] of ids(count).entries()) {
    captures.set(id, {
      id,
      targets: [
        {
          id: `NGC${index}`,
          source: "catalogue",
          designation: `NGC ${7000 + index}`,
          aliases: [],
        },
      ],
      detail: {
        targets: [
          {
            designation: `NGC ${7000 + index}`,
            name: `Nébuleuse ${index + 1}`,
          },
        ],
      },
    });
    paths.set(`sha-${id}`, tiles[index]);
  }
  return {
    owner: {
      async get({ captureId }) {
        const capture = captures.get(captureId);
        if (!capture)
          throw Object.assign(new Error("Capture not found."), {
            code: "capture_not_found",
          });
        return capture;
      },
      async media({ captureId }) {
        return captureId.endsWith("-fits")
          ? null
          : { tenantId: "t", sha256: `sha-${captureId}`, file: "shared" };
      },
    },
    files: () => ({
      withLocalFile: ({ sha256 }, use) => paths.get(sha256).read(use),
    }),
  };
}

test("the service: the file in the temporary directory with its name, dimensions and the default title and description of a kept composite", async () => {
  const { owner, files } = await fakeOwner(4);
  const service = createCaptureCompositeService({
    owner,
    files,
    temporaryDirectory: () => directory,
    now: () => new Date("2026-11-07T10:00:00Z"),
  });
  const made = await service.render({
    tenantId: "t",
    locale: "fr",
    request: parseCompositeRequest({ captureIds: ids(4), format: "tiff" }),
  });
  assert.equal(made.contentType, "image/tiff");
  assert.equal(made.fileName, "planche-2026-11-07.tif");
  assert.equal(made.width, 4096);
  assert.equal(made.title.replace(/ | /g, " "), "Planche du 7 nov. 2026");
  assert.equal(made.description.split("\n")[0], "Nébuleuse 1 · NGC 7000");
  assert.ok(made.byteSize > 0);
  await rm(made.path);
});

test("the service refuses a capture it cannot find or show, and a composite past its time limit, leaving no file behind", async () => {
  const { owner, files } = await fakeOwner(4);
  const service = (options = {}) =>
    createCaptureCompositeService({
      owner,
      files,
      temporaryDirectory: () => directory,
      ...options,
    });
  const refusal = (promise, code, status) =>
    assert.rejects(
      promise,
      (error) => error.code === code && error.status === status,
    );
  await refusal(
    service().render({
      tenantId: "t",
      request: parseCompositeRequest({ captureIds: ["elsewhere"] }),
    }),
    "capture_not_found",
    404,
  );
  await refusal(
    service().render({
      tenantId: "t",
      request: parseCompositeRequest({
        captureIds: ["capture-1", "capture-1-fits"],
      }),
    }),
    "capture_not_found",
    404,
  );
  const unshowable = await fakeOwner(1);
  unshowable.owner.get = async ({ captureId }) => ({
    id: captureId,
    targets: [],
    detail: {},
  });
  await refusal(
    createCaptureCompositeService({
      ...unshowable,
      temporaryDirectory: () => directory,
    }).render({
      tenantId: "t",
      request: parseCompositeRequest({ captureIds: ["scan-fits"] }),
    }),
    "capture_not_composable",
    409,
  );
  await refusal(
    service({ timeLimitMs: 1 }).render({
      tenantId: "t",
      request: parseCompositeRequest({ captureIds: ids(4), size: "print" }),
    }),
    "composite_timed_out",
    503,
  );
  const busy = acquireCompositeSlot();
  await refusal(
    service().render({
      tenantId: "t",
      request: parseCompositeRequest({ captureIds: ids(1) }),
    }),
    "composite_busy",
    429,
  );
  busy();
  const { readdir } = await import("node:fs/promises");
  assert.deepEqual(
    (await readdir(directory)).filter((name) =>
      name.startsWith("astro-composite-"),
    ),
    [],
  );
});

// ——— CAPTURE-COMPOSITE-02: the verdict a kept composite inherits ———

test("the inherited verdict: « sky » when every capture composed is « sky », nothing as soon as one is not (or is not checked yet)", async () => {
  const { inheritedCompositeVerdict } =
    await import("portal/captures/capture-composite.js");
  const { SKY_CHECK_REASONS } = await import("portal/sky-check/rule.js");
  assert.deepEqual(inheritedCompositeVerdict(["sky", "sky", "sky"]), {
    result: "sky",
    reason: "composite_of_sky",
  });
  assert.ok(SKY_CHECK_REASONS.sky.includes("composite_of_sky"));
  assert.equal(inheritedCompositeVerdict(["sky", "undetermined"]), null);
  assert.equal(inheritedCompositeVerdict(["sky", "other"]), null);
  assert.equal(inheritedCompositeVerdict(["sky", null]), null);
  assert.equal(inheritedCompositeVerdict([]), null);
});

test("the processing reads the check again before running it: a verdict written meanwhile is not run over, the pixels are not read", async () => {
  const { processCapture } =
    await import("portal/captures/capture-processing.js");
  const capture = {
    id: "composite-1",
    sha256: "c".repeat(64),
    originalName: "planche.png",
    byteSize: 10,
    checks: { automatic: null },
  };
  let reads = 0;
  let checked = 0;
  let recorded = 0;
  const answer = await processCapture({
    store: {
      // Pending when the job starts, inherited by the time it checks.
      getCaptureById: async () =>
        (reads += 1) === 1
          ? capture
          : { ...capture, checks: { automatic: "sky" } },
      recordAutomaticCheck: async () => {
        recorded += 1;
        return true;
      },
    },
    tenantId: "t",
    capture,
    check: async () => {
      checked += 1;
      return { result: "undetermined", reason: "not_a_landscape" };
    },
    thumbnail: async () => ({ written: true }),
    dimensions: async () => null,
    software: async () => null,
    captureStore: { withLocalFile: async (_reference, use) => use("/x.png") },
  });
  assert.equal(checked, 0);
  assert.equal(recorded, 0);
  assert.equal(answer.thumbnail, true);
});

// ——— CAPTURE-COMPOSITE-02: the captions in Japanese and Chinese ———

test("the face of a caption: Noto Sans for the Latin scripts; the CJK face of the page's language for ja, zh-Hans, zh-Hant, and for any line that holds CJK characters; the system's when the file is absent", async () => {
  const { compositeFace } =
    await import("portal/captures/capture-composite.js");
  const fonts = {
    regular: "/fonts/NotoSans-Regular.ttf",
    bold: "/fonts/NotoSans-Bold.ttf",
    cjk: {
      ja: { file: "/fonts/ja.otf", family: "Noto Sans CJK JP" },
      "zh-Hans": { file: "/fonts/sc.otf", family: "Noto Sans CJK SC" },
      "zh-Hant": { file: "/fonts/tc.otf", family: "Noto Sans CJK TC" },
    },
  };
  const face = (text, locale, bold = false) =>
    compositeFace({ text, locale, bold, fonts });
  assert.deepEqual(face("Pléiades", "fr", true), {
    font: "Noto Sans Bold",
    file: "/fonts/NotoSans-Bold.ttf",
  });
  assert.deepEqual(face("Туманность Ориона", "ru"), {
    font: "Noto Sans",
    file: "/fonts/NotoSans-Regular.ttf",
  });
  assert.deepEqual(face("オリオン大星雲", "ja", true), {
    font: "Noto Sans CJK JP",
    file: "/fonts/ja.otf",
  });
  assert.equal(face("M42", "zh-Hans").file, "/fonts/sc.otf");
  assert.equal(face("獵戶座大星雲", "zh-Hant").file, "/fonts/tc.otf");
  // A Japanese title on a French page.
  assert.equal(face("星雲の夜", "fr").file, "/fonts/ja.otf");
  // One face for the three languages is enough: the others fall back to it.
  const one = { ...fonts, cjk: { ja: fonts.cjk.ja } };
  assert.equal(
    compositeFace({ text: "猎户座大星云", locale: "zh-Hans", fonts: one }).file,
    "/fonts/ja.otf",
  );
  // No CJK file: Noto Sans, the system's fonts fill the glyphs it lacks.
  assert.equal(
    compositeFace({
      text: "オリオン",
      locale: "ja",
      fonts: { regular: "/r.ttf" },
    }).file,
    "/r.ttf",
  );
});

test("the decoding holds one place of the process's gate, and a gate that is full answers composite_busy without leaving a file", async () => {
  const { owner, files } = await fakeOwner(2);
  const kinds = [];
  const service = (heavyWork) =>
    createCaptureCompositeService({
      owner,
      files,
      temporaryDirectory: () => directory,
      heavyWork,
    });
  const made = await service(async (kind, work) => {
    kinds.push(kind);
    return work();
  }).render({
    tenantId: "t",
    request: parseCompositeRequest({ captureIds: ids(2) }),
  });
  assert.deepEqual(kinds, ["capture-composite"]);
  await rm(made.path);
  await assert.rejects(
    service(async () => {
      throw new HeavyWorkBusyError("queue_full", 7);
    }).render({
      tenantId: "t",
      request: parseCompositeRequest({ captureIds: ids(2) }),
    }),
    (error) => error.code === "composite_busy" && error.status === 429,
  );
  // The composite's own slot is free again after a refusal.
  const free = acquireCompositeSlot();
  assert.equal(typeof free, "function");
  free();
  const { readdir } = await import("node:fs/promises");
  assert.deepEqual(
    (await readdir(directory)).filter((name) =>
      name.startsWith("astro-composite-"),
    ),
    [],
  );
});
