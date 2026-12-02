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

export async function loadMapping(file: string): Promise<SyncMapping> {
  const raw = await readFile(file, 'utf8').catch(() => {
    throw new Error(`Fichier de correspondance introuvable : ${file} (lancez d'abord l'export)`);
  });
  const m = JSON.parse(raw.replace(/^﻿/, '')) as Partial<SyncMapping>;
  if (m.version !== 1) throw new Error('mapping.json : « version » doit valoir 1');
  if (!m.source || typeof m.source !== 'object' || !m.source.type) throw new Error('mapping.json : « source » manquante');
  if (!m.key || typeof m.key !== 'string') throw new Error('mapping.json : « key » (colonne de l’identifiant externe) manquante');
  const fields = m.fields ?? {};
  for (const [k, v] of Object.entries(fields)) {
    if (!SYNC_FIELDS.includes(k as SyncField)) throw new Error(`mapping.json : champ « ${k} » non synchronisable (possibles : ${SYNC_FIELDS.join(', ')})`);
    if (typeof v !== 'string' || !v) throw new Error(`mapping.json : colonne du champ « ${k} » invalide`);
  }
  return {
    version: 1,
    source: m.source,
    key: m.key,
    fields,
    emptyCells: m.emptyCells === 'clear' ? 'clear' : 'ignore',
    idPrefix: typeof m.idPrefix === 'string' && /^[A-Za-z0-9]{1,12}$/.test(m.idPrefix) ? m.idPrefix : 'OEU',
  };
}
