import {
  CanvasTexture,
  DoubleSide,
  PerspectiveCamera,
  Frustum,
  Group,
  ImageBitmapLoader,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  OrthographicCamera,
  SRGBColorSpace,
  type Material,
  type Plane,
  Sphere,
  Sprite,
  SpriteMaterial,
  Texture,
  Vector3,
  Vector4,
  type BufferGeometry,
  type WebGLRenderer,
} from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { DEFAULT_SCAN_LIMITS, type ScanLimits } from '../config/scene-model';
import { perfCount } from '../perfCount';
import { claimHeavy } from '../frameBudget';

/** manifest.json produit par le tuilage (integrations/scan-tiler, ou l'ancien scripts/scan_lod). */
interface ScanManifest {
  tileMax: number;
  levels: number[];
  tiles: {
    id: string;
    geometry: string;
    bbox: { min: [number, number, number]; max: [number, number, number] };
    textures: Record<string, string>;
    /** Taille de la texture au niveau maximal (v2 : hauteur ajustée au contenu). */
    width?: number;
    height?: number;
  }[];
}

export interface ScanLodOptions {
  manifestUrl: string;
  /** Dossier du transcodeur Basis (textures .ktx2). */
  basisTranscoderPath: string;
  /** Matrice monde du gabarit scan.glb (scanTransform) : place le repère local du scan. */
  transform: number[];
  /** Niveau de texture maximal autorisé (px), sur tous les appareils. */
  maxLevel: number;
  /** Budget mémoire GPU des textures au-dessus du niveau de base (Mo). */
  budgetMB: number;
  /** > 1 : monte de niveau plus tôt ; < 1 : plus tard. */
  lodBias: number;
  /** Délai avant de redescendre de niveau (évite le clignotement en orbite). */
  downgradeDelayMs: number;
  /** Matériau éclairé (MeshStandardMaterial) au lieu de sans ombrage. */
  shaded?: boolean;
  /** Limites des tuiles en définition maximale (distance, nombre, ajustement aux FPS). */
  limits?: Partial<ScanLimits>;
  renderer: WebGLRenderer;
  onProgress?: (ratio: number) => void;
}

interface TileState {
  id: string;
  mesh: Mesh<BufferGeometry, MeshBasicMaterial | MeshStandardMaterial>;
  textures: Record<string, string>;
  /** Hauteur / largeur de la texture (1 pour les tuiles carrées). */
  aspect: number;
  sphere: Sphere; // monde
  base: Texture; // niveau minimal, toujours résident
  hi: Texture | null; // niveau courant > base
  level: number;
  loading: number | null;
  wantLowerSince: number;
  screenPx: number;
  /** Distance de la caméra à la surface de la tuile (m), à la dernière mise à jour. */
  dist: number;
  /** Mode debug : couleur du niveau (rgb) et activation (a). */
  debug: { value: Vector4 };
  label: Sprite | null;
}

/**
 * Réessaie une requête qui échoue (ex. 503 passagère de GitHub Pages juste après
 * un déploiement, cache encore froid), avec une attente croissante.
 */
async function withRetry<T>(what: string, fn: () => Promise<T>, tries = 4): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (err) {
      if (i >= tries) throw err;
      const wait = 400 * 2 ** (i - 1) + Math.random() * 200;
      console.info(`[scan] ${what} : échec (essai ${i}/${tries}), nouvel essai dans ${Math.round(wait)} ms`);
      await new Promise((res) => setTimeout(res, wait));
    }
  }
}

/** Exécute `fn` sur chaque élément avec au plus `limit` tâches simultanées. */
async function mapPool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** Requêtes simultanées au chargement initial (évite les 503 des hébergeurs statiques). */
const INITIAL_CONCURRENCY = 8;

/**
 * Mémoire GPU d'une texture avec mipmaps. RGBA8 pour le JPEG (4 o/px) ; pour le
 * KTX2 ETC1S, transcodé en format compressé GPU (0,5 à 1 o/px), on compte 1 o/px.
 */
let bytesPerPixel = 4;
const textureBytes = (size: number, aspect = 1) => (size * size * aspect * bytesPerPixel * 4) / 3;

/**
 * Scan des plafonds en tuiles avec LOD de texture.
 * - Toutes les tuiles (géométrie + texture minimale) sont chargées au départ.
 * - Toutes les ~150 ms, chaque tuile reçoit un niveau cible selon la taille à l'écran de sa
 *   sphère englobante, dans la limite du budget mémoire (priorité aux plus grandes à l'écran).
 * - Montée immédiate, descente après `downgradeDelayMs` ; anciennes textures libérées.
 */
export async function createScanLod(opts: ScanLodOptions) {
  const baseUrl = opts.manifestUrl.slice(0, opts.manifestUrl.lastIndexOf('/') + 1);
  const manifest: ScanManifest = await withRetry('manifest', async () => {
    const res = await fetch(opts.manifestUrl);
    if (!res.ok) throw new Error(`${opts.manifestUrl} : HTTP ${res.status}`);
    return res.json();
  });
  const levels = manifest.levels.filter((l) => l <= opts.maxLevel).sort((a, b) => a - b);
  const minLevel = levels[0];

  const root = new Group();
  root.name = 'scan-lod';
  root.matrixAutoUpdate = false;
  root.matrix.fromArray(opts.transform);
  root.updateMatrixWorld(true);

  const anisotropy = Math.min(4, opts.renderer.capabilities.getMaxAnisotropy());
  const imageLoader = new ImageBitmapLoader().setOptions({ imageOrientation: 'none', premultiplyAlpha: 'none' });
  // Textures .ktx2 (ETC1S) : transcodées dans des workers, sans décodage sur le thread principal.
  const isKtx2 = manifest.tiles.some((t) => Object.values(t.textures).some((f) => f.endsWith('.ktx2')));
  const ktx2Loader = isKtx2 ? new KTX2Loader().setTranscoderPath(opts.basisTranscoderPath).detectSupport(opts.renderer) : null;
  if (isKtx2) bytesPerPixel = 1;

  async function loadTexture(file: string) {
    if (file.endsWith('.ktx2') && ktx2Loader) {
      // Couleur sRGB lue dans le fichier ; flipY toujours faux pour une texture compressée.
      const tex = await withRetry(file, () => ktx2Loader.loadAsync(baseUrl + file));
      tex.anisotropy = anisotropy;
      return tex as Texture;
    }
    const bitmap = await withRetry(file, () => imageLoader.loadAsync(baseUrl + file));
    const tex = new Texture(bitmap as unknown as HTMLImageElement);
    tex.flipY = false; // convention glTF
    tex.colorSpace = SRGBColorSpace;
    tex.anisotropy = anisotropy;
    tex.needsUpdate = true;
    return tex;
  }
  function disposeTexture(tex: Texture) {
    tex.dispose();
    (tex.image as ImageBitmap | undefined)?.close?.();
  }

  // Géométrie compressée meshopt (EXT_meshopt_compression) ; sans effet sur les GLB non compressés.
  const gltfLoader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  let done = 0;
  let missingNormals = 0;
  // Une tuile qui échoue malgré les nouveaux essais est ignorée (trou local dans
  // le scan) plutôt que de faire échouer tout le chargement.
  const loadedTiles = await mapPool(manifest.tiles, INITIAL_CONCURRENCY, async (t): Promise<TileState | null> => {
    try {
      const [gltf, base] = await Promise.all([
        withRetry(t.geometry, () => gltfLoader.loadAsync(baseUrl + t.geometry)),
        loadTexture(t.textures[String(minLevel)]),
      ]);
      let geometry: BufferGeometry | undefined;
      // Transformation du nœud dans le GLB : identité pour les tuiles brutes, et
      // déquantification (échelle + translation) pour les tuiles quantifiées.
      const nodeMatrix = new Matrix4();
      gltf.scene.updateMatrixWorld(true);
      gltf.scene.traverse((o) => {
        if (o instanceof Mesh) {
          geometry = o.geometry;
          nodeMatrix.copy(o.matrixWorld);
        }
      });
      if (!geometry) throw new Error(`tuile ${t.id} sans géométrie`);
      // Éclairé : texture en base, rugosité 1, métal 0 (reflets éteints par scene/lighting.ts).
      const material = opts.shaded ? new MeshStandardMaterial({ map: base, side: DoubleSide, roughness: 1, metalness: 0 }) : new MeshBasicMaterial({ map: base, side: DoubleSide });
      if (opts.shaded && !geometry.attributes.normal) {
        // Tuilage sans normales : calculées par tuile (de légères coutures aux bords).
        geometry.computeVertexNormals();
        missingNormals++;
      }
      const mesh = new Mesh(geometry, material);
      mesh.name = t.id;
      mesh.matrixAutoUpdate = false;
      mesh.matrix.copy(nodeMatrix);
      root.add(mesh);

      const min = new Vector3(...t.bbox.min);
      const max = new Vector3(...t.bbox.max);
      const sphere = new Sphere(min.clone().add(max).multiplyScalar(0.5), min.distanceTo(max) / 2).applyMatrix4(root.matrixWorld);
      return { id: t.id, mesh, textures: t.textures, aspect: t.width && t.height ? t.height / t.width : 1, sphere, base, hi: null, level: minLevel, loading: null, wantLowerSince: 0, screenPx: 0, dist: Infinity, debug: { value: new Vector4() }, label: null };
    } catch (err) {
      console.warn(`[scan] tuile ${t.id} ignorée`, err);
      return null;
    } finally {
      opts.onProgress?.(++done / manifest.tiles.length);
    }
  });
  const tiles = loadedTiles.filter((t): t is TileState => t !== null);
  if (missingNormals) console.warn(`[scan] ${missingNormals} tuile(s) sans normales, calculées au chargement : refaire le tuilage avec normales`);
  if (tiles.length === 0) throw new Error('aucune tuile du scan n’a pu être chargée');
  if (tiles.length < manifest.tiles.length) {
    console.warn(`[scan] ${manifest.tiles.length - tiles.length} tuile(s) sur ${manifest.tiles.length} indisponibles`);
  }
  root.updateMatrixWorld(true);

  const frustum = new Frustum();
  const projView = new Matrix4();
  const budget = opts.budgetMB * 1024 * 1024;
  // Téléchargements de textures HD simultanés (en arrière-plan, après l’affichage).
  const MAX_CONCURRENT = 6;
  let inFlight = 0;
  let lastUpdate = 0;

  // ---- Limites des tuiles en définition maximale ------------------------------------
  const top = levels[levels.length - 1];
  let limits: ScanLimits = { ...DEFAULT_SCAN_LIMITS, ...opts.limits };
  /** Plafond fixé par l'ajustement aux FPS (Infinity : aucun). */
  let autoCap = Infinity;
  /** Tuiles en définition maximale accordées à la dernière mise à jour, et demandées. */
  let topGranted = 0;
  let topWanted = 0;
  // Mesure des images par seconde (fenêtres de 2 s ; une pause de l'onglet est ignorée).
  let lastCall = 0;
  let frames = 0;
  let winStart = 0;
  let fps = 0;
  let calm = 0;
  function measureFps(now: number) {
    if (!lastCall || now - lastCall > 250) {
      lastCall = winStart = now;
      frames = 0;
      return;
    }
    lastCall = now;
    frames++;
    if (now - winStart < 2000) return;
    fps = (frames * 1000) / (now - winStart);
    frames = 0;
    winStart = now;
    if (!limits.autoFps) {
      autoCap = Infinity;
      return;
    }
    const user = limits.hdMax > 0 ? limits.hdMax : Infinity;
    const floor = Math.max(0, Math.min(limits.hdMin, user));
    if (fps < limits.fpsTarget * 0.9) {
      // Trop lent : un quart de tuiles en moins (au moins une), jamais sous le minimum.
      const from = Math.min(autoCap, user, Math.max(topGranted, topWanted));
      autoCap = Math.max(floor, Math.min(from - 1, Math.floor(from * 0.75)));
      calm = 0;
    } else if (fps > limits.fpsTarget * 1.15 && ++calm >= 2 && autoCap !== Infinity) {
      // Marge confortable depuis 4 s : une tuile de plus, jusqu'au plafond choisi.
      autoCap++;
      calm = 0;
      if (autoCap >= user || autoCap > topWanted) autoCap = Infinity;
    }
  }

  // ---- Mode debug : niveau de chaque tuile ------------------------------------------
  // Faces avant en couleur unie (noir : plus petit niveau ; blanc : niveau maximal ; gris
  // entre les deux), sans lumière ni brume ; découpe et faces arrière inchangées. Le code
  // est injecté au premier passage en debug, après les autres réglages des matériaux.
  let debugOn = false;
  const injected = new WeakSet<Material>();
  function inject(t: TileState) {
    const m = t.mesh.material;
    if (injected.has(m)) return;
    injected.add(m);
    const prevCompile = m.onBeforeCompile.bind(m);
    const prevKey = m.customProgramCacheKey.bind(m);
    m.onBeforeCompile = (shader, r) => {
      prevCompile(shader, r);
      shader.uniforms.uScanDebug = t.debug;
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform vec4 uScanDebug;')
        .replace('#include <dithering_fragment>', '#include <dithering_fragment>\n\tif (uScanDebug.a > 0.5 && gl_FrontFacing) gl_FragColor = vec4(uScanDebug.rgb, 1.0);');
    };
    m.customProgramCacheKey = () => `${prevKey()}|scanDebug`;
    m.needsUpdate = true;
  }
  const shade = (level: number) => (levels.length < 2 ? 1 : Math.log2(level / minLevel) / Math.log2(top / minLevel));
  // Étiquettes « tuile 256 » au centre de chaque tuile, visibles à travers les murs.
  const labelMats = new Map<number, SpriteMaterial>();
  function labelMat(level: number) {
    let m = labelMats.get(level);
    if (!m) {
      const c = document.createElement('canvas');
      c.width = 256;
      c.height = 64;
      const g = c.getContext('2d')!;
      g.fillStyle = 'rgba(17, 17, 17, 0.82)';
      g.beginPath();
      g.roundRect(4, 6, 248, 52, 26);
      g.fill();
      g.fillStyle = level === top ? '#ffffff' : '#ffd166';
      g.font = '600 30px system-ui, sans-serif';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(`tuile ${level}`, 128, 33);
      const tex = new CanvasTexture(c);
      tex.colorSpace = SRGBColorSpace;
      m = new SpriteMaterial({ map: tex, depthTest: false, depthWrite: false, sizeAttenuation: false, toneMapped: false, fog: false, transparent: true });
      labelMats.set(level, m);
    }
    return m;
  }
  const labels = new Group();
  labels.name = 'scan-debug-etiquettes';
  function refreshDebug(t: TileState) {
    const g = shade(t.level);
    t.debug.value.set(g, g, g, debugOn ? 1 : 0);
    if (t.label) t.label.material = labelMat(t.level);
  }
  function setDebug(on: boolean) {
    debugOn = on;
    for (const t of tiles) {
      if (on) inject(t);
      if (on && !t.label) {
        t.label = new Sprite(labelMat(t.level));
        t.label.position.copy(t.sphere.center);
        t.label.scale.set(0.18, 0.045, 1);
        t.label.renderOrder = 1e7;
        labels.add(t.label);
      }
      refreshDebug(t);
    }
    if (on) (root.parent ?? root).add(labels);
    else labels.removeFromParent();
  }

  function setLevel(tile: TileState, level: number) {
    if (level === minLevel) {
      if (tile.hi) disposeTexture(tile.hi);
      tile.hi = null;
      tile.mesh.material.map = tile.base;
      tile.level = minLevel;
      refreshDebug(tile);
      return;
    }
    if (inFlight >= MAX_CONCURRENT || tile.loading !== null) return;
    tile.loading = level;
    inFlight++;
    loadTexture(tile.textures[String(level)])
      // Mise en place (envoi à la carte graphique) à son tour : une par image au plus.
      .then((tex) => new Promise<Texture>((r) => turns.push(() => r(tex))))
      .then((tex) => {
        if (tile.loading !== level) return disposeTexture(tex); // cible changée entre-temps
        const old = tile.hi;
        tile.hi = tex;
        perfCount(`Tuile : texture ${level} reçue`);
        tile.mesh.material.map = tex;
        tile.level = level;
        refreshDebug(tile);
        if (old) disposeTexture(old);
      })
      .catch((err) => console.warn(`[scan] texture ${tile.id}@${level}`, err))
      .finally(() => {
        if (tile.loading === level) tile.loading = null;
        inFlight--;
      });
  }

  /** Textures reçues en attente de mise en place (une par image, voir frameBudget). */
  const turns: (() => void)[] = [];

  // Caméra virtuelle placée à la destination d'une transition (visite guidée).
  const aheadCam = new PerspectiveCamera();
  const aheadFrustum = new Frustum();

  /**
   * Choisit le niveau de chaque tuile pour la caméra donnée (appelé à chaque image).
   * `lookahead` : destination d'une transition ; les tuiles vues depuis là passent
   * en haute définition en priorité, avant même l'arrivée.
   */
  function update(
    cam: PerspectiveCamera | OrthographicCamera,
    lookahead?: { position: Vector3; target: Vector3 } | null,
    now = performance.now(),
    /** Plan de coupe (carte, vues de face) : les tuiles entièrement devant sont ignorées. */
    clip?: Plane | null,
  ) {
    // Appelée à chaque image : mesure des FPS (ajustement automatique).
    if (cam instanceof PerspectiveCamera) measureFps(now);
    // Une texture reçue mise en place par image, si aucun autre calcul lourd ne l'occupe.
    if (turns.length && claimHeavy('tuile')) turns.shift()!();
    if (now - lastUpdate < 150) return;
    lastUpdate = now;
    projView.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    frustum.setFromProjectionMatrix(projView);
    const viewH = opts.renderer.domElement.height; // pixels réels (pixelRatio inclus)
    // Caméra orthogonale (carte) : taille à l'écran indépendante de la distance.
    const ortho = cam instanceof OrthographicCamera ? (viewH * cam.zoom) / (cam.top - cam.bottom) : 0;
    const k = cam instanceof PerspectiveCamera ? viewH / (2 * Math.tan((cam.fov * Math.PI) / 360)) : 0;
    if (lookahead && cam instanceof PerspectiveCamera) {
      aheadCam.fov = cam.fov;
      aheadCam.aspect = cam.aspect;
      aheadCam.near = cam.near;
      aheadCam.far = cam.far;
      aheadCam.updateProjectionMatrix();
      aheadCam.position.copy(lookahead.position);
      aheadCam.lookAt(lookahead.target);
      aheadCam.updateMatrixWorld();
      projView.multiplyMatrices(aheadCam.projectionMatrix, aheadCam.matrixWorldInverse);
      aheadFrustum.setFromProjectionMatrix(projView);
    }

    // 1. Taille à l'écran (px) de chaque tuile, qu'elle soit dans le champ ou non :
    //    une tuile proche hors champ garde sa définition si le budget le permet
    //    (pas de rechargement en orbite).
    // 2. Budget servi par paliers : d'abord les tuiles dans le champ (et celles de la
    //    destination d'une transition), puis les autres ; à palier égal, les plus
    //    grandes à l'écran. Sans ces paliers, à l'intérieur du Panthéon, les tuiles
    //    qui entourent la caméra (hors champ, mais énormes à l'écran) prenaient tout
    //    le budget et l'œuvre regardée restait en 256.
    const tier = new Map<TileState, number>();
    for (const t of tiles) {
      if (ortho) {
        t.screenPx = 2 * t.sphere.radius * ortho;
        const cut = clip && clip.distanceToPoint(t.sphere.center) < -t.sphere.radius;
        // Tuile coupée : aucune définition utile (elle n'est pas dessinée).
        if (cut) t.screenPx = 0;
        tier.set(t, !cut && frustum.intersectsSphere(t.sphere) ? 2 : 0);
        continue;
      }
      const d = Math.max(cam.position.distanceTo(t.sphere.center) - t.sphere.radius, 0.01);
      t.dist = d;
      t.screenPx = ((2 * t.sphere.radius) / d) * k;
      let level = frustum.intersectsSphere(t.sphere) ? 2 : 0;
      if (lookahead && aheadFrustum.intersectsSphere(t.sphere)) {
        const da = Math.max(lookahead.position.distanceTo(t.sphere.center) - t.sphere.radius, 0.01);
        t.screenPx = Math.max(t.screenPx, ((2 * t.sphere.radius) / da) * k);
        level = Math.max(level, 1);
      }
      tier.set(t, level);
    }
    const order = [...tiles].sort((a, b) => tier.get(b)! - tier.get(a)! || b.screenPx - a.screenPx);

    // Définition maximale : au-delà de la distance choisie, jamais ; avec un plafond, seules
    // les tuiles visibles en ont, dans l'ordre : les plus proches (sous « proximité »), puis
    // les plus proches du centre de l'écran. Le plafond ne fait que retirer : la taille à
    // l'écran (et la distance) décident toujours qui en a besoin.
    const persp = !ortho && cam instanceof PerspectiveCamera;
    const tooFar = (t: TileState) => persp && limits.hdDistance > 0 && t.dist > limits.hdDistance;
    const needsTop = (t: TileState) => {
      if (levels.length < 2 || tooFar(t)) return false;
      const i = levels.findIndex((l) => l >= t.screenPx * opts.lodBias);
      return i < 0 || i === levels.length - 1;
    };
    const cap = Math.min(limits.hdMax > 0 ? limits.hdMax : Infinity, autoCap);
    let allowTop: Set<TileState> | null = null;
    if (persp && cap < Infinity) {
      const fwd = cam.getWorldDirection(new Vector3());
      const to = new Vector3();
      const angle = (t: TileState) => fwd.angleTo(to.copy(t.sphere.center).sub(cam.position));
      const near = (t: TileState) => t.dist <= limits.nearDistance;
      const list = tiles.filter((t) => tier.get(t) === 2 && needsTop(t));
      topWanted = list.length;
      list.sort((a, b) => (near(a) !== near(b) ? (near(a) ? -1 : 1) : near(a) ? a.dist - b.dist : angle(a) - angle(b)));
      allowTop = new Set(list.slice(0, cap));
    } else topWanted = tiles.filter((t) => tier.get(t) === 2 && needsTop(t)).length;
    topGranted = 0;

    let used = 0;
    for (const t of order) {
      const wanted = t.screenPx * opts.lodBias;
      let i = levels.findIndex((l) => l >= wanted);
      if (i < 0) i = levels.length - 1;
      if (levels[i] === top && levels.length > 1 && (tooFar(t) || (allowTop && !allowTop.has(t)))) i = levels.length - 2;
      // Hors budget : niveau inférieur (pas forcément la moitié, ex. 2048 → 256).
      while (i > 0 && used + textureBytes(levels[i], t.aspect) > budget) i--;
      const level = levels[i];
      if (level > minLevel) used += textureBytes(level, t.aspect);
      if (level === top && levels.length > 1) topGranted++;

      if (level > t.level) {
        t.wantLowerSince = 0;
        if (t.loading !== level) setLevel(t, level);
      } else if (level < t.level) {
        if (!t.wantLowerSince) t.wantLowerSince = now;
        if (now - t.wantLowerSince >= opts.downgradeDelayMs) {
          t.wantLowerSince = 0;
          t.loading = null;
          setLevel(t, level);
        }
      } else {
        t.wantLowerSince = 0;
      }
    }
  }

  function stats() {
    const perLevel: Record<number, number> = {};
    let bytes = 0;
    for (const t of tiles) {
      perLevel[t.level] = (perLevel[t.level] ?? 0) + 1;
      bytes += textureBytes(minLevel, t.aspect) + (t.level > minLevel ? textureBytes(t.level, t.aspect) : 0);
    }
    return {
      perLevel,
      textureMB: Math.round(bytes / 1048576),
      loading: inFlight,
      /** Images par seconde mesurées (fenêtre de 2 s), plafond effectif (null : aucun), tuiles en définition maximale accordées / demandées. */
      fps: Math.round(fps * 10) / 10,
      cap: Number.isFinite(Math.min(limits.hdMax > 0 ? limits.hdMax : Infinity, autoCap)) ? Math.min(limits.hdMax > 0 ? limits.hdMax : Infinity, autoCap) : null,
      top: { level: top, granted: topGranted, wanted: topWanted },
    };
  }

  return {
    root,
    tiles,
    levels,
    update,
    stats,
    setDebug,
    get debug() {
      return debugOn;
    },
    /** Limites des tuiles en définition maximale, à chaud. */
    setLimits(patch: Partial<ScanLimits>) {
      limits = { ...limits, ...patch };
      if (!limits.autoFps) autoCap = Infinity;
      lastUpdate = 0;
    },
    get limits(): Readonly<ScanLimits> {
      return limits;
    },
    dispose() {
      setDebug(false);
      for (const m of labelMats.values()) {
        m.map?.dispose();
        m.dispose();
      }
      for (const t of tiles) {
        if (t.hi) disposeTexture(t.hi);
        disposeTexture(t.base);
        t.mesh.geometry.dispose();
        t.mesh.material.dispose();
      }
      ktx2Loader?.dispose();
      root.removeFromParent();
    },
  };
}
