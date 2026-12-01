# Stellarium Web Engine

L’atlas interactif embarque une copie construite localement de
[Stellarium Web Engine](https://github.com/Stellarium/stellarium-web-engine),
sous licence GNU AGPL v3 ou licence commerciale de ses auteurs. Astro Portal
Core utilise l’option GNU AGPL v3.

## Éléments inclus

`public/vendor/stellarium/` contient les fichiers JavaScript et WebAssembly
générés, non modifiés, ainsi que le sous-ensemble requis des données de ciel
compactes : étoiles jusqu’à la magnitude 7, index et illustrations de la
culture céleste occidentale, objets du ciel profond et relevé de la Voie
lactée.

Les illustrations des constellations de la culture céleste occidentale sont
des dessins de Johan Meuris, sous [licence Art Libre](https://artlibre.org/) ;
les textes et les données de la culture céleste sont sous CC BY-SA. Le
catalogue les crédite ainsi partout où l’image d’une constellation est
montrée : « Dessins des constellations : Johan Meuris (Stellarium), licence
Art Libre ». Les images des étoiles brillantes et des constellations de
`examples/sky-culture-images/` sont des rendus de la carte du ciel de
l’application faits à partir de ces éléments (voir le CREDITS.md du dossier).

Ils proviennent de la révision amont
`e7201246bdf7289c50a3ec59e98f69f0f9383b05`, construite avec Emscripten
1.39.17 et `make js-es6`. La procédure complète de reconstruction, les sommes
SHA-256 et le code source correspondant sont décrits dans la
[notice anglaise](../STELLARIUM.md).

## Dictionnaires des noms de la carte du ciel

`public/vendor/stellarium/i18n/` contient, pour les neuf langues que le moteur
traduit, les noms que la carte du ciel affiche (corps du Système solaire et
lunes, étoiles nommées, objets du ciel profond, constellations). Ils sont
extraits des catalogues gettext (`po/stellarium-sky/` et
`po/stellarium-skycultures/`) de l’[application de bureau Stellarium](https://github.com/Stellarium/stellarium)
(lus le 20/11/2026, révision `7161aebe7f2ecbdb0a66b7a489076d36e52851a8`), que
ses auteurs placent sous licence GNU GPL version 2 ou (à votre convenance)
toute version ultérieure (`CREDITS.md`, en-têtes des sources). Elle est
compatible avec l’AGPL v3 de ce dépôt, et les fichiers sont redistribués ici
avec le travail des traducteurs crédité comme les catalogues l’indiquent.
L’anglais n’a pas de fichier : c’est la langue propre du moteur.

`scripts/build-stellarium-i18n.mjs` les régénère à partir d’une copie de ce
dépôt ; le portail ne les télécharge jamais pendant qu’il tourne. Les noms du
Soleil, de la Lune, des planètes et des principales lunes de Jupiter et de
Saturne viennent des textes de l’application mobile (`skyMapBody*`) : le web
et l’application les écrivent pareil.

### Polices japonaise et chinoise

Le moteur n’embarque que Noto Sans (latin, grec, cyrillique), dessine avec une
seule police par emplacement (`regular`, `bold`) et ne se replie d’une police
sur l’autre à aucun moment : un nom en japonais ou en chinois serait dessiné en
carrés vides. Pour ces trois langues, la carte charge donc, par le
`core_add_font` du moteur, la variante régionale de
[Noto Sans CJK](https://github.com/notofonts/noto-cjk) (JP pour le japonais,
SC pour le chinois simplifié, TC pour le chinois traditionnel : un même
idéogramme se dessine différemment dans chacun), réduite aux caractères du
dictionnaire de la langue plus l’ASCII, le Latin-1, le Latin étendu A, le grec
et la ponctuation courante. Seule la police de la langue affichée est demandée
(`public/vendor/stellarium/fonts/NotoSansCJK{jp,sc,tc}-{Regular,Bold}.subset.otf`,
115 à 282 Kio chacune). Noto Sans CJK est © 2014-2021 Adobe, sous licence SIL
Open Font License 1.1 (`public/vendor/stellarium/fonts/OFL-NotoSansCJK.txt`) ;
aucun nom réservé n’est déclaré, les polices réduites gardent leur table de
noms et leur notice, et ne sont jamais vendues seules.
`scripts/build-stellarium-fonts.mjs` les découpe dans les fichiers `Sans/OTF`
du dépôt d’origine (révision `f8d157532fbfaeda587e826d4cd5b21a49186f7c`) et,
sans argument, échoue si un caractère d’un dictionnaire n’a pas de glyphe dans
la police de sa langue.

## Liens vers une cible

Les liens du planificateur et des fiches ouvrent la route publique de
Stellarium Web avec l’identifiant de la cible et le champ souhaité. Ce sont
volontairement de simples liens Web : un navigateur ne peut pas déterminer de
façon fiable si Stellarium Desktop est installé ni le lancer avec un contrat de
lien portable.

Le lien public de Stellarium Web accepte le cadrage de la cible, mais n’expose
pas de paramètre URL documenté pour imposer les lignes, libellés ou dessins des
constellations. Ces choix restent à l’utilisateur dans Stellarium Web. Une
future intégration embarquée et contrôlée pourrait régler les propriétés du
moteur ; le portail ne dépend ni du service Remote Control local ni de la
modification des préférences Stellarium du visiteur.

## Relevés du planificateur et cadrages

La carte embarquée du planificateur est indépendante des liens sortants vers
Stellarium Web. Elle commence par le relevé large couleur CTA-FRAM, puis passe
à un fond DSS détaillé au champ de 18°. Le mode photo utilise DSS couleur ; le
mode visuel utilise le relevé HiPS DSS2 rouge monochrome. Ce dernier est une
couche distincte, et non un filtre appliqué à tout le canvas WebGL : les
constellations et overlays du planificateur restent donc inchangés.

Les aperçus des cadrages sauvegardés utilisent la source HiPS qui correspond au
mode de leur création : DSS2 couleur en photo et DSS2 rouge en visuel. Le
contrat complet des variantes d’image, crédits, gestes mobiles et vérifications
de release est décrit dans [Mode visuel et images de cadrage du planificateur](PLANNER_VISUAL_MODE.md).
