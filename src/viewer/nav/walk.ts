import { DoubleSide, MathUtils, Mesh, MeshBasicMaterial, RingGeometry, Vector2, Vector3, type PerspectiveCamera, type Scene } from 'three';
import { DEFAULT_WALK_EASE, type WalkMode } from '../config/types';
import { cubicBezier, type Ease } from '../config/motion';
import type { NavMesh, P3 } from './navmesh';

/**
 * DÉPLACEMENT AU SOL : la caméra est à hauteur d'yeux au-dessus du maillage de marche.
 * - Glisser : regarder autour de soi (tourner, lever / baisser les yeux).
 * - Toucher / cliquer le sol : un repère apparaît, la caméra suit le plus court chemin dans
 *   les zones de marche (un point hors zone mène au bord le plus proche) ; le regard se
 *   tourne en douceur vers la direction de marche, sauf si le visiteur regarde ailleurs.
 */
export interface WalkOptions {
  camera: PerspectiveCamera;
  dom: HTMLElement;
  scene: Scene;
  nav: () => NavMesh | null;
  settings: () => WalkMode;
  /** Surface visible sous un point de l'écran (maillages visés, splats). */
  pickSurface: (ndc: Vector2) => Vector3 | null;
}

const TAP_PX = 8;
const TAP_MS = 450;
/** Virage du regard vers la marche (1/s), par défaut. */
const TURN = 2.6;
const PITCH_MAX = MathUtils.degToRad(70);

export function createWalk(o: WalkOptions) {
  const { camera, dom } = o;
  let active = false;
  let yaw = 0;
  let pitch = 0;
  /** Point au sol de la caméra. */
  const ground = new Vector3();
  /** Hauteur du sol lissée (pas de sursaut aux points de relief). */
  let groundY = 0;
  let path: Vector3[] | null = null;
  let seg = 0;
  /** Trajet en cours : longueur, temps écoulé, distance déjà parcourue (courbe de vitesse). */
  let pathLen = 0;
  let pathT = 0;
  let travelled = 0;
  let easeKey = '';
  let easeFn = (t: number) => t;
  const easeOf = (e: Ease) => {
    const k = e.join(',');
    if (k !== easeKey) {
      easeKey = k;
      easeFn = cubicBezier(e);
    }
    return easeFn;
  };
  /** Dernier geste de regard : le regard ne suit pas la marche juste après. */
  let lookedAt = 0;

  // Repère d'arrivée : anneau à plat sur le sol.
  const ring = new Mesh(new RingGeometry(0.28, 0.4, 40), new MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.9, depthTest: false, depthWrite: false, side: DoubleSide }));
  ring.rotation.x = -Math.PI / 2;
  ring.renderOrder = 1000;
  ring.visible = false;
  ring.name = 'walk-target';
  o.scene.add(ring);
  let ringFade = 0;

  // INVITATION : à l'arrivée au sol, un anneau clignote sur le sol quelques mètres devant
  // (la bulle d'aide est alors en haut de l'écran, elle ne le cache pas) : il montre où toucher.
  // Effacé au premier geste. Même anneau que le repère d'arrivée.
  const invite = new Mesh(ring.geometry, new MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0, depthTest: false, depthWrite: false, side: DoubleSide }));
  invite.rotation.x = -Math.PI / 2;
  invite.renderOrder = 1000;
  invite.visible = false;
  invite.name = 'walk-invite';
  o.scene.add(invite);
  let inviteT = 0;
  /** Bas de l'écran réservé aux boutons (coordonnées normalisées) : l'anneau reste au-dessus. */
  const INVITE_MIN_NDC_Y = -0.72;
  function placeInvite() {
    const nav = o.nav();
    if (!nav) return;
    // Point du sol dans l'axe du regard, vers 4 m (assez près pour que l'anneau se lise bien),
    // éloigné au besoin pour rester au-dessus des boutons du bas ; dans les zones de marche.
    const fwd = new Vector3(-Math.sin(yaw), 0, -Math.cos(yaw));
    const ndc = new Vector3();
    let best: [number, number, number] | null = null;
    for (let d = 4; d <= 12; d += 1) {
      const c = nav.closest(ground.x + fwd.x * d, ground.z + fwd.z * d);
      if (!c || Math.hypot(c.p[0] - ground.x, c.p[2] - ground.z) < 2.5) continue;
      ndc.set(c.p[0], c.p[1], c.p[2]).project(camera);
      if (ndc.z > 1 || Math.abs(ndc.x) > 0.7) continue;
      best ??= c.p as [number, number, number];
      if (ndc.y >= INVITE_MIN_NDC_Y) {
        best = c.p as [number, number, number];
        break;
      }
    }
    if (!best) return;
    invite.position.set(best[0], best[1] + 0.04, best[2]);
    invite.visible = true;
    inviteT = 0;
  }

  const eye = () => o.settings().eyeHeight;
  const ndcOf = (e: PointerEvent) => {
    const r = dom.getBoundingClientRect();
    return new Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  };
  function applyCamera() {
    camera.position.set(ground.x, groundY + eye(), ground.z);
    camera.rotation.set(pitch, yaw, 0, 'YXZ');
    camera.updateMatrixWorld();
  }

  /** Pose de départ : point du maillage le plus proche de `near`, regard horizontal selon `dir`. */
  function poseNear(near: Vector3, dir: Vector3, start?: WalkMode['start']) {
    const nav = o.nav();
    if (!nav) return null;
    const from: P3 = start ? start.position : [near.x, near.y, near.z];
    const c = nav.closest(from[0], from[2]);
    if (!c) return null;
    const position = new Vector3(c.p[0], c.p[1] + eye(), c.p[2]);
    const look = start?.look ? new Vector3(...start.look) : position.clone().add(new Vector3(dir.x, 0, dir.z).normalize().multiplyScalar(10));
    // Regard horizontal (à hauteur d'yeux) : la marche commence en regardant devant soi.
    if (!start?.look) look.y = position.y;
    return { position, target: look, ground: c.p };
  }

  // ---- Gestes -------------------------------------------------------------------------
  let down: { id: number; x: number; y: number; t: number; lx: number; ly: number; moved: boolean } | null = null;
  const onDown = (e: PointerEvent) => {
    if (!active || down || (e.pointerType === 'mouse' && e.button !== 0)) return;
    invite.visible = false;
    down = { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now(), lx: e.clientX, ly: e.clientY, moved: false };
    dom.setPointerCapture?.(e.pointerId);
  };
  const onMove = (e: PointerEvent) => {
    if (!active || !down || e.pointerId !== down.id) return;
    const dx = e.clientX - down.lx;
    const dy = e.clientY - down.ly;
    down.lx = e.clientX;
    down.ly = e.clientY;
    if (!down.moved && Math.hypot(e.clientX - down.x, e.clientY - down.y) <= TAP_PX) return;
    down.moved = true;
    // Le paysage suit le doigt (× vitesse du regard) : champ de vue / hauteur de l'écran par pixel.
    const k = (MathUtils.degToRad(camera.fov) / Math.max(dom.clientHeight, 1)) * (o.settings().lookSpeed ?? 1);
    yaw += dx * k;
    pitch = MathUtils.clamp(pitch + dy * k, -PITCH_MAX, PITCH_MAX);
    lookedAt = performance.now();
  };
  const onUp = (e: PointerEvent) => {
    if (!down || e.pointerId !== down.id) return;
    const d = down;
    down = null;
    dom.releasePointerCapture?.(e.pointerId);
    if (!active || d.moved || performance.now() - d.t > TAP_MS) return;
    goTo(ndcOf(e));
  };
  dom.addEventListener('pointerdown', onDown);
  dom.addEventListener('pointermove', onMove);
  dom.addEventListener('pointerup', onUp);
  dom.addEventListener('pointercancel', onUp);

  /** Marche vers le point du sol sous `ndc`. */
  function goTo(ndc: Vector2) {
    const nav = o.nav();
    const hit = nav ? o.pickSurface(ndc) : null;
    if (!nav || !hit) return false;
    const pts = nav.findPath([ground.x, ground.y, ground.z], [hit.x, hit.y, hit.z]);
    if (!pts || pts.length < 2) return false;
    path = pts.map((p) => new Vector3(...p));
    seg = 0;
    pathLen = 0;
    for (let i = 0; i < path.length - 1; i++) pathLen += path[i].distanceTo(path[i + 1]);
    pathT = 0;
    travelled = 0;
    const end = path.at(-1)!;
    ring.position.set(end.x, end.y + 0.04, end.z);
    ring.visible = true;
    ring.scale.setScalar(1);
    ringFade = 1;
    (ring.material as MeshBasicMaterial).opacity = 0.9;
    // Le regard part vers la destination (sauf geste récent).
    lookedAt = 0;
    invite.visible = false;
    return true;
  }

  const tmp = new Vector3();
  function update(dt: number) {
    if (!active) return;
    if (path) {
      // Courbe de vitesse (comme les plans du parcours) : durée = longueur / vitesse moyenne,
      // avancement le long du chemin selon la courbe.
      const s = o.settings();
      const duration = pathLen / Math.max(0.05, s.speed);
      pathT += dt;
      const k = duration > 0 ? Math.min(1, pathT / duration) : 1;
      const target = k >= 1 ? pathLen + 1 : pathLen * easeOf(s.ease ?? DEFAULT_WALK_EASE)(k);
      let step = Math.max(0, target - travelled);
      travelled += step;
      while (path && step > 0) {
        const next = path[seg + 1];
        const d = ground.distanceTo(next);
        if (d <= step) {
          ground.copy(next);
          step -= d;
          seg++;
          if (seg >= path.length - 1) path = null;
        } else {
          ground.addScaledVector(tmp.subVectors(next, ground).normalize(), step);
          step = 0;
        }
      }
      // Regard vers la marche : cap du segment en cours, tourné en douceur.
      const turn = s.turnSpeed ?? TURN;
      if (path && performance.now() - lookedAt > 1500) {
        tmp.subVectors(path[seg + 1], ground);
        if (tmp.x * tmp.x + tmp.z * tmp.z > 1e-6) {
          const heading = Math.atan2(-tmp.x, -tmp.z);
          const delta = Math.atan2(Math.sin(heading - yaw), Math.cos(heading - yaw));
          yaw += delta * (1 - Math.exp(-turn * dt));
          pitch *= Math.exp(-turn * dt * 0.5);
        }
      }
    }
    groundY += (ground.y - groundY) * (1 - Math.exp(-8 * dt));
    applyCamera();
    // Invitation : pulsation (s'agrandit en s'effaçant), apparition douce.
    if (invite.visible) {
      inviteT += dt;
      const k = (inviteT % 1.4) / 1.4;
      const fadeIn = Math.min(1, inviteT / 0.6);
      // Plus grand que le repère d'arrivée : il doit se voir à plusieurs mètres.
      invite.scale.setScalar(1 + k * 0.8);
      (invite.material as MeshBasicMaterial).opacity = fadeIn * (0.35 + 0.65 * (1 - k) ** 1.5);
    }
    // Repère : s'efface une fois arrivé.
    if (ring.visible && !path) {
      ringFade -= dt * 1.5;
      (ring.material as MeshBasicMaterial).opacity = Math.max(0, ringFade) * 0.9;
      ring.scale.setScalar(1 + (1 - Math.max(0, ringFade)) * 0.4);
      if (ringFade <= 0) ring.visible = false;
    }
  }

  return {
    get active() {
      return active;
    },
    /** En marche (pour l'ombre : recalcul espacé pendant les trajets). */
    get moving() {
      return active && !!path;
    },
    /** Pose d'entrée (position des yeux, point regardé) depuis la caméra actuelle, ou null. */
    entryPose() {
      const target = camera.position.clone().add(camera.getWorldDirection(new Vector3()).multiplyScalar(30));
      return poseNear(target, camera.getWorldDirection(new Vector3()), o.settings().start ?? undefined);
    },
    /** Pose d'arrivée en un point des zones (bonhomme déposé) : regard dans l'axe de la caméra. */
    entryPoseAt(p: P3) {
      return poseNear(new Vector3(...p), camera.getWorldDirection(new Vector3()));
    },
    /** Prise en main à la pose atteinte (fin de la transition d'entrée). */
    start(groundPoint: P3) {
      ground.set(...groundPoint);
      groundY = ground.y;
      const dir = camera.getWorldDirection(new Vector3());
      yaw = Math.atan2(-dir.x, -dir.z);
      pitch = Math.asin(MathUtils.clamp(dir.y, -1, 1));
      path = null;
      active = true;
      applyCamera();
      placeInvite();
    },
    /** Fin de la marche (la sortie est animée par le scénario). */
    stop() {
      active = false;
      path = null;
      down = null;
      ring.visible = false;
      invite.visible = false;
    },
    goTo,
    update,
    dispose() {
      dom.removeEventListener('pointerdown', onDown);
      dom.removeEventListener('pointermove', onMove);
      dom.removeEventListener('pointerup', onUp);
      dom.removeEventListener('pointercancel', onUp);
      ring.geometry.dispose();
      (ring.material as MeshBasicMaterial).dispose();
      (invite.material as MeshBasicMaterial).dispose();
      o.scene.remove(ring, invite);
    },
  };
}
export type Walk = ReturnType<typeof createWalk>;
