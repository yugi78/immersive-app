import { access, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * IMPORT DE NUAGES DE SPLATS (back-office local) : un fichier .ply / .spz / .splat / .ksplat /
 * .sog posé dans models/src/ (hors Git) est converti par l'outil `build-lod` de Spark en .rad
 * à niveaux de détail, découpé en morceaux (.radc) chargés selon la vue ; le résultat va dans
 * models/<nom>/ et l'objet « splat » est ajouté à scene.json (ou son fichier remplacé).
 */

import { SPLAT_EXT, SPLAT_PRESETS, type SplatImportOptions } from './splat-import-options';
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

/** Ajoute l'objet splat à scene.json (ou remplace le fichier d'un objet existant). */
export async function addToScene(sceneFile: string, slug: string, name: string, rad: string, o: SplatImportOptions) {
  const text = await readFile(sceneFile, 'utf8');
  const scene = JSON.parse(text) as { objects?: Record<string, unknown>[]; materials?: Record<string, unknown> };
  scene.objects ??= [];
  scene.materials ??= {};
  const file = `/projects/${slug}/models/${name}/${rad}`;
  let id = o.replace ?? '';
  const target = id ? scene.objects.find((x) => x.id === id && x.type === 'splat') : undefined;
  if (target) target.file = file;
  else {
    const taken = new Set(scene.objects.map((x) => String(x.id)));
    id = name;
    for (let i = 2; taken.has(id); i++) id = `${name}-${i}`;
    // Matériau requis par le modèle de scène (sans effet sur les splats).
    let material = Object.keys(scene.materials)[0];
    if (!material) {
      material = 'standard';
      scene.materials[material] = { unlit: true, mist: true };
    }
    scene.objects.push({ id, name: o.objectName?.trim() || name, type: 'splat', material, file });
  }
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  await writeFile(sceneFile, JSON.stringify(scene, null, 2).replace(/\n/g, eol) + eol, 'utf8');
  return { id, file };
}
