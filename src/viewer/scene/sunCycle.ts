import {
  BufferGeometry,
  CanvasTexture,
  Euler,
  Float32BufferAttribute,
  Group,
  LineBasicMaterial,
  LineLoop,
  MathUtils,
  Matrix3,
  Matrix4,
  Quaternion,
  SRGBColorSpace,
  Sprite,
  SpriteMaterial,
  Vector3,
  type Object3D,
} from 'three';
import { DEFAULT_SUN_CYCLE, type SunCycleDef } from '../config/scene-model';

/**
 * CYCLE DU SOLEIL : une trajectoire sur 24 h, orientée dans la scène.
 *
 * Trajectoire de base (avant orientation) : le soleil tourne autour de l'axe vertical à
 * hauteur constante (« durée du jour ») ; midi vers +Z. L'orientation (rotation Y, X, Z)
 * incline et tourne ce cercle : c'est elle qui fait lever et coucher le soleil. Le cycle
 * par défaut ressemble à une journée d'été sous nos latitudes.
 */

const SEASON_DEG = 23.44;
const wrap = (h: number) => ((h % 24) + 24) % 24;
const e = new Euler(0, 0, 0, 'YXZ');
const q = new Quaternion();
const v = new Vector3();

/** Orientation du cycle (quaternion). */
export const cycleQuaternion = (c: SunCycleDef, out = new Quaternion()) =>
  out.setFromEuler(e.set(MathUtils.degToRad(c.rotation[0]), MathUtils.degToRad(c.rotation[1]), MathUtils.degToRad(c.rotation[2]), 'YXZ'));

/** Point de la trajectoire de base à l'heure h (vecteur unitaire, avant orientation). */
function basePoint(c: SunCycleDef, hour: number, out: Vector3) {
  const H = ((wrap(hour + c.offset) - 12) / 24) * Math.PI * 2;
  const d = MathUtils.degToRad(MathUtils.clamp(c.season, -1, 1) * SEASON_DEG);
  return out.set(-Math.cos(d) * Math.sin(H), Math.sin(d), Math.cos(d) * Math.cos(H));
}

/** Direction du soleil (scène) à l'heure h sur le cycle. */
export function cycleDirection(c: SunCycleDef, hour: number, out = new Vector3()) {
  return basePoint(c, hour, out).applyQuaternion(cycleQuaternion(c, q));
}

const qh = new Quaternion();
const yAxis = new Vector3(0, 1, 0);
const m4 = new Matrix4();
/**
 * Repère des étoiles à l'heure h (monde → ciel) : la voûte tourne avec la trajectoire du
 * soleil, autour du même axe. Sans cycle (soleil fixe) : voûte immobile.
 */
export function cycleStarFrame(c: SunCycleDef | null, hour: number, out = new Matrix3()) {
  if (!c) return out.identity();
  const H = ((wrap(hour + c.offset) - 12) / 24) * Math.PI * 2;
  cycleQuaternion(c, q).multiply(qh.setFromAxisAngle(yAxis, -H)).invert();
  return out.setFromMatrix4(m4.makeRotationFromQuaternion(q));
}

/** Azimut / hauteur du soleil à l'heure h sur le cycle. */
export function cycleSun(c: SunCycleDef, hour: number) {
  const d = cycleDirection(c, hour, v);
  const r2 = (x: number) => Math.round(x * 100) / 100;
  return { azimuth: r2(MathUtils.radToDeg(Math.atan2(d.x, d.z))), elevation: r2(MathUtils.radToDeg(Math.asin(MathUtils.clamp(d.y, -1, 1)))) };
}

/** Résumé d'un cycle : hauteur au plus haut (et son heure), lever et coucher (null : pas de lever / coucher). */
export function cycleSummary(c: SunCycleDef) {
  let max = -90;
  let maxHour = 12;
  let rise: number | null = null;
  let set: number | null = null;
  const step = 1 / 12;
  let prev = cycleSun(c, 0).elevation;
  for (let h = step; h <= 24 + 1e-9; h += step) {
    const el = cycleSun(c, h).elevation;
    if (el > max) [max, maxHour] = [el, h];
    if (prev < 0 && el >= 0) rise = h - step * (el / (el - prev));
    if (prev >= 0 && el < 0) set = h - step * (el / (el - prev));
    prev = el;
  }
  return { max: Math.round(max), maxHour: wrap(maxHour), rise: rise === null ? null : wrap(rise), set: set === null ? null : wrap(set) };
}

/** Mélange de deux cycles (t de 0 à 1) : orientation sur la sphère, le reste linéaire. */
export function mixCycles(a: SunCycleDef, b: SunCycleDef, t: number): SunCycleDef {
  const qa = cycleQuaternion(a);
  const qb = cycleQuaternion(b);
  e.setFromQuaternion(qa.slerp(qb, t), 'YXZ');
  const r1 = (x: number) => Math.round(MathUtils.radToDeg(x) * 100) / 100;
  // Décalage d'heure par le plus court sur 24 h.
  let dOff = wrap(b.offset - a.offset);
  if (dOff > 12) dOff -= 24;
  return { rotation: [r1(e.x), r1(e.y), r1(e.z)], season: a.season + (b.season - a.season) * t, offset: a.offset + dOff * t };
}

export const sameCycle = (a: SunCycleDef | null, b: SunCycleDef | null) => JSON.stringify(a) === JSON.stringify(b);
export const fullCycle = (c?: Partial<SunCycleDef>): SunCycleDef => ({ ...DEFAULT_SUN_CYCLE, ...c, rotation: [...(c?.rotation ?? DEFAULT_SUN_CYCLE.rotation)] as [number, number, number] });

// ---- Repère 3D du cycle (back-office) ---------------------------------------------------

function label(text: string, color: string) {
  const c = document.createElement('canvas');
  c.width = 96;
  c.height = 48;
  const g = c.getContext('2d')!;
  g.fillStyle = 'rgba(20, 22, 30, 0.78)';
  g.beginPath();
  g.roundRect(2, 6, 92, 36, 18);
  g.fill();
  g.fillStyle = color;
  g.font = '600 22px system-ui, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text, 48, 25);
  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  const s = new Sprite(new SpriteMaterial({ map: tex, sizeAttenuation: false, depthTest: false, transparent: true }));
  s.scale.set(0.05, 0.025, 1);
  s.renderOrder = 1000;
  return s;
}

/**
 * Trajectoire du soleil dessinée autour du monument : cercle des 24 h (plein le jour,
 * estompé la nuit, via la couleur), repères 0 h / 6 h / 12 h / 18 h. `object` porte
 * l'orientation du cycle : c'est la cible du gizmo de rotation.
 */
export function createCycleHelper(parent: Object3D, center: Vector3, radius: number) {
  const object = new Group();
  object.name = 'cycle-soleil';
  object.rotation.order = 'YXZ';
  object.position.copy(center);
  object.visible = false;
  parent.add(object);
  const pathMat = new LineBasicMaterial({ vertexColors: true, depthTest: false, transparent: true, opacity: 0.85 });
  const path = new LineLoop(new BufferGeometry(), pathMat);
  path.renderOrder = 998;
  object.add(path);
  const marks = (
    [
      [0, '0 h', '#a9c1ff'],
      [6, '6 h', '#ffa94d'],
      [12, '12 h', '#ffd43b'],
      [18, '18 h', '#ff8787'],
    ] as const
  ).map(([hour, text, color]) => {
    const s = label(text, color);
    object.add(s);
    return { hour, s };
  });

  /** Redessine la trajectoire pour le cycle `c` (forme, repères, orientation). */
  function set(c: SunCycleDef) {
    const pos: number[] = [];
    const col: number[] = [];
    const rq = cycleQuaternion(c);
    for (let i = 0; i < 96; i++) {
      const h = (i / 96) * 24;
      basePoint(c, h, v);
      pos.push(v.x * radius, v.y * radius, v.z * radius);
      // Couleur : jaune au-dessus de l'horizon (dans la scène), bleu en dessous.
      const up = v.clone().applyQuaternion(rq).y >= 0;
      col.push(...(up ? [1, 0.83, 0.23] : [0.45, 0.55, 0.85]));
    }
    path.geometry.setAttribute('position', new Float32BufferAttribute(pos, 3));
    path.geometry.setAttribute('color', new Float32BufferAttribute(col, 3));
    path.geometry.computeBoundingSphere();
    for (const m of marks) m.s.position.copy(basePoint(c, m.hour, v)).multiplyScalar(radius * 1.06);
    object.quaternion.copy(rq);
    object.updateMatrixWorld(true);
  }
  set(DEFAULT_SUN_CYCLE);

  return {
    object,
    set,
    /** Orientation actuelle de l'objet (après un geste au gizmo), en degrés Y, X, Z. */
    rotation(): [number, number, number] {
      e.setFromQuaternion(object.quaternion, 'YXZ');
      const r = (x: number) => Math.round(MathUtils.radToDeg(x) * 10) / 10;
      return [r(e.x), r(e.y), r(e.z)];
    },
    dispose() {
      parent.remove(object);
      path.geometry.dispose();
      pathMat.dispose();
      for (const m of marks) {
        (m.s.material as SpriteMaterial).map?.dispose();
        m.s.material.dispose();
      }
    },
  };
}
export type CycleHelper = ReturnType<typeof createCycleHelper>;
