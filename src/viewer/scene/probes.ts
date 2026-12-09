import {
  Box3,
  BoxGeometry,
  Color,
  CylinderGeometry,
  Data3DTexture,
  DoubleSide,
  EdgesGeometry,
  FloatType,
  DataUtils,
  HalfFloatType,
  LinearFilter,
  Matrix3,
  Group,
  InstancedMesh,
  Line,
  LineBasicMaterial,
  LineSegments,
  Material,
  MathUtils,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Points,
  RGBAFormat,
  ShaderMaterial,
  SphereGeometry,
  Sprite,
  Vector3,
  WireframeGeometry,
  type Object3D,
  type Scene,
  type WebGL3DRenderTarget,
  type WebGLRenderer,
} from 'three';
import { LightProbeGridWebGL } from 'three/examples/jsm/lighting/LightProbeGridWebGL.js';
import { DEFAULT_PROBES, MAX_CULL_VOLUMES, MAX_PROBE_SHAPES, type ProbeShapeDef, type ProbesDef } from '../config/scene-model';
import type { Lighting } from './lighting';
import { momentWeights } from './probeMoments';
import type { Shadows } from './shadows';
import { perfCount } from '../perfCount';
import { claimHeavy } from '../frameBudget';

/**
 * SONDES DE LUMIÈRE : illumination globale approchée dans une FORME faite de primitives.
 *
 * Forme : réunion des primitives « ajouter », moins les primitives « retirer » (boîtes,
 * sphères, cylindres). Une grille régulière (espacement réglable) couvre la forme ; seules
 * les sondes à l'intérieur sont capturées. La grille est une LightProbeGridWebGL de three :
 * chaque sonde photographie à 360° ce qu'elle voit, puis en garde la moyenne par direction
 * (harmoniques sphériques) ; les passes suivantes ajoutent les rebonds.
 *
 * Après chaque passe (lecture de la grille) :
 * - les sondes prises dans les murs (elles voient surtout des faces arrière) et celles hors
 *   de la forme prennent la moyenne de leurs voisines valides ;
 * - chaque sonde reçoit un poids « dans la forme » (0 ou 1, place libre des données) : au
 *   rendu, la lumière des sondes se fond dans la lumière globale au bord de la forme.
 *
 * Pendant la capture seulement : volumes de cull = ouvertures (géométrie jetée), découpe
 * coupée, lumière globale coupée (le ciel vu par les ouvertures la remplace), repères masqués.
 */

const SHAPE_ADD = '#22b8cf';
const SHAPE_REMOVE = '#f03e3e';
const SHAPE_OFF = '#868e96';
/** Une sonde qui voit plus que cette part de faces arrière est dans un mur. */
const WALL_THRESHOLD = 0.3;
/** Projection d'une radiance uniforme de 1 sur la bande 0 (4π × Y00). */
const SH_UNIT = 4 * Math.PI * 0.282095;
const PAD = 1;
/** Limites de la grille (mémoire de l'atlas, taille des textures 3D). */
const MAX_PROBE_GRID = 250_000;
const MAX_PROBE_AXIS = 250;
const toRad = MathUtils.degToRad;
/** Valeurs par sonde dans la grille à plat (7 × RGBA : 9 coefficients × RVB, puis le poids). */
const N = 28;
const UNIT_BOX = new Box3(new Vector3(-0.5, -0.5, -0.5), new Vector3(0.5, 0.5, 0.5));

type Layout = {
  /** Boîte de la grille, dans son repère (tourné de `yaw` autour de la verticale). */
  box: Box3;
  /** Repère de la grille → monde, et l'inverse. */
  rot: Matrix4;
  rotInv: Matrix4;
  res: Vector3;
  spacing: number;
  /** 1 : sonde dans la forme. Index three : x, puis z, puis y. */
  mask: Uint8Array;
  count: number;
  total: number;
  key: string;
  /** Grille au-delà des limites : ni masque ni capture. */
  tooBig?: boolean;
};

// ---- Fichier de capture (« PRB1 ») ------------------------------------------------------------
/**
 * Capture enregistrée, compacte : seules les sondes utiles (dans la forme, plus une couronne de
 * voisines pour l'interpolation au bord) ; chacune en 27 octets signés (9 coefficients × RVB)
 * et 3 échelles (bandes 0, 1, 2 des harmoniques), soit 39 octets par sonde.
 *
 * En-tête (64 octets, petit-boutiste) : « PRB1 », version, nx, ny, nz, espacement, orientation
 * (°), coin bas de la grille dans son repère (x, y, z), sondes enregistrées, sondes de la forme,
 * sondes dans un mur. Puis trois masques (1 bit par sonde, index three) : enregistrée, dans la
 * forme, valide. Puis les sondes enregistrées, dans l'ordre.
 */
const MAGIC = 'PRB1';
const HEADER = 64;
const BANDS = [
  [0, 3],
  [3, 12],
  [12, 27],
] as const;

export type ProbeFile = {
  res: [number, number, number];
  spacing: number;
  yaw: number;
  min: [number, number, number];
  /** Grille à plat (28 valeurs par sonde, poids « dans la forme » en 28e). */
  data: Float32Array;
  mask: Uint8Array;
  valid: Uint8Array;
  walls: number;
};

/** Sondes à garder : dans la forme, et leurs 26 voisines (lues par l'interpolation au bord). */
function keptOf(res: [number, number, number], mask: Uint8Array) {
  const [nx, ny, nz] = res;
  const keep = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    const ix = i % nx;
    const iz = Math.floor(i / nx) % nz;
    const iy = Math.floor(i / (nx * nz));
    for (let dy = -1; dy <= 1; dy++)
      for (let dz = -1; dz <= 1; dz++)
        for (let dx = -1; dx <= 1; dx++) {
          const x = ix + dx;
          const y = iy + dy;
          const z = iz + dz;
          if (x >= 0 && y >= 0 && z >= 0 && x < nx && y < ny && z < nz) keep[x + z * nx + y * nx * nz] = 1;
        }
  }
  return keep;
}

export function encodeProbes(f: ProbeFile): ArrayBuffer {
  const [nx, ny, nz] = f.res;
  const total = nx * ny * nz;
  const keep = keptOf(f.res, f.mask);
  let kept = 0;
  let inShape = 0;
  for (let i = 0; i < total; i++) {
    kept += keep[i];
    inShape += f.mask[i] ? 1 : 0;
  }
  const bits = Math.ceil(total / 8);
  const buf = new ArrayBuffer(HEADER + 3 * bits + kept * 39);
  const dv = new DataView(buf);
  for (let k = 0; k < 4; k++) dv.setUint8(k, MAGIC.charCodeAt(k));
  dv.setUint32(4, 1, true);
  dv.setUint32(8, nx, true);
  dv.setUint32(12, ny, true);
  dv.setUint32(16, nz, true);
  dv.setFloat32(20, f.spacing, true);
  dv.setFloat32(24, f.yaw, true);
  f.min.forEach((x, k) => dv.setFloat32(28 + 4 * k, x, true));
  dv.setUint32(40, kept, true);
  dv.setUint32(44, inShape, true);
  dv.setUint32(48, f.walls, true);
  const u8 = new Uint8Array(buf);
  for (let i = 0; i < total; i++) {
    const bit = 1 << (i & 7);
    const at = HEADER + (i >> 3);
    if (keep[i]) u8[at] |= bit;
    if (f.mask[i]) u8[at + bits] |= bit;
    if (f.valid[i]) u8[at + 2 * bits] |= bit;
  }
  let o = HEADER + 3 * bits;
  for (let i = 0; i < total; i++) {
    if (!keep[i]) continue;
    const base = i * N;
    BANDS.forEach(([a, b], k) => {
      let m = 0;
      for (let c = a; c < b; c++) m = Math.max(m, Math.abs(f.data[base + c]));
      dv.setFloat32(o + 4 * k, m, true);
      for (let c = a; c < b; c++) dv.setInt8(o + 12 + c, m > 0 ? Math.round((f.data[base + c] / m) * 127) : 0);
    });
    o += 39;
  }
  return buf;
}

export function decodeProbes(buf: ArrayBuffer): ProbeFile {
  const dv = new DataView(buf);
  const magic = String.fromCharCode(...new Uint8Array(buf, 0, 4));
  if (magic !== MAGIC || dv.getUint32(4, true) !== 1) throw new Error('Fichier de sondes illisible (format inconnu)');
  const res: [number, number, number] = [dv.getUint32(8, true), dv.getUint32(12, true), dv.getUint32(16, true)];
  const total = res[0] * res[1] * res[2];
  if (!total || total > MAX_PROBE_GRID) throw new Error('Fichier de sondes illisible (grille)');
  const bits = Math.ceil(total / 8);
  const kept = dv.getUint32(40, true);
  if (buf.byteLength !== HEADER + 3 * bits + kept * 39) throw new Error('Fichier de sondes illisible (taille)');
  const u8 = new Uint8Array(buf);
  const data = new Float32Array(total * N);
  const mask = new Uint8Array(total);
  const valid = new Uint8Array(total);
  let o = HEADER + 3 * bits;
  for (let i = 0; i < total; i++) {
    const bit = 1 << (i & 7);
    const at = HEADER + (i >> 3);
    mask[i] = u8[at + bits] & bit ? 1 : 0;
    valid[i] = u8[at + 2 * bits] & bit ? 1 : 0;
    if (!(u8[at] & bit)) continue;
    const base = i * N;
    BANDS.forEach(([a, b], k) => {
      const m = dv.getFloat32(o + 4 * k, true) / 127;
      for (let c = a; c < b; c++) data[base + c] = dv.getInt8(o + 12 + c) * m;
    });
    data[base + 27] = mask[i];
    o += 39;
  }
  return {
    res,
    spacing: dv.getFloat32(20, true),
    yaw: dv.getFloat32(24, true),
    min: [dv.getFloat32(28, true), dv.getFloat32(32, true), dv.getFloat32(36, true)],
    data,
    mask,
    valid,
    walls: dv.getUint32(48, true),
  };
}

export function createProbes(o: {
  renderer: WebGLRenderer;
  scene: Scene;
  lighting: Lighting;
  shadows: Shadows;
  cutUniforms: Record<string, { value: unknown }>;
  initial?: ProbesDef;
}) {
  const { renderer, scene, lighting, shadows } = o;
  /** Filtrage linéaire des textures en flottants 32 bits (absent sur iPhone / iPad). */
  // `?probes16` dans l'adresse : chemin des demi-flottants forcé (essai sur ordinateur).
  const floatLinear = renderer.extensions.has('OES_texture_float_linear') && !new URLSearchParams(location.search).has('probes16');
  let def: ProbesDef = structuredClone(o.initial ?? {});
  const settings = () => ({ ...DEFAULT_PROBES, ...def });
  let captured: { key: string; hour: number; ms: number; count: number; walls: number } | null = null;
  /** Grille en place (tranches), lumière affichée (moments mélangés) et validité par sonde. */
  let lastLayout: Layout | null = null;
  let lastData: Float32Array | null = null;
  let lastValid: Uint8Array | null = null;

  /**
   * Moments capturés (ou chargés), par identifiant : grille à plat et soleil de la capture.
   * Seuls ceux de la grille en place (même forme) sont mélangés.
   */
  type Moment = { L: Layout; data: Float32Array; valid: Uint8Array; walls: number };
  const moments = new Map<string, Moment>();
  /** Soleil actuel (chaque image) et poids appliqués. */
  /** Heures de la lumière (cycle de référence) : soleil montant, descendant, et part du lever. */
  const sun = { up: 12, down: 12, rising: 1 };
  let weights = new Map<string, number>();
  let blendBuf: Float32Array | null = null;
  const usable = () => [...moments].filter(([, m]) => !!lastLayout && m.L.key === lastLayout.key);
  /**
   * Lumière des sondes : moments mélangés selon le soleil. Réécrite seulement quand un poids
   * change de plus de 0,2 % (le soleil bouge lentement) ou sur demande (`force`).
   */
  /** Luminosité moyenne d'un moment (bande 0 des sondes de la forme), gardée par capture. */
  const levels = new WeakMap<Float32Array, number>();
  function levelOf(m: Moment) {
    let v = levels.get(m.data);
    if (v === undefined) {
      let sum = 0;
      let n = 0;
      const mask = m.L.mask;
      for (let i = 0; i < m.L.total; i++) {
        if (!mask[i]) continue;
        const b = i * N;
        sum += (m.data[b] + m.data[b + 1] + m.data[b + 2]) / 3;
        n++;
      }
      v = Math.max(n ? sum / n : 0, 1e-6);
      levels.set(m.data, v);
    }
    return v;
  }
  /** Sondes utiles d'une grille (forme et voisines) : seules mélangées et écrites. */
  const keptMemo = new WeakMap<Uint8Array, Int32Array>();
  function keptIdx(L: Layout) {
    let k = keptMemo.get(L.mask);
    if (!k) {
      const keep = keptOf(L.res.toArray() as [number, number, number], L.mask);
      const list: number[] = [];
      keep.forEach((x, i) => x && list.push(i));
      k = Int32Array.from(list);
      keptMemo.set(L.mask, k);
    }
    return k;
  }
  /** Dernier mélange (ms) : au plus un toutes les BLEND_EVERY ms quand l'heure défile. */
  let blendAt = -Infinity;
  const BLEND_EVERY = 100;
  function blend(force = false) {
    const L = lastLayout;
    if (!L || capturing) return;
    const now = performance.now();
    if (!force && now - blendAt < BLEND_EVERY) return;
    const list = usable();
    if (!list.length) return;
    // Heure et début du fondu de chaque moment : ceux de la structure (repère glissé : à chaud).
    const stops = list.map(([id]) => {
      const d = def.moments?.find((x) => x.id === id);
      return { hour: d?.hour ?? 0, fade: d?.fade, fadeSpan: d?.fadeSpan };
    });
    const w = momentWeights(stops, sun.up, sun.down, sun.rising);
    const same = weights.size === list.length && list.every(([id], i) => Math.abs((weights.get(id) ?? -1) - w[i]) < 0.002);
    if (same && !force) return;
    // Un seul calcul lourd par image (ombre, tuile…) : sinon retenté à l'image suivante.
    if (!force && !claimHeavy('sondes')) return;
    blendAt = now;
    weights = new Map(list.map(([id], i) => [id, w[i]]));
    const fresh = !blendBuf || blendBuf.length !== L.total * N;
    const out = fresh ? (blendBuf = new Float32Array(L.total * N)) : blendBuf!;
    // Seules les sondes utiles (forme et voisines) : les autres ne sont jamais lues.
    const kept = keptIdx(L);
    for (const i of kept) out.fill(0, i * N, i * N + N);
    // Fondu à l'œil : un moment bien plus lumineux qu'un autre (coucher / nuit) dominerait le
    // mélange même avec un petit poids. Chaque moment est ramené à la même luminosité moyenne,
    // mélangé (taches de lumière et teinte au prorata des poids), puis le tout prend la
    // luminosité intermédiaire en proportion (moyenne géométrique des luminosités).
    let logLevel = 0;
    let wSum = 0;
    list.forEach(([, m], k) => {
      if (w[k] < 1e-4) return;
      logLevel += w[k] * Math.log(levelOf(m));
      wSum += w[k];
    });
    const gain = Math.exp(logLevel / (wSum || 1));
    list.forEach(([, m], k) => {
      if (w[k] < 1e-4) return;
      const wk = (w[k] / wSum) * (gain / levelOf(m));
      const d = m.data;
      for (const i of kept) for (let j = i * N, e = j + N; j < e; j++) out[j] += wk * d[j];
    });
    writeAll(L, out, kept);
    writeField(L, out);
    perfCount('Sondes : mélange des moments');
    lastData = out;
    if (dotsOn) refreshDots();
  }

  // ---- Repères des formes (back-office) ---------------------------------------------------
  const helpers = new Group();
  helpers.name = 'sondes-formes';
  helpers.visible = false;
  scene.add(helpers);
  const boxEdges = new EdgesGeometry(new BoxGeometry(1, 1, 1));
  const sphereWire = new WireframeGeometry(new SphereGeometry(0.5, 16, 8));
  const cylinderEdges = new EdgesGeometry(new CylinderGeometry(0.5, 0.5, 1, 24));
  const mats = {
    add: new LineBasicMaterial({ color: SHAPE_ADD, depthTest: false, transparent: true, opacity: 0.85 }),
    remove: new LineBasicMaterial({ color: SHAPE_REMOVE, depthTest: false, transparent: true, opacity: 0.85 }),
    off: new LineBasicMaterial({ color: SHAPE_OFF, depthTest: false, transparent: true, opacity: 0.4 }),
    // Formes non sélectionnées (affichées pendant qu'une autre l'est) : plus transparentes.
    addDim: new LineBasicMaterial({ color: SHAPE_ADD, depthTest: false, transparent: true, opacity: 0.22 }),
    removeDim: new LineBasicMaterial({ color: SHAPE_REMOVE, depthTest: false, transparent: true, opacity: 0.22 }),
    offDim: new LineBasicMaterial({ color: SHAPE_OFF, depthTest: false, transparent: true, opacity: 0.12 }),
  };
  /**
   * Forme sélectionnée dans le back-office. Aucune : repères masqués (vue dégagée) ; sinon,
   * toutes affichées, la sélectionnée nette et les autres plus transparentes.
   */
  let focused: string | null = null;
  const shapeObjects = new Map<string, { obj: Group; lines: LineSegments; shape: ProbeShapeDef['shape'] }>();
  function shapeObject(v: ProbeShapeDef) {
    let rec = shapeObjects.get(v.id);
    if (rec && rec.shape !== v.shape) {
      helpers.remove(rec.obj);
      rec = undefined;
    }
    if (!rec) {
      const obj = new Group();
      obj.name = `sondes:${v.id}`;
      const lines = new LineSegments(v.shape === 'sphere' ? sphereWire : v.shape === 'cylinder' ? cylinderEdges : boxEdges, mats.add);
      lines.renderOrder = 997;
      obj.add(lines);
      helpers.add(obj);
      rec = { obj, lines, shape: v.shape };
      shapeObjects.set(v.id, rec);
    }
    rec.obj.position.fromArray(v.position);
    rec.obj.rotation.set(toRad(v.rotation[0]), toRad(v.rotation[1]), toRad(v.rotation[2]), 'XYZ');
    rec.obj.scale.fromArray(v.scale.map((s) => Math.max(Math.abs(s), 1e-3)));
    rec.obj.updateMatrixWorld(true);
    const sel = v.id === focused;
    rec.lines.material = v.enabled === false ? (sel ? mats.off : mats.offDim) : v.mode === 'remove' ? (sel ? mats.remove : mats.removeDim) : sel ? mats.add : mats.addDim;
    rec.obj.visible = focused !== null;
    return rec;
  }
  const shapes = () => (def.shapes ?? []).slice(0, MAX_PROBE_SHAPES);
  function syncShapes() {
    const seen = new Set<string>();
    for (const v of shapes()) {
      shapeObject(v);
      seen.add(v.id);
    }
    for (const [id, rec] of shapeObjects)
      if (!seen.has(id)) {
        helpers.remove(rec.obj);
        shapeObjects.delete(id);
      }
  }

  // ---- Forme et grille ------------------------------------------------------------------------
  const inv = new Matrix4();
  const q = new Vector3();
  /** Point dans une primitive (forme unité : boîte de côté 1, sphère / cylindre de diamètre 1). */
  function inside(v: ProbeShapeDef, p: Vector3, m: Matrix4 = inv.copy(shapeObjects.get(v.id)!.obj.matrixWorld).invert()) {
    q.copy(p).applyMatrix4(m);
    if (v.shape === 'sphere') return q.lengthSq() <= 0.25;
    if (v.shape === 'cylinder') return q.x * q.x + q.z * q.z <= 0.25 && Math.abs(q.y) <= 0.5;
    return Math.abs(q.x) <= 0.5 && Math.abs(q.y) <= 0.5 && Math.abs(q.z) <= 0.5;
  }
  /** Dernière grille calculée (le back-office la redemande à chaque rendu). */
  let layoutMemo: Layout | null = null;
  /**
   * Grille couvrant les formes « ajouter » actives, et sondes dans la forme. null : aucune forme.
   * Grille trop grande (espacement trop fin) : `tooBig`, sans masque ni capture possible.
   */
  function layout(): Layout | null {
    syncShapes();
    const on = shapes().filter((v) => v.enabled !== false);
    const adds = on.filter((v) => v.mode !== 'remove');
    const removes = on.filter((v) => v.mode === 'remove');
    if (!adds.length) return null;
    const yaw = toRad(settings().yaw);
    const key = JSON.stringify([settings().spacing, settings().yaw, on.map((v) => [v.shape, v.mode ?? 'add', v.position, v.rotation, v.scale])]);
    if (layoutMemo?.key === key) return layoutMemo;
    // Grille orientée : boîte calculée dans son repère (primitives unité ramenées dans ce repère).
    const rot = new Matrix4().makeRotationY(yaw);
    const rotInv = new Matrix4().makeRotationY(-yaw);
    const box = new Box3();
    const m = new Matrix4();
    for (const v of adds) box.union(UNIT_BOX.clone().applyMatrix4(m.multiplyMatrices(rotInv, shapeObjects.get(v.id)!.obj.matrixWorld)));
    const spacing = Math.max(settings().spacing, 0.25);
    const size = box.getSize(new Vector3());
    const res = new Vector3(Math.max(1, Math.ceil(size.x / spacing)), Math.max(1, Math.ceil(size.y / spacing)), Math.max(1, Math.ceil(size.z / spacing)));
    // Boîte agrandie à un nombre entier d'espacements (même centre).
    box.setFromCenterAndSize(box.getCenter(new Vector3()), res.clone().multiplyScalar(spacing));
    const { x: nx, y: ny, z: nz } = res;
    const total = nx * ny * nz;
    if (total > MAX_PROBE_GRID || Math.max(nx, ny, nz) > MAX_PROBE_AXIS) return (layoutMemo = { box, rot, rotInv, res, spacing, mask: new Uint8Array(0), count: total, total, key, tooBig: true });
    const mask = new Uint8Array(total);
    const p = new Vector3();
    const invOf = new Map(on.map((v) => [v.id, new Matrix4().copy(shapeObjects.get(v.id)!.obj.matrixWorld).invert()]));
    let count = 0;
    for (let i = 0; i < total; i++) {
      const ix = i % nx;
      const iz = Math.floor(i / nx) % nz;
      const iy = Math.floor(i / (nx * nz));
      p.set(box.min.x + (ix + 0.5) * spacing, box.min.y + (iy + 0.5) * spacing, box.min.z + (iz + 0.5) * spacing).applyMatrix4(rot);
      if (adds.some((v) => inside(v, p, invOf.get(v.id))) && !removes.some((v) => inside(v, p, invOf.get(v.id)))) {
        mask[i] = 1;
        count++;
      }
    }
    return (layoutMemo = { box, rot, rotInv, res, spacing, mask, count, total, key });
  }

  // ---- Ouvertures (volumes de cull) pendant la capture ----------------------------------
  let capturing = false;
  const patched: Material[] = [];
  const done = new WeakSet<Material>();
  const vertexPars = /* glsl */ `
    #ifdef PROBE_CAPTURE
    varying vec3 vCapPos;
    #endif`;
  const vertexMain = /* glsl */ `
    #include <project_vertex>
    #ifdef PROBE_CAPTURE
    vCapPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
    #endif`;
  const fragmentPars = /* glsl */ `
    #ifdef PROBE_CAPTURE
    varying vec3 vCapPos;
    uniform mat4 uCullInv[${MAX_CULL_VOLUMES}];
    uniform float uCullShape[${MAX_CULL_VOLUMES}];
    uniform int uCullCount;
    #endif`;
  const fragmentMain = /* glsl */ `
    void main() {
    #ifdef PROBE_CAPTURE
      for (int i = 0; i < ${MAX_CULL_VOLUMES}; i++) {
        if (i >= uCullCount) break;
        vec3 q = (uCullInv[i] * vec4(vCapPos, 1.0)).xyz;
        bool inside = uCullShape[i] > 1.5 ? (dot(q.xz, q.xz) <= 0.25 && abs(q.y) <= 0.5)
          : uCullShape[i] > 0.5 ? dot(q, q) <= 0.25 : all(lessThanEqual(abs(q), vec3(0.5)));
        if (inside) discard;
      }
    #endif`;

  /** Prépare les matériaux éclairés de `root` (sans effet hors capture : rien n'est compilé en plus). */
  function apply(root: Object3D) {
    root.traverse((x) => {
      if (!(x instanceof Mesh)) return;
      for (const m of (Array.isArray(x.material) ? x.material : [x.material]) as Material[]) {
        if (!(m instanceof MeshStandardMaterial) || done.has(m)) continue;
        done.add(m);
        patched.push(m);
        const prevCompile = m.onBeforeCompile.bind(m);
        const prevKey = m.customProgramCacheKey.bind(m);
        m.onBeforeCompile = (shader, r) => {
          prevCompile(shader, r);
          if (!capturing) return;
          Object.assign(shader.uniforms, shadows.cullUniforms);
          shader.defines = { ...shader.defines, PROBE_CAPTURE: '' };
          shader.vertexShader = shader.vertexShader.replace('#include <common>', `#include <common>\n${vertexPars}`).replace('#include <project_vertex>', vertexMain);
          shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>\n${fragmentPars}`).replace('void main() {', fragmentMain);
        };
        m.customProgramCacheKey = () => `${prevKey()}|capture:${capturing ? 1 : 0}`;
      }
    });
  }

  function setCapturing(on: boolean) {
    capturing = on;
    for (const m of patched) m.needsUpdate = true;
  }

  /** État de la scène pendant la capture ; renvoie la remise en état. */
  function enterCapture(hide: Object3D[]) {
    const cut = o.cutUniforms;
    const cutKeys = ['uCutStrength', 'uTransitStrength', 'uObsCylS', 'uObsSphS'];
    const cutSaved = cutKeys.map((k) => cut[k]?.value);
    for (const k of cutKeys) if (cut[k]) cut[k].value = 0;
    const hidden: Object3D[] = [];
    scene.traverse((x) => {
      if (!x.visible) return;
      // Repères d'édition, et décor exclu de la lumière captée (carte IGN : userData.noCapture).
      const helper = x instanceof Line || x instanceof Points || x instanceof Sprite || x === probeDots || !!x.userData.noCapture || ((x as Mesh).material && ((x as Mesh).material as Material).depthTest === false);
      if (helper) hidden.push(x);
    });
    for (const x of hide) if (x.visible) hidden.push(x);
    for (const x of hidden) x.visible = false;
    lighting.setCapture(true);
    setCapturing(true);
    // Rebonds au vrai niveau de lumière : le gain (adaptation de l'œil) ne vaut qu'à l'affichage.
    lighting.uniforms.uProbeGain.value = 1;
    return () => {
      lighting.uniforms.uProbeGain.value = settings().gain;
      setCapturing(false);
      lighting.setCapture(false);
      for (const x of hidden) x.visible = true;
      cutKeys.forEach((k, i) => cut[k] && (cut[k].value = cutSaved[i]));
    };
  }

  // ---- Tranches, lecture, correction et écriture de la grille ------------------------------
  /**
   * three capture une grille en rangeant une ligne par sonde dans une texture (9 × sondes) :
   * au-delà de la taille maximale des textures, la capture échoue sans bruit. La grille est
   * donc découpée en TRANCHES horizontales (couches y) qui partagent une rangée, chacune
   * sous la limite ; le shader raccorde les tranches sans saut (voir lighting.ts).
   */
  type Slab = { grid: LightProbeGridWebGL; y0: number; ny: number };
  let slabs: Slab[] = [];
  function slabRanges(L: Layout) {
    const layer = L.res.x * L.res.z;
    const per = Math.min(L.res.y, Math.floor(renderer.capabilities.maxTextureSize / layer));
    if (per < 1 || (per < 2 && L.res.y > 1)) return null;
    const out: { y0: number; ny: number }[] = [];
    for (let y0 = 0; ; ) {
      const ny = Math.min(per, L.res.y - y0);
      out.push({ y0, ny });
      if (y0 + ny >= L.res.y) break;
      y0 += ny - 1;
    }
    return out;
  }
  function clearSlabs() {
    field.key = '';
    for (const s of slabs) {
      s.grid.removeFromParent();
      s.grid.dispose();
    }
    slabs = [];
  }
  const rtOf = (g: LightProbeGridWebGL) => (g as unknown as { _renderTarget: WebGL3DRenderTarget })._renderTarget;
  /** Atlas d'une grille (nx × ny × 7 (nz + 2) texels RGBA). */
  function readAtlas(nx: number, ny: number, nz: number, rt: WebGL3DRenderTarget) {
    const D = 7 * (nz + 2 * PAD);
    const data = new Float32Array(nx * ny * D * 4);
    const gl = renderer.getContext() as WebGL2RenderingContext;
    const prev = renderer.getRenderTarget();
    for (let z = 0; z < D; z++) {
      renderer.setRenderTarget(rt, z);
      gl.readPixels(0, 0, nx, ny, gl.RGBA, gl.FLOAT, data.subarray(z * nx * ny * 4, (z + 1) * nx * ny * 4));
    }
    renderer.setRenderTarget(prev);
    return data;
  }
  /** Indice dans un atlas (nx, ny, nz) : sous-volume t, sonde (ix, iy, iz), composante c. */
  const atIn = (nx: number, ny: number, nz: number, t: number, ix: number, iy: number, iz: number, c: number) => (((t * (nz + 2 * PAD) + PAD + iz) * ny + iy) * nx + ix) * 4 + c;
  /**
   * Lit toutes les tranches dans la grille à plat : N valeurs par sonde, sonde
   * i = ix + iz nx + iy nx nz (l'ordre de three).
   */
  function readAll(L: Layout) {
    const { x: nx, z: nz } = L.res;
    const v = new Float32Array(L.total * N);
    for (const s of slabs) {
      const a = readAtlas(nx, s.ny, nz, rtOf(s.grid));
      for (let ly = 0; ly < s.ny; ly++)
        for (let iz = 0; iz < nz; iz++)
          for (let ix = 0; ix < nx; ix++) {
            const i = ix + iz * nx + (s.y0 + ly) * nx * nz;
            for (let t = 0; t < 7; t++) for (let c = 0; c < 4; c++) v[i * N + t * 4 + c] = a[atIn(nx, s.ny, nz, t, ix, ly, iz, c)];
          }
    }
    return v;
  }
  /** Écrit la grille à plat dans chaque tranche (tranches de bord recopiées). */
  /** Atlas à envoyer, par tranche : gardés d'un mélange à l'autre (pas de mémoire réallouée). */
  const atlasBufs = new WeakMap<Slab, Float32Array>();
  /** `only` : sondes à réécrire (les autres gardent leur valeur dans l'atlas). */
  // ---- Lumière ambiante pour l'atmosphère (post-traitement) ---------------------------------
  /**
   * Bande 0 des sondes (lumière moyenne reçue, toutes directions) dans une petite texture 3D
   * (une sonde par texel, demi-flottants filtrés) : la brume intérieure en prend la couleur.
   * Alpha 1 pour les sondes utiles, 0 sinon (le shader normalise : pas d'assombrissement au
   * bord de la forme). Axes de la texture : x, z, y de la grille (ordre des sondes de three).
   */
  const field = { texture: null as Data3DTexture | null, min: new Vector3(), size: new Vector3(), rot: new Matrix3(), key: '' };
  function writeField(L: Layout, v: Float32Array) {
    const { x: nx, y: ny, z: nz } = L.res;
    let t = field.texture;
    if (!t || t.image.width !== nx || t.image.height !== nz || t.image.depth !== ny) {
      t?.dispose();
      t = field.texture = new Data3DTexture(new Uint16Array(nx * nz * ny * 4), nx, nz, ny);
      t.type = HalfFloatType;
      t.format = RGBAFormat;
      t.minFilter = t.magFilter = LinearFilter;
      t.unpackAlignment = 1;
      field.key = '';
    }
    const d = t.image.data as Uint16Array;
    if (field.key !== L.key) {
      d.fill(0);
      field.key = L.key;
    }
    const one = DataUtils.toHalfFloat(1);
    for (const i of keptIdx(L)) {
      const b = i * N;
      const o = i * 4;
      d[o] = DataUtils.toHalfFloat(Math.max(0, v[b]));
      d[o + 1] = DataUtils.toHalfFloat(Math.max(0, v[b + 1]));
      d[o + 2] = DataUtils.toHalfFloat(Math.max(0, v[b + 2]));
      d[o + 3] = one;
    }
    t.needsUpdate = true;
    field.min.copy(L.box.min);
    L.box.getSize(field.size);
    field.rot.setFromMatrix4(L.rotInv);
  }

  function writeAll(L: Layout, v: Float32Array, only?: Int32Array) {
    const { x: nx, z: nz } = L.res;
    const layerN = nx * nz;
    for (const s of slabs) {
      const D = 7 * (nz + 2 * PAD);
      const size = nx * s.ny * D * 4;
      const prev = atlasBufs.get(s);
      const fresh = !prev || prev.length !== size;
      const a = fresh || !prev ? new Float32Array(size) : prev;
      if (fresh) atlasBufs.set(s, a);
      const put = (i: number) => {
        const ly = Math.floor(i / layerN) - s.y0;
        if (ly < 0 || ly >= s.ny) return;
        const iz = Math.floor(i / nx) % nz;
        const ix = i % nx;
        for (let t = 0; t < 7; t++) {
          const o = atIn(nx, s.ny, nz, t, ix, ly, iz, 0);
          const b = i * N + t * 4;
          a[o] = v[b];
          a[o + 1] = v[b + 1];
          a[o + 2] = v[b + 2];
          a[o + 3] = v[b + 3];
        }
      };
      if (only && !fresh) for (const i of only) put(i);
      else for (let i = 0; i < L.total; i++) put(i);
      const layer = nx * s.ny * 4;
      for (let t = 0; t < 7; t++) {
        const base = t * (nz + 2 * PAD);
        a.copyWithin(base * layer, (base + PAD) * layer, (base + PAD + 1) * layer);
        a.copyWithin((base + PAD + nz) * layer, (base + PAD + nz - 1) * layer, (base + PAD + nz) * layer);
      }
      const dst = rtOf(s.grid).texture;
      if (dst.type === HalfFloatType) {
        // Atlas en demi-flottants : three copierait au type de la destination ; WebGL 2 accepte
        // des flottants 32 bits pour une texture RGBA16F et les convertit lui-même.
        const gl = renderer.getContext() as WebGL2RenderingContext;
        const glTex = (renderer.properties.get(dst) as { __webglTexture?: WebGLTexture }).__webglTexture;
        if (!glTex) continue;
        renderer.state.bindTexture(gl.TEXTURE_3D, glTex);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
        gl.texSubImage3D(gl.TEXTURE_3D, 0, 0, 0, 0, nx, s.ny, D, gl.RGBA, gl.FLOAT, a);
        continue;
      }
      const tex = new Data3DTexture(a, nx, s.ny, D);
      tex.format = RGBAFormat;
      tex.type = FloatType;
      renderer.copyTextureToTexture(tex, dst);
      tex.dispose();
    }
  }
  /**
   * Sondes hors forme ou dans un mur : moyenne de leurs voisines valides (de proche en
   * proche) ; poids « dans la forme » dans la place libre (4e composante du dernier sous-volume).
   */
  function fixUp(L: Layout, v: Float32Array, valid: Uint8Array) {
    const { x: nx, y: ny, z: nz } = L.res;
    const idx = (ix: number, iy: number, iz: number) => ix + iz * nx + iy * nx * nz;
    let known = new Uint8Array(L.total);
    for (let i = 0; i < L.total; i++) known[i] = L.mask[i] && valid[i] ? 1 : 0;
    const sum = new Float32Array(N);
    for (let pass = 0; pass < 256; pass++) {
      const next = known.slice();
      let missing = 0;
      for (let iy = 0; iy < ny; iy++)
        for (let iz = 0; iz < nz; iz++)
          for (let ix = 0; ix < nx; ix++) {
            const i = idx(ix, iy, iz);
            if (known[i]) continue;
            sum.fill(0);
            let n = 0;
            for (let dy = -1; dy <= 1; dy++)
              for (let dz = -1; dz <= 1; dz++)
                for (let dx = -1; dx <= 1; dx++) {
                  const x = ix + dx;
                  const y = iy + dy;
                  const z = iz + dz;
                  if (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) continue;
                  const j = idx(x, y, z);
                  if (!known[j]) continue;
                  for (let c = 0; c < N; c++) sum[c] += v[j * N + c];
                  n++;
                }
            if (!n) {
              missing++;
              continue;
            }
            for (let c = 0; c < N; c++) v[i * N + c] = sum[c] / n;
            next[i] = 1;
          }
      known = next;
      if (!missing) break;
    }
    for (let i = 0; i < L.total; i++) {
      if (!known[i]) v.fill(0, i * N, (i + 1) * N);
      v[i * N + 6 * 4 + 3] = L.mask[i] ? 1 : 0;
    }
  }

  /** Validité : chaque sonde voit des faces avant (0) ou arrière (1) ; la bande 0 en donne la part. */
  const validityMat = new ShaderMaterial({
    side: DoubleSide,
    vertexShader: 'void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: 'void main() { gl_FragColor = vec4(gl_FrontFacing ? 0.0 : 1.0, 0.0, 0.0, 1.0); }',
  });

  const frame = () => new Promise((r) => requestAnimationFrame(r));

  /**
   * Passe `pass` de toutes les tranches, sondes de la forme seulement, par suites contiguës.
   * Les autres tranches montrent la passe précédente (copie prise au début) ; à la passe 0
   * (lumière directe), elles sont retirées de la scène.
   */
  async function bakePass(L: Layout, pass: number, opts: { cubemapSize: number; far: number; chunk: number }, tick: (n: number) => void) {
    const base = { cubemapSize: opts.cubemapSize, near: 0.05, far: opts.far, pass };
    const layer = L.res.x * L.res.z;
    type Internal = { texture: unknown; _bounceTarget: WebGL3DRenderTarget | null };
    // Une passe de rebond commence à la sonde 0 de chaque tranche : copie de la passe précédente.
    if (pass > 0) for (const s of slabs) s.grid.bake(renderer, scene, { ...base, start: 0, count: 1 });
    let since = 0;
    for (const s of slabs) {
      const others = slabs.filter((o) => o !== s);
      if (pass === 0) for (const o of others) o.grid.removeFromParent();
      else for (const o of others) (o.grid as unknown as Internal).texture = (o.grid as unknown as Internal)._bounceTarget!.texture;
      try {
        const off = s.y0 * layer;
        const total = s.ny * layer;
        for (let i = 0; i < total; ) {
          if (!L.mask[off + i]) {
            i++;
            continue;
          }
          let j = i;
          while (j < total && L.mask[off + j] && j - i < opts.chunk) j++;
          s.grid.bake(renderer, scene, { ...base, start: i, count: j - i });
          tick(j - i);
          since += j - i;
          i = j;
          if (since >= opts.chunk) {
            since = 0;
            await frame();
          }
        }
      } finally {
        for (const o of others) {
          if (pass === 0) scene.add(o.grid);
          else (o.grid as unknown as Internal).texture = rtOf(o.grid).texture;
        }
      }
    }
  }

  /** Tranches de la grille `L` (anciennes retirées) et repère de la grille pour le shader. */
  function buildSlabs(L: Layout, ranges: { y0: number; ny: number }[]) {
    clearSlabs();
    const size = L.box.getSize(new Vector3());
    for (const r of ranges) {
      const g = new LightProbeGridWebGL(size.x, r.ny * L.spacing, size.z, L.res.x, r.ny, L.res.z);
      g.name = 'sondes';
      g.position.set(L.box.min.x + size.x / 2, L.box.min.y + (r.y0 + r.ny / 2) * L.spacing, L.box.min.z + size.z / 2);
      g.updateMatrixWorld();
      g.updateBoundingBox();
      // Grille orientée : sondes placées dans son repère, puis tournées dans le monde (les
      // sondes photographient toujours dans les directions du monde).
      const place = g.getProbePosition.bind(g);
      g.getProbePosition = (ix, iy, iz, target) => place(ix, iy, iz, target).applyMatrix4(L.rot);
      scene.add(g);
      slabs.push({ grid: g, y0: r.y0, ny: r.ny });
    }
    lighting.uniforms.uProbeFloor.value = L.box.min.y;
    lighting.uniforms.uProbeRot.value.setFromMatrix4(L.rotInv);
    lighting.uniforms.uProbeSpacing.value = L.spacing;
  }

  /**
   * Charge une capture enregistrée (fichier « PRB1 ») : grille, forme et lumière telles qu'à
   * la capture, sans rien recalculer. `key` : forme au moment de la capture (voir `stale`).
   */
  async function load(url: string, id: string, ref: { key: string }) {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`Capture des sondes introuvable (${r.status})`);
    const f = decodeProbes(await r.arrayBuffer());
    const res = new Vector3(...f.res);
    const box = new Box3(new Vector3(...f.min), new Vector3(...f.min).addScaledVector(res, f.spacing));
    const yaw = toRad(f.yaw);
    let count = 0;
    for (const m of f.mask) count += m;
    const total = f.res[0] * f.res[1] * f.res[2];
    const L: Layout = { box, rot: new Matrix4().makeRotationY(yaw), rotInv: new Matrix4().makeRotationY(-yaw), res, spacing: f.spacing, mask: f.mask, count, total, key: ref.key };
    // Première capture chargée : sa grille est mise en place ; les suivantes de même forme s'y
    // mélangent (une autre forme : gardée, mais pas affichée).
    if (!lastLayout) {
      const ranges = slabRanges(L);
      if (!ranges) throw new Error('Capture des sondes trop grande pour cet appareil');
      buildSlabs(L, ranges);
      for (const s of slabs) {
        const g = s.grid as unknown as { _ensureTextures(): void };
        g._ensureTextures();
        // Sans filtrage linéaire des flottants 32 bits (iPhone, iPad) : l'atlas en flottants 32 bits
        // serait illisible (sondes lues (0, 0, 0, 1) : couleurs vives selon l'orientation des
        // surfaces). Demi-flottants, toujours filtrables : précision largement suffisante ici.
        if (!floatLinear) rtOf(s.grid).texture.type = HalfFloatType;
        renderer.initRenderTarget(rtOf(s.grid));
      }
      lastLayout = L;
    }
    if (lastLayout.key === L.key) L.mask = lastLayout.mask;
    moments.set(id, { L: lastLayout.key === L.key ? lastLayout : L, data: f.data, valid: f.valid, walls: f.walls });
    if (lastLayout.key === L.key) lastValid = f.valid;
    syncGrid();
    blend(true);
    refreshDots();
    return { count, walls: f.walls };
  }

  /** Capture d'un moment en fichier « PRB1 » (null : pas capturé). */
  function save(id: string) {
    const m = moments.get(id);
    if (!m) return null;
    const L = m.L;
    return encodeProbes({
      res: [L.res.x, L.res.y, L.res.z],
      spacing: L.spacing,
      yaw: MathUtils.radToDeg(Math.atan2(L.rot.elements[8], L.rot.elements[0])),
      min: [L.box.min.x, L.box.min.y, L.box.min.z],
      data: m.data,
      mask: L.mask,
      valid: m.valid,
      walls: m.walls,
    });
  }

  /**
   * Capture la forme à l'heure actuelle : validité, puis lumière directe et rebonds.
   * `hide` : objets inutiles à l'intérieur (ville), masqués pendant la capture.
   */
  async function capture(opts: { moment: { id: string }; cubemapSize?: number; chunk?: number; hide?: Object3D[]; hour?: number; onProgress?: (p: number) => void }) {
    const { moment, cubemapSize = 16, chunk = 48, hide = [], hour = 0, onProgress } = opts;
    const L = layout();
    if (!L || !L.count) throw new Error('Aucune sonde : ajoutez une forme (boîte, sphère ou cylindre).');
    const ranges = L.tooBig ? null : slabRanges(L);
    if (!ranges) throw new Error('Grille trop grande : augmentez l’espacement entre sondes.');
    const bounces = settings().bounces;
    buildSlabs(L, ranges);
    const size = L.box.getSize(new Vector3());
    const far = size.length() * 2 + 200;
    const overlap = (ranges.length - 1) * L.res.x * L.res.z;
    const work = (L.count + overlap) * (bounces + 2);
    let doneWork = 0;
    const tick = (n: number) => {
      doneWork += n;
      onProgress?.(Math.min(doneWork / work, 1));
    };
    const t0 = performance.now();
    const leave = enterCapture(hide);
    shadows.beforeRender();
    try {
      // 1. Validité (faces avant / arrière), fond noir, sans lumière.
      const bg = scene.background;
      scene.background = new Color(0);
      scene.overrideMaterial = validityMat;
      try {
        await bakePass(L, 0, { cubemapSize, far, chunk: chunk * 2 }, tick);
      } finally {
        scene.overrideMaterial = null;
        scene.background = bg;
      }
      const vdata = readAll(L);
      const valid = new Uint8Array(L.total);
      let walls = 0;
      for (let i = 0; i < L.total; i++) {
        if (!L.mask[i]) continue;
        valid[i] = vdata[i * N] / SH_UNIT < WALL_THRESHOLD ? 1 : 0;
        if (!valid[i]) walls++;
      }
      // 2. Lumière directe, puis rebonds ; chaque passe corrigée avant la suivante.
      let data: Float32Array | null = null;
      for (let pass = 0; pass <= bounces; pass++) {
        await bakePass(L, pass, { cubemapSize, far, chunk }, tick);
        data = readAll(L);
        fixUp(L, data, valid);
        writeAll(L, data);
      }
      lastLayout = L;
      lastData = data;
      lastValid = valid;
      moments.set(moment.id, { L, data: data!, valid, walls });
      captured = { key: L.key, hour, ms: Math.round(performance.now() - t0), count: L.count, walls };
    } finally {
      leave();
    }
    syncGrid();
    blend(true);
    refreshDots();
    return captured;
  }

  // ---- Sondes affichées (back-office) ---------------------------------------------------------
  let dotsOn = false;
  let probeDots: InstancedMesh | null = null;
  const dotGeo = new SphereGeometry(1, 10, 6);
  const dotMat = new MeshBasicMaterial({ toneMapped: false });
  const m4 = new Matrix4();
  const col = new Color();
  /**
   * Sondes de la forme en petites sphères : grises avant capture ; ensuite, couleur de la
   * lumière reçue (gain compris), rouges si prises dans un mur.
   */
  function refreshDots() {
    probeDots?.removeFromParent();
    probeDots?.dispose();
    probeDots = null;
    if (!dotsOn) return;
    const L = layout();
    if (!L || !L.count || L.tooBig) return;
    const fresh = !!lastLayout && !!lastData && !!lastValid && lastLayout.key === L.key;
    probeDots = new InstancedMesh(dotGeo, dotMat, L.count);
    probeDots.name = 'sondes-points';
    probeDots.renderOrder = 996;
    const r = L.spacing * 0.08;
    const p = new Vector3();
    const gain = settings().gain;
    let k = 0;
    for (let i = 0; i < L.total; i++) {
      if (!L.mask[i]) continue;
      const ix = i % L.res.x;
      const iz = Math.floor(i / L.res.x) % L.res.z;
      const iy = Math.floor(i / (L.res.x * L.res.z));
      p.set(L.box.min.x + (ix + 0.5) * L.spacing, L.box.min.y + (iy + 0.5) * L.spacing, L.box.min.z + (iz + 0.5) * L.spacing).applyMatrix4(L.rot);
      m4.makeScale(r, r, r).setPosition(p);
      probeDots.setMatrixAt(k, m4);
      if (fresh && !lastValid![i]) col.set('#ff2020');
      else if (fresh) {
        const d = lastData!;
        // Lumière moyenne reçue par la sonde (bande 0), gain compris.
        col.setRGB(d[i * N], d[i * N + 1], d[i * N + 2]).multiplyScalar((gain * 0.886227) / Math.PI);
      } else col.set('#c8c8c8');
      probeDots.setColorAt(k, col);
      k++;
    }
    scene.add(probeDots);
  }

  /** Grille dans la scène si la capture existe et que la lumière des sondes est utilisée. */
  function syncGrid() {
    lighting.uniforms.uProbeGain.value = settings().gain;
    const on = settings().enabled !== false;
    for (const s of slabs) {
      if (on && !s.grid.parent) scene.add(s.grid);
      if (!on) s.grid.removeFromParent();
    }
  }

  syncShapes();

  return {
    /**
     * Lumière ambiante des sondes pour l'atmosphère : texture (bande 0), coin et taille de la
     * grille (dans son repère), rotation monde → grille, gain. Nulle sans sondes affichées.
     */
    field() {
      if (!field.texture || !field.key || !slabs.length || settings().enabled === false || !lastLayout || field.key !== lastLayout.key) return null;
      return { texture: field.texture, min: field.min, size: field.size, rot: field.rot, gain: settings().gain };
    },
    apply,
    capture,
    load,
    save,
    layout,
    get def(): Readonly<ProbesDef> {
      return def;
    },
    /** Formes et réglages, à chaud (la capture n'est pas refaite : voir `stale`). */
    set(next: ProbesDef) {
      def = structuredClone(next);
      // Moments supprimés : retirés du mélange.
      const ids = new Set((def.moments ?? []).map((m) => m.id));
      let gone = false;
      for (const id of [...moments.keys()])
        if (!ids.has(id)) {
          moments.delete(id);
          gone = true;
        }
      syncShapes();
      syncGrid();
      // Heures et fondus des moments : le mélange suit.
      blend(gone);
      refreshDots();
    },
    /**
     * Heure de la lumière (chaque image) : `up` / `down`, heures du cycle de référence où le
     * soleil est à sa hauteur actuelle en montant / descendant ; `rising`, part du lever.
     */
    setSun(up: number, down: number, rising: number) {
      sun.up = up;
      sun.down = down;
      sun.rising = rising;
      blend();
    },
    /** Moments capturés ou chargés : forme de leur capture, sondes dans les murs, poids actuel. */
    momentInfo(id: string) {
      const m = moments.get(id);
      return m ? { key: m.L.key, count: m.L.count, walls: m.walls, weight: weights.get(id) ?? 0 } : null;
    },
    shapeObject: (id: string) => shapeObjects.get(id)?.obj ?? null,
    showHelpers(on: boolean) {
      helpers.visible = on;
    },
    /** Forme sélectionnée (nette, les autres plus transparentes) ; null : formes masquées. */
    focusShape(id: string | null) {
      focused = id;
      syncShapes();
    },
    /** Dernière capture (heure, durée, sondes, sondes dans les murs) ; null : aucune. */
    get captured() {
      return captured;
    },
    /** Forme, espacement ou orientation changés depuis la capture affichée. */
    stale: () => !!lastLayout && layout()?.key !== lastLayout.key,
    /** Grilles de la capture (une par tranche). */
    get grids() {
      return slabs.map((s) => s.grid);
    },
    /** Sondes affichées en sphères (placement, puis lumière capturée). */
    showProbes(on: boolean) {
      dotsOn = on;
      refreshDots();
    },
    /** Aperçu de ce que voient les sondes (ouvertures, sans découpe ni lumière globale) ; renvoie la remise en état. */
    preview: (hide: Object3D[] = []) => enterCapture(hide),
    clear() {
      clearSlabs();
      captured = lastLayout = null;
      lastData = null;
      lastValid = null;
      moments.clear();
      weights = new Map();
      refreshDots();
    },
    dispose() {
      clearSlabs();
      probeDots?.dispose();
      helpers.removeFromParent();
    },
  };
}
export type Probes = ReturnType<typeof createProbes>;
