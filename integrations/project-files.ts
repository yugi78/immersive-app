import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/**
 * Fichiers 3D d'un projet (public/projects/<projet>/models/) : liste avec taille et usage,
 * mise à la corbeille (projects/<projet>/.corbeille/, hors du site publié et hors Git) et
 * vidage de la corbeille. En local uniquement (serveur de dev).
 *
 * Entrées : chaque fichier ou dossier de models/, sauf src/ dont les fichiers (sources
 * des conversions) sont listés un par un. Une entrée utilisée par un objet de la scène
 * enregistrée (son `file` est dedans) ne peut pas aller à la corbeille.
 */
export interface ModelEntry {
  /** Chemin relatif à models/ (« sol », « src/partie123.ply »). */
  path: string;
  kind: 'file' | 'dir';
  bytes: number;
  files: number;
  /** Objets de la scène enregistrée qui l'utilisent. */
  usedBy: string[];
  /** Source d'une conversion (models/src/). */
  source: boolean;
}

const ENTRY = /^(src\/)?[^/\\]+$/;

async function sizeOf(p: string): Promise<{ bytes: number; files: number }> {
  const s = await stat(p);
  if (!s.isDirectory()) return { bytes: s.size, files: 1 };
  let bytes = 0;
  let files = 0;
  for (const e of await readdir(p, { withFileTypes: true })) {
    const r = await sizeOf(join(p, e.name));
    bytes += r.bytes;
    files += r.files;
  }
  return { bytes, files };
}

type Obj = { id: string; file?: string };

/** Objets dont le fichier est dans `path` (relatif à models/), d'après leur adresse. */
function users(path: string, urlBase: string, objects: Obj[]) {
  const url = `${urlBase}/${path}`;
  return objects.filter((o) => typeof o.file === 'string' && (o.file === url || o.file.startsWith(`${url}/`))).map((o) => o.id);
}

export async function listModels(models: string, urlBase: string, objects: Obj[]): Promise<ModelEntry[]> {
  const out: ModelEntry[] = [];
  const add = async (path: string, source: boolean) => {
    const full = join(models, path);
    const s = await stat(full);
    out.push({ path, kind: s.isDirectory() ? 'dir' : 'file', ...(await sizeOf(full)), usedBy: users(path, urlBase, objects), source });
  };
  const top = await readdir(models, { withFileTypes: true }).catch(() => []);
  for (const e of top) {
    if (e.name === 'src' && e.isDirectory()) {
      for (const f of await readdir(join(models, 'src'), { withFileTypes: true })) await add(`src/${f.name}`, true);
    } else await add(e.name, false);
  }
  return out.sort((a, b) => Number(a.source) - Number(b.source) || a.path.localeCompare(b.path));
}

/** Vérifie un chemin d'entrée (pas de remontée, une seule profondeur hors src/). */
export function checkEntry(path: unknown): string {
  if (typeof path !== 'string' || !ENTRY.test(path) || path.split('/').some((x) => x === '.' || x === '..' || !x)) {
    throw new Error(`Chemin invalide : ${String(path)}`);
  }
  return path;
}

/** Met des entrées à la corbeille (déplacées, rien n'est effacé). Refuse une entrée utilisée. */
export async function trashModels(models: string, trash: string, urlBase: string, objects: Obj[], paths: unknown[]) {
  const list = paths.map(checkEntry);
  for (const p of list) {
    const used = users(p, urlBase, objects);
    if (used.length) throw new Error(`« ${p} » est utilisé par ${used.join(', ')} : retirez d'abord l'objet et enregistrez la structure`);
    await stat(join(models, p)).catch(() => {
      throw new Error(`« ${p} » introuvable`);
    });
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const moved: string[] = [];
  for (const p of list) {
    const dest = join(trash, stamp, p);
    await mkdir(dirname(dest), { recursive: true });
    await rename(join(models, p), dest);
    moved.push(p);
  }
  return { moved, folder: stamp };
}

export async function trashInfo(trash: string) {
  try {
    return { ...(await sizeOf(trash)), items: (await readdir(trash)).length };
  } catch {
    return { bytes: 0, files: 0, items: 0 };
  }
}

/** Vide la corbeille du projet (définitif). */
export async function emptyTrash(trash: string) {
  await rm(trash, { recursive: true, force: true });
}
