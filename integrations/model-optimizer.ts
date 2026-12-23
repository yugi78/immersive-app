/**
 * Optimisation d'un modèle GLB pour le web (serveur de dev uniquement : import depuis le
 * back-office local). Tout passe par des paquets npm, aucun outil à installer :
 *
 *   géométrie : normales calculées pour l'éclairage (arêtes vives ou lissées), gardées
 *               ou retirées ; attributs inutiles retirés (TANGENT, COLOR_n, UV non lues
 *               par une texture), nœuds et données en double
 *               supprimés, sommets identiques fusionnés, quantification + compression
 *               meshopt (EXT_meshopt_compression), au choix.
 *   textures  : gardées telles quelles, ou JPEG / WebP (sharp), ou KTX2 ETC1S / UASTC
 *               (KHR_texture_basisu). KTX2 : KTX-Software (`ktx`) s'il est installé (rapide),
 *               sinon l'encodeur WebAssembly embarqué (ktx2-encoder, plus lent).
 *               Option : taille maximale (côté le plus long) avant compression.
 */
import { NodeIO, type Document, type Texture } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTTextureWebP, KHRTextureBasisu } from '@gltf-transform/extensions';
import { dedup, meshopt, prune, unweld, weld } from '@gltf-transform/functions';
import { MeshoptEncoder } from 'meshoptimizer';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { cornerNormals, DEFAULT_NORMAL_ANGLE, type NormalMode } from './normals.ts';

const run = promisify(execFile);

export type TextureMode = 'keep' | 'jpeg' | 'webp' | 'etc1s' | 'uastc';
export interface OptimizeOptions {
  /** Compression meshopt de la géométrie (quantification comprise). */
  meshopt: boolean;
  /** Bits de quantification des positions (meshopt) : 14 (plus léger) à 16 (plus précis). */
  quantizePosition: number;
  /** Retire TANGENT, COLOR_n et les UV non lues par une texture. */
  stripUnused: boolean;
  /** Normales (éclairage) : calculées (arêtes vives ou lissées), celles du fichier, ou aucune. */
  normals: NormalMode;
  /** Mode « angle » : seuil (degrés) au-delà duquel une arête reste vive. */
  normalAngle: number;
  textures: TextureMode;
  /**
   * Qualité, selon le mode : JPEG / WebP 1–100 (WebP 100 : sans perte) ; ETC1S 1–255 ;
   * UASTC 0–3 (niveau de qualité ; RDO activé en dessous de 3 pour alléger).
   */
  quality: number;
  /** ETC1S : effort de compression 0–6 (plus haut : plus lent, un peu plus léger). */
  effort: number;
  /** Côté le plus long des textures (px) ; 0 : taille d'origine. */
  maxTextureSize: number;
  /** KTX2 : 'auto' (KTX-Software s'il est installé, sinon WebAssembly) ou forcer l'un des deux. */
  encoder: 'auto' | 'ktx' | 'wasm';
}
export const DEFAULT_OPTIONS: OptimizeOptions = {
  meshopt: true,
  quantizePosition: 16,
  stripUnused: true,
  normals: 'angle',
  normalAngle: DEFAULT_NORMAL_ANGLE,
  textures: 'webp',
  quality: 90,
  effort: 5,
  maxTextureSize: 4096,
  encoder: 'auto',
};

export interface TextureReport {
  name: string;
  size: string;
  before: number;
  after: number;
}
export interface OptimizeReport {
  before: number;
  after: number;
  textures: TextureReport[];
  /** Encodeur KTX2 utilisé (si KTX2). */
  encoder?: 'ktx' | 'wasm';
  seconds: number;
}

/** KTX-Software installé ? (`ktx` dans le PATH, ou KTX_BIN, ou dossier d'installation Windows). */
export async function findKtx(): Promise<string | null> {
  const candidates = [process.env.KTX_BIN ? join(process.env.KTX_BIN, 'ktx') : '', 'ktx', 'C:\\Program Files\\KTX-Software\\bin\\ktx.exe'].filter(Boolean);
  for (const c of candidates) {
    try {
      await run(c, ['--version']);
      return c;
    } catch {
      // essai suivant
    }
  }
  return null;
}

export async function optimizeGlb(input: Uint8Array, options: Partial<OptimizeOptions> = {}, log: (m: string) => void = () => {}): Promise<{ glb: Uint8Array; report: OptimizeReport }> {
  const o = { ...DEFAULT_OPTIONS, ...options };
  const t0 = performance.now();
  await MeshoptEncoder.ready;
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
  const doc = await io.readBinary(input);
  const root = doc.getRoot();

  if (o.stripUnused) stripAttributes(doc, o.normals === 'strip');
  else if (o.normals === 'strip') stripNormals(doc);
  if (o.normals === 'smooth' || o.normals === 'angle') {
    // Triangles à plat, normales par coin, puis weld() ressoude les sommets identiques
    // (une arête vive garde deux sommets : mêmes positions, normales différentes).
    await doc.transform(unweld());
    computeNormals(doc, o.normals, o.normalAngle);
    log(`normales calculées (${o.normals === 'angle' ? `arêtes vives au-delà de ${o.normalAngle}°` : 'lissées'})`);
  }
  const steps = [prune(), dedup(), weld()];
  if (o.meshopt) steps.push(meshopt({ encoder: MeshoptEncoder, level: 'medium', quantizePosition: o.quantizePosition, quantizeTexcoord: 16 }));
  await doc.transform(...steps);

  const textures = root.listTextures();
  const report: OptimizeReport = { before: input.byteLength, after: 0, textures: [], seconds: 0 };
  const needsAlpha = root.listMaterials().some((m) => m.getAlphaMode() !== 'OPAQUE');
  if (textures.length && o.textures !== 'keep') {
    if (o.textures === 'jpeg' && needsAlpha) throw new Error('JPEG impossible : un matériau utilise la transparence (choisissez WebP ou KTX2)');
    const ktxBin = o.textures === 'etc1s' || o.textures === 'uastc' ? (o.encoder === 'wasm' ? null : await findKtx()) : null;
    if ((o.textures === 'etc1s' || o.textures === 'uastc') && o.encoder === 'ktx' && !ktxBin) throw new Error('KTX-Software introuvable : choisissez l’encodeur intégré');
    if (o.textures === 'etc1s' || o.textures === 'uastc') report.encoder = ktxBin ? 'ktx' : 'wasm';
    const tmp = await mkdtemp(join(tmpdir(), 'pv-model-'));
    try {
      for (const [i, tex] of textures.entries()) {
        const before = tex.getImage()?.byteLength ?? 0;
        const src = await resized(tex, o.maxTextureSize);
        const size = (await sharp(src).metadata()) as { width?: number; height?: number };
        const label = `${size.width}×${size.height}`;
        let out: Uint8Array;
        let mime: string;
        let ext: string;
        if (o.textures === 'jpeg') {
          out = await sharp(src).jpeg({ quality: clamp(o.quality, 1, 100), mozjpeg: true, chromaSubsampling: '4:4:4' }).toBuffer();
          [mime, ext] = ['image/jpeg', 'jpg'];
        } else if (o.textures === 'webp') {
          const q = clamp(o.quality, 1, 100);
          out = await sharp(src).webp(q >= 100 ? { lossless: true, effort: 6 } : { quality: q, effort: 6 }).toBuffer();
          [mime, ext] = ['image/webp', 'webp'];
        } else {
          out = ktxBin ? await encodeWithKtx(ktxBin, src, o, needsAlpha, join(tmp, `t${i}`)) : await encodeWithWasm(src, o);
          [mime, ext] = ['image/ktx2', 'ktx2'];
        }
        tex.setImage(out).setMimeType(mime).setURI((tex.getURI() || `texture-${i}.png`).replace(/\.\w+$/, `.${ext}`));
        report.textures.push({ name: tex.getName() || `texture ${i + 1}`, size: label, before, after: out.byteLength });
        log(`texture « ${tex.getName() || i + 1} » ${label} : ${mo(before)} → ${mo(out.byteLength)} Mo`);
      }
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
    if (o.textures === 'webp') doc.createExtension(EXTTextureWebP).setRequired(true);
    if (o.textures === 'etc1s' || o.textures === 'uastc') doc.createExtension(KHRTextureBasisu).setRequired(true);
  } else {
    for (const [i, tex] of textures.entries()) {
      const b = tex.getImage()?.byteLength ?? 0;
      report.textures.push({ name: tex.getName() || `texture ${i + 1}`, size: (tex.getSize() ?? []).join('×'), before: b, after: b });
    }
  }

  const glb = await io.writeBinary(doc);
  report.after = glb.byteLength;
  report.seconds = Math.round((performance.now() - t0) / 100) / 10;
  return { glb, report };
}

const clamp = (v: number, a: number, b: number) => Math.min(Math.max(Math.round(v), a), b);
const mo = (n: number) => (n / 1e6).toFixed(2);

/** Tangentes, couleurs de sommet et UV non lues sont inutiles au viewer ; normales selon `normals`. */
function stripAttributes(doc: Document, normals: boolean) {
  const root = doc.getRoot();
  const usedUv = new Set<number>();
  for (const mat of root.listMaterials()) {
    for (const info of [mat.getBaseColorTextureInfo(), mat.getEmissiveTextureInfo(), mat.getOcclusionTextureInfo()]) {
      if (info) usedUv.add(info.getTexCoord());
    }
  }
  for (const mesh of root.listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      for (const s of prim.listSemantics()) {
        const uv = /^TEXCOORD_(\d+)$/.exec(s);
        if ((normals && s === 'NORMAL') || s === 'TANGENT' || s.startsWith('COLOR_') || (uv && !usedUv.has(Number(uv[1])))) prim.setAttribute(s, null);
      }
    }
  }
}

function stripNormals(doc: Document) {
  for (const mesh of doc.getRoot().listMeshes()) for (const prim of mesh.listPrimitives()) prim.setAttribute('NORMAL', null);
}

/** Normales calculées sur chaque primitive triangulée (après unweld : sommets non partagés). */
function computeNormals(doc: Document, mode: 'smooth' | 'angle', angle: number) {
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      // Triangles seulement (mode 4) ; points et lignes n'ont pas de normales.
      if (prim.getMode() !== 4) continue;
      const position = prim.getAttribute('POSITION');
      if (!position) continue;
      const normals = cornerNormals(position.getCount(), (c, out) => position.getElement(c, out), mode, angle);
      const accessor = doc.createAccessor().setType('VEC3').setArray(normals).setBuffer(position.getBuffer());
      prim.setAttribute('NORMAL', accessor);
    }
  }
}

/** Image de la texture, réduite si elle dépasse `max` px (côté le plus long), en PNG/JPEG d'origine sinon. */
async function resized(tex: Texture, max: number): Promise<Buffer> {
  const img = Buffer.from(tex.getImage() ?? new Uint8Array());
  if (!max) return img;
  const meta = await sharp(img).metadata();
  if (Math.max(meta.width ?? 0, meta.height ?? 0) <= max) return img;
  return sharp(img).resize({ width: max, height: max, fit: 'inside' }).png().toBuffer();
}

async function encodeWithKtx(bin: string, src: Buffer, o: OptimizeOptions, alpha: boolean, base: string): Promise<Uint8Array> {
  // Entrée PNG (ktx lit PNG/JPEG ; le PNG évite une recompression).
  const input = `${base}.png`;
  const output = `${base}.ktx2`;
  await writeFile(input, await sharp(src).png().toBuffer());
  const format = alpha ? 'R8G8B8A8_SRGB' : 'R8G8B8_SRGB';
  const args =
    o.textures === 'etc1s'
      ? ['create', '--format', format, '--encode', 'basis-lz', '--qlevel', String(clamp(o.quality, 1, 255)), '--clevel', String(clamp(o.effort, 0, 6)), '--generate-mipmap', input, output]
      : ['create', '--format', format, '--encode', 'uastc', '--uastc-quality', String(clamp(o.quality, 0, 4)), ...(o.quality < 3 ? ['--uastc-rdo'] : []), '--zstd', '18', '--generate-mipmap', input, output];
  await run(bin, args, { maxBuffer: 64 * 1024 * 1024 });
  return new Uint8Array(await readFile(output));
}

async function encodeWithWasm(src: Buffer, o: OptimizeOptions): Promise<Uint8Array> {
  const { encodeToKTX2 } = await import('ktx2-encoder');
  const imageDecoder = async (buf: Uint8Array) => {
    const { data, info } = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    return { width: info.width, height: info.height, data: new Uint8Array(data.buffer, data.byteOffset, data.length) };
  };
  const common = { imageDecoder, isKTX2File: true, generateMipmap: true, isPerceptual: true, isSetKTX2SRGBTransferFunc: true };
  return o.textures === 'etc1s'
    ? encodeToKTX2(new Uint8Array(src), { ...common, isUASTC: false, qualityLevel: clamp(o.quality, 1, 255), compressionLevel: clamp(o.effort, 0, 6) })
    : encodeToKTX2(new Uint8Array(src), { ...common, isUASTC: true, uastcLDRQualityLevel: clamp(o.quality, 0, 3), enableRDO: o.quality < 3, rdoQualityLevel: 1, needSupercompression: true });
}

/**
 * Encode une image (PNG/JPEG en entrée) dans le format demandé, hors GLB (tuiles du scan).
 * `ktxBin` : résultat de findKtx() (null : encodeur WebAssembly). Renvoie l'extension.
 */
export async function encodeImage(src: Buffer, o: Pick<OptimizeOptions, 'textures' | 'quality' | 'effort'>, ktxBin: string | null, tmpBase: string): Promise<{ data: Uint8Array; ext: string }> {
  const opts = { ...DEFAULT_OPTIONS, ...o };
  if (o.textures === 'jpeg') return { data: await sharp(src).jpeg({ quality: clamp(o.quality, 1, 100), mozjpeg: true, chromaSubsampling: '4:4:4' }).toBuffer(), ext: 'jpg' };
  if (o.textures === 'webp') {
    const q = clamp(o.quality, 1, 100);
    return { data: await sharp(src).webp(q >= 100 ? { lossless: true, effort: 6 } : { quality: q, effort: 6 }).toBuffer(), ext: 'webp' };
  }
  if (o.textures === 'etc1s' || o.textures === 'uastc') {
    const data = ktxBin ? await encodeWithKtx(ktxBin, src, opts, false, tmpBase) : await encodeWithWasm(src, opts);
    return { data, ext: 'ktx2' };
  }
  return { data: await sharp(src).png().toBuffer(), ext: 'png' };
}
