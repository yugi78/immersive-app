/** Réglages de l’import de splats, partagés entre le serveur de dev et le back-office (sans dépendance Node). */

export type SplatPreset = 'mobile' | 'equilibre' | 'qualite';
export interface SplatImportOptions {
  /** Fichier source, relatif à models/ (ex. « src/sol.ply »). */
  source: string;
  /** Nom du dossier de sortie et de l'objet (déduit de la source si absent). */
  name?: string;
  objectName?: string;
  /** Objet splat existant dont le fichier est remplacé. */
  replace?: string;
  preset: SplatPreset;
  /** Arbre de détail : « quality » (bhatt-lod, recommandé) ou « quick » (tiny-lod, plus rapide). */
  method: 'quality' | 'quick';
  /** Continue malgré des splats invalides (retirés). */
  skipValidate?: boolean;
  /**
   * Avec `replace` : placement de l'objet (position, rotation, échelle) intégré aux splats avant
   * la conversion ; le nuage placé est gardé dans models/src/<nom>.ply et l'objet revient à zéro.
   */
  bake?: boolean;
}

/**
 * Préréglages. Les couleurs selon l'angle (harmoniques sphériques) pèsent jusqu'à 3/4 des
 * données d'un splat : les couper allège le téléchargement et la mémoire des téléphones,
 * pour un changement souvent peu visible (lumière déjà dans la capture).
 */
export const SPLAT_PRESETS: Record<SplatPreset, { name: string; hint: string; maxSh: number; clusterSh: boolean }> = {
  mobile: { name: 'Mobile (recommandé)', hint: 'Sans couleurs selon l’angle : le plus léger à télécharger et en mémoire.', maxSh: 0, clusterSh: false },
  equilibre: { name: 'Équilibré', hint: 'Couleurs selon l’angle simples (degré 1), compressées en dictionnaire.', maxSh: 1, clusterSh: true },
  qualite: { name: 'Qualité', hint: 'Couleurs selon l’angle complètes (degré 3), compressées : reflets fidèles, fichiers plus lourds.', maxSh: 3, clusterSh: true },
};

export const SPLAT_EXT = /\.(ply|spz|splat|ksplat|sog)$/i;
