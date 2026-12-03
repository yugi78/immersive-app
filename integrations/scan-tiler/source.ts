/**
 * Tuilage du scan — 1. SOURCE : lecture du GLB du scan (un atlas par primitive, UDIM),
 * triangles à plat avec leurs UV en pixels de l'atlas de travail, surface de texture
 * (texels) de chaque triangle, îlots UV (triangles reliés par une arête UV commune).
 *
 * L'atlas de travail est l'atlas d'origine réduit d'un facteur entier (`downscale` : 2 →
 * 16K devient 8K) : c'est la référence des pixels copiés sans perte dans les tuiles.
 */
import { NodeIO, type Primitive } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dequantize } from '@gltf-transform/functions';
import { MeshoptDecoder } from 'meshoptimizer';
import { cornerNormals } from '../normals.ts';

export interface SourcePrimitive {
  prim: Primitive;
  /** Taille de l'atlas de travail (px). */
  width: number;
  height: number;
  /** Décalage UDIM (UV entiers) de cette primitive. */
  udim: [number, number];
}

export interface Source {
  primitives: SourcePrimitive[];
  /** Nombre total de triangles. */
  n: number;
  /** Primitive et indice local de chaque triangle. */
  primOf: Uint16Array;
  localOf: Uint32Array;
  /** UV des 3 sommets de chaque triangle, en pixels de l'atlas de travail : [u0,v0,u1,v1,u2,v2]. */
  uvpx: Float64Array;
  /** Centre 3D de chaque triangle. */
  centroid: Float64Array;
  /** Surface UV (px²) de chaque triangle. */
  texels: Float64Array;
  /** Longueur de bord d'îlot portée par le triangle (px) : arêtes UV non partagées. */
  border: Float64Array;
  /** Triangle voisin par arête UV ([t*3+e], -1 = bord d'îlot). */
  adj: Int32Array;
  /** Îlot UV de chaque triangle (identifiant global). */
  island: Int32Array;
  islandCount: number;
  /** Matrice monde du nœud du maillage (place le repère local du scan dans la scène). */
  matrix: number[];
}

export async function readSource(file: string, downscale = 2): Promise<Source> {
  // Une source déjà optimisée (meshopt, positions quantifiées) est décodée et ramenée en
  // flottants : le tuilage lit les tableaux bruts. Une source d'origine (models/src/) l'est déjà.
  await MeshoptDecoder.ready;
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
  const doc = await io.read(file);
  await doc.transform(dequantize());
  const prims: SourcePrimitive[] = [];
  const node = doc.getRoot().listNodes().find((n) => n.getMesh());
  const matrix = node ? Array.from(node.getWorldMatrix()) : [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const tex = prim.getMaterial()?.getBaseColorTexture();
      const size = tex?.getSize();
      if (!size) throw new Error('Primitive sans texture de couleur : le scan doit être texturé');
      // UDIM : partie entière médiane des UV de la primitive.
      const uv = prim.getAttribute('TEXCOORD_0')!;
      const us: number[] = [];
      const vs: number[] = [];
      for (let i = 0; i < uv.getCount(); i += Math.max(1, Math.floor(uv.getCount() / 2000))) {
        const e = uv.getElement(i, []);
        us.push(Math.floor(e[0]));
        vs.push(Math.floor(e[1]));
      }
      const med = (a: number[]) => a.sort((x, y) => x - y)[a.length >> 1];
      prims.push({ prim, width: Math.round(size[0] / downscale), height: Math.round(size[1] / downscale), udim: [med(us), med(vs)] });
    }
  }
  let n = 0;
  for (const p of prims) n += p.prim.getIndices()!.getCount() / 3;
  const s: Source = {
    primitives: prims,
    n,
    primOf: new Uint16Array(n),
    localOf: new Uint32Array(n),
    uvpx: new Float64Array(n * 6),
    centroid: new Float64Array(n * 3),
    texels: new Float64Array(n),
    border: new Float64Array(n),
    adj: new Int32Array(n * 3).fill(-1),
    island: new Int32Array(n),
    islandCount: 0,
    matrix,
  };
  let t = 0;
  for (const [pi, p] of prims.entries()) {
    const idx = p.prim.getIndices()!.getArray()!;
    const pos = p.prim.getAttribute('POSITION')!.getArray()!;
    const uv = p.prim.getAttribute('TEXCOORD_0')!.getArray()!;
    for (let k = 0; k < idx.length; k += 3, t++) {
      s.primOf[t] = pi;
      s.localOf[t] = k / 3;
      let cx = 0;
      let cy = 0;
      let cz = 0;
      for (let j = 0; j < 3; j++) {
        const v = idx[k + j];
        s.uvpx[t * 6 + j * 2] = (uv[v * 2] - p.udim[0]) * p.width;
        s.uvpx[t * 6 + j * 2 + 1] = (uv[v * 2 + 1] - p.udim[1]) * p.height;
        cx += pos[v * 3];
        cy += pos[v * 3 + 1];
        cz += pos[v * 3 + 2];
      }
      s.centroid.set([cx / 3, cy / 3, cz / 3], t * 3);
      const o = t * 6;
      s.texels[t] = Math.abs((s.uvpx[o + 2] - s.uvpx[o]) * (s.uvpx[o + 5] - s.uvpx[o + 1]) - (s.uvpx[o + 4] - s.uvpx[o]) * (s.uvpx[o + 3] - s.uvpx[o + 1])) / 2;
    }
  }
  buildIslands(s);
  return s;
}

/**
 * Îlots UV : deux triangles de la même primitive sont reliés s'ils partagent une arête
 * dont les deux extrémités ont les mêmes UV (sommets soudés par UV identique). Calcule
 * aussi le bord libre de chaque triangle (arêtes non partagées).
 */
function buildIslands(s: Source) {
  const parent = new Int32Array(s.n);
  for (let i = 0; i < s.n; i++) parent[i] = i;
  const find = (a: number): number => {
    while (parent[a] !== a) {
      parent[a] = parent[parent[a]];
      a = parent[a];
    }
    return a;
  };
  // Clé d'arête : primitive + UV quantifiés des deux extrémités (ordre indifférent).
  const q = (x: number) => Math.round(x * 64);
  const edges = new Map<string, number>();
  const shared = new Uint8Array(s.n * 3);
  for (let t = 0; t < s.n; t++) {
    const o = t * 6;
    for (let e = 0; e < 3; e++) {
      const a = e;
      const b = (e + 1) % 3;
      let ka = `${q(s.uvpx[o + a * 2])},${q(s.uvpx[o + a * 2 + 1])}`;
      let kb = `${q(s.uvpx[o + b * 2])},${q(s.uvpx[o + b * 2 + 1])}`;
      if (kb < ka) [ka, kb] = [kb, ka];
      const key = `${s.primOf[t]}|${ka}|${kb}`;
      const other = edges.get(key);
      if (other === undefined) edges.set(key, t * 3 + e);
      else {
        const ot = Math.floor(other / 3);
        const ra = find(t);
        const rb = find(ot);
        if (ra !== rb) parent[ra] = rb;
        shared[t * 3 + e] = 1;
        shared[other] = 1;
        s.adj[t * 3 + e] = ot;
        s.adj[other] = t;
      }
    }
  }
  const ids = new Map<number, number>();
  for (let t = 0; t < s.n; t++) {
    const r = find(t);
    let id = ids.get(r);
    if (id === undefined) {
      id = ids.size;
      ids.set(r, id);
    }
    s.island[t] = id;
    const o = t * 6;
    let free = 0;
    for (let e = 0; e < 3; e++) {
      if (shared[t * 3 + e]) continue;
      const a = e;
      const b = (e + 1) % 3;
      free += Math.hypot(s.uvpx[o + b * 2] - s.uvpx[o + a * 2], s.uvpx[o + b * 2 + 1] - s.uvpx[o + a * 2 + 1]);
    }
    s.border[t] = free;
  }
  s.islandCount = ids.size;
}

/**
 * 2. DÉCOUPAGE k-d : coupe récursive selon l'axe le plus long de la boîte des centres,
 * au point qui partage le POIDS (texels + coût des marges) en parts égales. Chaque
 * triangle va entier dans une tuile (selon son centre). Renvoie les triangles de chaque tuile.
 */
export function kdSplit(s: Source, tiles: number, pad: number): Uint32Array[] {
  const weight = new Float64Array(s.n);
  for (let t = 0; t < s.n; t++) weight[t] = s.texels[t] + (pad + 1) * s.border[t];
  const out: Uint32Array[] = [];
  const all = new Uint32Array(s.n);
  for (let i = 0; i < s.n; i++) all[i] = i;
  const rec = (idx: Uint32Array, k: number) => {
    if (k === 1 || idx.length < 2) return void out.push(idx);
    let axis = 0;
    let best = -1;
    for (let a = 0; a < 3; a++) {
      let lo = Infinity;
      let hi = -Infinity;
      for (const t of idx) {
        const v = s.centroid[t * 3 + a];
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      if (hi - lo > best) [best, axis] = [hi - lo, a];
    }
    const order = Array.from(idx).sort((x, y) => s.centroid[x * 3 + axis] - s.centroid[y * 3 + axis]);
    let total = 0;
    for (const t of order) total += weight[t];
    const kl = k >> 1;
    let acc = 0;
    let cut = 1;
    for (; cut < order.length - 1; cut++) {
      acc += weight[order[cut - 1]];
      if (acc >= (total * kl) / k) break;
    }
    rec(Uint32Array.from(order.slice(0, cut)), kl);
    rec(Uint32Array.from(order.slice(cut)), k - kl);
  };
  rec(all, tiles);
  return out;
}

/**
 * Normales de tous les coins du scan ([t*9 + j*3 + axe]), calculées sur le scan ENTIER :
 * chaque tuile reprend les siennes, identiques de part et d'autre d'un bord de tuile.
 */
export function sourceNormals(s: Source, mode: 'smooth' | 'angle' | 'keep', angle: number): Float32Array {
  if (mode === 'keep') return fileNormals(s);
  const arrays = s.primitives.map((p) => ({ idx: p.prim.getIndices()!.getArray()!, pos: p.prim.getAttribute('POSITION')!.getArray()! }));
  return cornerNormals(
    s.n * 3,
    (c, out) => {
      const t = (c / 3) | 0;
      const { idx, pos } = arrays[s.primOf[t]];
      const v = idx[s.localOf[t] * 3 + (c % 3)];
      out[0] = pos[v * 3];
      out[1] = pos[v * 3 + 1];
      out[2] = pos[v * 3 + 2];
    },
    mode,
    angle,
  );
}

/** Normales du fichier source (export Blender, « shade smooth »…), coin par coin. */
function fileNormals(s: Source): Float32Array {
  const out = new Float32Array(s.n * 9);
  const arrays = s.primitives.map((p) => {
    const normal = p.prim.getAttribute('NORMAL');
    if (!normal) throw new Error('Le scan source n’a pas de normales : choisissez « Calculées »');
    return { idx: p.prim.getIndices()!.getArray()!, nor: normal.getArray()! };
  });
  for (let t = 0; t < s.n; t++) {
    const { idx, nor } = arrays[s.primOf[t]];
    for (let j = 0; j < 3; j++) {
      const v = idx[s.localOf[t] * 3 + j];
      const x = nor[v * 3], y = nor[v * 3 + 1], z = nor[v * 3 + 2];
      const l = Math.hypot(x, y, z) || 1;
      out.set([x / l, y / l, z / l], t * 9 + j * 3);
    }
  }
  return out;
}
