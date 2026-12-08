import { DoubleSide, MathUtils, Mesh, MeshBasicMaterial, RingGeometry, Vector2, Vector3, type PerspectiveCamera, type Scene } from 'three';
import type { WalkMode } from '../config/types';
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
/** Accélération et freinage (m/s²) ; virage du regard (1/s). */
const ACCEL = 2.2;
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
  let speed = 0;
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
    // Le paysage suit le doigt : un degré de vue par pixel × champ / hauteur.
    const k = MathUtils.degToRad(camera.fov) / Math.max(dom.clientHeight, 1);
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
    const end = path.at(-1)!;
    ring.position.set(end.x, end.y + 0.04, end.z);
    ring.visible = true;
    ring.scale.setScalar(1);
    ringFade = 1;
    (ring.material as MeshBasicMaterial).opacity = 0.9;
    // Le regard part vers la destination (sauf geste récent).
    lookedAt = 0;
    return true;
  }

  const tmp = new Vector3();
  function update(dt: number) {
    if (!active) return;
    if (path) {
      // Distance restante le long du chemin : freinage avant l'arrivée.
      let left = ground.distanceTo(path[seg + 1]);
      for (let i = seg + 1; i < path.length - 1; i++) left += path[i].distanceTo(path[i + 1]);
      const vmax = o.settings().speed;
      const brake = Math.sqrt(2 * ACCEL * left);
      speed = Math.min(vmax, speed + ACCEL * dt, brake + 0.05);
      let step = speed * dt;
      while (path && step > 0) {
        const next = path[seg + 1];
        const d = ground.distanceTo(next);
        if (d <= step) {
          ground.copy(next);
          step -= d;
          seg++;
          if (seg >= path.length - 1) {
            path = null;
            speed = 0;
          }
        } else {
          ground.addScaledVector(tmp.subVectors(next, ground).normalize(), step);
          step = 0;
        }
      }
      // Regard vers la marche : cap du segment en cours, tourné en douceur.
      if (path && performance.now() - lookedAt > 1500) {
        tmp.subVectors(path[seg + 1], ground);
        if (tmp.x * tmp.x + tmp.z * tmp.z > 1e-6) {
          const heading = Math.atan2(-tmp.x, -tmp.z);
          const delta = Math.atan2(Math.sin(heading - yaw), Math.cos(heading - yaw));
          yaw += delta * (1 - Math.exp(-TURN * dt));
          pitch *= Math.exp(-TURN * dt * 0.5);
        }
      }
    }
    groundY += (ground.y - groundY) * (1 - Math.exp(-8 * dt));
    applyCamera();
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
    /** Prise en main à la pose atteinte (fin de la transition d'entrée). */
    start(groundPoint: P3) {
      ground.set(...groundPoint);
      groundY = ground.y;
      const dir = camera.getWorldDirection(new Vector3());
      yaw = Math.atan2(-dir.x, -dir.z);
      pitch = Math.asin(MathUtils.clamp(dir.y, -1, 1));
      path = null;
      speed = 0;
      active = true;
      applyCamera();
    },
    /** Fin de la marche (la sortie est animée par le scénario). */
    stop() {
      active = false;
      path = null;
      speed = 0;
      down = null;
      ring.visible = false;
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
      o.scene.remove(ring);
    },
  };
}
export type Walk = ReturnType<typeof createWalk>;
