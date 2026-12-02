/** Rapport de synchronisation : un fichier Markdown lisible par chantier (sync/rapports/). */
import { FIELD_LABELS, type FieldChange } from './types.ts';

export interface WorkReport {
  externalId: string;
  title: string;
  changes: FieldChange[];
  warnings: string[];
}

export interface SyncReport {
  project: string;
  source: string;
  date: Date;
  applied: boolean;
  /** Raison de l'arrêt (rien n'a été écrit), le cas échéant. */
  blocked?: string;
  updated: WorkReport[];
  unchanged: WorkReport[];
  /** Lignes de la source sans œuvre correspondante. */
  orphanRows: { line: number; externalId: string }[];
  /** Lignes ignorées (identifiant vide ou en double). */
  badRows: { line: number; reason: string }[];
  /** Œuvres du projet absentes de la source (jamais supprimées). */
  missing: { externalId: string; title: string }[];
  /** Œuvres sans identifiant externe (pas synchronisées). */
  noId: string[];
}

const short = (s: string, n = 220) => {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? `${one.slice(0, n)}…` : one || '(vide)';
};

export function summary(r: SyncReport) {
  const warnings = [...r.updated, ...r.unchanged].reduce((a, w) => a + w.warnings.length, 0);
  return `${r.updated.length} mise${r.updated.length > 1 ? 's' : ''} à jour · ${r.unchanged.length} inchangée${r.unchanged.length > 1 ? 's' : ''} · ${r.orphanRows.length} ligne${r.orphanRows.length > 1 ? 's' : ''} sans œuvre · ${r.missing.length} œuvre${r.missing.length > 1 ? 's' : ''} absente${r.missing.length > 1 ? 's' : ''} de la source · ${warnings} avertissement${warnings > 1 ? 's' : ''}`;
}

export function renderReport(r: SyncReport): string {
  const L: string[] = [];
  const when = r.date.toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short' });
  L.push(`# Synchronisation des œuvres · ${r.project}`, '');
  L.push(`- Date : ${when}`, `- Source : ${r.source}`);
  L.push(`- Mode : ${r.blocked ? '**arrêtée, rien n’a été écrit**' : r.applied ? '**appliquée** (content.json mis à jour, copie de sauvegarde faite)' : 'simulation (rien n’a été écrit ; relancer avec --appliquer)'}`);
  L.push(`- Bilan : ${summary(r)}`, '');
  if (r.blocked) L.push('## Arrêt', '', r.blocked, '');
  L.push('Jamais modifiés : point de focus, points caméra, zone de caméra, points d’intérêt, ordre des œuvres, pastilles des zones, adresse #slug.', '');

  if (r.updated.length) {
    L.push('## Œuvres mises à jour', '');
    for (const w of r.updated) {
      L.push(`### ${w.externalId} · ${w.title}`, '');
      for (const c of w.changes) {
        L.push(`- **${FIELD_LABELS[c.field]}**`, `  - avant : ${short(c.before)}`, `  - après : ${short(c.after)}`);
        if (c.field === 'title') L.push('  - note : l’adresse #slug ne change pas maintenant ; le back-office la recalculera depuis le titre à sa prochaine publication.');
      }
      for (const m of w.warnings) L.push(`- ⚠ ${m}`);
      L.push('');
    }
  }
  const warned = r.unchanged.filter((w) => w.warnings.length);
  if (warned.length) {
    L.push('## Avertissements (œuvres inchangées)', '');
    for (const w of warned) for (const m of w.warnings) L.push(`- ${w.externalId} · ${w.title} : ${m}`);
    L.push('');
  }
  if (r.orphanRows.length) {
    L.push('## Lignes de la source sans œuvre', '', 'Aucune œuvre n’a été créée : une nouvelle œuvre se crée dans le back-office (sa position 3D se règle en local), puis reçoit cet identifiant.', '');
    for (const o of r.orphanRows) L.push(`- ligne ${o.line} : ${o.externalId}`);
    L.push('');
  }
  if (r.badRows.length) {
    L.push('## Lignes ignorées', '');
    for (const b of r.badRows) L.push(`- ligne ${b.line} : ${b.reason}`);
    L.push('');
  }
  if (r.missing.length) {
    L.push('## Œuvres absentes de la source', '', 'Elles restent telles quelles (jamais supprimées).', '');
    for (const m of r.missing) L.push(`- ${m.externalId} · ${m.title}`);
    L.push('');
  }
  if (r.noId.length) {
    L.push('## Œuvres sans identifiant externe', '', 'Pas synchronisées ; l’export leur en attribue un.', '');
    for (const t of r.noId) L.push(`- ${t}`);
    L.push('');
  }
  if (r.unchanged.length) L.push('## Œuvres inchangées', '', ...r.unchanged.map((w) => `- ${w.externalId} · ${w.title}`), '');
  return L.join('\n');
}
