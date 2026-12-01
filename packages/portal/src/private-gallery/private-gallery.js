import { mainCaptureFirst } from "../captures/capture-series.js";
import {
  captureMetadata,
  readMetadataInputs,
} from "../captures/capture-metadata-reading.js";
import { createHash } from "node:crypto";
import { captureDetail } from "../captures/capture-detail.js";
import { readCaptureContext } from "../captures/capture-context.js";
import {
  PUBLIC_GALLERY_TAGS,
  nightMonth,
  nightMonthsOf,
  publicEquipment,
  publicGalleryTag,
  publicTarget,
} from "../captures/public-capture-view.js";
import { sharedCopySize } from "../captures/shared-image-size.js";
import { turnedSize } from "../captures/public-capture-view.js";
import { compareCaptureTags } from "../captures/capture-tags.js";
import { arrivalRanks } from "../captures/capture-variants.js";
import {
  generatedTexts,
  generatedTextsOfRow,
} from "../captures/image-texts.js";
import { publicSkySolution } from "../captures/sky-solution.js";
import { galleryQualityOf } from "../captures/gallery-quality.js";
import { galleryNightStatisticsOf } from "../captures/gallery-nights.js";
import {
  galleryProgressionOf,
  galleryProgressionStep,
} from "../captures/gallery-progression.js";
import { createCaptureRepository } from "../persistence/capture-repository.js";
import { createSkySolutionRepository } from "../persistence/sky-solution-repository.js";
import {
  GALLERY_CORE_MODES,
  createGalleryRepository,
} from "../persistence/gallery-repository.js";
import { PortalRepositoryError } from "../persistence/portal-repository-error.js";
import { OFFERED_CORE_MODES } from "./offered-modes.js";
import {
  PORTAL_MODES,
  PORTAL_NAME_MAX,
  PUBLIC_NAME_MAX,
  createPortalRepository,
} from "../persistence/portal-repository.js";
import { captureStore } from "../uploads/capture-store.js";
import { ensureSharedCopy } from "../uploads/derived-images.js";
import { captureSessionLiveSql } from "../persistence/capture-session-visibility.js";

/**
 * The private galleries of a space (« Galerie privée » on screen, `portal`
 * in the names of the code, the columns and the routes): its owner's
 * settings of its default gallery (`GET`/`PATCH /api/v1/manage/portal`),
 * the owner's functions over all of them (`listGalleries` and the others,
 * no route yet), and what a viewer of a gallery's random address may see
 * (the pages `/{locale}/p/{token}`, `GET /api/v1/portals/{token}` and its
 * media). Each gallery has its own address, mode and content
 * (`gallery-repository.js`); the default one (« Toutes mes captures ») is
 * the gallery of before, at the same address.
 *
 * **One gate** decides who passes, for the pages, the JSON and the media
 * alike — `resolveGalleryAccess` (and its pure core `galleryGate`), the
 * function « Signaler » calls:
 *
 * - the owner, signed in, in every mode;
 * - `link` (« Accessible à tous par son adresse »): anyone;
 * - `open` (« Ouverte sur ma page »): anyone, and the gallery then shows
 *   only those of its captures the public gallery shows, to everyone;
 * - `none` (« Partagée avec personne », the mode at creation), a gallery
 *   beyond its space's limit, an unknown or replaced address → `not_found`
 *   (gate 3), one answer whichever it is.
 *
 * A private server has one person, its owner: the gallery is for the owner,
 * and for anyone holding its address in `link`. A composition that opens
 * spaces may add a mode of its own through `extraMode` (a function that
 * answers the composition's seam, or `null`): see `createPrivateGalleryService`.
 *
 * A gallery shows every uploaded capture of the space (`all`) or those its
 * owner chose (`selection`), private and public, **never one the team
 * refused**, each with its generic tags and the owner's
 * own tags (the public gallery never shows the latter), never the place, and
 * serves **no original**: a capture's thumbnail and its shared copy, the files
 * without metadata (the copy written at the first need, through
 * `ensureSharedCopy`).
 *
 * An administrator of the service who is not the owner and opens a private
 * capture of a gallery in `link` mode (its page or its media) leaves one row
 * in `admin_access_log` (reason `gallery_link`), at most one per
 * administrator, capture and day. No screen reads it.
 *
 * Framework-free: a route adapter gives the viewer (`{ tenantId, userId,
 * email, administrator }` of the web session, or `null`) and turns a
 * `PrivateGalleryError` into the v1 error envelope.
 */
export class PrivateGalleryError extends Error {
  constructor(code, message, status = 400, details = {}) {
    super(message);
    this.name = "PrivateGalleryError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

/** The reason key of the administrator's look through a gallery's address. */
export const GALLERY_LINK_ACCESS_REASON = "gallery_link";

/** The availability of a mode the owner may be offered. */
export const MODE_AVAILABLE = "available";

/**
 * The gate, pure: `space` as `spaceByPortalToken` returns it (or `null`) and
 * the `viewer`. Answers `{ outcome }`: `open` (with `role` — `owner` or
 * `visitor` — and whether the viewer may report) or `not_found`. A mode that
 * is not the core's is the composition's to decide (`resolveGalleryAccess`);
 * here it is served as `none`.
 */
export function galleryGate({ space, viewer = null }) {
  if (!space) return { outcome: "not_found" };
  if (viewer?.tenantId && viewer.tenantId === space.tenantId)
    return { outcome: "open", role: "owner", canReport: false };
  // `open` (« Ouverte sur ma page »): anyone, its public captures only.
  if (space.mode === "link" || space.mode === "open")
    return { outcome: "open", role: "visitor", canReport: true };
  return { outcome: "not_found" };
}

/** Trimmed, `null` when empty: the only change made to a typed name. */
function typedName(value, max, field) {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string")
    throw new PrivateGalleryError(
      "invalid_request",
      `${field} is a string.`,
      400,
      { field },
    );
  const trimmed = value.trim();
  if (!trimmed) return null;
  if ([...trimmed].length > max)
    throw new PrivateGalleryError(
      "invalid_request",
      `${field} holds ${max} characters at most.`,
      400,
      { field },
    );
  return trimmed;
}

const dayOf = (iso) => String(iso).slice(0, 10);

export async function createPrivateGalleryService({
  driver,
  dialect = driver?.dialect,
  now = () => new Date().toISOString(),
  sharedCopy = ensureSharedCopy,
  // What a composition that opens spaces adds to the gallery's gate: a
  // function (read at each call, so that a composition's settings can turn
  // it off) answering `null` or `{ mode, offered({ tenantId, userId }),
  // require({ tenantId, userId }), gate({ space, viewer }),
  // firstVisit({ tenantId, viewer, galleryId, isDefault }), galleryLimit?({ tenantId, userId }),
  // galleryRemoved?(transaction, { tenantId, galleryId }) }` — the name of
  // one more mode of the gallery, whether it is offered to a space
  // (`available`, `locked` or `null`), the refusal of a space it is not
  // offered to (it throws a `PrivateGalleryError`), the gate of a gallery in
  // that mode (`null`: not found; `space` names the gallery, `galleryId`
  // and `isDefault`), the first visit of a person it admitted (`{ opened,
  // spaceCreated }`), how many galleries a space serves (absent: no limit),
  // and what it deletes with a gallery. Absent: a private server's modes,
  // `none`, `link` and `open`, and no limit.
  extraMode = () => null,
  // Where the files are (`uploads/capture-store.js`).
  captureStore: givenCaptureStore = null,
  // The words a name may not hold, when a service has a team that keeps a
  // dictionary of them: `({ names }) => { field, word } | null` with `names`
  // the `{ publicName?, portalName? }` being saved, the refusal naming the
  // first field and the word. Absent: no name is refused for its words.
  nameRefusal = null,
} = {}) {
  if (!driver) throw new Error("The private gallery needs a database.");
  const db = driver;
  const files = () => givenCaptureStore || captureStore();
  const exists = async (tenantId, sha256, file) =>
    Boolean(
      await files()
        .stat({ tenantId, sha256, file })
        .catch(() => null),
    );
  const portals = await createPortalRepository({ driver, dialect });
  const galleries = await createGalleryRepository({ driver, dialect, now });
  const store = await createCaptureRepository({ driver, dialect });
  const skies = await createSkySolutionRepository({ driver });
  /** The composition's seam when it is on, else `null`. */
  const seam = () => extraMode() ?? null;

  /** The modes the tab offers: each `available` or `locked`, or absent. */
  async function offeredModes(tenantId, userId) {
    const modes = { none: MODE_AVAILABLE, link: MODE_AVAILABLE };
    const more = seam();
    if (more) {
      const offered = await more.offered({ tenantId, userId });
      if (offered) modes[more.mode] = offered;
    }
    return modes;
  }

  const addressOf = (origin, token) =>
    `${String(origin || "").replace(/\/+$/, "")}/p/${token}`;

  async function settings({ tenantId, userId, origin }) {
    const portal = await portals.getPortal(tenantId);
    if (!portal)
      throw new PrivateGalleryError("space_not_found", "Space not found.", 404);
    return {
      address: addressOf(origin, portal.token),
      mode: portal.mode,
      publicName: portal.publicName,
      portalName: portal.portalName,
      modes: await offeredModes(tenantId, userId),
    };
  }

  /**
   * What a gallery adds to the rule of every gallery, as SQL on `captures`
   * and its parameters: a selection shows its items only; a gallery `open`
   * (« Ouverte sur ma page ») shows only those of its captures the public
   * gallery shows — public, not taken out after reports, of a space that is
   * not closed (`public-gallery-repository.js`), the rest of that rule being
   * the rule of every gallery — to everyone, its owner included. A capture
   * that becomes private leaves the gallery `open` and stays in its
   * selection. `gallery` absent: the default gallery's rule, every capture.
   */
  const galleryRule = (gallery) => {
    const parts = [];
    const params = [];
    if (gallery?.content === "selection") {
      parts.push(
        "AND id IN (SELECT capture_id FROM gallery_items WHERE gallery_id = ? AND tenant_id = captures.tenant_id)",
      );
      params.push(gallery.id);
    }
    if (gallery?.mode === "open")
      parts.push(`AND visibility = 'public' AND removed_from_gallery_at IS NULL
           AND NOT EXISTS (
             SELECT 1 FROM memberships m JOIN users u ON u.id = m.user_id
             WHERE m.tenant_id = captures.tenant_id AND m.role = 'owner'
               AND u.disabled_at IS NOT NULL
           )`);
    return { sql: parts.join("\n           "), params };
  };

  /**
   * The rows of the gallery: uploaded, never refused by the team, never
   * archived (an archived capture is the owner's alone, in
   * « Mes captures »), and what the gallery's content and mode keep.
   */
  const shownCaptures = async (tenantId, gallery = null) => {
    const rule = galleryRule(gallery);
    return (
      await db.query(
        `SELECT * FROM captures
         WHERE tenant_id = ? AND status = 'uploaded' AND stage = 'finalized'
           AND archived_at IS NULL
           AND (admin_check IS NULL OR admin_check <> 'refused')
           AND ${captureSessionLiveSql()}
           ${rule.sql}
         ORDER BY created_at DESC, id DESC`,
        [tenantId, ...rule.params],
      )
    ).rows;
  };

  /** How many captures a gallery's list shows (`shownCaptures`). */
  const shownCount = async (tenantId, gallery) => {
    const rule = galleryRule(gallery);
    const row = (
      await db.query(
        `SELECT COUNT(*) AS total FROM captures
         WHERE tenant_id = ? AND status = 'uploaded' AND stage = 'finalized'
           AND archived_at IS NULL
           AND (admin_check IS NULL OR admin_check <> 'refused')
           AND ${captureSessionLiveSql()}
           ${rule.sql}`,
        [tenantId, ...rule.params],
      )
    ).rows[0];
    return Number(row?.total || 0);
  };

  /**
   * One capture the gallery shows. The owner opens it by its address even
   * while it is a draft (he sees there all that he made of it, before he
   * finalizes it); a draft stays out of the gallery's list and is never shown
   * to a visitor. A capture the gallery's content or mode leaves out is not
   * shown to anyone through this gallery.
   */
  const shownCapture = async (
    tenantId,
    captureId,
    { owner = false, gallery = null } = {},
  ) => {
    const rule = galleryRule(gallery);
    return (
      (
        await db.query(
          `SELECT * FROM captures
         WHERE id = ? AND tenant_id = ? AND status = 'uploaded'
           ${owner ? "" : "AND stage = 'finalized'"} AND archived_at IS NULL
           AND (admin_check IS NULL OR admin_check <> 'refused')
           AND ${captureSessionLiveSql()}
           ${rule.sql}`,
          [String(captureId ?? ""), tenantId, ...rule.params],
        )
      ).rows[0] || null
    );
  };

  /**
   * The variants of a shown capture the gallery shows after its main image.
   * A visitor reads the rule of the public gallery (`capture-variants.js`,
   * `shownToVisitors`): those its owner made public, of a public capture —
   * newest first. The owner reads all of them, public or not (the
   * private ones carry `private: true`, for the badge « privée »), whatever
   * the state of the capture, a draft included.
   */
  const shownVariants = async (tenantId, captureId, { owner = false } = {}) =>
    (await namedImages(tenantId, captureId))
      .filter(
        (image) => !image.main && (image.shown || (owner && !image.archived)),
      )
      .map((image) => ({ ...image, private: !image.shown }));

  /**
   * Every image of a capture with its owner's title and description and its
   * rank of arrival (counted among every image), the main one first, then
   * the newest; `shown` says whether the gallery shows a variant (public,
   * of a public capture).
   */
  const namedImages = async (tenantId, captureId) => {
    const images = (
      await db.query(
        `SELECT v.id, v.sha256, v.original_name, v.is_main, v.is_public,
                v.width, v.height, v.title, v.description, v.generated_title_json,
                v.generated_description_json, v.created_at, c.visibility,
                v.archived_at
         FROM capture_variants v
         JOIN captures c ON c.id = v.capture_id
         WHERE v.tenant_id = ? AND v.capture_id = ? AND v.role IS NULL
           AND ${captureSessionLiveSql("c")}
         ORDER BY v.is_main DESC, v.created_at DESC, v.id DESC`,
        [tenantId, String(captureId ?? "")],
      )
    ).rows.map((row) => ({
      id: row.id,
      sha256: row.sha256,
      original_name: row.original_name,
      width: row.width == null ? null : Number(row.width),
      height: row.height == null ? null : Number(row.height),
      main: Number(row.is_main) === 1,
      shown:
        Number(row.is_public) === 1 &&
        row.visibility === "public" &&
        !row.archived_at,
      archived: Boolean(row.archived_at),
      title: row.title ?? null,
      description: row.description ?? null,
      ...generatedTextsOfRow(row),
      createdAt: row.created_at,
    }));
    const ranks = arrivalRanks(images);
    return images.map((image) => ({
      ...image,
      arrivalRank: ranks.get(image.id),
    }));
  };

  /** The main image's names, or `null`. */
  const mainImageNames = async (tenantId, captureId) => {
    const main = (await namedImages(tenantId, captureId)).find(
      (image) => image.main,
    );
    return main
      ? {
          id: main.id,
          title: main.title,
          description: main.description,
          ...generatedTexts(main),
          arrivalRank: main.arrivalRank,
        }
      : null;
  };

  /**
   * Where a visitor of the gallery reads the sky annotations of an image of
   * a capture the gallery shows — behind the gallery's own gate, never the
   * public gallery's route (the capture may be private).
   */
  const annotationsPath = (token, captureId, imageId) =>
    `/api/v1/portals/${encodeURIComponent(token)}/annotations/${encodeURIComponent(
      captureId,
    )}${imageId ? `?imageId=${encodeURIComponent(imageId)}` : ""}`;

  /**
   * How many galleries a space may serve: the composition's limit
   * (`galleryLimit`, at least 1), none without it.
   */
  async function galleryLimitOf(tenantId, userId = null) {
    const limit = await seam()?.galleryLimit?.({ tenantId, userId });
    return Number.isInteger(limit) && limit >= 1 ? limit : Infinity;
  }

  /**
   * Whether a gallery is beyond its space's limit (the space has more
   * galleries than its offer serves, after the offer stopped): the default
   * gallery never; the others in their order of creation. Nothing is
   * deleted: a gallery beyond the limit is served as « Partagée avec
   * personne » and comes back with the offer.
   */
  async function beyondLimit(gallery, limit) {
    if (gallery.isDefault || limit === Infinity) return false;
    const row = (
      await db.query(
        `SELECT COUNT(*) AS rank FROM galleries
         WHERE tenant_id = ? AND (is_default = 1 OR created_at < ?
           OR (created_at = ? AND id < ?))`,
        [gallery.tenantId, gallery.createdAt, gallery.createdAt, gallery.id],
      )
    ).rows[0];
    return Number(row?.rank || 0) >= limit;
  }

  /** The gate, read from the database (see `galleryGate`). */
  async function resolveGalleryAccess({ token, viewer = null }) {
    const gallery = await galleries.byToken(token);
    if (!gallery) return { outcome: "not_found" };
    const owner = viewer?.tenantId === gallery.tenantId;
    const suspended = await beyondLimit(
      gallery,
      await galleryLimitOf(gallery.tenantId),
    );
    // What the gate reads: the gallery, served as « Partagée avec
    // personne » while it is beyond the limit.
    const space = {
      tenantId: gallery.tenantId,
      galleryId: gallery.id,
      isDefault: gallery.isDefault,
      mode: suspended ? "none" : gallery.mode,
      portalName: gallery.name,
      publicName: gallery.publicName,
    };
    const more = seam();
    // A mode of the composition's: its gate decides, and a gate that does
    // not know the gallery answers like an unknown address.
    const gate =
      !owner && more && space.mode === more.mode
        ? ((await more.gate({ space, viewer })) ?? { outcome: "not_found" })
        : galleryGate({ space, viewer });
    if (gate.outcome !== "open") return gate;
    // The owner's gate does not know the mode (`galleryGate` answers the
    // core's two): the mode the space really has, the composition's one only
    // while the composition still holds it.
    const exactMode = async () => {
      if (space.mode === "link" || space.mode === "open") return space.mode;
      if (more && space.mode === more.mode) {
        const held = await more.allowed?.(space.tenantId);
        return held === false ? "none" : more.mode;
      }
      return "none";
    };
    return {
      ...gate,
      administrator: Boolean(viewer?.administrator) && !owner,
      mode: gate.mode ?? (await exactMode()),
      space: {
        tenantId: space.tenantId,
        portalName: space.portalName,
        publicName: space.publicName,
      },
      // Which gallery, for the service's own reads; never in a view.
      gallery: {
        id: gallery.id,
        isDefault: gallery.isDefault,
        content: gallery.content,
        mode: gallery.mode,
      },
    };
  }

  /**
   * One row in `admin_access_log` for an administrator who is not the owner
   * and looks at a private capture of a gallery in `link` mode; at most one
   * per administrator, capture and day (the row's id is derived from the
   * three, so two looks at once write one).
   */
  async function logAdministratorLook(access, viewer, capture) {
    if (
      !access.administrator ||
      access.role !== "visitor" ||
      access.mode !== "link" ||
      capture.visibility === "public" ||
      !viewer?.userId
    )
      return false;
    const at = now();
    const id = `${GALLERY_LINK_ACCESS_REASON}:${createHash("sha256")
      .update(`${viewer.userId}\n${capture.id}\n${dayOf(at)}`)
      .digest("hex")
      .slice(0, 40)}`;
    const written = await db.run(
      `INSERT INTO admin_access_log (id, actor_user_id, tenant_id, capture_id, reason, created_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO NOTHING`,
      [
        id,
        viewer.userId,
        access.space.tenantId,
        capture.id,
        GALLERY_LINK_ACCESS_REASON,
        at,
      ],
    );
    return written.rowCount === 1;
  }

  /** The first visit of a person the composition's gate admitted. */
  async function visit(access, viewer) {
    const more = seam();
    if (!more?.firstVisit || ["owner", "visitor"].includes(access.role))
      return { opened: false, spaceCreated: false };
    try {
      return (
        (await more.firstVisit({
          tenantId: access.space.tenantId,
          viewer,
          galleryId: access.gallery?.id ?? null,
          isDefault: access.gallery?.isDefault ?? true,
        })) || {
          opened: false,
          spaceCreated: false,
        }
      );
    } catch {
      return { opened: false, spaceCreated: false };
    }
  }

  /**
   * The generic tag of a capture, as the public gallery derives it: the
   * object type of its first target (« Grand champ » without a target).
   */
  const genericTagsOf = (targets) => {
    const tag = publicGalleryTag(targets[0]?.type_key, {
      hasTarget: targets.length > 0,
    });
    return tag ? [tag] : [];
  };

  /**
   * The tags of a capture as the gallery draws them. The stored tags
   * (`capture_tags`) hold the capture's default generic tag (its target's
   * type, written at its creation) beside the owner's own: the generic words
   * join the derived one in `tags` (each once, in the public gallery's order),
   * the rest stay in `ownTags`, as typed.
   */
  const tagsOf = (targets, stored) => {
    const generic = new Set([
      ...genericTagsOf(targets),
      ...stored.filter((tag) => PUBLIC_GALLERY_TAGS.includes(tag)),
    ]);
    return {
      tags: PUBLIC_GALLERY_TAGS.filter((tag) => generic.has(tag)),
      ownTags: stored.filter((tag) => !PUBLIC_GALLERY_TAGS.includes(tag)),
    };
  };

  /**
   * The title and month a capture of the gallery is listed with, and its
   * tags for the filter bar: the generic ones, derived from its target's
   * object type as in the public gallery, and the owner's own (`ownTags`,
   * free text, shown here only).
   */
  async function item(tenantId, capture, locale, ownTags = []) {
    const context = await readCaptureContext(db, tenantId, capture);
    const detail = captureDetail(
      { capture, ...context, locale },
      { audience: "visitor" },
    );
    return {
      id: capture.id,
      // The card of the list is the public gallery's, so the item carries
      // what that card draws, in its shape: the targets as the public card
      // reads them (alias, position of the target — never the place's), the
      // month of the night and the night's telescope.
      targets: context.targets.map((entry) => publicTarget(entry, locale)),
      fileName: detail.fileName,
      night: detail.night,
      ...(nightMonthsOf(context.nightDates) ?? {
        nightMonth: nightMonth(detail.night) ?? nightMonth(capture.created_at),
      }),
      telescope: context.telescope?.trim() || null,
      addedAt: detail.addedAt,
      thumbnail: await exists(tenantId, capture.sha256, "thumbnail"),
      ...tagsOf(context.targets, ownTags),
    };
  }

  /** A repository refusal as the service's own. */
  const asGalleryError = (error) =>
    error instanceof PortalRepositoryError
      ? new PrivateGalleryError(error.code, error.message, error.status)
      : error;

  const galleryNotFound = () =>
    new PrivateGalleryError("gallery_not_found", "Gallery not found.", 404);

  /**
   * The mode visitors of a gallery are served: « Partagée avec personne »
   * beyond the space's limit, and for a composition's mode the composition
   * no longer holds for the space (or that no composition adds).
   */
  async function servedMode(gallery, suspended) {
    if (suspended) return "none";
    if (GALLERY_CORE_MODES.includes(gallery.mode)) return gallery.mode;
    const more = seam();
    if (!more || gallery.mode !== more.mode) return "none";
    return (await more.allowed?.(gallery.tenantId)) === false
      ? "none"
      : gallery.mode;
  }

  /** One gallery as its owner reads it (`listGalleries`). */
  async function ownerGallery(gallery, { origin, limit }) {
    const suspended = await beyondLimit(gallery, limit);
    return {
      id: gallery.id,
      default: gallery.isDefault,
      name: gallery.name,
      nameRefusedAt: gallery.nameRefusedAt,
      content: gallery.content,
      mode: gallery.mode,
      servedMode: await servedMode(gallery, suspended),
      suspended,
      address: addressOf(origin, gallery.token),
      captureCount: await shownCount(gallery.tenantId, gallery),
      createdAt: gallery.createdAt,
      updatedAt: gallery.updatedAt,
    };
  }

  async function ownerGalleryById({ tenantId, galleryId, origin = "" }) {
    const gallery = await galleries.get(tenantId, galleryId);
    if (!gallery) throw galleryNotFound();
    return await ownerGallery(gallery, {
      origin,
      limit: await galleryLimitOf(tenantId),
    });
  }

  /**
   * The checks of a mode the owner asks for a gallery: one the service
   * knows, the composition's held by the space, and the owner's yes to the
   * verifiers before `link` (as `update`).
   */
  async function requireMode({
    tenantId,
    userId,
    mode,
    from,
    confirmVerifiers,
  }) {
    const more = seam();
    const modes = [...GALLERY_CORE_MODES, ...(more ? [more.mode] : [])];
    if (!modes.includes(mode))
      throw new PrivateGalleryError(
        "invalid_request",
        `mode is ${modes.slice(0, -1).join(", ")} or ${modes.at(-1)}.`,
      );
    if (more && mode === more.mode) await more.require({ tenantId, userId });
    if (mode === "link" && from !== "link" && confirmVerifiers !== true)
      throw new PrivateGalleryError(
        "confirmation_required",
        "Making the gallery open to anyone with its address needs confirmVerifiers: true.",
        409,
      );
    return more ? [more.mode] : [];
  }

  /** A gallery's typed name, checked against the team's words. */
  async function checkedName(value) {
    const name = typedName(value, PORTAL_NAME_MAX, "name");
    const refused =
      name && nameRefusal
        ? await nameRefusal({ names: { portalName: name } })
        : null;
    if (refused)
      throw new PrivateGalleryError(
        "name_forbidden",
        "This name holds a word that is refused.",
        422,
        { field: "name", word: refused.word },
      );
    return name;
  }

  return {
    async close() {
      await galleries.close?.();
      await portals.close?.();
      await store.close?.();
    },

    resolveGalleryAccess,

    /*
     * The galleries of a space, for their owner — internal functions, no
     * route of their own yet (the web's screens will call them). Each
     * answers, or throws a `PrivateGalleryError` (`gallery_not_found` 404
     * for a gallery the space does not have, `default_gallery` 409 for
     * what « Toutes mes captures » refuses, `gallery_limit_reached` 403,
     * `confirmation_required` 409, `invalid_request` 400, `name_forbidden`
     * 422, and the composition's refusal of its mode). A gallery is
     * `{ id, default, name, nameRefusedAt, content, mode, servedMode,
     * suspended, address, captureCount, createdAt, updatedAt }`:
     * `servedMode` the mode a visitor is served, `suspended` a gallery
     * beyond the space's limit (served « Partagée avec personne »),
     * `captureCount` the captures its list shows.
     */

    /**
     * `{ galleries, limit, canCreate }`: every gallery of the space, the
     * default one first then by creation; `limit` the composition's (`null`
     * without one), `canCreate` whether one more may be created.
     */
    async listGalleries({ tenantId, origin = "" }) {
      const list = await galleries.list(tenantId);
      if (!list.length)
        throw new PrivateGalleryError(
          "space_not_found",
          "Space not found.",
          404,
        );
      const limit = await galleryLimitOf(tenantId);
      return {
        galleries: await Promise.all(
          list.map((gallery) => ownerGallery(gallery, { origin, limit })),
        ),
        limit: limit === Infinity ? null : limit,
        canCreate: list.length < limit,
      };
    },

    /** One gallery of the space, as `listGalleries` gives it. */
    ownerGallery: ownerGalleryById,

    /**
     * A new gallery: `{ name?, content? = "selection", mode? = "none",
     * confirmVerifiers? }`, refused beyond the space's limit. Answers it.
     */
    async createGallery({
      tenantId,
      userId = null,
      origin = "",
      name = null,
      content = "selection",
      mode = "none",
      confirmVerifiers = false,
    }) {
      if (!(await galleries.ensureDefault(tenantId)))
        throw new PrivateGalleryError(
          "space_not_found",
          "Space not found.",
          404,
        );
      const limit = await galleryLimitOf(tenantId, userId);
      if ((await galleries.count(tenantId)) >= limit)
        throw new PrivateGalleryError(
          "gallery_limit_reached",
          "This space has as many galleries as it may.",
          403,
          { limit },
        );
      const extraModes = await requireMode({
        tenantId,
        userId,
        mode,
        from: "none",
        confirmVerifiers,
      });
      try {
        const gallery = await galleries.create(tenantId, {
          name: await checkedName(name),
          content,
          mode,
          extraModes,
        });
        return await ownerGallery(gallery, { origin, limit });
      } catch (error) {
        throw asGalleryError(error);
      }
    },

    /**
     * Changes a gallery: any of `{ name, content, mode }` (with
     * `confirmVerifiers: true` to become `link`), or `{ regenerateToken:
     * true }` alone. The default gallery starts `all` and may become a
     * `selection`, and back. Answers
     * the gallery.
     */
    async updateGallery({
      tenantId,
      userId = null,
      galleryId,
      changes,
      origin = "",
    }) {
      const body = changes && typeof changes === "object" ? changes : {};
      const gallery = await galleries.get(tenantId, galleryId);
      if (!gallery) throw galleryNotFound();
      try {
        if (body.regenerateToken !== undefined) {
          if (
            body.regenerateToken !== true ||
            ["name", "content", "mode"].some((key) => body[key] !== undefined)
          )
            throw new PrivateGalleryError(
              "invalid_request",
              "regenerateToken is true, and sent alone.",
            );
          await galleries.regenerateToken(tenantId, gallery.id);
        } else {
          const fields = {};
          if (body.name !== undefined) {
            const name = await checkedName(body.name);
            if (name !== gallery.name) fields.name = name;
          }
          if (body.content !== undefined) fields.content = body.content;
          if (body.mode !== undefined && body.mode !== gallery.mode)
            fields.extraModes = await requireMode({
              tenantId,
              userId,
              mode: (fields.mode = body.mode),
              from: gallery.mode,
              confirmVerifiers: body.confirmVerifiers,
            });
          await galleries.update(tenantId, gallery.id, fields);
        }
      } catch (error) {
        throw asGalleryError(error);
      }
      return await ownerGalleryById({
        tenantId,
        galleryId: gallery.id,
        origin,
      });
    },

    /** Deletes a gallery (never « Toutes mes captures »); its captures stay. */
    async deleteGallery({ tenantId, galleryId }) {
      try {
        // What the composition keeps about the gallery goes with it, in the
        // same transaction (its invitations).
        if (
          !(await galleries.remove(tenantId, galleryId, {
            removed: (transaction, removed) =>
              seam()?.galleryRemoved?.(transaction, removed),
          }))
        )
          throw galleryNotFound();
      } catch (error) {
        throw asGalleryError(error);
      }
      return { deleted: true, id: String(galleryId) };
    },

    /**
     * Adds captures of the space to a gallery's selection (`captureIds`, at
     * most 500; a capture of another space is left out), or takes them out
     * (`removeFromGallery`). « Toutes mes captures » has no selection.
     * Answers `{ added | removed, gallery }`.
     */
    async addToGallery({ tenantId, galleryId, captureIds, origin = "" }) {
      const gallery = await galleries.get(tenantId, galleryId);
      if (!gallery) throw galleryNotFound();
      // « Toutes mes captures » (the default gallery, content `all`) shows
      // every capture and has no selection to add to; once it is a selection
      // it has one like any other.
      if (gallery.isDefault && gallery.content !== "selection")
        throw new PrivateGalleryError(
          "default_gallery",
          "« Toutes mes captures » shows every capture.",
          409,
        );
      let added;
      try {
        added = await galleries.addCaptures(tenantId, gallery.id, captureIds);
      } catch (error) {
        throw asGalleryError(error);
      }
      return {
        added,
        gallery: await ownerGalleryById({ tenantId, galleryId, origin }),
      };
    },

    async removeFromGallery({ tenantId, galleryId, captureIds, origin = "" }) {
      const gallery = await galleries.get(tenantId, galleryId);
      if (!gallery) throw galleryNotFound();
      let removed;
      try {
        removed = await galleries.removeCaptures(
          tenantId,
          gallery.id,
          captureIds,
        );
      } catch (error) {
        throw asGalleryError(error);
      }
      return {
        removed,
        gallery: await ownerGalleryById({ tenantId, galleryId, origin }),
      };
    },

    /**
     * The galleries a capture of the space is in: `{ all, selections }` —
     * the galleries that show every capture, and those whose selection
     * holds it (`{ id, name }` each, in the order of the list).
     */
    async galleriesOfCapture({ tenantId, captureId }) {
      const list = await galleries.list(tenantId);
      const chosen = new Set(
        await galleries.galleryIdsOfCapture(tenantId, captureId),
      );
      const entry = (gallery) => ({
        id: gallery.id,
        default: gallery.isDefault,
        name: gallery.name,
      });
      return {
        all: list.filter((gallery) => gallery.content === "all").map(entry),
        selections: list
          .filter(
            (gallery) =>
              gallery.content === "selection" && chosen.has(gallery.id),
          )
          .map(entry),
      };
    },

    /** The captures of a gallery's selection, in their order. */
    async selectionOf({ tenantId, galleryId }) {
      const gallery = await galleries.get(tenantId, galleryId);
      if (!gallery) throw galleryNotFound();
      return await galleries.captureIds(tenantId, gallery.id);
    },

    /**
     * The modes the owner may give one gallery, each `available` or
     * `locked`: the core's offered ones (`OFFERED_CORE_MODES`: `none` and
     * `link`, « Ouverte sur ma page » waits for the public page) everywhere,
     * and the mode a composition adds on « Toutes mes captures » only — the
     * screens invite to the default gallery alone. A gallery whose mode is
     * no longer offered keeps it (it is served as `servedMode` says).
     */
    async galleryModes({ tenantId, userId = null, isDefault }) {
      const modes = Object.fromEntries(
        OFFERED_CORE_MODES.map((mode) => [mode, MODE_AVAILABLE]),
      );
      const more = seam();
      if (more && isDefault) {
        const offered = await more.offered({ tenantId, userId });
        if (offered) modes[more.mode] = offered;
      }
      return modes;
    },

    /**
     * The galleries a capture of the space is chosen in, set at once
     * (« Ajouter à une galerie » from the capture's page): `galleryIds` the
     * selections that hold it afterwards, every other selection of the space
     * leaves it out. « Toutes mes captures » and every gallery of `all`
     * hold every capture and are not named. Answers `galleriesOfCapture`.
     */
    async setCaptureGalleries({ tenantId, captureId, galleryIds }) {
      if (!Array.isArray(galleryIds) || galleryIds.length > 500)
        throw new PrivateGalleryError(
          "invalid_request",
          "galleryIds is a list of 500 gallery ids at most.",
          400,
          { field: "galleryIds" },
        );
      const owned = (
        await db.query(
          "SELECT id FROM captures WHERE id = ? AND tenant_id = ?",
          [String(captureId ?? ""), tenantId],
        )
      ).rows[0];
      if (!owned)
        throw new PrivateGalleryError(
          "capture_not_found",
          "Capture not found.",
          404,
        );
      const list = await galleries.list(tenantId);
      const selections = list.filter(
        (gallery) => gallery.content === "selection",
      );
      const wanted = new Set(galleryIds.map(String));
      for (const id of wanted)
        if (!selections.some((gallery) => gallery.id === id))
          throw galleryNotFound();
      const before = new Set(
        await galleries.galleryIdsOfCapture(tenantId, owned.id),
      );
      try {
        for (const gallery of selections) {
          if (wanted.has(gallery.id) && !before.has(gallery.id))
            await galleries.addCaptures(tenantId, gallery.id, [owned.id]);
          if (!wanted.has(gallery.id) && before.has(gallery.id))
            await galleries.removeCaptures(tenantId, gallery.id, [owned.id]);
        }
      } catch (error) {
        throw asGalleryError(error);
      }
      return await this.galleriesOfCapture({ tenantId, captureId: owned.id });
    },

    /**
     * `GET /api/v1/manage/portal`: the gallery of the web session's space —
     * its address (minted at the first read), its mode as stored, the two
     * names, and the modes offered (`none` and `link` always, and the one a
     * composition adds, `available` or `locked`).
     */
    settings,

    /**
     * `PATCH /api/v1/manage/portal`: exactly one of `{ mode }` (with
     * `confirmVerifiers: true` to become `link`), `{ publicName?,
     * portalName? }` (each optional, trimmed, empty = none) or
     * `{ regenerateToken: true }`. Answers the settings.
     */
    async update({ tenantId, userId, changes, origin }) {
      const body = changes && typeof changes === "object" ? changes : {};
      const groups = [
        body.mode !== undefined ? "mode" : null,
        body.publicName !== undefined || body.portalName !== undefined
          ? "names"
          : null,
        body.regenerateToken !== undefined ? "token" : null,
      ].filter(Boolean);
      if (groups.length !== 1)
        throw new PrivateGalleryError(
          "invalid_request",
          "Send exactly one of mode, the names, regenerateToken.",
        );
      const portal = await portals.getPortal(tenantId);
      if (!portal)
        throw new PrivateGalleryError(
          "space_not_found",
          "Space not found.",
          404,
        );
      const [group] = groups;
      if (group === "mode") {
        const more = seam();
        const modes = [...PORTAL_MODES, ...(more ? [more.mode] : [])];
        if (!modes.includes(body.mode))
          throw new PrivateGalleryError(
            "invalid_request",
            `mode is ${modes.slice(0, -1).join(", ")} or ${modes.at(-1)}.`,
          );
        // A mode of the composition's: it says whether this space has it.
        if (more && body.mode === more.mode)
          await more.require({ tenantId, userId });
        // The captures become visible to the verifiers: the owner said yes
        // to it in the dialog, before anything changes.
        if (
          body.mode === "link" &&
          portal.mode !== "link" &&
          body.confirmVerifiers !== true
        )
          throw new PrivateGalleryError(
            "confirmation_required",
            "Making the gallery open to anyone with its address needs confirmVerifiers: true.",
            409,
          );
        if (body.mode !== portal.mode)
          await portals.setMode(tenantId, body.mode, {
            extraModes: more ? [more.mode] : [],
          });
      } else if (group === "names") {
        const names = {};
        if (body.publicName !== undefined)
          names.publicName = typedName(
            body.publicName,
            PUBLIC_NAME_MAX,
            "publicName",
          );
        if (body.portalName !== undefined)
          names.portalName = typedName(
            body.portalName,
            PORTAL_NAME_MAX,
            "portalName",
          );
        // Only a name that changes is written: saving it again does not
        // count as a new name (and keeps the team's refusal notice).
        for (const field of Object.keys(names))
          if (names[field] === portal[field]) delete names[field];
        const refusedName =
          nameRefusal && Object.keys(names).length
            ? await nameRefusal({ names })
            : null;
        if (refusedName)
          throw new PrivateGalleryError(
            "name_forbidden",
            "This name holds a word that is refused.",
            422,
            { field: refusedName.field, word: refusedName.word },
          );
        if (Object.keys(names).length) await portals.setNames(tenantId, names);
      } else {
        if (body.regenerateToken !== true)
          throw new PrivateGalleryError(
            "invalid_request",
            "regenerateToken is true.",
          );
        await portals.regenerateToken(tenantId);
      }
      return await settings({ tenantId, userId, origin });
    },

    /**
     * « Signaler » through a private gallery (the link, the dialog and the
     * route `POST /api/v1/portals/{portalToken}/captures/{captureId}/reports`
     * are elsewhere): the capture a viewer may report,
     * `{ tenantId, captureId, visibility }`, when the gate opens to them as
     * a visitor of a gallery « accessible à tous » (or as the person a
     * composition's gate admitted), and the gallery shows that capture;
     * `null` otherwise — for the owner,
     * for anyone the gate refuses, for a capture the gallery does not show.
     * The gate is the right to see it, hence the right to report it.
     */
    async reportableCapture({ token, captureId, viewer = null }) {
      const access = await resolveGalleryAccess({ token, viewer });
      if (access.outcome !== "open" || !access.canReport) return null;
      const capture = await shownCapture(access.space.tenantId, captureId, {
        gallery: access.gallery,
      });
      return capture
        ? {
            tenantId: access.space.tenantId,
            captureId: capture.id,
            visibility: capture.visibility ?? "private",
          }
        : null;
    },

    /**
     * The gallery a viewer opens: `{ access }` — the gate's answer — and,
     * when it is `open`, `view`: its name, the owner's public name, the
     * viewer's `audience` (`role`, and the exact `mode` for the owner only),
     * and every capture shown, newest first; `arrival: "created"` at the first visit
     * of a person the composition's gate admitted whose space was created
     * for it.
     */
    async gallery({ token, viewer = null, locale = "en" }) {
      const access = await resolveGalleryAccess({ token, viewer });
      if (access.outcome !== "open") return { access };
      const { tenantId } = access.space;
      const first = await visit(access, viewer);
      const captures = [];
      const tags = await store.tagsByCapture(tenantId);
      for (const capture of mainCaptureFirst(
        await shownCaptures(tenantId, access.gallery),
      ))
        captures.push(
          await item(tenantId, capture, locale, tags.get(capture.id) ?? []),
        );
      return {
        access,
        view: {
          portalName: access.space.portalName,
          publicName: access.space.publicName,
          // Who looks, for the line under the title: the owner learns the
          // exact mode of their gallery; a visitor by the address or an
          // invited person learns the role, which says why they see it, and
          // nothing of the mode, the list of the invited or the owner.
          audience: {
            role: access.role,
            mode: access.role === "owner" ? access.mode : null,
          },
          captures,
          arrival: first.opened && first.spaceCreated ? "created" : null,
          // The filter bar: the generic tags present, in the public
          // gallery's order, then the owner's own tags present, in the
          // order of their text.
          tags: PUBLIC_GALLERY_TAGS.filter((tag) =>
            captures.some((entry) => entry.tags.includes(tag)),
          ),
          ownTags: [
            ...new Set(captures.flatMap((entry) => entry.ownTags)),
          ].sort(compareCaptureTags),
        },
      };
    },

    /**
     * One capture of the gallery: `{ access }`, and `view` when the gate
     * opens and the capture is one the gallery shows (else `access` is
     * `not_found`, the same answer as an unknown address). Never the place.
     */
    async capture({ token, captureId, viewer = null, locale = "en" }) {
      const access = await resolveGalleryAccess({ token, viewer });
      if (access.outcome !== "open") return { access };
      const { tenantId } = access.space;
      const owner = access.role === "owner";
      const capture = await shownCapture(tenantId, captureId, {
        owner,
        gallery: access.gallery,
      });
      if (!capture) return { access: { outcome: "not_found" } };
      await visit(access, viewer);
      const turn = [90, 180, 270].includes(Number(capture.orientation))
        ? Number(capture.orientation)
        : 0;
      await logAdministratorLook(access, viewer, capture);
      const context = await readCaptureContext(db, tenantId, capture, {
        withEquipmentItems: true,
      });
      // The tags of the capture, generic and own, for the page.
      const tags = tagsOf(
        context.targets,
        await store.getCaptureTags(tenantId, capture.id),
      );
      // The sky solution of the image shown — the main one, each variant
      // the gallery shows — only while it exists, is the image's own and
      // the owner's switch « Afficher le plate solving » is on; absent
      // otherwise, so that the page is the one of before.
      const sky = await skies.galleryOf(capture.id);
      // `urlImageId`: the variant the address names (none for the main image).
      const solutionOf = (imageId, sha256, urlImageId) => {
        const stored = imageId ? sky.solutions.get(imageId) : null;
        return stored && stored.sha256 === sha256
          ? publicSkySolution(
              stored.solution,
              annotationsPath(token, capture.id, urlImageId),
            )
          : null;
      };
      const mainSolution = solutionOf(sky.mainImageId, capture.sha256, null);
      // The quality of each image, only while the owner's switch
      // « Afficher la qualité en privé » is on (on by default).
      const quality = await galleryQualityOf(db, capture.id, "private");
      const progression = await galleryProgressionOf(db, capture.id);
      const { nights, qualityCharts } = await galleryNightStatisticsOf(
        db,
        capture.id,
        "private",
      );
      const detail = captureDetail(
        { capture, ...context, locale },
        { audience: "visitor" },
      );
      return {
        access,
        view: {
          portalName: access.space.portalName,
          publicName: access.space.publicName,
          canReport: access.canReport,
          capture: {
            ...detail,
            id: capture.id,
            // The detail page is the public gallery's, so the view carries
            // what it draws, in its shape — the target with its type,
            // constellation and coordinates, the equipment by kind, the month
            // of the night and the pixel size of the shared copy.
            targets: context.targets.map((entry) =>
              publicTarget(entry, locale),
            ),
            equipment: publicEquipment(context.equipmentItems),
            ...(nightMonthsOf(context.nightDates) ?? {
              nightMonth:
                nightMonth(detail.night) ?? nightMonth(capture.created_at),
            }),
            image: turnedSize(
              await sharedCopySize({
                sharedCopy,
                captureStore: files(),
                tenantId,
                sha256: capture.sha256,
                originalName: capture.original_name,
              }),
              turn,
            ),
            // The quarter turns the images are shown with, the viewer
            // turns the sky annotations the same way; absent while the
            // capture is not turned.
            ...(turn ? { orientation: turn } : {}),
            // The generic tags (the French keys, translated by the page) and
            // the owner's own, as the gallery's grid carries them.
            ...tags,
            // The same metadata as the public page (never the place, the
            // notes, an origin).
            metadata: captureMetadata(
              await readMetadataInputs(
                db,
                tenantId,
                capture,
                context.targetIds,
              ),
              { audience: "visitor" },
            ),
            thumbnail: await exists(tenantId, capture.sha256, "thumbnail"),
            // The main image's names (the first image of the page, its
            // description in the band under the image).
            mainImage: await mainImageNames(tenantId, capture.id),
            ...(mainSolution ? { skySolution: mainSolution } : {}),
            ...(quality.main ? { quality: quality.main } : {}),
            // The milestones of the capture, shown with it (no switch of
            // their own); their files go through the gallery's gate
            // (`public-shape.js`).
            ...(progression.steps.length
              ? {
                  progression: {
                    plan: progression.plan,
                    steps: progression.steps.map((step) =>
                      galleryProgressionStep(step, null),
                    ),
                  },
                }
              : {}),
            // The nights' values and charts, under the switch « Afficher
            // la qualité en privé ».
            ...(nights.length ? { nights } : {}),
            ...(qualityCharts ? { qualityCharts } : {}),
            // The main image above, then the variants shown (`?imageId=`
            // of the media route), with their names.
            variants: await Promise.all(
              (await shownVariants(tenantId, capture.id, { owner })).map(
                async (alternative) => {
                  const solution = solutionOf(
                    alternative.id,
                    alternative.sha256,
                    alternative.id,
                  );
                  return {
                    id: alternative.id,
                    // Only the owner is given a variant that is not public.
                    ...(alternative.private ? { private: true } : {}),
                    thumbnail: await exists(
                      tenantId,
                      alternative.sha256,
                      "thumbnail",
                    ),
                    image:
                      Number.isInteger(alternative.width) &&
                      alternative.width > 0 &&
                      Number.isInteger(alternative.height) &&
                      alternative.height > 0
                        ? turnedSize(
                            {
                              width: alternative.width,
                              height: alternative.height,
                            },
                            turn,
                          )
                        : null,
                    title: alternative.title,
                    description: alternative.description,
                    ...generatedTexts(alternative),
                    arrivalRank: alternative.arrivalRank,
                    ...(solution ? { skySolution: solution } : {}),
                    ...(quality.byImage.has(alternative.id)
                      ? { quality: quality.byImage.get(alternative.id) }
                      : {}),
                  };
                },
              ),
            ),
          },
        },
      };
    },

    /**
     * The image of a capture the gallery shows (`imageId`: a variant it
     * shows; the main image otherwise), behind the gate, for the sky
     * annotations of the capture's page:
     * `{ tenantId, captureId, image: { id, sha256, originalName } }`, or
     * `null` for anything the gate refuses, a capture or an image the gallery
     * does not show.
     */
    async shownImage({ token, captureId, viewer = null, imageId = null }) {
      const access = await resolveGalleryAccess({ token, viewer });
      if (access.outcome !== "open") return null;
      const { tenantId } = access.space;
      const owner = access.role === "owner";
      const shown = await shownCapture(tenantId, captureId, {
        owner,
        gallery: access.gallery,
      });
      if (!shown) return null;
      const images = await namedImages(tenantId, shown.id);
      const image = imageId
        ? images.find(
            (entry) =>
              entry.id === imageId &&
              (entry.main || entry.shown || (owner && !entry.archived)),
          )
        : images.find((entry) => entry.main);
      if (!image) return null;
      return {
        tenantId,
        captureId: shown.id,
        image: {
          id: image.id,
          sha256: image.sha256,
          originalName: image.original_name,
        },
      };
    },

    /**
     * Where the file a viewer may receive of one capture is: `variant:
     * "thumbnail"` its thumbnail; otherwise its shared copy (written at the
     * first need), or its thumbnail when the file cannot have one (a FITS).
     * Never the original. `null` for anything the gate refuses, a capture
     * the gallery does not show, or one that has no such file yet.
     */
    async media({
      token,
      captureId,
      viewer = null,
      variant = "image",
      imageId = null,
    }) {
      const access = await resolveGalleryAccess({ token, viewer });
      if (access.outcome !== "open") return null;
      const { tenantId } = access.space;
      const owner = access.role === "owner";
      const shown = await shownCapture(tenantId, captureId, {
        owner,
        gallery: access.gallery,
      });
      if (!shown) return null;
      // A variant the gallery shows (`imageId`), all of them for the owner.
      let capture = shown;
      if (imageId) {
        // A variant the gallery shows, or a milestone of the capture.
        const alternative =
          (await shownVariants(tenantId, shown.id, { owner })).find(
            (entry) => entry.id === imageId,
          ) ??
          (await galleryProgressionOf(db, shown.id)).steps
            .filter((entry) => entry.id === imageId)
            .map((entry) => ({
              sha256: entry.sha256,
              original_name: entry.originalName,
            }))[0];
        if (!alternative) return null;
        capture = {
          ...shown,
          sha256: alternative.sha256,
          original_name: alternative.original_name,
        };
      }
      const thumbnail = { file: "thumbnail", name: "thumbnail.webp" };
      let file = null;
      if (variant === "thumbnail") {
        if (await exists(tenantId, capture.sha256, "thumbnail"))
          file = thumbnail;
      } else {
        try {
          await sharedCopy({
            tenantId,
            sha256: capture.sha256,
            originalName: capture.original_name,
            captureStore: files(),
          });
          if (await exists(tenantId, capture.sha256, "shared"))
            file = { file: "shared", name: "shared.jpg" };
        } catch {
          file = null;
        }
        if (!file && (await exists(tenantId, capture.sha256, "thumbnail")))
          file = thumbnail;
      }
      if (!file) return null;
      await logAdministratorLook(access, viewer, capture);
      return {
        ...file,
        tenantId,
        sha256: capture.sha256,
        orientation: [90, 180, 270].includes(Number(shown.orientation))
          ? Number(shown.orientation)
          : 0,
      };
    },
  };
}
