/**
 * Synchronisation des œuvres depuis une source externe — types communs.
 *
 * Une SOURCE (CSV aujourd'hui ; tableur Google, API JSON demain) renvoie des LIGNES : des
 * dictionnaires colonne → texte. Le fichier de correspondance du projet
 * (projects/<projet>/sync/mapping.json) dit quelle colonne porte l'identifiant externe et
 * quelle colonne alimente quel champ d'œuvre.
 */

/** Une ligne de la source : nom de colonne → valeur texte. */
export type SourceRow = Record<string, string>;

/** Ce qu'un adaptateur renvoie : les colonnes connues et les lignes. */
export interface SourceData {
  columns: string[];
  rows: SourceRow[];
  /** Description lisible de la source (rapport). */
  label: string;
}

/** Adaptateur d'un type de source. `dir` : dossier sync du projet (chemins relatifs). */
export interface SourceAdapter<C extends SourceConfig = SourceConfig> {
  type: C['type'];
  read(config: C, dir: string): Promise<SourceData>;
}

export interface CsvSourceConfig {
  type: 'csv';
  /** Fichier CSV, relatif au dossier sync du projet. */
  file: string;
  /** Séparateur : 'auto' (« ; » ou « , » selon l'en-tête), ou imposé. */
  delimiter?: 'auto' | ';' | ',' | '\t';
}
/** Autres sources à venir (même interface) : 'google-sheets', 'json-api'. */
export type SourceConfig = CsvSourceConfig;

/** Champs d'une œuvre que la synchronisation peut remplacer (textes et images seulement). */
export const SYNC_FIELDS = ['title', 'author', 'thumbnail', 'content'] as const;
export type SyncField = (typeof SYNC_FIELDS)[number];

export const FIELD_LABELS: Record<SyncField, string> = {
  title: 'Titre',
  author: 'Auteur',
  thumbnail: 'Vignette',
  content: 'Contenu de la fiche',
};

export interface SyncMapping {
  version: 1;
  source: SourceConfig;
  /** Colonne qui porte l'identifiant externe de l'œuvre. */
  key: string;
  /** Champ d'œuvre → colonne de la source. Un champ absent n'est jamais touché. */
  fields: Partial<Record<SyncField, string>>;
  /** Cellule vide : 'ignore' (rien ne change, par défaut) ou 'clear' (le champ est vidé ; le titre jamais). */
  emptyCells: 'ignore' | 'clear';
  /** Préfixe des identifiants attribués par l'export (ex. « PAN » → PAN-001). */
  idPrefix: string;
}

/** Une modification d'un champ, pour le rapport. */
export interface FieldChange {
  field: SyncField;
  before: string;
  after: string;
}
