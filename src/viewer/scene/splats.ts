import { Color, FloatType, Group, HalfFloatType, MathUtils, Vector2, Vector3, WebGLRenderTarget, type Camera, type Scene, type WebGLRenderer } from 'three';
import { SparkRenderer, SplatMesh } from '@sparkjsdev/spark';
import type { SplatObject } from '../config/scene-model';

/**
 * NUAGES DE SPLATS GAUSSIENS (Spark 2). Un seul rendu Spark pour toute la scène ; chaque
 * objet « splat » de scene.json devient un SplatMesh sous une racine (outliner, visibilité).
 * - .rad : arbre de niveaux de détail chargé par morceaux selon la vue (seuls les morceaux
 *   utiles sont téléchargés) ; .spz / .ply : fichier entier.
 * - Budget par image : nombre de splats affichés choisi par Spark selon l'appareil
 *   (≈ 1 à 1,5 million sur mobile, 2,5 millions sur ordinateur), multiplié par `detail`.
 * - Mobile : pas de splats plus petits que 2 px (invisibles, mais coûteux), détail réduit
 *   sur les bords de l'écran et derrière la caméra (réglages de l'ancienne carte).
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
export type SplatsOptions = {
  renderer: WebGLRenderer;
  scene: Scene;
  objects: SplatObject[];
  mobile: boolean;
  /** URL depuis la racine du site (préfixée par la base). */
  url: (file: string) => string;
  onProgress?: (ratio: number) => void;
};

export function createSplats(o: SplatsOptions) {
  const roots = new Map<string, Group>();
  const meshes = new Map<string, SplatMesh>();
  if (!o.objects.length) return { roots, meshes, ready: Promise.resolve(), pickDistance: (): number | null => null, pickDistanceAsync: async (): Promise<number | null> => null, stats: () => null, setDetail() {}, setEnabled() {}, dispose() {} };

  const spark = new SparkRenderer({
    renderer: o.renderer,
    // Pas de splats sous 2 px sur mobile (1 px sur ordinateur) : gain net, différence invisible.
    lodRenderScale: o.mobile ? 2 : 1,
    // Détail plein au centre (30°), réduit jusqu'aux bords (75°) puis derrière la caméra.
    coneFov0: 30,
    coneFov: 75,
    coneFoveate: 0.4,
    behindFoveate: 0.03,
  });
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
    mesh.name = `${obj.id}:splats`;
    root.add(mesh);
    o.scene.add(root);
    roots.set(obj.id, root);
    meshes.set(obj.id, mesh);
    ready.push(
      mesh.initialized.then(
        () => {
          progress.set(obj.id, 1);
          report();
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
    /** Splats affichés à la dernière image. */
    stats: () => ({ active: spark.activeSplats }),
    /** Détail (1 : réglage de l'appareil ; 0,5 : moitié moins de splats par image). */
    setDetail(scale: number) {
      spark.lodSplatScale = scale;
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
