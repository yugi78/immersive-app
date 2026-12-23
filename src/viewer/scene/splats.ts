import { Box3, Color, DataTexture, FloatType, Group, HalfFloatType, MathUtils, RGBAIntegerFormat, RGIntegerFormat, UnsignedIntType, Vector2, Vector3, WebGLRenderTarget, type Camera, type DataArrayTexture, type Object3D, type Scene, type Texture, type WebGLRenderer } from 'three';
import { SparkRenderer, SplatMesh } from '@sparkjsdev/spark';
import { splatLodOf, startTierIndex, type SplatLodDef, type SplatObject } from '../config/scene-model';

/**
 * NUAGES DE SPLATS GAUSSIENS (Spark 2). Un seul rendu Spark pour toute la scène ; chaque
 * objet « splat » de scene.json devient un SplatMesh sous une racine (outliner, visibilité).
 * - .rad : arbre de niveaux de détail chargé par morceaux selon la vue (seuls les morceaux
 *   utiles sont téléchargés) ; .spz / .ply : fichier entier.
 * - LOD par appareil (scene.json → splatLod) : budget de splats par image (Spark le remplit,
 *   de près comme de loin), taille minimale d'un splat à l'écran, mémoire des nuages .rad
 *   (lue au chargement) ; détail plein au centre du regard, réduit vers les bords et derrière.
 * - `detail` (panneau de performances) multiplie le budget.
 * La lumière des splats est celle de la capture : ombre, sondes et heure ne s'y appliquent pas.
 *
 * POINTAGE : le rayon de Spark (test d'ellipsoïdes sur le processeur) traverse souvent le
 * nuage et coûte ≈ 100 ms par clic. On relit plutôt la profondeur telle qu'elle est affichée :
 * un rendu des seuls splats, au clic, où chaque splat écrit sa distance au lieu de sa couleur ;
 * le mélange par transparence donne la profondeur moyenne pondérée par ce qui est vu
 * (≈ 7 ms, aucun rayon ne passe à travers ce qui est visible).
 */
/** Couche réservée au rendu de pointage (seul le rendu Spark y est inscrit). */
const PICK_LAYER = 30;
/** Couverture minimale au pixel visé (en dessous : le pointage traverse, rien de visible). */
const MIN_COVERAGE = 0.2;
/** Page de Spark (splats). */
const PAGE = 65536;
export type SplatsOptions = {
  renderer: WebGLRenderer;
  scene: Scene;
  objects: SplatObject[];
  mobile: boolean;
  /** URL depuis la racine du site (préfixée par la base). */
  url: (file: string) => string;
  /** LOD par appareil (absent : valeurs par défaut). */
  lod?: Partial<SplatLodDef>;
  onProgress?: (ratio: number) => void;
  /** Résolution du rendu demandée par le réglage de l'appareil (1 : pleine). */
  onResolution?: (scale: number) => void;
  /** Rendu Spark créé : retouche de son shader (assombrissement des zones). */
  onSpark?: (spark: SparkRenderer) => void;
};

export function createSplats(o: SplatsOptions) {
  const roots = new Map<string, Group>();
  const meshes = new Map<string, SplatMesh>();
  if (!o.objects.length)
    return {
      roots,
      meshes,
      ready: Promise.resolve(),
      pickDistance: (): number | null => null,
      pickDistanceAsync: async (): Promise<number | null> => null,
      clearAsync: async (..._args: unknown[]): Promise<number> => 1,
      stats: () => null,
      setDetail() {},
      setLod() {},
      setLodDetail() {},
      tier: (): TierState | null => null,
      forceTier() {},
      tick() {},
      worldBounds: (): Box3 | null => null,
      setEnabled() {},
      release() {},
      dispose() {},
    };

  let def = splatLodOf(o.lod);
  const spark = new SparkRenderer({
    renderer: o.renderer,
    // Mémoire des nuages .rad : un multiple de la page de Spark (65 536 splats), fixée ici.
    maxPagedSplats: Math.max(16, Math.round(((o.mobile ? def.memoryMobile : def.memoryDesktop) * 1e6) / PAGE)) * PAGE,
  });
  // NIVEAU DE BUDGET : celui de départ de l'appareil, puis budget adaptatif (tick).
  /** Niveau de départ (le budget adaptatif ne remonte jamais au-dessus). */
  let startIndex = startTierIndex(def, o.mobile);
  let index = startIndex;
  /** Niveau imposé par le back-office (aperçu d'un niveau) : bascule automatique suspendue. */
  let forced: string | null = null;
  /** Descentes automatiques depuis chaque niveau : après deux, on n'y remonte plus. */
  const falls = new Map<string, number>();
  let detail = 1;
  const current = () => def.tiers[Math.min(index, def.tiers.length - 1)];
  /** Applique les réglages de LOD et le niveau courant (en direct, sauf la mémoire). */
  function applyLod() {
    const forcedIndex = forced ? def.tiers.findIndex((t) => t.id === forced) : -1;
    const d = forcedIndex >= 0 ? def.tiers[forcedIndex] : current();
    spark.lodSplatCount = Math.round(d.budget * 1e6 * detail);
    spark.lodSplatScale = 1;
    spark.lodRenderScale = d.minPixels;
    spark.coneFov0 = d.coneFull;
    spark.coneFov = Math.max(d.coneFull, d.coneEdge);
    spark.coneFoveate = d.edgeDetail;
    spark.behindFoveate = d.behindDetail;
    spark.lodCleanupTimeoutMs = d.releaseSeconds * 1000;
    spark.maxStdDev = d.spread;
    spark.minSortIntervalMs = d.sortIntervalMs;
    spark.lodDirty = true;
    o.onResolution?.(d.resolution ?? 1);
  }
  applyLod();
  // Mobile : deux morceaux décodés à la fois (au lieu de trois), pour étaler la mémoire.
  if (o.mobile) spark.numLodFetchers = 2;
  keepPaged(spark as unknown as KeepInternals);
  const stopRecycling = recycleSort(spark as unknown as SortInternals, o.renderer);

  // BUDGET ADAPTATIF : images par seconde mesurées sur des fenêtres de `downSeconds` ;
  // sous `minFps`, niveau suivant ; au-dessus de `upFps` pendant `upSeconds`, niveau
  // précédent (jamais au-dessus du départ). Après un changement, 2 s de répit (chargement).
  const SETTLE_MS = 2000;
  let settle = SETTLE_MS;
  let winT = 0;
  let winN = 0;
  let upT = 0;
  let lastChange: { from: string; to: string; fps: number; auto: boolean } | null = null;
  function setIndex(i: number, fps: number) {
    const from = current().id;
    index = Math.max(0, Math.min(i, def.tiers.length - 1));
    lastChange = { from, to: current().id, fps, auto: true };
    settle = SETTLE_MS;
    winT = winN = upT = 0;
    applyLod();
  }
  // SURVEILLANCE DES CALCULS DE SPARK (iPhone à court de mémoire). Le choix des niveaux de
  // détail et le tri tournent chacun dans un processus de fond. S'il plante ou ne répond plus,
  // Spark l'attend indéfiniment et ne le remplace jamais : le nuage au sol (.rad) ne revient
  // plus de toute la visite. On remplace le processus et les morceaux se rechargent.
  const STUCK_MS = 6000;
  const guard = { lodId: '', lodT: 0, sortT: 0, sortAt: 0, count: 0, last: 0 };
  function watch(dt: number) {
    if (document.hidden || dt > 1000) {
      guard.lodT = guard.sortT = 0;
      return;
    }
    const s = spark as unknown as SparkInternals;
    // Au plus une relance toutes les 10 s : un appareil à bout ne doit pas tourner en boucle.
    const allowed = !guard.last || performance.now() - guard.last > 10000;
    const lod = s.lodWorker;
    if (lod) {
      // Même demande sans réponse depuis plusieurs secondes (une demande prend quelques ms).
      const pending = Object.keys(lod.messages)[0] ?? '';
      guard.lodT = pending && pending === guard.lodId ? guard.lodT + dt : 0;
      guard.lodId = pending;
      if (allowed && (lod.trapped || guard.lodT > STUCK_MS)) restartLod(s, lod.trapped ? 'plantage' : 'sans réponse');
    }
    guard.sortT = s.sorting && s.lastSortTime === guard.sortAt ? guard.sortT + dt : 0;
    guard.sortAt = s.lastSortTime;
    if (allowed && (s.sortWorker?.trapped || guard.sortT > STUCK_MS)) restartSort(s);
  }
  function noteRestart(what: string) {
    guard.count++;
    guard.last = performance.now();
    guard.lodT = guard.sortT = 0;
    console.warn(`[splats] ${what} : processus relancé (${guard.count})`);
  }
  function restartLod(s: SparkInternals, why: string) {
    noteRestart(`calcul des niveaux de détail (${why})`);
    s.lodWorker?.dispose();
    s.lodWorker = null;
    // Tout ce que l'ancien processus connaissait est oublié ; la mémoire graphique est gardée.
    for (const m of meshes.values()) if (m.paged) s.pager?.removeSplats(m.paged);
    if (s.pager) s.pager.lodTreeUpdates = [];
    for (const i of s.lodInstances.values()) i.texture.dispose();
    s.lodInstances.clear();
    s.lodIds.clear();
    s.lodIdToSplats.clear();
    s.lodInitFailed = new WeakSet();
    s.lodInitQueue = [];
    s.lodUpdates = [];
    const pager = s.pager;
    if (pager)
      void s
        .ensureLodWorker()
        .exclusive(async (w) => {
          s.pagerId = (await w.call('newLodTree', { capacity: pager.maxSplats })).lodId;
        })
        .catch((err: unknown) => console.warn('[splats] relance impossible', err));
    s.lodDirty = true;
    s.setDirty();
  }
  function restartSort(s: SparkInternals) {
    noteRestart('tri');
    s.sortWorker?.dispose();
    s.sortWorker = null;
    s.readback32 = new Uint32Array(0);
    s.sorting = false;
    s.sortDirty = true;
    s.setDirty();
  }

  /** Affichage rendu après une coupure : les pages de la carte graphique sont vides. */
  function onRestored() {
    const s = spark as unknown as SparkInternals;
    // Index des splats choisis : Spark y écrit directement et échoue en silence s'il n'est pas
    // déjà recréé (le nuage n'apparaissait qu'au mouvement suivant de la caméra).
    for (const m of meshes.values()) {
      const t = (m.paged as unknown as { dynoIndices: { value: Texture } } | undefined)?.dynoIndices.value;
      if (t) o.renderer.initTexture(t);
    }
    if (s.pager) restartLod(s, 'affichage rétabli');
    if (s.sorting) restartSort(s);
  }
  o.renderer.domElement.addEventListener('webglcontextrestored', onRestored);

  /** Une image affichée (`dt` : ms depuis la précédente). */
  function tick(dt: number) {
    watch(dt);
    if (!def.adaptive || forced || !spark.visible || dt > 1000 || document.hidden) {
      winT = winN = 0;
      return;
    }
    if (settle > 0) {
      settle -= dt;
      return;
    }
    winT += dt;
    winN++;
    if (winT < def.downSeconds * 1000) return;
    const fps = (winN * 1000) / winT;
    winT = winN = 0;
    const last = def.tiers.length - 1;
    if (fps < def.minFps && index < last) {
      const id = current().id;
      falls.set(id, (falls.get(id) ?? 0) + 1);
      setIndex(index + 1, fps);
      return;
    }
    if (def.upFps > 0 && fps >= def.upFps && index > startIndex && (falls.get(def.tiers[index - 1].id) ?? 0) < 2) {
      upT += def.downSeconds * 1000;
      if (upT >= def.upSeconds * 1000) setIndex(index - 1, fps);
    } else upT = 0;
  }

  // BORNES DES NUAGES (repère du nuage) pour la distance d'affichage. Un .rad ne les donne
  // pas : on les lit dans chaque morceau reçu, au passage vers la carte graphique (le premier
  // morceau, la racine du LOD, couvre déjà tout le nuage en basse définition).
  const bounds = new Map<SplatMesh, Box3>();
  /** Nuages entiers chargés dont les bornes n'ont pas encore été calculées. */
  const wholeReady = new Set<SplatMesh>();
  const byPaged = new Map<unknown, SplatMesh>();
  type Pager = {
    uploadPage: (page: number, packed: Uint32Array, sh: Uint32Array[], ext?: Uint32Array) => void;
    pageToSplatsChunk: ({ splats: unknown } | undefined)[];
    curSh: number;
    packedTexture: { value: DataArrayTexture };
    extTexture: { value: DataArrayTexture };
    extSplats: boolean;
    shTextures: { value: DataArrayTexture }[];
    ensureShTextures(n: number): void;
    newUint32ArrayTexture(perSplat: number): DataArrayTexture;
  };
  let pagerRef: Pager | undefined;
  Object.defineProperty(spark, 'pager', {
    configurable: true,
    get: () => pagerRef,
    set: (p: Pager | undefined) => {
      pagerRef = p;
      if (!p) return;
      // MÉMOIRE : Spark garde en mémoire vive une copie de toutes les pages (≈ 100 Mo sur
      // mobile, 270 Mo sur ordinateur) qui ne sert qu'à l'envoi. Chaque page est envoyée
      // directement à la carte graphique et la copie est abandonnée. Après une perte de
      // contexte, les pages sont retéléchargées (voir onRestored).
      dropCopy(p.packedTexture.value);
      if (p.extSplats) dropCopy(p.extTexture.value);
      const create = p.newUint32ArrayTexture.bind(p);
      p.newUint32ArrayTexture = (n) => dropCopy(create(n));
      p.uploadPage = (page, packed, sh, ext) => {
        const mesh = byPaged.get(p.pageToSplatsChunk[page]?.splats);
        if (mesh) growBounds(mesh, packed);
        uploadLayer(o.renderer, p.packedTexture.value, page, packed);
        if (ext) uploadLayer(o.renderer, p.extTexture.value, page, ext);
        p.curSh = Math.max(p.curSh, Math.min(sh.length, 3));
        p.ensureShTextures(sh.length);
        sh.forEach((data, i) => uploadLayer(o.renderer, p.shTextures[i].value, page, data));
      };
    },
  });
  function growBounds(mesh: SplatMesh, packed: Uint32Array) {
    const n = packed.length >> 2;
    const stride = Math.max(1, Math.floor(n / 4096));
    let b = bounds.get(mesh);
    for (let i = 0; i < n; i += stride) {
      const w1 = packed[i * 4 + 1];
      const w2 = packed[i * 4 + 2];
      if (!packed[i * 4] && !w1 && !w2) continue;
      const x = half(w1 & 0xffff);
      const y = half(w1 >>> 16);
      const z = half(w2 & 0xffff);
      if (!Number.isFinite(x + y + z)) continue;
      if (!b) bounds.set(mesh, (b = new Box3()));
      b.expandByPoint(tmpV.set(x, y, z));
    }
  }
  spark.name = 'spark';
  o.scene.add(spark);
  installPickDepth(spark);
  o.onSpark?.(spark);
  spark.layers.enable(PICK_LAYER);

  const progress = new Map<string, number>();
  const report = () => o.onProgress?.([...progress.values()].reduce((a, b) => a + b, 0) / Math.max(progress.size, 1));
  const ready: Promise<void>[] = [];
  for (const obj of o.objects) {
    const root = new Group();
    root.name = obj.id;
    if (obj.transform) {
      root.position.fromArray(obj.transform.position);
      root.rotation.set(...(obj.transform.rotation.map((d) => MathUtils.degToRad(d)) as [number, number, number]), 'XYZ');
      root.scale.fromArray(obj.transform.scale);
    }
    if (obj.visible === false) root.visible = false;
    const paged = obj.paged ?? obj.file.toLowerCase().endsWith('.rad');
    progress.set(obj.id, 0);
    const mesh = new SplatMesh({
      url: o.url(obj.file),
      paged,
      // Pointage par profondeur (pickDistance) : le rayon de Spark, lent et traversant, est coupé.
      raycastable: false,
      onProgress: (e: ProgressEvent) => {
        if (e.lengthComputable && e.total) progress.set(obj.id, e.loaded / e.total);
        report();
      },
    });
    if (obj.lodDetail !== undefined) mesh.lodScale = obj.lodDetail;
    mesh.name = `${obj.id}:splats`;
    root.add(mesh);
    o.scene.add(root);
    roots.set(obj.id, root);
    meshes.set(obj.id, mesh);
    if (paged) mesh.initialized.then(() => mesh.paged && byPaged.set(mesh.paged, mesh), () => {});
    ready.push(
      mesh.initialized.then(
        () => {
          progress.set(obj.id, 1);
          report();
          // Nuage entier en mémoire : bornes calculées à la première demande seulement (voir
          // worldBounds) : Spark relit et décode alors TOUS les splats sur le fil principal
          // (≈ 6 s pour 1 Go en .ply : l'intro figée). Les .rad : au fil des morceaux.
          if (!mesh.paged) wholeReady.add(mesh);
        },
        (err: unknown) => {
          progress.set(obj.id, 1);
          report();
          console.error(`[splats] ${obj.id} : chargement impossible (${obj.file})`, err);
        },
      ),
    );
  }

  return {
    /** Racine de chaque objet splat (identifiant → groupe). */
    roots,
    meshes,
    /** Fichiers d'index chargés (un .rad continue ensuite à charger ses morceaux selon la vue). */
    ready: Promise.all(ready).then(() => {}),
    /**
     * Distance le long du rayon caméra → point écran (coordonnées normalisées -1…1) jusqu'à la
     * surface de splats visible, ou null (rien de visible à cet endroit, nuages masqués).
     */
    pickDistance: (camera: Camera, ndc: Vector2) => (spark.visible ? pickDepth(o.renderer, spark, camera, ndc) : null),
    /**
     * Même mesure sans attendre la carte graphique (lecture différée) : pour les tests répétés
     * pendant les trajets, qui ne doivent pas bloquer l'image.
     */
    pickDistanceAsync: async (camera: Camera, ndc: Vector2) => (spark.visible ? pickDepthAsync(o.renderer, spark, camera, ndc) : null),
    /**
     * Part dégagée (0 à 1) d'un carré de `box` pixels : rien d'opaque à moins de `maxDistance`.
     * `only` : seuls ces nuages comptent (identifiants d'objets) ; absent : tous.
     */
    clearAsync: async (camera: Camera, ndc: Vector2, maxDistance: number, box = 1, opaque = 0.7, only?: readonly string[]) => {
      if (!spark.visible) return 1;
      let skip: Set<object> | undefined;
      if (only) {
        skip = new Set([...meshes].filter(([id]) => !only.includes(id)).map(([, m]) => m));
        if (skip.size === meshes.size) return 1;
      }
      return clearAsync(o.renderer, spark, camera, ndc, maxDistance, box, opaque, skip);
    },
    /**
     * État : splats affichés, budget, pages en mémoire (nuages .rad) et plafond, morceaux
     * de nuage téléchargés depuis l'ouverture de la page et leur poids.
     */
    stats: () => {
      const p = spark.pager;
      const files = performance.getEntriesByType('resource').filter((e) => /\.(radc|rad|spz|ply|splat)(\?|$)/i.test(e.name)) as PerformanceResourceTiming[];
      return {
        active: spark.activeSplats,
        budget: spark.lodSplatCount ?? 0,
        pages: p ? p.pageToSplatsChunk.filter(Boolean).length : 0,
        maxPages: p ? p.maxPages : 0,
        pageSplats: PAGE,
        chunks: files.filter((e) => /\.radc/i.test(e.name)).length,
        downloadedMB: files.reduce((a, e) => a + (e.encodedBodySize || e.transferSize || 0), 0) / 1e6,
      };
    },
    /** Détail (1 : budget de l'appareil ; 0,5 : moitié moins de splats par image). */
    setDetail(scale: number) {
      detail = scale;
      applyLod();
    },
    /**
     * Réglages de LOD (back-office). Le niveau courant est gardé (par son identifiant) s'il
     * existe encore ; sinon, retour au niveau de départ. La mémoire ne change qu'au rechargement.
     */
    setLod(next: Partial<SplatLodDef> | undefined) {
      const id = current().id;
      def = splatLodOf(next);
      startIndex = startTierIndex(def, o.mobile);
      const kept = def.tiers.findIndex((t) => t.id === id);
      index = kept >= 0 ? kept : startIndex;
      applyLod();
    },
    /** Niveau en cours : position, réglage, niveau de départ, bascule automatique active, dernier changement. */
    tier(): TierState {
      const forcedIndex = forced ? def.tiers.findIndex((t) => t.id === forced) : -1;
      return { index: forcedIndex >= 0 ? forcedIndex : index, id: forcedIndex >= 0 ? forced! : current().id, startIndex, forced: forcedIndex >= 0, adaptive: def.adaptive && forcedIndex < 0, lastChange };
    },
    /** Aperçu d'un niveau (back-office) ; null : retour au niveau de départ et à la bascule automatique. */
    forceTier(id: string | null) {
      forced = id;
      if (!id) {
        index = startIndex;
        settle = SETTLE_MS;
        winT = winN = upT = 0;
        lastChange = null;
        falls.clear();
      }
      applyLod();
    },
    tick,
    /** Priorité de détail d'un nuage (1 : normale). */
    setLodDetail(id: string, v: number) {
      const m = meshes.get(id);
      if (!m) return;
      m.lodScale = v;
      spark.lodDirty = true;
    },
    /** Boîte englobante du nuage dans la scène (null : pas encore connue). */
    worldBounds(id: string, target: Box3): Box3 | null {
      const m = meshes.get(id);
      if (m && wholeReady.has(m)) {
        // Calcul unique et coûteux (relecture de tous les splats) : seulement pour un nuage
        // qui a une distance d'affichage.
        wholeReady.delete(m);
        try {
          const b = m.getBoundingBox(true);
          if (!b.isEmpty()) bounds.set(m, b);
        } catch {
          /* bornes indisponibles : pas de distance d'affichage */
        }
      }
      const b = m && bounds.get(m);
      if (!m || !b) return null;
      m.updateWorldMatrix(true, false);
      return target.copy(b).applyMatrix4(m.matrixWorld);
    },
    /** Nuages affichés (mode « splat ») ou masqués (mode « mesh ») ; visibilité par objet gardée. */
    setEnabled(on: boolean) {
      spark.visible = on;
      for (const m of meshes.values()) m.visible = on;
    },
    /** Page quittée : les processus de calcul (≈ 150 Mo) sont rendus tout de suite. */
    release() {
      o.renderer.domElement.removeEventListener('webglcontextrestored', onRestored);
      stopRecycling();
      const s = spark as unknown as SparkInternals;
      // Les demandes en cours sont abandonnées : leur rejet n'est pas une erreur.
      s.isDisposed = true;
      s.sortWorker?.dispose();
      s.lodWorker?.dispose();
    },
    dispose() {
      o.renderer.domElement.removeEventListener('webglcontextrestored', onRestored);
      for (const m of meshes.values()) m.dispose();
      for (const r of roots.values()) r.removeFromParent();
      spark.removeFromParent();
      spark.dispose?.();
      pickTarget?.dispose();
      pickTarget = null;
    },
  };
}
export type Splats = ReturnType<typeof createSplats>;
/** Rouages de Spark 2.4 utilisés pour relancer ses processus (non publics : à revoir à chaque mise à jour). */
type SparkWorker = {
  trapped: boolean;
  messages: Record<string, unknown>;
  dispose(): void;
  exclusive<T>(fn: (w: SparkWorker) => Promise<T>): Promise<T>;
  call(name: string, args: unknown): Promise<{ lodId: number }>;
};
type SparkInternals = {
  lodWorker: SparkWorker | null;
  sortWorker: SparkWorker | null;
  ensureLodWorker(): SparkWorker;
  pager?: { maxSplats: number; lodTreeUpdates: unknown[]; removeSplats(splats: unknown): void };
  pagerId: number;
  lodIds: Map<unknown, unknown>;
  lodIdToSplats: Map<number, unknown>;
  lodInstances: Map<unknown, { texture: { dispose(): void } }>;
  lodInitFailed: WeakSet<object>;
  lodInitQueue: unknown[];
  lodUpdates: unknown[];
  lodDirty: boolean;
  sorting: boolean;
  sortDirty: boolean;
  lastSortTime: number;
  readback32: Uint32Array;
  setDirty(): void;
  isDisposed: boolean;
};
/** État du budget adaptatif. */
export type TierState = {
  index: number;
  id: string;
  startIndex: number;
  forced: boolean;
  adaptive: boolean;
  lastChange: { from: string; to: string; fps: number; auto: boolean } | null;
};

type SparkMaterial = { vertexShader: string; fragmentShader: string; uniforms: Record<string, { value: unknown }>; needsUpdate: boolean };

/**
 * Mode « profondeur » des shaders de Spark, ajouté avant leur première compilation : la
 * distance du centre du splat à la caméra remplace sa couleur quand `pickDepth` est vrai.
 * Le canal vert vaut 1 : après mélange, rouge / vert = profondeur moyenne pondérée.
 */
function installPickDepth(spark: SparkRenderer) {
  const mat = spark.material as unknown as SparkMaterial;
  const swap = (src: string, a: string | RegExp, b: string) => {
    const next = src.replace(a, b);
    if (next === src) throw new Error('shader Spark inattendu');
    return next;
  };
  try {
    let vs = swap(swap(mat.vertexShader, 'out vec3 vNdc;', 'out vec3 vNdc;\nout float vPickDepth;'), /(vec3 viewCenter = [^\n]*\n)/, '$1    vPickDepth = -viewCenter.z;\n');
    // Pointage : splats de certains nuages écartés (plages d'indices dans l'accumulateur de Spark).
    vs = swap(vs, 'out float vPickDepth;', `out float vPickDepth;\nuniform bool pickDepth;\nuniform int pickSkipN;\nuniform uvec2 pickSkip[${PICK_SKIP_MAX}];`);
    vs = swap(
      vs,
      /(uint splatIndex = texelFetch\(ordering[^\n]*\n)/,
      `$1    if (pickDepth) { for (int k = 0; k < ${PICK_SKIP_MAX}; k++) { if (k >= pickSkipN) break; if (splatIndex >= pickSkip[k].x && splatIndex < pickSkip[k].y) return; } }\n`,
    );
    let fs = swap(mat.fragmentShader, 'in vec3 vNdc;', 'in vec3 vNdc;\nin float vPickDepth;');
    fs = swap(fs, 'uniform bool encodeLinear;', 'uniform bool encodeLinear;\nuniform bool pickDepth;\nuniform float pickMaxDepth;');
    // pickMaxDepth : seuls les splats plus proches comptent (opacité devant un point, ligne de vue).
    fs = swap(fs, '    if (encodeLinear) {', '    if (pickDepth) {\n        if (vPickDepth > pickMaxDepth) discard;\n        rgba.rgb = vec3(vPickDepth, 1.0, 0.0);\n    } else if (encodeLinear) {');
    mat.vertexShader = vs;
    mat.fragmentShader = fs;
    mat.uniforms.pickDepth = { value: false };
    mat.uniforms.pickMaxDepth = { value: 1e9 };
    mat.uniforms.pickSkipN = { value: 0 };
    // Tableau plat d'entiers : three.js passe les uvec2[] tels quels à gl.uniform2uiv.
    mat.uniforms.pickSkip = { value: new Uint32Array(PICK_SKIP_MAX * 2) };
    mat.needsUpdate = true;
  } catch (err) {
    // Version de Spark différente : pointage sur les splats indisponible, rendu inchangé.
    console.warn('[splats] pointage par profondeur indisponible', err);
  }
}

/** Abandonne la copie en mémoire vive d'une texture déjà créée sur la carte graphique. */
type KeepInternals = { cleanupLodTrees?(worker: unknown): Promise<void>; lodIds: Map<object, { lastTouched: number }> };
/**
 * NUAGE PAR MORCEAUX GARDÉ quand il n'est plus affiché. Sa place sur la carte graphique est
 * réservée une fois pour toutes : l'oublier ne libère rien, mais chaque retour au sol
 * retéléchargeait et redécodait tout d'un coup (≈ 70 Mo et plus, iPhone bloqué). Ses pages
 * restent reprises en priorité dès qu'un autre nuage en a besoin.
 */
function keepPaged(s: KeepInternals) {
  const clean = s.cleanupLodTrees;
  if (typeof clean !== 'function') return;
  s.cleanupLodTrees = (worker) => {
    const now = performance.now();
    for (const [splats, record] of s.lodIds) if ('fetchDecodeChunk' in splats) record.lastTouched = now;
    return clean.call(s, worker);
  };
}

/** Rouages du tri de Spark 2.4 (non publics : à revoir à chaque mise à jour). */
type SortPass = { mappingVersion: number; mappingChanged(): boolean; viewOrigin: Vector3; viewDirection: Vector3; numSplats: number; maxSplats: number };
type SortInternals = {
  driveSort(): Promise<void>;
  dropErrorIfDisposed(e: unknown): void;
  readbackDepth(a: { current: SortPass; renderer: WebGLRenderer; numSplats: number; readback: Uint32Array }): Promise<unknown>;
  setDirty(): void;
  isDisposed: boolean;
  sorting: boolean;
  sortDirty: boolean;
  sortTimeoutId?: number;
  lastSortTime: number;
  minSortIntervalMs: number;
  latestMappingVersion: number;
  current: SortPass;
  display: SortPass;
  accumulators: SortPass[];
  sortedCenter: Vector3;
  sortedDir: Vector3;
  maxSplats: number;
  activeSplats: number;
  readback32: Uint32Array;
  orderingTexture: DataTexture | null;
  sortWorker: { call(name: string, args: unknown): Promise<{ readback: Uint32Array; ordering: Uint32Array; activeSplats: number }> } | null;
};
/**
 * TRI SANS DÉCHETS. À chaque tri, Spark crée un tableau neuf (≈ 4 Mo) puis l'abandonne : des
 * dizaines de Mo par seconde tant que la caméra bouge. Safari les libère trop tard et la page
 * enfle jusqu'au blocage (iPhone, descente au sol). Même déroulé que `driveSort` de Spark 2.4,
 * mais le tableau est repris au tri suivant et seules les lignes utiles sont envoyées.
 */
function recycleSort(s: SortInternals, renderer: WebGLRenderer) {
  const first = s.driveSort;
  // Autre version de Spark : son propre tri, inchangé.
  if (typeof first !== 'function' || typeof s.readbackDepth !== 'function') return () => {};
  let spare: Uint32Array | null = null;
  let stopped = false;
  const off = () => stopped || s.isDisposed;
  const again = () => void s.driveSort().catch((e: unknown) => s.dropErrorIfDisposed(e));
  s.driveSort = async () => {
    // Premier tri (ou processus relancé) : Spark crée lui-même son processus.
    if (!s.sortWorker && !stopped) return first.call(s);
    if (off() || s.sorting || !s.sortDirty || s.latestMappingVersion !== s.current.mappingVersion || s.current.mappingChanged()) return;
    clearTimeout(s.sortTimeoutId);
    s.sortTimeoutId = undefined;
    const now = performance.now();
    const next = s.lastSortTime ? s.lastSortTime + s.minSortIntervalMs : now;
    if (now < next) {
      s.sortTimeoutId = window.setTimeout(() => {
        s.sortTimeoutId = undefined;
        again();
      }, next - now);
      return;
    }
    s.sorting = true;
    s.sortDirty = false;
    s.lastSortTime = now;
    const current = s.current;
    s.sortedCenter.copy(current.viewOrigin);
    s.sortedDir.copy(current.viewDirection);
    const { numSplats, maxSplats } = current;
    // Par paliers : le nombre de splats grandit pendant un trajet, les tableaux ne suivent pas.
    const rows = Math.max(1, Math.ceil(maxSplats / ORDER_ROW / ROW_STEP)) * ROW_STEP;
    s.maxSplats = Math.max(s.maxSplats, rows * ORDER_ROW);
    const ordering: Uint32Array = spare && spare.length >= rows * ORDER_ROW ? spare : new Uint32Array(s.maxSplats);
    spare = null;
    const bytes = rows * ORDER_ROW * 4;
    const readback = s.readback32.byteLength >= bytes ? s.readback32 : new Uint32Array(bytes / 4);
    s.readback32 = readback;
    await s.readbackDepth({ current, renderer, numSplats, readback });
    if (off()) return;
    const worker = s.sortWorker;
    if (!worker) return;
    const result = await worker.call('sortSplats32', { numSplats, readback, ordering });
    if (off()) return;
    s.readback32 = result.readback;
    s.activeSplats = result.activeSplats;
    if (s.orderingTexture && rows > s.orderingTexture.image.height) {
      s.orderingTexture.dispose();
      s.orderingTexture = null;
    }
    if (!s.orderingTexture) {
      // Le premier tableau reste celui de la texture : il n'est pas repris.
      const t = new DataTexture(result.ordering as Uint32Array<ArrayBuffer>, ORDER_ROW / 4, rows, RGBAIntegerFormat, UnsignedIntType);
      t.internalFormat = 'RGBA32UI';
      t.needsUpdate = true;
      s.orderingTexture = t;
    } else {
      const used = Math.min(rows, Math.max(1, Math.ceil(result.activeSplats / ORDER_ROW)));
      if (uploadRows(renderer, s.orderingTexture, used, result.ordering)) spare = result.ordering;
      else {
        s.orderingTexture.image.data = result.ordering;
        s.orderingTexture.needsUpdate = true;
      }
    }
    if (s.current.mappingVersion === current.mappingVersion && s.current.mappingVersion !== s.display.mappingVersion) {
      s.accumulators.push(s.display);
      s.display = s.current;
    }
    s.sorting = false;
    s.setDirty();
    again();
  };
  return () => {
    stopped = true;
  };
}
/** Splats par ligne de la texture d'ordre (4096 pixels de 4 nombres). */
const ORDER_ROW = 16384;
/** Palier d'agrandissement des tableaux de tri (lignes) : 262 144 splats, 1 Mo. */
const ROW_STEP = 16;
/** Envoie les premières lignes de la texture d'ordre ; false si elle n'existe pas encore. */
function uploadRows(renderer: WebGLRenderer, t: Texture, rows: number, data: Uint32Array) {
  const gl = renderer.getContext() as WebGL2RenderingContext;
  const tex = (renderer.properties as unknown as { get(x: unknown): { __webglTexture?: WebGLTexture } }).get(t).__webglTexture;
  if (!tex) return false;
  const flip = gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL);
  const premultiply = gl.getParameter(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL);
  renderer.state.activeTexture(gl.TEXTURE0);
  renderer.state.bindTexture(gl.TEXTURE_2D, tex);
  gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, null);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, ORDER_ROW / 4, rows, gl.RGBA_INTEGER, gl.UNSIGNED_INT, data);
  renderer.state.unbindTexture();
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, flip);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, premultiply);
  return true;
}

function dropCopy(t: DataArrayTexture) {
  (t.image as { data: Uint32Array }).data = new Uint32Array(0);
  t.source.dataReady = false;
  return t;
}
/** Envoie une page (une couche) à la carte graphique, sans passer par une copie complète. */
function uploadLayer(renderer: WebGLRenderer, t: DataArrayTexture, layer: number, data: Uint32Array) {
  const gl = renderer.getContext() as WebGL2RenderingContext;
  const props = renderer.properties as unknown as { get(x: unknown): { __webglTexture?: WebGLTexture } };
  if (!props.get(t).__webglTexture) renderer.initTexture(t);
  const tex = props.get(t).__webglTexture;
  if (!tex) return;
  const { width, height } = t.image as { width: number; height: number };
  const rg = t.format === RGIntegerFormat;
  const size = width * height * (rg ? 2 : 4);
  let page = data;
  // Dernier morceau d'un nuage : page incomplète, le reste est vide.
  if (data.length < size) (page = new Uint32Array(size)).set(data);
  const flip = gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL);
  const premultiply = gl.getParameter(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL);
  renderer.state.activeTexture(gl.TEXTURE0);
  renderer.state.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
  gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, null);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, layer, width, height, 1, rg ? gl.RG_INTEGER : gl.RGBA_INTEGER, gl.UNSIGNED_INT, page, 0);
  renderer.state.unbindTexture();
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, flip);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, premultiply);
}

const tmpV = new Vector3();
/** Demi-flottant (16 bits) → nombre. */
function half(h: number) {
  const e = (h >>> 10) & 0x1f;
  const f = h & 0x3ff;
  const v = e === 0 ? f * 2 ** -24 : e === 31 ? (f ? NaN : Infinity) : (1 + f / 1024) * 2 ** (e - 15);
  return h & 0x8000 ? -v : v;
}

let pickTarget: WebGLRenderTarget | null = null;
/** Essai : ?pick16 force la voie en demi-flottants (celle des iPhone) sur un ordinateur. */
const FORCE_HALF_PICK = typeof location !== 'undefined' && new URLSearchParams(location.search).has('pick16');
const pickPixel = new Float32Array(4);
const savedClear = new Color();
const pickRay = new Vector3();
const pickAhead = new Vector3();

/** Dessine la profondeur des splats au seul pixel visé ; renvoie ce pixel et le cosinus du rayon. */
/** Nuages écartés du pointage au plus (plages d'indices passées au shader). */
const PICK_SKIP_MAX = 8;

/**
 * Plages d'indices [début, fin) des nuages `skip` dans l'accumulateur affiché par Spark
 * (l'ordre de tous les splats de la scène) ; null si la répartition est illisible.
 */
function skipRanges(spark: SparkRenderer, skip: Set<object>): [number, number][] | null {
  const mapping = (spark as unknown as { display?: { mapping?: { node: object; base: number; count: number }[] } }).display?.mapping;
  if (!Array.isArray(mapping)) return null;
  return mapping.filter((m) => skip.has(m.node)).map((m) => [m.base, m.base + m.count]);
}

function renderPick(renderer: WebGLRenderer, spark: SparkRenderer, camera: Camera, ndc: Vector2, maxDistance = Infinity, box = 1, skip?: Set<object>) {
  const mat = spark.material as unknown as SparkMaterial;
  if (!mat.uniforms.pickDepth) return null;
  const size = renderer.getDrawingBufferSize(new Vector2());
  if (!pickTarget || pickTarget.width !== size.x || pickTarget.height !== size.y) {
    pickTarget?.dispose();
    // Mélange en flottants 32 bits si possible (précision), sinon 16 bits (≈ 0,05 % de la distance).
    const full = renderer.extensions.has('EXT_float_blend') && renderer.extensions.has('EXT_color_buffer_float') && !FORCE_HALF_PICK;
    pickTarget = new WebGLRenderTarget(size.x, size.y, { type: full ? FloatType : HalfFloatType, depthBuffer: false });
  }
  // Seul le pixel visé est dessiné (ciseaux).
  const x = Math.min(size.x - 1, Math.max(0, Math.floor((ndc.x * 0.5 + 0.5) * size.x)));
  const y = Math.min(size.y - 1, Math.max(0, Math.floor((ndc.y * 0.5 + 0.5) * size.y)));
  // Zone carrée de `box` pixels centrée sur le pixel visé (bornée à l'image).
  const hb = box >> 1;
  const x0 = Math.max(0, x - hb);
  const y0 = Math.max(0, y - hb);
  const w = Math.max(1, Math.min(size.x, x0 + box) - x0);
  const h = Math.max(1, Math.min(size.y, y0 + box) - y0);
  pickTarget.scissor.set(x0, y0, w, h);
  pickTarget.scissorTest = true;
  const prevTarget = renderer.getRenderTarget();
  const prevAlpha = renderer.getClearAlpha();
  renderer.getClearColor(savedClear);
  const layers = camera.layers.mask;
  camera.layers.set(PICK_LAYER);
  mat.uniforms.pickDepth.value = true;
  // Distance le long du rayon → profondeur sur l'axe de la caméra.
  camera.getWorldDirection(pickAhead);
  pickRay.set(ndc.x, ndc.y, 0.5).unproject(camera).sub(camera.getWorldPosition(new Vector3())).normalize();
  const cos = pickRay.dot(pickAhead);
  if (mat.uniforms.pickMaxDepth) mat.uniforms.pickMaxDepth.value = Number.isFinite(maxDistance) ? maxDistance * cos : 1e9;
  if (mat.uniforms.pickSkip && skip?.size) {
    const ranges = (skipRanges(spark, skip) ?? []).slice(0, PICK_SKIP_MAX);
    const flat = mat.uniforms.pickSkip.value as Uint32Array;
    ranges.forEach(([a, b], k) => flat.set([a, b], k * 2));
    mat.uniforms.pickSkipN.value = ranges.length;
  }
  // Pas de mise à jour de Spark pendant ce rendu : elle ne garderait que les nuages visibles
  // sur la couche de pointage (aucun) et viderait l'affichage jusqu'à la mise à jour suivante.
  const autoUpdate = spark.autoUpdate;
  spark.autoUpdate = false;
  // Fond de la scène (ciel en cube) retiré : il remplirait chaque pixel, pris pour un splat
  // à ≈ 1 m (points posés en l'air devant la caméra).
  const holder = spark.parent as (Object3D & { background?: unknown }) | null;
  const background = holder?.background;
  if (holder && background) holder.background = null;
  try {
    renderer.setRenderTarget(pickTarget);
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
    renderer.render(spark.parent!, camera);
  } finally {
    if (holder && background) holder.background = background;
    spark.autoUpdate = autoUpdate;
    mat.uniforms.pickDepth.value = false;
    if (mat.uniforms.pickMaxDepth) mat.uniforms.pickMaxDepth.value = 1e9;
    if (mat.uniforms.pickSkipN) mat.uniforms.pickSkipN.value = 0;
    camera.layers.mask = layers;
    renderer.setRenderTarget(prevTarget);
    renderer.setClearColor(savedClear, prevAlpha);
  }
  return { target: pickTarget, x, y, cos, x0, y0, w, h };
}

function distanceOf(px: Float32Array, cos: number): number | null {
  const [depth, weight, , coverage] = px;
  if (!(coverage >= MIN_COVERAGE) || !(weight > 1e-4)) return null;
  return cos > 1e-3 ? depth / weight / cos : null;
}

const pickHalf = new Uint16Array(4);
/**
 * Relit le pixel visé d'une cible en demi-flottants (appareils sans mélange 32 bits : iPhone,
 * iPad). three.js le lirait en HALF_FLOAT dans un tableau 32 bits, ce que WebGL refuse
 * (pixel vide : le sol ne répondait plus au toucher). Lecture en RGBA / FLOAT, toujours
 * permise sur un tampon flottant, sinon en HALF_FLOAT dans un tableau 16 bits décodé.
 */
function readHalfPixel(renderer: WebGLRenderer, target: WebGLRenderTarget, x: number, y: number, out: Float32Array, w = 1, h = 1) {
  const gl = renderer.getContext() as WebGL2RenderingContext;
  const prev = renderer.getRenderTarget();
  out.fill(0);
  try {
    renderer.setRenderTarget(target);
    while (gl.getError() !== gl.NO_ERROR) {
      /* erreurs antérieures écartées */
    }
    gl.readPixels(x, y, w, h, gl.RGBA, gl.FLOAT, out);
    if (gl.getError() !== gl.NO_ERROR) {
      out.fill(0);
      const raw = w * h === 1 ? pickHalf : new Uint16Array(w * h * 4);
      gl.readPixels(x, y, w, h, gl.RGBA, gl.HALF_FLOAT, raw);
      if (gl.getError() === gl.NO_ERROR) for (let i = 0; i < raw.length; i++) out[i] = half(raw[i]);
    }
  } finally {
    renderer.setRenderTarget(prev);
  }
}

function pickDepth(renderer: WebGLRenderer, spark: SparkRenderer, camera: Camera, ndc: Vector2): number | null {
  const r = renderPick(renderer, spark, camera, ndc);
  if (!r) return null;
  if (r.target.texture.type === FloatType) renderer.readRenderTargetPixels(r.target, r.x, r.y, 1, 1, pickPixel);
  else readHalfPixel(renderer, r.target, r.x, r.y, pickPixel);
  return distanceOf(pickPixel, r.cos);
}

/**
 * Part DÉGAGÉE d'une zone de l'écran (0 : entièrement masquée, 1 : rien devant) : seuls les
 * splats à moins de `maxDistance` le long du rayon sont dessinés, dans un carré de `box`
 * pixels autour du point ; un pixel est dégagé si l'opacité devant lui reste sous `opaque`.
 * Pour la ligne de vue : une profondeur moyenne au seul pixel central plaçait un faux
 * obstacle en l'air (feuillage clairsemé, toit autour du point, branche isolée).
 */
async function clearAsync(renderer: WebGLRenderer, spark: SparkRenderer, camera: Camera, ndc: Vector2, maxDistance: number, box: number, opaque: number, skip?: Set<object>): Promise<number> {
  const r = renderPick(renderer, spark, camera, ndc, maxDistance, box, skip);
  if (!r) return 1;
  const px = new Float32Array(r.w * r.h * 4);
  if (r.target.texture.type === FloatType) await renderer.readRenderTargetPixelsAsync(r.target, r.x0, r.y0, r.w, r.h, px);
  else readHalfPixel(renderer, r.target, r.x0, r.y0, px, r.w, r.h);
  let clear = 0;
  for (let i = 3; i < px.length; i += 4) if (!(px[i] >= opaque)) clear++;
  return clear / (r.w * r.h);
}

async function pickDepthAsync(renderer: WebGLRenderer, spark: SparkRenderer, camera: Camera, ndc: Vector2): Promise<number | null> {
  const r = renderPick(renderer, spark, camera, ndc);
  if (!r) return null;
  const px = new Float32Array(4);
  // Demi-flottants : lecture immédiate (un seul pixel), la lecture différée de three.js ayant le même défaut.
  if (r.target.texture.type === FloatType) await renderer.readRenderTargetPixelsAsync(r.target, r.x, r.y, 1, 1, px);
  else readHalfPixel(renderer, r.target, r.x, r.y, px);
  return distanceOf(px, r.cos);
}
