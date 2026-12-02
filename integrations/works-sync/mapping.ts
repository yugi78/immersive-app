/** Fichier de correspondance du projet : projects/<projet>/sync/mapping.json. */
import { readFile } from 'node:fs/promises';
import { SYNC_FIELDS, type SyncField, type SyncMapping } from './types.ts';

export const defaultMapping = (idPrefix: string): SyncMapping => ({
  version: 1,
  source: { type: 'csv', file: 'oeuvres.csv', delimiter: 'auto' },
  key: 'id_externe',
  fields: { title: 'titre', author: 'auteur', thumbnail: 'vignette', content: 'contenu' },
  emptyCells: 'ignore',
  idPrefix,
});

/** Mapping vérifié (fichier ou back-office) ; erreur lisible sinon. */
export function checkMapping(raw: unknown): SyncMapping {
  const m = (raw ?? {}) as Partial<SyncMapping>;
  if (m.version !== 1) throw new Error('mapping : « version » doit valoir 1');
  if (!m.source || typeof m.source !== 'object' || !m.source.type) throw new Error('mapping : « source » manquante');
  if (m.source.type !== 'csv') throw new Error(`mapping : source « ${m.source.type} » pas encore prise en charge (csv)`);
  if (typeof m.source.file !== 'string' || !m.source.file) throw new Error('mapping : fichier de la source manquant');
  const delimiter = ['auto', ';', ',', '\t'].includes(m.source.delimiter as string) ? m.source.delimiter : 'auto';
  if (!m.key || typeof m.key !== 'string') throw new Error('mapping : colonne de l’identifiant externe manquante');
  const fields: Partial<Record<SyncField, string>> = {};
  for (const [k, v] of Object.entries(m.fields ?? {})) {
    if (!SYNC_FIELDS.includes(k as SyncField)) throw new Error(`mapping : champ « ${k} » non synchronisable (possibles : ${SYNC_FIELDS.join(', ')})`);
    if (v === '' || v == null) continue;
    if (typeof v !== 'string') throw new Error(`mapping : colonne du champ « ${k} » invalide`);
    if (v === m.key) throw new Error(`mapping : la colonne de l’identifiant ne peut pas alimenter « ${k} »`);
    fields[k as SyncField] = v;
  }
  return {
    version: 1,
    source: { type: 'csv', file: m.source.file, delimiter },
    key: m.key,
    fields,
    emptyCells: m.emptyCells === 'clear' ? 'clear' : 'ignore',
    idPrefix: typeof m.idPrefix === 'string' && /^[A-Za-z0-9]{1,12}$/.test(m.idPrefix) ? m.idPrefix : 'OEU',
  };
}

export async function loadMapping(file: string): Promise<SyncMapping> {
  const raw = await readFile(file, 'utf8').catch(() => {
    throw new Error('Fichier de correspondance introuvable (créez la base ou enregistrez la correspondance)');
  });
  return checkMapping(JSON.parse(raw.replace(/^﻿/, '')));
}
