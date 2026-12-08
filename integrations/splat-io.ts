import { open } from 'node:fs/promises';
import { gunzipSync, zstdDecompressSync } from 'node:zlib';

/**
 * LECTURE / ÉCRITURE DE NUAGES DE SPLATS (back-office local, Node) : lit un .ply 3DGS binaire
 * ou un .spz (versions 1 à 4, comme le décodeur de Spark) et écrit un .ply 3DGS standard,
 * éventuellement restreint à une partie des splats (un calque), que build-lod sait convertir.
 *
 * Les valeurs sont gardées dans la convention du .ply 3DGS (celle de l'entraînement) :
 * échelle en log, opacité avant sigmoïde (logit), couleur en coefficient f_dc, rotation
 * (w, x, y, z), harmoniques f_rest rangées canal par canal.
 */

export interface SplatCloud {
  count: number;
  /** Degré des harmoniques sphériques (0 à 3). */
  shDegree: number;
  /** x, y, z par splat. */
  positions: Float32Array;
  /** log de l'échelle, 3 par splat. */
  scales: Float32Array;
  /** Quaternion w, x, y, z par splat. */
  rotations: Float32Array;
  /** Opacité avant sigmoïde (logit). */
  opacities: Float32Array;
  /** f_dc_0..2 par splat. */
  colors: Float32Array;
  /** f_rest_* par splat (shRestCount(shDegree) valeurs, rangées canal par canal). */
  sh: Float32Array;
}

export const SH_C0 = 0.28209479177387814;

/** Nombre de coefficients f_rest pour un degré (0, 9, 24, 45). */
export const shRestCount = (deg: number) => 3 * [0, 3, 8, 15][deg];

const shDegreeOf = (rest: number) => {
  const d = [0, 9, 24, 45].indexOf(rest);
  if (d < 0) throw new Error(`Nombre de coefficients f_rest inattendu : ${rest}`);
  return d;
};

export function emptyCloud(count: number, shDegree = 0): SplatCloud {
  return {
    count,
    shDegree,
    positions: new Float32Array(count * 3),
    scales: new Float32Array(count * 3),
    rotations: new Float32Array(count * 4),
    opacities: new Float32Array(count),
    colors: new Float32Array(count * 3),
    sh: new Float32Array(count * shRestCount(shDegree)),
  };
}

const logit = (p: number) => {
  const q = Math.min(Math.max(p, 1e-6), 1 - 1e-6);
  return Math.log(q / (1 - q));
};
export const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

/** Lit un nuage selon l'extension (.ply ou .spz). */
export async function readSplats(path: string): Promise<SplatCloud> {
  if (/\.spz$/i.test(path)) {
    const fh = await open(path, 'r');
    try {
      return decodeSpz(await fh.readFile());
    } finally {
      await fh.close();
    }
  }
  if (/\.ply$/i.test(path)) return readPly(path);
  throw new Error('Format non pris en charge (attendu : .ply ou .spz)');
}

/* ------------------------------------------------------------------ SPZ */

const SPZ_MAGIC = 0x5053474e; // « NGSP »

/** Décode un .spz complet (gzip pour les versions 1 à 3, NGSP + zstd pour la version 4). */
export function decodeSpz(file: Uint8Array): SplatCloud {
  const head = Buffer.from(file.buffer, file.byteOffset, file.byteLength);
  let data: Buffer;
  let version: number, count: number, shDegree: number, frac: number, flags: number;
  if (head.readUInt32LE(0) === SPZ_MAGIC) {
    // Version 4 : en-tête de 32 octets, table des flux (16 octets chacun), flux zstd à la suite.
    version = head.readUInt32LE(4);
    if (version !== 4) throw new Error(`Version SPZ non prise en charge : ${version}`);
    count = head.readUInt32LE(8);
    shDegree = head[12];
    frac = head[13];
    flags = head[14];
    const streams = head[15];
    const toc = head.readUInt32LE(16);
    let cursor = toc + streams * 16;
    const parts: Buffer[] = [];
    for (let i = 0; i < streams; i++) {
      const size = Number(head.readBigUInt64LE(toc + i * 16));
      parts.push(zstdDecompressSync(head.subarray(cursor, cursor + size)));
      cursor += size;
    }
    data = Buffer.concat(parts);
  } else if ((head.readUInt32LE(0) & 0xffffff) === 0x088b1f) {
    const raw = gunzipSync(head);
    if (raw.readUInt32LE(0) !== SPZ_MAGIC) throw new Error('Fichier .spz invalide (signature)');
    version = raw.readUInt32LE(4);
    if (version < 1 || version > 3) throw new Error(`Version SPZ non prise en charge : ${version}`);
    count = raw.readUInt32LE(8);
    shDegree = raw[12];
    frac = raw[13];
    flags = raw[14];
    data = raw.subarray(16);
  } else {
    throw new Error('Fichier .spz non reconnu');
  }
  if (shDegree > 3) throw new Error(`Degré d'harmoniques invalide : ${shDegree}`);

  const c = emptyCloud(count, shDegree);
  let o = 0;
  const need = (bytes: number) => {
    if (o + bytes > data.length) throw new Error('Fichier .spz tronqué');
  };

  // Positions : 24 bits à virgule fixe (versions ≥ 2) ou demi-flottants (version 1).
  if (version === 1) {
    need(count * 6);
    for (let i = 0; i < count * 3; i++, o += 2) c.positions[i] = halfToFloat(data.readUInt16LE(o));
  } else {
    need(count * 9);
    const scale = 1 / (1 << frac);
    for (let i = 0; i < count * 3; i++, o += 3) {
      let v = data[o] | (data[o + 1] << 8) | (data[o + 2] << 16);
      if (v & 0x800000) v |= ~0xffffff;
      c.positions[i] = v * scale;
    }
  }

  // Opacités (après sigmoïde sur un octet ; doublées pour l'extension LoD de Spark).
  need(count);
  const lod = (flags & 0x80) !== 0;
  for (let i = 0; i < count; i++, o++) c.opacities[i] = logit((data[o] / 255) * (lod ? 2 : 1));

  // Couleurs : f_dc = (octet/255 − 0,5) / 0,15.
  need(count * 3);
  for (let i = 0; i < count * 3; i++, o++) c.colors[i] = (data[o] / 255 - 0.5) / 0.15;

  // Échelles : log = octet/16 − 10.
  need(count * 3);
  for (let i = 0; i < count * 3; i++, o++) c.scales[i] = data[o] / 16 - 10;

  // Rotations.
  if (version >= 3) {
    // « Trois plus petites » sur 32 bits : 2 bits pour l'indice de la plus grande, 3 × (9 bits + signe).
    need(count * 4);
    const mask = (1 << 9) - 1;
    const q = [0, 0, 0, 0];
    for (let i = 0; i < count; i++, o += 4) {
      let comp = data.readUInt32LE(o);
      const largest = comp >>> 30;
      let sum = 0;
      for (let j = 3; j >= 0; j--) {
        if (j === largest) continue;
        const mag = comp & mask;
        const neg = (comp >>> 9) & 1;
        comp >>>= 10;
        let v = Math.SQRT1_2 * (mag / mask);
        if (neg) v = -v;
        q[j] = v;
        sum += v * v;
      }
      q[largest] = Math.sqrt(Math.max(0, 1 - sum));
      // q = (x, y, z, w) → (w, x, y, z)
      c.rotations.set([q[3], q[0], q[1], q[2]], i * 4);
    }
  } else {
    need(count * 3);
    for (let i = 0; i < count; i++, o += 3) {
      const x = data[o] / 127.5 - 1;
      const y = data[o + 1] / 127.5 - 1;
      const z = data[o + 2] / 127.5 - 1;
      const w = Math.sqrt(Math.max(0, 1 - (x * x + y * y + z * z)));
      c.rotations.set([w, x, y, z], i * 4);
    }
  }

  // Harmoniques : par splat, coefficient par coefficient avec R, V, B entrelacés → canal par canal.
  const rest = shRestCount(shDegree);
  if (rest) {
    need(count * rest);
    const per = rest / 3;
    for (let i = 0; i < count; i++, o += rest) {
      const base = i * rest;
      for (let k = 0; k < per; k++)
        for (let d = 0; d < 3; d++) c.sh[base + d * per + k] = (data[o + k * 3 + d] - 128) / 128;
    }
  }
  // L'extension LoD (nombre et début des enfants) n'est pas reprise : build-lod la recalcule.
  return c;
}

function halfToFloat(h: number) {
  const s = h & 0x8000 ? -1 : 1;
  const e = (h >> 10) & 0x1f;
  const f = h & 0x3ff;
  if (e === 0) return s * 2 ** -14 * (f / 1024);
  if (e === 31) return f ? NaN : s * Infinity;
  return s * 2 ** (e - 15) * (1 + f / 1024);
}

/* ------------------------------------------------------------------ PLY */

type PlyType = 'i8' | 'u8' | 'i16' | 'u16' | 'i32' | 'u32' | 'f32' | 'f64';
const PLY_TYPES: Record<string, PlyType> = {
  char: 'i8', int8: 'i8', uchar: 'u8', uint8: 'u8',
  short: 'i16', int16: 'i16', ushort: 'u16', uint16: 'u16',
  int: 'i32', int32: 'i32', uint: 'u32', uint32: 'u32',
  float: 'f32', float32: 'f32', double: 'f64', float64: 'f64',
};
const SIZE: Record<PlyType, number> = { i8: 1, u8: 1, i16: 2, u16: 2, i32: 4, u32: 4, f32: 4, f64: 8 };

interface PlyElement {
  name: string;
  count: number;
  props: { name: string; type: PlyType; offset: number }[];
  stride: number;
  list: boolean;
}

function parsePlyHeader(text: string) {
  const lines = text.split(/\r?\n/);
  if (lines[0].trim() !== 'ply') throw new Error('Fichier .ply invalide');
  const elements: PlyElement[] = [];
  let format = '';
  for (const line of lines.slice(1)) {
    const f = line.trim().split(/\s+/);
    if (f[0] === 'format') format = f[1];
    else if (f[0] === 'element') elements.push({ name: f[1], count: Number(f[2]), props: [], stride: 0, list: false });
    else if (f[0] === 'property') {
      const el = elements.at(-1);
      if (!el) throw new Error('Propriété .ply hors élément');
      if (f[1] === 'list') {
        el.list = true;
        continue;
      }
      const type = PLY_TYPES[f[1]];
      if (!type) throw new Error(`Type .ply inconnu : ${f[1]}`);
      el.props.push({ name: f[2], type, offset: el.stride });
      el.stride += SIZE[type];
    } else if (f[0] === 'end_header') break;
  }
  if (format !== 'binary_little_endian') throw new Error(`Format .ply non pris en charge : ${format || '?'} (binaire little-endian attendu)`);
  return elements;
}

function getter(view: DataView, type: PlyType): (at: number) => number {
  switch (type) {
    case 'i8': return (a) => view.getInt8(a);
    case 'u8': return (a) => view.getUint8(a);
    case 'i16': return (a) => view.getInt16(a, true);
    case 'u16': return (a) => view.getUint16(a, true);
    case 'i32': return (a) => view.getInt32(a, true);
    case 'u32': return (a) => view.getUint32(a, true);
    case 'f32': return (a) => view.getFloat32(a, true);
    case 'f64': return (a) => view.getFloat64(a, true);
  }
}

/** Lit un .ply 3DGS binaire, par blocs (fichiers de plusieurs Go acceptés). */
export async function readPly(path: string): Promise<SplatCloud> {
  const fh = await open(path, 'r');
  try {
    // En-tête : lu jusqu'à « end_header\n ».
    const probe = Buffer.alloc(64 * 1024);
    const { bytesRead } = await fh.read(probe, 0, probe.length, 0);
    const txt = probe.subarray(0, bytesRead).toString('latin1');
    const end = txt.indexOf('end_header');
    if (end < 0) throw new Error('En-tête .ply introuvable');
    const dataStart = txt.indexOf('\n', end) + 1;
    const elements = parsePlyHeader(txt.slice(0, dataStart));

    if (elements.some((e) => e.name === 'chunk'))
      throw new Error('.ply compressé (SuperSplat) non pris en charge : exporter un .ply 3DGS non compressé');
    let offset = dataStart;
    let vertex: PlyElement | undefined;
    for (const e of elements) {
      if (e.name === 'vertex') {
        vertex = e;
        break;
      }
      if (e.list) throw new Error(`Élément .ply « ${e.name} » à liste avant les sommets : non pris en charge`);
      offset += e.count * e.stride;
    }
    if (!vertex) throw new Error('Pas d’élément « vertex » dans le .ply');
    if (vertex.list) throw new Error('Sommets .ply à liste : non pris en charge');

    const byName = new Map(vertex.props.map((p) => [p.name, p]));
    const req = (n: string) => {
      const p = byName.get(n);
      if (!p) throw new Error(`Propriété .ply manquante : ${n} (ce n’est pas un nuage de splats 3DGS ?)`);
      return p;
    };
    let rest = 0;
    while (byName.has(`f_rest_${rest}`)) rest++;
    const shDegree = shDegreeOf(rest);
    const c = emptyCloud(vertex.count, shDegree);

    const fields: [ReturnType<typeof req>, Float32Array, number, number][] = [];
    // [propriété, tableau, largeur par splat, indice dans le splat]
    (['x', 'y', 'z'] as const).forEach((n, k) => fields.push([req(n), c.positions, 3, k]));
    [0, 1, 2].forEach((k) => fields.push([req(`scale_${k}`), c.scales, 3, k]));
    [0, 1, 2, 3].forEach((k) => fields.push([req(`rot_${k}`), c.rotations, 4, k]));
    fields.push([req('opacity'), c.opacities, 1, 0]);
    [0, 1, 2].forEach((k) => fields.push([req(`f_dc_${k}`), c.colors, 3, k]));
    for (let k = 0; k < rest; k++) fields.push([req(`f_rest_${k}`), c.sh, rest, k]);

    const stride = vertex.stride;
    const per = Math.max(1, Math.floor((16 * 1024 * 1024) / stride));
    const buf = Buffer.alloc(per * stride);
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const gets = fields.map(([p, arr, w, k]) => ({ get: getter(view, p.type), off: p.offset, arr, w, k }));
    for (let first = 0; first < vertex.count; first += per) {
      const n = Math.min(per, vertex.count - first);
      const want = n * stride;
      let got = 0;
      while (got < want) {
        const r = await fh.read(buf, got, want - got, offset + first * stride + got);
        if (!r.bytesRead) throw new Error('Fichier .ply tronqué');
        got += r.bytesRead;
      }
      for (const g of gets) {
        const { get, off, arr, w, k } = g;
        for (let i = 0; i < n; i++) arr[(first + i) * w + k] = get(i * stride + off);
      }
    }
    return c;
  } finally {
    await fh.close();
  }
}

/**
 * Écrit un .ply 3DGS (float32, binaire little-endian). `indices` restreint l'écriture à une partie
 * des splats (un calque) ; sans lui, tout le nuage est écrit. Renvoie le nombre de splats écrits.
 */
export async function writePly(path: string, c: SplatCloud, indices?: ArrayLike<number>): Promise<number> {
  const rest = shRestCount(c.shDegree);
  const n = indices ? indices.length : c.count;
  const names = [
    'x', 'y', 'z', 'nx', 'ny', 'nz',
    'f_dc_0', 'f_dc_1', 'f_dc_2',
    ...Array.from({ length: rest }, (_, k) => `f_rest_${k}`),
    'opacity', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3',
  ];
  const header =
    `ply\nformat binary_little_endian 1.0\nelement vertex ${n}\n` +
    names.map((p) => `property float ${p}\n`).join('') +
    'end_header\n';
  const floats = names.length;
  const per = Math.max(1, Math.floor((16 * 1024 * 1024) / (floats * 4)));
  const block = new Float32Array(per * floats);
  const fh = await open(path, 'w');
  try {
    await fh.write(Buffer.from(header, 'latin1'));
    for (let first = 0; first < n; first += per) {
      const m = Math.min(per, n - first);
      for (let j = 0; j < m; j++) {
        const i = indices ? indices[first + j] : first + j;
        let o = j * floats;
        block[o++] = c.positions[i * 3];
        block[o++] = c.positions[i * 3 + 1];
        block[o++] = c.positions[i * 3 + 2];
        block[o++] = 0;
        block[o++] = 0;
        block[o++] = 0;
        block[o++] = c.colors[i * 3];
        block[o++] = c.colors[i * 3 + 1];
        block[o++] = c.colors[i * 3 + 2];
        for (let k = 0; k < rest; k++) block[o++] = c.sh[i * rest + k];
        block[o++] = c.opacities[i];
        block[o++] = c.scales[i * 3];
        block[o++] = c.scales[i * 3 + 1];
        block[o++] = c.scales[i * 3 + 2];
        block[o++] = c.rotations[i * 4];
        block[o++] = c.rotations[i * 4 + 1];
        block[o++] = c.rotations[i * 4 + 2];
        block[o++] = c.rotations[i * 4 + 3];
      }
      await fh.write(new Uint8Array(block.buffer, 0, m * floats * 4));
    }
  } finally {
    await fh.close();
  }
  return n;
}

/** Couleur affichée (0..1) d'un splat, sans les harmoniques : 0,5 + SH_C0 × f_dc. */
export function baseColor(c: SplatCloud, i: number): [number, number, number] {
  return [0.5 + SH_C0 * c.colors[i * 3], 0.5 + SH_C0 * c.colors[i * 3 + 1], 0.5 + SH_C0 * c.colors[i * 3 + 2]];
}

/** Boîte englobante des positions. */
export function bounds(c: SplatCloud) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < c.count; i++)
    for (let k = 0; k < 3; k++) {
      const v = c.positions[i * 3 + k];
      if (v < min[k]) min[k] = v;
      if (v > max[k]) max[k] = v;
    }
  return { min, max };
}
