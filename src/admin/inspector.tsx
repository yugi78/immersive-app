import { useEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './icons';

/**
 * Panneau de droite (inspecteur) : le détail de l'élément choisi dans le volet de gauche
 * (une œuvre, un élément de l'interface, une carte de l'Expérience, un objet 3D…).
 *
 * Un seul propriétaire à la fois : l'élément qui s'ouvre ferme le précédent (`close`).
 * Son contenu est rendu par un portail React : il reste dans l'arbre de son champ
 * (contexte Puck, état local), seule sa place à l'écran change.
 */
type Owner = { id: string; close: () => void };
let owner: Owner | null = null;
let target: HTMLElement | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

/** Identifiant du propriétaire actuel (null : panneau vide). */
export const useInspectorOwner = () => useSyncExternalStore(subscribe, () => owner?.id ?? null);
const useTarget = () => useSyncExternalStore(subscribe, () => target);

/** Ferme ce qui est affiché à droite (bouton du panneau, Échap). */
export function closeInspector() {
  const o = owner;
  owner = null;
  notify();
  o?.close();
}

/**
 * Contenu d'un élément du volet de gauche, affiché à droite tant que `open` est vrai.
 * `close` est appelé quand un autre élément prend la place, ou par le bouton Fermer.
 */
export function Inspect({ id, open, close, title, subtitle, icon, children }: { id: string; open: boolean; close: () => void; title: ReactNode; subtitle?: ReactNode; icon?: ReactNode; children: ReactNode }) {
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!open) return;
    if (owner && owner.id !== id) {
      const prev = owner;
      owner = null;
      prev.close();
    }
    owner = { id, close: () => closeRef.current() };
    notify();
    return () => {
      if (owner?.id === id) {
        owner = null;
        notify();
      }
    };
  }, [open, id]);
  const current = useInspectorOwner();
  const el = useTarget();
  if (!open || current !== id || !el) return null;
  return createPortal(
    <div className="bo-insp__content" key={id}>
      <div className="bo-insp__head">
        {icon && <span className="bo-insp__icon">{icon}</span>}
        <span className="bo-insp__title">
          <b>{title}</b>
          {subtitle && <small>{subtitle}</small>}
        </span>
        <button type="button" className="bo-iconbtn" aria-label="Fermer" title="Fermer" onClick={closeInspector}>
          <Icon.close size={16} />
        </button>
      </div>
      <div className="bo-insp__body">{children}</div>
    </div>,
    el,
  );
}

const EMPTY: Record<string, string> = {
  Expérience: 'Cliquez sur une carte à gauche (intro, boucle d’attente, un mode, une transition) pour la régler ici.',
  Interface: 'Cliquez sur une œuvre, un élément de l’écran ou un bouton créé pour le modifier ici. Astuce : la cible de la barre de l’aperçu sélectionne un élément directement dans la vue.',
  Rendu: 'Les réglages du rendu sont dans le volet de gauche.',
  Outils: 'Cliquez sur un objet ou un matériau dans la liste pour voir ses réglages ici.',
  Scène: 'Cliquez sur un objet ou un matériau dans la liste pour voir ses réglages ici.',
  Éditeur: 'Choisissez un objet dans la liste pour le placer, le caler ou trier ses splats ici.',
};

/** Le panneau lui-même (à droite de l'aperçu). */
export function InspectorPanel({ tab }: { tab: string }) {
  const current = useInspectorOwner();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !owner) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest('input, textarea, select, [contenteditable="true"]')) return;
      closeInspector();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <aside className={`bo-insp${current ? ' has-content' : ''}`} aria-label="Détail de la sélection">
      <div
        className="bo-insp__slot"
        ref={(node) => {
          if (target === node) return;
          target = node;
          notify();
        }}
      />
      {!current && (
        <div className="bo-insp__empty">
          <span className="bo-insp__emptyicon">
            <Icon.layout size={22} />
          </span>
          <b>Détail de la sélection</b>
          <p>{EMPTY[tab] ?? 'Sélectionnez un élément à gauche.'}</p>
        </div>
      )}
    </aside>
  );
}
