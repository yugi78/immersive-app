/**
 * Synchronisation des œuvres d'un projet avec une source externe (en local uniquement).
 *
 *   node integrations/works-sync/run.ts <projet> export [--force]
 *       Crée la base de départ à partir du projet : identifiant externe attribué aux œuvres
 *       qui n'en ont pas (PAN-001…), sync/oeuvres.csv et sync/mapping.json.
 *
 *   node integrations/works-sync/run.ts <projet> sync [--appliquer]
 *       Compare la source au projet et écrit le rapport (sync/rapports/). Sans --appliquer,
 *       rien n'est modifié ; avec, content.json est mis à jour après une copie de sauvegarde
 *       (sync/sauvegardes/).
 *
 * Seuls le titre, l'auteur, la vignette et le contenu de la fiche peuvent changer ; tout
 * le reste du projet est vérifié identique avant l'écriture. Publiez ou fermez le
 * back-office avant de synchroniser : un brouillon ouvert écraserait la synchronisation.
 */
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TourWork } from '../../src/viewer/config/types.ts';
import { sanitize } from '../scene-config-schema.ts';
import { toCsv } from './csv.ts';
import { defaultMapping, loadMapping } from './mapping.ts';
import { fieldText, mergeWork, protectedView } from './merge.ts';
import { renderReport, summary, type SyncReport, type WorkReport } from './report.ts';
import { readSource } from './sources.ts';
import type { SyncField, SyncMapping } from './types.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
type Content = { tour: { works: TourWork[] } } & Record<string, unknown>;

const stamp = (d = new Date()) => d.toISOString().slice(0, 19).replace(/[:T]/g, '-');

function paths(slug: string) {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(slug)) throw new Error(`Projet invalide : « ${slug} »`);
  const project = join(root, 'projects', slug);
  const sync = join(project, 'sync');
  return { project, content: join(project, 'content.json'), sync, mapping: join(sync, 'mapping.json'), reports: join(sync, 'rapports'), backups: join(sync, 'sauvegardes'), media: join(root, 'public', 'projects', slug, 'media') };
}

async function readContent(file: string): Promise<{ content: Content; text: string }> {
  const text = await readFile(file, 'utf8').catch(() => {
    throw new Error(`Contenu introuvable : ${file}`);
  });
  const content = JSON.parse(text) as Content;
  if (!Array.isArray(content.tour?.works)) throw new Error('content.json : aucune liste d’œuvres (tour.works)');
  return { content, text };
}

/** Écriture sûre : validation par le même schéma que le back-office, copie de l'ancien fichier. */
async function writeContent(p: ReturnType<typeof paths>, content: Content, why: string) {
  sanitize({ tour: content.tour });
  await mkdir(p.backups, { recursive: true });
  const backup = join(p.backups, `content-${stamp()}-${why}.json`);
  await copyFile(p.content, backup);
  await writeFile(p.content, JSON.stringify(content, null, 2) + '\n', 'utf8');
  return backup;
}

// ---- Export : la base de départ, depuis le projet actuel ----------------------------------

async function exportBase(slug: string, force: boolean) {
  const p = paths(slug);
  const { content } = await readContent(p.content);
  const mapping: SyncMapping = existsSync(p.mapping) ? await loadMapping(p.mapping) : defaultMapping(slug.slice(0, 3).toUpperCase());
  if (mapping.source.type !== 'csv') throw new Error('L’export écrit un CSV : la source du mapping doit être de type csv');
  const csvFile = join(p.sync, mapping.source.file);
  if (existsSync(csvFile) && !force) throw new Error(`${mapping.source.file} existe déjà (c’est la base) : --force pour la remplacer par l’état du projet`);

  // Identifiants externes : attribués une fois, à la suite des existants.
  const works = content.tour.works;
  const used = new Set(works.map((w) => w.externalId).filter(Boolean));
  let n = 0;
  const assigned: string[] = [];
  for (const w of works) {
    if (w.externalId) continue;
    let id: string;
    do id = `${mapping.idPrefix}-${String(++n).padStart(3, '0')}`;
    while (used.has(id));
    used.add(id);
    w.externalId = id;
    assigned.push(`${id} · ${w.title}`);
  }
  await mkdir(p.sync, { recursive: true });
  let backup = '';
  if (assigned.length) backup = await writeContent(p, content, 'export');
  if (!existsSync(p.mapping)) await writeFile(p.mapping, JSON.stringify(mapping, null, 2) + '\n', 'utf8');

  const fields = Object.entries(mapping.fields) as [SyncField, string][];
  const rows = [[mapping.key, ...fields.map(([, c]) => c)], ...works.map((w) => [w.externalId!, ...fields.map(([f]) => fieldText(w, f))])];
  await writeFile(csvFile, toCsv(rows), 'utf8');
  console.log(`Base créée : ${join('projects', slug, 'sync', mapping.source.file)} (${works.length} œuvres, colonnes ${rows[0].join(', ')})`);
  if (assigned.length) console.log(`Identifiants attribués (${assigned.length}) :\n  ${assigned.join('\n  ')}\nSauvegarde : ${backup}`);
  else console.log('Toutes les œuvres avaient déjà un identifiant externe.');
}

// ---- Synchronisation -------------------------------------------------------------------

async function sync(slug: string, apply: boolean) {
  const p = paths(slug);
  const mapping = await loadMapping(p.mapping);
  const { content } = await readContent(p.content);
  const source = await readSource(mapping.source, p.sync);
  const report: SyncReport = { project: slug, source: source.label, date: new Date(), applied: false, updated: [], unchanged: [], orphanRows: [], badRows: [], missing: [], noId: [] };

  // Colonnes attendues.
  const needed = [mapping.key, ...Object.values(mapping.fields)];
  const absent = needed.filter((c) => !source.columns.includes(c!));
  if (absent.length) throw new Error(`Colonne${absent.length > 1 ? 's' : ''} absente${absent.length > 1 ? 's' : ''} de la source : ${absent.join(', ')} (colonnes trouvées : ${source.columns.join(', ')})`);

  // Images : chemin du site (/projects/<projet>/media/…) ou simple nom de fichier du dossier media.
  const resolveImage = (v: string): string | null => {
    const value = v.trim();
    if (/^https?:\/\//i.test(value)) return null;
    const site = value.startsWith('/') ? value : `/projects/${slug}/media/${value}`;
    if (!site.startsWith(`/projects/${slug}/`) || site.includes('..')) return null;
    return existsSync(join(root, 'public', site)) ? site : null;
  };

  const works = content.tour.works;
  const byId = new Map(works.filter((w) => w.externalId).map((w) => [w.externalId!, w] as const));
  report.noId = works.filter((w) => !w.externalId).map((w) => w.title);
  const before = protectedView(content);
  const seen = new Set<string>();
  source.rows.forEach((row, i) => {
    const line = i + 2; // ligne 1 : l'en-tête
    const id = (row[mapping.key] ?? '').trim();
    if (!id) return void report.badRows.push({ line, reason: 'identifiant externe vide' });
    if (seen.has(id)) return void report.badRows.push({ line, reason: `identifiant ${id} en double (seule la première ligne compte)` });
    seen.add(id);
    const work = byId.get(id);
    if (!work) return void report.orphanRows.push({ line, externalId: id });
    const r = mergeWork(work, row, mapping, { resolveImage });
    const entry: WorkReport = { externalId: id, title: r.work.title, changes: r.changes, warnings: r.warnings };
    if (r.changes.length) {
      works[works.indexOf(work)] = r.work;
      report.updated.push(entry);
    } else report.unchanged.push(entry);
  });
  report.missing = works.filter((w) => w.externalId && !seen.has(w.externalId)).map((w) => ({ externalId: w.externalId!, title: w.title }));

  // Garde-fou : rien d'autre que les champs synchronisés n'a bougé.
  if (protectedView(content) !== before) report.blocked = 'Une donnée protégée (caméra, points d’intérêt, ordre des œuvres…) aurait changé : synchronisation arrêtée.';
  else {
    try {
      sanitize({ tour: content.tour });
    } catch (err) {
      report.blocked = `Le contenu obtenu ne passe pas la validation du back-office : ${err instanceof Error ? err.message : String(err)}`;
    }
  }
  let backup = '';
  if (apply && !report.blocked && report.updated.length) {
    backup = await writeContent(p, content, 'sync');
    report.applied = true;
  }

  await mkdir(p.reports, { recursive: true });
  const file = join(p.reports, `synchro-${stamp(report.date)}${report.applied ? '' : '-simulation'}.md`);
  await writeFile(file, renderReport(report), 'utf8');
  console.log(`${report.blocked ? 'ARRÊT' : report.applied ? 'Appliquée' : 'Simulation'} · ${summary(report)}`);
  if (report.blocked) console.log(report.blocked);
  if (!apply && report.updated.length && !report.blocked) console.log('Rien n’a été écrit : relancez avec --appliquer pour mettre à jour content.json.');
  if (backup) console.log(`Sauvegarde : ${backup}`);
  console.log(`Rapport : ${file}`);
  if (report.blocked) process.exitCode = 2;
}

const [slug, cmd = 'sync', ...flags] = process.argv.slice(2);
const run = async () => {
  if (!slug) throw new Error('Usage : node integrations/works-sync/run.ts <projet> export|sync [--appliquer] [--force]');
  if (cmd === 'export') return exportBase(slug, flags.includes('--force'));
  if (cmd === 'sync') return sync(slug, flags.includes('--appliquer'));
  throw new Error(`Commande inconnue : ${cmd} (export ou sync)`);
};
run().catch((err) => {
  console.error(`Erreur : ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});

