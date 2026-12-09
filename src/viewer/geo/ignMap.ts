import {
  BufferAttribute,
  BufferGeometry,
  Box3,
  CanvasTexture,
  Color,
  Frustum,
  Matrix4,
  Group,
  LinearFilter,
  Mesh,
  MeshBasicMaterial,
  SRGBColorSpace,
  Texture,
  Vector3,
  Vector4,
  type Camera,
  type WebGLProgramParametersWithUniforms,
} from 'three';

/**
 * CARTE IGN EN 3D (Géoplateforme, sans clé) : photographies aériennes en tuiles Lambert 93
 * (HR.ORTHOIMAGERY.ORTHOPHOTOS.L93, pyramide 2154_10cm_6_20) posées sur le relief de l'IGN
 * (ELEVATION.ELEVATIONGRIDCOVERAGE.HIGHRES, même découpage demandé en WMS, altitudes
 * NGF-IGN69 en flottants).
 *
 * Repère : une géo-origine (E, N, altitude) en Lambert 93 est le (0, 0, 0) de la carte ;
 * X vers l'Est, Y vers le haut, −Z vers le Nord (grille Lambert). Les tuiles sont choisies
 * selon la distance à la caméra (plus fines près d'elle), une tuile ne laissant place à ses
 * quatre filles qu'une fois toutes chargées (pas de trou), jupes sous les bords (pas de fente
 * entre deux niveaux).
 *
 * Rendu sans effet sur la scène : matériau non éclairé (ni lumière, ni ombre portée ou reçue),
 * exclu de la capture des sondes (userData.noCapture). Le groupe peut être placé (carte sous une
 * scène géoréférencée) : le choix des tuiles suit la caméra dans le repère de la carte. Découpe :
 * un masque dans le plan horizontal du monde retire la carte dans des zones (sous la scène).
 */

const WMTS = 'https://data.geopf.fr/wmts';
const WMS = 'https://data.geopf.fr/wms-r';
const ORTHO = 'HR.ORTHOIMAGERY.ORTHOPHOTOS.L93';
const RELIEF = 'ELEVATION.ELEVATIONGRIDCOVERAGE.HIGHRES';
const TMS = '2154_10cm_6_20';
/** Coin haut gauche de la pyramide (X, Y Lambert 93). */
const TOP = 12_000_000;
/** Côté d'une tuile au niveau 6 (256 px × 3 276,8 m), divisé par 2 à chaque niveau. */
const SIZE6 = 838_860.8;
export const tileSize = (level: number) => SIZE6 / 2 ** (level - 6);
/** Points du relief par côté de tuile. */
const GRID = 33;
/** Niveau le plus fin demandé au service de relief (tuile de 409,6 m, grille de 12,8 m). */
const RELIEF_MAX = 17;
const RELIEF_CONCURRENCY = 3;

export interface IgnMapOptions {
  /** Niveau le plus fin (20 : photos à 20 cm, tuiles de 51,2 m). */
  maxLevel?: number;
  /** Niveau des tuiles de départ (11 : 26,2 km). */
  rootLevel?: number;
  /** Rayon couvert autour de la géo-origine (m). */
  radius?: number;
  /** Découpe quand la caméra est à moins de `split` × le côté de la tuile. */
  split?: number;
  /** Requêtes simultanées. */
  concurrency?: number;
  /** Tone mapping de la photo (rendu direct) : non pour le géoréférencement, oui pour les visiteurs. */
  toneMapped?: boolean;
  /** Chaque tuile créée (ex. brume ajoutée à son matériau). */
  onTile?: (mesh: Mesh) => void;
}

/**
 * Masque de découpe : zones (contours et trous, coordonnées XZ du monde) où la carte est retirée,
 * rendues dans une image en niveaux de gris couvrant leur boîte englobante.
 */
export interface MapCut {
  rings: { outline: [number, number][]; holes?: [number, number][][] }[];
}

type State = 'idle' | 'loading' | 'ready' | 'failed';
interface Tile {
  key: string;
  level: number;
  col: number;
  row: number;
  state: State;
  mesh: Mesh | null;
  used: number;
  /** Pas de nouvelle demande avant (ms, horloge de performance) : service saturé. */
  retryAt?: number;
  abort?: AbortController;
}

export interface IgnMap {
  readonly group: Group;
  /** Géo-origine [E, N, altitude] en Lambert 93 / NGF-IGN69. */
  readonly origin: [number, number, number] | null;
  setOrigin(origin: [number, number, number] | null): void;
  /** Zones où la carte est retirée (null : aucune). */
  setCut(cut: MapCut | null): void;
  /** Luminosité de la photo (1 : telle quelle). */
  setBrightness(b: number): void;
  /** Chaque image : choix des tuiles selon la caméra. */
  update(camera: Camera): void;
  /** Coordonnées de la carte (repère de la scène) → Lambert 93 [E, N, altitude]. */
  toLambert(p: Vector3): [number, number, number] | null;
  /** Lambert 93 → coordonnées de la carte. */
  fromLambert(e: number, n: number, h: number, out?: Vector3): Vector3 | null;
  stats(): { drawn: number; loaded: number; loading: number; failed: number };
  /** Libère toutes les tuiles (mémoire), en gardant les réglages : rechargées au prochain update. */
  release(): void;
  dispose(): void;
}

export function createIgnMap(opts: IgnMapOptions = {}): IgnMap {
  const maxLevel = opts.maxLevel ?? 20;
  const rootLevel = opts.rootLevel ?? 11;
  const radius = opts.radius ?? 25_000;
  const split = opts.split ?? 2.2;
  const concurrency = opts.concurrency ?? 8;

  const group = new Group();
  group.name = 'carte-ign';
  group.matrixAutoUpdate = false;
  // Ni sondes de lumière (capture), ni pointage des objets : seulement de l'arrière-plan.
  group.userData.noCapture = true;
  const toneMapped = opts.toneMapped ?? false;

  // ---- Découpe et luminosité : uniformes partagés par toutes les tuiles ----------------------
  const cutUniforms = {
    uIgnCut: { value: null as Texture | null },
    uIgnCutBox: { value: new Vector4(0, 0, 1, 1) },
    uIgnCutOn: { value: 0 },
  };
  let brightness = 1;
  const injectCut = (shader: WebGLProgramParametersWithUniforms) => {
    Object.assign(shader.uniforms, cutUniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vIgnXZ;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvIgnXZ = (modelMatrix * vec4(transformed, 1.0)).xz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vIgnXZ;\nuniform sampler2D uIgnCut;\nuniform vec4 uIgnCutBox;\nuniform float uIgnCutOn;')
      .replace(
        'void main() {',
        `void main() {
  if (uIgnCutOn > 0.5) {
    vec2 cutUv = (vIgnXZ - uIgnCutBox.xy) / uIgnCutBox.zw;
    if (all(greaterThanEqual(cutUv, vec2(0.0))) && all(lessThanEqual(cutUv, vec2(1.0))) && texture2D(uIgnCut, cutUv).r > 0.5) discard;
  }`,
      );
  };
  let cutTex: CanvasTexture | null = null;
  function setCut(cut: MapCut | null) {
    cutTex?.dispose();
    cutTex = null;
    cutUniforms.uIgnCutOn.value = 0;
    const rings = cut?.rings.filter((r) => r.outline.length >= 3) ?? [];
    if (!rings.length || typeof document === 'undefined') return;
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    for (const r of rings)
      for (const [x, z] of r.outline) {
        x0 = Math.min(x0, x); z0 = Math.min(z0, z); x1 = Math.max(x1, x); z1 = Math.max(z1, z);
      }
    // Marge d'un pixel autour des zones ; 2048 px au plus sur le grand côté.
    const span = Math.max(x1 - x0, z1 - z0, 1);
    const px = span / 2000;
    x0 -= px * 4; z0 -= px * 4; x1 += px * 4; z1 += px * 4;
    const w = Math.max(2, Math.ceil((x1 - x0) / px));
    const h = Math.max(2, Math.ceil((z1 - z0) / px));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const g = canvas.getContext('2d')!;
    g.fillStyle = '#000';
    g.fillRect(0, 0, w, h);
    g.fillStyle = '#fff';
    for (const r of rings) {
      g.beginPath();
      for (const ring of [r.outline, ...(r.holes ?? [])]) {
        ring.forEach(([x, z], i) => (i ? g.lineTo : g.moveTo).call(g, (x - x0) / px, (z - z0) / px));
        g.closePath();
      }
      g.fill('evenodd');
    }
    cutTex = new CanvasTexture(canvas);
    cutTex.flipY = false;
    cutTex.minFilter = cutTex.magFilter = LinearFilter;
    cutTex.generateMipmaps = false;
    cutUniforms.uIgnCut.value = cutTex;
    cutUniforms.uIgnCutBox.value.set(x0, z0, x1 - x0, z1 - z0);
    cutUniforms.uIgnCutOn.value = 1;
  }

  // Repère de la carte : caméra ramenée dedans (groupe éventuellement placé sous une scène).
  const inv = new Matrix4();
  let origin: [number, number, number] | null = null;
  const tiles = new Map<string, Tile>();
  const queue: Tile[] = [];
  let inFlight = 0;
  let frame = 0;
  const cam = new Vector3();
  const grey = new Color(0x8a8f94);

  const keyOf = (l: number, c: number, r: number) => `${l}/${c}/${r}`;
  function tile(l: number, c: number, r: number): Tile {
    const k = keyOf(l, c, r);
    let t = tiles.get(k);
    if (!t) {
      t = { key: k, level: l, col: c, row: r, state: 'idle', mesh: null, used: 0 };
      tiles.set(k, t);
    }
    return t;
  }
  /** Bornes Lambert d'une tuile : [Xmin, Ymin, Xmax, Ymax]. */
  const bounds = (t: { level: number; col: number; row: number }) => {
    const s = tileSize(t.level);
    return [t.col * s, TOP - (t.row + 1) * s, (t.col + 1) * s, TOP - t.row * s] as const;
  };

  function request(t: Tile) {
    if (t.state !== 'idle' || (t.retryAt && performance.now() < t.retryAt)) return;
    t.state = 'loading';
    queue.push(t);
  }
  function pump() {
    // Les plus grosses tuiles d'abord (elles couvrent la vue), puis les plus récemment voulues.
    queue.sort((a, b) => a.level - b.level || b.used - a.used);
    while (inFlight < concurrency && queue.length) {
      const t = queue.shift()!;
      if (frame - t.used > 30) {
        // Plus voulue : remise à plus tard.
        t.state = 'idle';
        continue;
      }
      inFlight++;
      load(t).finally(() => {
        inFlight--;
        pump();
      });
    }
  }

  /**
   * Relief : le service de l'IGN limite le débit (réponses 429). On ne le demande que jusqu'au
   * niveau RELIEF_MAX (grille de 12,8 m) ; les tuiles plus fines reprennent la grille de leur
   * ancêtre, rééchantillonnée. Demandes limitées en nombre, relancées en cas de refus.
   */
  const reliefCache = new Map<string, Promise<Float32Array | 'none' | 'retry'>>();
  let reliefBusy = 0;
  const reliefWait: (() => void)[] = [];
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  async function fetchRelief(level: number, col: number, row: number): Promise<Float32Array | 'none' | 'retry'> {
    const [x0, y0, x1, y1] = bounds({ level, col, row });
    const px = tileSize(level) / (GRID - 1);
    // Grille GRID × GRID aux nœuds de la tuile (pixels centrés sur les nœuds : la boîte déborde
    // d'un demi-pixel) : raccord exact entre tuiles voisines.
    const url =
      `${WMS}?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=${RELIEF}&STYLES=&CRS=EPSG:2154` +
      `&BBOX=${x0 - px / 2},${y0 - px / 2},${x1 + px / 2},${y1 + px / 2}&WIDTH=${GRID}&HEIGHT=${GRID}&FORMAT=image/x-bil;bits=32`;
    if (reliefBusy >= RELIEF_CONCURRENCY) await new Promise<void>((r) => reliefWait.push(r));
    reliefBusy++;
    try {
      for (let attempt = 0; attempt < 6; attempt++) {
        try {
          const r = await fetch(url);
          if (r.ok) {
            const a = new Float32Array(await r.arrayBuffer());
            return a.length === GRID * GRID ? a : 'none';
          }
          if (r.status !== 429 && r.status < 500) return 'none';
        } catch {
          // réseau : nouvel essai
        }
        await sleep(500 * 2 ** attempt + Math.random() * 300);
      }
      return 'retry';
    } finally {
      reliefBusy--;
      reliefWait.shift()?.();
    }
  }
  function reliefOf(level: number, col: number, row: number): Promise<Float32Array | 'none' | 'retry'> {
    if (level > RELIEF_MAX) {
      const d = 2 ** (level - RELIEF_MAX);
      const pc = Math.floor(col / d), pr = Math.floor(row / d);
      return reliefOf(RELIEF_MAX, pc, pr).then((g) => (g instanceof Float32Array ? resample(g, (col - pc * d) / d, (row - pr * d) / d, 1 / d) : g));
    }
    const k = keyOf(level, col, row);
    let p = reliefCache.get(k);
    if (!p) {
      p = fetchRelief(level, col, row);
      reliefCache.set(k, p);
      // Refus répétés : oublié, redemandé plus tard.
      p.then((g) => g === 'retry' && reliefCache.delete(k));
      if (reliefCache.size > 3000) reliefCache.delete(reliefCache.keys().next().value!);
    }
    return p;
  }
  /** Partie d'une grille (origine u0, v0 et côté f, en fraction de la tuile, ligne 0 au nord). */
  function resample(g: Float32Array, u0: number, v0: number, f: number) {
    const out = new Float32Array(GRID * GRID);
    const n = GRID - 1;
    for (let j = 0; j < GRID; j++)
      for (let i = 0; i < GRID; i++) {
        const fx = (u0 + (i / n) * f) * n, fy = (v0 + (j / n) * f) * n;
        const i0 = Math.min(Math.floor(fx), n - 1), j0 = Math.min(Math.floor(fy), n - 1);
        const a = fx - i0, b = fy - j0;
        const h = (x: number, y: number) => g[y * GRID + x];
        out[j * GRID + i] = (h(i0, j0) * (1 - a) + h(i0 + 1, j0) * a) * (1 - b) + (h(i0, j0 + 1) * (1 - a) + h(i0 + 1, j0 + 1) * a) * b;
      }
    return out;
  }

  async function load(t: Tile) {
    const o = origin;
    if (!o) return;
    const ac = new AbortController();
    t.abort = ac;
    const orthoUrl =
      `${WMTS}?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=${ORTHO}&STYLE=normal&TILEMATRIXSET=${TMS}` +
      `&TILEMATRIX=${t.level}&TILEROW=${t.row}&TILECOL=${t.col}&FORMAT=image/jpeg`;
    try {
      const [img, heights] = await Promise.all([
        fetch(orthoUrl, { signal: ac.signal }).then(async (r) => {
          if (r.ok) return createImageBitmap(await r.blob(), { imageOrientation: 'flipY' });
          if (r.status === 429 || r.status >= 500) throw new Error('retry');
          return null; // hors couverture : tuile grise
        }),
        reliefOf(t.level, t.col, t.row),
      ]);
      if (origin !== o) {
        t.state = 'idle';
        return; // géo-origine changée entre-temps
      }
      if (heights === 'retry') throw new Error('retry');
      t.mesh = buildMesh(t, img, heights === 'none' ? null : heights);
      t.state = 'ready';
    } catch {
      // Refus ou coupure : redemandée dans quelques secondes (pas de tuile à plat).
      t.state = 'idle';
      if (!ac.signal.aborted) t.retryAt = performance.now() + 4000 + Math.random() * 2000;
    } finally {
      t.abort = undefined;
    }
  }

  function buildMesh(t: Tile, img: ImageBitmap | null, raw: Float32Array | null): Mesh {
    const o = origin!;
    const [x0, , , y1] = bounds(t);
    const s = tileSize(t.level);
    const step = s / (GRID - 1);
    // Altitudes : valeurs absentes (mer, hors couverture : très négatives) remplacées par la moyenne.
    const h = new Float32Array(GRID * GRID);
    let sum = 0, cnt = 0;
    if (raw) for (const v of raw) if (v > -1000) (sum += v), cnt++;
    const mean = cnt ? sum / cnt : o[2];
    for (let i = 0; i < GRID * GRID; i++) h[i] = raw && raw[i] > -1000 ? raw[i] : mean;
    // Sommets : grille (ligne 0 au nord) puis jupe (bord dupliqué, descendu).
    const ring = 4 * (GRID - 1);
    const count = GRID * GRID + ring;
    const pos = new Float32Array(count * 3);
    const uv = new Float32Array(count * 2);
    for (let j = 0; j < GRID; j++)
      for (let i = 0; i < GRID; i++) {
        const k = j * GRID + i;
        pos[k * 3] = x0 + i * step - o[0];
        pos[k * 3 + 1] = h[k] - o[2];
        pos[k * 3 + 2] = -(y1 - j * step - o[1]);
        uv[k * 2] = i / (GRID - 1);
        uv[k * 2 + 1] = 1 - j / (GRID - 1);
      }
    // Bord dans l'ordre (haut, droite, bas, gauche), sans répéter les coins.
    const edge: number[] = [];
    for (let i = 0; i < GRID - 1; i++) edge.push(i);
    for (let j = 0; j < GRID - 1; j++) edge.push(j * GRID + GRID - 1);
    for (let i = GRID - 1; i > 0; i--) edge.push((GRID - 1) * GRID + i);
    for (let j = GRID - 1; j > 0; j--) edge.push(j * GRID);
    const skirt = Math.max(2, s * 0.02);
    edge.forEach((k, e) => {
      const d = GRID * GRID + e;
      pos[d * 3] = pos[k * 3];
      pos[d * 3 + 1] = pos[k * 3 + 1] - skirt;
      pos[d * 3 + 2] = pos[k * 3 + 2];
      uv[d * 2] = uv[k * 2];
      uv[d * 2 + 1] = uv[k * 2 + 1];
    });
    const idx: number[] = [];
    for (let j = 0; j < GRID - 1; j++)
      for (let i = 0; i < GRID - 1; i++) {
        const a = j * GRID + i;
        idx.push(a, a + GRID, a + 1, a + 1, a + GRID, a + GRID + 1);
      }
    for (let e = 0; e < ring; e++) {
      const a = edge[e], b = edge[(e + 1) % ring];
      const c = GRID * GRID + e, d = GRID * GRID + ((e + 1) % ring);
      idx.push(a, c, b, b, c, d, a, b, c, b, d, c); // deux faces : visible des deux côtés
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(pos, 3));
    g.setAttribute('uv', new BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.computeBoundingSphere();
    let map: Texture | null = null;
    if (img) {
      map = new Texture(img);
      map.colorSpace = SRGBColorSpace;
      map.anisotropy = 4;
      map.flipY = false; // déjà retournée par createImageBitmap
      map.needsUpdate = true;
    }
    // Non éclairé : la photo telle quelle (luminosité réglable), sans toucher à la scène.
    const mat = new MeshBasicMaterial({ map, color: map ? new Color(brightness, brightness, brightness) : grey, toneMapped });
    mat.onBeforeCompile = injectCut;
    mat.customProgramCacheKey = () => 'ign-cut';
    const m = new Mesh(g, mat);
    m.name = `ign:${t.key}`;
    m.castShadow = false;
    m.receiveShadow = false;
    m.matrixAutoUpdate = false;
    m.userData.noCapture = true;
    opts.onTile?.(m);
    return m;
  }

  function disposeTile(t: Tile) {
    t.abort?.abort();
    if (t.mesh) {
      t.mesh.removeFromParent();
      t.mesh.geometry.dispose();
      const mat = t.mesh.material as MeshBasicMaterial;
      mat.map?.dispose();
      mat.dispose();
      t.mesh = null;
    }
    t.state = 'idle';
  }

  /** Distance caméra → tuile (boîte approchée à l'altitude de l'origine). */
  function distance(t: Tile) {
    const o = origin!;
    const [x0, y0, x1, y1] = bounds(t);
    const cx = cam.x + o[0], cy = -cam.z + o[1];
    const dx = Math.max(x0 - cx, 0, cx - x1);
    const dy = Math.max(y0 - cy, 0, cy - y1);
    return Math.hypot(dx, dy, cam.y);
  }

  const outside = (t: Tile) => {
    const [x0, y0, x1, y1] = bounds(t);
    const o = origin!;
    const dx = Math.max(x0 - o[0], 0, o[0] - x1), dy = Math.max(y0 - o[1], 0, o[1] - y1);
    return Math.hypot(dx, dy) > radius;
  };

  const drawn = new Set<Tile>();
  /**
   * Tuile assez proche de la caméra : ses quatre filles la remplacent quand elles sont toutes
   * chargées (sinon elle reste affichée, et on les demande) ; une tuile en échec laisse
   * directement la place à ses filles.
   */
  const frustum = new Frustum();
  const box = new Box3();
  const m4 = new Matrix4();
  /** Tuile dans le champ de la caméra (boîte haute de ±2 km autour de l'origine). */
  function inView(t: Tile) {
    const o = origin!;
    const [x0, y0, x1, y1] = bounds(t);
    box.min.set(x0 - o[0], -2000, -(y1 - o[1]));
    box.max.set(x1 - o[0], 2000, -(y0 - o[1]));
    return frustum.intersectsBox(box);
  }
  function select(t: Tile) {
    t.used = frame;
    if (outside(t) || !inView(t)) return;
    if (t.state === 'idle') request(t);
    if (t.level < maxLevel && distance(t) < tileSize(t.level) * split) {
      const kids = [0, 1, 2, 3].map((q) => tile(t.level + 1, t.col * 2 + (q & 1), t.row * 2 + (q >> 1))).filter((k) => !outside(k) && inView(k));
      for (const k of kids) {
        k.used = frame;
        if (k.state === 'idle') request(k);
      }
      if (t.state === 'failed' || kids.every((k) => k.state === 'ready' || k.state === 'failed')) {
        for (const k of kids) select(k);
        return;
      }
    }
    if (t.state === 'ready') drawn.add(t);
  }

  return {
    group,
    get origin() {
      return origin;
    },
    setOrigin(o) {
      if (o && origin && o.every((v, i) => v === origin![i])) return;
      for (const t of tiles.values()) disposeTile(t);
      tiles.clear();
      queue.length = 0;
      origin = o ? [o[0], o[1], o[2]] : null;
    },
    update(camera) {
      if (!origin) return;
      frame++;
      camera.updateMatrixWorld();
      group.updateWorldMatrix(true, false);
      // Caméra et champ de vision dans le repère de la carte.
      inv.copy(group.matrixWorld).invert();
      camera.getWorldPosition(cam).applyMatrix4(inv);
      frustum.setFromProjectionMatrix(m4.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(group.matrixWorld));
      drawn.clear();
      const s = tileSize(rootLevel);
      const c0 = Math.floor((origin[0] - radius) / s), c1 = Math.floor((origin[0] + radius) / s);
      const r0 = Math.floor((TOP - origin[1] - radius) / s), r1 = Math.floor((TOP - origin[1] + radius) / s);
      for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) select(tile(rootLevel, c, r));
      // Scène : seules les tuiles choisies.
      const meshes = new Set([...drawn].map((t) => t.mesh));
      for (const ch of [...group.children]) if (!meshes.has(ch as Mesh)) group.remove(ch);
      for (const t of drawn) if (t.mesh && t.mesh.parent !== group) group.add(t.mesh);
      pump();
      // Mémoire : tuiles chargées non vues depuis un moment, au-delà de 600.
      if (frame % 60 === 0 && tiles.size > 600) {
        const old = [...tiles.values()].filter((t) => !drawn.has(t) && t.state !== 'loading').sort((a, b) => a.used - b.used);
        for (const t of old.slice(0, tiles.size - 600)) {
          disposeTile(t);
          tiles.delete(t.key);
        }
      }
    },
    setCut,
    setBrightness(b) {
      brightness = b;
      for (const t of tiles.values()) {
        const mat = t.mesh?.material as MeshBasicMaterial | undefined;
        if (mat?.map) mat.color.setScalar(b);
      }
    },
    toLambert(p) {
      return origin ? [p.x + origin[0], -p.z + origin[1], p.y + origin[2]] : null;
    },
    fromLambert(e, n, h, out = new Vector3()) {
      return origin ? out.set(e - origin[0], h - origin[2], -(n - origin[1])) : null;
    },
    stats() {
      let loaded = 0, loading = 0, failed = 0;
      for (const t of tiles.values()) {
        if (t.state === 'ready') loaded++;
        else if (t.state === 'loading') loading++;
        else if (t.state === 'failed') failed++;
      }
      return { drawn: drawn.size, loaded, loading, failed };
    },
    release() {
      for (const t of tiles.values()) disposeTile(t);
      tiles.clear();
      queue.length = 0;
      drawn.clear();
    },
    dispose() {
      cutTex?.dispose();
      for (const t of tiles.values()) disposeTile(t);
      tiles.clear();
      queue.length = 0;
      group.removeFromParent();
    },
  };
}
