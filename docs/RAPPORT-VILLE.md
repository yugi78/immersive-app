# Rapport : état du projet et cahier des charges de la future ville 3D

Document destiné à être confié à d'autres assistants (recherche en amont). Il décrit le projet tel
qu'il est au 7 décembre 2026, les mesures de performance déjà faites, et la question ouverte :
**quel système construire pour la ville autour du Panthéon.**

---

## 1. Le projet en bref

« Immersive App » : visite 3D interactive d'un monument (ici le Panthéon de Paris) dans le
navigateur, sur ordinateur et téléphone. Le visiteur survole une maquette de la ville, entre dans
le monument, suit une visite guidée d'œuvre en œuvre (transitions de caméra), avec un cycle jour /
nuit (chaque œuvre peut avoir son heure).

- **Pile** : Astro 7 (site statique), three.js r187 (WebGL 2), React 19 + Puck (back-office
  d'édition, utilisé en local seulement), TypeScript.
- **Hébergement** : Cloudflare Pages (offre gratuite), reconstruit à chaque commit sur GitHub.
  Contraintes : **fichiers de 25 Mio maximum**, 20 000 fichiers maximum par déploiement, pas de
  serveur 3D, tout est servi en fichiers statiques.
- **Outils de préparation déjà présents** : gltf-transform 4.5, meshoptimizer, ktx2-encoder
  (textures KTX2 / Basis ETC1S), sharp. Scripts Node dans `scripts/`.
- **Format des scènes** : `projects/<projet>/scene.json` décrit des OBJETS (fichier GLB ou
  ensemble tuilé) et des MATÉRIAUX ; le code ne connaît aucun nom d'objet. Plusieurs projets
  (Panthéon, château…) partagent le même moteur : la solution ville doit être générique.

## 2. Composition actuelle de la scène (Panthéon)

| Objet | Fichier | Triangles | Objets dessinés | Remarques |
|---|---|---|---|---|
| Ville (provisoire) | `paris.glb` 5,5 Mo | ≈ 245 000 | 3 meshes | sol + 2 gros blocs de bâtiments, ≈ 2,1 × 2,1 km, 1 matériau, 1 texture webp 2048 (diffuse cuite) |
| Maquette Panthéon | `cull_maquette.glb` | ≈ 18 000 | 1 (fusionné au chargement) | coque extérieure, aspect « argile » |
| Sol de la maquette | `sol_maquette.glb` | ≈ 11 000 | 1 (fusionné) | |
| Scan photogrammétrique des plafonds | 80 tuiles GLB + KTX2 | ≈ 150 000 | 80 | textures 256 px toujours chargées, 2048 px chargées selon la taille à l'écran (LOD de texture maison) |
| Oculus, tranche de coupe | GLB | ≈ 5 000 | 2 | |

- La ville actuelle vient manifestement de données IGN (noms `BATIMENT0000000…`, BD TOPO) :
  extrusions de bâtiments, texture unique. **Elle est provisoire** et doit être remplacée.
- Aspect visuel voulu pour la ville : maquette blanche / argile (matériau « clay »), éclairée par le
  soleil, avec ombres, prise dans la brume et l'atmosphère.

## 3. Ce que fait le moteur à chaque image (ce que la ville devra supporter)

- **Éclairage** : soleil directionnel avec carte d'ombre (VSM sur ordinateur, PCF sur mobile),
  recalculée seulement quand le soleil bouge (≤ 15 fois/s sur mobile, 4/s pendant un trajet).
  « Volumes de coupe » qui percent l'ombre (fenêtres, oculus).
- **Ciel procédural** recalculé à chaque image pendant le jour / nuit ; lumière du ciel en
  harmoniques sphériques.
- **Sondes de lumière** (grille d'irradiance capturée dans le monument, plusieurs « moments »
  mélangés selon l'heure) : **ne couvrent que la boîte du monument**, la ville est hors sondes.
- **Post-traitement** : occlusion ambiante, bloom, flou de profondeur, tone mapping, atmosphère
  (brume en hauteur, rais de soleil, halos), demi-résolution pour les parties coûteuses.
- **Découpe (cutaway)** : pendant les transitions et en vue « Observer », un cylindre / une sphère
  autour de l'axe caméra–cible efface les murs (shader `discard` avec trame de Bayer au bord).
  C'est un masque de pixels : la géométrie reste envoyée.
- **Vue carte** : caméra orthogonale vue de dessus (couches de rendu dédiées).
- **Ordonnancement** : au plus un calcul lourd par image (ombre, mélange des sondes, envoi d'une
  texture de tuile) pour éviter les saccades sur téléphone.
- **Diagnostic** : `?perf` dans l'adresse affiche i/s, courbe des temps d'image, journal des
  saccades, et des interrupteurs par objet / effet.

## 4. Mesures de performance

### Intel UHD intégré (appareil de référence « faible »), 1600 × 900

| Configuration | i/s |
|---|---|
| Sans ville, sans ombre, sans ciel shader, sans sondes | 22–27 |
| idem + sans post-traitement | 25–32 |
| Sans ville ni scan, post actif | ≈ 36 |
| Sans maquette Panthéon | 51–59 |
| Ville seule | ≈ 40 |
| Scan seul (textures 2048) à l'intérieur | ≈ 40 |
| Maquette Panthéon seule | 120 de loin, 70 de près |
| Résolution 0,5 px/point, sans ville | 40–45 |

Coûts approximatifs : ciel shader ≈ 2 i/s, sondes ≈ 3–4 i/s, ombre ≈ 3–4 i/s, atmosphère ≈ 1 ms,
halos 0,5–1 ms, rais de soleil 2,5–3,5 ms.

### Téléphones / tablettes

- **iPhone 12 Pro** (mode Économie d'énergie désactivé, sinon Safari bride à 30 i/s) : 37–49 i/s à
  2 px/point après étalement des calculs lourds ; seule saccade restante : compilation de 22
  shaders à l'entrée (≈ 2,2 s).
- **Xiaomi Pad 8** : ≈ 70 i/s à 1 px/point, tout activé, ville comprise.

### Conclusions tirées

1. Le coût dominant est **le nombre de pixels affichés × le coût de chaque pixel** (lumière, sondes,
   ombre, post) : la maquette (18 000 triangles) passe de 120 à 70 i/s selon la place qu'elle
   occupe à l'écran. Baisser la résolution est le levier le plus fort sur l'Intel.
2. Les **draw calls ne sont pas le problème** aujourd'hui (≈ 90 objets par passe).
3. **La ville coûte même quand elle est invisible** : 245 000 triangles transformés à chaque
   image, et redessinés dans chaque recalcul de l'ombre. Comme elle n'est qu'en 3 gros blocs, le
   moteur ne peut jamais en écarter une partie (ni hors champ, ni derrière le monument).
4. Les pixels cachés derrière un mur sont déjà rejetés par le test de profondeur (parfaitement sur
   les puces Apple, selon l'ordre de dessin sur l'Intel). Le gain d'un « masque » vient donc surtout
   de **ne plus envoyer la géométrie cachée**, pas de masquer des pixels.
5. La carte d'ombre est calculée depuis le soleil : masquer la ville côté caméra ne l'allège pas.

## 5. Besoins pour la future ville

### Fonctionnels
- Couvrir le quartier autour du monument (ordre de grandeur actuel : ≈ 2 × 2 km), avec un rendu
  « maquette » cohérent (argile, arêtes lisibles), plus de détail près du monument.
- Vue aérienne d'ensemble (intro, vue carte orthogonale de dessus) **et** vues depuis l'intérieur :
  **la ville est visible par les portes du monument**.
- Ombres portées du soleil sur la ville et de la ville sur le parvis ; brume / atmosphère.
- Générique : réutilisable pour d'autres monuments / villes (pipeline de préparation, pas de code
  propre au Panthéon).

### Performance (objectif)
- Fluide sur un iPhone récent et une tablette Android moyenne ; acceptable sur un GPU Intel intégré.
- Coût quasi nul quand la ville n'est pas visible (intérieur du monument).
- Chargement progressif : l'expérience démarre avant que toute la ville soit là.

### Contraintes techniques
- WebGL 2 avec three.js r187 (pas de WebGPU obligatoire pour l'instant ; à évaluer).
- Fichiers statiques ≤ 25 Mio sur Cloudflare Pages ; décodeurs déjà en place : meshopt, KTX2.
- Doit cohabiter avec : la carte d'ombre, la découpe par `discard`, la brume, l'atmosphère, la vue
  carte orthogonale, le panneau `?perf` (interrupteur par objet).

## 6. Pistes déjà identifiées

1. **Découpage en morceaux (quartiers / tuiles spatiales)** : condition de tout le reste ; permet
   le tri hors champ (frustum culling) et le tri par distance.
2. **Instances** (idée du porteur de projet) : bâtiments ou éléments répétés dessinés via
   `InstancedMesh` ou `BatchedMesh` (three.js) — à comparer avec des morceaux fusionnés.
3. **Occlusion culling avec le monument comme masque** : dessiner la coque du monument en
   profondeur basse résolution, puis tester la boîte de chaque morceau de ville par requêtes
   d'occlusion WebGL 2 (`ANY_SAMPLES_PASSED_CONSERVATIVE`, résultat lu sans attente, une image de
   retard). Les morceaux vus par les portes restent affichés. À suspendre pendant les découpes.
4. **Niveaux de détail (LOD / HLOD)** : géométrie simplifiée au loin, blocs fusionnés par quartier.
5. **Ombres** : décider quels morceaux entrent dans la carte d'ombre (tous, ou proches seulement).

## 7. Questions à étudier (pour la recherche)

1. Quelle architecture pour une ville « maquette » de quelques km² dans three.js / WebGL 2 :
   morceaux fusionnés + LOD, `BatchedMesh` (tri et culling par instance), `InstancedMesh` de
   bâtiments génériques, ou **3D Tiles** (bibliothèque `3d-tiles-renderer` de NASA-AMMOS, HLOD
   natif, streaming) ? Avantages, limites, coûts sur mobile.
2. Source de données et pipeline : BD TOPO de l'IGN (empreintes + hauteurs) extrudées hors ligne
   ou dans un worker, OpenStreetMap, ou modèles photogrammétriques ? Comment produire des
   morceaux ≤ 25 Mio, compressés (meshopt / Draco), avec LOD.
3. Rendu « maquette » sans texture lourde : matériau uni + occlusion ambiante cuite dans les
   sommets, arêtes / contours, triplanar ? Coût par pixel minimal.
4. Occlusion culling dans le navigateur : requêtes d'occlusion WebGL 2 vs Hi-Z sur GPU vs
   portails / volumes de visibilité précalculés (PVS) depuis l'intérieur du monument. Lequel est
   le plus robuste et le moins coûteux ?
5. Ombres d'une grande ville avec une seule carte d'ombre : cascades, carte d'ombre statique
   précalculée pour la ville, ombres cuites (lightmap / AO) ?
6. Limites concrètes mobiles : nombre de triangles, de draw calls et de mémoire GPU raisonnables
   pour Safari iOS et Chrome Android en 2026.
7. Exemples ou projets open source existants de villes 3D légères dans three.js à étudier.

---

*Rapport rédigé depuis le dépôt du projet ; chiffres mesurés sur les appareils cités.*
