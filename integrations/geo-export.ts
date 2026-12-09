/**
 * EXPORT GÉORÉFÉRENCÉ (back-office local) : un objet de la scène écrit en PLY binaire, en
 * coordonnées Lambert 93 complètes (EPSG:2154, altitudes NGF-IGN69), en double précision
 * (lu tel quel par CloudCompare et QGIS ; un float32 perdrait ~50 cm à 6,8 millions de m).
 *
 * Chaîne de placement, la même que dans la visionneuse :
 *   maillage : nœuds du .glb → placement de l'objet (transform) → géo-origine ;
 *   splats   : positions du fichier → placement de l'objet → géo-origine.
 * Géo-origine (GeoDef) : L = origine + k × échelle × Rz(rotation) × (x, −z, y).
 *
 *   - maillage (.glb) : sommets (x, y, z en double, couleur lue dans la texture de base), faces ;
 *   - nuage de splats (.ply, .spz, ou source d'un .rad) : points (x, y, z en double, couleur,
 *     opacité de 0 à 1 en champ scalaire).
 */
import { NodeIO, type Document, type Node as GNode, type Primitive } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { Writable } from 'node:stream';
import { fromLambert93, lambert93Scale } from '../src/viewer/geo/lambert93.ts';
import { toWorld } from './splat-classify.ts';
import { loadCloud, resolveSource } from './splat-classify-store.ts';
import { baseColor, sigmoid } from './splat-io.ts';

export interface ExportGeo {
  origin: [number, number, number];
  rotation: number;
  scale: number;
}
export interface ExportObject {
  id: string;
  type?: string;
  file: string;
  transform?: { position?: number[]; rotation?: number[]; scale?: number[] };
}

/** Scène → Lambert 93 (double précision), en place dans un Float64Array [x, y, z, …]. */
export function geoMapper(geo: ExportGeo) {
  const k = lambert93Scale(fromLambert93(geo.origin[0], geo.origin[1])[1]);
  const c = k * geo.scale;
  const t = (geo.rotation * Math.PI) / 180;
  const cos = Math.cos(t) * c;
  const sin = Math.sin(t) * c;
  const [oe, on, oh] = geo.origin;
  return (x: number, y: number, z: number, out: Float64Array, o: number) => {
    const e = x;
    const n = -z;
    out[o] = oe + e * cos - n * sin;
    out[o + 1] = on + e * sin + n * cos;
    out[o + 2] = oh + c * y;
  };
}

/** Matrice 4×4 (colonnes, comme glTF) du placement d'un objet : T · Rxyz · S. */
function objectMatrix(t?: ExportObject['transform']): number[] {
  const [px, py, pz] = t?.position ?? [0, 0, 0];
  const [sx, sy, sz] = t?.scale ?? [1, 1, 1];
  const [rx, ry, rz] = (t?.rotation ?? [0, 0, 0]).map((d) => (d * Math.PI) / 180);
  const a = Math.cos(rx), b = Math.sin(rx), c = Math.cos(ry), d = Math.sin(ry), e = Math.cos(rz), f = Math.sin(rz);
  const ae = a * e, af = a * f, be = b * e, bf = b * f;
  // Lignes de R (three.js, ordre XYZ).
  const r = [c * e, -c * f, d, af + be * d, ae - bf * d, -b * c, bf - ae * d, be + af * d, a * c];
  return [r[0] * sx, r[3] * sx, r[6] * sx, 0, r[1] * sy, r[4] * sy, r[7] * sy, 0, r[2] * sz, r[5] * sz, r[8] * sz, 0, px, py, pz, 1];
}
const mul = (A: ArrayLike<number>, B: ArrayLike<number>) => {
  const o = new Array<number>(16).fill(0);
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) for (let k = 0; k < 4; k++) o[j * 4 + i] += A[k * 4 + i] * B[j * 4 + k];
  return o;
};

// ---- Textures KTX2 (Basis) : décodées avec le transcodeur de la visionneuse ----------------
type Basis = { KTX2File: new (b: Uint8Array) => KtxFile; initializeBasis(): void };
type KtxFile = {
  isValid(): boolean;
  getWidth(): number;
  getHeight(): number;
  getLevels(): number;
  getImageLevelInfo(level: number, layer: number, face: number): { origWidth: number; origHeight: number };
  startTranscoding(): boolean;
  getImageTranscodedSizeInBytes(level: number, layer: number, face: number, fmt: number): number;
  transcodeImage(out: Uint8Array, level: number, layer: number, face: number, fmt: number, flags: number, ch0: number, ch1: number): number;
  close(): void;
  delete(): void;
};
let basis: Promise<Basis> | null = null;
function loadBasis(root: string): Promise<Basis> {
  basis ??= (async () => {
    const dir = join(root, 'public', 'libs', 'basis');
    const src = await readFile(join(dir, 'basis_transcoder.js'), 'utf8');
    const require = createRequire(join(dir, 'basis_transcoder.js'));
    const factory = new Function('module', 'exports', 'require', '__dirname', '__filename', `${src};return BASIS;`)(undefined, undefined, require, dir, join(dir, 'basis_transcoder.js')) as (o: object) => Promise<Basis>;
    const M = await factory({ wasmBinary: await readFile(join(dir, 'basis_transcoder.wasm')) });
    M.initializeBasis();
    return M;
  })();
  return basis;
}
interface Rgba {
  w: number;
  h: number;
  data: Uint8Array;
}
/** Image décodée en RGBA, au premier niveau de 4096 px de côté au plus (couleurs des sommets). */
async function decodeImage(root: string, mime: string, bytes: Uint8Array): Promise<Rgba | null> {
  if (mime === 'image/ktx2') {
    const M = await loadBasis(root);
    const f = new M.KTX2File(bytes);
    try {
      if (!f.isValid() || !f.startTranscoding()) return null;
      let level = 0;
      while (level < f.getLevels() - 1 && f.getImageLevelInfo(level, 0, 0).origWidth > 4096) level++;
      const info = f.getImageLevelInfo(level, 0, 0);
      const out = new Uint8Array(f.getImageTranscodedSizeInBytes(level, 0, 0, 13));
      if (!f.transcodeImage(out, level, 0, 0, 13, 0, -1, -1)) return null;
      return { w: info.origWidth, h: info.origHeight, data: out };
    } finally {
      f.close();
      f.delete();
    }
  }
  // PNG, JPEG, WebP : sharp (déjà utilisé par l'optimiseur de modèles).
  const sharp = (await import('sharp')).default;
  const img = sharp(bytes).ensureAlpha();
  const meta = await img.metadata();
  const scale = Math.min(1, 4096 / Math.max(meta.width ?? 1, meta.height ?? 1));
  const { data, info } = await img
    .resize(Math.round((meta.width ?? 1) * scale), Math.round((meta.height ?? 1) * scale))
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { w: info.width, h: info.height, data: new Uint8Array(data.buffer, data.byteOffset, data.length) };
}

// ---- Écriture PLY par blocs -------------------------------------------------------------------
class Out {
  private buf = Buffer.allocUnsafe(1 << 20);
  private n = 0;
  private s: Writable;
  constructor(s: Writable) {
    this.s = s;
  }
  private async room(k: number) {
    if (this.n + k <= this.buf.length) return;
    await this.flush();
  }
  async flush() {
    if (!this.n) return;
    const chunk = Buffer.from(this.buf.subarray(0, this.n));
    this.n = 0;
    if (!this.s.write(chunk)) await new Promise<void>((r) => this.s.once('drain', () => r()));
  }
  async text(t: string) {
    await this.flush();
    if (!this.s.write(t)) await new Promise<void>((r) => this.s.once('drain', () => r()));
  }
  async vertex(p: Float64Array, o: number, rgb: [number, number, number], extra?: number) {
    await this.room(32);
    this.buf.writeDoubleLE(p[o], this.n);
    this.buf.writeDoubleLE(p[o + 1], this.n + 8);
    this.buf.writeDoubleLE(p[o + 2], this.n + 16);
    this.buf[this.n + 24] = rgb[0];
    this.buf[this.n + 25] = rgb[1];
    this.buf[this.n + 26] = rgb[2];
    this.n += 27;
    if (extra !== undefined) {
      this.buf.writeFloatLE(extra, this.n);
      this.n += 4;
    }
  }
  async face(a: number, b: number, c: number) {
    await this.room(13);
    this.buf[this.n] = 3;
    this.buf.writeInt32LE(a, this.n + 1);
    this.buf.writeInt32LE(b, this.n + 5);
    this.buf.writeInt32LE(c, this.n + 9);
    this.n += 13;
  }
}
const header = (comments: string[], vertexCount: number, faceCount: number | null, opacity: boolean) =>
  [
    'ply',
    'format binary_little_endian 1.0',
    ...comments.map((c) => `comment ${c}`),
    `element vertex ${vertexCount}`,
    'property double x',
    'property double y',
    'property double z',
    'property uchar red',
    'property uchar green',
    'property uchar blue',
    ...(opacity ? ['property float opacity'] : []),
    ...(faceCount !== null ? [`element face ${faceCount}`, 'property list uchar int vertex_indices'] : []),
    'end_header',
    '',
  ].join('\n');
const byte = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255)));
/** sRGB linéaire → sRGB encodé (facteur de couleur glTF). */
const srgb = (x: number) => (x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055);

function comments(obj: ExportObject, geo: ExportGeo) {
  return [
    'CRS EPSG:2154 (RGF93 v1 / Lambert-93), altitudes NGF-IGN69',
    `Immersive App : objet ${obj.id} (${obj.file.split('/').pop()})`,
    `geo-origine E ${geo.origin[0]} N ${geo.origin[1]} H ${geo.origin[2]} rotation ${geo.rotation} echelle ${geo.scale}`,
  ];
}

/** Maillage .glb → PLY (sommets colorés par la texture de base, faces). */
async function exportMesh(root: string, path: string, obj: ExportObject, geo: ExportGeo, out: Writable) {
  await MeshoptDecoder.ready;
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
  const doc: Document = await io.read(path);
  const objM = objectMatrix(obj.transform);
  const map = geoMapper(geo);
  // Primitives à écrire, avec leur matrice (nœud dans la scène, puis placement de l'objet).
  const parts: { prim: Primitive; m: number[] }[] = [];
  const scene = doc.getRoot().getDefaultScene() ?? doc.getRoot().listScenes()[0];
  scene?.traverse((node: GNode) => {
    const mesh = node.getMesh();
    if (!mesh) return;
    const m = mul(objM, node.getWorldMatrix());
    for (const prim of mesh.listPrimitives()) if (prim.getMode() === 4 && prim.getAttribute('POSITION')) parts.push({ prim, m });
  });
  if (!parts.length) throw new Error('Aucun maillage triangulé dans ce fichier');
  const images = new Map<object, Promise<Rgba | null>>();
  let nv = 0;
  let nf = 0;
  for (const { prim } of parts) {
    nv += prim.getAttribute('POSITION')!.getCount();
    nf += (prim.getIndices()?.getCount() ?? prim.getAttribute('POSITION')!.getCount()) / 3;
  }
  await out_(out).text(header(comments(obj, geo), nv, nf, false));
  const w = out_(out);
  const p = new Float64Array(3);
  const el: number[] = [];
  const uvEl: number[] = [];
  const colEl: number[] = [];
  for (const { prim, m } of parts) {
    const pos = prim.getAttribute('POSITION')!;
    const mat = prim.getMaterial();
    const factor = mat?.getBaseColorFactor() ?? [1, 1, 1, 1];
    const tex = mat?.getBaseColorTexture();
    const info = mat?.getBaseColorTextureInfo();
    const uv = prim.getAttribute(`TEXCOORD_${info?.getTexCoord() ?? 0}`);
    const vcol = prim.getAttribute('COLOR_0');
    let img: Rgba | null = null;
    if (tex && uv) {
      if (!images.has(tex)) images.set(tex, decodeImage(root, tex.getMimeType(), tex.getImage()!));
      img = await images.get(tex)!;
    }
    for (let i = 0; i < pos.getCount(); i++) {
      pos.getElement(i, el);
      const [x, y, z] = el;
      map(m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14], p, 0);
      let r = factor[0], g = factor[1], b = factor[2];
      if (vcol) {
        vcol.getElement(i, colEl);
        r *= colEl[0];
        g *= colEl[1];
        b *= colEl[2];
      }
      // Facteurs et couleurs de sommets glTF : linéaires ; la texture de base est déjà en sRGB.
      let rgb: [number, number, number] = [byte(srgb(r)), byte(srgb(g)), byte(srgb(b))];
      if (img) {
        uv!.getElement(i, uvEl);
        const u = uvEl[0] - Math.floor(uvEl[0]);
        const v = uvEl[1] - Math.floor(uvEl[1]);
        const tx = Math.min(img.w - 1, Math.floor(u * img.w));
        const ty = Math.min(img.h - 1, Math.floor(v * img.h));
        const o = (ty * img.w + tx) * 4;
        const f = [srgb(r), srgb(g), srgb(b)];
        rgb = [byte((img.data[o] / 255) * f[0]), byte((img.data[o + 1] / 255) * f[1]), byte((img.data[o + 2] / 255) * f[2])];
      }
      await w.vertex(p, 0, rgb);
    }
  }
  let base = 0;
  for (const { prim, m } of parts) {
    const idx = prim.getIndices();
    const count = idx?.getCount() ?? prim.getAttribute('POSITION')!.getCount();
    // Placement à déterminant négatif (miroir) : sens des faces inversé pour garder l'extérieur.
    const det =
      m[0] * (m[5] * m[10] - m[9] * m[6]) - m[4] * (m[1] * m[10] - m[9] * m[2]) + m[8] * (m[1] * m[6] - m[5] * m[2]);
    for (let i = 0; i < count; i += 3) {
      const a = base + (idx ? idx.getScalar(i) : i);
      const b = base + (idx ? idx.getScalar(i + 1) : i + 1);
      const c = base + (idx ? idx.getScalar(i + 2) : i + 2);
      if (det < 0) await w.face(a, c, b);
      else await w.face(a, b, c);
    }
    base += prim.getAttribute('POSITION')!.getCount();
  }
  await w.flush();
  return { vertices: nv, faces: nf };
}
// Un seul tampon d'écriture par flux.
const writers = new WeakMap<Writable, Out>();
const out_ = (s: Writable) => {
  let w = writers.get(s);
  if (!w) writers.set(s, (w = new Out(s)));
  return w;
};

/** Nuage de splats → PLY de points (couleur de base, opacité en champ scalaire). */
async function exportSplats(path: string, obj: ExportObject, geo: ExportGeo, out: Writable) {
  const cloud = await loadCloud(path);
  const world = toWorld(cloud.positions, obj.transform);
  const map = geoMapper(geo);
  const w = out_(out);
  await w.text(header(comments(obj, geo), cloud.count, null, true));
  const p = new Float64Array(3);
  for (let i = 0; i < cloud.count; i++) {
    map(world[i * 3], world[i * 3 + 1], world[i * 3 + 2], p, 0);
    const [r, g, b] = baseColor(cloud, i);
    await w.vertex(p, 0, [byte(r), byte(g), byte(b)], sigmoid(cloud.opacities[i]));
  }
  await w.flush();
  return { vertices: cloud.count, faces: 0 };
}

/**
 * Écrit l'objet en PLY Lambert 93 dans `out` (réponse HTTP). `root` : racine du dépôt ;
 * `models` : dossier models du projet.
 */
export async function exportObject(root: string, models: string, slug: string, obj: ExportObject, geo: ExportGeo, out: Writable) {
  if (obj.type === 'tiled') throw new Error('Scan en tuiles : export non pris en charge');
  if (obj.type === 'splat') return exportSplats(await resolveSource(models, slug, obj.file), obj, geo, out);
  const prefix = `/projects/${slug}/models/`;
  if (!obj.file.startsWith(prefix) || obj.file.includes('..')) throw new Error('Fichier hors du dossier models du projet');
  const path = join(models, obj.file.slice(prefix.length));
  if (!/\.(glb|gltf)$/i.test(path)) throw new Error('Seuls les maillages .glb / .gltf sont exportés');
  return exportMesh(root, path, obj, geo, out);
}
