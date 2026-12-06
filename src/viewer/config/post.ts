/**
 * POST-TRAITEMENT (onglet Rendu, content.json → section `post`) : exposition, tone mapping,
 * bloom, occlusion ambiante (AO) optionnelle, qualité.
 *
 * Valeurs par défaut neutres : exposition 1, sans tone mapping, sans bloom ni AO → le rendu
 * reste exactement celui d'avant (rendu direct, aucune passe en plus).
 */
export type ToneMappingId = 'none' | 'aces' | 'agx' | 'neutral' | 'reinhard';
/** Qualité : auto = basse sur mobile, haute sur ordinateur. */
export type QualityId = 'auto' | 'high' | 'low';

export interface PostConfig {
  /** Exposition globale (multiplie toute l'image avant le tone mapping). */
  exposure: number;
  toneMapping: ToneMappingId;
  bloomEnabled: boolean;
  /** Luminance à partir de laquelle un pixel brille (1 = blanc ; au-dessus : HDR, lampes, vitres). */
  bloomThreshold: number;
  /** Force du halo. */
  bloomStrength: number;
  /** Étendue du halo (0 : serré, 1 : large). */
  bloomRadius: number;
  /** Occlusion ambiante (coins et contacts assombris) : désactivée par défaut, la texture en contient déjà. */
  aoEnabled: boolean;
  aoIntensity: number;
  /** Rayon de recherche (m). */
  aoRadius: number;
  quality: QualityId;
  /**
   * ATMOSPHÈRE : air chargé (brume, poussière) entre la caméra et chaque surface, plus dense
   * près du sol. Coupée par défaut. Éclairée par l'environnement, par le soleil (éclat autour
   * de lui) et, dans la forme des sondes, par la lumière des sondes.
   */
  atmoEnabled: boolean;
  /** Densité au niveau de référence (par mètre : 0,01 → l'air cache la moitié de l'image à ~70 m). */
  atmoDensity: number;
  /** Niveau de référence (m, au-dessus du sol du Panthéon) où la densité vaut `atmoDensity`. */
  atmoHeight: number;
  /** Décroissance avec l'altitude (par mètre ; 0 : densité uniforme). */
  atmoFalloff: number;
  /** Couleur de l'air (albédo : sa teinte sous la lumière de l'environnement). */
  atmoColor: string;
  /** Force de l'éclat de l'air vers le soleil (0 : aucun). */
  atmoSunGlow: number;
  /** Concentration de l'éclat autour du soleil (0 : uniforme ; 0,9 : serré). */
  atmoSunFocus: number;
  /** Part de la lumière des sondes dans la couleur de l'air à l'intérieur (0 : couleur seule). */
  atmoProbeTint: number;
  /** Distance maximale de l'air (m), pour le ciel et le lointain. */
  atmoMaxDistance: number;
  /**
   * RAIS DE SOLEIL dans la boîte des sondes (force ; 0 : aucun) : l'air n'y est éclairé par le
   * soleil que là où il arrive (fenêtres, oculus), d'après la carte d'ombre. Il faut les
   * sondes et l'ombre du soleil.
   */
  atmoShafts: number;
  /**
   * HALOS des lumières ponctuelles : l'air autour de chaque lampe s'éclaire (indépendant de
   * l'atmosphère). Limités à la portée de la lampe (ou au rayon ci-dessous), et effacés quand la
   * lampe est cachée derrière un mur.
   */
  haloEnabled: boolean;
  /** Densité de l'air autour des lampes (force du halo). */
  haloDensity: number;
  /** Rayon maximal du halo (m) ; la portée de chaque lampe le limite aussi. */
  haloRadius: number;
}

/**
 * Comparaison (onglet Outils du back-office, jamais enregistrée) : coupe un effet pour juger
 * de son apport. `true` = effet coupé.
 */
export interface PostCompare {
  atmo: boolean;
  atmoHeight: boolean;
  atmoSun: boolean;
  atmoProbes: boolean;
  atmoShafts: boolean;
  halos: boolean;
  bloom: boolean;
  ao: boolean;
}
export const NO_COMPARE: PostCompare = { atmo: false, atmoHeight: false, atmoSun: false, atmoProbes: false, atmoShafts: false, halos: false, bloom: false, ao: false };

export const DEFAULT_POST: PostConfig = {
  exposure: 1,
  toneMapping: 'none',
  bloomEnabled: false,
  bloomThreshold: 1,
  bloomStrength: 0.4,
  bloomRadius: 0.5,
  aoEnabled: false,
  aoIntensity: 0.3,
  aoRadius: 1.5,
  quality: 'auto',
  atmoEnabled: false,
  atmoDensity: 0.004,
  atmoHeight: 0,
  atmoFalloff: 0.03,
  atmoColor: '#d6dce6',
  atmoSunGlow: 1,
  atmoSunFocus: 0.7,
  atmoProbeTint: 1,
  atmoMaxDistance: 1500,
  atmoShafts: 1,
  haloEnabled: false,
  haloDensity: 0.05,
  haloRadius: 8,
};

export const TONE_MAPPINGS: [ToneMappingId, string][] = [
  ['none', 'Aucun (rendu actuel)'],
  ['aces', 'ACES Filmic (cinéma, contrasté)'],
  ['agx', 'AgX (doux, couleurs fidèles)'],
  ['neutral', 'Neutre Khronos (le plus fidèle)'],
  ['reinhard', 'Reinhard (simple)'],
];
export const QUALITIES: [QualityId, string][] = [
  ['auto', 'Automatique (basse sur mobile)'],
  ['high', 'Haute'],
  ['low', 'Basse'],
];

export const normalizePost = (p?: Partial<PostConfig>): PostConfig => ({ ...DEFAULT_POST, ...p });

/** Qualité basse effective (réglage, ou automatique sur mobile). */
export const lowQuality = (q: QualityId, mobile: boolean) => q === 'low' || (q === 'auto' && mobile);
