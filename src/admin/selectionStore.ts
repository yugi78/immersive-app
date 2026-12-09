import { useSyncExternalStore } from 'react';

/**
 * Objet sélectionné, partagé entre l'onglet Scène (liste des objets, réglages d'affichage)
 * et l'onglet Éditeur (placement, calage, tri) : passer de l'un à l'autre garde la sélection.
 */
let selected: string | null = null;
/** Recalage d'un objet en cours de pose : il règle seul ce qui est affiché (objets, carte). */
let aligning = false;
export const setAligning = (on: boolean) => {
  aligning = on;
};
export const isAligning = () => aligning;
const listeners = new Set<() => void>();

type Next = string | null | ((prev: string | null) => string | null);

export function selectObject(next: Next) {
  const id = typeof next === 'function' ? next(selected) : next;
  if (id === selected) return;
  selected = id;
  for (const l of listeners) l();
}

export function useSelectedObject(): [string | null, (next: Next) => void] {
  const id = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => selected,
    () => null,
  );
  return [id, selectObject];
}
