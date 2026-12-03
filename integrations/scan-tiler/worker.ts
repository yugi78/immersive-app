/**
 * Calcul d'une partie des tuiles (un fil par cœur). Chaque fil relit le scan (1 s,
 * résultat identique) et reçoit les atlas en mémoire partagée.
 */
import { parentPort, workerData } from 'node:worker_threads';
import type { TilerOptions } from './options.ts';
import { kdSplit, readSource, sourceNormals } from './source.ts';
import { buildTile, type Atlas } from './tile.ts';

interface Data {
  file: string;
  options: TilerOptions;
  atlases: { width: number; height: number; buffer: SharedArrayBuffer }[];
  outDir: string;
  previewDir: string;
  ktxBin: string | null;
}

const d = workerData as Data;
const s = await readSource(d.file, d.options.downscale);
const tiles = kdSplit(s, d.options.tiles, d.options.margin);
// Normales du scan entier (calcul identique dans chaque fil) : continues d'une tuile à l'autre.
const normals = d.options.normals === 'smooth' || d.options.normals === 'angle' ? sourceNormals(s, d.options.normals, d.options.normalAngle) : null;
const atlases: Atlas[] = d.atlases.map((a) => ({ width: a.width, height: a.height, data: new Uint8Array(a.buffer) }));

parentPort!.on('message', async (index: number | null) => {
  if (index === null) return process.exit(0);
  try {
    const r = await buildTile(s, atlases, tiles[index], index, d.options, d.outDir, d.previewDir, d.ktxBin, normals);
    parentPort!.postMessage({ ok: true, index, result: r });
  } catch (err) {
    parentPort!.postMessage({ ok: false, index, error: err instanceof Error ? err.message : String(err) });
  }
});
parentPort!.postMessage({ ready: true });
