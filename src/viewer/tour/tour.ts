import { MathUtils, Matrix4, Quaternion, Vector3, type PerspectiveCamera } from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { TourBounds, TourConfig, TourWork } from '../config/types';
import { easeInOut, Path } from './path';

export type TourState = 'idle' | 'enter' | 'loop' | 'transit' | 'exit';

export interface TourStatus {
  state: TourState;
  /** Œuvre courante (ou visée pendant une transition), -1 hors visite. */
  index: number;
  work: TourWork | null;
  /** Pause demandée (bouton) ou prise en main de la caméra. */
  paused: boolean;
  /** L'utilisateur tourne librement autour de l'œuvre (interface masquée). */
  userControl: boolean;
  /** Origine de la prise en main : glisser sur l'écran ou bouton cube. */
  orbitMode: 'drag' | 'cube' | null;
}

interface Phase {
  kind: Exclude<TourState, 'idle'>;
  path: Path;
  /** Durée en secondes (entrée, transition, sortie). */
  duration: number;
  elapsed: number;
  lookFrom: Vector3;
  lookTo: Vector3;
  /** Extrémité de la découpe au départ (entrée : cible d'orbite ; sortie : focus de l'œuvre). */
  cutFrom: Vector3;
  cutTo: Vector3;
  /** Entrée, sortie : orientation de la caméra au départ. */
  q0?: Quaternion;
  /** Entrée, sortie : orientation à l'arrivée (fin du trajet, vers le point visé). */
  q1?: Quaternion;
  /** Boucle : distance parcourue sur la courbe (m) et montée en vitesse (0–1). */
  s: number;
  ramp: number;
  /**
   * Transition entre œuvres : orientations de départ et d'arrivée. Le regard pivote
   * de l'une à l'autre (au lieu de viser un point qui glisse d'une œuvre à l'autre et
   * passerait au-dessus de la caméra, au centre du bâtiment).
   */
  turn?: { from: Quaternion; to: Quaternion };
}

export interface TourOptions {
  camera: PerspectiveCamera;
  dom: HTMLElement;
  /** Réglages courants (modifiables à chaud depuis le back-office). */
  config: () => TourConfig;
  /** Vue orbitale par défaut : retour en fin de visite. */
  home: () => { position: Vector3; target: Vector3 };
  /** Cible d'orbite actuelle (point de départ de la découpe à l'entrée). */
  orbitTarget: () => Vector3;
  /** Entrée, sortie : plage du trajet (0–1) où l'orientation passe du départ à l'arrivée. */
  turnRange?: (kind: 'enter' | 'exit') => [number, number] | null | undefined;
  /**
   * Sortie par le dézoom : vue extérieure sur place (sans trajet ni recadrage) ; absent :
   * sortie animée vers la vue de départ.
   */
  exitHere?: () => void;
}

const v3 = (a: [number, number, number]) => new Vector3(a[0], a[1], a[2]);
const smoothstep = (a: number, b: number, x: number) => MathUtils.smoothstep(x, a, b);
const UP = new Vector3(0, 1, 0);
/** Vitesse de rattrapage de l'orientation (1/s) : continue, sans saut aux points. */
const TURN_RATE = 6;
/** Mise en vitesse de la boucle (s), depuis l'arrêt en fin d'entrée ou de transition. */
const RAMP_S = 1.5;
/** Retour en douceur sur le parcours après une prise en main (s). */
const RETURN_S = 1.4;

/**
 * Visite guidée : entrée depuis l'orbite, boucle fermée sur les points caméra de
 * chaque œuvre (1→2→3→1… à vitesse constante), transitions par le point central,
 * sortie vers l'orbite. Position : spline Catmull-Rom + easing doux. Rotation :
 * l'orientation suit en continu un point visé interpolé (focus → focus).
 *
 * Sur une œuvre, l'utilisateur peut prendre la main : orbite autour du focus,
 * limitée à la boîte de l'œuvre ; après `resumeDelayMs` d'inactivité, la caméra
 * revient en douceur sur le parcours, là où il s'était arrêté.
 */
export function createTour(opts: TourOptions) {
  const { camera } = opts;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let phase: Phase | null = null;
  let index = -1;
  let manualPause = false;
  const listeners = new Set<(s: TourStatus) => void>();

  // Sorties lues chaque image par le viewer.
  const lookTarget = new Vector3();
  const cutTarget = new Vector3();
  let cutScale = 0;

  // ---- Prise en main sur l'œuvre (orbite autour du focus) ----------------------
  const userOrbit = new OrbitControls(camera, opts.dom);
  userOrbit.enabled = false;
  userOrbit.enableDamping = true;
  userOrbit.dampingFactor = 0.1;
  userOrbit.enablePan = false;
  userOrbit.minDistance = 0.5;
  /** null : la visite pilote ; 'drag' : l'utilisateur a la main ; 'return' : retour au parcours. */
  let user: null | 'drag' | 'return' = null;
  let lastInteract = 0;
  let dragging = false;
  /** Prise en main lancée par le bouton cube : délai de reprise plus long. */
  let cubeMode = false;
  /** L'utilisateur a déjà glissé au moins une fois (la main d'aide n'est plus utile). */
  let hasDragged = false;
  let ret = { t: 0, pos: new Vector3(), quat: new Quaternion() };
  // Prise en main seulement après un vrai glisser (quelques pixels) : un simple
  // tap (point d'intérêt, bouton sur mobile) ne masque pas l'interface.
  const DRAG_PX = 6;
  let press: { x: number; y: number } | null = null;
  /** Gestes acceptés (faux en vue de contrôle du back-office : la souris pilote une autre caméra). */
  let inputOn = true;
  /** Prise en main voulue par la visite (l'orbite n'est active que si les gestes le sont). */
  let orbitWanted = false;
  const onPress = (e: PointerEvent) => {
    if (!inputOn) return;
    press = { x: e.clientX, y: e.clientY };
  };
  const onMove = (e: PointerEvent) => {
    if (!press || !dragging || user === 'drag') return;
    if (Math.hypot(e.clientX - press.x, e.clientY - press.y) > DRAG_PX) {
      user = 'drag';
      hasDragged = true;
      emit();
    }
  };
  opts.dom.addEventListener('pointerdown', onPress, { capture: true });
  opts.dom.addEventListener('pointermove', onMove);
  userOrbit.addEventListener('start', () => {
    if (!phase || phase.kind !== 'loop') return;
    dragging = true;
    if (cubeMode) hasDragged = true;
  });
  userOrbit.addEventListener('end', () => {
    dragging = false;
    press = null;
    lastInteract = performance.now();
  });
  // La molette (zoom) ne déclenche pas start/end : on la compte comme une interaction.
  const onWheel = () => {
    if (!userOrbit.enabled) return;
    lastInteract = performance.now();
    if (user !== 'drag') {
      user = 'drag';
      emit();
    }
  };
  opts.dom.addEventListener('wheel', onWheel, { passive: true });

  const works = () => opts.config().works;
  const ms = (v: number) => (reduced ? Math.min(v, 600) : v) / 1000;

  function status(): TourStatus {
    return {
      state: phase?.kind ?? 'idle',
      index,
      work: works()[index] ?? null,
      paused: manualPause || user !== null,
      userControl: user === 'drag',
      orbitMode: user === 'drag' ? (cubeMode ? 'cube' : 'drag') : null,
    };
  }
  function emit() {
    const s = status();
    for (const l of listeners) l(s);
  }

  function workStart(w: TourWork) {
    return w.cameraPoints.length ? v3(w.cameraPoints[0]) : v3(w.focus);
  }

  function makePhase(kind: Phase['kind'], path: Path, duration: number, look: [Vector3, Vector3], cut: [Vector3, Vector3]): Phase {
    return {
      kind,
      path,
      duration: Math.max(duration, 1e-3),
      elapsed: 0,
      lookFrom: look[0].clone(),
      lookTo: look[1].clone(),
      cutFrom: cut[0].clone(),
      cutTo: cut[1].clone(),
      s: 0,
      ramp: 0,
    };
  }

  /** Retour au parcours suspendu (bulle d'un point ouverte en orbite) : temps déjà écoulé. */
  let held: number | null = null;
  function setUserOrbit(on: boolean) {
    exitProgress = 0;
    lastDist = 0;
    orbitWanted = on;
    userOrbit.enabled = on && inputOn;
    user = null;
    held = null;
    dragging = false;
    cubeMode = false;
  }

  /** Retour en douceur vers le parcours, là où il s'était arrêté. */
  function beginReturn() {
    user = 'return';
    exitProgress = 0;
    lastDist = 0;
    cubeMode = false;
    ret = { t: 0, pos: camera.position.clone(), quat: camera.quaternion.clone() };
  }

  function startLoop(w: TourWork) {
    const pts = w.cameraPoints.map(v3);
    const f = v3(w.focus);
    phase = makePhase('loop', new Path(pts.length ? pts : [f], true), 0, [f, f], [f, f]);
    userOrbit.target.copy(f);
    setUserOrbit(true);
  }

  /** Va à l'œuvre `i` depuis la position courante. */
  function goTo(i: number, fromLook?: Vector3, enterMs?: number) {
    const list = works();
    if (!list.length) return;
    const target = ((i % list.length) + list.length) % list.length;
    const w = list[target];
    const cfg = opts.config();
    const pos = camera.position.clone();
    const focus = v3(w.focus);
    const from = phase ? lookTarget.clone() : (fromLook?.clone() ?? opts.orbitTarget().clone());

    if (!phase || phase.kind === 'enter') {
      // Depuis l'orbite, le parcours animé (ou une entrée en cours) : découpe active, son
      // extrémité glisse vers le focus de l'œuvre pendant que la caméra entre.
      const cutFrom = phase ? cutTarget.clone() : from.clone();
      phase = makePhase('enter', new Path([pos, workStart(w)]), ms(enterMs ?? cfg.durations.enterMs), [from, focus], [cutFrom, focus]);
      phase.q0 = camera.quaternion.clone();
      phase.q1 = new Quaternion().setFromRotationMatrix(new Matrix4().lookAt(workStart(w), focus, UP));
    } else if (phase.kind === 'exit') {
      return;
    } else {
      // Entre deux œuvres : trajet direct (la sphère de découpe autour de la caméra
      // traverse piliers et murs), ou par le point central si l'option est active.
      const end = workStart(w);
      const path = new Path(cfg.viaHub ? [pos, v3(cfg.hub.position), end] : [pos, end]);
      phase = makePhase('transit', path, ms(cfg.durations.betweenMs), [from, focus], [focus, focus]);
      mLook.lookAt(end, focus, UP);
      phase.turn = { from: camera.quaternion.clone(), to: new Quaternion().setFromRotationMatrix(mLook) };
    }
    setUserOrbit(false);
    index = target;
    emit();
  }

  /** Place directement la caméra au début du parcours de l'œuvre `i` (aperçu éditeur). */
  function jumpTo(i: number) {
    const list = works();
    if (!list[i]) return;
    index = i;
    manualPause = false;
    startLoop(list[i]);
    camera.position.copy(workStart(list[i]));
    lookTarget.copy(v3(list[i].focus));
    camera.lookAt(lookTarget);
    camera.updateMatrixWorld();
    emit();
  }

  function stop(exitMs?: number) {
    if (!phase || phase.kind === 'exit') return;
    const h = opts.home();
    const focus = lookTarget.clone();
    phase = makePhase('exit', new Path([camera.position.clone(), h.position]), ms(exitMs ?? opts.config().durations.exitMs), [focus, h.target], [focus, h.target]);
    phase.q0 = camera.quaternion.clone();
    phase.q1 = new Quaternion().setFromRotationMatrix(new Matrix4().lookAt(h.position, h.target, UP));
    manualPause = false;
    setUserOrbit(false);
    emit();
  }

  const qDesired = new Quaternion();
  const qTmp = new Quaternion();
  const mLook = new Matrix4();
  const onPath = new Vector3();
  const local = new Vector3();
  const half = new Vector3();
  /** Ramène `p` dans la boîte orientée (repère local tourné autour de la verticale). */
  /** Ramène `p` dans la boîte, agrandie de `grow` m de chaque côté. */
  function clampToBox(p: Vector3, b: TourBounds, grow = 0) {
    const a = MathUtils.degToRad(b.rotationY ?? 0);
    local.set(p.x - b.center[0], p.y - b.center[1], p.z - b.center[2]).applyAxisAngle(UP, -a);
    half.set(b.size[0] / 2 + grow, b.size[1] / 2 + grow, b.size[2] / 2 + grow);
    local.clamp(half.clone().negate(), half).applyAxisAngle(UP, a);
    p.set(local.x + b.center[0], local.y + b.center[1], local.z + b.center[2]);
  }
  /**
   * Limite adoucie : la caméra peut dépasser un peu la boîte (au plus `soft` m), puis y
   * revient en douceur, au lieu de s'arrêter net. Renvoie le dépassement (m).
   */
  const inBox = new Vector3();
  function softClamp(p: Vector3, b: TourBounds, dt: number) {
    const soft = Math.min(4, 0.15 * Math.max(...b.size));
    clampToBox(p, b, soft);
    inBox.copy(p);
    clampToBox(inBox, b);
    const over = p.distanceTo(inBox);
    p.lerp(inBox, 1 - Math.exp(-6 * dt));
    return over;
  }
  /**
   * Sortie par le dézoom (option de l'œuvre) : avancement 0–1. Monte tant qu'on dézoome
   * contre la limite, redescend sinon ; à 1, retour à la vue extérieure.
   */
  let exitProgress = 0;
  let exitPushAt = 0;
  const EXIT_PUSH = 0.45; // dézoom cumulé (en part de la distance) pour sortir
  let lastDist = 0;

  /** Point du parcours de la boucle à la distance courante. */
  function loopPoint(p: Phase, out: Vector3) {
    const len = p.path.length;
    const u = len > 0 ? (((p.s % len) + len) % len) / len : 0;
    return p.path.at(Number.isFinite(u) ? u : 0, out);
  }

  /** Avance la visite ; renvoie true quand la sortie est terminée (rendre la main à l'orbite). */
  function update(dt: number): boolean {
    if (!phase) return false;
    const cfg = opts.config();
    let finished = false;

    if (phase.kind === 'loop') {
      const w = works()[index];
      lookTarget.copy(phase.lookTo);
      cutScale = 0;

      if (user === 'drag') {
        // L'utilisateur a la main : orbite autour du focus, limitée à la boîte de l'œuvre.
        userOrbit.update(dt);
        if (w?.bounds) {
          // Dézoom depuis l'image précédente (molette et pincement agissent entre deux images).
          const d = camera.position.distanceTo(userOrbit.target);
          const zoomOut = lastDist > 0 ? d / lastDist - 1 : 0;
          const over = softClamp(camera.position, w.bounds, dt);
          lastDist = camera.position.distanceTo(userOrbit.target);
          camera.lookAt(userOrbit.target);
          const now = performance.now();
          if (w.zoomOutExit && zoomOut > 1e-4 && over > 0.05) {
            exitProgress = Math.min(1, exitProgress + zoomOut / EXIT_PUSH);
            exitPushAt = now;
            lastInteract = now;
          } else if (now - exitPushAt > 600) exitProgress = Math.max(0, exitProgress - dt * 0.5);
          if (exitProgress >= 1) {
            exitProgress = 0;
            if (opts.exitHere) opts.exitHere();
            else stop();
            return false;
          }
        }
        const delay = cubeMode ? (cfg.cubeResumeMs ?? 5000) : cfg.resumeDelayMs;
        if (!dragging && held === null && performance.now() - lastInteract > delay) {
          beginReturn();
          emit();
        }
        camera.updateMatrixWorld();
        return false;
      }
      if (user === 'return') {
        ret.t = Math.min(ret.t + dt / RETURN_S, 1);
        const e = easeInOut(ret.t);
        loopPoint(phase, onPath);
        camera.position.lerpVectors(ret.pos, onPath, e);
        mLook.lookAt(onPath, lookTarget, UP);
        qDesired.setFromRotationMatrix(mLook);
        camera.quaternion.slerpQuaternions(ret.quat, qDesired, e);
        camera.updateMatrixWorld();
        if (ret.t >= 1) {
          user = null;
          emit();
        }
        return false;
      }

      // Boucle fermée 1→2→…→n→1 à vitesse constante (mise en vitesse au départ).
      if (!manualPause && !reduced) {
        phase.ramp = Math.min(phase.ramp + dt / RAMP_S, 1);
        phase.s += (Number.isFinite(cfg.loopSpeed) ? cfg.loopSpeed : 0.8) * easeInOut(phase.ramp) * dt;
      }
      loopPoint(phase, camera.position);
    } else {
      if (!manualPause) phase.elapsed += dt;
      const t = Math.min(phase.elapsed / phase.duration, 1);
      const e = easeInOut(t);
      phase.path.at(e, camera.position);
      lookTarget.lerpVectors(phase.lookFrom, phase.lookTo, e);
      cutTarget.lerpVectors(phase.cutFrom, phase.cutTo, e);
      if (phase.kind === 'enter') cutScale = 1 - smoothstep(cfg.cutFadeStart, 1, e);
      else if (phase.kind === 'exit') cutScale = smoothstep(0, 1 - cfg.cutFadeStart, e);
      else cutScale = 0;

      if (t >= 1) {
        if (phase.kind === 'exit') {
          phase = null;
          index = -1;
          finished = true;
          emit();
        } else {
          startLoop(works()[index]);
          emit();
        }
      }
    }

    // Orientation : vise lookTarget, rattrapée en douceur (pas de saut aux points).
    // Transition entre œuvres : pivot direct de l'orientation de départ à celle d'arrivée.
    // Entrée, sortie : de l'orientation de départ à celle de l'arrivée, directement (sans
    // retard à rattraper : ni virage brusque près du point visé, ni recalage ou
    // accélération à la fin), sur la plage réglée, avec départ et arrivée en douceur.
    let direct = false;
    if (phase?.turn) qDesired.slerpQuaternions(phase.turn.from, phase.turn.to, easeInOut(Math.min(phase.elapsed / phase.duration, 1)));
    else if (phase?.q0 && phase.q1 && (phase.kind === 'enter' || phase.kind === 'exit')) {
      direct = true;
      // Plage en part de la durée (comme les découpes de la transition).
      const k = Math.min(phase.elapsed / phase.duration, 1);
      const [a, b] = opts.turnRange?.(phase.kind) ?? [0, 1];
      const r = MathUtils.smoothstep(k, a, Math.max(b, a + 1e-3));
      qDesired.slerpQuaternions(phase.q0, phase.q1, r);
      lookTarget.lerpVectors(phase.lookFrom, phase.lookTo, r);
    } else {
      mLook.lookAt(camera.position, lookTarget, UP);
      qDesired.setFromRotationMatrix(mLook);
    }
    if (finished || direct) camera.quaternion.copy(qDesired);
    else camera.quaternion.slerp(qDesired, 1 - Math.exp(-TURN_RATE * dt));
    camera.updateMatrixWorld();
    return finished;
  }

  return {
    get active() {
      return phase !== null;
    },
    get state() {
      return phase?.kind ?? 'idle';
    },
    lookTarget,
    cutTarget,
    get cutScale() {
      return cutScale;
    },
    status,
    update,
    /** Pause demandée au bouton (le cycle des points d'intérêt s'arrête aussi). */
    get manualPaused() {
      return manualPause;
    },
    /** Destination à précharger en haute définition (position + point visé), ou null. */
    lookahead(): { position: Vector3; target: Vector3 } | null {
      if (!phase || phase.kind === 'exit') return null;
      const w = works()[index];
      if (!w) return null;
      const pts = w.cameraPoints;
      // En boucle : le point le plus éloigné du départ ; sinon le premier point de l'œuvre visée.
      const p = phase.kind === 'loop' && pts.length > 1 ? v3(pts[Math.floor(pts.length / 2)]) : workStart(w);
      return { position: p, target: v3(w.focus) };
    },
    /** Démarre sur l'œuvre `i` ; `fromLook` : point regardé au départ (sinon la cible d'orbite). */
    start(i = 0, fromLook?: Vector3, enterMs?: number) {
      manualPause = false;
      goTo(i, fromLook, enterMs);
    },
    goTo,
    jumpTo,
    next() {
      if (phase) goTo(index + 1);
    },
    prev() {
      if (phase) goTo(index - 1);
    },
    stop,
    togglePause() {
      if (!phase || phase.kind === 'exit') return;
      // Pendant une prise en main, le bouton relance directement le parcours.
      if (user === 'drag') {
        beginReturn();
        manualPause = false;
      } else {
        manualPause = !manualPause;
      }
      emit();
    },
    /** Bouton cube : orbite libre autour de l'œuvre (interface masquée) sans glisser. */
    orbit() {
      if (!phase || phase.kind !== 'loop' || user === 'drag') return;
      user = 'drag';
      cubeMode = true;
      dragging = false;
      lastInteract = performance.now();
      emit();
    },
    /**
     * Orbite libre : suspend (true) ou relance (false) le décompte du retour au parcours,
     * là où il en était.
     */
    holdReturn(on: boolean) {
      if (on && held === null) held = performance.now() - lastInteract;
      else if (!on && held !== null) {
        lastInteract = performance.now() - held;
        held = null;
      }
    },
    /** Bouton retour : reprend tout de suite le parcours après une prise en main. */
    resume() {
      if (user !== 'drag') return;
      beginReturn();
      manualPause = false;
      emit();
    },
    /** Sortie par le dézoom en cours : 0–1 (0 : aucune). */
    get exitProgress() {
      return exitProgress;
    },
    get hasDragged() {
      return hasDragged;
    },
    /** Temps restant (s) de l'entrée, de la transition ou de la sortie en cours ; Infinity en boucle. */
    /** Avancement (0–1) de l'entrée, de la transition ou de la sortie en cours ; 0 en boucle. */
    get phaseProgress() {
      if (!phase || phase.kind === 'loop') return 0;
      return Math.min(phase.elapsed / phase.duration, 1);
    },
    get phaseRemaining() {
      if (!phase || phase.kind === 'loop') return Infinity;
      return phase.duration - phase.elapsed;
    },
    onChange(l: (s: TourStatus) => void) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    /** Gestes de l'utilisateur acceptés ou non (vue de contrôle du back-office). */
    setInput(on: boolean) {
      inputOn = on;
      userOrbit.enabled = orbitWanted && on;
      if (!on) press = null;
    },
    /** Fin de visite immédiate (sans animation), ex. avant un aperçu dans l'éditeur. */
    cancel() {
      phase = null;
      index = -1;
      setUserOrbit(false);
      emit();
    },
    dispose() {
      opts.dom.removeEventListener('wheel', onWheel);
      opts.dom.removeEventListener('pointerdown', onPress, { capture: true });
      opts.dom.removeEventListener('pointermove', onMove);
      userOrbit.dispose();
      listeners.clear();
    },
  };
}

export type Tour = ReturnType<typeof createTour>;
