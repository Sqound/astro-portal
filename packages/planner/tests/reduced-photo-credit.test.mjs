import assert from "node:assert/strict";
import test from "node:test";

import { message } from "portal/i18n.js";
import { shippedLocales } from "portal/locales.js";
import {
  targetImageVariant,
  withReducedNote,
} from "portal/target-image-variants.js";
import { planTargetSheetWords } from "../src/plan-target-words.js";

// A selected photograph (NSF NOIRLab, CC BY 4.0) is served as a reduced copy:
// its licence asks that the change be told, so its credit says so, in the
// page's language. No other credit changes.

const selected = {
  photoThumbnailUrl:
    "/target-library-curated-images/noirlab-noao-m31.jpg?v=2000q82",
  photoImageCredit: "T.A.Rector and B.A.Wolpa/NOIRLab/NSF/AURA",
};

test("every shipped language says that the image is reduced", () => {
  for (const locale of shippedLocales()) {
    const note = message(locale, "targetImageReducedNote");
    assert.notEqual(note, "targetImageReducedNote", locale);
    assert.doesNotMatch(note, /[;—]/u, locale);
  }
  assert.equal(message("fr", "targetImageReducedNote"), "(image réduite)");
});

test("a selected photograph's credit carries the note; a survey picture's does not", () => {
  const note = message("fr", "targetImageReducedNote");
  assert.equal(
    targetImageVariant(selected, { reducedNote: note }).credit,
    "T.A.Rector and B.A.Wolpa/NOIRLab/NSF/AURA (image réduite)",
  );
  assert.equal(
    targetImageVariant(
      {
        photoThumbnailUrl: "/target-library-images/openngc-ngc0001.jpg",
        photoImageCredit: "DSS2 Color",
      },
      { reducedNote: note },
    ).credit,
    "DSS2 Color",
  );
  // Without a note (a server-side reader), the credit stays as it is.
  assert.equal(targetImageVariant(selected).credit, selected.photoImageCredit);
  assert.equal(withReducedNote(null, selected.photoThumbnailUrl, note), null);
});

test("the plan's target dialog says it too", () => {
  const words = planTargetSheetWords({
    item: { designation: "M31", target: { designation: "M31" } },
    knowledge: selected,
    locale: "en",
    at: () => "",
  });
  assert.match(
    words.credit,
    /T\.A\.Rector and B\.A\.Wolpa\/NOIRLab\/NSF\/AURA \(reduced image\)$/u,
  );
});
