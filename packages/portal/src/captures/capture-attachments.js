/**
 * The files attached to a capture (`capture-attachment.schema.json`,
 * `capture_attachments`, migration 134): a file to download, never an image
 * of the gallery. It has no thumbnail, no shared copy, no sky solution and no
 * automatic check; it is never a variant, never the main image, never
 * public; it counts against the storage and nothing else, and never replaces
 * anything. Word on screen for the role `linear`: « Fichier linéaire ».
 *
 * This module holds the resource and the reading of a file's header; the
 * persistence is the capture repository's, the owner's gestures the owner's
 * service's (`owner-captures.js`).
 */

/**
 * The roles a file attached to a capture may have: `linear`, the linear
 * master of Astro Sync's « Sans traitement » (calibrated, aligned, not
 * stretched). The list may grow; `capture_attachments.role` checks it.
 */
export const ATTACHMENT_ROLES = Object.freeze(["linear"]);

/** Whether an upload's role makes it a file attached to its capture. */
export const isAttachmentRole = (role) => ATTACHMENT_ROLES.includes(role);

/** The type of a file the service does not recognise. */
export const UNKNOWN_CONTENT_TYPE = "application/octet-stream";

const count = (value) =>
  value === null || value === undefined ? null : Number(value);

/** One file attached to a capture, as the routes write it. */
export function attachmentResource(row) {
  return {
    id: String(row.id),
    captureId: String(row.capture_id),
    role: String(row.role),
    originalName: String(row.original_name),
    contentType: String(row.content_type || UNKNOWN_CONTENT_TYPE),
    byteSize: Number(row.byte_size),
    sha256: String(row.sha256),
    width: count(row.width),
    height: count(row.height),
    bitDepth: count(row.bit_depth),
    createdAt: String(row.created_at),
  };
}

/** Whether the header of a file attached to a capture was never read. */
export const attachmentHeaderUnread = (attachment) =>
  attachment.contentType === "image/tiff" &&
  (attachment.width === null ||
    attachment.height === null ||
    attachment.bitDepth === null);

// TIFF tags of the first image: its width, its height, its bits per sample.
const IMAGE_WIDTH = 256;
const IMAGE_LENGTH = 257;
const BITS_PER_SAMPLE = 258;
// The size of one value of each TIFF field type (BYTE, ASCII, SHORT, LONG,
// RATIONAL, …, LONG8), for the classic TIFF and BigTIFF.
const TYPE_BYTES = {
  1: 1,
  2: 1,
  3: 2,
  4: 4,
  5: 8,
  6: 1,
  7: 1,
  8: 2,
  9: 4,
  10: 8,
  11: 4,
  12: 8,
  16: 8,
  17: 8,
  18: 8,
};
/** No real TIFF has more entries in its first directory. */
const MAX_ENTRIES = 4096;

/**
 * The width, the height and the bits per sample of the first image of a TIFF
 * (classic or BigTIFF, either byte order), or `null` for bytes that are not
 * one or whose header does not read. `read(start, end)` answers the bytes
 * from `start` to `end` included, as a `Buffer` (fewer at the end of the
 * file): the directory may sit anywhere in the file (often at its end, after
 * the image data), so only the header and the directory are read.
 */
export async function readTiffHeader(read) {
  try {
    const head = await read(0, 15);
    if (!head || head.length < 8) return null;
    const little = head[0] === 0x49 && head[1] === 0x49;
    const big = head[0] === 0x4d && head[1] === 0x4d;
    if (!little && !big) return null;
    const u16 = (buffer, at) =>
      little ? buffer.readUInt16LE(at) : buffer.readUInt16BE(at);
    const u32 = (buffer, at) =>
      little ? buffer.readUInt32LE(at) : buffer.readUInt32BE(at);
    const u64 = (buffer, at) =>
      Number(little ? buffer.readBigUInt64LE(at) : buffer.readBigUInt64BE(at));
    const magic = u16(head, 2);
    const bigTiff = magic === 43;
    if (magic !== 42 && !bigTiff) return null;
    if (bigTiff && head.length < 16) return null;
    const directory = bigTiff ? u64(head, 8) : u32(head, 4);
    const countBytes = bigTiff ? 8 : 2;
    const entryBytes = bigTiff ? 20 : 12;
    const counted = await read(directory, directory + countBytes - 1);
    if (!counted || counted.length < countBytes) return null;
    const entries = bigTiff ? u64(counted, 0) : u16(counted, 0);
    if (!entries || entries > MAX_ENTRIES) return null;
    const table = await read(
      directory + countBytes,
      directory + countBytes + entries * entryBytes - 1,
    );
    if (!table || table.length < entries * entryBytes) return null;
    const found = {};
    for (let index = 0; index < entries; index += 1) {
      const at = index * entryBytes;
      const tag = u16(table, at);
      if (![IMAGE_WIDTH, IMAGE_LENGTH, BITS_PER_SAMPLE].includes(tag)) continue;
      const type = u16(table, at + 2);
      const values = bigTiff ? u64(table, at + 4) : u32(table, at + 4);
      const valueAt = at + (bigTiff ? 12 : 8);
      const size = TYPE_BYTES[type];
      if (!size || !values) continue;
      // The first value: inline when every value fits the field, else at
      // the offset the field holds.
      const inline = size * values <= (bigTiff ? 8 : 4);
      let source = table;
      let offset = valueAt;
      if (!inline) {
        const pointer = bigTiff ? u64(table, valueAt) : u32(table, valueAt);
        source = await read(pointer, pointer + size - 1);
        offset = 0;
        if (!source || source.length < size) continue;
      }
      const value =
        size === 2
          ? u16(source, offset)
          : size === 4
            ? u32(source, offset)
            : size === 8 && type === 16
              ? u64(source, offset)
              : size === 1
                ? source[offset]
                : null;
      if (Number.isInteger(value) && value > 0) found[tag] = value;
    }
    const width = found[IMAGE_WIDTH] ?? null;
    const height = found[IMAGE_LENGTH] ?? null;
    if (!width || !height) return null;
    const bitDepth = found[BITS_PER_SAMPLE] ?? null;
    return {
      width,
      height,
      bitDepth: bitDepth && bitDepth <= 64 ? bitDepth : null,
    };
  } catch {
    return null;
  }
}

/** The bytes of a readable stream, as one `Buffer`. */
async function bytesOf(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

/**
 * What the service reads of a stored file attached to a capture: its type
 * from its bytes (`image/tiff`, else `application/octet-stream`) and, for a
 * TIFF, its width, height and bits per sample. `store` is the capture store
 * (`head`, `read`); never throws, a file it cannot read is of unknown type.
 */
export async function describeAttachmentFile(store, reference) {
  const unknown = {
    contentType: UNKNOWN_CONTENT_TYPE,
    width: null,
    height: null,
    bitDepth: null,
  };
  try {
    const head = await store.head(reference, 16);
    if (!head || head.length < 4) return unknown;
    const tiff =
      (head[0] === 0x49 && head[1] === 0x49) ||
      (head[0] === 0x4d && head[1] === 0x4d);
    if (!tiff) return unknown;
    const header = await readTiffHeader(async (start, end) => {
      const found = await store.read(reference, { start, end });
      return found ? await bytesOf(found.stream) : null;
    });
    if (!header) return { ...unknown, contentType: "image/tiff" };
    return { contentType: "image/tiff", ...header };
  } catch {
    return unknown;
  }
}
