# Planet and Moon surfaces (« Prévisualiser », level 3)

The target preview draws the Moon, Mercury, Venus, Mars, Jupiter and Saturn with the
face they really turn towards the observer at the hour of the night (level 3 of the
preview), the Moon, Mercury, Venus and Mars at their phase, lit by the Sun of that
night. Five cylindrical maps and two relief maps are bundled with the app, so the
drawing works with no network. The web is not concerned: it shows what Stellarium
draws (an exclusivity of the phone app).

| File (`assets/planet_surfaces/` of the app) | Source                                                                                                                                                                                                                 | Producer and credit                                                                                                                      | Licence                                                                                                         |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `moon.jpg` (1024 × 512, grey)               | [Lunar Clementine UVVIS 750 nm Global Mosaic 118 m v2](https://asc-pds-services.s3.us-west-2.amazonaws.com/mosaic/Lunar_Clementine_UVVIS_750nm_Global_Mosaic_118m_v2_pds3.lbl) (`Clem_UVVIS_Mosaic_Global_256ppd_v02`) | USGS Astrogeology Science Center; Clementine (NASA / BMDO)                                                                               | Public domain (U.S. Government work)                                                                            |
| `mars.jpg` (1024 × 512, tinted)             | [Mars MGS TES Albedo Global Mosaic 7410 m](https://asc-pds-services.s3.us-west-2.amazonaws.com/mosaic/Mars_MGS_TES_Albedo_mosaic_global_7410m.lbl) (`GLOBAL_ALBEDO_8PPD`)                                              | NASA / Mars Global Surveyor / TES (P. Christensen, Arizona State University); mosaic distributed by the USGS Astrogeology Science Center | Public domain (U.S. Government work, NASA mission data)                                                         |
| `jupiter.jpg` (1024 × 512, colour)          | [PIA07782, « Cassini's Best Maps of Jupiter », cylindrical map](https://images.nasa.gov/details/PIA07782)                                                                                                              | NASA/JPL/Space Science Institute                                                                                                         | NASA media usage guidelines: free use, credit « NASA/JPL/Space Science Institute »; no NASA endorsement implied |

No source is under a non-commercial licence; none is from a non-US agency
(Kaguya, ESA maps were left out on purpose).

## Processing

The map-building tool (a Python script) downloads the sources and writes the
three files (Pillow, NumPy):

- **Moon**: two rows out of every 90 of the 4 GB GeoTIFF, read by range
  requests, averaged into 1024 × 512; empty pixels filled by their
  neighbours; stretched between the 0.5th and 99.7th percentiles. A
  high-Sun albedo map: the maria and the bright rays as the eye sees them
  near full Moon; the terminator's relief is not in it.
- **Mars**: the TES bolometric albedo (0.06–0.32) tinted from a dark grey-brown
  (dark regions: Syrtis Major, Mare Acidalium…) to an ochre. No cap is
  whitened in the map any more (they were, until 20/11/2026: the caps of the
  map's season): beyond 80° of latitude, where the TES albedo is the frost of
  its own season, the map takes the mean colour of the 70–80° ring. The app
  draws the caps of the night (below).
- **Jupiter**: Cassini's December 2000 map, reduced. Its Great Red Spot
  stands at `u = 0.3652` of the map's width; the app turns the map so the spot
  sits at its System II longitude of the day. The belts drift and change from
  year to year: the map is an impression of Jupiter, not the planet of that
  night.

All three maps: longitude 0 at the centre, east (the direction of rotation)
to the right, north up.

## The calculations

The app's body-orientation code, checked against JPL Horizons by its own
tests:

- the Moon's optical libration and the angle of its axis (Meeus, «
  Astronomical Algorithms », chapter 53; Cassini's law);
- the central meridian and the sub-Earth latitude of Mars (IAU 2009 rotation
  model) and of Jupiter (System II, 870.270° a day);
- the Great Red Spot's System II longitude, a dated value.

### Renewing the Great Red Spot's longitude

The spot drifts in System II by about 1.5 to 2° a month. `greatRedSpotReference`
holds one measured value, its date and its mean drift: today 91° on 2026-06-01
at +1.75° a month (Sky & Telescope, « Transit times of Jupiter's Great Red
Spot », after JUPOS; JUPOS gave 79° on 2025-12-01, Project Pluto's
`grs_lon.txt`). Renew it before each Jupiter season (opposition), from JUPOS
or ALPO, and update the test of the dated longitude.

## Saturn (a map for the globe, rings drawn by the code)

| File                              | Source                                                                                                              | Producer and credit | Licence                                                                                                                                                                                                 |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `saturn.jpg` (1024 × 512, colour) | `2k_saturn.jpg` (2048 × 1024) of the [Solar System Scope textures](https://www.solarsystemscope.com/textures/) page | Solar System Scope  | CC BY 4.0 (Attribution 4.0 International); the page, read on 20/11/2026, says « Distributed under Attribution 4.0 International license », use, adaptation and sharing for any purpose, even commercial |

The file is the page's 2k texture reduced to 1024 × 512 (like the three
others, one JPEG of 47 KB), downloaded once and bundled: the app never calls
that site. It is bands from pole to pole (the pale equatorial zone, the ochre
belts, the grey-blue north pole with its hexagon), so the globe has no
meridian to turn: the preview and the sky map draw it as an orthographic
globe seen at the saturnicentric latitude of the Earth (the one the rings are
opened by), the pole up, the limb darkened, then softened to the instrument's
resolving power like the other bodies. Until the map is read the code draws
the bands as before. The credit is in « À propos » → « Sources »
(`aboutPlanetSurfaceSaturnSource`, ten languages), never under a map. As the
other textures are public domain, the line of the three maps stays.

The rings have no map: the code draws the system as it is (the faint C ring
from 1.24 Saturn radii, the B ring, Cassini's division, the A ring with
Encke's gap, out to 2.27 radii) at the tilt of the day, with the globe's
shadow on the far rings. The page's ring texture (`2k_saturn_ring_alpha.png`)
was not taken: it is a radial profile that the drawing already has, with the
true tilt and the shadow.

## Saturn's moons

Tethys, Dione, Rhea, Titan, Hyperion and Iapetus are placed by a simplified
series
fitted to Saturn-centric states of JPL Horizons (NASA/JPL, satellite
ephemeris `sat441l`, ICRF), queried on 20/11/2026: their positions on
2026-01-01 and 2027-01-01, and a 10-day series of Hyperion over 2024–2032
for its libration in resonance with Titan. A test
holds the series against Horizons at
five other dates of 2025–2029: within 0.2 Saturn radius for five moons, 1
radius for Hyperion (about 9″ a radius at Saturn's distance). Hyperion's
libration is fitted on 2024–2032 only. No coordinate of a place on the
Earth is involved. Horizons data are a US Government work; the constants
are the app's own.

## In the app

The « À propos » section names the sources in one line (`aboutPlanetSurfacesSource`).
No texture was added for Saturn: the line is unchanged.

## Mercury, Venus, the relief at the terminator, Mars's caps (20/11/2026)

### Files

| File                                                       | Source                                                                                                                                                                                                                                                                           | Producer and credit                                                                                                                                                                                           | Licence                                                 |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `mercury.jpg` (1024 × 512, grey, 200 KB)                   | [MESSENGER MDIS Basemap MD3 Color Global Mosaic 665 m](https://asc-pds-services.s3.us-west-2.amazonaws.com/mosaic/Mercury_MESSENGER_MDIS_Basemap_MD3Color_Mosaic_Global_665m.tif) (PDS `MESS-H-MDIS-5-RDR-MD3-V1.0`, 64 ppd, three bands at low Sun, photometrically normalised) | NASA / Johns Hopkins University Applied Physics Laboratory / Carnegie Institution of Washington (MESSENGER, MDIS); mosaic by Applied Coherent Technology, distributed by the USGS Astrogeology Science Center | Public domain (NASA mission data, U.S. Government work) |
| `mercury_relief.png` (1024 × 512, 16-bit heights, 0.84 MB) | [Mercury MESSENGER USGS DEM Global 665 m v2](https://asc-pds-services.s3.us-west-2.amazonaws.com/mosaic/Mercury_Messenger_USGS_DEM_Global_665m_v2.tif) (MDIS stereo)                                                                                                             | USGS Astrogeology Science Center, from NASA MESSENGER images                                                                                                                                                  | Public domain (U.S. Government work)                    |
| `moon_relief.png` (1024 × 512, 16-bit heights, 0.88 MB)    | [LRO LOLA LDEM_16](https://pds-geosciences.wustl.edu/lro/lro-l-lola-3-rdr-v1/lrolol_1xxx/data/lola_gdr/cylindrical/img/ldem_16.img) (PDS `LRO-L-LOLA-4-GDR-V1.0`, 16 ppd)                                                                                                        | NASA / Goddard Space Flight Center (LRO, LOLA), PDS Geosciences Node                                                                                                                                          | Public domain (NASA mission data)                       |

Read and downloaded on 20/11/2026. The MESSENGER mosaics (0.8 and 0.5 GB) were
read by range requests (one row in 22 for the colour, one in 11 for the
heights), never downloaded whole; LDEM_16 and the MOLA MEGDR were downloaded
whole (33 MB each). `tool/planet_surfaces/build_relief.py` builds the files.
The app never calls any of these sites. Credit: « À propos » → « Sources »
(`aboutPlanetSurfaceMercuryReliefSource`, ten languages), never under a map.

A relief file holds the height above the body's reference sphere (Moon
1737.4 km, Mercury 2439.4 km) in metres, plus 32768, as a 16-bit number in
the red (high byte) and green (low byte) channels of a PNG (lossless): Moon
−8.5 to +10.0 km, Mercury −5.4 to +4.2 km. The MESSENGER DEM's labels say
its bytes are LSB; they are MSB (read on 20/11/2026).

Mars's relief (MGS MOLA MEGDR 16 ppd, 0.75 MB once reduced) was built but is
**not bundled**: Mars's phase angle never passes 47°, so its terminator stays
on the foreshortened limb, where no amateur instrument resolves a shadow;
the relief would cost 0.75 MB to show nothing at the eyepiece.

### Venus

No map: its clouds are drawn plain, a pale cream (`targetPreviewVenusColour`),
lit at its phase. The ultraviolet maps of its clouds (Pioneer Venus,
Akatsuki; the dark « Y » that JPL's Solar System Simulator also draws) show
what no eye sees at the eyepiece, even with a violet filter at best a faint
hint: they were left out on purpose.

### The light of the night

When a body has a phase (the Moon, Mercury, Venus, Mars), its globe is lit by
the Sun of that night instead of being cut at the terminator: the Sun's
direction comes from the phase angle and the bright limb's angle of
position, against the pole's. Photometry: Lommel–Seeliger, 2μ0 / (μ0 + μ),
for the Moon and Mercury (a full disc evenly bright, the map's albedo as it
is; the lit side falling to dark at the terminator); Minnaert,
μ0^k · μ^(k − 1), for Mars (k = 0.6) and Venus's clouds (k = 0.7). The
Moon's night side keeps 7 % of its albedo (earthshine), the others let the
sky through.

With a relief (the Moon, Mercury), each point is lit along the slope of its
ground (the slopes fade out in the last 9° before the limb), and where the
Sun stands less than 15° high its ground is marched towards the Sun, one
relief pixel a step (up to 64), for the shadow, softened over the Sun's
angular radius; a shadow is shown in full from a phase angle of 17° (near
full phase it lies behind what casts it). Cost measured on the test harness
(Mac, JIT): a Moon of 512 pixels in 70–95 ms with its relief, 25–57 ms
without; once a night and size, kept.

### Mars's caps of the night

The Mars polar caps module: the season Ls of the night (Allison and
McEwen 2000, the Mars24 algorithm, within 0.01° of Horizons) gives the edge
of each cap, a circle around the pole, whitened softly over 3° of latitude.
North: Brown, Calvin and Murchie 2012 (CRISM, JGR Planets 117, E00J20). South:
Schmidt et al. 2010 (OMEGA, Planetary and Space Science 58). The autumn
growth (under the polar hood, hardly seen) is a plain line, not a
measurement; the irregular edges and the polar hoods are not drawn.

### Checked against JPL Horizons

The phase test against Horizons: twelve dates 2025–2030, observer
at the Earth's centre, for the Moon, Mercury, Venus and Mars: phase angle,
illuminated fraction, bright limb and pole angles of position (brought from
Horizons's true-of-date north to J2000's), diameter, central meridian,
sub-Earth latitude, Ls. Largest gaps measured on 20/11/2026: phase angle
0.023°, bright limb 0.056° (Mercury), pole 0.026° (Moon), central meridian
0.013° (Mars), sub-Earth latitude 0.014°, Ls 0.005°.
