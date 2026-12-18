import type { Vec3 } from './types';

/**
 * OBJETS 3D D'UNE VUE DE LA CARTE (outliner du back-office, par plan) : repère du point de
 * focus et sa boussole, traits du vent, flèche du vent, courbe de la qualité de l'air, icônes.
 * Chacun peut être masqué sur écran large et/ou mobile, placé et dimensionné (gizmo).
 */
export type Map3dKind = 'compass' | 'wind' | 'arrow' | 'air' | 'icon';
export interface Map3dItem {
  /** 'compass' | 'wind' | 'arrow' | 'air' pour les objets de base ; « i-… » pour une icône. */
  id: string;
  kind: Map3dKind;
  /** Nom dans l'outliner (icônes). */
  name?: string;
  hideDesktop?: true;
  hideMobile?: true;
  /** Position dans la scène ; absente : place d'origine (calculée). Repère : toujours au point de focus. */
  pos?: Vec3;
  /**
   * Taille : en pixels à l'écran (repère, flèche, icône) ; en mètres (vent : rayon de la zone ;
   * air : largeur de la courbe). Absente : taille d'origine.
   */
  size?: number;
  /** Courbe de l'air : rotation X, Y, Z (degrés) ; absente : face à la vue de départ du plan. */
  rot?: Vec3;
  /** Couleur des styles (identifiant) : vent, flèche, icône. */
  color?: string;
  /** Icône : SVG (bibliothèque Lucide ou personnalisée). */
  svg?: string;
  /** Icône posée à plat (à l'horizontale) ; sinon face à la vue. Toujours lisible (tournée vers la vue). */
  flat?: true;
}

export const MAP3D_NAMES: Record<Exclude<Map3dKind, 'icon'>, string> = {
  compass: 'Repère du point de focus et boussole',
  wind: 'Traits du vent',
  arrow: 'Flèche du vent (direction, vitesse)',
  air: 'Qualité de l’air (trois derniers mois)',
};
/** Tailles d'origine (px ou m, voir Map3dItem.size) ; vent et air : selon le site (null). */
export const MAP3D_SIZE: Record<Map3dKind, number | null> = { compass: 34, wind: null, arrow: 26, air: null, icon: 32 };

/** Objets d'une vue sans liste propre : les quatre de base (l'air masqué sur mobile). */
export function map3dDefaults(): Map3dItem[] {
  return [
    { id: 'compass', kind: 'compass' },
    { id: 'wind', kind: 'wind' },
    { id: 'arrow', kind: 'arrow' },
    { id: 'air', kind: 'air', hideMobile: true },
  ];
}
/** Objets 3D d'une vue (sa liste, sinon ceux d'origine). */
export const map3dOf = (v: { objects3d?: Map3dItem[] } | undefined) => v?.objects3d ?? map3dDefaults();
