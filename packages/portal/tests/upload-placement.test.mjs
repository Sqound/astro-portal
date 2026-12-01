// `placement` of POST /v1/uploads (and of its pre-check): `replace` forces the
// image of the capture of the same night and target to be replaced (the old
// bytes leave only when the new image is finalized), `add` forces a variant
// within `capture.variant_limit` (`capture_variant_limit_reached` beyond),
// an unknown value is `400 invalid_placement`, and absent changes nothing.
// On SQLite and PostgreSQL; every name and date is invented.
import assert from "node:assert/strict";
import { capturePathFor } from "../dist/uploads/capture-storage.js";
import { onBothBackends } from "./helpers/both-backends.mjs";
import { exists, refusal, withServices } from "./helpers/journal-space.mjs";
import {
  PHONE,
  SYNC,
  WEB,
  digest,
  image,
  profile,
} from "./helpers/metadata-space.mjs";

async function* once(buffer) {
  yield buffer;
}

const create = (uploads, space, bytes, extra, caller = SYNC) =>
  uploads.createUpload({
    tenantId: space.tenantId,
    userId: space.userId,
    caller,
    originalName: "M31_stack.jpg",
    sha256: digest(bytes),
    byteSize: bytes.length,
    ...extra,
  });

onBothBackends(
  "placement absent or null: the rule is unchanged (variant_limit 0 replaces, above 0 adds a variant)",
  async (driver) => {
    await withServices(
      driver,
      { capabilities: profile({ "capture.variant_limit": 0 }) },
      async ({ space, send }) => {
        const metadata = { sessionId: space.sessionId, targetId: "m31" };
        await send(image("absent-a", 150), metadata, PHONE);
        const second = await send(
          image("absent-b", 150),
          { ...metadata, placement: null },
          WEB,
        );
        assert.equal(second.body.replaced, true);
      },
    );
    await withServices(
      driver,
      { capabilities: profile({ "capture.variant_limit": 2 }) },
      async ({ space, send }) => {
        const metadata = { sessionId: space.sessionId, targetId: "m31" };
        await send(image("absent-c", 150), metadata, PHONE);
        const second = await send(image("absent-d", 150), metadata, WEB);
        assert.equal(second.body.replaced, false);
      },
    );
  },
);

onBothBackends(
  "placement replace forces the replacement whatever variant_limit, frees the old bytes, adds no variant",
  async (driver) => {
    await withServices(
      driver,
      { capabilities: profile({ "capture.variant_limit": 3 }) },
      async ({ owner, space, send }) => {
        const metadata = { sessionId: space.sessionId, targetId: "m31" };
        const first = await send(image("rep-a", 200), metadata, PHONE);
        const forced = await send(
          image("rep-b", 200),
          { ...metadata, placement: "replace" },
          SYNC,
        );
        assert.equal(forced.status, 201);
        assert.equal(forced.body.replaced, true);
        assert.equal(forced.body.capture.id, first.body.capture.id);
        assert.equal(forced.body.capture.sha256, digest(image("rep-b", 200)));
        assert.equal(
          await exists(
            capturePathFor(space.tenantId, digest(image("rep-a", 200))),
          ),
          false,
          "the replaced file is gone",
        );
        const detail = await owner.get({
          tenantId: space.tenantId,
          userId: space.userId,
          captureId: first.body.capture.id,
        });
        assert.equal(detail.variants.length, 1, "no variant was added");
      },
    );
  },
);

onBothBackends(
  "placement replace with an explicit captureId replaces the main image too",
  async (driver) => {
    await withServices(
      driver,
      { capabilities: profile({ "capture.variant_limit": 3 }) },
      async ({ space, send }) => {
        const first = await send(
          image("cid-a", 100),
          { sessionId: space.sessionId, targetId: "m31" },
          PHONE,
        );
        const forced = await send(
          image("cid-b", 100),
          { captureId: first.body.capture.id, placement: "replace" },
          SYNC,
        );
        assert.equal(forced.body.replaced, true);
        assert.equal(forced.body.capture.sha256, digest(image("cid-b", 100)));
      },
    );
  },
);

onBothBackends(
  "placement replace: the old image stays until the new one is finalized (an unfinished upload leaves it intact)",
  async (driver) => {
    await withServices(
      driver,
      { capabilities: profile({ "capture.variant_limit": 2 }) },
      async ({ uploads, owner, space, send }) => {
        const metadata = { sessionId: space.sessionId, targetId: "m31" };
        const first = await send(image("fin-a", 150), metadata, PHONE);
        const bytes = image("fin-b", 150);
        const created = await create(uploads, space, bytes, {
          ...metadata,
          placement: "replace",
        });
        assert.equal(created.status, 201);
        // Fully received but not finalized: nothing moved yet.
        await uploads.putUploadChunk({
          tenantId: space.tenantId,
          userId: space.userId,
          uploadId: created.body.uploadId,
          declaredOffset: 0,
          declaredContentLength: bytes.length,
          bodyChunks: once(bytes),
        });
        const before = await owner.get({
          tenantId: space.tenantId,
          userId: space.userId,
          captureId: first.body.capture.id,
        });
        assert.equal(before.sha256, digest(image("fin-a", 150)));
        assert.equal(before.replacedAt, null);
        assert.equal(
          await exists(
            capturePathFor(space.tenantId, digest(image("fin-a", 150))),
          ),
          true,
        );
        const done = await uploads.finalizeUpload({
          tenantId: space.tenantId,
          userId: space.userId,
          uploadId: created.body.uploadId,
          caller: SYNC,
        });
        assert.equal(done.body.replaced, true);
        assert.equal(done.body.capture.sha256, digest(bytes));
        assert.equal(
          await exists(
            capturePathFor(space.tenantId, digest(image("fin-a", 150))),
          ),
          false,
        );
      },
    );
  },
);

onBothBackends(
  "placement add forces a variant within the limit; past it, 409 capture_variant_limit_reached (also at limit 0, where the rule alone replaces)",
  async (driver) => {
    await withServices(
      driver,
      { capabilities: profile({ "capture.variant_limit": 1 }) },
      async ({ owner, space, send }) => {
        const metadata = { sessionId: space.sessionId, targetId: "m31" };
        const first = await send(image("add-a", 150), metadata, PHONE);
        const added = await send(
          image("add-b", 150),
          { ...metadata, placement: "add" },
          WEB,
        );
        assert.equal(added.body.replaced, false);
        assert.equal(added.body.capture.id, first.body.capture.id);
        const over = await refusal(
          send(image("add-c", 150), { ...metadata, placement: "add" }, WEB),
        );
        assert.equal(over.code, "capture_variant_limit_reached");
        assert.equal(over.status, 409);
        const detail = await owner.get({
          tenantId: space.tenantId,
          userId: space.userId,
          captureId: first.body.capture.id,
        });
        assert.equal(detail.variants.length, 2);
      },
    );
    await withServices(
      driver,
      { capabilities: profile({ "capture.variant_limit": 0 }) },
      async ({ space, send }) => {
        const metadata = { sessionId: space.sessionId, targetId: "m31" };
        await send(image("add-d", 150), metadata, PHONE);
        const refused = await refusal(
          send(image("add-e", 150), { ...metadata, placement: "add" }, WEB),
        );
        assert.equal(refused.code, "capture_variant_limit_reached");
        assert.equal(refused.status, 409);
      },
    );
  },
);

onBothBackends(
  "an unknown placement, or one with a progression image, is 400 invalid_placement (multipart, create and check)",
  async (driver) => {
    await withServices(driver, {}, async ({ uploads, space, send }) => {
      const metadata = { sessionId: space.sessionId, targetId: "m31" };
      const bytes = image("bad-a", 100);
      for (const placement of ["swap", "", 3, "REPLACE"]) {
        const viaForm = await refusal(send(bytes, { ...metadata, placement }));
        assert.equal(viaForm.status, 400, String(placement));
        assert.equal(viaForm.code, "invalid_placement");
        const viaCreate = await refusal(
          create(uploads, space, bytes, { ...metadata, placement }),
        );
        assert.equal(viaCreate.code, "invalid_placement");
        const viaCheck = await refusal(
          uploads.checkUpload({
            tenantId: space.tenantId,
            userId: space.userId,
            caller: SYNC,
            originalName: "M31.jpg",
            sha256: digest(bytes),
            byteSize: bytes.length,
            ...metadata,
            placement,
          }),
        );
        assert.equal(viaCheck.code, "invalid_placement");
      }
      const first = await send(image("bad-b", 100), metadata, PHONE);
      const progression = await refusal(
        send(
          image("bad-c", 100),
          {
            captureId: first.body.capture.id,
            role: "progression",
            placement: "replace",
          },
          SYNC,
        ),
      );
      assert.equal(progression.code, "invalid_placement");
    });
  },
);

onBothBackends(
  "the pre-check reads placement: add at the limit is refused with its numbers",
  async (driver) => {
    await withServices(
      driver,
      { capabilities: profile({ "capture.variant_limit": 0 }) },
      async ({ uploads, space, send }) => {
        const metadata = { sessionId: space.sessionId, targetId: "m31" };
        await send(image("chk-a", 100), metadata, PHONE);
        const bytes = image("chk-b", 100);
        const check = (placement) =>
          uploads.checkUpload({
            tenantId: space.tenantId,
            userId: space.userId,
            caller: SYNC,
            originalName: "M31.jpg",
            sha256: digest(bytes),
            byteSize: bytes.length,
            ...metadata,
            ...(placement ? { placement } : {}),
          });
        assert.equal((await check("replace")).result, "accepted");
        const refused = await check("add");
        assert.equal(refused.result, "refused");
        assert.equal(refused.code, "capture_variant_limit_reached");
      },
    );
  },
);
