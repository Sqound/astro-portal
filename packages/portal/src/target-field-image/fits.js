/**
 * The little of FITS the field image's last recourse needs: one 2-D image
 * in the primary HDU (BITPIX 8, 16, 32, -32 or -64, big-endian, BSCALE and
 * BZERO applied), and the stretch that turns it into grey levels shaped
 * like hips2fits's `asinh` cut of the colour survey.
 *
 * Pure: bytes in, numbers out. No network, no file here.
 */

const blockSize = 2880;
const cardSize = 80;

function headerOf(bytes) {
  const cards = new Map();
  for (let offset = 0; offset + cardSize <= bytes.length; offset += cardSize) {
    const card = bytes.toString("latin1", offset, offset + cardSize);
    const key = card.slice(0, 8).trim();
    if (key === "END")
      return {
        cards,
        dataStart: Math.ceil((offset + cardSize) / blockSize) * blockSize,
      };
    if (card[8] !== "=") continue;
    const raw = card.slice(10).split("/")[0].trim();
    cards.set(key, raw.replace(/^'(.*)'$/, "$1").trim());
  }
  return null;
}

/**
 * The image of a FITS file's primary HDU: `{ width, height, values }`,
 * `values` row by row from the top (FITS stores the bottom row first), or
 * `null` for anything else (no image, a cube, a truncated file).
 */
export function readFitsImage(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < blockSize) return null;
  if (!bytes.toString("latin1", 0, 9).startsWith("SIMPLE  ")) return null;
  const header = headerOf(bytes);
  if (!header) return null;
  const number = (key, fallback) => {
    const value = Number(header.cards.get(key) ?? fallback);
    return Number.isFinite(value) ? value : NaN;
  };
  const bitpix = number("BITPIX");
  const axes = number("NAXIS");
  const width = number("NAXIS1");
  const height = number("NAXIS2");
  const scale = number("BSCALE", 1);
  const zero = number("BZERO", 0);
  const reader = {
    8: [1, (offset) => bytes.readUInt8(offset)],
    16: [2, (offset) => bytes.readInt16BE(offset)],
    32: [4, (offset) => bytes.readInt32BE(offset)],
    [-32]: [4, (offset) => bytes.readFloatBE(offset)],
    [-64]: [8, (offset) => bytes.readDoubleBE(offset)],
  }[bitpix];
  if (!reader || axes !== 2) return null;
  if (!(width > 0 && height > 0 && width * height <= 4096 * 4096)) return null;
  const [size, read] = reader;
  if (header.dataStart + width * height * size > bytes.length) return null;
  const values = new Float32Array(width * height);
  for (let row = 0; row < height; row += 1) {
    const from = header.dataStart + (height - 1 - row) * width * size;
    for (let column = 0; column < width; column += 1)
      values[row * width + column] = read(from + column * size) * scale + zero;
  }
  return { width, height, values };
}

function percentileOf(sorted, fraction) {
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.round(fraction * (sorted.length - 1))),
  );
  return sorted[index];
}

/**
 * The grey levels (0-255, one per pixel) of a photographic plate's image:
 * the sky's background (the median) at `backgroundLevel`, the brightest
 * pixels (the plate's own saturation when it is reached) at white, an
 * `asinh` curve between them, the shape of hips2fits's `stretch=asinh`. A
 * saturated core stays white instead of the noise a min-max stretch makes
 * of it; `null` for an image with no finite pixel or no contrast at all.
 */
export function stretchPlateToGrey(
  { values },
  { backgroundLevel = 28, softening = 12, backgroundCeiling = 0.4 } = {},
) {
  const finite = values.filter(Number.isFinite);
  if (!finite.length) return null;
  const sorted = Float32Array.from(finite).sort();
  const white = sorted[sorted.length - 1];
  // A field filled by a bright nebula has no sky to take the median of:
  // the plate's background is never above `backgroundCeiling` of its
  // brightest pixels (DSS2 red: sky 4 000-7 000, saturation 20 000-27 000).
  const background = Math.min(
    percentileOf(sorted, 0.5),
    white * backgroundCeiling,
  );
  if (!(white > background)) return null;
  const range = white - background;
  const curve = Math.asinh(softening);
  const grey = new Uint8Array(values.length);
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index];
    if (!Number.isFinite(value)) {
      grey[index] = 0;
      continue;
    }
    const share = (value - background) / range;
    const level =
      share <= 0
        ? backgroundLevel * Math.max(0, 1 + share * 4)
        : backgroundLevel +
          (255 - backgroundLevel) * (Math.asinh(share * softening) / curve);
    grey[index] = Math.max(0, Math.min(255, Math.round(level)));
  }
  return grey;
}
