import type { MotionMarker, MotionMode, MotionZone, ScenarioPoint, Shot } from './types';

/**
 * Plans animés (boucle d'attente, parcours animé) : une suite de PLANS ; chaque plan est
 * un chemin de caméra (points : position + point regardé), parcouru du premier au
 * dernier point en `durationMs`, selon une COURBE DE VITESSE (cubic-bezier, comme en
 * CSS) ; d'un plan au suivant, la caméra coupe (cut) ou fait un raccord doux.
 */

export type Ease = [number, number, number, number];

/** Courbes toutes faites (libellés du back-office). */
export const EASE_PRESETS: { id: string; label: string; hint: string; value: Ease }[] = [
  { id: 'linear', label: 'Constante', hint: 'Même vitesse du début à la fin', value: [0, 0, 1, 1] },
  { id: 'inout', label: 'Lissée', hint: 'Démarre et s’arrête en douceur', value: [0.42, 0, 0.58, 1] },
  { id: 'in', label: 'Départ lissé', hint: 'Démarre en douceur, arrive lancée', value: [0.42, 0, 1, 1] },
  { id: 'out', label: 'Départ d’un coup', hint: 'Démarre lancée, arrive en douceur', value: [0, 0, 0.58, 1] },
];

export const DEFAULT_EASE: Ease = [0.42, 0, 0.58, 1];

const clamp01 = (x: number) => Math.min(Math.max(x, 0), 1);

/**
 * Courbe cubic-bezier (0,0) → (x1,y1) (x2,y2) → (1,1) : avancement (0–1) en fonction du
 * temps (0–1). Les poignées restent dans le carré (pas de retour en arrière).
 */
export function cubicBezier([x1, y1, x2, y2]: Ease): (t: number) => number {
  x1 = clamp01(x1);
  x2 = clamp01(x2);
  y1 = clamp01(y1);
  y2 = clamp01(y2);
  if (x1 === y1 && x2 === y2) return clamp01;
  const bx = (u: number) => 3 * x1 * u * (1 - u) ** 2 + 3 * x2 * u * u * (1 - u) + u ** 3;
  const by = (u: number) => 3 * y1 * u * (1 - u) ** 2 + 3 * y2 * u * u * (1 - u) + u ** 3;
  const dx = (u: number) => 3 * x1 * (1 - u) ** 2 + 6 * (x2 - x1) * u * (1 - u) + 3 * (1 - x2) * u * u;
  return (t: number) => {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    // Newton, puis dichotomie si la pente est trop faible.
    let u = t;
    for (let i = 0; i < 8; i++) {
      const e = bx(u) - t;
      if (Math.abs(e) < 1e-6) return by(u);
      const d = dx(u);
      if (Math.abs(d) < 1e-6) break;
      u = clamp01(u - e / d);
    }
    let lo = 0;
    let hi = 1;
    u = t;
    for (let i = 0; i < 30; i++) {
      if (bx(u) < t) lo = u;
      else hi = u;
      u = (lo + hi) / 2;
    }
    return by(u);
  };
}

export const newShotId = () => `p-${Math.random().toString(36).slice(2, 8)}`;

export function newShot(name: string): Shot {
  return { id: newShotId(), name, points: [], durationMs: 8000, ease: [...DEFAULT_EASE], enter: 'cut', closed: false, cut: [], ownCut: false };
}

/** Plan complet (valeurs manquantes complétées). */
export function normalizeShot(raw: Partial<Shot>, i: number): Shot {
  const d = newShot(`Plan ${i + 1}`);
  return {
    ...d,
    ...raw,
    id: raw.id || d.id,
    points: (raw.points ?? []).map((p) => ({ position: p.position, target: p.target })),
    ease: Array.isArray(raw.ease) && raw.ease.length === 4 ? (raw.ease.map(Number) as Ease) : d.ease,
    enter: raw.enter === 'blend' ? 'blend' : 'cut',
    closed: !!raw.closed,
    cut: raw.cut ?? [],
    // Ancien format : un plan avec une découpe la gardait pour lui.
    ownCut: raw.ownCut ?? (raw.cut?.length ?? 0) > 0,
  };
}

/** Plans jouables (au moins deux points). */
export const playableShots = (shots: Shot[]) => shots.filter((s) => s.points.length >= 2);

/** Ancienne boucle d'attente (points avec durées) → un plan fermé, à vitesse constante. */
export function shotFromLoopPoints(points: ScenarioPoint[], cut: string[]): Shot {
  return {
    ...newShot('Boucle'),
    points: points.map((p) => ({ position: p.position, target: p.target })),
    durationMs: Math.max(points.reduce((a, p) => a + (p.durationMs || 0), 0), 1000),
    ease: [0, 0, 1, 1],
    closed: true,
    cut,
    ownCut: cut.length > 0,
  };
}

// ---- Zones du parcours animé ----------------------------------------------------------

export const newZoneId = () => `z-${Math.random().toString(36).slice(2, 8)}`;
export const newZone = (name: string): MotionZone => ({ id: newZoneId(), name, image: '', shots: [], markers: [] });

/** Zone complète (valeurs manquantes complétées, plans normalisés, pastilles triées). */
export function normalizeZone(raw: Partial<MotionZone>, i: number): MotionZone {
  return {
    id: raw.id || newZoneId(),
    name: raw.name ?? `Zone ${i + 1}`,
    image: raw.image ?? '',
    shots: (raw.shots ?? []).map(normalizeShot),
    markers: [...(raw.markers ?? [])].map((m: MotionMarker) => ({ id: m.id, work: m.work, t: m.t })).sort((a, b) => a.t - b.t),
  };
}

/**
 * Zones d'un parcours : les siennes, sinon (ancien format, plans et pastilles à la racine
 * du parcours) une seule zone « Parcours » qui les reprend.
 */
export function zonesOf(raw: { zones?: Partial<MotionZone>[]; shots?: Partial<Shot>[]; markers?: MotionMarker[] } | undefined): MotionZone[] {
  if (raw?.zones?.length) return raw.zones.map(normalizeZone);
  if (raw?.shots?.length || raw?.markers?.length) return [normalizeZone({ id: 'z-parcours', name: 'Parcours', shots: raw.shots as Shot[], markers: raw.markers }, 0)];
  return [];
}

/** Zones jouables (au moins un plan jouable). */
export const playableZones = (m: MotionMode) => m.zones.filter((z) => playableShots(z.shots).length > 0);

/** Zone d'identifiant `id`, sinon la première jouable, sinon la première. */
export const zoneOf = (m: MotionMode, id: string | null | undefined) => m.zones.find((z) => z.id === id) ?? playableZones(m)[0] ?? m.zones[0];

/** Œuvres d'une zone (celles qui y ont une pastille), dans l'ordre du parcours. */
export const zoneWorks = (z: MotionZone) => [...new Set([...z.markers].sort((a, b) => a.t - b.t).map((m) => m.work))];
