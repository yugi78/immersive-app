/**
 * Réglages du tuilage du scan (partagés entre le back-office, l'API et le calcul).
 * Seul import : normals.ts (sans dépendance), ce fichier est aussi lu par le navigateur.
 */
import { DEFAULT_NORMAL_ANGLE, type NormalMode } from '../normals.ts';

export type TileTextureMode = 'jpeg' | 'webp' | 'etc1s' | 'uastc';

export interface TilerOptions {
  /** GLB source du scan, relatif à public/projects/<projet>/models/ (src/… : fichier d'origine, non optimisé). */
  source: string;
  /** Dossier de sortie, relatif à public/projects/<projet>/models/. */
  output: string;
  /** Réduction de l'atlas source (1 = taille d'origine, 2 = moitié…). */
  downscale: number;
  /** Nombre de tuiles. */
  tiles: number;
  /** Marge entre îlots (px). */
  margin: number;
  /** Pas de la grille de rangement (px) : 1 exact et lent, 2 conseillé. */
  cell: number;
  /** Rotations des îlots par quart de tour. */
  rotate: boolean;
  /** Largeur des textures de tuile (px) ; la hauteur s'ajuste au contenu (au plus la largeur). */
  width: number;
  /** Niveaux produits (largeurs en px, la plus petite est chargée au départ). */
  levels: number[];
  textures: TileTextureMode;
  /** JPEG / WebP 1–100 ; ETC1S 1–255 ; UASTC 0–3. */
  quality: number;
  /** ETC1S : effort 0–6. */
  effort: number;
  /** Compression meshopt de la géométrie. */
  meshopt: boolean;
  /** Normales (éclairage), calculées sur le scan entier avant découpe : pas de couture entre tuiles. */
  normals: NormalMode;
  /** Mode « angle » : seuil (degrés) au-delà duquel une arête reste vive. */
  normalAngle: number;
  /** Calculs en parallèle (0 = tous les cœurs). */
  jobs: number;
}

export const DEFAULT_TILER: TilerOptions = {
  source: 'scan_hd.glb',
  output: 'scan_tiles',
  downscale: 2,
  tiles: 80,
  margin: 4,
  cell: 2,
  rotate: true,
  width: 2048,
  levels: [256, 2048],
  textures: 'etc1s',
  quality: 192,
  effort: 4,
  meshopt: true,
  normals: 'smooth',
  normalAngle: DEFAULT_NORMAL_ANGLE,
  jobs: 0,
};

/** Événements de progression (une ligne JSON par événement sur la sortie du calcul). */
export type TilerEvent =
  | { type: 'step'; label: string }
  | { type: 'log'; message: string }
  | { type: 'progress'; done: number; total: number }
  | { type: 'tile'; id: string; width: number; height: number; fill: number; islands: number; triangles: number; bytes: number }
  | { type: 'done'; seconds: number; manifest: string; summary: TilerSummary }
  | { type: 'error'; message: string };

export interface TilerSummary {
  tiles: number;
  triangles: number;
  /** Remplissage moyen (surface de triangles / surface de texture). */
  fill: number;
  /** Pixels de texture au niveau maximal (Mpx). */
  megapixels: number;
  /** Poids total des fichiers (octets). */
  bytes: number;
  textures: TileTextureMode;
  levels: number[];
  /** Durée du calcul (s). */
  seconds?: number;
}
