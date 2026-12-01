// The rule of the sky annotations' labels (`sky-annotations/annotation-label-
// rule.js`), the web's twin of the phone app's. Both read the same cases —
// `packages/astro-contracts/fixtures/annotations/label-rule-cases.json`,
// each replayed by its own test — so that the page and the phone never part; and the
// properties of the layout (who is named first, nothing over a marker, a
// label or a stroke) are proved here on the Pleiades, the field the rule was
// validated on (20/11/2026).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  annotationContoursKept,
  annotationDiscOverlap,
  annotationHostRing,
  annotationLabelOrder,
  annotationObjectFame,
  annotationRectCrossesCircle,
  annotationSegmentHitsRect,
  annotationSegmentsCross,
  annotationSmallRingBudget,
  annotationThinRings,
  formatStarLabel,
  layoutSkyAnnotations,
  point,
  rectFromCircle,
  rectLTWH,
  rectOverlaps,
  skyAnnotationLineEnd,
  skyStarHasProperName,
} from "../dist/sky-annotations/annotation-label-rule.js";

const cases = JSON.parse(
  readFileSync(
    new URL(
      "../../astro-contracts/fixtures/annotations/label-rule-cases.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const P = (value) => point(value[0], value[1]);
const R = (value) => rectLTWH(value[0], value[1], value[2], value[3]);
const near = (actual, expected, tolerance, label) =>
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}: ${actual} is not within ${tolerance} of ${expected}`,
  );

test("the shared cases: who is named first, how well known, the discs, the contours", () => {
  for (const c of cases.labelOrder)
    assert.deepEqual(
      annotationLabelOrder(c.named, { magnitudes: c.magnitudes }),
      c.expected,
    );
  for (const c of cases.objectFame)
    assert.equal(annotationObjectFame(c.label), c.expected, c.label);
  for (const c of cases.discOverlap)
    near(
      annotationDiscOverlap(P(c.a), c.ra, P(c.b), c.rb),
      c.expected,
      c.tolerance ?? 1e-9,
      JSON.stringify(c),
    );
  for (const c of cases.contoursKept)
    assert.deepEqual(
      annotationContoursKept(
        c.contours.map((contour) => ({ ...contour, at: P(contour.at) })),
      ),
      c.expected,
    );
});

test("the shared cases: the thin rings and their budget", () => {
  for (const c of cases.thinRings) {
    const at = Array.isArray(c.points)
      ? c.points.map(P)
      : Array.from({ length: c.points.grid.count }, (_, index) => {
          const { origin, columns, step } = c.points.grid;
          return point(
            origin[0] + (index % columns) * step,
            origin[1] + Math.floor(index / columns) * step,
          );
        });
    assert.deepEqual(
      annotationThinRings(at, {
        radius: c.radius,
        budget: c.budget,
        labels: (c.labels || []).map(R),
        kept: (c.kept || []).map(P),
        spacing: c.spacing ?? null,
        keptSpacing: c.keptSpacing ?? null,
      }),
      c.expected,
      JSON.stringify(c).slice(0, 100),
    );
  }
  for (const c of cases.smallRingBudget)
    assert.equal(annotationSmallRingBudget(c.zoom), c.expected, c.zoom);
});

test("the shared cases: strokes, circles, rings, names", () => {
  for (const c of cases.segmentHitsRect)
    assert.equal(
      annotationSegmentHitsRect(P(c.a), P(c.b), R(c.rect)),
      c.expected,
      JSON.stringify(c),
    );
  for (const c of cases.segmentsCross)
    assert.equal(
      annotationSegmentsCross(P(c.a1), P(c.a2), P(c.b1), P(c.b2)),
      c.expected,
      JSON.stringify(c),
    );
  for (const c of cases.rectCrossesCircle)
    assert.equal(
      annotationRectCrossesCircle(
        R(c.rect),
        P(c.centre),
        c.radius,
        c.pad ?? undefined,
      ),
      c.expected,
      JSON.stringify(c),
    );
  for (const c of cases.hostRing)
    assert.equal(
      annotationHostRing(
        P(c.at),
        c.rings.map((ring) => ({
          centre: P(ring.centre),
          radius: ring.radius,
        })),
      ),
      c.expected,
    );
  for (const c of cases.properName)
    assert.equal(skyStarHasProperName(c.label), c.expected, c.label);
  for (const c of cases.formatStarLabel)
    assert.equal(formatStarLabel(c.label), c.expected, c.label);
  for (const c of cases.lineEnd) {
    const end = skyAnnotationLineEnd(...c.marker, ...c.box);
    assert.deepEqual([end.x, end.y], c.expected);
  }
});

const layoutOf = (c) =>
  layoutSkyAnnotations({
    annotations: c.annotations,
    imageWidth: c.image.width,
    imageHeight: c.image.height,
    target: c.target,
    magnitude: c.magnitude,
    scale: c.scale,
    zoom: c.zoom,
  });

test("the shared cases: the layout of the labels, the very boxes of the phone's viewer", () => {
  assert.ok(cases.layout.length >= 10);
  for (const c of cases.layout) {
    const placed = layoutOf(c);
    assert.deepEqual(
      placed.labels.map((item) => item.label),
      c.expected.map((item) => item.label),
      c.name,
    );
    placed.labels.forEach((item, index) => {
      const expected = c.expected[index];
      assert.equal(item.primary, expected.primary, `${c.name} ${item.label}`);
      for (const key of [
        "x",
        "y",
        "width",
        "height",
        "markerRadius",
        "fontSize",
      ])
        near(item[key], expected[key], 2e-6, `${c.name} ${item.label} ${key}`);
    });
    assert.deepEqual(
      placed.points.map((star) => [star.pixelx, star.pixely]),
      c.points,
      `${c.name}: the small rings`,
    );
  }
});

const pleiades = cases.layout.find((c) => c.name === "pleiades-portrait-7.5");
const properNames = [
  "Alcyone",
  "Atlas",
  "Electra",
  "Maia",
  "Merope",
  "Taygeta",
  "Pleione",
  "Celaeno",
];

for (const view of [
  { name: "portrait", width: 390 },
  { name: "landscape", width: 373 },
  { name: "desktop", width: 832 },
]) {
  test(`${view.name}: the Pleiades named near the target, the proper names before the designations, nothing over a marker, a label or a stroke`, () => {
    const scale = view.width / 2000;
    const { labels } = layoutOf({ ...pleiades, scale, magnitude: 7.5 });
    const names = labels.map((item) => item.label);
    assert.equal(names[0], "M45");
    // Near the target, where the old rule left out every star within 100 px
    // of it: at least five of the Pleiades, the three brightest among them.
    for (const star of ["Alcyone", "Atlas", "Electra"])
      assert.ok(names.includes(star), `${view.name}: ${star}`);
    assert.ok(names.filter((name) => properNames.includes(name)).length >= 5);
    // A designation only after every proper name placed.
    const firstDesignation = names.findIndex(
      (name) => name.startsWith("HD") || name.includes("Tau"),
    );
    if (firstDesignation >= 0)
      assert.deepEqual(
        names.slice(firstDesignation).filter(skyStarHasProperName),
        [],
      );
    const boxes = labels.map((item) =>
      rectLTWH(item.x, item.y, item.width, item.height),
    );
    const strokes = labels.map((item) => [
      point(item.annotation.pixelx, item.annotation.pixely),
      point(item.lineEnd.x, item.lineEnd.y),
    ]);
    labels.forEach((item, i) => {
      labels.forEach((other, j) => {
        if (i === j) return;
        assert.ok(
          !rectOverlaps(
            boxes[i],
            rectFromCircle(
              point(other.annotation.pixelx, other.annotation.pixely),
              other.markerRadius,
            ),
          ),
          `${item.label} over ${other.label}'s marker`,
        );
        assert.ok(
          !annotationSegmentHitsRect(strokes[j][0], strokes[j][1], boxes[i]),
          `${other.label}'s stroke through ${item.label}`,
        );
        if (j > i)
          assert.ok(
            !annotationSegmentsCross(
              strokes[i][0],
              strokes[i][1],
              strokes[j][0],
              strokes[j][1],
            ),
            `${item.label} × ${other.label}`,
          );
        if (j > i)
          assert.ok(!rectOverlaps(boxes[i], boxes[j]), "two labels overlap");
      });
      // Its own stroke ends on its edge, never through it.
      const inner = rectLTWH(
        item.x + 1 / scale,
        item.y + 1 / scale,
        item.width - 2 / scale,
        item.height - 2 / scale,
      );
      assert.ok(
        !(
          annotationSegmentHitsRect(strokes[i][0], strokes[i][1], inner) &&
          !(
            strokes[i][0].x >= inner.left &&
            strokes[i][0].x < inner.right &&
            strokes[i][0].y >= inner.top &&
            strokes[i][0].y < inner.bottom
          )
        ),
        `${item.label}'s own stroke`,
      );
    });
  });
}

test("an object whose contour nearly coincides with a better known one loses its ring and its name at any zoom; the phone's viewer keeps it", () => {
  const c = cases.layout.find((entry) => entry.webOnly);
  const names = layoutOf(c).labels.map((item) => item.label);
  assert.ok(names.includes("M45"));
  assert.ok(!names.includes("LBN 770"), "LBN 770 covers 88 % of M45");
  // Far enough from the target to be named were it not merged.
  assert.ok(names.includes("LBN 776"), "a larger contour stays");
});

test("the small rings: never on a label, capped by the zoom (40 at the fit, up to 120), the brightest first", () => {
  const dense = cases.layout.find((c) => c.name === "dense-spiral-fit-99");
  const fit = layoutOf(dense);
  assert.equal(fit.points.length, annotationSmallRingBudget(1));
  const zoomed = layoutOf({ ...dense, scale: 0.6, zoom: 3 });
  assert.ok(zoomed.points.length <= annotationSmallRingBudget(3));
  for (const placed of [fit, zoomed]) {
    const scale = placed === fit ? dense.scale : 0.6;
    const boxes = placed.labels.map((item) =>
      rectLTWH(item.x, item.y, item.width, item.height),
    );
    for (const star of placed.points) {
      const ring = rectFromCircle(point(star.pixelx, star.pixely), 4 / scale);
      for (const box of boxes)
        assert.ok(!rectOverlaps(box, ring), "a small ring under a label");
      for (const item of placed.labels)
        assert.ok(
          !annotationSegmentHitsRect(
            point(item.annotation.pixelx, item.annotation.pixely),
            point(item.lineEnd.x, item.lineEnd.y),
            ring,
          ),
          "a small ring on a stroke",
        );
    }
    // Brightest first: the rings kept are no fainter than any star dropped
    // that stands apart; at least, they come in the order of the light.
    const magnitudes = placed.points.map((star) => star.vmag);
    assert.deepEqual(
      magnitudes,
      [...magnitudes].sort((a, b) => a - b),
    );
  }
});

test("a star without a name is a small ring, a repeated name is written once, a degenerate scale places nothing", () => {
  const annotations = [
    { type: "bright", names: ["Vega"], pixelx: 200, pixely: 200, vmag: 0.03 },
    { type: "bright", names: ["vega"], pixelx: 700, pixely: 500, vmag: 2 },
    { type: "bright", names: [], pixelx: 400, pixely: 300, vmag: 6 },
  ];
  const input = {
    annotations,
    imageWidth: 1000,
    imageHeight: 800,
    target: {},
    magnitude: 99,
    scale: 0.5,
  };
  const placed = layoutSkyAnnotations(input);
  assert.equal(placed.labels.length, 1);
  assert.equal(placed.labels[0].annotation.vmag, 0.03);
  assert.deepEqual(
    placed.points.map((star) => star.vmag),
    [2, 6],
  );
  for (const scale of [0, Number.NaN, -1, Infinity])
    assert.deepEqual(layoutSkyAnnotations({ ...input, scale }), {
      labels: [],
      points: [],
    });
});
