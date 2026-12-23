import { access, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * IMPORT DE NUAGES DE SPLATS (back-office local) : un fichier .ply / .spz / .splat / .ksplat /
 * .sog posé dans models/src/ (hors Git) est converti par l'outil `build-lod` de Spark en .rad
 * à niveaux de détail, découpé en morceaux (.radc) chargés selon la vue ; le résultat va dans
 * models/<nom>/ et l'objet « splat » est ajouté à scene.json (ou son fichier remplacé).
 */

import { SPLAT_EXT, SPLAT_PRESETS, type SplatImportOptions } from './splat-import-options';
import { writeSafe } from './dev-guard.ts';
import type { SplatCloud } from './splat-io.ts';
import { toWorld } from './splat-classify.ts';
export * from './splat-import-options';

export const slugify = (raw: string) =>
  raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\.(compressed\.)?(ply|spz|splat|ksplat|sog)$/i, '')
    .replace(/[^\w-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase()
    .slice(0, 50);

/** Arguments de build-lod pour une source et des options. */
export function buildLodArgs(file: string, o: SplatImportOptions): string[] {
  const p = SPLAT_PRESETS[o.preset] ?? SPLAT_PRESETS.mobile;
  const args = [o.method === 'quick' ? '--quick' : '--quality', `--max-sh=${p.maxSh}`, '--rad-chunked'];
  if (p.clusterSh && p.maxSh > 0) args.push('--cluster-sh');
  if (o.skipValidate) args.push('--skip-validate');
  args.push(file);
  return args;
}

/** Outil build-lod : variable PV_BUILD_LOD, sinon tools/build-lod(.exe) à la racine du dépôt. */
export async function findBuildLod(root: string): Promise<string | null> {
  const exe = process.platform === 'win32' ? 'build-lod.exe' : 'build-lod';
  for (const p of [process.env.PV_BUILD_LOD, join(root, 'tools', exe)]) {
    if (!p) continue;
    if (await access(p).then(() => true, () => false)) return p;
  }
  return null;
}

/** Sources disponibles (models/src/) et sorties existantes (dossiers models/<nom>/ avec un .rad). */
export async function listSplats(models: string) {
  const sources: { file: string; mb: number }[] = [];
  for (const f of await readdir(join(models, 'src')).catch(() => [] as string[])) {
    if (!SPLAT_EXT.test(f)) continue;
    const st = await stat(join(models, 'src', f));
    if (st.isFile()) sources.push({ file: `src/${f}`, mb: Math.round(st.size / 1e5) / 10 });
  }
  const outputs: { name: string; rad: string; chunks: number; mb: number; splats: number | null; date: number }[] = [];
  for (const d of await readdir(models).catch(() => [] as string[])) {
    if (d === 'src') continue;
    const dir = join(models, d);
    if (!(await stat(dir)).isDirectory()) continue;
    const files = await readdir(dir);
    const rad = files.find((f) => f.endsWith('-lod.rad'));
    if (!rad) continue;
    let bytes = 0;
    let chunks = 0;
    for (const f of files) {
      bytes += (await stat(join(dir, f))).size;
      if (f.endsWith('.radc')) chunks++;
    }
    outputs.push({ name: d, rad, chunks, mb: Math.round(bytes / 1e5) / 10, splats: await radCount(join(dir, rad)), date: (await stat(join(dir, rad))).mtimeMs });
  }
  return { sources, outputs };
}

/** Nombre de splats d'un .rad (en-tête JSON après la signature « RAD0 »). */
async function radCount(file: string): Promise<number | null> {
  try {
    const head = (await readFile(file)).subarray(0, 4096).toString('latin1');
    const m = /"count"\s*:\s*(\d+)/.exec(head);
    return m ? Number(m[1]) : null;
  } catch {
    return null;
  }
}

/**
 * Après build-lod : `<base>-lod.rad` et ses `<base>-lod-N.radc` (écrits à côté de la source)
 * déplacés dans models/<name>/, dont l'ancien contenu est retiré (pas de morceaux périmés).
 */
export async function moveOutputs(models: string, sourceFile: string, name: string) {
  const srcDir = join(models, 'src');
  const base = sourceFile.replace(/^src\//, '').replace(/\.(compressed\.)?(ply|spz|splat|ksplat|sog)$/i, '');
  const prefix = `${base}-lod`;
  const made = (await readdir(srcDir)).filter((f) => f === `${prefix}.rad` || (f.startsWith(`${prefix}-`) && f.endsWith('.radc')));
  if (!made.includes(`${prefix}.rad`)) throw new Error('build-lod n’a pas produit de fichier .rad');
  const dest = join(models, name);
  await rm(dest, { recursive: true, force: true });
  await mkdir(dest, { recursive: true });
  for (const f of made) await rename(join(srcDir, f), join(dest, f));
  return { rad: `${prefix}.rad`, chunks: made.length - 1 };
}

export interface Placement {
  position?: number[];
  rotation?: number[];
  scale?: number[];
}

/** Quaternion (w, x, y, z) d'une rotation en degrés, ordre XYZ comme three.js. */
export function eulerQuat(rot: number[] = [0, 0, 0]): [number, number, number, number] {
  const [x, y, z] = rot.map((d) => (d * Math.PI) / 360);
  const c1 = Math.cos(x), c2 = Math.cos(y), c3 = Math.cos(z);
  const s1 = Math.sin(x), s2 = Math.sin(y), s3 = Math.sin(z);
  return [
    c1 * c2 * c3 - s1 * s2 * s3,
    s1 * c2 * c3 + c1 * s2 * s3,
    c1 * s2 * c3 - s1 * c2 * s3,
    c1 * c2 * s3 + s1 * s2 * c3,
  ];
}

/** Échelle unique d'un placement ; une échelle différente selon les axes ou négative est refusée. */
export function uniformScale(t?: Placement): number {
  const [sx, sy, sz] = t?.scale ?? [1, 1, 1];
  if (!(sx > 0) || Math.abs(sy - sx) > 1e-6 * sx || Math.abs(sz - sx) > 1e-6 * sx)
    throw new Error('Placement non intégrable : l’échelle doit être la même sur les trois axes et positive');
  return sx;
}

/** Placement sans effet (rien à intégrer). */
export const isIdentity = (t?: Placement) =>
  !t || ((t.position ?? [0, 0, 0]).every((v) => v === 0) && (t.rotation ?? [0, 0, 0]).every((v) => v % 360 === 0) && (t.scale ?? [1, 1, 1]).every((v) => v === 1));

/**
 * Intègre le placement d'un objet aux splats (sur place) : positions dans le repère de la scène,
 * rotation composée avec celle de chaque splat, échelle ajoutée au log des tailles. Les
 * harmoniques sphériques ne sont pas tournées : refusé si le nuage en a et que la rotation compte.
 */
export function bakePlacement(c: SplatCloud, t: Placement) {
  const s = uniformScale(t);
  const rotated = (t.rotation ?? [0, 0, 0]).some((v) => v % 360 !== 0);
  if (rotated && c.shDegree > 0) throw new Error('Nuage avec couleurs selon l’angle : la rotation ne peut pas leur être appliquée (choisissez un nuage sans, ou un placement sans rotation)');
  c.positions.set(toWorld(c.positions, t));
  const [qw, qx, qy, qz] = eulerQuat(t.rotation);
  const r = c.rotations;
  for (let i = 0; i < c.count; i++) {
    const o = i * 4;
    let w = r[o], x = r[o + 1], y = r[o + 2], z = r[o + 3];
    const n = Math.hypot(w, x, y, z) || 1;
    w /= n; x /= n; y /= n; z /= n;
    // q' = q_objet · q_splat
    r[o] = qw * w - qx * x - qy * y - qz * z;
    r[o + 1] = qw * x + qx * w + qy * z - qz * y;
    r[o + 2] = qw * y - qx * z + qy * w + qz * x;
    r[o + 3] = qw * z + qx * y - qy * x + qz * w;
  }
  if (s !== 1) {
    const ls = Math.log(s);
    for (let i = 0; i < c.scales.length; i++) c.scales[i] += ls;
  }
}

/**
 * Ajoute l'objet splat à scene.json (ou remplace le fichier d'un objet existant). Avec `placed`
 * (placement intégré aux splats) : l'objet remplacé revient à zéro et ses points de recalage,
 * exprimés dans son repère, sont recalculés pour garder leur position dans la scène.
 */
export async function addToScene(sceneFile: string, file: string, idBase: string, o: SplatImportOptions, placed?: Placement) {
  const text = await readFile(sceneFile, 'utf8');
  const scene = JSON.parse(text) as { objects?: Record<string, unknown>[]; materials?: Record<string, unknown> };
  scene.objects ??= [];
  scene.materials ??= {};
  let id = o.replace ?? '';
  const target = id ? scene.objects.find((x) => x.id === id && x.type === 'splat') : undefined;
  if (target) {
    target.file = file;
    if (placed) {
      target.transform = { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] };
      const pairs = (target.align as { pairs?: { source?: number[] }[] } | undefined)?.pairs ?? [];
      for (const p of pairs) {
        if (!p.source) continue;
        const w = toWorld(new Float32Array(p.source), placed);
        p.source = [...w].map((v) => Math.round(v * 1e4) / 1e4);
      }
    }
  } else {
    const taken = new Set(scene.objects.map((x) => String(x.id)));
    id = idBase;
    for (let i = 2; taken.has(id); i++) id = `${idBase}-${i}`;
    // Matériau requis par le modèle de scène (sans effet sur les splats).
    let material = Object.keys(scene.materials)[0];
    if (!material) {
      material = 'standard';
      scene.materials[material] = { unlit: true, mist: true };
    }
    scene.objects.push({ id, name: o.objectName?.trim() || idBase, type: 'splat', material, file });
  }
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  await writeSafe(sceneFile, JSON.stringify(scene, null, 2).replace(/\n/g, eol) + eol);
  return { id, file };
}
