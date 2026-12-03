/**
 * Tuilage du scan, lancé en processus séparé par le back-office local (toute la puissance
 * de la machine, le serveur de dev reste réactif) ou à la main :
 *
 *   node integrations/scan-tiler/run.ts <dossier models du projet> '<options JSON>'
 *
 * Chaque ligne de la sortie standard est un événement JSON (voir TilerEvent).
 * Le dossier de sortie est vidé puis rempli : tXX.glb, tXX_<niveau>.<ext>, manifest.json,
 * _apercu/ (aperçus des UV, jamais publiés).
 */
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { Worker } from 'node:worker_threads';
import sharp from 'sharp';
import { findKtx } from '../model-optimizer.ts';
import { DEFAULT_TILER, type TilerEvent, type TilerOptions, type TilerSummary } from './options.ts';
import { kdSplit, readSource } from './source.ts';
import type { TileResult } from './tile.ts';

const emit = (e: TilerEvent) => process.stdout.write(JSON.stringify(e) + '\n');

/** Nom de dossier de sortie sûr (il sera vidé). */
export const SAFE_OUTPUT = /^[a-z0-9][a-z0-9_-]{1,40}$/;
const PROTECTED = new Set(['opt', 'src', 'scan_lod', 'scan_lod_opt']);

async function main() {
  const [modelsDir, json] = process.argv.slice(2);
  if (!modelsDir || !json) throw new Error('Usage : node integrations/scan-tiler/run.ts <dossier models> <options JSON>');
  const o: TilerOptions = { ...DEFAULT_TILER, ...JSON.parse(json) };
  if (!SAFE_OUTPUT.test(o.output) || PROTECTED.has(o.output)) throw new Error(`Dossier de sortie refusé : « ${o.output} »`);
  if (!o.levels.length || o.levels.some((l) => l > o.width || o.width % l)) throw new Error('Chaque niveau doit diviser la largeur des tuiles');
  const file = resolve(modelsDir, o.source);
  // Source : un GLB du dossier models/ du projet (ou de models/src/), rien au-dehors.
  if (!file.startsWith(resolve(modelsDir) + sep) || !/\.glb$/i.test(file)) throw new Error(`Source refusée : « ${o.source} »`);
  const outDir = resolve(modelsDir, o.output);
  const previewDir = join(outDir, '_apercu');
  const t0 = performance.now();

  // Dossier de sortie : vidé seulement s'il contient un tuilage précédent (ou rien).
  try {
    const entries = await readdir(outDir);
    if (entries.length && !entries.includes('manifest.json') && !entries.includes('_apercu')) throw new Error(`« ${o.output} » contient d'autres fichiers : choisissez un autre dossier`);
    await rm(outDir, { recursive: true, force: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  await mkdir(previewDir, { recursive: true });

  emit({ type: 'step', label: 'Lecture du scan' });
  const s = await readSource(file, o.downscale);
  const tiles = kdSplit(s, o.tiles, o.margin);
  emit({ type: 'log', message: `${s.n} triangles, ${s.islandCount} îlots UV, ${s.primitives.length} atlas de ${s.primitives[0].width} px` });

  emit({ type: 'step', label: 'Décodage des atlas' });
  const atlases: { width: number; height: number; buffer: SharedArrayBuffer }[] = [];
  for (const [i, p] of s.primitives.entries()) {
    const image = p.prim.getMaterial()!.getBaseColorTexture()!.getImage()!;
    const raw = await sharp(image, { limitInputPixels: false }).resize(p.width, p.height).removeAlpha().raw().toBuffer();
    const buffer = new SharedArrayBuffer(raw.byteLength);
    new Uint8Array(buffer).set(raw);
    atlases.push({ width: p.width, height: p.height, buffer });
    emit({ type: 'log', message: `atlas ${i + 1}/${s.primitives.length} décodé` });
  }

  const ktxBin = o.textures === 'etc1s' || o.textures === 'uastc' ? await findKtx() : null;
  if (o.textures === 'etc1s' || o.textures === 'uastc') emit({ type: 'log', message: ktxBin ? 'KTX2 : KTX-Software' : 'KTX2 : encodeur intégré (plus lent)' });

  const jobs = Math.max(1, Math.min(o.jobs || availableParallelism(), tiles.length));
  emit({ type: 'step', label: `Tuiles (${jobs} calculs en parallèle)` });
  emit({ type: 'progress', done: 0, total: tiles.length });
  const results: TileResult[] = new Array(tiles.length);
  let next = 0;
  let done = 0;
  let failure: string | null = null;
  await Promise.all(
    Array.from({ length: jobs }, () =>
      new Promise<void>((res, rej) => {
        const w = new Worker(new URL('./worker.ts', import.meta.url), { workerData: { file, options: o, atlases, outDir, previewDir, ktxBin } });
        const feed = () => w.postMessage(failure === null && next < tiles.length ? next++ : null);
        w.on('message', (m: { ready?: boolean; ok?: boolean; index: number; result?: TileResult; error?: string }) => {
          if (m.ready) return feed();
          if (m.ok && m.result) {
            results[m.index] = m.result;
            const r = m.result;
            emit({ type: 'tile', id: r.id, width: r.width, height: r.height, fill: r.fill, islands: r.islands, triangles: r.triangles, bytes: r.bytes });
          } else failure ??= `tuile ${m.index} : ${m.error}`;
          emit({ type: 'progress', done: ++done, total: tiles.length });
          feed();
        });
        w.on('error', rej);
        w.on('exit', () => res());
      }),
    ),
  );
  if (failure) throw new Error(failure);

  let texels = 0;
  let area = 0;
  let bytes = 0;
  for (const r of results) {
    texels += r.fill * r.width * r.height;
    area += r.width * r.height;
    bytes += r.bytes;
  }
  const levels = [...o.levels].sort((a, b) => a - b);
  const seconds = Math.round((performance.now() - t0) / 100) / 10;
  const summary: TilerSummary = { tiles: results.length, triangles: s.n, fill: Math.round((texels / area) * 1000) / 1000, megapixels: Math.round(area / 1e5) / 10, bytes, textures: o.textures, levels, seconds };
  const manifest = {
    version: 2,
    source: o.source,
    frame: `repère local de ${o.source} (avant scanTransform)`,
    tileMax: o.width,
    levels,
    /** Placement du repère local dans la scène (matrice du nœud source). */
    transform: s.matrix.map((v) => Math.round(v * 1e9) / 1e9),
    options: o,
    summary,
    tiles: results,
  };
  await writeFile(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 1));
  emit({ type: 'done', seconds, manifest: `${o.output}/manifest.json`, summary });
}

main().catch((err) => {
  emit({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  process.exitCode = 1;
});
