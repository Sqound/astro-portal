import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, extname, join } from "node:path";
import { Readable } from "node:stream";
import {
  RANGE_UNSATISFIABLE,
  parseByteRange,
} from "portal/offline-pack/file-response.js";
import { isHeavyWorkBusy, runHeavyWork } from "portal/heavy-work/gate.js";
import {
  ROTATED_IMAGE_KIND,
  callHeavyWork,
  heavyWorkIsRemote,
  turnStoredImage,
  turnedContentType,
} from "portal/heavy-work/kinds-media.js";
import { captureStore } from "portal/uploads/capture-store.js";
import { USER_FILE_SECURITY_HEADERS } from "portal/uploads/media-type.js";
import { imagesDir, mimeTypes, safePath } from "./catalog.server.js";
import { runtimeDir } from "./config.server.js";
import { v1HeavyWorkBusy } from "./v1/response.js";

export function isExternalRequest(request) {
  return Boolean(
    request.headers.get("cf-connecting-ip") || request.headers.get("cf-ray"),
  );
}

export function isTiff(path) {
  return /\.tiff?$/i.test(path);
}

/**
 * Streams one file of a served directory. Every answer carries `nosniff`
 * and a content policy that forbids every load and sandboxes the document
 * the gallery's own SVG illustrations still display
 * in an `<img>` and on their own, but nothing in a served file can ever run
 * a script on the portal's origin. `Cache-Control` is always explicit —
 * `no-cache` (revalidate with `Last-Modified`) unless the caller names its
 * own. The type of the gallery's own files follows their extension: they
 * are the operator's, never a person's upload (those are served by
 * `portal/uploads/media-type.js`'s `userFileHeaders`, from their bytes).
 */
export async function fileResponse(root, segments, headers = {}, request) {
  const filePath = safePath(root, segments.join("/"));
  if (!filePath)
    return new Response("Accès refusé", {
      status: 403,
      headers: USER_FILE_SECURITY_HEADERS,
    });
  try {
    const info = await stat(filePath);
    if (!info.isFile())
      return new Response("Fichier introuvable", {
        status: 404,
        headers: USER_FILE_SECURITY_HEADERS,
      });
    const lastModified = new Date(
      Math.floor(info.mtimeMs / 1000) * 1000,
    ).toUTCString();
    const responseHeaders = {
      "Content-Type":
        mimeTypes[extname(filePath).toLowerCase()] ||
        "application/octet-stream",
      "Content-Length": String(info.size),
      "Cache-Control": "no-cache",
      "Last-Modified": lastModified,
      ...headers,
      ...USER_FILE_SECURITY_HEADERS,
    };
    const since = request?.headers?.get?.("if-modified-since");
    if (since && Date.parse(since) >= Date.parse(lastModified)) {
      const { "Content-Length": _length, ...notModified } = responseHeaders;
      return new Response(null, { status: 304, headers: notModified });
    }
    return new Response(Readable.toWeb(createReadStream(filePath)), {
      headers: responseHeaders,
    });
  } catch {
    return new Response("Fichier introuvable", {
      status: 404,
      headers: USER_FILE_SECURITY_HEADERS,
    });
  }
}

const fileNotFound = () =>
  new Response("Fichier introuvable", {
    status: 404,
    headers: USER_FILE_SECURITY_HEADERS,
  });

/**
 * Streams one file of a capture from the capture store
 * (`portal/uploads/capture-store.js`): `reference` is
 * `{ tenantId, sha256, file }`, `headers` the ones `userFileHeaders`
 * decided from its bytes. Like `fileResponse`: `nosniff` and the sandboxing
 * policy on every answer, `Last-Modified` and `304` on `If-Modified-Since`;
 * and one byte range honoured (`Accept-Ranges: bytes`, `206` with
 * `Content-Range`, `416` past the end; several ranges or a malformed header
 * get the whole file), so a download of an original can resume where it
 * stopped.
 */
export async function capturedFileResponse(
  reference,
  headers = {},
  request,
  store = captureStore(),
  { turn = 0 } = {},
) {
  // A derived image (thumbnail, shared copy) of a capture its owner turned:
  // drawn the quarter turns clockwise, the stored file untouched.
  if (
    [90, 180, 270].includes(turn) &&
    (reference.file === "thumbnail" || reference.file === "shared")
  ) {
    const turned = await turnedFileResponse(
      reference,
      headers,
      store,
      turn,
      request?.signal ?? null,
    );
    if (turned) return turned;
  }
  let info;
  try {
    info = await store.stat(reference);
  } catch {
    info = null;
  }
  if (!info) return fileNotFound();
  const lastModified = new Date(
    Math.floor(new Date(info.lastModified).getTime() / 1000) * 1000,
  ).toUTCString();
  const responseHeaders = {
    "Content-Type": "application/octet-stream",
    "Cache-Control": "no-cache",
    "Last-Modified": lastModified,
    "Accept-Ranges": "bytes",
    ...headers,
    ...USER_FILE_SECURITY_HEADERS,
  };
  const since = request?.headers?.get?.("if-modified-since");
  if (since && Date.parse(since) >= Date.parse(lastModified))
    return new Response(null, { status: 304, headers: responseHeaders });
  const range = parseByteRange(request?.headers?.get?.("range"), info.size);
  if (range === RANGE_UNSATISFIABLE)
    return new Response(null, {
      status: 416,
      headers: { ...responseHeaders, "Content-Range": `bytes */${info.size}` },
    });
  let read;
  try {
    read = await store.read(reference, range || {});
  } catch {
    read = null;
  }
  if (!read) return fileNotFound();
  if (range)
    return new Response(Readable.toWeb(read.stream), {
      status: 206,
      headers: {
        ...responseHeaders,
        "Content-Range": `bytes ${range.start}-${range.end}/${info.size}`,
        "Content-Length": String(range.end - range.start + 1),
      },
    });
  return new Response(Readable.toWeb(read.stream), {
    headers: { ...responseHeaders, "Content-Length": String(info.size) },
  });
}

// ——— The turned images, kept ———
//
// A turned derived image is made once and kept under `turned-images/` of the
// runtime directory (`ASTRO_PORTAL_TURNED_IMAGES_DIR`), named by a digest of
// the capture, the file, the turn and the stored file's size and date (a
// rewritten thumbnail makes another name). The folder is a cache: it is
// pruned oldest first beyond `ASTRO_PORTAL_TURNED_IMAGES_MAX_BYTES` (1 GiB by
// default), and a copy lost is made again.

const TURNED_KEEP_BYTES = 1024 ** 3;
let turnedWrites = 0;

export function turnedImagesDirectory(env = process.env) {
  const configured = String(env.ASTRO_PORTAL_TURNED_IMAGES_DIR ?? "").trim();
  return configured || join(runtimeDir, "turned-images");
}

function turnedImagePath(reference, turn, info, directory) {
  const key = createHash("sha256")
    .update(
      [
        reference.tenantId,
        reference.sha256,
        reference.file,
        turn,
        info.size,
        new Date(info.lastModified).getTime(),
      ].join("\u0000"),
    )
    .digest("hex")
    .slice(0, 32);
  return join(directory, `${key}.img`);
}

async function pruneTurnedImages(directory, env = process.env) {
  const limit =
    Number(env.ASTRO_PORTAL_TURNED_IMAGES_MAX_BYTES) || TURNED_KEEP_BYTES;
  const entries = [];
  let total = 0;
  for (const name of await readdir(directory).catch(() => [])) {
    const info = await stat(join(directory, name)).catch(() => null);
    if (!info?.isFile()) continue;
    entries.push({ name, size: info.size, time: info.mtimeMs });
    total += info.size;
  }
  entries.sort((a, b) => a.time - b.time);
  for (const entry of entries) {
    if (total <= limit) break;
    await rm(join(directory, entry.name), { force: true }).catch(() => {});
    total -= entry.size;
  }
}

async function keepTurnedImage(path, bytes) {
  const directory = dirname(path);
  await mkdir(directory, { recursive: true });
  const temporary = `${path}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(temporary, bytes);
  await rename(temporary, path);
  turnedWrites += 1;
  if (turnedWrites % 50 === 1) await pruneTurnedImages(directory);
}

/**
 * The derived image of one file, turned by `turn` degrees clockwise and
 * encoded as it was (WebP stays WebP, JPEG stays JPEG, metadata none), or
 * `null` when it cannot be read or turned (the stored file is served as it
 * is). Never a 304 and no byte range. Made once and kept (see above): made
 * in this process under one place of its gate of heavy work, or by the
 * heavy-work service when its address is set; a full gate, a refusal or a
 * silent service answers `503` with a `Retry-After`.
 */
async function turnedFileResponse(
  reference,
  headers,
  store,
  turn,
  signal,
  { directory = turnedImagesDirectory() } = {},
) {
  try {
    const info = await store.stat(reference);
    if (!info) return null;
    const path = turnedImagePath(reference, turn, info, directory);
    let body = await readFile(path).catch(() => null);
    if (!body?.length) {
      body = null;
      if (heavyWorkIsRemote()) {
        const result = await callHeavyWork(
          ROTATED_IMAGE_KIND,
          {
            tenantId: reference.tenantId,
            sha256: reference.sha256,
            file: reference.file,
            turn,
          },
          { signal, deadlineMs: 25_000 },
        );
        if (result?.status !== "ready")
          return v1HeavyWorkBusy({
            retryAfterSeconds: result?.retryAfterSeconds,
          });
        if (result.meta?.missing) return null;
        body = Buffer.from(result.bytes);
      } else {
        // Read, decoded and encoded again under one place of the process's
        // gate of heavy work; a full gate answers `503` with its
        // `Retry-After`.
        body = await runHeavyWork(
          "turned-image",
          () => turnStoredImage({ store, reference, turn }),
          { signal },
        );
        if (!body) return null;
      }
      await keepTurnedImage(path, body).catch(() => {});
    }
    const {
      "Content-Length": _length,
      "Accept-Ranges": _ranges,
      ...kept
    } = headers;
    return new Response(body, {
      headers: {
        "Content-Type": turnedContentType(reference.file),
        "Cache-Control": "no-cache",
        ...kept,
        ...USER_FILE_SECURITY_HEADERS,
        "Content-Length": String(body.length),
      },
    });
  } catch (error) {
    if (isHeavyWorkBusy(error))
      return v1HeavyWorkBusy({ retryAfterSeconds: error.retryAfterSeconds });
    return null;
  }
}

export async function imageResponse(
  request,
  segments,
  { download = false } = {},
) {
  const requestedPath = segments.join("/");
  if (isExternalRequest(request) && isTiff(requestedPath)) {
    return new Response("Les TIFF sont réservés au réseau local.", {
      status: 403,
    });
  }
  return fileResponse(
    imagesDir,
    segments,
    download
      ? {
          "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(segments.at(-1) || "image.tiff")}`,
        }
      : {},
    request,
  );
}
