/**
 * Réglages et catégories du tri automatique des splats (partagés par le serveur et le panneau,
 * sans dépendance à Node).
 */

export const CLASSES = [
  { id: 0, key: 'unclassified', label: 'Non classé', color: [0.62, 0.62, 0.66] },
  { id: 1, key: 'ground', label: 'Sol', color: [0.78, 0.55, 0.3] },
  { id: 2, key: 'low', label: 'Végétation basse', color: [0.85, 0.92, 0.2] },
  { id: 3, key: 'trees', label: 'Arbres', color: [0.05, 0.42, 0.15] },
] as const;

export interface ClassifyParams {
  /** Taille d'une maille du tissu, en mètres (plus petit = suit mieux le relief, plus lent). */
  cell: number;
  /** Raideur du tissu : 1 relief accidenté, 2 terrain ondulé, 3 terrain plat. */
  rigidness: 1 | 2 | 3;
  /** Distance au tissu sous laquelle un point est du sol (m). */
  threshold: number;
  /** Hauteur au-dessus du sol jusqu'à laquelle la végétation est « basse » (m). */
  lowMax: number;
  /** Opacité minimale d'un splat pour accrocher le tissu (les splats presque transparents flottent souvent sous le sol). */
  minOpacity: number;
  /** Nombre de points les plus bas ignorés par maille (bruit isolé sous le sol). */
  ignoreLowest: number;
  /** Indice de vert : les points hors sol moins verts que `greenMin` restent non classés. */
  green: boolean;
  greenMin: number;
  /** Itérations maximales de la simulation. */
  iterations: number;
}

export const DEFAULT_CLASSIFY: ClassifyParams = {
  cell: 1,
  rigidness: 2,
  threshold: 0.4,
  lowMax: 2,
  minOpacity: 0.3,
  ignoreLowest: 2,
  green: false,
  greenMin: 0.04,
  iterations: 500,
};

/** Réglages reçus d'une requête, bornés. */
export function cleanParams(raw: Partial<ClassifyParams> | undefined): ClassifyParams {
  const p = { ...DEFAULT_CLASSIFY, ...(raw ?? {}) };
  const num = (v: unknown, d: number, lo: number, hi: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
  };
  return {
    cell: num(p.cell, DEFAULT_CLASSIFY.cell, 0.1, 5),
    rigidness: Math.round(num(p.rigidness, 2, 1, 3)) as 1 | 2 | 3,
    threshold: num(p.threshold, DEFAULT_CLASSIFY.threshold, 0.05, 5),
    lowMax: num(p.lowMax, DEFAULT_CLASSIFY.lowMax, 0.2, 20),
    minOpacity: num(p.minOpacity, DEFAULT_CLASSIFY.minOpacity, 0, 0.99),
    ignoreLowest: Math.round(num(p.ignoreLowest, DEFAULT_CLASSIFY.ignoreLowest, 0, 20)),
    green: !!p.green,
    greenMin: num(p.greenMin, DEFAULT_CLASSIFY.greenMin, -1, 1),
    iterations: Math.round(num(p.iterations, DEFAULT_CLASSIFY.iterations, 50, 3000)),
  };
}
