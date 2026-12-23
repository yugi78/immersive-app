/**
 * Synchronisation des œuvres : les opérations, utilisées par la commande (run.ts) et par
 * le back-office local (route /__admin/works-sync). Rien n'est affiché ici : chaque
 * opération renvoie son résultat.
 */
import { writeSafe } from '../dev-guard.ts';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TourWork } from '../../src/viewer/config/types.ts';
import { sanitize } from '../scene-config-schema.ts';
import { toCsv } from './csv.ts';
import { checkMapping, defaultMapping, loadMapping } from './mapping.ts';
import { fieldText, mergeWork, protectedView } from './merge.ts';
import { renderReport, type SyncReport, type WorkReport } from './report.ts';
import { readSource } from './sources.ts';
import type { SyncField, SyncMapping } from './types.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
type Content = { tour: { works: TourWork[] } } & Record<string, unknown>;

const stamp = (d = new Date()) => d.toISOString().slice(0, 19).replace(/[:T]/g, '-');

export function syncPaths(slug: string) {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(slug)) throw new Error(`Projet invalide : « ${slug} »`);
  const project = join(root, 'projects', slug);
  const sync = join(project, 'sync');
  return { project, content: join(project, 'content.json'), sync, mapping: join(sync, 'mapping.json'), reports: join(sync, 'rapports'), backups: join(sync, 'sauvegardes') };
}

async function readContent(file: string): Promise<Content> {
  const text = await readFile(file, 'utf8').catch(() => {
    throw new Error(`Contenu introuvable : ${file}`);
  });
  const content = JSON.parse(text) as Content;
  if (!Array.isArray(content.tour?.works)) throw new Error('content.json : aucune liste d’œuvres (tour.works)');
  return content;
}

/** Écriture sûre : validation par le même schéma que le back-office, copie de l'ancien fichier. */
async function writeContent(p: ReturnType<typeof syncPaths>, content: Content, why: string) {
  sanitize({ tour: content.tour });
  await mkdir(p.backups, { recursive: true });
  const backup = join(p.backups, `content-${stamp()}-${why}.json`);
  await copyFile(p.content, backup);
  await writeSafe(p.content, JSON.stringify(content, null, 2) + '\n');
  return backup;
}

const idPrefixOf = (slug: string) => slug.replace(/[^a-z0-9]/gi, '').slice(0, 3).toUpperCase() || 'OEU';

// ---- État (back-office) -------------------------------------------------------------------

export interface SyncStatus {
  /** Mapping enregistré, sinon celui proposé par défaut. */
  mapping: SyncMapping;
  mappingSaved: boolean;
  /** Fichiers CSV du dossier sync. */
  files: string[];
  /** Colonnes et nombre de lignes de la source du mapping (si lisible), ou l'erreur. */
  source: { columns: string[]; rows: number; label: string } | { error: string };
  works: number;
  withId: number;
  /** Rapports, du plus récent au plus ancien. */
  reports: string[];
}

export async function syncStatus(slug: string): Promise<SyncStatus> {
  const p = syncPaths(slug);
  const content = await readContent(p.content);
  const mappingSaved = existsSync(p.mapping);
  const mapping = mappingSaved ? await loadMapping(p.mapping) : defaultMapping(idPrefixOf(slug));
  const files = existsSync(p.sync) ? (await readdir(p.sync)).filter((f) => /\.csv$/i.test(f)).sort() : [];
  let source: SyncStatus['source'];
  try {
    const d = await readSource(mapping.source, p.sync);
    source = { columns: d.columns, rows: d.rows.length, label: d.label };
  } catch (err) {
    source = { error: err instanceof Error ? err.message : String(err) };
  }
  const reports = existsSync(p.reports) ? (await readdir(p.reports)).filter((f) => f.endsWith('.json')).sort().reverse().slice(0, 20) : [];
  const works = content.tour.works;
  return { mapping, mappingSaved, files, source, works: works.length, withId: works.filter((w) => w.externalId).length, reports };
}

export async function saveMapping(slug: string, raw: unknown): Promise<SyncMapping> {
  const p = syncPaths(slug);
  const mapping = checkMapping(raw);
  if (mapping.source.type === 'csv' && !/^[\w .()'-]{1,120}\.csv$/i.test(mapping.source.file)) throw new Error('Nom de fichier CSV invalide');
  await mkdir(p.sync, { recursive: true });
  await writeFile(p.mapping, JSON.stringify(mapping, null, 2) + '\n', 'utf8');
  return mapping;
}

/** Fichier CSV déposé depuis le back-office (base du client), dans le dossier sync. */
export async function saveSourceFile(slug: string, name: string, data: Uint8Array) {
  const p = syncPaths(slug);
  const clean = name.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w .()'-]+/g, '-').trim();
  if (!/\.csv$/i.test(clean)) throw new Error('Fichier .csv attendu');
  if (data.byteLength > 20 * 1024 * 1024) throw new Error('Fichier trop lourd (20 Mo au plus)');
  await mkdir(p.sync, { recursive: true });
  await writeFile(join(p.sync, clean), data);
  return clean;
}

// ---- Export : la base de départ, depuis le projet actuel ----------------------------------

export interface ExportResult {
  file: string;
  works: number;
  columns: string[];
  assigned: string[];
  backup: string;
}

export async function exportBase(slug: string, force: boolean): Promise<ExportResult> {
  const p = syncPaths(slug);
  const content = await readContent(p.content);
  const mapping: SyncMapping = existsSync(p.mapping) ? await loadMapping(p.mapping) : defaultMapping(idPrefixOf(slug));
  if (mapping.source.type !== 'csv') throw new Error('L’export écrit un CSV : la source doit être de type CSV');
  const csvFile = join(p.sync, mapping.source.file);
  if (existsSync(csvFile) && !force) throw new Error(`${mapping.source.file} existe déjà (c’est la base) : confirmez pour la remplacer par l’état du projet`);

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
  return { file: mapping.source.file, works: works.length, columns: rows[0], assigned, backup };
}

// ---- Synchronisation -------------------------------------------------------------------

export interface SyncResult {
  report: SyncReport;
  /** Fichier du rapport (Markdown) et de ses données (JSON), dans sync/rapports/. */
  file: string;
  backup: string;
}

export async function runSync(slug: string, apply: boolean): Promise<SyncResult> {
  const p = syncPaths(slug);
  const mapping = await loadMapping(p.mapping);
  const content = await readContent(p.content);
  const source = await readSource(mapping.source, p.sync);
  const report: SyncReport = { project: slug, source: source.label, date: new Date(), applied: false, updated: [], unchanged: [], orphanRows: [], badRows: [], missing: [], noId: [] };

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

  // Garde-fou : rien d'autre que les champs synchronisés n'a bougé, et le résultat est valide.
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
  const base = `synchro-${stamp(report.date)}${report.applied ? '' : '-simulation'}`;
  await writeFile(join(p.reports, `${base}.md`), renderReport(report), 'utf8');
  await writeFile(join(p.reports, `${base}.json`), JSON.stringify(report, null, 1), 'utf8');
  return { report, file: join(p.reports, `${base}.md`), backup };
}

/** Un rapport enregistré (données JSON), pour le back-office. */
export async function readReport(slug: string, name: string): Promise<SyncReport> {
  if (!/^synchro-[\w-]+\.json$/.test(name)) throw new Error('Rapport invalide');
  return JSON.parse(await readFile(join(syncPaths(slug).reports, name), 'utf8')) as SyncReport;
}
