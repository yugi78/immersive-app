import { useSyncExternalStore } from 'react';
import { normalizeScene, type LightingDef, type MaterialDef, type SceneObject } from '../viewer/config/scene-model';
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
}
export type SaveStatus = { kind: 'ok' | 'error' | 'busy'; text: string } | null;

const initial = (): Structure => {
  const m = normalizeScene(activeProject().cfg as unknown as Parameters<typeof normalizeScene>[0]);
  return { objects: structuredClone(m.objects), materials: structuredClone(m.materials), lighting: structuredClone(m.lighting) };
};

let state: Structure | null = null;
let saved = '';
let status: SaveStatus = null;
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
export async function saveStructure() {
  const body = ensure();
  status = { kind: 'busy', text: 'Enregistrement…' };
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
    status = { kind: 'ok', text: 'Structure enregistrée · rechargement de l’aperçu…' };
  } catch (err) {
    status = { kind: 'error', text: err instanceof Error ? err.message : String(err) };
  }
  emit();
}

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
