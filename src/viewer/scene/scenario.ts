import { CatmullRomCurve3, MathUtils, Matrix4, PerspectiveCamera, Quaternion, Vector3 } from 'three';
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { OrbitMode, PassageId, ScenarioConfig, Shot, TransitionId } from '../config/types';
import { cubicBezier, playableShots, zoneOf } from '../config/motion';
import { easeInOut, Path } from '../tour/path';
import { createIntro } from './intro';
import type { SceneReference } from './reference';

/**
 * Scénario de l'expérience (content.json → scenario) :
 *
 *   ACCUEIL   intro → boucle d'attente → premier mode, une fois (raccords doux entre eux)
 *   MODES     vue extérieure (orbite) ou visite guidée ; le visiteur en change avec les
 *             boutons de l'interface
 *   PASSAGES  orbite → visite et visite → orbite : mouvement standard (raccord, entrée
 *             ou sortie de la visite) ou trajet point par point
 *
 * Toucher pendant l'intro (si interruptible) ou la boucle d'attente mène au premier mode
 * (la vue extérieure démarre SUR PLACE : sa cible glisse vers le focus). En vue
 * extérieure, l'inactivité déclenche la rotation automatique ou la boucle d'attente.
 */

export type ScenarioState = 'intro' | 'blend' | 'loop' | 'motion' | 'passage' | 'control' | 'paused';
/** Partie de l'expérience en cours (découpe, back-office). */
export type ScenarioPart = 'intro' | 'loop' | 'motion' | 'motion>in' | 'motion>out' | 'orbit' | 'tour' | PassageId | 'blend' | 'walk';
/**
 * Transition entre deux modes : découpes du mode d'origine (sortantes) et du mode
 * d'arrivée (entrantes), avancement de 0 (départ) à 1 (arrivée). Les plages de chaque
 * découpe sont celles de la transition (`scenario.transitions[id]`).
 */
export interface CutMix {
  id: TransitionId;
  out: string[];
  in: string[];
  along: number;
}
/** Transition en cours ou à venir : origine>arrivée et découpes de chaque côté. */
export interface ModeTx {
  id: TransitionId;
  out: string[];
  in: string[];
}
/** Suite de plans : boucle d'attente ou parcours animé. */
export type SequenceKind = 'loop' | 'motion';

const v3 = (p: readonly number[]) => new Vector3(p[0], p[1], p[2]);
const lookQuat = (from: Vector3, target: Vector3, up: Vector3) =>
  new Quaternion().setFromRotationMatrix(new Matrix4().lookAt(from, target, up));

/** Vue de départ de la vue extérieure, autour du focus. */
/** Courbes de vitesse de la descente au sol et de la remontée. */
const WALK_EASES: Record<string, (x: number) => number> = {
  linear: (x) => x,
  in: (x) => x * x * x,
  out: (x) => 1 - (1 - x) ** 3,
  inOut: (x) => (x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2),
};
export function homePose(orbit: Pick<OrbitMode, 'start'>, focus: Vector3) {
  const az = MathUtils.degToRad(orbit.start.azimuthDeg);
  const el = MathUtils.degToRad(orbit.start.elevationDeg);
  const position = new Vector3(Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az))
    .multiplyScalar(orbit.start.distance)
    .add(focus);
  return { position, target: focus.clone() };
}

/**
 * Chemin d'un plan : positions et points regardés sur deux splines Catmull-Rom, avancés
 * ensemble (mêmes points aux mêmes instants). La position avance à vitesse constante le
 * long du chemin, modulée par la courbe de vitesse du plan.
 */
export function createShotCurve(shot: Shot) {
  const pos = shot.points.map((p) => v3(p.position));
  const tgt = shot.points.map((p) => v3(p.target));
  const closed = shot.closed && pos.length >= 3;
  const posCurve = new CatmullRomCurve3(pos, closed, 'centripetal');
  posCurve.arcLengthDivisions = 400;
  const tgtCurve = new CatmullRomCurve3(tgt, closed, 'centripetal');
  const length = pos.length >= 2 ? posCurve.getLength() : 0;
  const ease = cubicBezier(shot.ease);
  return {
    length,
    /** Pose à la fraction `k` (0–1) de la durée du plan. */
    at(k: number, outPos: Vector3, outTgt: Vector3) {
      if (pos.length < 2) {
        outPos.copy(pos[0] ?? outPos);
        outTgt.copy(tgt[0] ?? outTgt);
        return;
      }
      const u = ease(Math.min(Math.max(k, 0), 1));
      // Caméra immobile (panoramique sur place) : pas de longueur, avancement direct.
      const t = length > 1e-3 ? posCurve.getUtoTmapping(u, 0) : u;
      posCurve.getPoint(t, outPos);
      tgtCurve.getPoint(t, outTgt);
    },
  };
}

interface Options {
  /** Ouvre la carte (premier mode « carte »). */
  openMap?: () => void;
  camera: PerspectiveCamera;
  dom: HTMLElement;
  controls: OrbitControls;
  reference: SceneReference;
  config: () => ScenarioConfig;
  /** Visite, carte ou vol libre en cours : l'inactivité ne déclenche rien. */
  busy: () => boolean;
  /** Back-office : vue extérieure immédiate (pas d'accueil), pas de boucle sur inactivité hors aperçu. */
  skip?: boolean;
  /** Vol libre du back-office en cours (l'orbite reste alors coupée). */
  flying?: () => boolean;
  /** Visite guidée : démarrer sur une œuvre (entrée animée depuis la caméra), sortie animée, arrêt immédiat. */
  tour: { start(work: number, from?: Vector3, enterMs?: number): void; stop(exitMs?: number): void; cancel(): void; jump(work: number): void; readonly active: boolean };
  /** Réglages de l'orbite (distances, rotation…). */
  applyOrbit: (o: OrbitMode) => void;
  /** Appelé une fois, quand le visiteur peut agir (fin ou interruption de l'accueil). */
  onReady: () => void;
}

export function createScenario(o: Options) {
  const { camera, controls, reference } = o;
  let state: ScenarioState = 'control';
  let part: ScenarioPart = 'orbit';
  let ready = false;
  /** Point regardé pendant un trajet, une boucle ou un raccord (découpe, mise au point). */
  const lookTarget = reference.focus.clone();
  /** Back-office : la boucle d'attente sur inactivité n'a lieu que pendant un aperçu. */
  let previewing = !o.skip;
  /** Boucle d'attente lancée par l'inactivité : un geste ramène à la vue extérieure (et non au premier mode). */
  let loopFromIdle = false;

  let sky: ReturnType<typeof createIntro> | null = null;
  let way: { path: Path; look: Vector3; nextLook: Vector3 | null; duration: number; time: number; done: () => void } | null = null;
  /** Suite de plans en cours (boucle d'attente ou parcours animé). */
  let seq: {
    kind: SequenceKind;
    shots: Shot[];
    index: number;
    curve: ReturnType<typeof createShotCurve>;
    duration: number;
    time: number;
    repeat: boolean;
    onEnd: () => void;
  } | null = null;
  /** Suite en cours, y compris pendant un raccord entre deux plans. */
  let seqKind: SequenceKind | null = null;
  /**
   * Parcours animé : regard libre (geste). Le parcours s'arrête, le visiteur tourne la
   * tête (lacet, tangage) ; sans geste pendant `resumeMs`, ou avec le bouton, il reprend
   * et le regard revient en douceur sur le chemin.
   */
  const look = { on: false, yaw: 0, pitch: 0, until: 0, down: false, x: 0, y: 0 };
  /** Timeline : la tirette est tenue (le parcours ne progresse pas). */
  let hold = false;
  const UP = new Vector3(0, 1, 0);
  let blend: {
    fromPos: Vector3;
    toPos: Vector3;
    fromQ: Quaternion;
    toQ: Quaternion;
    fromTgt: Vector3;
    toTgt: Vector3;
    time: number;
    duration: number;
    /** Plage du trajet où l'orientation passe du départ à l'arrivée (sinon : tout le trajet). */
    turn: [number, number] | null;
    /** Courbe de vitesse (sinon : douce). */
    ease: ((k: number) => number) | null;
    then: () => void;
  } | null = null;
  /** Transition entre modes en cours (parcours animé ↔ vue extérieure). */
  let tx: ModeTx | null = null;
  /** Dernière entrée dans la visite guidée : depuis quel mode, avec quelles découpes. */
  let tourEntry: ModeTx = { id: 'orbit>tour', out: [], in: [] };
  /** Parcours animé en pause (bouton, fiche d'une œuvre). */
  let paused = false;
  /** Après une prise en main sur place : la cible d'orbite glisse vers le focus. */
  let retarget = false;
  let idleTimer: number | undefined;

  const cfg = () => o.config();
  const loopShots = () => playableShots(cfg().loop.shots);
  /** Zone du parcours en cours (ou choisie en dernier) ; null : la première jouable. */
  let zoneId: string | null = null;
  const zone = () => zoneOf(cfg().motion, zoneId);
  const motionShots = () => {
    const z = zone();
    return z ? playableShots(z.shots) : [];
  };
  const loopOk = () => cfg().loop.enabled && loopShots().length > 0;
  const motionOk = () => cfg().motion.enabled && motionShots().length > 0;
  /** Découpe d'un plan : la sienne, sinon celle de son mode (boucle d'attente, parcours). */
  const shotCut = (shot: Shot | undefined, kind: SequenceKind) => (!shot ? [] : shot.ownCut ? shot.cut : (cfg()[kind].cut ?? []));
  const orbitPose = () => homePose(cfg().orbit, reference.focus);

  function markReady() {
    if (ready) return;
    ready = true;
    o.onReady();
  }
  function stopMotion() {
    blend = null;
    sky = null;
    way = null;
    seq = null;
    seqKind = null;
    retarget = false;
    look.on = false;
    look.down = false;
    look.yaw = look.pitch = 0;
    hold = false;
    paused = false;
  }

  // ---- Poses de départ --------------------------------------------------------------

  const shotPose = (shot: Shot | undefined) => {
    const p = shot?.points[0];
    return p ? { position: v3(p.position), target: v3(p.target) } : null;
  };
  const loopPose = () => shotPose(loopShots()[0]);
  /** Départ de ce qui suit l'intro : la boucle d'attente, ou le premier mode. */
  const afterIntroPose = () => (loopOk() ? loopPose() : cfg().firstMode === 'orbit' || cfg().firstMode === 'map' ? orbitPose() : null);

  function introPose() {
    const i = cfg().intro;
    if (i.style === 'sky') {
      const tmp = new PerspectiveCamera();
      createIntro(tmp, i, reference, orbitPose().position);
      return { position: tmp.position.clone(), target: reference.focus.clone() };
    }
    if (i.waypoints.length) return { position: v3(i.waypoints[0]), target: i.look ? v3(i.look) : reference.focus.clone() };
    return afterIntroPose() ?? orbitPose();
  }

  // ---- Raccords et trajets ------------------------------------------------------------

  /** Raccord doux de la pose courante vers une pose (position + point regardé). */
  function blendTo(
    to: { position: Vector3; target: Vector3 },
    then: () => void,
    opts: { durationMs?: number; part?: ScenarioPart; turn?: [number, number] | null; ease?: (k: number) => number } = {},
  ) {
    // Point regardé au départ : celui du mode en cours (cible d'orbite, point du plan),
    // pour que la découpe et la mise au point partent de là où elles sont, sans saut.
    const watching = state === 'intro' || state === 'loop' || state === 'motion' || state === 'blend' || state === 'passage';
    const fromLook = state === 'control' ? controls.target.clone() : watching ? lookTarget.clone() : null;
    const fromQ = camera.quaternion.clone();
    const toQ = lookQuat(to.position, to.target, camera.up);
    const near = camera.position.distanceTo(to.position) < 0.05 && fromQ.angleTo(toQ) < 0.01;
    const duration = near ? 0 : Math.max(opts.durationMs ?? cfg().blend.durationMs, 0) / 1000;
    controls.enabled = false;
    controls.autoRotate = false;
    if (duration === 0) {
      camera.position.copy(to.position);
      camera.quaternion.copy(toQ);
      lookTarget.copy(to.target);
      then();
      return;
    }
    const fromTgt = fromLook ?? camera.position.clone().add(camera.getWorldDirection(new Vector3()).multiplyScalar(camera.position.distanceTo(to.target)));
    blend = { fromPos: camera.position.clone(), toPos: to.position.clone(), fromQ, toQ, fromTgt, toTgt: to.target.clone(), time: 0, duration, turn: opts.turn ?? null, ease: opts.ease ?? null, then };
    state = 'blend';
    part = opts.part ?? 'blend';
  }

  /**
   * Trajet point par point (intro ou passage) : position le long du tracé à vitesse
   * constante sur la durée totale ; regard sur `look`, qui glisse vers `nextLook` en
   * fin de trajet quand on arrive directement au départ de la suite.
   */
  function playWay(pts: Vector3[], look: Vector3, nextLook: Vector3 | null, durationMs: number, done: () => void) {
    if (pts.length < 2) {
      if (pts[0]) camera.position.copy(pts[0]);
      return done();
    }
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    controls.enabled = false;
    controls.autoRotate = false;
    way = { path: new Path(pts), look, nextLook, duration: reduced ? 0 : Math.max(durationMs, 1) / 1000, time: 0, done };
    placeWay(0);
  }
  function placeWay(e: number) {
    if (!way) return;
    way.path.at(e, camera.position);
    lookTarget.copy(way.look);
    if (way.nextLook) lookTarget.lerp(way.nextLook, MathUtils.smoothstep(e, 0.6, 1));
    camera.lookAt(lookTarget);
  }

  // ---- Accueil -------------------------------------------------------------------------

  function runIntro() {
    const i = cfg().intro;
    state = 'intro';
    part = 'intro';
    if (i.style === 'sky') {
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      sky = createIntro(camera, reduced ? { ...i, durationMs: 0 } : i, reference, orbitPose().position);
      lookTarget.copy(reference.focus);
      return;
    }
    const next = i.endAtNext ? afterIntroPose() : null;
    const pts = [...i.waypoints.map(v3), ...(next ? [next.position] : [])];
    playWay(pts, i.look ? v3(i.look) : reference.focus.clone(), next?.target ?? null, i.durationMs, afterIntro);
  }

  function afterIntro() {
    sky = null;
    way = null;
    markReady();
    if (loopOk()) startLoop(false);
    else goFirstMode();
  }

  /** Boucle d'attente (raccord depuis la pose courante). */
  function startLoop(fromIdle: boolean) {
    clearIdle();
    stopMotion();
    loopFromIdle = fromIdle;
    if (!loopOk()) return goFirstMode();
    playSequence('loop', loopShots(), 0, true, () => {}, true);
  }

  // ---- Plans enchaînés ------------------------------------------------------------------

  /**
   * Joue une suite de plans à partir du plan `from`. Entrée dans un plan : coupe franche
   * (la caméra saute à son premier point) ou raccord doux, selon le plan ; `blendIn` :
   * raccord doux pour le premier plan joué quoi qu'il arrive (arrivée depuis l'accueil).
   */
  function playSequence(kind: SequenceKind, shots: Shot[], from: number, repeat: boolean, onEnd: () => void, blendIn: boolean | { durationMs: number; part: ScenarioPart; turn?: [number, number] | null } = false) {
    stopMotion();
    clearIdle();
    seqKind = kind;
    controls.enabled = false;
    controls.autoRotate = false;
    if (!shots.length) return onEnd();
    const run = (index: number, first: boolean) => {
      const shot = shots[index];
      const curve = createShotCurve(shot);
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const begin = (startAt = 0) => {
        markReady();
        seq = { kind, shots, index, curve, duration: Math.max(shot.durationMs, 100) / 1000 * (reduced ? 2 : 1), time: startAt, repeat, onEnd };
        state = kind;
        part = kind;
        curve.at(seq.duration > 0 ? startAt / seq.duration : 0, camera.position, lookTarget);
        camera.lookAt(lookTarget);
      };
      if (jumpTo !== null) {
        const t = jumpTo;
        jumpTo = null;
        return begin(t);
      }
      // Premier plan joué à partir d'un instant (reprise) : raccord vers la pose de cet instant.
      const at = first ? firstAt : 0;
      if (first) firstAt = 0;
      if (at > 0) {
        const dur = Math.max(shot.durationMs, 100) / 1000 * (reduced ? 2 : 1);
        const p = new Vector3();
        const q = new Vector3();
        curve.at(dur > 0 ? at / dur : 0, p, q);
        if (typeof blendIn === 'object') return blendTo({ position: p, target: q }, () => begin(at), blendIn);
        return begin(at);
      }
      const pose = shotPose(shot)!;
      if (first && typeof blendIn === 'object') {
        blendTo(pose, begin, blendIn);
      } else if ((first && blendIn) || shot.enter === 'blend') blendTo(pose, begin);
      else begin();
    };
    nextShot = (index) => run(index, false);
    jumpShot = (index, t) => {
      jumpTo = t;
      run(index, false);
    };
    run(Math.min(Math.max(from, 0), shots.length - 1), true);
  }
  let nextShot: (index: number) => void = () => {};
  /** Saut direct dans un plan, à un instant (timeline) : sans transition. */
  let jumpShot: (index: number, time: number) => void = () => {};
  let jumpTo: number | null = null;
  /** Instant de départ du premier plan joué (reprise du parcours), puis 0. */
  let firstAt = 0;

  /** Durées des plans du parcours (s), dans l'ordre. */
  const motionDurations = () => motionShots().map((x) => Math.max(x.durationMs, 100) / 1000);
  /** Timeline : durée totale et instant courant du parcours (s). */
  function motionTimeline() {
    const d = motionDurations();
    const total = d.reduce((a, b) => a + b, 0);
    let time = 0;
    if (seq?.kind === 'motion') time = d.slice(0, seq.index).reduce((a, b) => a + b, 0) + Math.min(seq.time, seq.duration);
    return { total, time };
  }
  /** Timeline : aller à l'instant `time` (s) du parcours ; `holdOn` : la tirette reste tenue. */
  function seekMotion(time: number, holdOn = false) {
    const d = motionDurations();
    if (!d.length) return;
    if (seqKind !== 'motion' || !seq) {
      // Pas encore dans les plans (transition d'entrée) : on y entre directement.
      if (!motionOk()) return;
      const m = cfg().motion;
      playSequence('motion', motionShots(), 0, m.repeat, motionOut);
      if (!seq) return;
    }
    let t = Math.min(Math.max(time, 0), d.reduce((a, b) => a + b, 0) - 1e-3);
    let i = 0;
    while (i < d.length - 1 && t >= d[i]) t -= d[i++];
    hold = holdOn;
    endLook(true);
    if (seq!.index === i) {
      seq!.time = t;
      seq!.curve.at(seq!.duration > 0 ? t / seq!.duration : 0, camera.position, lookTarget);
      camera.lookAt(lookTarget);
    } else jumpShot(i, t);
  }
  function endLook(instant = false) {
    look.on = false;
    look.down = false;
    if (instant) look.yaw = look.pitch = 0;
  }
  /** Plan quitté en dernier (fin du parcours sans boucle) : découpes sortantes. */
  let lastShot: Shot | null = null;
  /** Découpe du plan en cours du parcours (ou du dernier joué). */
  const motionCut = () => shotCut(seq?.kind === 'motion' ? seq.shots[seq.index] : (lastShot ?? motionShots()[0]), 'motion');
  const turnOf = (id: TransitionId) => cfg().transitions[id]?.turn ?? null;
  /** Durée d'une transition : la sienne, sinon la durée commune (parcours ; visite : réglage de la visite). */
  const durOf = (id: TransitionId): number | undefined => cfg().transitions[id]?.durationMs ?? (id.includes('motion') && !id.endsWith('>tour') ? cfg().motion.transition.durationMs : undefined);
  /** Instant du parcours quitté pour une œuvre : « retour » y reprend. */
  let motionResume: number | null = null;

  /** Transition de sortie du parcours : vers la vue de départ (réglages « parcours → extérieur »). */
  function motionOut() {
    const out = motionCut();
    stopMotion();
    tx = { id: 'motion>orbit', out, in: cfg().orbit.cut };
    blendTo(orbitPose(), () => enterOrbit(reference.focus), { durationMs: durOf('motion>orbit'), part: 'motion>out', turn: turnOf('motion>orbit') });
  }

  /** Parcours animé : depuis la vue extérieure (bouton) ou comme premier mode. */
  function enterMotion(from = 0, atTime?: number, zoneTo?: string) {
    // Autre zone : on repart de son début (la reprise ne vaut que pour la zone quittée).
    if (zoneTo !== undefined && zoneTo !== zone()?.id) {
      zoneId = zoneTo;
      atTime = undefined;
    }
    if (!motionOk()) return;
    // Depuis la visite guidée (en cours, ou tout juste arrêtée par l'interface) : ses
    // découpes s'effacent, réglages de la transition « visite → parcours ».
    const fromTour = o.tour.active || part === 'tour';
    if (o.tour.active) o.tour.cancel();
    loopFromIdle = false;
    const m = cfg().motion;
    const shots = motionShots();
    // Reprise à un instant du parcours (retour depuis une œuvre) : plan et instant dans ce plan.
    let startAt = 0;
    if (atTime !== undefined) {
      const d = motionDurations();
      let t = Math.min(Math.max(atTime, 0), d.reduce((a, b) => a + b, 0) - 1e-3);
      let i = 0;
      while (i < d.length - 1 && t >= d[i]) t -= d[i++];
      from = i;
      startAt = t;
    }
    const first = shots[Math.min(Math.max(from, 0), shots.length - 1)];
    const id: TransitionId = fromTour ? 'tour>motion' : 'orbit>motion';
    const out = fromTour ? cfg().tour.workCut : state === 'control' ? cfg().orbit.cut : [];
    firstAt = startAt;
    playSequence('motion', shots, from, m.repeat, motionOut, { durationMs: durOf(id) ?? m.transition.durationMs, part: 'motion>in', turn: turnOf(id) });
    tx = { id, out, in: shotCut(first, 'motion') };
  }
  /** Fin du parcours animé (bouton « Quitter ») : transition de sortie vers la vue de départ. */
  function leaveMotion() {
    motionOut();
  }

  /** Premier mode après l'accueil. `onSpot` : la vue extérieure démarre là où est la caméra. */
  function goFirstMode(onSpot = false) {
    stopMotion();
    markReady();
    if (cfg().firstMode === 'tour') return startTourNow(cfg().tour.startWork);
    if (cfg().firstMode === 'motion' && motionOk()) return enterMotion();
    if (cfg().firstMode === 'map') {
      // Carte : ouverte par-dessus la vue extérieure (qu'on retrouve en la fermant).
      const open = () => o.openMap?.();
      if (onSpot) {
        takeOver();
        return open();
      }
      return blendTo(orbitPose(), () => {
        enterOrbit(reference.focus);
        open();
      });
    }
    if (onSpot) return takeOver();
    blendTo(orbitPose(), () => enterOrbit(reference.focus));
  }

  // ---- Modes ---------------------------------------------------------------------------

  /** Vue extérieure : l'orbite démarre, l'inactivité est surveillée. */
  function enterOrbit(target: Vector3) {
    stopMotion();
    state = 'control';
    part = 'orbit';
    o.applyOrbit(cfg().orbit);
    controls.target.copy(target);
    controls.enabled = !o.flying?.();
    controls.autoRotate = false;
    controls.update();
    markReady();
    clearIdle();
    if (cfg().orbit.idle.action === 'rotate') controls.autoRotate = true;
    else if (cfg().orbit.idle.action === 'loop') scheduleIdle();
  }

  /** Vue extérieure sur place (geste pendant l'intro ou la boucle). */
  function takeOver() {
    const d = camera.position.distanceTo(reference.focus);
    const target = camera.position.clone().add(camera.getWorldDirection(new Vector3()).multiplyScalar(d));
    enterOrbit(target);
    controls.autoRotate = false;
    clearIdle();
    retarget = true;
  }

  /**
   * Visite guidée : le module de visite pilote la caméra, le scénario s'efface. `from` :
   * point regardé au départ (celui du parcours animé quand on en vient).
   */
  function startTourNow(work: number, from?: Vector3, enterMs?: number) {
    clearIdle();
    stopMotion();
    state = 'paused';
    part = 'tour';
    markReady();
    o.tour.start(Math.max(0, work), from, enterMs);
  }

  // ---- Passages --------------------------------------------------------------------------

  /** Vue extérieure → visite guidée (bouton « Visite guidée », clic sur une œuvre). */
  function enterTour(work: number) {
    const p = cfg().passages['orbit>tour'];
    // Depuis le parcours animé : ses découpes s'effacent (et non celles de la vue extérieure),
    // le regard part du point du plan.
    const fromMotion = seqKind === 'motion' || part === 'motion>in' || part === 'motion';
    tourEntry = fromMotion
      ? { id: 'motion>tour', out: [...motionCut()], in: cfg().tour.workCut }
      : { id: 'orbit>tour', out: state === 'control' || state === 'passage' ? cfg().orbit.cut : [], in: cfg().tour.workCut };
    const from = fromMotion ? lookTarget.clone() : undefined;
    motionResume = fromMotion ? motionTimeline().time : null;
    const ms = durOf(tourEntry.id);
    clearIdle();
    stopMotion();
    if (fromMotion || p.kind !== 'path' || !p.waypoints.length) return startTourNow(work, from, ms);
    // Le trajet part de la caméra ; la visite enchaîne depuis son dernier point.
    state = 'passage';
    part = 'orbit>tour';
    playWay([camera.position.clone(), ...p.waypoints.map(v3)], p.look ? v3(p.look) : reference.focus.clone(), null, p.durationMs, () => startTourNow(work, undefined, ms));
  }

  /** Visite guidée → vue extérieure (bouton du monument). */
  function leaveTour() {
    const p = cfg().passages['tour>orbit'];
    if (p.kind !== 'path' || !p.waypoints.length) {
      // Mouvement standard : la sortie animée de la visite, puis resume().
      o.tour.stop(durOf('tour>orbit'));
      return;
    }
    o.tour.cancel();
    clearIdle();
    stopMotion();
    state = 'passage';
    part = 'tour>orbit';
    const home = orbitPose();
    playWay([camera.position.clone(), ...p.waypoints.map(v3), home.position], p.look ? v3(p.look) : reference.focus.clone(), home.target, p.durationMs, () => enterOrbit(reference.focus));
  }

  // ---- Inactivité, interaction ---------------------------------------------------------------

  function clearIdle() {
    window.clearTimeout(idleTimer);
    idleTimer = undefined;
  }
  function scheduleIdle() {
    clearIdle();
    const idle = cfg().orbit.idle;
    if (state !== 'control' || idle.action === 'none') return;
    idleTimer = window.setTimeout(() => {
      if (state !== 'control') return;
      if (o.busy()) return scheduleIdle();
      if (idle.action === 'rotate') controls.autoRotate = true;
      else if (idle.action === 'loop' && previewing && loopOk()) startLoop(true);
    }, Math.max(idle.afterMs, 0));
  }

  // L'utilisateur manipule l'orbite → on attend la fin pour décompter l'inactivité.
  const onStart = () => {
    controls.autoRotate = false;
    clearIdle();
  };
  const onEnd = () => scheduleIdle();
  controls.addEventListener('start', onStart);
  controls.addEventListener('end', onEnd);

  // Geste : écouté en phase de capture, avant l'orbite, pour que le même geste fasse
  // déjà tourner la vue quand il donne la main.
  const onInput = () => {
    if (o.flying?.()) return;
    if (state === 'loop' || (state === 'blend' && seqKind === 'loop')) {
      if (loopFromIdle) takeOver();
      else goFirstMode(true);
    } else if (state === 'motion') {
      // Regard libre : géré par les gestes ci-dessous (pointerdown / move / up).
    } else if (state === 'blend' && seqKind === 'motion') {
      // Raccord entre deux plans ou transition d'entrée : on laisse finir.
    } else if (state === 'intro' && cfg().intro.interruptible) goFirstMode(true);
    else if (state === 'blend' && ready) takeOver();
  };
  o.dom.addEventListener('pointerdown', onInput, { capture: true });
  o.dom.addEventListener('wheel', onInput, { capture: true, passive: true });

  // Parcours animé : glisser pour regarder autour (la caméra reste sur le chemin).
  const onLookDown = (e: PointerEvent) => {
    if (o.flying?.() || state !== 'motion' || !cfg().motion.interruptible) return;
    look.on = true;
    look.down = true;
    look.x = e.clientX;
    look.y = e.clientY;
    look.until = Infinity;
  };
  const onLookMove = (e: PointerEvent) => {
    if (!look.down) return;
    const k = 0.0045;
    look.yaw += (e.clientX - look.x) * k;
    look.pitch = MathUtils.clamp(look.pitch + (e.clientY - look.y) * k, -1.2, 1.2);
    look.x = e.clientX;
    look.y = e.clientY;
  };
  const onLookUp = () => {
    if (!look.down) return;
    look.down = false;
    look.until = performance.now() + Math.max(cfg().motion.resumeMs, 0);
  };
  o.dom.addEventListener('pointerdown', onLookDown);
  window.addEventListener('pointermove', onLookMove);
  window.addEventListener('pointerup', onLookUp);
  window.addEventListener('pointercancel', onLookUp);

  /** Lance l'accueil (ou, en back-office, la vue extérieure). */
  function begin() {
    if (o.skip) {
      const h = orbitPose();
      camera.position.copy(h.position);
      camera.lookAt(h.target);
      return enterOrbit(h.target);
    }
    const i = cfg().intro;
    const pose = i.enabled ? introPose() : (afterIntroPose() ?? orbitPose());
    camera.position.copy(pose.position);
    camera.lookAt(pose.target);
    lookTarget.copy(pose.target);
    if (i.enabled) runIntro();
    else afterIntro();
  }

  function update(delta: number) {
    if (sky) {
      if (sky.update(delta)) afterIntro();
    } else if (way) {
      way.time += delta;
      const t = way.duration > 0 ? Math.min(way.time / way.duration, 1) : 1;
      placeWay(easeInOut(t));
      if (t >= 1) {
        const done = way.done;
        way = null;
        done();
      }
    } else if ((state === 'loop' || state === 'motion') && seq) {
      // Regard libre : le parcours attend ; reprise après le délai sans geste.
      if (look.on && !look.down && performance.now() >= look.until) endLook();
      if (!look.on && !hold && !paused) seq.time += delta;
      const k = seq.duration > 0 ? Math.min(seq.time / seq.duration, 1) : 1;
      seq.curve.at(k, camera.position, lookTarget);
      camera.lookAt(lookTarget);
      if (!look.on) {
        // Le regard revient sur le chemin en douceur.
        const f = Math.exp(-4 * delta);
        look.yaw *= f;
        look.pitch *= f;
        if (Math.abs(look.yaw) < 1e-4) look.yaw = 0;
        if (Math.abs(look.pitch) < 1e-4) look.pitch = 0;
      }
      if (look.yaw) camera.rotateOnWorldAxis(UP, look.yaw);
      if (look.pitch) camera.rotateX(look.pitch);
      if (k >= 1 && !look.on && !hold && !paused) {
        const { index, shots, repeat, onEnd } = seq;
        if (index + 1 < shots.length) nextShot(index + 1);
        else if (repeat) nextShot(0);
        else {
          lastShot = shots[index];
          seq = null;
          onEnd();
        }
      }
    } else if (state === 'blend' && blend) {
      blend.time += delta;
      const k = Math.min(blend.time / blend.duration, 1);
      const e = blend.ease ? blend.ease(k) : easeInOut(k);
      camera.position.lerpVectors(blend.fromPos, blend.toPos, e);
      // Orientation : sur sa plage du trajet (avant : celle du départ, après : l'arrivée).
      const t = blend.turn;
      const r = t ? MathUtils.smoothstep(k, t[0], Math.max(t[1], t[0] + 1e-3)) : e;
      camera.quaternion.slerpQuaternions(blend.fromQ, blend.toQ, r);
      lookTarget.lerpVectors(blend.fromTgt, blend.toTgt, r);
      if (k >= 1) {
        const then = blend.then;
        blend = null;
        then();
      }
    } else if (state === 'control' && retarget) {
      // La cible d'orbite rejoint le focus en douceur (la vue pivote sans saut).
      controls.target.lerp(reference.focus, 1 - Math.exp(-2.5 * delta));
      if (controls.target.distanceTo(reference.focus) < 0.05) retarget = false;
    }
  }

  /** Découpe de la partie en cours (formes) et, pour un raccord ou un trajet de passage, son avancement (fondu). */
  function cutNow(): { ids: string[]; progress: number | null; fades?: Record<string, number>; mix?: CutMix } {
    const c = cfg();
    switch (part) {
      case 'motion>in':
      case 'motion>out': {
        const k = blend && blend.duration > 0 ? Math.min(blend.time / blend.duration, 1) : 1;
        const x = tx ?? { id: part === 'motion>in' ? 'orbit>motion' : 'motion>orbit', out: [], in: [] };
        // Plages en part de la durée de la transition.
        return { ids: [], progress: null, mix: { ...x, along: k } };
      }
      case 'intro':
        return { ids: c.intro.cut, progress: null };
      case 'loop':
      case 'motion':
        return { ids: seq ? shotCut(seq.shots[seq.index], seq.kind) : [], progress: null };
      case 'orbit':
        return { ids: c.orbit.cut, progress: null };
      case 'blend':
        return { ids: c.blend.cut, progress: blend ? Math.min(blend.time / blend.duration, 1) : 1, fades: c.blend.cutFade };
      case 'orbit>tour':
      case 'tour>orbit':
        return { ids: c.passages[part].cut, progress: way && way.duration > 0 ? Math.min(way.time / way.duration, 1) : 1, fades: c.passages[part].cutFade };
      default:
        return { ids: [], progress: null };
    }
  }

  return {
    get state() {
      return state;
    },
    /** Partie de l'expérience en cours. */
    get part() {
      return part;
    },
    /** Trajet, boucle, raccord ou passage en cours : le scénario pilote la caméra. */
    get driving() {
      return state === 'intro' || state === 'loop' || state === 'motion' || state === 'blend' || state === 'passage';
    },
    /** Plan en cours d'une suite (boucle, parcours animé), ou null. */
    get shot() {
      return seq ? { kind: seq.kind, index: seq.index, id: seq.shots[seq.index].id, progress: seq.duration > 0 ? Math.min(seq.time / seq.duration, 1) : 1 } : null;
    },
    /** Parcours animé en cours (plans ou raccord entre deux plans). */
    get inMotion() {
      return seqKind === 'motion' || part === 'motion>in';
    },
    enterMotion,
    leaveMotion,
    /**
     * Déplacement au sol : transition jusqu'à la pose d'entrée, puis `then` (la marche pilote
     * la caméra, le scénario s'efface comme pendant la visite).
     */
    enterWalk(pose: { position: Vector3; target: Vector3 }, then: () => void) {
      clearIdle();
      stopMotion();
      markReady();
      const t = cfg().walk?.enter;
      blendTo(
        pose,
        () => {
          state = 'paused';
          part = 'walk';
          controls.enabled = false;
          then();
        },
        t ? { durationMs: t.durationMs, turn: t.turn ?? null, ease: WALK_EASES[t.ease ?? 'inOut'] } : {},
      );
    },
    /**
     * Retour à la vue extérieure depuis la marche : vers la vue de départ, ou (réglage)
     * au-dessus de l'endroit quitté, à la distance et sous l'angle de la vue de départ.
     */
    leaveWalk(ground?: Vector3) {
      const t = cfg().walk?.exit;
      const home = orbitPose();
      const here = t?.arrival === 'here' && ground;
      const pose = here ? { position: ground.clone().add(home.position.clone().sub(home.target)), target: ground.clone() } : home;
      const focus = here ? ground.clone() : reference.focus;
      blendTo(pose, () => enterOrbit(focus), t ? { durationMs: t.durationMs, turn: t.turn ?? null, ease: WALK_EASES[t.ease ?? 'inOut'] } : {});
    },
    /** Visite guidée → parcours animé, là où on l'avait quitté pour l'œuvre (sinon au début). */
    backToMotion() {
      if (!motionOk()) return;
      enterMotion(0, motionResume ?? undefined);
    },
    /** La visite vient du parcours : il peut être repris là où on l'a quitté (bouton « retour à la visite »). */
    get canResumeMotion() {
      return motionResume !== null && motionOk();
    },
    /** Zone du parcours en cours (ou choisie en dernier). */
    get zone() {
      return zone()?.id ?? null;
    },
    /** Choisit la zone jouée par le prochain parcours (back-office, menu des zones). */
    setZone(id: string | null) {
      if (id === zoneId) return;
      zoneId = id;
      motionResume = null;
    },
    motionTimeline,
    seekMotion,
    /** Fin de tirette tenue (timeline). */
    release() {
      hold = false;
    },
    /** Parcours animé en pause (bouton pause, fiche d'une œuvre ouverte). */
    get motionPaused() {
      return paused;
    },
    setMotionPaused(v: boolean) {
      paused = v && seqKind === 'motion';
    },
    /** Entrée dans la visite en cours : origine (vue extérieure, parcours) et découpes. */
    get tourEntry() {
      return tourEntry;
    },
    /** Regard libre en cours (bouton « reprendre ») et reprise. */
    get looking() {
      return look.on;
    },
    resumeLook() {
      endLook();
    },
    /** Bouton « Observer » du parcours : regard libre jusqu'à la reprise (bouton ou après un geste). */
    observe() {
      if (state !== 'motion') return;
      look.on = true;
      look.down = false;
      look.until = Infinity;
    },
    lookTarget,
    cutNow,
    begin,
    update,
    enterTour,
    leaveTour,
    /** Pose où la sortie standard de la visite ramène la caméra : la vue de départ de la vue extérieure. */
    exitPose: orbitPose,
    /** Visite guidée, carte… : le scénario s'efface (plus de minuterie, plus de pilotage). */
    pause() {
      clearIdle();
      stopMotion();
      controls.autoRotate = false;
      state = 'paused';
      if (part !== 'tour') part = 'tour';
    },
    /** Fin de la sortie standard de la visite : vue extérieure. */
    resume() {
      enterOrbit(reference.focus);
    },
    /**
     * Vue extérieure sur place (sortie d'une œuvre par le dézoom) : la caméra ne bouge pas,
     * l'orbite tourne autour de `target` ; la rotation reprend après l'inactivité réglée.
     */
    resumeHere(target: Vector3) {
      enterOrbit(target);
      controls.autoRotate = false;
      scheduleIdle();
    },
    /** Rejoue l'accueil (aperçu du back-office). */
    replay() {
      clearIdle();
      stopMotion();
      previewing = true;
      if (o.tour.active) o.tour.cancel();
      const i = cfg().intro;
      const pose = i.enabled ? introPose() : (afterIntroPose() ?? orbitPose());
      camera.position.copy(pose.position);
      camera.lookAt(pose.target);
      if (i.enabled) runIntro();
      else afterIntro();
    },
    /** Joue la boucle d'attente (aperçu), à partir d'un plan. */
    playLoop(from = 0) {
      previewing = true;
      if (o.tour.active) o.tour.cancel();
      loopFromIdle = true;
      if (!loopShots().length) return;
      playSequence('loop', loopShots(), from, true, () => {}, from === 0);
    },
    /** Joue le parcours animé (aperçu), à partir d'un plan. */
    playMotion(from = 0) {
      previewing = true;
      if (o.tour.active) o.tour.cancel();
      if (!motionShots().length) return;
      // Depuis le premier plan : comme le visiteur (transition depuis la vue actuelle).
      if (from === 0) return enterMotion(0);
      playSequence('motion', motionShots(), from, cfg().motion.repeat, motionOut);
    },
    /** Joue un passage (aperçu) : depuis la vue de départ, ou depuis la première œuvre. */
    playPassage(id: PassageId) {
      previewing = true;
      if (id === 'orbit>tour') {
        if (o.tour.active) o.tour.cancel();
        const h = orbitPose();
        camera.position.copy(h.position);
        camera.lookAt(h.target);
        enterOrbit(h.target);
        enterTour(cfg().tour.startWork);
      } else {
        clearIdle();
        stopMotion();
        state = 'paused';
        part = 'tour';
        o.tour.jump(cfg().tour.startWork);
        // Laisse la visite se poser sur l'œuvre, puis sort.
        window.setTimeout(leaveTour, 400);
      }
    },
    /**
     * Joue une transition entre modes (aperçu) : depuis le début du mode d'origine.
     * Parcours → … : le parcours démarre sur son premier plan, la transition suit.
     */
    playTransition(id: TransitionId) {
      previewing = true;
      if (id === 'orbit>tour' || id === 'tour>orbit') return this.playPassage(id);
      if (id === 'tour>motion') {
        if (!motionOk()) return;
        // Se pose sur la première œuvre de la visite, puis part vers le parcours.
        clearIdle();
        stopMotion();
        state = 'paused';
        part = 'tour';
        o.tour.jump(cfg().tour.startWork);
        window.setTimeout(() => enterMotion(0), 600);
        return;
      }
      if (o.tour.active) o.tour.cancel();
      if (id === 'orbit>motion') {
        if (!motionOk()) return;
        const h = orbitPose();
        camera.position.copy(h.position);
        camera.lookAt(h.target);
        enterOrbit(h.target);
        return enterMotion(0);
      }
      if (!motionShots().length) return;
      playSequence('motion', motionShots(), 0, cfg().motion.repeat, motionOut);
      window.setTimeout(() => {
        if (seqKind !== 'motion') return;
        if (id === 'motion>orbit') motionOut();
        else enterTour(cfg().tour.startWork);
      }, 1500);
    },
    /** Retour à la vue extérieure (fin de l'aperçu). */
    goHome() {
      if (o.skip) previewing = false;
      if (o.tour.active) o.tour.cancel();
      stopMotion();
      blendTo(orbitPose(), () => enterOrbit(reference.focus));
    },
    /** Caméra placée à la main (back-office) : vue extérieure immédiate, sans rotation ni minuterie. */
    placeAt(target: Vector3) {
      if (o.skip) previewing = false;
      stopMotion();
      clearIdle();
      state = 'control';
      part = 'orbit';
      controls.autoRotate = false;
      controls.target.copy(target);
      controls.enabled = !o.flying?.();
      markReady();
    },
    /** Départ de la vue extérieure et de la suite de l'intro (repères du back-office). */
    poses: () => ({ orbit: orbitPose(), afterIntro: afterIntroPose() }),
    dispose() {
      clearIdle();
      controls.removeEventListener('start', onStart);
      controls.removeEventListener('end', onEnd);
      o.dom.removeEventListener('pointerdown', onInput, { capture: true });
      o.dom.removeEventListener('wheel', onInput, { capture: true });
      o.dom.removeEventListener('pointerdown', onLookDown);
      window.removeEventListener('pointermove', onLookMove);
      window.removeEventListener('pointerup', onLookUp);
      window.removeEventListener('pointercancel', onLookUp);
    },
  };
}

export type Scenario = ReturnType<typeof createScenario>;
