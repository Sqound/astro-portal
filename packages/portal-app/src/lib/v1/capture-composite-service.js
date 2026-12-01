import { existsSync } from "node:fs";
import { join } from "node:path";
import { createCaptureCompositeService } from "portal/captures/capture-composite.js";
import { createCaptureRepository } from "portal/persistence/capture-repository.js";
import { databaseDriver } from "portal/persistence/database.js";
import { requireOwnerCaptureService } from "./owner-capture-service.js";
import { requireUploadResourceService } from "./upload-resource-service.js";

// « Composer une planche » (`POST /v1/manage/captures/composite`): the
// owner's captures read the shared copies, the upload service keeps a
// composite as a capture. The time limit of one composite is
// `ASTRO_PORTAL_COMPOSITE_TIME_LIMIT_SECONDS` (60 by default).
let shared = null;

/**
 * The faces of the captions: the server's image has no fonts of its own
 * (a distroless base), so the Noto Sans the sky view already ships under
 * `public/` is handed to the text renderer for the Latin, Greek and
 * Cyrillic scripts, and the Japanese face of Noto Sans CJK the image cuts
 * for the composites (`/app/fonts`, the Dockerfile's stage `cjk-font`) for
 * the captions in Japanese and Chinese. A face that is not there (a
 * developer's computer) leaves the system's fonts to answer.
 */
function compositeFonts(root = process.cwd()) {
  const face = (...path) => {
    const file = join(root, ...path);
    return existsSync(file) ? file : undefined;
  };
  const stellarium = ["public", "vendor", "stellarium", "fonts"];
  const cjk = face("fonts", "NotoSansCJKjp-Composite.otf");
  return {
    regular: face(...stellarium, "NotoSans-Regular.ttf"),
    bold: face(...stellarium, "NotoSans-Bold.ttf"),
    // One face for ja, zh-Hans and zh-Hant (`compositeFace` falls back to it).
    ...(cjk ? { cjk: { ja: { file: cjk, family: "Noto Sans CJK JP" } } } : {}),
  };
}

const timeLimitMs = () => {
  const seconds = Number(process.env.ASTRO_PORTAL_COMPOSITE_TIME_LIMIT_SECONDS);
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : undefined;
};

export async function requireCaptureCompositeService() {
  if (!shared) {
    const driver = databaseDriver();
    const [owner, uploads, captures] = await Promise.all([
      requireOwnerCaptureService(),
      requireUploadResourceService(),
      createCaptureRepository({ driver, dialect: driver.dialect }),
    ]);
    shared = createCaptureCompositeService({
      owner,
      uploads,
      fonts: compositeFonts(),
      // The verdict a kept composite inherits from its captures.
      recordAutomaticCheck: (tenantId, captureId, verdict) =>
        captures.recordAutomaticCheck(tenantId, captureId, verdict),
      ...(timeLimitMs() === undefined ? {} : { timeLimitMs: timeLimitMs() }),
    });
  }
  return shared;
}
