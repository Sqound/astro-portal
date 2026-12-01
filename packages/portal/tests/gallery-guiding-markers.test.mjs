// The galleries' guiding chart carries the markers of the Journal's chart
// (GALLERY-GUIDING-DETAIL-01): the dithers, the settles that expired, the
// pauses, the star losses, the meridian flips and the focus runs, in minutes
// since the night's first measure — never a clock time — and at most 300 per
// night; a report v3 with neither slices nor timeline events is read from its
// `guidingTrace`.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { schemaErrors } from "../../astro-contracts/tests/schema-assert.mjs";
import { galleryQualityCharts } from "../dist/captures/gallery-nights.js";
import { guidingNightReport } from "./fixtures/night/guiding-night-v3.mjs";

const gallerySchema = JSON.parse(
  await readFile(
    new URL(
      "../../astro-contracts/schemas/api/gallery.schema.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const chartErrors = (charts) =>
  schemaErrors({ ...gallerySchema, $ref: "#/$defs/qualityCharts" }, charts);

const START = Date.parse("2026-10-13T21:00:00Z");
const iso = (minutes) => new Date(START + minutes * 60_000).toISOString();
const event = (type, minutes, data = {}, source = "phd2") => ({
  type,
  timestampUtc: iso(minutes),
  source,
  data,
});

/** Two hours of guiding in slices of 2 minutes, with the night's events. */
function report(events, extra = {}) {
  return {
    pixelScaleArcsec: 2,
    quality: [],
    guidingSeries: Array.from({ length: 60 }, (_, index) => ({
      start: iso(index * 2),
      end: iso(index * 2 + 2),
      rmsRa: 0.4,
      rmsDec: 0.3,
      rmsTotal: 0.5,
      samples: 120,
    })),
    guiding: Array.from({ length: 120 }, (_, index) => ({
      timestampUtc: iso(index),
      source: "phd2",
      raOffsetArcsec: 0.2,
      decOffsetArcsec: -0.1,
    })),
    timeline: { events },
    ...extra,
  };
}

const eventsOf = (charts) => charts.sessionTelemetry[0].events;

test("the events carry the dithers, the settles that expired, the pauses, the star losses, the flips and the focus runs, in minutes since the first measure", () => {
  const charts = galleryQualityCharts([
    report([
      event("dither", 10),
      event("dither-settle", 12, { outcome: "complete" }),
      event("dither", 20),
      // PHD2's verdict: the settle of the dither at 20 expired at 24.
      event("dither-settle", 24, { outcome: "failed" }),
      event("settle-timeout", 24),
      event("star-lost", 40),
      event("pause", 50),
      event("resume", 55),
      // A pause that was never resumed has no end to draw.
      event("pause", 100),
      event("autofocus", 60, { temperatureC: 11.5 }),
      event("autofocus-result", 63, { succeeded: true }),
      event("meridian-flip", 80),
    ]),
  ]);
  assert.deepEqual(eventsOf(charts), [
    { type: "dither", minute: 10 },
    { type: "dither", minute: 20 },
    { type: "settle-timeout", minute: 20, endMinute: 24 },
    { type: "star-lost", minute: 40 },
    { type: "pause", minute: 50, endMinute: 55 },
    { type: "autofocus", minute: 60, temperatureC: 11.5 },
    { type: "meridian-flip", minute: 80 },
  ]);
  assert.equal(charts.sessionTelemetry[0].summary.settleTimeoutCount, 1);
  assert.deepEqual(chartErrors(charts), []);
  assert.doesNotMatch(JSON.stringify(charts), /2026-|T21:/);
});

test("past 300 events a night keeps all but its dithers, which are thinned in order", () => {
  const dithers = Array.from({ length: 500 }, (_, index) =>
    event("dither", index * 0.2),
  );
  const charts = galleryQualityCharts([
    report([
      ...dithers,
      event("pause", 30),
      event("resume", 33),
      event("meridian-flip", 60),
      event("star-lost", 70),
    ]),
  ]);
  const events = eventsOf(charts);
  assert.equal(events.length, 300);
  assert.equal(events.filter((entry) => entry.type === "dither").length, 297);
  assert.deepEqual(
    events.filter((entry) => entry.type !== "dither").map((e) => e.type),
    ["pause", "meridian-flip", "star-lost"],
  );
  assert.deepEqual(
    events.map((entry) => entry.minute),
    [...events.map((entry) => entry.minute)].sort((a, b) => a - b),
  );
  // The summary still counts every dither.
  assert.equal(charts.sessionTelemetry[0].summary.ditherCount, 500);
  assert.deepEqual(chartErrors(charts), []);
});

test("a report v3 with neither slices nor timeline events is read from its guidingTrace: the curve, the night's length and the markers", () => {
  const complete = guidingNightReport();
  const bare = { ...complete, timeline: { ...complete.timeline, events: [] } };
  assert.equal(bare.guidingSeries, undefined);
  const charts = galleryQualityCharts([bare]);
  const night = charts.sessionTelemetry[0];
  assert.ok(night.guideSeries.length > 60, "the trace is cut into slices");
  assert.ok(night.durationMinutes > 150, "the night is not 0 min long");
  assert.ok(
    night.guideSeries.every(
      (slice) => slice.toMinute > slice.fromMinute && slice.rmsTotalArcsec >= 0,
    ),
  );
  const markers = bare.guidingTrace.markers;
  const count = (type) =>
    eventsOf(charts).filter((e) => e.type === type).length;
  assert.equal(
    count("dither"),
    markers.filter((marker) => marker.type === "dither").length,
  );
  assert.equal(count("meridian-flip"), 1);
  assert.deepEqual(chartErrors(charts), []);
});

test("a report with no marker at all has an empty list of events, not a missing one", () => {
  const charts = galleryQualityCharts([report([])]);
  assert.deepEqual(eventsOf(charts), []);
  assert.deepEqual(chartErrors(charts), []);
});

// ——— the page ———

const { createElement } = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { registerJsx } = await import("../../../tests/helpers/jsx-render.mjs");
await registerJsx();
const { PublicCapturePage } =
  await import("portal/components/detail/PublicCapturePage.js");
const { guidingMarks } =
  await import("portal/components/quality/CaptureQuality.js");
const { messages } = await import("portal/i18n.js");

const pageOf = (events, locale = "fr") =>
  renderToStaticMarkup(
    createElement(PublicCapturePage, {
      capture: {
        id: "c",
        targets: [{ id: "ic1805", designation: "IC 1805", aliases: [] }],
        tag: null,
        tags: [],
        telescope: null,
        exposure: null,
        nightMonth: "2026-10",
        signature: "Camille",
        media: { image: "/api/v1/gallery/c/media", thumbnail: null },
        equipment: [],
        skyQuality: null,
        image: { width: 2922, height: 2917 },
        mainImage: {
          id: "main",
          title: null,
          description: null,
          arrivalRank: 1,
        },
        variants: [],
        nights: [],
        qualityCharts: galleryQualityCharts([report(events)]),
      },
      locale,
    }),
  );

test("the page draws the Journal's markers on the unchanged trace, with their legend, under the same switch", () => {
  const markup = pageOf([
    event("dither", 10),
    event("dither", 20),
    event("settle-timeout", 24),
    event("pause", 50),
    event("resume", 55),
    event("autofocus", 60, { temperatureC: 11 }),
    event("star-lost", 70),
    event("meridian-flip", 80),
  ]);
  assert.match(markup, /class="guiding-trace"/);
  assert.equal((markup.match(/guiding-mark-dither/g) ?? []).length, 2);
  for (const name of ["settle", "pause", "focus", "lost"])
    assert.match(markup, new RegExp(`guiding-mark-${name}`));
  for (const entry of [
    "dither",
    "stabilisation expirée",
    "étoile perdue",
    "pause",
    "mise au point",
    "Retournement au méridien",
  ])
    assert.ok(markup.includes(entry), entry);
  // Without any marker nothing is added.
  const plain = pageOf([]);
  assert.doesNotMatch(plain, /guiding-mark|has-marks/);
});

test("past 40 dithers the neighbours are grouped in one wider triangle each", () => {
  const points = [{ fromMinute: 0, toMinute: 100 }];
  const few = guidingMarks(
    points,
    Array.from({ length: 40 }, (_, index) => ({
      type: "dither",
      minute: index * 2.4,
    })),
  );
  assert.equal(few.dithers.length, 40);
  assert.ok(few.dithers.every((dither) => dither.count === 1));
  const many = guidingMarks(
    points,
    Array.from({ length: 88 }, (_, index) => ({
      type: "dither",
      minute: index * 1.13,
    })),
  );
  assert.ok(many.dithers.length <= 40);
  assert.equal(
    many.dithers.reduce((sum, dither) => sum + dither.count, 0),
    88,
  );
  assert.ok(many.dithers.some((dither) => dither.count > 1));
  // The catalogue's events carry no minute: nothing is drawn for them.
  assert.equal(guidingMarks([{ fromUtc: "2026-01-01T00:00:00Z" }], []), null);
});

test("the legend's new word is in the ten languages", () => {
  assert.equal(Object.keys(messages).length, 10);
  for (const [locale, catalogue] of Object.entries(messages)) {
    assert.ok(catalogue.guidingLegendSettleTimeout, locale);
    if (locale !== "en")
      assert.notEqual(
        catalogue.guidingLegendSettleTimeout,
        messages.en.guidingLegendSettleTimeout,
        locale,
      );
  }
});

test("in red mode Dec is dashed and RA solid, in the galleries' trace and in the Journal's", async () => {
  const css = await readFile(
    new URL("../../portal-app/styles/portal.css", import.meta.url),
    "utf8",
  );
  const rule = css.match(
    /html\[data-night-mode="on"\] \.guiding-trace-dec,[^{]*\{[^}]*\}/,
  )?.[0];
  assert.ok(rule, "the red-mode rule");
  for (const selector of [".guiding-trace-dec", ".session-guiding-line.is-dec"])
    assert.ok(rule.includes(selector), selector);
  assert.match(rule, /stroke-dasharray/);
  assert.doesNotMatch(rule, /is-ra/);
});
