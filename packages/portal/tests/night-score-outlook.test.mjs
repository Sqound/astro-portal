import assert from "node:assert/strict";
import test from "node:test";
import {
  forecastModelSeriesPrefix,
  nightModelOutlook,
  nightOutlookDefault,
  nightOutlookUsableScore,
  summarizeAstronomyForecast,
} from "../dist/astronomy-forecast.js";

// The models' outlook of the night (NIGHT-SCORE-01): on by
// default, that says the uncertainty both ways. The night below is built by
// hand after a report of 2026-11-10 on a coast of Japan (the place is not
// written): JMA 8-13 %, ECMWF 23-33 %, ICON 49-81 %, GFS 100 % of low cloud,
// under a sky the observer saw clear.

const start = Date.parse("2026-11-10T13:00:00Z");
const hours = 5;
const time = Array.from(
  { length: hours },
  (_, i) => (start + i * 3600_000) / 1000,
);
const series = (values) =>
  Array.from({ length: hours }, (_, i) => values[i % values.length]);
const hourly = (covers) => ({
  time,
  cloud_cover: series([50]),
  relative_humidity_2m: series([70]),
  wind_speed_10m: series([5]),
  ...Object.fromEntries(
    Object.entries(covers).map(([model, values]) => [
      `${forecastModelSeriesPrefix}${model}`,
      series(values),
    ]),
  ),
});
const night = { start, end: start + (hours - 1) * 3600_000 };
const reported = hourly({
  jma_seamless: [13, 10, 8],
  ecmwf_ifs025: [33, 28, 23],
  icon_seamless: [81, 60, 49],
  gfs_seamless: [100],
});

test("the outlook is on by default and the served score does not change", () => {
  assert.equal(nightOutlookDefault, true);
  const plain = summarizeAstronomyForecast({
    hourly: reported,
    night,
    outlook: false,
  });
  assert.equal("outlook" in plain, false);
  const on = summarizeAstronomyForecast({ hourly: reported, night });
  const { outlook, ...rest } = on;
  assert.deepEqual(rest, plain);
  assert.ok(outlook);
});

test("the judgement leaves the Moon out, the night's score keeps it", () => {
  const moon = {
    illumination: 100,
    series: [
      { time: new Date(start).toISOString(), altitude: 60 },
      { time: new Date(start + hours * 3600_000).toISOString(), altitude: 60 },
    ],
  };
  const dark = summarizeAstronomyForecast({ hourly: reported, night });
  const lit = summarizeAstronomyForecast({ hourly: reported, night, moon });
  assert.ok(lit.score < dark.score);
  assert.deepEqual(lit.outlook.low, dark.outlook.low);
  assert.deepEqual(lit.outlook.high, dark.outlook.high);
  assert.equal(lit.outlook.usable, dark.outlook.usable);
  assert.equal(lit.outlook.uncertain, dark.outlook.uncertain);
});

test("a split vote under a poor score says the night may be better", () => {
  const summary = summarizeAstronomyForecast({
    hourly: reported,
    night,
    outlook: true,
  });
  assert.ok(summary.score < nightOutlookUsableScore);
  assert.deepEqual(summary.outlook, {
    models: 4,
    usable: 1,
    low: { model: "gfs_seamless", score: 0 },
    high: { model: "jma_seamless", score: summary.outlook.high.score },
    uncertain: true,
    direction: "better",
  });
  assert.ok(summary.outlook.high.score >= nightOutlookUsableScore);
  // The one-way tag of today stays as it was: it only looks for clouds the
  // median does not see, and the median is cloudy here.
  assert.equal(summary.uncertain, false);
});

test("models that agree give no uncertainty, either way", () => {
  const clear = summarizeAstronomyForecast({
    hourly: hourly({
      jma_seamless: [2],
      ecmwf_ifs025: [4],
      icon_seamless: [6],
      gfs_seamless: [0],
    }),
    night,
    outlook: true,
  });
  assert.equal(clear.outlook.usable, 4);
  assert.equal(clear.outlook.uncertain, false);
  assert.equal(clear.outlook.direction, null);
  const covered = summarizeAstronomyForecast({
    hourly: hourly({
      jma_seamless: [90],
      ecmwf_ifs025: [80],
      icon_seamless: [100],
      gfs_seamless: [70],
    }),
    night,
    outlook: true,
  });
  assert.equal(covered.outlook.usable, 0);
  assert.equal(covered.outlook.uncertain, false);
});

test("a usable score some model doubts may be worse", () => {
  const summary = summarizeAstronomyForecast({
    hourly: hourly({
      jma_seamless: [3],
      ecmwf_ifs025: [5],
      icon_seamless: [70],
      gfs_seamless: [2],
    }),
    night,
    outlook: true,
  });
  assert.ok(summary.score >= nightOutlookUsableScore);
  assert.equal(summary.outlook.usable, 3);
  assert.equal(summary.outlook.direction, "worse");
  assert.equal(summary.outlook.low.model, "icon_seamless");
});

test("the outlook needs two models; without the models' series it is absent", () => {
  assert.equal(nightModelOutlook({ jma_seamless: 90 }, 90), null);
  assert.equal(nightModelOutlook({}, 50), null);
  assert.deepEqual(nightModelOutlook({ b: 70, a: 70, c: Number.NaN }, 70), {
    models: 2,
    usable: 2,
    low: { model: "a", score: 70 },
    high: { model: "b", score: 70 },
    uncertain: false,
    direction: null,
  });
  const single = summarizeAstronomyForecast({
    hourly: { time, cloud_cover: series([10]) },
    night,
    outlook: true,
  });
  assert.equal("outlook" in single, false);
});
