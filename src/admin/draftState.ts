import { useSyncExternalStore } from 'react';

/**
 * Le back-office a-t-il des modifications de contenu non publiées ? (Renseigné par
 * AdminLayout.) Sert aux outils qui réécrivent content.json (synchronisation des œuvres) :
 * un brouillon ouvert écraserait leur travail à la publication suivante.
 */
let dirty = false;
const listeners = new Set<() => void>();

export function setContentDirty(v: boolean) {
  if (v === dirty) return;
  dirty = v;
  listeners.forEach((l) => l());
}

/** Valeur actuelle (hors React). */
export const contentDirty = () => dirty;

export function useContentDirty() {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    () => dirty,
  );
}

/**
 * Travail qu'un rechargement effacerait : contenu modifié, ni publié ni en cours d'envoi.
 * Le navigateur demande alors confirmation avant de quitter ou de recharger la page.
 */
let unsaved = false;
export const setUnsaved = (v: boolean) => void (unsaved = v);
if (typeof window !== 'undefined')
  window.addEventListener('beforeunload', (e) => {
    if (!unsaved) return;
    e.preventDefault();
    e.returnValue = '';
  });
