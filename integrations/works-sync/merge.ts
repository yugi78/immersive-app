/**
 * Fusion d'une ligne de la source dans une œuvre : seuls les champs prévus par le fichier
 * de correspondance (titre, auteur, vignette, contenu de la fiche) peuvent changer.
 * Tout le reste de l'œuvre (identifiants, adresse #slug, point de focus, points caméra,
 * zone de caméra, points d'intérêt) et du projet (ordre des œuvres, pastilles, zones,
 * scénario) est vérifié identique avant toute écriture : `protectedView`.
 */
import type { ContentBlock, TourWork } from '../../src/viewer/config/types.ts';
import { blocksToText, textToBlocks } from './content-format.ts';
import type { FieldChange, SourceRow, SyncField, SyncMapping } from './types.ts';

export interface MergeContext {
  /** Le chemin d'image (ou le nom de fichier) existe-t-il dans le projet ? Renvoie le chemin du site, ou null. */
  resolveImage(value: string): string | null;
}

export interface MergeResult {
  work: TourWork;
  changes: FieldChange[];
  warnings: string[];
}

const blocksOf = (w: TourWork): ContentBlock[] => w.content?.blocks ?? [];

/** Valeur actuelle d'un champ, sous la forme écrite dans la source. */
export function fieldText(w: TourWork, f: SyncField): string {
  if (f === 'content') return blocksToText(blocksOf(w));
  return (w[f] ?? '') as string;
}

export function mergeWork(work: TourWork, row: SourceRow, mapping: SyncMapping, ctx: MergeContext): MergeResult {
  const next: TourWork = structuredClone(work);
  const changes: FieldChange[] = [];
  const warnings: string[] = [];
  for (const [field, column] of Object.entries(mapping.fields) as [SyncField, string][]) {
    const raw = row[column] ?? '';
    const before = fieldText(work, field);
    if (raw === '' && (mapping.emptyCells === 'ignore' || field === 'title')) continue;
    if (field === 'title' || field === 'author') {
      if (raw !== before) next[field] = raw;
    } else if (field === 'thumbnail') {
      if (raw === '') next.thumbnail = '';
      else {
        const src = ctx.resolveImage(raw);
        if (!src) {
          warnings.push(`Vignette introuvable dans le projet : « ${raw} » (vignette inchangée)`);
          continue;
        }
        next.thumbnail = src;
      }
    } else if (field === 'content') {
      const blocks = textToBlocks(raw);
      // Images de la fiche : toutes doivent exister, sinon la fiche entière reste inchangée.
      const missing: string[] = [];
      for (const b of blocks) {
        if (b.type !== 'image') continue;
        const src = ctx.resolveImage(b.src);
        if (src) b.src = src;
        else missing.push(b.src);
      }
      if (missing.length) {
        warnings.push(`Image${missing.length > 1 ? 's' : ''} introuvable${missing.length > 1 ? 's' : ''} : ${missing.map((m) => `« ${m} »`).join(', ')} (fiche inchangée)`);
        continue;
      }
      next.content = { ...(work.content ?? {}), blocks };
    }
    const after = fieldText(next, field);
    if (after !== before) changes.push({ field, before, after });
  }
  return { work: next, changes, warnings };
}

/**
 * Le contenu du projet SANS les champs que la synchronisation a le droit de changer :
 * deux vues identiques avant / après prouvent que rien d'autre n'a bougé (ordre des
 * œuvres compris).
 */
export function protectedView(content: { tour?: { works?: TourWork[] } } & Record<string, unknown>): string {
  const copy = structuredClone(content);
  for (const w of copy.tour?.works ?? []) {
    delete (w as Partial<TourWork>).title;
    delete (w as Partial<TourWork>).author;
    delete (w as Partial<TourWork>).thumbnail;
    if (w.content) delete (w.content as Partial<TourWork['content']>).blocks;
  }
  return JSON.stringify(copy);
}
