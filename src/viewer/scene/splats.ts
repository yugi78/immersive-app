import { Box3, Color, FloatType, Group, HalfFloatType, MathUtils, Vector2, Vector3, WebGLRenderTarget, type Camera, type Scene, type WebGLRenderer } from 'three';
import { SparkRenderer, SplatMesh } from '@sparkjsdev/spark';
import { splatLodOf, type SplatLodDef, type SplatObject } from '../config/scene-model';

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
};

export function createSplats(o: SplatsOptions) {
  const roots = new Map<string, Group>();
  const meshes = new Map<string, SplatMesh>();
  if (!o.objects.length) return { roots, meshes, ready: Promise.resolve(), pickDistance: (): number | null => null, pickDistanceAsync: async (): Promise<number | null> => null, stats: () => null, setDetail() {}, setLod() {}, setLodDetail() {}, worldBounds: (): Box3 | null => null, setEnabled() {}, dispose() {} };

  const startLod = splatLodOf(o.lod);
  const startDevice = o.mobile ? startLod.mobile : startLod.desktop;
  const spark = new SparkRenderer({
    renderer: o.renderer,
    // Mémoire des nuages .rad : un multiple de la page de Spark (65 536 splats), fixée ici.
    maxPagedSplats: Math.max(16, Math.round((startDevice.memory * 1e6) / PAGE)) * PAGE,
  });
  /** Budget de l'appareil (millions), avant le multiplicateur `detail`. */
  let device = startDevice;
  let detail = 1;
  /** Applique un réglage de LOD (en direct, sauf la mémoire). */
  function applyLod(def: SplatLodDef, d = def[o.mobile ? 'mobile' : 'desktop']) {
    device = d;
    spark.lodSplatCount = Math.round(d.budget * 1e6 * detail);
    spark.lodSplatScale = 1;
    spark.lodRenderScale = d.minPixels;
    spark.coneFov0 = def.coneFull;
    spark.coneFov = Math.max(def.coneFull, def.coneEdge);
    spark.coneFoveate = def.edgeDetail;
    spark.behindFoveate = def.behindDetail;
    spark.lodCleanupTimeoutMs = def.releaseSeconds * 1000;
    spark.lodDirty = true;
  }
  applyLod(startLod);

  // BORNES DES NUAGES (repère du nuage) pour la distance d'affichage. Un .rad ne les donne
  // pas : on les lit dans chaque morceau reçu, au passage vers la carte graphique (le premier
  // morceau, la racine du LOD, couvre déjà tout le nuage en basse définition).
  const bounds = new Map<SplatMesh, Box3>();
  const byPaged = new Map<unknown, SplatMesh>();
  type Pager = { uploadPage: (page: number, packed: Uint32Array, ...rest: unknown[]) => void; pageToSplatsChunk: ({ splats: unknown } | undefined)[] };
  let pagerRef: Pager | undefined;
  Object.defineProperty(spark, 'pager', {
    configurable: true,
    get: () => pagerRef,
    set: (p: Pager | undefined) => {
      pagerRef = p;
      if (!p) return;
      const upload = p.uploadPage.bind(p);
      p.uploadPage = (page, packed, ...rest) => {
        const mesh = byPaged.get(p.pageToSplatsChunk[page]?.splats);
        if (mesh) growBounds(mesh, packed);
        upload(page, packed, ...rest);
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
  spark.lodCleanupTimeoutMs = startLod.releaseSeconds * 1000;
  spark.name = 'spark';
  o.scene.add(spark);
  installPickDepth(spark);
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
          // Nuage entier en mémoire : bornes lues tout de suite (les .rad : au fil des morceaux).
          if (!mesh.paged) {
            try {
              const b = mesh.getBoundingBox(true);
              if (!b.isEmpty()) bounds.set(mesh, b);
            } catch {
              /* bornes indisponibles : pas de distance d'affichage */
            }
          }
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
      spark.lodSplatCount = Math.round(device.budget * 1e6 * detail);
      spark.lodDirty = true;
    },
    /**
     * Réglages de LOD (back-office) ; `as` : appareil à imiter (aperçu du réglage mobile sur
     * ordinateur). La mémoire ne change qu'au rechargement de la page.
     */
    setLod(def: Partial<SplatLodDef> | undefined, as?: 'desktop' | 'mobile') {
      const full = splatLodOf(def);
      applyLod(full, as ? full[as] : undefined);
    },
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
    dispose() {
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
    const vs = swap(swap(mat.vertexShader, 'out vec3 vNdc;', 'out vec3 vNdc;\nout float vPickDepth;'), /(vec3 viewCenter = [^\n]*\n)/, '$1    vPickDepth = -viewCenter.z;\n');
    let fs = swap(mat.fragmentShader, 'in vec3 vNdc;', 'in vec3 vNdc;\nin float vPickDepth;');
    fs = swap(fs, 'uniform bool encodeLinear;', 'uniform bool encodeLinear;\nuniform bool pickDepth;');
    fs = swap(fs, '    if (encodeLinear) {', '    if (pickDepth) {\n        rgba.rgb = vec3(vPickDepth, 1.0, 0.0);\n    } else if (encodeLinear) {');
    mat.vertexShader = vs;
    mat.fragmentShader = fs;
    mat.uniforms.pickDepth = { value: false };
    mat.needsUpdate = true;
  } catch (err) {
    // Version de Spark différente : pointage sur les splats indisponible, rendu inchangé.
    console.warn('[splats] pointage par profondeur indisponible', err);
  }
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
const pickPixel = new Float32Array(4);
const savedClear = new Color();
const pickRay = new Vector3();
const pickAhead = new Vector3();

/** Dessine la profondeur des splats au seul pixel visé ; renvoie ce pixel et le cosinus du rayon. */
function renderPick(renderer: WebGLRenderer, spark: SparkRenderer, camera: Camera, ndc: Vector2) {
  const mat = spark.material as unknown as SparkMaterial;
  if (!mat.uniforms.pickDepth) return null;
  const size = renderer.getDrawingBufferSize(new Vector2());
  if (!pickTarget || pickTarget.width !== size.x || pickTarget.height !== size.y) {
    pickTarget?.dispose();
    // Mélange en flottants 32 bits si possible (précision), sinon 16 bits (≈ 0,05 % de la distance).
    const full = renderer.extensions.has('EXT_float_blend') && renderer.extensions.has('EXT_color_buffer_float');
    pickTarget = new WebGLRenderTarget(size.x, size.y, { type: full ? FloatType : HalfFloatType, depthBuffer: false });
  }
  // Seul le pixel visé est dessiné (ciseaux).
  const x = Math.min(size.x - 1, Math.max(0, Math.floor((ndc.x * 0.5 + 0.5) * size.x)));
  const y = Math.min(size.y - 1, Math.max(0, Math.floor((ndc.y * 0.5 + 0.5) * size.y)));
  pickTarget.scissor.set(x, y, 1, 1);
  pickTarget.scissorTest = true;
  const prevTarget = renderer.getRenderTarget();
  const prevAlpha = renderer.getClearAlpha();
  renderer.getClearColor(savedClear);
  const layers = camera.layers.mask;
  camera.layers.set(PICK_LAYER);
  mat.uniforms.pickDepth.value = true;
  // Pas de mise à jour de Spark pendant ce rendu : elle ne garderait que les nuages visibles
  // sur la couche de pointage (aucun) et viderait l'affichage jusqu'à la mise à jour suivante.
  const autoUpdate = spark.autoUpdate;
  spark.autoUpdate = false;
  try {
    renderer.setRenderTarget(pickTarget);
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
    renderer.render(spark.parent!, camera);
  } finally {
    spark.autoUpdate = autoUpdate;
    mat.uniforms.pickDepth.value = false;
    camera.layers.mask = layers;
    renderer.setRenderTarget(prevTarget);
    renderer.setClearColor(savedClear, prevAlpha);
  }
  // Profondeur (axe de la caméra) → distance le long du rayon.
  camera.getWorldDirection(pickAhead);
  pickRay.set(ndc.x, ndc.y, 0.5).unproject(camera).sub(camera.getWorldPosition(new Vector3())).normalize();
  return { target: pickTarget, x, y, cos: pickRay.dot(pickAhead) };
}

function distanceOf(px: Float32Array, cos: number): number | null {
  const [depth, weight, , coverage] = px;
  if (!(coverage >= MIN_COVERAGE) || !(weight > 1e-4)) return null;
  return cos > 1e-3 ? depth / weight / cos : null;
}

function pickDepth(renderer: WebGLRenderer, spark: SparkRenderer, camera: Camera, ndc: Vector2): number | null {
  const r = renderPick(renderer, spark, camera, ndc);
  if (!r) return null;
  renderer.readRenderTargetPixels(r.target, r.x, r.y, 1, 1, pickPixel);
  return distanceOf(pickPixel, r.cos);
}

async function pickDepthAsync(renderer: WebGLRenderer, spark: SparkRenderer, camera: Camera, ndc: Vector2): Promise<number | null> {
  const r = renderPick(renderer, spark, camera, ndc);
  if (!r) return null;
  const px = new Float32Array(4);
  await renderer.readRenderTargetPixelsAsync(r.target, r.x, r.y, 1, 1, px);
  return distanceOf(px, r.cos);
}
