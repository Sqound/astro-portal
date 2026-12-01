// The contract of the limits measured on a mount (POSITIONS-LIMITES-RESTE-02):
// a zone, its tombstone, the read, the writes and their answer. Additive:
// nothing of an existing schema changes. Only angles of the axes, never a
// position of a place.
import { readFile } from "node:fs/promises";
import test from "node:test";
import { assertInvalid, assertValid } from "./schema-assert.mjs";

const schema = JSON.parse(
  await readFile(
    new URL("../schemas/api/mount-limits.schema.json", import.meta.url),
    "utf8",
  ),
);
const at = (pointer) => ({ ...schema, $ref: `#/$defs/${pointer}` });

const content = {
  setId: "set-1",
  geometry: "german",
  reason: "camera",
  source: "pad",
  measuredAt: "2026-11-20T21:00:00.000Z",
  stopPoint: { first: 100, second: 10 },
  margin: 3,
  approach: "firstUp",
  firstMin: 97,
  secondMin: 0,
  assemblyLabel: "AM5N + Lunette 80",
};
const zone = {
  ...content,
  id: "zone-1",
  mountId: "mount-1",
  updatedAt: "2026-11-21T08:00:00.000Z",
};

test("mount-limits.schema.json: a zone, two angles and a set-up, never a place", () => {
  assertValid(at("zone"), zone);
  assertValid(at("zone"), { ...zone, reason: "cable" });
  assertInvalid(at("zone"), { ...zone, latitude: 45 });
  assertInvalid(at("zone"), { ...zone, assembly: "l80|-" });
  assertInvalid(at("zone"), { ...zone, reason: "tripod" });
  assertInvalid(at("zone"), { ...zone, geometry: "fork" });
  const { updatedAt: _u, ...withoutTime } = zone;
  assertInvalid(at("zone"), withoutTime);
});

test("mount-limits.schema.json: the writes and their answer", () => {
  assertValid(at("zoneWrite"), {
    zone: content,
    updatedAt: "2026-11-21T08:00:00Z",
  });
  assertInvalid(at("zoneWrite"), { zone: content });
  assertInvalid(at("zoneWrite"), {
    zone: { ...content, id: "x" },
    updatedAt: "2026-11-21T08:00:00Z",
  });
  for (const outcome of ["applied", "superseded"])
    assertValid(at("writeResult"), { outcome, zone });
  assertValid(at("writeResult"), {
    outcome: "deleted",
    zone: { id: "zone-1", deleted: true, deletedAt: "2026-11-21T09:00:00Z" },
  });
  assertInvalid(at("writeResult"), { outcome: "merged", zone });
  assertValid(at("settingsWrite"), {
    settings: { speeds: { safe: 4, risk: 0.5 } },
    updatedAt: "2026-11-21T08:00:00Z",
  });
  assertInvalid(at("settingsWrite"), {
    settings: { speeds: { safe: 0, risk: 0.5 } },
    updatedAt: "2026-11-21T08:00:00Z",
  });
});

const set = {
  id: "set-1",
  mountId: "mount-1",
  assembly: "l80|-",
  name: "Au jardin",
  activatedAt: "2026-11-20T21:00:00.000Z",
  active: true,
  trials: [{ at: "2026-11-20T21:00:00.000Z", stopDistance: 0.7 }],
  updatedAt: "2026-11-21T08:00:00.000Z",
};

test("mount-limits.schema.json: a named set of a set-up, one active", () => {
  assertValid(at("set"), set);
  assertValid(at("set"), {
    ...set,
    name: null,
    activatedAt: null,
    active: false,
  });
  assertInvalid(at("set"), { ...set, assembly: "l80" });
  assertValid(at("setWrite"), {
    set: { assembly: "-|-", name: null, activatedAt: null, trials: [] },
    updatedAt: "2026-11-21T08:00:00Z",
  });
  assertInvalid(at("setWrite"), {
    set: { name: "Sans montage" },
    updatedAt: "2026-11-21T08:00:00Z",
  });
  assertValid(at("setResult"), { outcome: "superseded", set });
  assertValid(at("setResult"), {
    outcome: "deleted",
    set: { id: "set-1", deleted: true, deletedAt: "2026-11-21T09:00:00Z" },
  });
});

test("mount-limits.schema.json: the read, the tombstones beside the zones", () => {
  assertValid(at("read"), {
    mountId: "mount-1",
    sets: [set],
    zones: [zone],
    deleted: {
      sets: [],
      zones: [{ id: "zone-0", deletedAt: "2026-11-20T22:00:00Z" }],
    },
    settings: null,
  });
  assertValid(at("read"), {
    mountId: "mount-1",
    sets: [],
    zones: [],
    deleted: { sets: [], zones: [] },
    settings: {
      speeds: { safe: 4, risk: 0.5 },
      updatedAt: "2026-11-21T08:00:00Z",
    },
  });
  assertInvalid(at("read"), { mountId: "mount-1", zones: [] });
});
