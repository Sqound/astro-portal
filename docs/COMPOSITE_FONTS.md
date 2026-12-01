# Faces of the composites (« Composer une planche »)

A composite of captures (`POST /api/v1/manage/captures/composite`,
`packages/portal/src/captures/capture-composite.js`) writes its title and the
captions under its images with `sharp`'s text renderer (Pango and fontconfig).
The hosted service's runtime image has no font of its own (a distroless
base), so the service hands the renderer the files below; `compositeFace`
picks one per line of text: the CJK face for a caption of a Japanese or
Chinese page, or for any line that holds CJK characters; Noto Sans otherwise.
The product's mark (« OmnAstro ») is always drawn in Noto Sans.

| File                                                                                                                                  | Source                                                                                                                                                                                                                                                                                                                                                                            | Producer and credit                                                                                      | Licence                                                                                                              |
| ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `public/vendor/stellarium/fonts/NotoSans-Regular.ttf`, `NotoSans-Bold.ttf` (Latin, Greek, Cyrillic; already shipped for the sky view) | [Noto Sans](https://github.com/notofonts/latin-greek-cyrillic)                                                                                                                                                                                                                                                                                                                    | Google, the Noto Project Authors                                                                         | SIL Open Font License 1.1 (`public/vendor/stellarium/fonts/OFL.txt`)                                                 |
| `/app/fonts/NotoSansCJKjp-Composite.otf` (image only, 9.5 MB; Japanese, Simplified and Traditional Chinese)                           | Noto Sans CJK JP Regular, face 0 of `NotoSansCJK-Regular.ttc` of Debian's package [`fonts-noto-cjk` 1:20220127+repack1-1](https://packages.debian.org/bookworm/fonts-noto-cjk), cut by the Dockerfile's stage `cjk-font` with fontTools (`pyftsubset`) to U+0020–007E, U+00A0–00FF, U+2010–2027, U+2030–205E, U+3000–30FF, U+31F0–31FF, U+4E00–9FFF, U+FF00–FFEF, without hinting | Adobe and Google, the Noto Project Authors ([notofonts/noto-cjk](https://github.com/notofonts/noto-cjk)) | SIL Open Font License 1.1 (`/app/fonts/NotoSansCJK-LICENSE.txt`, Debian's copyright file, which carries the licence) |

The cut font is a Modified Version under the OFL: it keeps its copyright
notice and licence, is never sold by itself, and keeps the Reserved Font Name
only as Debian's file names it (no new name is published for it).

One face, not three: Japanese, Simplified and Traditional Chinese read the
same block of unified ideographs, and the Japanese face draws every one of
them; the regional forms of a few shared characters (直, 骨…) follow the
Japanese convention in a Chinese caption. The three regional faces would
weigh 34 MB; the whole collection 19.5 MB; the common sets alone (JIS X 0208,
GB 2312, Big5: 16 289 ideographs) 9.7 MB, at the cost of 4 700 ideographs a
name could use. A character outside the cut (an ideograph of an extension
block) is drawn as an empty box in the container.

On a developer's computer the file is absent and the system's fonts answer.
