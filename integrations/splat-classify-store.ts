import { access, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { readSplats, type SplatCloud } from './splat-io.ts';
import { classifySplats, cleanParams, type ClassifyParams, type Cloth } from './splat-classify.ts';

/**
 * Côté serveur du tri automatique (back-office local) : source d'origine d'un objet splat,
 * nuage gardé en mémoire entre deux calculs, résultat enregistré hors Git dans
 * models/src/classes/<objet>.bin (une classe par splat de la source) et .json (réglages, comptes),
 * aperçu binaire pour la vue.
 */

const READABLE = /\.(ply|spz)$/i;

/**
 * Fichier lisible pour un objet : le .ply / .spz chargé tel quel, sinon (pour un .rad issu de
 * l'import) la source models/src/<dossier>.(ply|spz).
 */
export async function resolveSource(models: string, slug: string, file: string): Promise<string> {
  const prefix = `/projects/${slug}/models/`;
  if (!file.startsWith(prefix) || file.includes('..')) throw new Error('Fichier hors du dossier models du projet');
  const rel = file.slice(prefix.length);
  if (READABLE.test(rel)) {
    const p = join(models, rel);
    await access(p).catch(() => {
      throw new Error(`Fichier introuvable : ${rel}`);
    });
    return p;
  }
  if (/\.rad$/i.test(rel)) {
    // Source probable : nom du dossier (import) ou du fichier .rad sans « -lod ».
    const dir = dirname(rel);
    const names = [...new Set([dir === '.' ? '' : basename(dir), basename(rel).replace(/(-lod)?\.rad$/i, '')].filter(Boolean).map((n) => n.toLowerCase()))];
    const srcs = await readdir(join(models, 'src')).catch(() => [] as string[]);
    const stem = (f: string) => f.replace(/\.[^.]+$/, '').toLowerCase();
    const hit = srcs.find((f) => READABLE.test(f) && names.includes(stem(f)));
    if (hit) return join(models, 'src', hit);
    const other = srcs.find((f) => names.includes(stem(f)));
    throw new Error(
      other
        ? `Source models/src/${other} : seuls les .ply et .spz sont lus pour le tri`
        : `Source d’origine introuvable : poser le nuage complet dans models/src/ sous le nom ${names.map((n) => `${n}.ply`).join(' ou ')} (ou .spz)`,
    );
  }
  throw new Error('Seuls les nuages .ply, .spz ou .rad (avec leur source) peuvent être triés');
}

const store = globalThis as unknown as { __pvSplatCloud?: { path: string; mtime: number; cloud: SplatCloud } };

/** Nuage lu (gardé en mémoire tant que le fichier ne change pas). */
export async function loadCloud(path: string): Promise<SplatCloud> {
  const mtime = (await stat(path)).mtimeMs;
  const c = store.__pvSplatCloud;
  if (c && c.path === path && c.mtime === mtime) return c.cloud;
  store.__pvSplatCloud = undefined; // libère l'ancien avant de lire le nouveau
  const cloud = await readSplats(path);
  store.__pvSplatCloud = { path, mtime, cloud };
  return cloud;
}

export interface ClassifyMeta {
  source: string;
  count: number;
  params: ClassifyParams;
  transform?: { position?: number[]; rotation?: number[]; scale?: number[] };
  counts: number[];
  cloth: Omit<Cloth, 'heights'>;
  iterations: number;
  ms: number;
  date: number;
}

const safeId = (id: string) => {
  if (!/^[\w-]{1,80}$/.test(id)) throw new Error('Identifiant d’objet invalide');
  return id;
};
const paths = (models: string, id: string) => {
  const dir = join(models, 'src', 'classes');
  return { dir, bin: join(dir, `${safeId(id)}.bin`), json: join(dir, `${id}.json`), cloth: join(dir, `${id}.cloth.bin`) };
};

export async function runClassify(
  models: string,
  slug: string,
  id: string,
  file: string,
  transform: ClassifyMeta['transform'],
  raw: Partial<ClassifyParams>,
) {
  const source = await resolveSource(models, slug, file);
  const cloud = await loadCloud(source);
  const params = cleanParams(raw);
  const res = classifySplats(cloud, transform, params);
  const p = paths(models, id);
  await mkdir(p.dir, { recursive: true });
  const { heights, ...cloth } = res.cloth;
  const meta: ClassifyMeta = {
    source: source.slice(models.length + 1).replace(/\\/g, '/'),
    count: cloud.count,
    params,
    transform,
    counts: res.counts,
    cloth,
    iterations: res.iterations,
    ms: res.ms,
    date: Date.now(),
  };
  await writeFile(p.bin, res.labels);
  await writeFile(p.cloth, new Uint8Array(heights.buffer, heights.byteOffset, heights.byteLength));
  await writeFile(p.json, JSON.stringify(meta, null, 2));
  return meta;
}

export async function readMeta(models: string, id: string): Promise<ClassifyMeta | null> {
  try {
    return JSON.parse(await readFile(paths(models, id).json, 'utf8')) as ClassifyMeta;
  } catch {
    return null;
  }
}

/**
 * Aperçu binaire : [u32 longueur JSON][JSON][remplissage à 4][f32 positions (repère du fichier) × 3m]
 * [f32 hauteurs du terrain nx × nz][u8 classes × m]. Au plus `max` splats, pris à pas régulier.
 */
export async function previewBuffer(models: string, slug: string, id: string, file: string, max = 800_000): Promise<Buffer> {
  const meta = await readMeta(models, id);
  if (!meta) throw new Error('Pas encore de tri pour cet objet');
  const p = paths(models, id);
  const labels = new Uint8Array(await readFile(p.bin));
  const heights = new Float32Array(new Uint8Array(await readFile(p.cloth)).buffer);
  const cloud = await loadCloud(await resolveSource(models, slug, file));
  if (cloud.count !== labels.length) throw new Error('La source a changé depuis le tri : relancer le calcul');
  const step = Math.max(1, cloud.count / max);
  const m = Math.floor(cloud.count / step);
  const pos = new Float32Array(m * 3);
  const cls = new Uint8Array(m);
  for (let j = 0; j < m; j++) {
    const i = Math.floor(j * step);
    pos[j * 3] = cloud.positions[i * 3];
    pos[j * 3 + 1] = cloud.positions[i * 3 + 1];
    pos[j * 3 + 2] = cloud.positions[i * 3 + 2];
    cls[j] = labels[i];
  }
  const head = Buffer.from(JSON.stringify({ count: m, of: cloud.count, cloth: meta.cloth }), 'utf8');
  const pad = (4 - ((4 + head.length) % 4)) % 4;
  const len = Buffer.alloc(4);
  len.writeUInt32LE(head.length + pad);
  return Buffer.concat([
    len,
    head,
    Buffer.alloc(pad, 0x20),
    Buffer.from(pos.buffer),
    Buffer.from(heights.buffer, heights.byteOffset, heights.byteLength),
    Buffer.from(cls.buffer),
  ]);
}
