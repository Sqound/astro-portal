"use client";

import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { message } from "portal/i18n.js";
import { layoutSkyAnnotations } from "../../sky-annotations/annotation-label-rule.js";

export const magnitudes = [3.5, 4.5, 5.5, 6.5, 7.5, 8.5, 9.5, 10, 99];

/**
 * A point of the image as it was solved (`x`, `y`, in the pixels of the file
 * before any turn) in the image drawn turned by `orientation` degrees
 * clockwise. `width` and `height` are the sizes of the file as it was solved.
 */
export function turnedPoint(x, y, { width, height }, orientation = 0) {
  if (orientation === 90) return { x: height - y, y: x };
  if (orientation === 180) return { x: width - x, y: height - y };
  if (orientation === 270) return { x: y, y: width - x };
  return { x, y };
}

/**
 * The annotations of an image drawn turned: every point goes through
 * `turnedPoint`, the sizes of the solved file being those of the image shown
 * (`naturalWidth`, `naturalHeight`), swapped back for a quarter turn.
 */
export function turnedAnnotations(
  annotations,
  { naturalWidth, naturalHeight },
  orientation = 0,
) {
  if (![90, 180, 270].includes(orientation)) return annotations;
  const sideways = orientation !== 180;
  const solved = {
    width: sideways ? naturalHeight : naturalWidth,
    height: sideways ? naturalWidth : naturalHeight,
  };
  return annotations.map((item) => {
    const { x, y } = turnedPoint(item.pixelx, item.pixely, solved, orientation);
    return { ...item, pixelx: x, pixely: y };
  });
}

export function PlateOverlay({
  annotations: solvedAnnotations,
  target,
  imageRef,
  canvasRef,
  magnitude,
  locale = "en",
  // The quarter turns the image is drawn with (the owner's « Orientation »).
  orientation = 0,
}) {
  const [geometry, setGeometry] = useState(null);
  // The width of the image's box when it is fitted: the zoom is its ratio to
  // it (the viewer's zoom, `ImageZoom.js`, sizes the box itself).
  const fittedWidth = useRef(0);
  useLayoutEffect(() => {
    let frameId;
    const sync = () => {
      const image = imageRef.current,
        canvas = canvasRef.current;
      if (!image?.naturalWidth || !canvas) return;
      const canvasBox = canvas.getBoundingClientRect();
      const zoomed = canvas.closest("[data-zoomed]") !== null;
      if (!zoomed || !fittedWidth.current)
        fittedWidth.current = canvasBox.width;
      setGeometry({
        zoom: Math.max(1, canvasBox.width / fittedWidth.current),
        width: canvasBox.width,
        height: canvasBox.height,
        naturalWidth: image.naturalWidth,
        naturalHeight: image.naturalHeight,
      });
    };
    const scheduleSync = () => {
      cancelAnimationFrame(frameId);
      frameId = requestAnimationFrame(sync);
    };
    scheduleSync();
    const observer = new ResizeObserver(scheduleSync);
    if (imageRef.current) observer.observe(imageRef.current);
    if (canvasRef.current) observer.observe(canvasRef.current);
    window.addEventListener("resize", scheduleSync);
    window.visualViewport?.addEventListener("resize", scheduleSync);
    window.visualViewport?.addEventListener("scroll", scheduleSync);
    return () => {
      cancelAnimationFrame(frameId);
      observer.disconnect();
      window.removeEventListener("resize", scheduleSync);
      window.visualViewport?.removeEventListener("resize", scheduleSync);
      window.visualViewport?.removeEventListener("scroll", scheduleSync);
    };
  }, [imageRef, canvasRef, solvedAnnotations]);
  const annotations = useMemo(
    () =>
      geometry
        ? turnedAnnotations(solvedAnnotations, geometry, orientation)
        : solvedAnnotations,
    [solvedAnnotations, geometry, orientation],
  );

  // The rule of the labels, common to the phone's viewer (`sky-annotations/
  // annotation-label-rule.js`): proper names first, a label over no marker,
  // no stroke and no other label, the small rings capped.
  const placed = useMemo(
    () =>
      geometry
        ? layoutSkyAnnotations({
            annotations,
            imageWidth: geometry.naturalWidth,
            imageHeight: geometry.naturalHeight,
            target,
            magnitude,
            scale: geometry.width / geometry.naturalWidth,
            zoom: geometry.zoom,
            objectLabel: message(locale, "object"),
          })
        : { labels: [], points: [] },
    [annotations, target, magnitude, geometry, locale],
  );

  if (!geometry) return null;
  const scale = geometry.width / geometry.naturalWidth;
  return (
    <svg
      className="plate-annotations"
      aria-hidden="true"
      viewBox={`0 0 ${geometry.naturalWidth} ${geometry.naturalHeight}`}
      style={{
        "--annotation-stroke": `${2 * Math.min(1.15, Math.max(0.55, geometry.width / 614))}px`,
        "--annotation-text-size": `${12 / scale}px`,
        "--annotation-primary-text-size": `${16 / scale}px`,
      }}
    >
      {placed.points.map((item) => (
        <circle
          className="annotation-star annotation-point"
          key={`point-${item.pixelx}-${item.pixely}`}
          cx={item.pixelx}
          cy={item.pixely}
          r={4 / scale}
        />
      ))}
      {placed.labels.map((item) => {
        const { annotation } = item;
        return (
          <g
            className={`annotation-${item.primary ? "primary" : "secondary"}`}
            key={`${item.label}-${annotation.pixelx}-${annotation.pixely}`}
          >
            <circle
              className={
                annotation.type === "bright"
                  ? "annotation-star"
                  : "annotation-ring"
              }
              cx={annotation.pixelx}
              cy={annotation.pixely}
              r={item.markerRadius}
            />
            <path
              className="annotation-line"
              d={`M ${annotation.pixelx} ${annotation.pixely} L ${item.lineEnd.x} ${item.lineEnd.y}`}
            />
            <rect
              className="annotation-label"
              x={item.x}
              y={item.y}
              width={item.width}
              height={item.height}
              rx="3"
            />
            <text x={item.x + 7 / scale} y={item.y + item.height * 0.7}>
              {item.label}
            </text>
          </g>
        );
      })}
    </svg>
  );
}
