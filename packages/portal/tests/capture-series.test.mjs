// CAPTURES-SERIES-1: one capture per session, target and series of poses
// (filter, exposure, gain, binning). Decisions of 14/11: the quota counts one
// capture per (session, target); a generated title « M45 · 429 × 30 s · 3 h 34 »;
// the main capture of a target is its longest series, the owner may choose
// another; « Séparer par série » / « Regrouper » for a capture sent before,
// never automatic. An upload without a series keeps the rule of before
// (Astro Sync 1.0.3, the phone's 1.0.5 and 1.0.7). Every name, date and
// place is invented.
import assert from "node:assert/strict";
import test from "node:test";
import { createNightService } from "../dist/api/night-resources.js";
import {
  captureForUpload,
  countedCaptures,
  separationPlan,
  seriesDuration,
  seriesFromImageName,
  seriesInput,
  seriesKey,
  seriesTitle,
  targetMainCaptureId,
} from "../dist/captures/capture-series.js";
import { proposalsOfSeries } from "../dist/api/upload-resources.js";
import { onBothBackends } from "./helpers/both-backends.mjs";
import { refusal, withServices } from "./helpers/journal-space.mjs";
import {
  SYNC,
  PHONE,
  digest,
  image,
  profile,
} from "./helpers/metadata-space.mjs";

const NBSP = " ";
const LONG = {
  filter: "IRCUT",
  exposureSeconds: 30,
  gain: 200,
  binning: 1,
  frames: 429,
  totalSeconds: 12870,
};
const SHORT = {
  filter: "IRCUT",
  exposureSeconds: 10,
  gain: 200,
  binning: 1,
  frames: 36,
  totalSeconds: 360,
};

test("the key of a series: filter (any case), exposure, gain, binning", () => {
  assert.equal(seriesKey(LONG), "IRCUT|30|200|1");
  assert.equal(
    seriesKey({ ...LONG, filter: "ircut", frames: 430 }),
    "IRCUT|30|200|1",
  );
  assert.notEqual(seriesKey(LONG), seriesKey(SHORT));
  assert.equal(seriesKey({ ...LONG, filter: null, gain: null }), "-|30|-|1");
  assert.equal(seriesKey(null), null);
});

test("a declared series is checked; a malformed one is refused", () => {
  assert.deepEqual(seriesInput({ filter: " Ha ", exposureSeconds: 300 }), {
    filter: "Ha",
    exposureSeconds: 300,
    gain: null,
    binning: 1,
    frames: null,
    totalSeconds: null,
  });
  for (const bad of [
    1,
    { exposureSeconds: 0 },
    { exposureSeconds: 30, gain: 1.5 },
    { exposureSeconds: 30, binning: 0 },
    { exposureSeconds: 30, colour: true },
  ])
    assert.throws(() => seriesInput(bad), /series/);
  assert.equal(seriesInput(undefined), null);
});

test("the generated title: « M45 · 429 × 30 s · 3 h 34 », the decimal of the language", () => {
  assert.equal(
    seriesTitle({ target: "M45", series: LONG, locale: "fr" }),
    `M45 · 429 × 30${NBSP}s · 3${NBSP}h${NBSP}34`,
  );
  assert.equal(
    seriesTitle({ target: "M45", series: SHORT, locale: "fr" }),
    `M45 · 36 × 10${NBSP}s · 6${NBSP}min`,
  );
  assert.equal(
    seriesTitle({
      target: "M42",
      series: { exposureSeconds: 0.5, frames: 100, totalSeconds: 50 },
      locale: "fr",
    }),
    `M42 · 100 × 0,5${NBSP}s · 50${NBSP}s`,
  );
  assert.equal(
    seriesTitle({
      target: "M42",
      series: { exposureSeconds: 0.5, frames: null, totalSeconds: null },
      locale: "en",
    }),
    `M42 · 0.5${NBSP}s`,
  );
  assert.equal(seriesDuration(7200), `2${NBSP}h`);
  assert.equal(seriesDuration(3900), `1${NBSP}h${NBSP}05`);
});

test("the series of an image Astro Sync named after its family", () => {
  assert.equal(
    seriesKey(seriesFromImageName("IRCUT_30s_g200_raw_strong.png")),
    "IRCUT|30|200|1",
  );
  assert.equal(
    seriesKey(seriesFromImageName("Ha_300s_g100_bin2_polished.png")),
    "HA|300|100|2",
  );
  // Astro Sync's names of the night: the target and the date first.
  assert.equal(
    seriesKey(
      seriesFromImageName("M45_2026-10-10_IRCUT_10s_g200_hoo_strong.png"),
    ),
    "IRCUT|10|200|1",
  );
  assert.equal(seriesFromImageName("M31_final.jpg"), null);
  assert.equal(seriesFromImageName("IMG_0042.HEIC"), null);
});

test("the main capture of a target: the owner's choice, else the longest series, else the oldest", () => {
  const short = { id: "a", createdAt: "2026-10-06T01:00:00Z", series: SHORT };
  const long = { id: "b", createdAt: "2026-10-06T02:00:00Z", series: LONG };
  assert.equal(targetMainCaptureId([short, long]), "b");
  assert.equal(
    targetMainCaptureId([{ ...short, targetMain: true }, long]),
    "a",
  );
  const before = { id: "c", createdAt: "2026-10-06T00:00:00Z", series: null };
  assert.equal(targetMainCaptureId([before]), "c");
  assert.equal(targetMainCaptureId([]), null);
});

test("the quota counts one capture per session and target", () => {
  assert.equal(
    countedCaptures([
      { id: "1", sessionId: "s", targetIds: ["m45"] },
      { id: "2", sessionId: "s", targetIds: ["m45"] },
      { id: "3", sessionId: "s", targetIds: ["m31"] },
      { id: "4", sessionId: null, targetIds: ["m45"] },
      { id: "5", sessionId: "s", targetIds: ["m45"], projectId: "p" },
    ]),
    4,
  );
});

test("the rule: the same series joins, a new series opens a capture, a capture of before takes the first series it matches", () => {
  const long = { id: "b", createdAt: "2", series: LONG };
  assert.deepEqual(captureForUpload({ captures: [long], series: LONG }), {
    captureId: "b",
    adopt: false,
  });
  assert.deepEqual(captureForUpload({ captures: [long], series: SHORT }), {
    captureId: null,
    adopt: false,
  });
  assert.deepEqual(captureForUpload({ captures: [long], series: null }), {
    captureId: "b",
    adopt: false,
  });
  // Sent before (no series): its main image names the 30 s family.
  const before = {
    id: "a",
    createdAt: "1",
    series: null,
    mainImageName: "IRCUT_30s_g200_raw_strong.png",
  };
  assert.equal(
    captureForUpload({ captures: [before], series: LONG }).adopt,
    true,
  );
  assert.equal(
    captureForUpload({
      captures: [
        { ...before, mainImageName: "M45_2026-10-10_IRCUT_30s_g200_raw.png" },
      ],
      series: LONG,
    }).adopt,
    true,
  );
  assert.equal(
    captureForUpload({ captures: [before], series: SHORT }).captureId,
    null,
  );
  // A phone's image says no series: the first series takes the capture.
  const phone = {
    id: "p",
    createdAt: "1",
    series: null,
    mainImageName: "IMG_1.jpg",
  };
  assert.deepEqual(captureForUpload({ captures: [phone], series: SHORT }), {
    captureId: "p",
    adopt: true,
  });
});

test("the separation plan keeps the main image's series and sends each other one away", () => {
  const images = [
    { id: "m", main: true, originalName: "IRCUT_30s_g200_raw_strong.png" },
    {
      id: "v1",
      main: false,
      originalName: "IRCUT_30s_g200_polished_strong.png",
    },
    { id: "v2", main: false, originalName: "IRCUT_10s_g200_raw_strong.png" },
    { id: "v3", main: false, originalName: "IRCUT_10s_g200_hoo_strong.png" },
    { id: "v4", main: false, originalName: "IMG_1.jpg" },
  ];
  const plan = separationPlan({ images });
  assert.equal(seriesKey(plan.keeps), "IRCUT|30|200|1");
  assert.deepEqual(
    plan.groups.map((group) => group.imageIds),
    [["v2", "v3"]],
  );
  assert.deepEqual(separationPlan({ images: images.slice(0, 2) }).groups, []);
});

test("the acquisition proposed for an image of a series keeps the lines of its series", () => {
  const proposals = {
    any: true,
    fields: {
      acquisition: [
        { filter: "IRCUT", frameCount: 429, exposureSeconds: 30, gain: 200 },
        { filter: "IRCUT", frameCount: 36, exposureSeconds: 10, gain: 200 },
      ],
    },
  };
  assert.deepEqual(
    proposalsOfSeries(proposals, SHORT).fields.acquisition.map(
      (line) => line.frameCount,
    ),
    [36],
  );
  assert.equal(proposalsOfSeries(proposals, null), proposals);
});

const named = (name) => ({ originalName: name });

onBothBackends(
  "two series of one night and one target make two captures; the same series joins its own",
  async (driver) => {
    await withServices(
      driver,
      { capabilities: profile({ "capture.variant_limit": 10 }) },
      async ({ owner, space, send }) => {
        const night = { sessionId: space.sessionId, targetId: "m31" };
        const long = await send(
          image("long-a", 120),
          { ...night, ...named("IRCUT_30s_g200_raw_strong.png"), series: LONG },
          SYNC,
        );
        assert.equal(long.status, 201);
        const short = await send(
          image("short-a", 120),
          {
            ...night,
            ...named("IRCUT_10s_g200_raw_strong.png"),
            series: SHORT,
          },
          SYNC,
        );
        assert.notEqual(short.body.capture.id, long.body.capture.id);
        const again = await send(
          image("long-b", 120),
          {
            ...night,
            ...named("IRCUT_30s_g200_polished_strong.png"),
            series: LONG,
          },
          SYNC,
        );
        assert.equal(again.body.capture.id, long.body.capture.id);
        const detail = await owner.get({
          tenantId: space.tenantId,
          userId: space.userId,
          captureId: long.body.capture.id,
          locale: "fr",
        });
        assert.deepEqual(detail.series, LONG);
        assert.equal(
          detail.generatedTitle.fr,
          `M31 · 429 × 30${NBSP}s · 3${NBSP}h${NBSP}34`,
        );
        assert.equal(detail.targetMain, true);
        assert.equal(detail.variants.length, 2);
        assert.deepEqual(
          detail.variants.map((variant) => variant.series),
          [LONG, LONG],
        );
        const other = await owner.get({
          tenantId: space.tenantId,
          userId: space.userId,
          captureId: short.body.capture.id,
        });
        assert.equal(other.targetMain, false);
        // The owner chooses the other one.
        const chosen = await owner.setTargetMain({
          tenantId: space.tenantId,
          userId: space.userId,
          captureId: short.body.capture.id,
        });
        assert.equal(chosen.targetMain, true);
        assert.equal(
          (
            await owner.get({
              tenantId: space.tenantId,
              userId: space.userId,
              captureId: long.body.capture.id,
            })
          ).targetMain,
          false,
        );
        // What Astro Sync reads: the main capture first.
        const online = await (
          await createNightService({ driver })
        ).online({ tenantId: space.tenantId, sessionId: space.sessionId });
        const target = online.targets.find((entry) => entry.targetId === "m31");
        assert.deepEqual(
          target.captures.map((capture) => [capture.id, capture.targetMain]),
          [
            [short.body.capture.id, true],
            [long.body.capture.id, false],
          ],
        );
        assert.deepEqual(target.captures[1].series, LONG);
      },
    );
  },
);

onBothBackends(
  "an upload without a series keeps the rule of before: one capture per session and target",
  async (driver) => {
    await withServices(
      driver,
      { capabilities: profile({ "capture.variant_limit": 10 }) },
      async ({ owner, space, send }) => {
        const night = { sessionId: space.sessionId, targetId: "m31" };
        const first = await send(
          image("old-a", 100),
          { ...night, ...named("IRCUT_30s_g200_raw_strong.png") },
          SYNC,
        );
        const second = await send(
          image("old-b", 100),
          { ...night, ...named("IRCUT_10s_g200_raw_strong.png") },
          SYNC,
        );
        assert.equal(second.body.capture.id, first.body.capture.id);
        const detail = await owner.get({
          tenantId: space.tenantId,
          userId: space.userId,
          captureId: first.body.capture.id,
        });
        assert.equal(detail.series, undefined);
        assert.equal(detail.targetMain, undefined);
        // Two series named by its images: « Séparer par série » is offered.
        assert.equal(detail.seriesCount, 2);
      },
    );
  },
);

onBothBackends(
  "the quota counts one capture per session and target: a second series costs nothing, another target does",
  async (driver) => {
    await withServices(
      driver,
      {
        capabilities: profile({
          "capture.count_limit": 1,
          "capture.variant_limit": 10,
        }),
      },
      async ({ owner, space, send }) => {
        const night = { sessionId: space.sessionId, targetId: "m31" };
        await send(image("q-long", 100), { ...night, series: LONG }, SYNC);
        const short = await send(
          image("q-short", 100),
          { ...night, series: SHORT },
          SYNC,
        );
        assert.equal(short.status, 201);
        assert.equal(short.body.storage.captureCount, 1);
        const refused = await refusal(
          send(
            image("q-other", 100),
            { sessionId: space.sessionId, targetId: "ic1396", series: LONG },
            SYNC,
          ),
        );
        assert.equal(refused.code, "capture_limit_reached");
        const listed = await owner.list({
          tenantId: space.tenantId,
          userId: space.userId,
        });
        assert.equal(listed.storage.captureCount, 1);
      },
    );
  },
);

onBothBackends(
  "a capture sent before takes the series of its images; another series opens its own",
  async (driver) => {
    await withServices(
      driver,
      { capabilities: profile({ "capture.variant_limit": 10 }) },
      async ({ owner, space, send }) => {
        const night = { sessionId: space.sessionId, targetId: "m31" };
        const before = await send(
          image("b-30", 100),
          { ...night, ...named("IRCUT_30s_g200_raw_strong.png") },
          SYNC,
        );
        const same = await send(
          image("b-30-new", 100),
          {
            ...night,
            ...named("IRCUT_30s_g200_polished_strong.png"),
            series: LONG,
          },
          SYNC,
        );
        assert.equal(same.body.capture.id, before.body.capture.id);
        assert.deepEqual(same.body.capture.series, undefined);
        const detail = await owner.get({
          tenantId: space.tenantId,
          userId: space.userId,
          captureId: before.body.capture.id,
        });
        assert.deepEqual(detail.series, LONG);
        const other = await send(
          image("b-10-new", 100),
          {
            ...night,
            ...named("IRCUT_10s_g200_raw_strong.png"),
            series: SHORT,
          },
          SYNC,
        );
        assert.notEqual(other.body.capture.id, before.body.capture.id);
        // A phone's image of the night joins the main capture.
        const phone = await send(image("b-phone", 100), night, PHONE);
        assert.equal(phone.body.capture.id, before.body.capture.id);
      },
    );
  },
);

onBothBackends(
  "« Séparer par série » shares out a capture of before; « Regrouper » undoes it; nothing is lost",
  async (driver) => {
    await withServices(
      driver,
      { capabilities: profile({ "capture.variant_limit": 10 }) },
      async ({ owner, space, send }) => {
        const night = { sessionId: space.sessionId, targetId: "m31" };
        const names = [
          "IRCUT_10s_g200_raw_strong.png",
          "IRCUT_10s_g200_polished_strong.png",
          "IRCUT_30s_g200_polished_strong.png",
          "IRCUT_30s_g200_raw_strong.png",
        ];
        let captureId = null;
        for (const name of names) {
          const sent = await send(
            image(`s-${name}`, 100),
            { ...night, ...named(name) },
            SYNC,
          );
          captureId = sent.body.capture.id;
        }
        const ids = { tenantId: space.tenantId, userId: space.userId };
        await owner
          .update({
            ...ids,
            captureId,
            visibility: "public",
          })
          .catch(() => null);
        const before = await owner.get({ ...ids, captureId });
        assert.equal(before.variants.length, 4);
        assert.equal(before.seriesCount, 2);
        const visibility = before.visibility;

        const split = await owner.separateBySeries({ ...ids, captureId });
        assert.equal(split.changed, true);
        assert.equal(split.captureIds.length, 2);
        const kept = await owner.get({ ...ids, captureId });
        assert.equal(kept.seriesCount, undefined);
        assert.equal(kept.separated, true);
        assert.equal(kept.series.exposureSeconds, 30);
        assert.equal(kept.visibility, visibility);
        assert.deepEqual(
          kept.variants.map((variant) => variant.originalName).sort(),
          names.slice(2).sort(),
        );
        const away = await owner.get({
          ...ids,
          captureId: split.captureIds[1],
        });
        assert.equal(away.sessionId, space.sessionId);
        assert.deepEqual(away.targetIds, ["m31"]);
        assert.equal(away.visibility, "private");
        assert.equal(away.splitFromId, captureId);
        assert.equal(away.series.exposureSeconds, 10);
        assert.deepEqual(
          away.variants.map((variant) => variant.originalName).sort(),
          names.slice(0, 2).sort(),
        );
        assert.equal(away.variants.filter((variant) => variant.main).length, 1);
        // The quota does not move.
        assert.equal((await owner.list(ids)).storage.captureCount, 1);
        // Idempotent.
        assert.equal(
          (await owner.separateBySeries({ ...ids, captureId })).changed,
          false,
        );

        const back = await owner.regroupSeries({ ...ids, captureId });
        assert.equal(back.changed, true);
        assert.deepEqual(back.captureIds, [captureId, split.captureIds[1]]);
        const whole = await owner.get({ ...ids, captureId });
        assert.equal(whole.variants.length, 4);
        assert.equal(whole.seriesCount, 2);
        assert.equal(whole.series, undefined);
        assert.equal(
          (await refusal(owner.get({ ...ids, captureId: split.captureIds[1] })))
            .code,
          "capture_not_found",
        );
        assert.equal(
          (await owner.regroupSeries({ ...ids, captureId })).changed,
          false,
        );
      },
    );
  },
);

onBothBackends(
  "a series is refused on an upload with a role, and when malformed",
  async (driver) => {
    await withServices(driver, {}, async ({ space, send }) => {
      const bad = await refusal(
        send(
          image("bad", 100),
          {
            sessionId: space.sessionId,
            targetId: "m31",
            series: { exposureSeconds: -1 },
          },
          SYNC,
        ),
      );
      assert.equal(bad.code, "invalid_request");
      const first = await send(
        image("role-a", 100),
        { sessionId: space.sessionId, targetId: "m31" },
        SYNC,
      );
      const withRole = await refusal(
        send(
          image("role-b", 100),
          {
            captureId: first.body.capture.id,
            role: "progression",
            series: LONG,
          },
          SYNC,
        ),
      );
      assert.equal(withRole.code, "invalid_request");
      assert.ok(digest);
    });
  },
);

onBothBackends(
  "« Séparer », « Regrouper », « Séparer » again: the capture keeps the same series when its main image names none",
  async (driver) => {
    await withServices(
      driver,
      { capabilities: profile({ "capture.variant_limit": 10 }) },
      async ({ owner, space, send }) => {
        const night = { sessionId: space.sessionId, targetId: "m31" };
        // The main image, sent from a phone: no series in its name; the
        // capture takes the series sent with the first image of Astro Sync.
        const main = await send(image("r-main", 100), night, PHONE);
        const captureId = main.body.capture.id;
        for (const name of [
          "IRCUT_30s_g200_raw_strong.png",
          "IRCUT_10s_g200_raw_strong.png",
        ])
          await send(
            image(`r-${name}`, 100),
            {
              ...night,
              captureId,
              ...named(name),
              ...(name.includes("30s") ? { series: LONG } : {}),
            },
            SYNC,
          );
        const ids = { tenantId: space.tenantId, userId: space.userId };
        const kept = async () =>
          (await owner.get({ ...ids, captureId })).series?.exposureSeconds;
        const first = await owner.separateBySeries({ ...ids, captureId });
        assert.equal(first.changed, true);
        const once = await kept();
        assert.ok(once, "the capture keeps a series");
        await owner.regroupSeries({ ...ids, captureId });
        const again = await owner.separateBySeries({ ...ids, captureId });
        assert.equal(again.changed, true);
        assert.equal(await kept(), once);
      },
    );
  },
);
