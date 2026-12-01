import assert from "node:assert/strict";
import test from "node:test";

import {
  isCdsHost,
  legacySkyCutoutAddress,
  skyCutoutAddress,
  skyTilesSurveyPath,
} from "portal/sky-cutout/address.js";

// The addresses the clients write for the portal's own sky pictures, and the
// translation of the hips2fits addresses of the CDS that saved framings
// still carry.

test("a cutout's address is the portal's route, without a host, its parameters in a fixed order", () => {
  assert.equal(
    skyCutoutAddress({
      survey: "dss-colour",
      ra: "10.684700",
      dec: "41.269000",
      fov: "2.500",
      size: "320",
    }),
    "/api/v1/sky-cutout?survey=dss-colour&ra=10.684700&dec=41.269000&fov=2.500&width=320&height=320&projection=TAN&format=jpg",
  );
  assert.equal(
    skyTilesSurveyPath("cta-fram-colour"),
    "/api/v1/sky-tiles/cta-fram-colour",
  );
});

test("a saved framing's hips2fits address becomes the route's, the same picture", () => {
  assert.equal(
    legacySkyCutoutAddress(
      "https://alasky.cds.unistra.fr/hips-image-services/hips2fits?hips=CDS%2FP%2FDSS2%2Fred&ra=10.684705&dec=41.268751&fov=1.200&width=640&height=640&projection=TAN&format=jpg",
    ),
    "/api/v1/sky-cutout?survey=dss2-red&ra=10.684705&dec=41.268751&fov=1.200&width=640&height=640&projection=TAN&format=jpg",
  );
  // An older 640 x 480 picture, and the backup host.
  assert.equal(
    legacySkyCutoutAddress(
      "https://alaskybis.cds.unistra.fr/hips-image-services/hips2fits?hips=CDS%2FP%2FDSS2%2Fcolor&ra=10.684705&dec=41.268751&fov=1.296&width=640&height=480&projection=TAN&format=jpg",
    ),
    "/api/v1/sky-cutout?survey=dss-colour&ra=10.684705&dec=41.268751&fov=1.296&width=640&height=480&projection=TAN&format=jpg",
  );
  // The map's cutouts named their survey by the CDS's root.
  assert.equal(
    legacySkyCutoutAddress(
      "https://alasky.cds.unistra.fr/hips-image-services/hips2fits?hips=https%3A%2F%2Falasky.cds.unistra.fr%2Ffzu.cz%2Ffzu.cz_P_CTA-FRAM_survey_color%2F&ra=83.500000&dec=5.000000&fov=170.000&width=640&height=640&projection=STG&format=jpg",
    ),
    "/api/v1/sky-cutout?survey=cta-fram-colour&ra=83.500000&dec=5.000000&fov=170.000&width=640&height=640&projection=STG&format=jpg",
  );
});

test("any other address of the CDS is never to be asked; anything else is left as it is", () => {
  for (const address of [
    "https://alasky.cds.unistra.fr/DSS/DSSColor/Norder3/Dir0/Npix1.jpg",
    "https://alasky.cds.unistra.fr/hips-image-services/hips2fits?hips=CDS%2FP%2F2MASS%2Fcolor&ra=1&dec=1&fov=1",
    "https://alasky.cds.unistra.fr/hips-image-services/hips2fits?hips=CDS%2FP%2FDSS2%2Fcolor&ra=1&dec=1&fov=1&rotation_angle=30",
    "https://alasky.u-strasbg.fr/hips-image-services/hips2fits?hips=x",
  ])
    assert.equal(legacySkyCutoutAddress(address), null, address);
  for (const address of [
    "https://portal.planastro.space/api/v1/target-library-images/m31.jpg",
    "/api/v1/sky-cutout?survey=dss-colour&ra=1&dec=1&fov=1",
    "",
    null,
  ])
    assert.equal(legacySkyCutoutAddress(address), address);
  assert.ok(isCdsHost("alasky.cds.unistra.fr"));
  assert.ok(isCdsHost("ALASKYBIS.CDS.UNISTRA.FR"));
  assert.ok(!isCdsHost("irsa.ipac.caltech.edu"));
  assert.ok(!isCdsHost("notcds.unistra.fr.example"));
});
