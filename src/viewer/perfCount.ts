/**
 * Compteurs des calculs ponctuels coûteux (ombre recalculée, mélange des sondes, ciel recalculé,
 * texture de tuile reçue…), lus par le panneau de diagnostic `?perf` pour dire ce qui tombe
 * sur une image lente. Une simple addition : sans panneau, rien d'autre ne se passe.
 */
const counts = new Map<string, number>();

export function perfCount(name: string) {
  counts.set(name, (counts.get(name) ?? 0) + 1);
}

/** Valeurs cumulées depuis le chargement. */
export function perfCounts(): ReadonlyMap<string, number> {
  return counts;
}
