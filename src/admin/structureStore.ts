import { useSyncExternalStore } from 'react';
import { normalizeScene, type LightingDef, type MaterialDef, type GeoDef, type NavigationDef, type RenderMode, type SceneObject } from '../viewer/config/scene-model';
import { activeProject } from './project';

/**
 * STRUCTURE de la scène en cours d'édition (scene.json : objets, matériaux, éclairage),
 * partagée par l'onglet Outils (outliner) et l'onglet Expérience (timelines, heures) :
 * une seule copie, un seul enregistrement. Administration complète (locale) uniquement.
 */
export interface Structure {
  objects: SceneObject[];
  materials: Record<string, MaterialDef>;
  lighting: LightingDef | undefined;
  /** Mode de rendu (absent : selon la présence de nuages de splats). */
  renderMode?: RenderMode;
  /** Zones de marche (déplacement au sol). */
  navigation?: NavigationDef;
  /** Géoréférencement de la scène. */
  geo?: GeoDef;
}
export type SaveStatus = { kind: 'ok' | 'error' | 'busy'; text: string } | null;

const initial = (): Structure => {
  const m = normalizeScene(activeProject().cfg as unknown as Parameters<typeof normalizeScene>[0]);
  return { objects: structuredClone(m.objects), materials: structuredClone(m.materials), lighting: structuredClone(m.lighting), renderMode: m.renderMode, navigation: structuredClone(m.navigation), geo: structuredClone(m.geo) };
};

let state: Structure | null = null;
let saved = '';
let status: SaveStatus = null;
/** Enregistrement envoyé : le serveur recharge la page juste après l'écriture (pas d'alerte). */
let sent = false;
let snapshot: { state: Structure; dirty: boolean; status: SaveStatus } | null = null;
const listeners = new Set<() => void>();

function ensure() {
  if (!state) {
    state = initial();
    saved = JSON.stringify(state);
  }
  return state;
}
function emit() {
  snapshot = null;
  for (const l of listeners) l();
}
function get() {
  if (!snapshot) {
    const s = ensure();
    snapshot = { state: s, dirty: JSON.stringify(s) !== saved, status };
  }
  return snapshot;
}

export function setStructure(next: Structure | ((s: Structure) => Structure)) {
  state = typeof next === 'function' ? next(ensure()) : next;
  if (status?.kind !== 'busy') status = null;
  emit();
}
/** Raccourci : modifie l'éclairage. */
export const setLighting = (fn: (l: LightingDef | undefined) => LightingDef | undefined) => setStructure((s) => ({ ...s, lighting: fn(s.lighting) }));

/** Enregistre scene.json (le serveur de dev recharge ensuite l'aperçu). */
export async function saveStructure(): Promise<boolean> {
  const body = ensure();
  status = { kind: 'busy', text: 'Enregistrement…' };
  sent = true;
  emit();
  try {
    const res = await fetch(`/__admin/scene-structure?project=${encodeURIComponent(activeProject().slug)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const json = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
    saved = JSON.stringify(body);
    // Si le rechargement ne vient pas, les modifications suivantes redeviennent protégées.
    setTimeout(() => (sent = false), 4000);
    status = { kind: 'ok', text: 'Structure enregistrée · rechargement de l’aperçu…' };
    emit();
    return true;
  } catch (err) {
    status = { kind: 'error', text: err instanceof Error ? err.message : String(err) };
    sent = false;
    emit();
    return false;
  }
}

/** Structure modifiée depuis le dernier enregistrement (false si jamais ouverte). */
export const structureDirty = () => !!state && JSON.stringify(state) !== saved;

// Quitter la page avec une structure non enregistrée : le navigateur demande confirmation.
if (typeof window !== 'undefined')
  window.addEventListener('beforeunload', (e) => {
    if (sent || !structureDirty()) return;
    e.preventDefault();
    e.returnValue = '';
  });

export function useStructure() {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    get,
    get,
  );
}
