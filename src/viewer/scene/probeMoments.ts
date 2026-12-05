/**
 * MÉLANGE DES MOMENTS CAPTURÉS (sondes de lumière), selon la hauteur du soleil.
 *
 * Comme le dégradé de la lumière du ciel : chaque moment est une étape, à la hauteur du soleil
 * de sa capture ; entre deux étapes voisines, fondu doux (sans angle aux étapes) ; au-delà de
 * la plus basse ou de la plus haute, celle-ci seule. Le matin et le soir ont chacun leurs
 * étapes : un moment capturé soleil montant sert au matin, descendant au soir (le soleil n'est
 * pas du même côté : la lumière qui entre non plus). Un moment de l'autre sens ne sert qu'au-delà
 * des moments de ce sens : la nuit en dessous, le plus haut du jour au-dessus ; sans aucun moment
 * dans ce sens, ceux de l'autre sens servent (un coucher seul éclaire aussi le lever).
 * Près du point le plus haut ou le plus bas de la course, matin et soir se mélangent selon la
 * part du lever (comme le dégradé).
 */

export type MomentKey = { elevation: number; rising: boolean };

/** Écart (°) en deçà duquel un moment de l'autre sens reste hors du mélange. */
const GAP = 3;

const smooth =(t: number) => t * t * (3 - 2 * t);

/** Poids des moments pour un sens de course (vrai : matin). */
function branch(keys: readonly MomentKey[], elevation: number, rising: boolean, out: number[]) {
  const own = keys.filter((k) => k.rising === rising).map((k) => k.elevation);
  const lo = Math.min(...own);
  const hi = Math.max(...own);
  const steps: { i: number; e: number }[] = [];
  keys.forEach((k, i) => {
    // Autre sens : seulement nettement hors de la plage de ce sens (ou s'il n'a aucun moment) ;
    // un lever à −0,5° ne s'intercale pas juste sous un coucher à 1°.
    if (own.length && k.rising !== rising && k.elevation > lo - GAP && k.elevation < hi + GAP) return;
    // Deux étapes à la même hauteur : la première seule.
    if (steps.some((s) => Math.abs(s.e - k.elevation) < 1e-3)) return;
    steps.push({ i, e: k.elevation });
  });
  steps.sort((a, b) => a.e - b.e);
  if (!steps.length) return 0;
  if (elevation <= steps[0].e) return (out[steps[0].i] += 1), 1;
  const last = steps[steps.length - 1];
  if (elevation >= last.e) return (out[last.i] += 1), 1;
  let k = 0;
  while (elevation > steps[k + 1].e) k++;
  const t = smooth((elevation - steps[k].e) / (steps[k + 1].e - steps[k].e));
  out[steps[k].i] += 1 - t;
  out[steps[k + 1].i] += t;
  return 1;
}

/**
 * Poids (somme 1) de chaque moment pour le soleil à `elevation` (°), `rising` étant la part
 * du lever (0 : il descend, 1 : il monte). Aucun moment : liste vide.
 */
export function momentWeights(keys: readonly MomentKey[], elevation: number, rising: number) {
  const up = new Array<number>(keys.length).fill(0);
  const down = new Array<number>(keys.length).fill(0);
  if (!keys.length) return up;
  branch(keys, elevation, true, up);
  branch(keys, elevation, false, down);
  return up.map((u, i) => rising * u + (1 - rising) * down[i]);
}
