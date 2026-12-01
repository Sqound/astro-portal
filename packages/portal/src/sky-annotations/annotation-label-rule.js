/**
 * The rule of the sky annotations' labels, common to every image of the sky
 * that is named: the phone's gallery viewer, the image of a smart telescope,
 * the annotated camera view, and this web page's `PlateOverlay`. The phone
 * app's implementation and this file are one specification in two languages: `packages/astro-contracts/fixtures/
 * annotations/label-rule-cases.json` holds the cases both read, and each side's
 * test replays them — change a function here, change its twin in the app.
 *
 * 1. **Who is named first.** A star with a proper name before a catalogue
 *    designation (« HD 23232 », « 18 Tau »); at equal standing the brightest
 *    first; the capture's own target is never lost (`annotationLabelOrder`).
 * 2. **Never one over the other.** A label lies around its marker (the eight
 *    places below), over no marker, no stroke and no other label; its stroke
 *    crosses no other and runs through no label, not even its own; with no
 *    free place the least important label is dropped (`layoutSkyAnnotations`).
 * 3. **The small rings are capped.** The stars without a label keep a small
 *    ring, the brightest first, never on a label or a stroke, never two
 *    touching, at most 40 at the fit, × the square root of the zoom, up to
 *    120 (`annotationThinRings`, `annotationSmallRingBudget`).
 * 4. **Contours that nearly coincide are not stacked.** Of two objects whose
 *    contours cover nearly the same disc only the better known is kept (the
 *    target, then Messier, NGC, IC, the others) and the other loses its ring
 *    and its name (`annotationContoursKept`).
 *
 * Pure geometry, no DOM, no clock. Points are `{ x, y }`, rectangles
 * `{ left, top, right, bottom }` (the cases write them `[left, top, width,
 * height]`), in the one unit of the call (image pixels).
 */

import { normalized } from "../format.js";

// ---------------------------------------------------------------- geometry

export const point = (x, y) => ({ x, y });
export const rectLTWH = (left, top, width, height) => ({
  left,
  top,
  right: left + width,
  bottom: top + height,
});
/** The square around a circle. */
export const rectFromCircle = (centre, radius) => ({
  left: centre.x - radius,
  top: centre.y - radius,
  right: centre.x + radius,
  bottom: centre.y + radius,
});
export const rectInflate = (rect, delta) => ({
  left: rect.left - delta,
  top: rect.top - delta,
  right: rect.right + delta,
  bottom: rect.bottom + delta,
});
/** Two rectangles that only touch by an edge do not overlap. */
export const rectOverlaps = (a, b) =>
  !(
    a.right <= b.left ||
    b.right <= a.left ||
    a.bottom <= b.top ||
    b.bottom <= a.top
  );
/** The left and top edges belong to the rectangle, the right and bottom do not. */
export const rectContains = (rect, at) =>
  at.x >= rect.left &&
  at.x < rect.right &&
  at.y >= rect.top &&
  at.y < rect.bottom;
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

// --------------------------------------------------------------- the order

/**
 * The order in which labels are laid: the items with a proper name (`named`)
 * first, then the others; within each, the brightest first (the smaller of
 * `magnitudes`); the given order breaks the ties (and stands for the
 * brightness when `magnitudes` is absent). The indices of `named`, in that
 * order.
 */
export function annotationLabelOrder(named, { magnitudes = null } = {}) {
  const order = named.map((_, index) => index);
  order.sort((a, b) => {
    if (named[a] !== named[b]) return named[a] ? -1 : 1;
    if (magnitudes) {
      const byLight = magnitudes[a] - magnitudes[b];
      if (byLight !== 0) return byLight < 0 ? -1 : 1;
    }
    return a - b;
  });
  return order;
}

const CATALOGUE_NUMBER =
  /^(HD|HIP|HR|SAO|TYC|BD|CD|CPD|GSC|GJ|Gliese|PPM|UCAC\d?)\b/i;
const FLAMSTEED = /^\d+\s*[A-Z][a-z]{2}$/;
const BAYER =
  /^(\d+)?(Alp|Bet|Gam|Del|Eps|Zet|Eta|The|Iot|Kap|Lam|Mu|Nu|Xi|Omi|Pi|Rho|Sig|Tau|Ups|Phi|Chi|Psi|Ome)(\d*)?([A-Z][a-z]{2})$/;

/**
 * Whether a star's label is a proper name (« Alcyone »), not a catalogue
 * designation (« HD 23753 », « 18 Tau », « 29AlpAnd », « Nu And »).
 */
export function skyStarHasProperName(value) {
  const label = String(value ?? "")
    .trim()
    .replace(/\s+/g, " ");
  if (!label) return false;
  if (CATALOGUE_NUMBER.test(label)) return false;
  const packed = label.replaceAll(" ", "");
  if (FLAMSTEED.test(label) || FLAMSTEED.test(packed)) return false;
  if (BAYER.test(packed)) return false;
  return true;
}

const GREEK_LETTERS = {
  Alp: "α",
  Bet: "β",
  Gam: "γ",
  Del: "δ",
  Eps: "ε",
  Zet: "ζ",
  Eta: "η",
  The: "θ",
  Iot: "ι",
  Kap: "κ",
  Lam: "λ",
  Mu: "μ",
  Nu: "ν",
  Xi: "ξ",
  Omi: "ο",
  Pi: "π",
  Rho: "ρ",
  Sig: "σ",
  Tau: "τ",
  Ups: "υ",
  Phi: "φ",
  Chi: "χ",
  Psi: "ψ",
  Ome: "ω",
};
const SUPERSCRIPTS = ["⁰", "¹", "²", "³", "⁴", "⁵", "⁶", "⁷", "⁸", "⁹"];

/** The Bayer abbreviation of the HYG catalogue written with its Greek letter. */
export function formatStarLabel(value) {
  const label = String(value || "")
    .trim()
    .replace(/\s+/g, " ");
  const match = label.match(BAYER);
  if (!match) return label;
  const [, flamsteed = "", greek, component = "", constellation] = match;
  const suffix = [...component]
    .map((digit) => SUPERSCRIPTS[Number(digit)] || digit)
    .join("");
  return [flamsteed, `${GREEK_LETTERS[greek]}${suffix}`, constellation]
    .filter(Boolean)
    .join(" ");
}

/** A designation folded to compare « M 31 », « m31 » and « M-31 ». */
export const catalogueKey = (value) =>
  normalized(value).replace(/[\s._-]/g, "");

// ------------------------------------------------------ the small rings

/** The small rings a view at the fit may carry. */
export const SMALL_RINGS_AT_FIT = 40;

/**
 * How many small rings a view at `zoom` (1: the image fitted) may carry: they
 * follow the zoom as the labels do, up to 120.
 */
export const annotationSmallRingBudget = (zoom) =>
  clamp(
    Math.round(SMALL_RINGS_AT_FIT * Math.sqrt(Math.max(1, zoom))),
    SMALL_RINGS_AT_FIT,
    120,
  );

/**
 * The thin rings of the marks without a label, kept in their order (the
 * brightest first): a ring of `radius` at `at[i]` is drawn only when `free`
 * lets it, when it touches none of `labels`, when no ring already kept lies
 * closer than `spacing` (a `kept` one, labelled, closer than `keptSpacing`:
 * its ring is larger), and while fewer than `budget` are kept. The indices
 * of `at` kept.
 */
export function annotationThinRings(
  at,
  {
    radius,
    budget,
    labels = [],
    kept = [],
    spacing = null,
    keptSpacing = null,
    free = null,
  },
) {
  const gap = spacing ?? radius * 2 + 2;
  const keptGap = keptSpacing ?? gap;
  const drawn = [];
  const out = [];
  for (let i = 0; i < at.length && out.length < budget; i += 1) {
    if (free && !free(i)) continue;
    const ring = rectFromCircle(at[i], radius + 1.5);
    if (labels.some((rect) => rectOverlaps(rect, ring))) continue;
    if (kept.some((other) => distance(other, at[i]) < keptGap)) continue;
    if (drawn.some((other) => distance(other, at[i]) < gap)) continue;
    drawn.push(at[i]);
    out.push(i);
  }
  return out;
}

// ------------------------------------------------------------ the contours

/**
 * How well known a deep-sky object is, from its label: 0 for the Messier
 * objects, 1 for the NGC, 2 for the IC, 3 for any other catalogue (LBN, Sh2,
 * vdB…). The smaller, the better known.
 */
export function annotationObjectFame(label) {
  const text = String(label ?? "")
    .trim()
    .toUpperCase();
  if (/^M\s?\d/.test(text)) return 0;
  if (text.startsWith("NGC")) return 1;
  if (text.startsWith("IC")) return 2;
  return 3;
}

/**
 * The share of the smaller of two discs that the larger covers (0: apart, 1:
 * the smaller lies wholly inside the larger).
 */
export function annotationDiscOverlap(a, ra, b, rb) {
  const d = distance(a, b);
  if (ra <= 0 || rb <= 0) return 0;
  if (d >= ra + rb) return 0;
  const small = ra < rb ? ra : rb;
  const large = ra < rb ? rb : ra;
  let inter;
  if (d <= large - small) {
    inter = Math.PI * small * small;
  } else {
    const a1 = Math.acos(
      clamp((d * d + ra * ra - rb * rb) / (2 * d * ra), -1, 1),
    );
    const a2 = Math.acos(
      clamp((d * d + rb * rb - ra * ra) / (2 * d * rb), -1, 1),
    );
    inter =
      ra * ra * a1 +
      rb * rb * a2 -
      0.5 *
        Math.sqrt(
          Math.max(
            0,
            (-d + ra + rb) * (d + ra - rb) * (d - ra + rb) * (d + ra + rb),
          ),
        );
  }
  return inter / (Math.PI * small * small);
}

/** Two contours are taken for one when the larger covers this share of the smaller... */
export const ANNOTATION_CONTOUR_OVERLAP = 0.8;
/**
 * ...and the smaller is at least this fraction of the larger's radius: a small
 * object inside a large one (IC 349 in the Pleiades) keeps its own contour.
 */
export const ANNOTATION_CONTOUR_SIZE_RATIO = 0.6;

/**
 * The contours drawn of `contours` (`{ at, radius, fame, magnitude, target }`):
 * the target first, then the better known, then the brightest; a contour that
 * nearly coincides with one already kept is left out. The indices kept, in
 * that order.
 */
export function annotationContoursKept(contours) {
  const order = contours.map((_, index) => index);
  order.sort((a, b) => {
    const c = contours[a];
    const d = contours[b];
    if (Boolean(c.target) !== Boolean(d.target)) return c.target ? -1 : 1;
    if (c.fame !== d.fame) return c.fame < d.fame ? -1 : 1;
    const byLight = (c.magnitude ?? 99) - (d.magnitude ?? 99);
    if (byLight !== 0) return byLight < 0 ? -1 : 1;
    return a - b;
  });
  const kept = [];
  for (const i of order) {
    const c = contours[i];
    const same = kept.some((k) => {
      const o = contours[k];
      const small = Math.min(c.radius, o.radius);
      const large = Math.max(c.radius, o.radius);
      return (
        small >= large * ANNOTATION_CONTOUR_SIZE_RATIO &&
        annotationDiscOverlap(c.at, c.radius, o.at, o.radius) >=
          ANNOTATION_CONTOUR_OVERLAP
      );
    });
    if (!same) kept.push(i);
  }
  return kept;
}

/**
 * Whether `rect` crosses the outline of the circle of `radius` around
 * `centre` (a dotted contour): a rectangle lying wholly inside or wholly
 * outside it does not; `pad` widens the stroke.
 */
export function annotationRectCrossesCircle(rect, centre, radius, pad = 2) {
  if (radius <= 0) return false;
  const nearest = {
    x: clamp(centre.x, rect.left, rect.right),
    y: clamp(centre.y, rect.top, rect.bottom),
  };
  const near = distance(nearest, centre);
  let far = 0;
  for (const corner of [
    point(rect.left, rect.top),
    point(rect.right, rect.top),
    point(rect.left, rect.bottom),
    point(rect.right, rect.bottom),
  ])
    far = Math.max(far, distance(corner, centre));
  return near <= radius + pad && far >= radius - pad;
}

/**
 * The index of the first ring of `rings` (`{ centre, radius }`) that the star
 * at `at` lies inside, so that its label is laid around that ring rather than
 * over it; `null` when it lies in none.
 */
export function annotationHostRing(at, rings) {
  for (let i = 0; i < rings.length; i += 1)
    if (distance(at, rings[i].centre) <= rings[i].radius) return i;
  return null;
}

// ----------------------------------------------------------------- strokes

/**
 * Whether the segment from `a` to `b` passes through `rect` (the thin line
 * from a mark to its label never crosses another label).
 */
export function annotationSegmentHitsRect(a, b, rect) {
  if (rectContains(rect, a) || rectContains(rect, b)) return true;
  let t0 = 0;
  let t1 = 1;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  for (const [p, q] of [
    [-dx, a.x - rect.left],
    [dx, rect.right - a.x],
    [-dy, a.y - rect.top],
    [dy, rect.bottom - a.y],
  ]) {
    if (p === 0) {
      if (q < 0) return false;
      continue;
    }
    const t = q / p;
    if (p < 0) {
      if (t > t1) return false;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return false;
      if (t < t1) t1 = t;
    }
  }
  return t0 <= t1;
}

/**
 * Whether the segments `a1`–`a2` and `b1`–`b2` cross (two strokes from a mark
 * to its label never make an X). Segments that only share an end do not
 * cross.
 */
export function annotationSegmentsCross(a1, a2, b1, b2) {
  const side = (p, q, r) =>
    (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const d1 = side(b1, b2, a1);
  const d2 = side(b1, b2, a2);
  const d3 = side(a1, a2, b1);
  const d4 = side(a1, a2, b2);
  return (
    ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) &&
    ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))
  );
}

/**
 * Where the line from the marker at (`px`, `py`) ends on the label box: the
 * box's edge that faces it, at the box's mid-height; for a box above or below
 * the marker, the nearest point of its lower or upper edge, so that the line
 * never runs through its own label.
 */
export function skyAnnotationLineEnd(px, py, x, y, width, height) {
  if (px >= x && px <= x + width) return { x: px, y: py < y ? y : y + height };
  return { x: x > px ? x : x + width, y: y + height / 2 };
}

// ------------------------------------------------------------------ layout

/** The eight places of a label around its marker, in screen pixels. */
export const ANNOTATION_OFFSETS = [
  [30, -24],
  [30, 24],
  [-30, -24],
  [-30, 24],
  [42, 0],
  [-42, 0],
  [0, -38],
  [0, 38],
];

const labelOf = (item) => item.name || item.names?.[0] || "";
const isStar = (item) => item.type === "bright";
const byRadiusDesc = (left, right) => (right.radius || 0) - (left.radius || 0);
const byLightAsc = (left, right) => left.vmag - right.vmag;

/** The first item of each label, the one `compare` prefers when two share a key. */
function uniqueByLabel(items, labelFor, compare) {
  const unique = new Map();
  for (const item of items) {
    const key = catalogueKey(labelFor(item));
    if (!key) continue;
    const previous = unique.get(key);
    if (!previous || compare(item, previous) < 0) unique.set(key, item);
  }
  return [...unique.values()];
}

/**
 * The annotations to draw and a place for each label. `annotations` are the
 * service's (`{ type: "ngc" | "bright", names, name, pixelx, pixely, radius,
 * vmag }`) in the pixels of a `imageWidth` × `imageHeight` image; `target`
 * (`{ objects, localizedAliases, title }`) finds the capture's own object;
 * `scale` is the number of screen pixels per image pixel (the viewer's zoom
 * included), `zoom` the viewer's zoom above the fit (1 at the fit), which
 * sets how many small rings are kept. Sizes the eye reads (the marker, the
 * label's distance) are fixed on the screen: they are divided by `scale`.
 *
 * Returns `{ labels, points }`: `labels` the placed annotations (the marker
 * at `annotation.pixelx`, `pixely`; the box `x`, `y`, `width`, `height`;
 * `markerRadius`, `fontSize`, `lineEnd`, `primary`, `label`), `points` the
 * stars to draw as small rings.
 */
export function layoutSkyAnnotations({
  annotations,
  imageWidth,
  imageHeight,
  target = {},
  magnitude,
  scale,
  zoom = 1,
  objectLabel = "",
}) {
  const empty = { labels: [], points: [] };
  if (!(scale > 0) || !Number.isFinite(scale)) return empty;
  const edgeMargin = 8 / scale;
  const inFrame = annotations.filter(
    (item) =>
      item.pixelx >= edgeMargin &&
      item.pixelx <= imageWidth - edgeMargin &&
      item.pixely >= edgeMargin &&
      item.pixely <= imageHeight - edgeMargin,
  );
  const wanted = new Set(
    [...(target.objects || []), ...(target.localizedAliases || [])].map(
      catalogueKey,
    ),
  );
  const at = (item) => point(item.pixelx, item.pixely);
  const objects = uniqueByLabel(
    inFrame.filter((item) => item.type === "ngc"),
    labelOf,
    byRadiusDesc,
  );
  const primaryCandidate = objects.find((item) =>
    item.names?.some((name) => wanted.has(catalogueKey(name))),
  );
  // Two contours that nearly coincide are one: the better known keeps its
  // ring and its name, the other loses both.
  const keptContours = new Set(
    annotationContoursKept(
      objects.map((item) => ({
        at: at(item),
        radius: item.radius || 0,
        fame: annotationObjectFame(labelOf(item)),
        magnitude: null,
        target: item === primaryCandidate,
      })),
    ).map((index) => objects[index]),
  );
  const primary = primaryCandidate;
  const secondaryObjects = objects
    .filter(
      (item) =>
        keptContours.has(item) &&
        item !== primary &&
        (!primary || distance(at(item), at(primary)) >= 125 / scale),
    )
    .sort(byRadiusDesc)
    .slice(0, 2);

  const shownStars = inFrame.filter(
    (item) =>
      isStar(item) && Number.isFinite(item.vmag) && item.vmag <= magnitude,
  );
  // The stars with a label (their name or catalogue number) are written, the
  // proper names first, the brightest first within each; the others — and a
  // star whose label repeats one already written — are small rings.
  const labelled = shownStars.filter((item) => labelOf(item));
  const nameless = shownStars.filter((item) => !labelOf(item));
  const unique = uniqueByLabel(
    labelled,
    (item) => formatStarLabel(labelOf(item)),
    byLightAsc,
  ).sort(byLightAsc);
  const uniqueSet = new Set(unique);
  const repeated = labelled.filter((item) => !uniqueSet.has(item));
  const stars = annotationLabelOrder(
    unique.map((item) => skyStarHasProperName(labelOf(item))),
  ).map((index) => unique[index]);

  const candidates = [
    ...(primary ? [{ item: primary, primary: true }] : []),
    ...secondaryObjects.map((item) => ({ item, primary: false })),
    ...stars.map((item) => ({ item, primary: false })),
  ];

  const labels = [];
  const padding = 5 / scale;
  // What is drawn already: the boxes, the markers and the lines. A label
  // covers no marker but its own and is crossed by no line; its own line
  // crosses no label; its marker lies under no label.
  const boxes = [];
  const markers = [];
  const lines = [];
  // Where the marks still to come lie: a label keeps off them when another
  // place is free, so that a brighter star's name does not take the place of
  // a fainter one's mark.
  const marksAt = candidates.map(({ item }) => at(item));
  const marksNamed = candidates.map(
    ({ item }) => !isStar(item) || skyStarHasProperName(labelOf(item)),
  );
  const dropped = [];
  for (let index = 0; index < candidates.length; index += 1) {
    const { item, primary: isPrimary } = candidates[index];
    const label = isPrimary
      ? target.objects?.[0] || target.title || item.names?.[0]
      : isStar(item)
        ? formatStarLabel(labelOf(item))
        : labelOf(item) || objectLabel;
    if (!label) continue;
    const font = isPrimary ? 16 : 12;
    const width = Math.max(
      72 / scale,
      (Array.from(label).length * font * 0.72 + 18) / scale,
    );
    const height = (font + 10) / scale;
    const markerRadius = (isPrimary ? 13 : isStar(item) ? 3 : 8) / scale;
    const here = at(item);
    const marker = rectFromCircle(here, markerRadius + 2 / scale);
    if (boxes.some((box) => rectOverlaps(box, marker))) {
      if (isStar(item)) dropped.push(item);
      continue;
    }
    // Of the places free (inside the image, over no label, no marker and no
    // line, its own line over no label and across no line), the one that
    // covers the fewest marks still to come with a name (an object, a proper
    // name), then the fewest marks to come at all, then the first in the
    // order of the places.
    let best = null;
    for (const [ox, oy] of ANNOTATION_OFFSETS) {
      const dx = ox / scale;
      const dy = oy / scale;
      const rect = rectLTWH(
        dx < 0 ? item.pixelx + dx - width : item.pixelx + dx,
        item.pixely + dy - height / 2,
        width,
        height,
      );
      if (
        rect.left < padding ||
        rect.top < padding ||
        rect.right > imageWidth - padding ||
        rect.bottom > imageHeight - padding
      )
        continue;
      if (boxes.some((box) => rectOverlaps(rectInflate(box, 8 / scale), rect)))
        continue;
      const end = skyAnnotationLineEnd(
        item.pixelx,
        item.pixely,
        rect.left,
        rect.top,
        width,
        height,
      );
      const clear = 2 / scale;
      const free =
        !markers.some((m) =>
          rectOverlaps(
            rectInflate(rect, clear),
            rectFromCircle(m.at, m.radius),
          ),
        ) &&
        !lines.some(([from, to]) =>
          annotationSegmentHitsRect(from, to, rectInflate(rect, clear)),
        ) &&
        !boxes.some((box) =>
          annotationSegmentHitsRect(here, end, rectInflate(box, clear)),
        ) &&
        !lines.some(([from, to]) =>
          annotationSegmentsCross(here, end, from, to),
        );
      if (!free) continue;
      // A mark to come is covered when its marker and the 2 px kept around a
      // marker would touch the label, with room to spare.
      const reach = rectInflate(rect, 8 / scale);
      let named = 0;
      let any = 0;
      for (let k = index + 1; k < marksAt.length; k += 1) {
        if (!rectContains(reach, marksAt[k])) continue;
        any += 1;
        if (marksNamed[k]) named += 1;
      }
      if (
        !best ||
        named < best.named ||
        (named === best.named && any < best.any)
      )
        best = { rect, end, named, any };
      if (named === 0 && any === 0) break;
    }
    if (!best) {
      if (isStar(item)) dropped.push(item);
      continue;
    }
    boxes.push(best.rect);
    markers.push({ at: here, radius: markerRadius });
    lines.push([here, best.end]);
    labels.push({
      annotation: item,
      label,
      primary: isPrimary,
      x: best.rect.left,
      y: best.rect.top,
      width,
      height,
      markerRadius,
      fontSize: font / scale,
      lineEnd: best.end,
    });
  }

  // The small rings: the stars without a label, those whose label was
  // repeated and those that found no place, the brightest first, capped by
  // the zoom, never on a label nor on a ring, never two touching. Worked in
  // screen pixels, the unit of the 4 px ring.
  const ringCandidates = [...nameless, ...repeated, ...dropped].sort(
    byLightAsc,
  );
  const onScreen = (value) => point(value.x * scale, value.y * scale);
  const rectOnScreen = (rect) => ({
    left: rect.left * scale,
    top: rect.top * scale,
    right: rect.right * scale,
    bottom: rect.bottom * scale,
  });
  const keptIndices = annotationThinRings(
    ringCandidates.map((item) => onScreen(at(item))),
    {
      radius: 4,
      budget: annotationSmallRingBudget(zoom),
      labels: [
        ...boxes,
        ...labels.map((item) =>
          rectFromCircle(at(item.annotation), item.markerRadius + 2 / scale),
        ),
      ].map(rectOnScreen),
      kept: labels.map((item) => onScreen(at(item.annotation))),
      spacing: 10,
      keptSpacing: 3 + 4 + 3,
      // Nor on a stroke from a mark to its label.
      free: (index) => {
        const ring = rectFromCircle(
          at(ringCandidates[index]),
          (4 + 1.5) / scale,
        );
        return !lines.some(([from, to]) =>
          annotationSegmentHitsRect(from, to, ring),
        );
      },
    },
  );
  return { labels, points: keptIndices.map((index) => ringCandidates[index]) };
}
