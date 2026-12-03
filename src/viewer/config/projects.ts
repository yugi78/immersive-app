import { normalizeCutaway } from './cutaway';
import { normalizeDesign } from './design';
import { normalizeScenario } from './scenario';
import type { SceneConfig } from './types';

/**
 * Registre des projets : chaque dossier projects/<slug>/ (scene.json + content.json).
 * Utilisé au build (pages) et par le back-office. Le site public n'embarque pas ce
 * registre : chaque page transmet au viewer la seule configuration de son projet.
 */
type Json = Record<string, unknown>;
const sceneFiles = import.meta.glob<Json>('/projects/*/scene.json', { eager: true, import: 'default' });
const contentFiles = import.meta.glob<Json>('/projects/*/content.json', { eager: true, import: 'default' });
const slugOf = (path: string) => /\/projects\/([^/]+)\//.exec(path)?.[1] ?? '';

/** Fusionne structure + contenu d'un projet (sans le numéro de version du contenu). */
function merge(scene: Json, content: Json | undefined) {
  const { version: _version, ...rest } = content ?? {};
  const all = { ...scene, ...rest };
  const name = (scene.project as { title?: string; name?: string } | undefined) ?? {};
  // Écran de démarrage : désactivé par défaut, titre du projet.
  const start = { enabled: false, title: name.title ?? name.name ?? '', description: '', image: '', button: 'Entrer', ...(all.start as object | undefined) };
  // Focale réglée dans le contenu (Rendu › Caméra) : remplace celle de la structure.
  const lens = rest.lens as { fov?: number } | undefined;
  const camera = { ...(scene.camera as object), ...(typeof lens?.fov === 'number' ? { fov: lens.fov } : {}) };
  return { ...all, camera, scenario: normalizeScenario(all), start, cutaway: normalizeCutaway(all.cutaway as Parameters<typeof normalizeCutaway>[0]), design: normalizeDesign(all.design as Parameters<typeof normalizeDesign>[0]) } as unknown as SceneConfig;
}

/** Configuration complète de chaque projet (structure + contenu), par identifiant (slug). */
export const PROJECTS: Record<string, SceneConfig> = Object.fromEntries(
  Object.entries(sceneFiles)
    .map(([path, scene]) => {
      const slug = slugOf(path);
      return [slug, merge(scene, contentFiles[`/projects/${slug}/content.json`])] as const;
    })
    .sort(([a], [b]) => a.localeCompare(b)),
);

/** Identifiants des projets, dans l'ordre alphabétique. */
export const PROJECT_SLUGS = Object.keys(PROJECTS);

/** Configuration d'un projet ; erreur explicite s'il n'existe pas. */
export function projectConfig(slug: string): SceneConfig {
  const cfg = PROJECTS[slug];
  if (!cfg) throw new Error(`Projet inconnu : « ${slug} » (dossiers : ${PROJECT_SLUGS.join(', ')})`);
  return cfg;
}

/** Projet par défaut (le premier) : repli quand aucun projet n'est précisé. */
export const defaultConfig: SceneConfig = PROJECTS.pantheon ?? PROJECTS[PROJECT_SLUGS[0]];
