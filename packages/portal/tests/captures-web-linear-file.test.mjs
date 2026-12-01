// « Mon espace › Captures », the owner's detail (LINEAR-VARIANT-01): the
// file attached to a capture has its zone « Fichier linéaire » under
// « Fichier » — « Télécharger (TIFF, 19 Mo) » secondary, « Supprimer ce
// fichier » tertiary in the destructive tint, the line of the planche —, in
// the ten languages; it is never among the images.
import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { shippedLocales } from "astro-contracts/locales";
import { registerJsx } from "../../../tests/helpers/jsx-render.mjs";

await registerJsx();
const { LinearFileZone, DeleteAttachmentDialogBody, attachmentKind } =
  await import("portal/components/manage/CaptureAttachments.js");
const { attachmentPath } =
  await import("portal/components/manage/captures-client.js");
const { capturesCopyFor } =
  await import("portal/components/manage/captures-copy.js");

const plain = (html) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/[  ]/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, " ")
    .trim();

const capture = { id: "c-7000" };
const linear = {
  id: "a-1",
  captureId: "c-7000",
  role: "linear",
  originalName: "NGC7000_linear.tif",
  contentType: "image/tiff",
  byteSize: 20_000_000,
  sha256: "c".repeat(64),
  width: 2946,
  height: 2955,
  bitDepth: 16,
  createdAt: "2026-11-07T10:28:00.000Z",
};

const zone = (locale, extra = {}) =>
  renderToStaticMarkup(
    createElement(LinearFileZone, {
      capture,
      attachment: linear,
      copy: capturesCopyFor(locale),
      locale,
      busy: false,
      onDelete: () => {},
      ...extra,
    }),
  );

test("the zone « Fichier linéaire »: the file, its kind and depth, size and dimensions, its two buttons and its line", () => {
  const html = zone("fr");
  assert.equal(
    plain(html),
    "Fichier linéaire NGC7000_linear.tif · TIFF 16 bits · 19 Mo · 2 946 × 2 955 px Supprimer ce fichier Télécharger (TIFF, 19 Mo) Non étiré, pour retraiter ailleurs : proposé au téléchargement, jamais affiché dans la galerie.",
  );
  // One secondary, one tertiary in the red tint, no primary.
  assert.match(html, /class="btn-secondary capture-download"/);
  assert.match(html, /class="btn-tertiary is-destructive"/);
  assert.doesNotMatch(html, /btn-primary/);
  assert.match(
    html,
    /href="\/api\/v1\/captures\/c-7000\/attachments\/a-1" download="NGC7000_linear.tif"/,
  );
  // Read only: the download stays, the deletion goes.
  const readOnly = plain(zone("fr", { readOnly: true }));
  assert.ok(!readOnly.includes("Supprimer ce fichier"));
  assert.ok(readOnly.includes("Télécharger (TIFF, 19 Mo)"));
});

test("the English words of the planche", () => {
  assert.equal(
    plain(zone("en")),
    "Linear file NGC7000_linear.tif · 16-bit TIFF · 19 MB · 2,946 × 2,955 px Delete this file Download (TIFF, 19 MB) Not stretched, for processing elsewhere: offered as a download, never shown in the gallery.",
  );
});

test("a file whose header was not read says its kind alone", () => {
  const copy = capturesCopyFor("fr");
  assert.equal(attachmentKind({ ...linear, bitDepth: null }, copy), "TIFF");
  assert.equal(attachmentKind(linear, copy), "TIFF 16 bits");
  assert.equal(
    attachmentPath("c 1", "a/1"),
    "/api/v1/captures/c%201/attachments/a%2F1",
  );
});

test("« Supprimer ce fichier ? » names the file and what is freed, the capture and its images unchanged", () => {
  const html = renderToStaticMarkup(
    createElement(DeleteAttachmentDialogBody, {
      attachment: linear,
      copy: capturesCopyFor("fr"),
      locale: "fr",
    }),
  );
  const text = plain(html);
  assert.equal(
    capturesCopyFor("fr").deleteAttachmentTitle,
    "Supprimer ce fichier\u00a0?",
  );
  assert.ok(
    text.includes(
      "Le fichier linéaire (NGC7000_linear.tif, 19 Mo) sera supprimé de votre espace.",
    ),
    text,
  );
  assert.ok(
    text.includes(
      "La capture et ses images ne changent pas. 19 Mo sont libérés.",
    ),
    text,
  );
});

test("every language has the zone's words, each with the planche's parts", () => {
  const keys = [
    "linearZone",
    "linearKind",
    "downloadLinear",
    "linearLine",
    "linearInfo",
    "deleteAttachment",
    "deleteAttachmentTitle",
    "deleteAttachmentBody",
    "deleteAttachmentKeeps",
  ];
  for (const tag of shippedLocales()) {
    const copy = capturesCopyFor(tag);
    for (const key of keys) assert.ok(copy[key], `${tag} ${key}`);
    const french = capturesCopyFor("fr");
    if (tag !== "fr")
      for (const key of keys)
        if (typeof copy[key] === "string")
          assert.notEqual(copy[key], french[key], `${tag} ${key} translated`);
    assert.ok(copy.downloadLinear("TIFF", "19").includes("TIFF"), tag);
    assert.ok(copy.linearKind("TIFF", 16).includes("16"), tag);
    assert.ok(copy.deleteAttachmentBody("x.tif", "19").includes("x.tif"), tag);
    assert.ok(copy.deleteAttachmentKeeps("19").includes("19"), tag);
    assert.ok(plain(zone(tag)).includes("NGC7000_linear.tif"), tag);
  }
});
