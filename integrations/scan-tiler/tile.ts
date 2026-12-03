/**
 * Tuilage du scan — 4. PRODUCTION d'une tuile : rangement, copie des pixels (rotation
 * exacte), remplissage des vides par la couleur la plus proche, niveaux, encodage,
 * géométrie (UV de la tuile) et aperçu des UV.
 */
import { Document, Logger, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { meshopt, weld } from '@gltf-transform/functions';
import { MeshoptEncoder } from 'meshoptimizer';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { encodeImage } from '../model-optimizer.ts';
import type { TilerOptions } from './options.ts';
import { mapPoint, packTile, type Placement } from './pack.ts';
import type { Source } from './source.ts';

/** Atlas de travail d'une primitive : pixels RGB partagés entre les calculs. */
export interface Atlas {
  width: number;
  height: number;
  data: Uint8Array;
}

export interface TileResult {
  id: string;
  geometry: string;
  bbox: { min: number[]; max: number[] };
  triangles: number;
  vertices: number;
  islands: number;
  fill: number;
  width: number;
  height: number;
  textures: Record<string, string>;
  bytes: number;
}

/** Pas de la hauteur : chaque niveau garde des dimensions multiples de 4 (blocs KTX2). */
export const heightStep = (o: TilerOptions) => Math.max(4, (4 * o.width) / Math.min(...o.levels));

export async function buildTile(s: Source, atlases: Atlas[], tris: Uint32Array, index: number, o: TilerOptions, outDir: string, previewDir: string, ktxBin: string | null, normals: Float32Array | null = null): Promise<TileResult> {
  const id = `t${String(index).padStart(2, '0')}`;
  const step = heightStep(o);
  const pack = packTile(s, tris, { margin: o.margin, cell: o.cell, maxSize: o.width, rotate: o.rotate, step, minSize: step, widths: [o.width] });
  const W = pack.width;
  const H = pack.height;

  // 1. Copie des pixels couverts par les triangles (+ 1 px), îlot par îlot.
  const img = new Uint8Array(W * H * 3);
  const filled = new Uint8Array(W * H);
  const reach = Math.min(1, o.margin / 2 + 0.5);
  for (const p of pack.placements) copyPiece(s, atlases[p.prim], p, reach, img, filled, W, H);
  // 2. Vides : couleur du pixel rempli le plus proche (pas de bord noir dans les niveaux réduits).
  bleed(img, filled, W, H);

  // 3. Niveaux (largeurs), du plus grand au plus petit, et encodage.
  const textures: Record<string, string> = {};
  let bytes = 0;
  const raw = { raw: { width: W, height: H, channels: 3 as const } };
  for (const L of [...o.levels].sort((a, b) => b - a)) {
    const h = Math.round((H * L) / W);
    const png = L === W ? await sharp(Buffer.from(img.buffer, img.byteOffset, img.byteLength), raw).png({ compressionLevel: 1 }).toBuffer() : await sharp(Buffer.from(img.buffer, img.byteOffset, img.byteLength), raw).resize(L, h, { kernel: 'lanczos3' }).png({ compressionLevel: 1 }).toBuffer();
    const tmp = join(outDir, `.${id}_${L}`);
    const enc = await encodeImage(png, { textures: o.textures, quality: o.quality, effort: o.effort }, ktxBin, tmp).finally(() => Promise.all([rm(`${tmp}.png`, { force: true }), rm(`${tmp}.ktx2`, { force: true })]));
    const file = `${id}_${L}.${enc.ext}`;
    await writeFile(join(outDir, file), enc.data);
    textures[String(L)] = file;
    bytes += enc.data.byteLength;
  }

  // 4. Aperçu des UV : texture réduite + contours des îlots.
  await writePreview(s, img, W, H, pack.placements, join(previewDir, `${id}.jpg`));

  // 5. Géométrie : sommets d'origine (repère local du scan), UV de la tuile.
  const geo = await writeGeometry(s, pack.placements, W, H, o.meshopt, normals, join(outDir, `${id}.glb`));
  bytes += geo.bytes;

  return { id, geometry: `${id}.glb`, bbox: geo.bbox, triangles: tris.length, vertices: geo.vertices, islands: pack.placements.length, fill: Math.round(pack.fill * 1000) / 1000, width: W, height: H, textures, bytes };
}

/** Distance² point–triangle (2D), triangle lu dans `a` à l'offset `o`. */
function dist2(px: number, py: number, a: Float64Array, o: number): number {
  const ax = a[o], ay = a[o + 1], bx = a[o + 2], by = a[o + 3], cx = a[o + 4], cy = a[o + 5];
  const s1 = (bx - ax) * (py - ay) - (by - ay) * (px - ax);
  const s2 = (cx - bx) * (py - by) - (cy - by) * (px - bx);
  const s3 = (ax - cx) * (py - cy) - (ay - cy) * (px - cx);
  if ((s1 >= 0 && s2 >= 0 && s3 >= 0) || (s1 <= 0 && s2 <= 0 && s3 <= 0)) return 0;
  const seg = (x0: number, y0: number, x1: number, y1: number) => {
    const dx = x1 - x0, dy = y1 - y0;
    const l = dx * dx + dy * dy;
    let k = l > 0 ? ((px - x0) * dx + (py - y0) * dy) / l : 0;
    k = k < 0 ? 0 : k > 1 ? 1 : k;
    const ex = x0 + k * dx - px, ey = y0 + k * dy - py;
    return ex * ex + ey * ey;
  };
  return Math.min(seg(ax, ay, bx, by), seg(bx, by, cx, cy), seg(cx, cy, ax, ay));
}

/** Pixel local (i, j) du morceau → pixel de la tuile, selon la rotation (copie exacte). */
function destPixel(p: Placement, i: number, j: number): [number, number] {
  switch (p.rot) {
    case 0: return [p.x + i, p.y + j];
    case 1: return [p.x + p.h - 1 - j, p.y + i];
    case 2: return [p.x + p.w - 1 - i, p.y + p.h - 1 - j];
    default: return [p.x + j, p.y + p.w - 1 - i];
  }
}

function copyPiece(s: Source, atlas: Atlas, p: Placement, reach: number, img: Uint8Array, filled: Uint8Array, W: number, H: number) {
  const mask = new Uint8Array(p.w * p.h);
  const r2 = reach * reach;
  for (const t of p.tris) {
    const o = t * 6;
    const u = s.uvpx;
    const x0 = Math.max(0, Math.floor(Math.min(u[o], u[o + 2], u[o + 4]) - reach - p.ox));
    const x1 = Math.min(p.w - 1, Math.ceil(Math.max(u[o], u[o + 2], u[o + 4]) + reach - p.ox));
    const y0 = Math.max(0, Math.floor(Math.min(u[o + 1], u[o + 3], u[o + 5]) - reach - p.oy));
    const y1 = Math.min(p.h - 1, Math.ceil(Math.max(u[o + 1], u[o + 3], u[o + 5]) + reach - p.oy));
    for (let j = y0; j <= y1; j++) {
      for (let i = x0; i <= x1; i++) {
        if (mask[j * p.w + i]) continue;
        if (dist2(p.ox + i + 0.5, p.oy + j + 0.5, u, o) <= r2) mask[j * p.w + i] = 1;
      }
    }
  }
  for (let j = 0; j < p.h; j++) {
    const sy = p.oy + j;
    if (sy < 0 || sy >= atlas.height) continue;
    for (let i = 0; i < p.w; i++) {
      if (!mask[j * p.w + i]) continue;
      const sx = p.ox + i;
      if (sx < 0 || sx >= atlas.width) continue;
      const [dx, dy] = destPixel(p, i, j);
      if (dx < 0 || dy < 0 || dx >= W || dy >= H) continue;
      const si = (sy * atlas.width + sx) * 3;
      const di = dy * W + dx;
      img[di * 3] = atlas.data[si];
      img[di * 3 + 1] = atlas.data[si + 1];
      img[di * 3 + 2] = atlas.data[si + 2];
      filled[di] = 1;
    }
  }
}

/** Remplit chaque pixel vide avec la couleur du pixel rempli le plus proche (parcours en largeur). */
function bleed(img: Uint8Array, filled: Uint8Array, W: number, H: number) {
  const queue = new Int32Array(W * H);
  let head = 0;
  let tail = 0;
  for (let i = 0; i < W * H; i++) if (filled[i]) queue[tail++] = i;
  if (!tail) return;
  while (head < tail) {
    const i = queue[head++];
    const x = i % W;
    const y = (i - x) / W;
    const visit = (n: number) => {
      if (filled[n]) return;
      filled[n] = 1;
      img[n * 3] = img[i * 3];
      img[n * 3 + 1] = img[i * 3 + 1];
      img[n * 3 + 2] = img[i * 3 + 2];
      queue[tail++] = n;
    };
    if (x > 0) visit(i - 1);
    if (x < W - 1) visit(i + 1);
    if (y > 0) visit(i - W);
    if (y < H - 1) visit(i + W);
  }
}

/** Aperçu : texture à 1024 px de large, contours des îlots en surimpression. */
async function writePreview(s: Source, img: Uint8Array, W: number, H: number, placements: Placement[], file: string) {
  const pw = Math.min(1024, W);
  const ph = Math.round((H * pw) / W);
  const k = pw / W;
  const small = await sharp(Buffer.from(img.buffer, img.byteOffset, img.byteLength), { raw: { width: W, height: H, channels: 3 } }).resize(pw, ph).raw().toBuffer();
  const dot = (x: number, y: number) => {
    const xi = Math.round(x);
    const yi = Math.round(y);
    if (xi < 0 || yi < 0 || xi >= pw || yi >= ph) return;
    const i = (yi * pw + xi) * 3;
    small[i] = 255;
    small[i + 1] = 59;
    small[i + 2] = 107;
  };
  for (const p of placements) {
    const inPiece = new Set(p.tris);
    for (const t of p.tris) {
      for (let e = 0; e < 3; e++) {
        const n = s.adj[t * 3 + e];
        if (n >= 0 && inPiece.has(n)) continue; // arête intérieure
        const a = e;
        const b = (e + 1) % 3;
        const [x0, y0] = mapPoint(p, s.uvpx[t * 6 + a * 2], s.uvpx[t * 6 + a * 2 + 1]);
        const [x1, y1] = mapPoint(p, s.uvpx[t * 6 + b * 2], s.uvpx[t * 6 + b * 2 + 1]);
        const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) * k));
        for (let q = 0; q <= steps; q++) dot((x0 + ((x1 - x0) * q) / steps) * k, (y0 + ((y1 - y0) * q) / steps) * k);
      }
    }
  }
  await sharp(small, { raw: { width: pw, height: ph, channels: 3 } }).jpeg({ quality: 82 }).toFile(file);
}

async function writeGeometry(s: Source, placements: Placement[], W: number, H: number, compress: boolean, normals: Float32Array | null, file: string) {
  const positions: number[] = [];
  const norms: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const p of placements) {
    const prim = s.primitives[p.prim].prim;
    const idx = prim.getIndices()!.getArray()!;
    const pos = prim.getAttribute('POSITION')!.getArray()!;
    // Sommets soudés à l'intérieur d'un îlot (même sommet source → même sommet tuile).
    // Avec normales : un sommet par coin (normales propres à chaque coin), weld() ressoude.
    const map = new Map<number, number>();
    for (const t of p.tris) {
      const local = s.localOf[t];
      for (let j = 0; j < 3; j++) {
        const v = idx[local * 3 + j];
        const key = normals ? t * 3 + j : v;
        let n = map.get(key);
        if (n === undefined) {
          n = positions.length / 3;
          map.set(key, n);
          if (normals) norms.push(normals[t * 9 + j * 3], normals[t * 9 + j * 3 + 1], normals[t * 9 + j * 3 + 2]);
          for (let a = 0; a < 3; a++) {
            const c = pos[v * 3 + a];
            positions.push(c);
            if (c < min[a]) min[a] = c;
            if (c > max[a]) max[a] = c;
          }
          const [x, y] = mapPoint(p, s.uvpx[t * 6 + j * 2], s.uvpx[t * 6 + j * 2 + 1]);
          uvs.push(x / W, y / H);
        }
        indices.push(n);
      }
    }
  }
  const doc = new Document().setLogger(new Logger(Logger.Verbosity.SILENT));
  const buffer = doc.createBuffer();
  const prim = doc
    .createPrimitive()
    .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(positions)).setBuffer(buffer))
    .setAttribute('TEXCOORD_0', doc.createAccessor().setType('VEC2').setArray(new Float32Array(uvs)).setBuffer(buffer))
    .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(indices)).setBuffer(buffer));
  if (normals) prim.setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(new Float32Array(norms)).setBuffer(buffer));
  const mesh = doc.createMesh('tuile').addPrimitive(prim);
  doc.createScene().addChild(doc.createNode('tuile').setMesh(mesh));
  // Le scan source ne partage aucun sommet : on soude ceux qui ont même position et même UV.
  await doc.transform(weld());
  if (compress) {
    await MeshoptEncoder.ready;
    await doc.transform(meshopt({ encoder: MeshoptEncoder, level: 'medium', quantizePosition: 16, quantizeTexcoord: 16 }));
  }
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
  const glb = await io.writeBinary(doc);
  await writeFile(file, glb);
  const round = (v: number) => Math.round(v * 1e4) / 1e4;
  return { bytes: glb.byteLength, vertices: prim.getAttribute('POSITION')!.getCount(), bbox: { min: min.map(round), max: max.map(round) } };
}
