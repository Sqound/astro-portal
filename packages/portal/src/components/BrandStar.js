import {
  BRAND_GEOMETRY,
  BRAND_GOLD,
  brandLoaderParts,
} from "portal/brand-mark.js";

// The figure of the brand without its tile, still, for the front of a label:
// the ring cut by the star, tilted, in the gold of the brand whatever the
// state of the label (the night filter of the page turns it red like the rest).
// Decorative: the label next to it is what is announced.

const G = BRAND_GEOMETRY;
const LONG = [0, 90, 180, 270];

export function BrandStar({ className = "brand-star" }) {
  return (
    <svg
      className={className}
      viewBox="-80 -80 160 160"
      fill={BRAND_GOLD}
      aria-hidden="true"
      focusable="false"
    >
      <mask
        id="brand-star-cut"
        maskUnits="userSpaceOnUse"
        x="-80"
        y="-80"
        width="160"
        height="160"
      >
        <rect x="-80" y="-80" width="160" height="160" fill="#fff" />
        <g
          transform={`rotate(${G.tilt})`}
          fill="#000"
          stroke="#000"
          strokeWidth={G.cut * 2}
          strokeLinejoin="round"
        >
          {LONG.map((angle) => (
            <path
              key={angle}
              d={brandLoaderParts.long}
              transform={`rotate(${angle})`}
            />
          ))}
        </g>
      </mask>
      <circle
        r={G.ringRadius}
        fill="none"
        stroke={BRAND_GOLD}
        strokeWidth={G.ringStroke}
        mask="url(#brand-star-cut)"
      />
      <g transform={`rotate(${G.tilt})`}>
        {Array.from({ length: 8 }, (_, index) => (
          <path
            key={index}
            d={index % 2 === 0 ? brandLoaderParts.long : brandLoaderParts.short}
            transform={`rotate(${index * 45})`}
          />
        ))}
        <circle r={G.core} />
      </g>
    </svg>
  );
}
