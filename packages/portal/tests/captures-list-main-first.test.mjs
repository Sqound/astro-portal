// « Mon espace › Captures », « Plus récentes »: inside one session and one
// target, the main capture of the target comes first, then the others by
// date; the order between targets and sessions stays.
import assert from "node:assert/strict";
import test from "node:test";
import { filteredCaptures } from "portal/components/manage/captures-list.js";

const series = { filter: "L", exposureSeconds: 30, frames: 10 };
const capture = (id, createdAt, fields = {}) => ({
  id,
  createdAt,
  detail: { night: "2026-11-14" },
  sessionId: "night",
  targetIds: ["m57"],
  ...fields,
});

test("the main capture of a target first, then its others by date; other targets keep their place", () => {
  const captures = [
    capture("m57-main", "2026-11-14T21:00:00Z", { series, targetMain: true }),
    capture("m57-b", "2026-11-14T21:30:00Z", { series, targetMain: false }),
    capture("m57-c", "2026-11-14T21:40:00Z", { series, targetMain: false }),
    capture("m81", "2026-11-14T21:35:00Z", {
      series,
      targetMain: true,
      targetIds: ["m81"],
    }),
    capture("old", "2026-11-14T20:00:00Z", { targetIds: ["m31"] }),
  ];
  assert.deepEqual(
    filteredCaptures(captures).map((entry) => entry.id),
    ["m57-main", "m57-c", "m57-b", "m81", "old"],
  );
  assert.deepEqual(
    filteredCaptures(captures, { oldestFirst: true }).map((entry) => entry.id),
    ["old", "m57-main", "m57-b", "m57-c", "m81"],
  );
});
