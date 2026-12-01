// The web planner and the measured limits: the zones it judges a plan with
// are those of the active set of the plan's set-up and of the mount alone.
// Carried, they stand for the zenith and the cable sector. Not received, the
// two values stay. The `planner-point-constraint` fixture holds more cases.
import assert from "node:assert/strict";
import test from "node:test";
import {
  mountSafetyReason,
  normaliseMountSafety,
  zenithLimitAltitude,
} from "../src/constraints.js";
import { targetNightPath } from "../src/target-path.js";
import {
  activeMeasuredZones,
  measuredLimitsReplace,
  withMeasuredZones,
} from "../src/measured-limits.js";

const read = {
  sets: [
    { id: "s-l80", assembly: "l80|-", active: true },
    { id: "s-l80-old", assembly: "l80|-", active: false },
    { id: "s-alone", assembly: "-|-", active: true },
    { id: "s-l102", assembly: "l102|-", active: true },
  ],
  zones: [
    {
      id: "a",
      setId: "s-l80",
      geometry: "altAz",
      firstMin: -95,
      firstMax: -85,
    },
    { id: "b", setId: "s-l80-old", geometry: "altAz", firstMin: 0 },
    { id: "c", setId: "s-alone", geometry: "altAz", firstMin: 170 },
    {
      id: "d",
      setId: "s-l102",
      geometry: "altAz",
      firstMin: -10,
      firstMax: 10,
    },
  ],
};

test("the zones of the active set of the plan's set-up and of the mount alone", () => {
  assert.deepEqual(
    activeMeasuredZones(read, { telescopeId: "l80", cameraId: "none" }).map(
      (zone) => zone.id,
    ),
    ["a", "c"],
  );
  assert.deepEqual(
    activeMeasuredZones(read, { telescopeId: null }).map((zone) => zone.id),
    ["c"],
  );
  assert.deepEqual(activeMeasuredZones(null, {}), []);
});

test("C1: carried zones replace the zenith and the cables, not received they stay", () => {
  const caps = {
    enabled: true,
    zenithAvoidanceDegrees: 20,
    azimuthStart: 260,
    azimuthEnd: 280,
  };
  const zones = activeMeasuredZones(read, { telescopeId: "l80" });
  const carried = withMeasuredZones(caps, { zones, latitude: "45.00000" });
  assert.equal(
    mountSafetyReason(carried, { altitude: 30, azimuth: 270 }),
    "limitZone",
  );
  assert.equal(
    mountSafetyReason(carried, { altitude: 80, azimuth: 120 }),
    null,
  );
  assert.equal(zenithLimitAltitude(carried), null);
  // Not received (offline): nothing carried, the two values stay.
  const pending = withMeasuredZones(caps, { zones: [], latitude: "45" });
  assert.equal(pending, caps);
  assert.equal(
    mountSafetyReason(pending, { altitude: 30, azimuth: 270 }),
    "cables",
  );
  assert.equal(zenithLimitAltitude(pending), 70);
  // C1 off: the zones are carried but the two values hold.
  const off = withMeasuredZones(
    { ...caps, measuredLimitsReplace: false },
    { zones, latitude: 45 },
  );
  assert.equal(
    mountSafetyReason(off, { altitude: 30, azimuth: 270 }),
    "cables",
  );
  assert.equal(measuredLimitsReplace({}, { zonesHeld: true }), true);
});

test("a path judged with carried zones is cut by them, not by the zenith", () => {
  const series = Array.from({ length: 13 }, (_, index) => ({
    time: new Date(Date.UTC(2026, 8, 16, 20) + index * 1800000).toISOString(),
    altitude: 80,
    azimuth: 120,
  }));
  const path = targetNightPath({
    series,
    mountSafety: withMeasuredZones(
      normaliseMountSafety({ enabled: true, zenithAvoidanceDegrees: 20 }),
      {
        zones: [{ geometry: "altAz", firstMin: 100, firstMax: 140 }],
        latitude: 45,
      },
    ),
  });
  assert.equal(path.bestWindow, null);
  assert.equal(path.noWindowReason, "limitZone");
});
