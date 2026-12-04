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
}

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
