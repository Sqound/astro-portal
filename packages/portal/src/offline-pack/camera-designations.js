/**
 * IDENTIFY-DESIGNATIONS-02 — the deep designations of the offline pack's
 * `camera-catalogue` component (second file, `designations.bin`, next to the
 * Tycho-2 cone that brings the faint stars of a telescope image): the Henry
 * Draper number (HD, and HDE for the extension) and the SAO number of the
 * stars between magnitude 8.3 and about 11, with their J2000 position and
 * magnitude, so that the phone can name a star of its images that the
 * embedded table (HYG, to 8.5) does not know.
 *
 * Sources (VizieR, fetched from a mirror and pinned by SHA-256,
 * `scripts/cds-pinned-fetch.mjs`):
 *
 * - `I/131A` the SAO Star Catalog J2000 (SAO Staff 1966; USNO, ADC 1990): the
 *   258 997 stars to about magnitude 10 with their HD or HDE number and
 *   accurate J2000 positions (the HD catalogue's own positions are B1900 to
 *   the arc-minute: useless to name a star of a 1.3° field);
 * - `III/182` the Henry Draper Extension Charts (Nesterov et al. 1995): the
 *   86 933 stars HDE 272151 to 359083 (magnitude 10 to 11) with accurate J2000
 *   positions from the Astrographic Catalogue.
 *
 * Neither ReadMe publishes a licence; both files come from the NASA/ADC
 * collection of the CDS. The component says so (`designations.license`)
 * instead of inventing one. Nothing is made up here: a number is written only
 * if the source gives it, and an HD number carried by two stars (components of
 * a multiple) is written on neither.
 *
 * Layout `PSDD` version 1, little endian, stars sorted by right ascension:
 *
 *   header, 16 bytes: `PSDD`, version (uint8), 3 reserved bytes, star count
 *     (uint32 at 8), the faintest magnitude × 100 (int16 at 12), 2 reserved
 *   stars, 13 bytes each: right ascension (uint24, 1e-4°), declination + 90°
 *     (uint24, 1e-4°), magnitude + 2 (uint8, tenths), HD (uint24, 0 = none),
 *     SAO (uint24, 0 = none)
 */

export const starDesignationsFileName = "designations.bin";
/** The provenance the build script writes next to the designations. */
export const starDesignationsSourceFileName = "designations-source.json";
export const starDesignationsMagic = "PSDD";
export const starDesignationsHeaderBytes = 16;
export const starDesignationsStarBytes = 13;
/**
 * The brightest star written: HYG (to 8.5) names the stars above it; the
 * 0.2 magnitude of overlap covers the two catalogues' magnitudes.
 */
export const starDesignationsBrightLimit = 8.3;
export const starDesignationsAttribution =
  "SAO Star Catalog J2000 (SAO Staff 1966; USNO, ADC 1990), CDS I/131A; Henry Draper Extension Charts (Nesterov et al. 1995), CDS III/182";
export const starDesignationsLicense =
  "aucune licence explicite n'est publiée pour ces versions (fichiers de l'ADC de la NASA via le CDS) ; positions et numéros publiés en 1966 et 1995";

function field(line, from, to) {
  const text = line.slice(from - 1, to).trim();
  return text === "" ? Number.NaN : Number(text);
}

function sexagesimal(sign, whole, minutes, seconds) {
  const value = whole + minutes / 60 + seconds / 3600;
  return sign === "-" ? -value : value;
}

/**
 * The stars of the SAO catalogue (`sao.dat`, 204-character records) as
 * `{ ra, dec, mag, hd, sao }`: J2000 position, the visual magnitude (the
 * photographic one when the visual is unknown), the HD or HDE number or
 * `0`, brighter than [limit] left out. Deleted entries are ignored.
 *
 * @param {string} text
 * @param {{ brightLimit?: number }} [options]
 */
export function saoDesignationStars(
  text,
  { brightLimit = starDesignationsBrightLimit } = {},
) {
  const stars = [];
  for (const line of text.split("\n")) {
    if (line.length < 177) continue;
    if (line[6] === "D") continue;
    const sao = field(line, 1, 6);
    const visual = field(line, 81, 84);
    const photographic = field(line, 77, 80);
    const mag =
      Number.isFinite(visual) && visual < 99
        ? visual
        : Number.isFinite(photographic) && photographic < 99
          ? photographic
          : Number.NaN;
    const hours = field(line, 151, 152);
    const minutes = field(line, 153, 154);
    const seconds = field(line, 155, 160);
    const degrees = field(line, 169, 170);
    const arcminutes = field(line, 171, 172);
    const arcseconds = field(line, 173, 177);
    if (
      !Number.isFinite(sao) ||
      !Number.isFinite(mag) ||
      ![hours, minutes, seconds, degrees, arcminutes, arcseconds].every(
        Number.isFinite,
      )
    )
      continue;
    if (mag < brightLimit) continue;
    const hdText = line.slice(117, 123).trim();
    const hd = /^\d+$/.test(hdText) ? Number(hdText) : 0;
    stars.push({
      ra: sexagesimal("+", hours, minutes, seconds) * 15,
      dec: sexagesimal(line[167], degrees, arcminutes, arcseconds),
      mag,
      hd,
      sao,
    });
  }
  return stars;
}

/**
 * The stars of the Henry Draper Extension Charts (`catalog.dat`, 67-character
 * records) as `{ ra, dec, mag, hd, sao: 0 }`. The magnitude is the
 * Astrographic Catalogue's B or the Guide Star Catalogue's V. Left out: the
 * positions of source `M` (miscellaneous) and `V` (variables found only in the
 * general catalogue of variable stars), too coarse to name a star of an
 * image, and the components of a multiple (a letter after the number), which
 * share one HD number.
 *
 * @param {string} text
 */
export function hdecDesignationStars(text) {
  const stars = [];
  for (const line of text.split("\n")) {
    if (line.length < 43) continue;
    const hd = field(line, 1, 6);
    const mag = field(line, 14, 17);
    const source = line[18];
    const hours = field(line, 21, 22);
    const minutes = field(line, 24, 25);
    const seconds = field(line, 27, 31);
    const degrees = field(line, 34, 35);
    const arcminutes = field(line, 37, 38);
    const arcseconds = field(line, 40, 43);
    if (
      !Number.isFinite(hd) ||
      !Number.isFinite(mag) ||
      ![hours, minutes, seconds, degrees, arcminutes, arcseconds].every(
        Number.isFinite,
      )
    )
      continue;
    if (source === "M" || source === "V") continue;
    if (line[6].trim() !== "") continue;
    stars.push({
      ra: sexagesimal("+", hours, minutes, seconds) * 15,
      dec: sexagesimal(line[32], degrees, arcminutes, arcseconds),
      mag,
      hd,
      sao: 0,
    });
  }
  return stars;
}

/**
 * The stars of both sources as one list, without a repeated HD number: a
 * star of the two files is written once (the SAO entry, which carries both
 * numbers), and an HD number that two entries carry is kept on neither (the
 * SAO number then names them). Sorted by right ascension, then declination.
 *
 * @param {{ ra: number, dec: number, mag: number, hd: number, sao: number }[]} sao
 * @param {{ ra: number, dec: number, mag: number, hd: number, sao: number }[]} hdec
 */
export function mergeDesignationStars(sao, hdec) {
  const inSao = new Set(
    sao.filter((star) => star.hd > 0).map((star) => star.hd),
  );
  const stars = [...sao, ...hdec.filter((star) => !inSao.has(star.hd))];
  const count = new Map();
  for (const star of stars)
    if (star.hd > 0) count.set(star.hd, (count.get(star.hd) ?? 0) + 1);
  const named = stars
    .map((star) => ({ ...star, hd: count.get(star.hd) > 1 ? 0 : star.hd }))
    .filter((star) => star.hd > 0 || star.sao > 0);
  named.sort((a, b) => a.ra - b.ra || a.dec - b.dec || a.sao - b.sao);
  return named;
}

function writeUint24(buffer, value, at) {
  buffer[at] = value & 255;
  buffer[at + 1] = (value >> 8) & 255;
  buffer[at + 2] = (value >> 16) & 255;
}

/**
 * The `PSDD` bytes of [stars] (any order: they are sorted by their written
 * right ascension, then declination). A position is rounded to 1e-4°
 * (0.36″), a magnitude to a tenth.
 *
 * @param {{ ra: number, dec: number, mag: number, hd: number, sao: number }[]} stars
 */
export function encodeStarDesignations(stars) {
  const rows = stars
    .map((star) => ({
      ra: Math.min(3599999, Math.round((((star.ra % 360) + 360) % 360) * 1e4)),
      dec: Math.max(0, Math.min(1800000, Math.round((star.dec + 90) * 1e4))),
      mag: Math.max(0, Math.min(255, Math.round((star.mag + 2) * 10))),
      hd: star.hd > 0 ? star.hd : 0,
      sao: star.sao > 0 ? star.sao : 0,
    }))
    .sort((a, b) => a.ra - b.ra || a.dec - b.dec || a.sao - b.sao);
  const buffer = Buffer.alloc(
    starDesignationsHeaderBytes + rows.length * starDesignationsStarBytes,
  );
  buffer.write(starDesignationsMagic, 0, "ascii");
  buffer.writeUInt8(1, 4);
  buffer.writeUInt32LE(rows.length, 8);
  const faintest = rows.reduce((most, row) => Math.max(most, row.mag), 0);
  buffer.writeInt16LE(Math.round((faintest / 10 - 2) * 100), 12);
  rows.forEach((row, index) => {
    const at = starDesignationsHeaderBytes + index * starDesignationsStarBytes;
    writeUint24(buffer, row.ra, at);
    writeUint24(buffer, row.dec, at + 3);
    buffer.writeUInt8(row.mag, at + 6);
    writeUint24(buffer, row.hd, at + 7);
    writeUint24(buffer, row.sao, at + 10);
  });
  return buffer;
}

/**
 * The header of [bytes] — `{ stars, magnitudeLimit }` — or `null` when they
 * are not a `PSDD` version 1 file of the right size.
 *
 * @param {Buffer | Uint8Array | null | undefined} bytes
 */
export function starDesignationsHeader(bytes) {
  if (!bytes || bytes.length < starDesignationsHeaderBytes) return null;
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length);
  if (buffer.toString("ascii", 0, 4) !== starDesignationsMagic) return null;
  if (buffer.readUInt8(4) !== 1) return null;
  const stars = buffer.readUInt32LE(8);
  if (
    bytes.length !==
    starDesignationsHeaderBytes + stars * starDesignationsStarBytes
  )
    return null;
  return { stars, magnitudeLimit: buffer.readInt16LE(12) / 100 };
}

/**
 * The stars of [bytes], as `{ ra, dec, mag, hd, sao }` in the file's order
 * (the tests and the validation read them back).
 *
 * @param {Buffer} bytes
 */
export function decodeStarDesignations(bytes) {
  const header = starDesignationsHeader(bytes);
  if (!header) throw new Error("not a PSDD file");
  const read = (at) => bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16);
  const stars = [];
  for (let index = 0; index < header.stars; index += 1) {
    const at = starDesignationsHeaderBytes + index * starDesignationsStarBytes;
    stars.push({
      ra: read(at) / 1e4,
      dec: read(at + 3) / 1e4 - 90,
      mag: bytes[at + 6] / 10 - 2,
      hd: read(at + 7),
      sao: read(at + 10),
    });
  }
  return stars;
}
