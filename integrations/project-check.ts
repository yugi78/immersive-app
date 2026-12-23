import { execFile } from 'node:child_process';
import { open, readdir, readFile, stat } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { sanitize } from './scene-config-schema.ts';

/**
 * CONTRÔLE D'UN PROJET avant sa mise en ligne : mêmes règles pour tous. Ne modifie rien.
 *   npm run verifier              tous les projets
 *   npm run verifier -- <projet>  un seul
 * Aussi dans le back-office local : Scène › Contrôle du projet.
 *
 * Les limites sont celles du site : au-delà, soit l'hébergeur refuse le fichier, soit un
 * téléphone manque de mémoire. La visionneuse réduit elle-même les textures sur mobile ; le
 * contrôle prévient quand même, car elle doit d'abord les télécharger et les décoder.
 */
export type Level = 'erreur' | 'attention' | 'info';
export interface Finding {
  level: Level;
  text: string;
  /** Que faire. */
  fix?: string;
}
export interface ProjectReport {
  slug: string;
  findings: Finding[];
  /** Mémoire graphique estimée sur mobile (Mo) : textures (après réduction), géométrie, splats. */
  mobileMB: { textures: number; geometry: number; splats: number };
}

const root = fileURLToPath(new URL('../', import.meta.url));
/** Taille maximale d'un fichier chez l'hébergeur de l'espace client (Cloudflare Pages). */
const HOST_MAX = 25 * 1024 * 1024;
const TEXTURE_SIDE = 4096;
const TEXTURE_TOTAL_MB = 192;
/** Mémoire graphique visée sur un téléphone, tout compris. */
const MOBILE_MB = 450;
/** Nuage entier (non découpé) : au-delà, il reste chargé en permanence et pèse trop. */
const WHOLE_SPLAT_MB = 30;

type Json = Record<string, unknown>;
type Obj = { id: string; name?: string; type?: string; file?: string; manifest?: string; visible?: boolean; optional?: boolean; paged?: boolean };
const mb = (n: number) => n / 1e6;
const fr = (n: number) => n.toLocaleString('fr-FR', { maximumFractionDigits: 1 });
const isSplatFile = (f: string) => /\.(rad|spz|ply|splat|ksplat|sog)$/i.test(f);

/** En-tête JSON d'un GLB et position de ses données binaires. */
async function glbJson(file: string) {
  const h = await open(file, 'r');
  try {
    const head = Buffer.alloc(20);
    await h.read(head, 0, 20, 0);
    if (head.toString('latin1', 0, 4) !== 'glTF') throw new Error('ce n’est pas un fichier GLB');
    const len = head.readUInt32LE(12);
    const text = Buffer.alloc(len);
    await h.read(text, 0, len, 20);
    const json = JSON.parse(text.toString('utf8')) as {
      images?: { bufferView?: number; mimeType?: string; name?: string }[];
      bufferViews?: { byteOffset?: number; byteLength: number }[];
      meshes?: { primitives: { attributes: Record<string, number>; indices?: number }[] }[];
      accessors?: { count: number; type: string; componentType: number }[];
    };
    const images: { name: string; mime: string; width: number; height: number; bytes: number }[] = [];
    for (const [i, im] of (json.images ?? []).entries()) {
      const v = im.bufferView === undefined ? undefined : json.bufferViews?.[im.bufferView];
      if (!v) continue;
      const data = Buffer.alloc(v.byteLength);
      await h.read(data, 0, v.byteLength, 28 + len + (v.byteOffset ?? 0));
      const name = im.name || `texture ${i + 1}`;
      if (im.mimeType === 'image/ktx2') images.push({ name, mime: 'KTX2', width: data.readUInt32LE(20), height: data.readUInt32LE(24), bytes: 1 });
      else {
        const m = await sharp(data, { limitInputPixels: false }).metadata();
        images.push({ name, mime: (m.format ?? '?').toUpperCase(), width: m.width ?? 0, height: m.height ?? 0, bytes: 4 });
      }
    }
    // Géométrie : somme des données lues par les maillages, une fois décompressées.
    const parts: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
    const comp: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
    const used = new Set<number>();
    for (const m of json.meshes ?? []) for (const p of m.primitives) for (const a of [...Object.values(p.attributes), p.indices]) if (a !== undefined) used.add(a);
    let geometry = 0;
    for (const a of used) {
      const x = json.accessors?.[a];
      if (x) geometry += x.count * (parts[x.type] ?? 4) * (comp[x.componentType] ?? 4);
    }
    return { images, geometry };
  } finally {
    await h.close();
  }
}

/** Fichiers (chemins depuis la racine) que Git ne suit pas : absents du site en ligne. Vide hors d'un dépôt. */
function untracked(slug: string, files: string[]): Promise<string[]> {
  return new Promise((ok) => {
    execFile('git', ['ls-files', '-z', '--', `public/projects/${slug}`], { cwd: root, maxBuffer: 1 << 26 }, (err, out) => {
      if (err) return ok([]);
      const known = new Set(out.split('\0'));
      ok(files.filter((f) => f.startsWith(`public/projects/${slug}/`) && !known.has(f)));
    });
  });
}

export async function checkProject(slug: string): Promise<ProjectReport> {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(slug)) throw new Error('Projet invalide');
  const findings: Finding[] = [];
  const add = (level: Level, text: string, fix?: string) => findings.push({ level, text, ...(fix ? { fix } : {}) });
  const memory = { textures: 0, geometry: 0, splats: 0 };
  const report = () => ({ slug, findings, mobileMB: { textures: Math.round(memory.textures), geometry: Math.round(memory.geometry), splats: Math.round(memory.splats) } });

  const read = async (f: string): Promise<Json | null> => {
    try {
      return JSON.parse(await readFile(join(root, 'projects', slug, f), 'utf8')) as Json;
    } catch (err) {
      add('erreur', `${f} illisible : ${err instanceof Error ? err.message : String(err)}`, 'Reprenez la dernière version enregistrée dans Git');
      return null;
    }
  };
  const scene = await read('scene.json');
  const content = await read('content.json');
  if (!scene || !content) return report();

  // Contenu accepté à la publication ?
  try {
    const { version: _v, ...patch } = content;
    sanitize(patch);
  } catch (err) {
    add('erreur', `Contenu refusé à la publication : ${err instanceof Error ? err.message : String(err)}`);
  }

  /** Fichiers chargés par le site, pour les contrôles communs (taille, Git). */
  const online: { path: string; bytes: number }[] = [];
  const pub = (url: string) => join(root, 'public', decodeURIComponent(url.split(/[?#]/)[0]));
  const sizeOf = async (url: string) => stat(pub(url)).then((s) => (s.isFile() ? s.size : null), () => null);

  const objects = (scene.objects as Obj[] | undefined) ?? [];
  if (!objects.length) add('info', 'Aucun objet dans la scène : importez un modèle ou un nuage (onglet Éditeur).');
  const textures: { label: string; mb: number; side: number; bytes: number }[] = [];
  let paged = 0;
  for (const o of objects) {
    const label = `« ${o.name || o.id} »`;
    const url = o.file ?? o.manifest;
    if (!url) {
      add('erreur', `${label} n’a pas de fichier`, 'Remplacez son fichier ou retirez l’objet (onglet Scène)');
      continue;
    }
    const size = await sizeOf(url);
    if (size === null) {
      if (o.optional) add('attention', `${label} : fichier facultatif absent (${url})`);
      else add('erreur', `${label} : fichier introuvable (${url})`, 'Le site ne démarrerait pas : réimportez-le ou retirez l’objet');
      continue;
    }
    if (/\/models\/src\//.test(url)) add('erreur', `${label} utilise un fichier source (models/src/), jamais mis en ligne`, 'Convertissez-le depuis l’onglet Éditeur, puis utilisez le résultat');
    online.push({ path: pub(url), bytes: size });
    if (isSplatFile(url)) {
      if (o.visible === false) continue;
      if (/\.rad$/i.test(url)) {
        paged++;
        const dir = dirname(pub(url));
        const chunks = (await readdir(dir)).filter((f) => f.endsWith('.radc'));
        if (!chunks.length && size > HOST_MAX) add('attention', `${label} : nuage .rad non découpé (${fr(mb(size))} Mo)`, 'Refaites la conversion depuis l’onglet Éditeur');
        for (const f of chunks) online.push({ path: join(dir, f), bytes: (await stat(join(dir, f))).size });
      } else {
        // Nuage entier : tout est téléchargé puis gardé en mémoire, sans niveau de détail à la demande.
        const heavy = /\.(ply|splat)$/i.test(url);
        memory.splats += mb(size) * (heavy ? 0.5 : 2);
        if (heavy || mb(size) > WHOLE_SPLAT_MB)
          add(heavy ? 'erreur' : 'attention', `${label} : nuage chargé en entier (${fr(mb(size))} Mo)`, 'Convertissez-le (onglet Éditeur) : seuls les morceaux visibles seront chargés');
      }
    } else if (/\.glb$/i.test(url)) {
      try {
        const g = await glbJson(pub(url));
        memory.geometry += mb(g.geometry);
        const tooBig: ((typeof g.images)[number] & { mb: number })[] = [];
        for (const t of g.images) {
          const s = Math.max(t.width, t.height);
          const full = mb((t.width * t.height * t.bytes * 4) / 3);
          textures.push({ label: `${label}, ${t.name}`, mb: full, side: s, bytes: t.bytes });
          if (s > TEXTURE_SIDE) tooBig.push({ ...t, mb: full });
        }
        if (tooBig.length) {
          const t = tooBig.sort((a, b) => b.mb - a.mb)[0];
          const many = tooBig.length > 1;
          add(
            'attention',
            `${label} : ${many ? `${tooBig.length} textures jusqu’à` : 'texture'} ${t.width} × ${t.height} en ${t.mime}, ${fr(tooBig.reduce((a, x) => a + x.mb, 0))} Mo une fois affichée${many ? 's' : ''}`,
            `Réimportez-le avec « Taille maximale des textures : ${TEXTURE_SIDE} px »${t.bytes > 1 ? ', ou en KTX2 (4 fois moins de mémoire)' : ''}`,
          );
        }
      } catch (err) {
        add('erreur', `${label} : modèle illisible (${err instanceof Error ? err.message : String(err)})`);
      }
    }
  }

  // Textures sur mobile : mêmes règles que la visionneuse (loaders/textureBudget.ts).
  const reduced = textures.map((t) => ({ ...t, k: Math.min(1, TEXTURE_SIDE / t.side) })).map((t) => ({ mb: t.mb * t.k * t.k, side: t.side * t.k }));
  const sum = () => reduced.reduce((a, t) => a + t.mb, 0);
  const before = sum();
  for (let big; sum() > TEXTURE_TOTAL_MB && (big = reduced.filter((t) => t.side > 1024).sort((a, b) => b.mb - a.mb)[0]); ) {
    big.mb /= 4;
    big.side /= 2;
  }
  memory.textures = sum();
  if (before > TEXTURE_TOTAL_MB) add('attention', `Textures : ${fr(before)} Mo sur mobile, réduites à ${fr(memory.textures)} Mo par le site (moins nettes)`, 'Réimportez les plus lourdes en 2048 px ou en KTX2 pour choisir vous-même où perdre du détail');

  if (paged) {
    const lod = (scene.splatLod ?? {}) as { memoryMobile?: number };
    const m = lod.memoryMobile ?? 6.3;
    memory.splats += m * 16;
    if (m > 8) add('attention', `Mémoire des splats sur mobile : ${fr(m)} millions (${fr(m * 16)} Mo)`, 'Revenez vers 6,3 millions (Rendu › Splats)');
  }
  const total = memory.textures + memory.geometry + memory.splats;
  if (total > MOBILE_MB) add('attention', `Mémoire graphique estimée sur mobile : ${fr(total)} Mo (conseillé : ${MOBILE_MB} au plus)`, 'Risque de fermeture par Safari : allégez le plus gros poste');

  // Images citées dans le contenu.
  const text = JSON.stringify([content, scene]);
  const images = new Set([...text.matchAll(/"(\/projects\/[^"\\]+\.(?:webp|jpe?g|png|avif|woff2|hdr|bin))"/gi)].map((m) => m[1]));
  for (const url of images) {
    const size = await sizeOf(url);
    if (size === null) add('attention', `Fichier cité mais absent : ${url}`, 'Choisissez une autre image dans le back-office');
    else online.push({ path: pub(url), bytes: size });
  }

  // Hébergement.
  for (const f of online) if (f.bytes > HOST_MAX) add('attention', `${relative(root, f.path).replace(/\\/g, '/')} : ${fr(f.bytes / 1048576)} Mio, refusé par l’espace client (25 Mio au plus)`);
  const rel = online.map((f) => relative(root, f.path).replace(/\\/g, '/'));
  const lost = [...new Set(await untracked(slug, rel))];
  if (lost.length)
    add(
      'attention',
      `${lost.length} fichier(s) utilisé(s) par le site mais pas encore dans Git : ${lost.slice(0, 3).join(', ')}${lost.length > 3 ? '…' : ''}`,
      'Ajoutez-les à votre prochain envoi (commit), sinon la mise en ligne sera refusée ou incomplète',
    );

  const rank = { erreur: 0, attention: 1, info: 2 };
  findings.sort((a, b) => rank[a.level] - rank[b.level]);
  return report();
}

export async function allProjects(): Promise<string[]> {
  const out: string[] = [];
  for (const d of await readdir(join(root, 'projects'))) if (await stat(join(root, 'projects', d, 'scene.json')).then(() => true, () => false)) out.push(d);
  return out.sort();
}
