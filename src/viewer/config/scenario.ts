import { DEFAULT_MAP_MODE, DEFAULT_WALK, type IntroConfig, type MapMode, type ModeId, type ModeTransition, type OrbitMode, type Passage, type PassageId, type ScenarioConfig, type ScenarioPoint, type Shot, type TransitionId, type Vec3, type WalkMode } from './types';
import { normalizeShot, shotFromLoopPoints, zonesOf } from './motion';

/** Parcours enregistré sans ses anciens champs (plans et pastilles, repris dans les zones). */
function withoutLegacy(m: unknown) {
  const { shots: _s, markers: _m, ...rest } = (m ?? {}) as Record<string, unknown>;
  return rest as Partial<import('./types').MotionMode>;
}

/** Modes de l'expérience (libellés du back-office). */
export const MODES: { id: ModeId | 'walk'; label: string; hint: string; soon?: boolean }[] = [
  { id: 'orbit', label: 'Vue extérieure', hint: 'Orbite autour du bâtiment' },
  { id: 'tour', label: 'Visite guidée', hint: 'Œuvre par œuvre' },
  { id: 'motion', label: 'Parcours animé', hint: 'Plans de caméra enchaînés' },
  { id: 'walk', label: 'Au sol', hint: 'Marche dans les zones dessinées' },
];
export const modeLabel = (id: ModeId) => MODES.find((m) => m.id === id)?.label ?? id;

/** Passages entre modes (dans cet ordre dans le back-office). */
export const PASSAGES: { id: PassageId; from: ModeId; to: ModeId; hint: string }[] = [
  { id: 'orbit>tour', from: 'orbit', to: 'tour', hint: 'Bouton « Visite guidée », clic sur une œuvre' },
  { id: 'tour>orbit', from: 'tour', to: 'orbit', hint: 'Bouton du monument (sortie de la visite)' },
];

export const newPassage = (): Passage => ({ kind: 'direct', durationMs: 4000, waypoints: [], look: null, cut: [], cutFade: {} });

/** Fondu par défaut d'une forme sur un trajet (part du trajet). */
export const DEFAULT_FADE = 0.2;
/** Entrée / sortie de la visite : la découpe s'efface entre ces points du trajet d'entrée. */
export const DEFAULT_EDGE_RANGE: [number, number] = [0.96, 1];
/** Transition vers le parcours animé : la découpe sortante s'efface sur la 1re moitié, l'entrante apparaît sur la 2de. */
export const DEFAULT_OUT_RANGE: [number, number] = [0, 0.5];
export const DEFAULT_IN_RANGE: [number, number] = [0.5, 1];
/** Orientation : la caméra tourne sur tout le trajet. */
export const DEFAULT_TURN: [number, number] = [0, 1];

/** Transitions entre modes (dans cet ordre dans le back-office). */
export const TRANSITIONS: { id: TransitionId; from: ModeId; to: ModeId; hint: string }[] = [
  { id: 'orbit>tour', from: 'orbit', to: 'tour', hint: 'Bouton « Visite guidée », clic sur une œuvre' },
  { id: 'tour>orbit', from: 'tour', to: 'orbit', hint: 'Bouton du monument' },
  { id: 'orbit>motion', from: 'orbit', to: 'motion', hint: 'Bouton « Parcours animé »' },
  { id: 'motion>orbit', from: 'motion', to: 'orbit', hint: 'Bouton du monument, fin du parcours' },
  { id: 'motion>tour', from: 'motion', to: 'tour', hint: 'Bouton « Visite guidée » pendant le parcours' },
  { id: 'tour>motion', from: 'tour', to: 'motion', hint: 'Bouton « Parcours animé » pendant la visite' },
];
/** Plages par défaut d'une transition : découpes sortantes, entrantes. */
export function defaultRanges(id: TransitionId): { out: [number, number]; in: [number, number] } {
  switch (id) {
    case 'orbit>tour':
      return { out: DEFAULT_EDGE_RANGE, in: [0.9, 1] };
    case 'motion>tour':
      return { out: DEFAULT_OUT_RANGE, in: [0.9, 1] };
    case 'tour>orbit':
      return { out: [0, 0.1], in: [0, 0.04] };
    default:
      return { out: DEFAULT_OUT_RANGE, in: DEFAULT_IN_RANGE };
  }
}
export const newTransition = (): ModeTransition => ({ outRange: {}, inRange: {}, turn: [...DEFAULT_TURN] as [number, number] });
const defaultTransitions = () => Object.fromEntries(TRANSITIONS.map((t) => [t.id, newTransition()])) as Record<TransitionId, ModeTransition>;
/** Plage parcourue dans l'autre sens (sortie ↔ entrée). */
const reverse = (r: Record<string, [number, number]> | undefined) =>
  Object.fromEntries(Object.entries(r ?? {}).map(([k, [a, b]]) => [k, [Math.round((1 - b) * 1000) / 1000, Math.round((1 - a) * 1000) / 1000] as [number, number]]));

export function defaultScenario(): ScenarioConfig {
  return {
    intro: {
      enabled: false,
      style: 'sky',
      durationMs: 4500,
      startHeightAboveGround: 200,
      startDistance: 350,
      sweepDeg: 70,
      waypoints: [],
      look: null,
      cut: [],
      interruptible: true,
      endAtNext: true,
    },
    loop: { enabled: false, shots: [], cut: [] },
    firstMode: 'orbit',
    orbit: {
      start: { distance: 120, azimuthDeg: 200, elevationDeg: 25 },
      minDistance: 5,
      maxDistance: 600,
      dampingFactor: 0.08,
      groundMargin: 1.5,
      autoRotateSpeed: 0.4,
      idle: { action: 'rotate', afterMs: 4000 },
      cut: [],
    },
    tour: { startWork: 0, workCut: [], transitCut: [], transitFade: {} },
    motion: { enabled: false, zones: [], repeat: true, cut: [], interruptible: true, transition: { durationMs: 3000 }, resumeMs: 4000, timeline: true, captionMs: 3000, dof: false },
    passages: { 'orbit>tour': newPassage(), 'tour>orbit': newPassage() },
    transitions: defaultTransitions(),
    blend: { durationMs: 2500, cut: [], cutFade: {} },
  };
}

/** Boucle d'attente : ancienne forme (points avec durées) → plans. */
type LoopRaw = { enabled?: boolean; shots?: Partial<Shot>[]; points?: ScenarioPoint[]; cut?: string[] };
function loopOf(raw: LoopRaw | undefined): ScenarioConfig['loop'] {
  if (raw?.shots) return { enabled: !!raw.enabled, shots: raw.shots.map(normalizeShot), cut: raw.cut ?? [] };
  const pts = raw?.points ?? [];
  return { enabled: !!raw?.enabled && pts.length >= 3, shots: pts.length ? [shotFromLoopPoints(pts, raw?.cut ?? [])] : [], cut: [] };
}

// ---- Conversion des anciens formats --------------------------------------------------

type Use = Partial<Record<'intro' | 'loop' | 'orbit' | 'transit', string>>;
const ids = (...v: (string | undefined)[]) => v.filter((x): x is string => !!x);

/** Format « étapes reliées » (v2). */
type V2 = {
  first?: string;
  blendMs?: number;
  steps: ({ id: string; kind: string; cut?: string[]; arriveCut?: string[] } & Record<string, unknown>)[];
};
/** Format « intro / boucle / prise en main / inactivité » (v1). */
type V1 = {
  intro?: Record<string, unknown> & { points?: { position: Vec3; target: Vec3 }[] };
  loop?: { enabled?: boolean; points?: ScenarioPoint[] };
  control?: Partial<OrbitMode>;
  idle?: { action?: 'none' | 'rotate' | 'loop'; afterMs?: number };
  blendMs?: number;
};

type Legacy = {
  scenario?: Partial<ScenarioConfig> & Partial<V2> & V1;
  intro?: { durationMs: number; startHeightAboveGround: number; startDistance: number; sweepDeg: number };
  orbit?: { minDistance: number; maxDistance: number; dampingFactor: number; autoRotateSpeed: number; autoRotateResumeDelayMs: number; groundMargin: number };
  camera?: { start?: OrbitMode['start'] };
  cutaway?: { use?: Use & { work?: string }; transitFade?: number };
  /** Ancien réglage de la visite : début de l'extinction de la découpe à l'entrée (0–1). */
  tour?: { cutFadeStart?: number };
};

/** Fondu de chaque forme d'une liste (valeur commune). */
const fadeFor = (ids: string[], f: number) => Object.fromEntries(ids.map((id) => [id, f]));

/**
 * Découpes de la visite et fondus : repris de l'ancien format (cutaway.use, transitFade,
 * tour.cutFadeStart) quand le scénario ne les décrit pas encore.
 */
function withCuts(s: ScenarioConfig, raw: Legacy): ScenarioConfig {
  const use = raw.cutaway?.use ?? {};
  const fade = raw.cutaway?.transitFade ?? DEFAULT_FADE;
  const edgeStart = raw.tour?.cutFadeStart !== undefined ? Math.min(Math.max(raw.tour.cutFadeStart, 0), 0.99) : DEFAULT_EDGE_RANGE[0];
  const t = (raw.scenario?.tour ?? {}) as Partial<ScenarioConfig['tour']> & { edgeFade?: Record<string, number>; edgeRange?: Record<string, [number, number]> };
  // Ancien réglage (part du trajet avant l'arrivée) → plage [1 - part, 1].
  const oldEdge = Object.fromEntries(Object.entries(t.edgeFade ?? {}).map(([k, f]) => [k, [1 - f, 1] as [number, number]]));
  const transitCut = t.transitCut ?? ids(use.transit);
  const b = (raw.scenario?.blend ?? {}) as Partial<ScenarioConfig['blend']>;
  const passages = Object.fromEntries(
    (Object.keys(s.passages) as (keyof ScenarioConfig['passages'])[]).map((k) => {
      const p = s.passages[k];
      return [k, { ...p, cutFade: { ...fadeFor(p.cut, fade), ...p.cutFade } }];
    }),
  ) as ScenarioConfig['passages'];
  // Transitions : réglées par paire de modes ; sinon reprises des anciens réglages (entrée de
  // la visite, transition du parcours animé, la sortie parcourant les mêmes plages à l'envers).
  const rawT = (raw.scenario as { transitions?: Partial<Record<TransitionId, Partial<ModeTransition>>> } | undefined)?.transitions;
  let transitions: Record<TransitionId, ModeTransition>;
  if (rawT) {
    transitions = Object.fromEntries(TRANSITIONS.map(({ id }) => [id, { ...newTransition(), ...rawT[id] }])) as Record<TransitionId, ModeTransition>;
  } else {
    const edge = { ...Object.fromEntries(s.orbit.cut.map((id) => [id, [edgeStart, 1] as [number, number]])), ...oldEdge, ...t.edgeRange };
    const mt = (raw.scenario?.motion as { transition?: { outRange?: Record<string, [number, number]>; inRange?: Record<string, [number, number]> } } | undefined)?.transition;
    transitions = defaultTransitions();
    transitions['orbit>tour'].outRange = edge;
    transitions['tour>orbit'].inRange = reverse(edge);
    transitions['orbit>motion'].outRange = { ...mt?.outRange };
    transitions['orbit>motion'].inRange = { ...mt?.inRange };
    transitions['motion>orbit'].outRange = reverse(mt?.inRange);
    transitions['motion>orbit'].inRange = reverse(mt?.outRange);
  }
  return {
    ...s,
    tour: {
      startWork: s.tour.startWork ?? 0,
      workCut: t.workCut ?? ids(use.work),
      transitCut,
      transitFade: { ...fadeFor(transitCut, fade), ...t.transitFade },
    },
    transitions,
    blend: { ...s.blend, cutFade: { ...fadeFor(s.blend.cut, fade), ...b.cutFade } },
    passages,
  };
}

const pickOrbit = (o: Partial<OrbitMode> | Record<string, unknown>, d: OrbitMode): Omit<OrbitMode, 'idle' | 'cut'> => {
  const x = o as Partial<OrbitMode>;
  return {
    start: { ...d.start, ...x.start },
    minDistance: x.minDistance ?? d.minDistance,
    maxDistance: x.maxDistance ?? d.maxDistance,
    dampingFactor: x.dampingFactor ?? d.dampingFactor,
    groundMargin: x.groundMargin ?? d.groundMargin,
    autoRotateSpeed: x.autoRotateSpeed ?? d.autoRotateSpeed,
  };
};

function fromV2(v: V2): ScenarioConfig {
  const d = defaultScenario();
  const byId = (id: unknown) => v.steps.find((s) => s.id === id);
  const path = v.steps.find((s) => s.kind === 'path');
  const loop = v.steps.find((s) => s.kind === 'loop');
  const control = v.steps.find((s) => s.kind === 'control');
  const tour = v.steps.find((s) => s.kind === 'tour');
  const first = byId(v.first);
  const intro: IntroConfig = path
    ? {
        ...d.intro,
        ...(path as Partial<IntroConfig>),
        enabled: first?.id === path.id,
        cut: path.cut ?? [],
      }
    : d.intro;
  const loopPoints = (loop?.points as ScenarioPoint[] | undefined) ?? [];
  // Premier mode : celui où mène l'intro (ou la première étape).
  const after = first?.kind === 'path' ? byId(first.onEnd) : first?.kind === 'loop' ? byId(first.onTouch) : first;
  const idle = (control?.idle as { action?: string; afterMs?: number } | undefined) ?? {};
  return {
    intro,
    loop: loopOf({ enabled: !!loop && loopPoints.length >= 3 && (first?.id === loop.id || byId(intro.enabled ? path?.onEnd : '')?.id === loop.id), points: loopPoints, cut: loop?.cut ?? [] }),
    firstMode: after?.kind === 'tour' ? 'tour' : 'orbit',
    orbit: control
      ? {
          ...pickOrbit(control, d.orbit),
          idle: { action: idle.action === 'goto' ? 'loop' : idle.action === 'none' ? 'none' : 'rotate', afterMs: idle.afterMs ?? 4000 },
          cut: control.cut ?? [],
        }
      : d.orbit,
    tour: { ...defaultScenario().tour, startWork: (tour?.startWork as number | undefined) ?? 0 },
    motion: d.motion,
    passages: { 'orbit>tour': newPassage(), 'tour>orbit': newPassage() },
    transitions: defaultTransitions(),
    blend: { durationMs: v.blendMs ?? 2500, cut: control?.arriveCut ?? [], cutFade: {} },
  };
}

function fromV1(v1: V1, use: Use): ScenarioConfig {
  const d = defaultScenario();
  const i = v1.intro ?? {};
  const old = i.points;
  const loopOk = !!v1.loop?.enabled && (v1.loop.points?.length ?? 0) >= 3;
  return {
    intro: {
      ...d.intro,
      enabled: !!i.enabled,
      style: (i.kind as IntroConfig['style']) ?? 'sky',
      durationMs: (i.durationMs as number) ?? d.intro.durationMs,
      startHeightAboveGround: (i.startHeightAboveGround as number) ?? d.intro.startHeightAboveGround,
      startDistance: (i.startDistance as number) ?? d.intro.startDistance,
      sweepDeg: (i.sweepDeg as number) ?? d.intro.sweepDeg,
      waypoints: (i.waypoints as Vec3[]) ?? old?.map((x) => x.position) ?? [],
      look: (i.look as Vec3 | null) ?? old?.[0]?.target ?? null,
      endAtNext: (i.endAtHome as boolean) ?? !old?.length,
      interruptible: (i.interruptible as boolean) ?? false,
      cut: ids(use.intro),
    },
    loop: loopOf({ enabled: loopOk, points: v1.loop?.points ?? [], cut: ids(use.loop) }),
    firstMode: 'orbit',
    orbit: {
      ...pickOrbit(v1.control ?? {}, d.orbit),
      idle: { action: v1.idle?.action === 'loop' ? (loopOk ? 'loop' : 'none') : (v1.idle?.action ?? 'rotate'), afterMs: v1.idle?.afterMs ?? 4000 },
      cut: ids(use.orbit),
    },
    tour: defaultScenario().tour,
    motion: d.motion,
    passages: { 'orbit>tour': newPassage(), 'tour>orbit': newPassage() },
    transitions: defaultTransitions(),
    blend: { durationMs: v1.blendMs ?? 2500, cut: ids(use.transit), cutFade: {} },
  };
}

/** Scénario complet d'un projet : le sien (converti des anciens formats au besoin), sinon par défaut. */
export function normalizeScenario(raw: Legacy): ScenarioConfig {
  const extra = raw.scenario as { walk?: Partial<WalkMode>; map?: Partial<MapMode> } | undefined;
  const mm = extra?.map;
  return {
    ...withCuts(normalizeBase(raw), raw),
    walk: { ...DEFAULT_WALK, ...extra?.walk },
    map: { ...DEFAULT_MAP_MODE, ...mm, autoRotate: { ...DEFAULT_MAP_MODE.autoRotate, ...mm?.autoRotate } },
  };
}

function normalizeBase(raw: Legacy): ScenarioConfig {
  const d = defaultScenario();
  const s = raw.scenario;
  if (s && s.orbit && s.passages) {
    const c = s as ScenarioConfig;
    return {
      intro: { ...d.intro, ...c.intro },
      loop: loopOf(c.loop as LoopRaw),
      firstMode: c.firstMode ?? 'orbit',
      orbit: { ...d.orbit, ...c.orbit, start: { ...d.orbit.start, ...c.orbit.start }, idle: { ...d.orbit.idle, ...c.orbit.idle } },
      tour: {
        startWork: c.tour?.startWork ?? d.tour.startWork,
        workCut: c.tour?.workCut ?? d.tour.workCut,
        transitCut: c.tour?.transitCut ?? d.tour.transitCut,
        transitFade: c.tour?.transitFade ?? d.tour.transitFade,
      },
      motion: {
        ...d.motion,
        ...withoutLegacy(c.motion),
        zones: zonesOf(c.motion as Parameters<typeof zonesOf>[0]),
        transition: { durationMs: c.motion?.transition?.durationMs ?? d.motion.transition.durationMs },
      },
      passages: { 'orbit>tour': { ...newPassage(), ...c.passages['orbit>tour'] }, 'tour>orbit': { ...newPassage(), ...c.passages['tour>orbit'] } },
      transitions: d.transitions,
      blend: { ...d.blend, ...c.blend },
    };
  }
  if (s && Array.isArray(s.steps)) return fromV2(s as V2);
  const use = raw.cutaway?.use ?? {};
  if (s) return fromV1(s, use);
  // Format le plus ancien : intro, orbite et vue de départ dans scene.json.
  const { intro, orbit, camera } = raw;
  return fromV1(
    {
      intro: intro ? { ...intro, enabled: true, kind: 'sky', interruptible: false } : undefined,
      control: {
        ...(orbit ? { minDistance: orbit.minDistance, maxDistance: orbit.maxDistance, dampingFactor: orbit.dampingFactor, groundMargin: orbit.groundMargin, autoRotateSpeed: orbit.autoRotateSpeed } : {}),
        ...(camera?.start ? { start: camera.start } : {}),
      },
      idle: { action: 'rotate', afterMs: orbit?.autoRotateResumeDelayMs ?? 4000 },
    },
    use,
  );
}
