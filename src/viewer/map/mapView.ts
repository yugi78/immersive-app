import {
  Box3,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  Group,
  Line,
  LineBasicMaterial,
  Sprite,
  SpriteMaterial,
  Vector4,
  MathUtils,
  Matrix4,
  OrthographicCamera,
  Plane,
  Quaternion,
  Ray,
  SRGBColorSpace,
  Vector3,
  WebGLRenderTarget,
  type Object3D,
  type Scene,
  type WebGLRenderer,
} from 'three';
import { LAYER_STRATA } from './strata';
import { LAYER_VECTORS } from './vectors';
import { DEFAULT_MAP_MODE, type MapConfig, type MapMode, type MapView } from '../config/types';

/** Calques de rendu : la carte ne montre que ce qui la concerne. */
export const LAYER_PLAN = 1; // sol + tranche de coupe (mini-carte)
export const LAYER_WALLS = 2; // carte : sol + maquette + scan, coupés par le plan de la vue
export const LAYER_IGN = 3; // carte IGN : affichée dans les vues qui la demandent
export const LAYER_FOCUS = 6; // repère du point de focus (back-office)
export const LAYER_ARROW = 7; // flèche du clic sur la carte

/** Marque des objets (et leurs descendants) comme visibles dans un calque de la carte. */
export function enableLayer(root: Object3D, layer: number) {
  root.traverse((o) => o.layers.enable(layer));
}

const UP = new Vector3(0, 1, 0);
const ZOOM_MIN = 1;
const ZOOM_MAX = 14;

/** Repère d'une vue : centre, axes de l'écran, profondeur et cadre (mètres). */
interface Frame {
  center: Vector3;
  right: Vector3;
  up: Vector3;
  forward: Vector3;
  width: number;
  height: number;
  /** Plan de coupe : passe par le centre, normal au regard ; on garde ce qui est au-delà. */
  clip: Plane;
}

/** Durée de la transition animée d'une vue à l'autre (s). */
const TRANSITION_S = 1.3;
const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

/** Zone de l'écran (px) où cadrer la vue : la carte évite titres et vignettes. */
export interface SafeRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface MapViewOptions {
  renderer: WebGLRenderer;
  scene: Scene;
  /** Emprise du Panthéon (cadre du plan). */
  box: Box3;
  config: () => MapConfig;
  mobile: () => boolean;
  /** Mode carte (Expérience) : vues à orientation libre. */
  mode?: () => MapMode | undefined;
  /** Vue affichée (null : carte fermée) : objets propres à la vue. */
  onView?: (v: MapView | null) => void;
  /** Repère du point de focus (back-office) : point et tige jusqu'au bas de la scène. */
  focusMarker?: boolean;
  /** Repère du back-office effacé (repère et boussole dessinés par les données du lieu en 3D). */
  markerHidden?: () => boolean;
  /** Gizmo du back-office actif : pas de rotation automatique (l'objet resterait insaisissable). */
  hold?: () => boolean;
  /** Surface visée par un rayon de la carte (objets affichés dans la vue), ou null. */
  pick?: (ray: Ray) => Vector3 | null;
  /** Clic réservé à un outil du back-office (tracé vectoriel) : la vue ne bouge pas. */
  clickBlocked?: () => boolean;
  /**
   * Découpes de la vue (formes de Rendu) : visées de la caméra vers le point de focus ;
   * `scale` (0–1) fond le passage d'une vue à l'autre. `ids` absent : aucune découpe.
   */
  cut?: (ids: string[] | undefined, camera: Vector3, target: Vector3, scale: number) => void;
  /** Clic sur la carte : le point de focus part vers le point visé (flèche). */
  /** `flat` : vue orientable (flèche posée à plat) ; faux : vue figée, sans flèche. */
  onFocusClick?: (r: { hit: Vector3; from: Vector3; to: Vector3; surface: boolean; flat: boolean }) => void;
}

/** Repère du point de focus : rond noir cerclé de blanc, taille fixe à l'écran, et sa tige. */
function createFocusMarker(scene: Scene) {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(32, 32, 30, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#111111';
  ctx.beginPath();
  ctx.arc(32, 32, 22, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(32, 32, 6, 0, Math.PI * 2);
  ctx.fill();
  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  const dot = new Sprite(new SpriteMaterial({ map: tex, depthTest: false, depthWrite: false, transparent: true, toneMapped: false }));
  dot.renderOrder = 20;
  const vp = new Vector4();
  dot.onBeforeRender = (r, _s, cam) => {
    const oc = cam as OrthographicCamera;
    r.getCurrentViewport(vp);
    const wpx = vp.z / (r.getRenderTarget() ? 1 : r.getPixelRatio());
    const k = oc.isOrthographicCamera && wpx > 0 ? (oc.right - oc.left) / oc.zoom / wpx : 0;
    dot.scale.set(22 * k, 22 * k, 1);
    dot.updateMatrixWorld();
  };
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(new Float32Array(6), 3));
  const stem = new Line(geo, new LineBasicMaterial({ color: '#ffffff', depthTest: false, transparent: true, opacity: 0.8, toneMapped: false }));
  stem.renderOrder = 19;
  const g = new Group();
  g.name = 'repere-focus-carte';
  g.add(stem, dot);
  g.traverse((x) => {
    x.layers.set(LAYER_FOCUS);
    x.frustumCulled = false;
  });
  g.visible = false;
  scene.add(g);
  return {
    /** Point de focus en `p`, tige jusqu'à la hauteur `floor`. */
    place(p: Vector3, floor: number) {
      g.visible = true;
      dot.position.copy(p);
      const a = geo.attributes.position as BufferAttribute;
      a.setXYZ(0, p.x, p.y, p.z);
      a.setXYZ(1, p.x, Math.min(floor, p.y), p.z);
      a.needsUpdate = true;
      geo.computeBoundingSphere();
    },
    hide() {
      g.visible = false;
    },
  };
}

/**
 * Carte interactive : rendu orthogonal EN DIRECT de la scène principale (net à
 * tous les zooms, le scan se charge en haute définition à la demande).
 * Chaque vue est un POINT : un centre et un regard (plan : vers le bas ; murs :
 * horizontal ; plafonds : vers le haut). Le plan de coupe passe par le point,
 * perpendiculaire au regard ; tout ce qui est devant est coupé. D'une vue à
 * l'autre, la caméra glisse et pivote (position, orientation, cadre et plan de
 * coupe interpolés). Zoom (molette, pincement) et déplacement (glisser) amortis.
 */
export function createMapView(o: MapViewOptions) {
  const { renderer, scene } = o;
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.5, 4000);
  const bg = new Color();
  let active = false;
  let view = 0;
  let frame: Frame;
  let safe: SafeRect = { left: 0, top: 0, width: 1, height: 1 };

  // Zoom et décalage (mètres, dans le plan de l'écran) : cible et valeur amortie.
  const want = { zoom: 1, x: 0, y: 0 };
  const cur = { zoom: 1, x: 0, y: 0 };

  // Orientation libre : la caméra tourne autour d'un point (azimut, élévation en degrés ;
  // élévation 90 : regard vers le bas). Le décalage est reporté sur ce point à chaque image,
  // pour que la rotation se fasse autour du centre de l'écran.
  const orbWant = { az: 0, el: 90 };
  const orbCur = { az: 0, el: 90 };
  let base: Frame | null = null;
  let pivot = new Vector3();
  let elMin = 0;
  const marker = o.focusMarker ? createFocusMarker(scene) : null;
  /** Point de focus : centre de l'écran ramené sur le plan de la vue (hauteur du point de la vue). */
  function focusPoint(out = new Vector3()) {
    out.copy(frame.center).addScaledVector(frame.right, cur.x).addScaledVector(frame.up, cur.y);
    if (!base) return out;
    // Vue libre : à la hauteur du point de focus ; vue figée : sur le plan de la vue.
    if (isFree()) return toFocusHeight(out, frame.forward);
    const n = base.forward;
    const dn = frame.forward.dot(n);
    if (Math.abs(dn) > 0.05) out.addScaledVector(frame.forward, -out.clone().sub(base.center).dot(n) / dn);
    return out;
  }
  let lastInput = performance.now();
  /** Réglages de position de la vue affichée (voir `refresh`). */
  let viewKey = '';
  const mode = () => o.mode?.() ?? DEFAULT_MAP_MODE;
  const viewAt = (i: number) => o.config()?.views?.[i];
  const isFree = (i = view) => {
    const v = viewAt(i);
    return !!v?.free && v.kind !== 'ceiling';
  };
  const zoomRange = () => (isFree() ? { min: mode().zoomMin, max: mode().zoomMax } : { min: ZOOM_MIN, max: ZOOM_MAX });
  /** Angles de départ d'une vue : plan vers le bas (tourné comme le plan), murs à l'horizontale. */
  function anglesOf(v: MapView) {
    if (v.orient) return { ...v.orient };
    if (v.kind === 'wall') return { az: v.yaw, el: 0 };
    const cfg = o.config();
    return { az: o.mobile() ? cfg.planRotationMobile : cfg.planRotationDesktop, el: 90 };
  }
  /** Repère d'une vue libre : autour du point, cadre et plan de coupe de la vue de départ. */
  function freeFrame(b: Frame, center: Vector3, az: number, el: number): Frame {
    const a = MathUtils.degToRad(az);
    const e = MathUtils.degToRad(el);
    const forward = new Vector3(-Math.sin(a) * Math.cos(e), -Math.sin(e), -Math.cos(a) * Math.cos(e));
    const up = new Vector3(-Math.sin(a) * Math.sin(e), Math.cos(e), -Math.cos(a) * Math.sin(e));
    const right = new Vector3().crossVectors(forward, up).normalize();
    return { center: center.clone(), right, up, forward, width: b.width, height: b.height, clip: b.clip };
  }

  /** Emprise du Panthéon sur des axes d'écran donnés (cadre du plan et des plafonds). */
  function footprint(right: Vector3, up: Vector3) {
    const b = o.box;
    const c = b.getCenter(new Vector3());
    let w = 0;
    let h = 0;
    for (const x of [b.min.x, b.max.x])
      for (const z of [b.min.z, b.max.z]) {
        const d = new Vector3(x - c.x, 0, z - c.z);
        w = Math.max(w, Math.abs(d.dot(right)) * 2);
        h = Math.max(h, Math.abs(d.dot(up)) * 2);
      }
    return { w: w * 1.06, h: h * 1.06 };
  }

  function frameFor(v: MapView): Frame {
    const center = new Vector3(...v.center);
    let forward: Vector3;
    let up: Vector3;
    let width = Math.max(v.width, 1);
    let height = Math.max(v.height, 1);
    if (v.kind === 'wall') {
      const a = MathUtils.degToRad(v.yaw);
      forward = new Vector3(-Math.sin(a), 0, -Math.cos(a));
      up = UP.clone();
    } else {
      // Plan (regard vers le bas) ou plafonds (vers le haut) : haut de l'image = -z,
      // tourné selon l'orientation du plan (écran large / mobile).
      const cfg = o.config();
      const rot = MathUtils.degToRad(o.mobile() ? cfg.planRotationMobile : cfg.planRotationDesktop);
      forward = new Vector3(0, v.kind === 'ceiling' ? 1 : -1, 0);
      up = new Vector3(0, 0, -1).applyAxisAngle(UP, rot);
    }
    const right = new Vector3().crossVectors(forward, up).normalize();
    if (v.kind !== 'wall') ({ w: width, h: height } = footprint(right, up));
    // Sans coupe : plan rejeté loin derrière la caméra (rien n'est coupé).
    const clip = v.cut === false ? new Plane().setFromNormalAndCoplanarPoint(forward, center.clone().addScaledVector(forward, -1e5)) : new Plane().setFromNormalAndCoplanarPoint(forward, center);
    const f: Frame = { center, right, up, forward, width, height, clip };
    // Orientation prise sur la carte : axes remplacés, cadre et coupe du type de vue gardés.
    return v.orient ? { ...freeFrame(f, center, v.orient.az, v.orient.el), clip } : f;
  }

  /** Vue de repli si la configuration est vide : plan au centre du Panthéon. */
  function fallback(): MapView {
    const c = o.box.getCenter(new Vector3());
    return { name: 'Plan', kind: 'plan', center: [c.x, o.box.min.y + 8, c.z], yaw: 0, width: 100, height: 100 };
  }

  function frameOf(i: number): Frame {
    const views = o.config()?.views ?? [];
    return frameFor(views[i] ?? views[0] ?? fallback());
  }

  /** Repère intermédiaire entre deux vues (t de 0 à 1) : glissement et rotation. */
  const qa = new Quaternion();
  const qb = new Quaternion();
  const mBasis = new Matrix4();
  const quatOf = (f: Frame, q: Quaternion) => q.setFromRotationMatrix(mBasis.makeBasis(f.right, f.up, f.forward.clone().negate()));
  function blend(a: Frame, b: Frame, t: number, cut = true): Frame {
    quatOf(a, qa);
    quatOf(b, qb);
    const q = qa.slerp(qb, t);
    const right = new Vector3(1, 0, 0).applyQuaternion(q);
    const up = new Vector3(0, 1, 0).applyQuaternion(q);
    const forward = new Vector3(0, 0, -1).applyQuaternion(q);
    const center = a.center.clone().lerp(b.center, t);
    return {
      center,
      right,
      up,
      forward,
      width: MathUtils.lerp(a.width, b.width, t),
      height: MathUtils.lerp(a.height, b.height, t),
      // Coupe pendant le passage seulement si les deux vues coupent (sinon : aucune).
      clip: new Plane().setFromNormalAndCoplanarPoint(forward, cut ? center : center.clone().addScaledVector(forward, -1e5)),
    };
  }
  /**
   * Passage d'une vue à l'autre : `to` est la vue d'arrivée avec son zoom intégré (pas de saut
   * de zoom au départ) ; à la fin, `end` (repère de la vue) et `zoom` reprennent la main.
   */
  let anim: { from: Frame; to: Frame; end: Frame; zoom: number; t: number; a: MapView | undefined; b: MapView | undefined } | null = null;
  /** Visibilité de la carte IGN (0–1) : fondu pendant le passage d'une vue à l'autre. */
  let ignMix = 0;
  /** Coupe nette au tracé (vue avec couches) : 0–1, en fondu pendant le passage. */
  let strataMix = 0;

  /** Carte IGN dans la vue rendue (voir `place`). */
  let ign = false;
  /** Couches stratigraphiques dans la vue rendue (carte IGN masquée). */
  let strata = false;
  /** Calques vectoriels dans la vue rendue. */
  let vectors = false;
  const layersOf = (v: MapView | undefined) => {
    ign = v?.ign === true;
    strata = v?.strata === true && !ign;
    vectors = (v?.layers?.length ?? 0) > 0;
    ignMix = ign ? 1 : 0;
    strataMix = strata ? 1 : 0;
  };
  /**
   * Pendant un passage : ce que montre l'une ou l'autre vue reste rendu ; la carte IGN passe
   * en fondu du début à la fin du trajet, les couches restent (la carte les recouvre).
   */
  const layersBetween = (a: MapView | undefined, b: MapView | undefined, t: number) => {
    const ia = a?.ign === true ? 1 : 0;
    const ib = b?.ign === true ? 1 : 0;
    ign = ia + ib > 0;
    strata = (a?.strata === true && a.ign !== true) || (b?.strata === true && b.ign !== true);
    vectors = (a?.layers?.length ?? 0) + (b?.layers?.length ?? 0) > 0;
    ignMix = MathUtils.lerp(ia, ib, t);
    const sa = a?.strata === true && a.ign !== true ? 1 : 0;
    const sb = b?.strata === true && b.ign !== true ? 1 : 0;
    strataMix = MathUtils.lerp(sa, sb, t);
  };
  /** Mètres par pixel CSS à zoom 1 : la vue entière tient dans la zone libre. */
  const baseScale = (f: Frame, r: SafeRect) => Math.max(f.width / Math.max(r.width, 1), f.height / Math.max(r.height, 1));

  /** Place une caméra orthogonale sur un repère, pour un écran w × h (px) et une zone libre. */
  function place(cam: OrthographicCamera, f: Frame, w: number, h: number, r: SafeRect, zoom: number, px: number, py: number) {
    const s = baseScale(f, r) / zoom;
    cam.left = (-w / 2) * s;
    cam.right = (w / 2) * s;
    cam.top = (h / 2) * s;
    cam.bottom = (-h / 2) * s;
    cam.zoom = 1;
    cam.updateProjectionMatrix();
    // Centre de la zone libre = centre de la vue + décalage utilisateur.
    const ox = px + (w / 2 - (r.left + r.width / 2)) * s;
    const oy = py + (r.top + r.height / 2 - h / 2) * s;
    cam.position.copy(f.center).addScaledVector(f.right, ox).addScaledVector(f.up, oy).addScaledVector(f.forward, -1500);
    cam.up.copy(f.up);
    cam.lookAt(cam.position.clone().add(f.forward));
    cam.updateMatrixWorld();
    cam.layers.set(LAYER_WALLS);
    cam.layers.enable(LAYER_ARROW);
    if (ign) cam.layers.enable(LAYER_IGN);
    if (strata) cam.layers.enable(LAYER_STRATA);
    if (vectors) cam.layers.enable(LAYER_VECTORS);
  }

  const size = () => ({ w: renderer.domElement.clientWidth || 1, h: renderer.domElement.clientHeight || 1 });

  /** Point du plan de l'écran (repère de la vue, mètres) sous un pixel, pour l'état `st`. */
  function screenToPlane(x: number, y: number, st: { zoom: number; x: number; y: number }) {
    const s = baseScale(frame, safe) / st.zoom;
    const cx = safe.left + safe.width / 2;
    const cy = safe.top + safe.height / 2;
    return { x: st.x + (x - cx) * s, y: st.y + (cy - y) * s };
  }

  function clampPan(st: { zoom: number; x: number; y: number }) {
    const z = zoomRange();
    st.zoom = MathUtils.clamp(st.zoom, z.min, z.max);
    st.x = MathUtils.clamp(st.x, -frame.width / 2, frame.width / 2);
    st.y = MathUtils.clamp(st.y, -frame.height / 2, frame.height / 2);
  }

  function setView(i: number, animate = false) {
    const to = frameOf(i);
    if (animate && active && frame) {
      // Départ = la vue telle qu'affichée : décalage et zoom intégrés au repère.
      const from: Frame = {
        ...frame,
        center: frame.center.clone().addScaledVector(frame.right, cur.x).addScaledVector(frame.up, cur.y),
        width: frame.width / cur.zoom,
        height: frame.height / cur.zoom,
      };
      const z = viewAt(i)?.zoom ?? 1;
      const a = viewAt(view);
      const b = viewAt(i);
      anim = { from, to: { ...to, width: to.width / z, height: to.height / z }, end: to, zoom: z, t: 0, a, b };
      frame = from;
    } else {
      anim = null;
      frame = to;
    }
    view = i;
    want.zoom = cur.zoom = anim ? 1 : (viewAt(i)?.zoom ?? 1);
    want.x = cur.x = 0;
    want.y = cur.y = 0;
    base = to;
    pivot = to.center.clone();
    { const nv = viewAt(i); viewKey = nv ? JSON.stringify([nv.center, nv.orient, nv.zoom, nv.kind, nv.yaw]) : ''; }
    const v = viewAt(i);
    if (v) {
      const g = anglesOf(v);
      Object.assign(orbWant, g);
      Object.assign(orbCur, g);
      elMin = Math.min(mode().minElevationDeg, g.el);
    }
    lastInput = performance.now();
    if (!anim) clampPan(want);
    cur.zoom = want.zoom;
    if (active) o.onView?.(viewAt(i) ?? null);
  }
  /** Vue libre : reporte le décalage sur le point, le garde sur le plan de la vue et dans son emprise. */
  function settleFree() {
    if (!base) return;
    pivot.addScaledVector(frame.right, cur.x).addScaledVector(frame.up, cur.y);
    want.x -= cur.x;
    want.y -= cur.y;
    cur.x = cur.y = 0;
    // Glisser le long du regard ne change pas l'image (vue orthogonale) : le point reste à
    // la hauteur du point de focus de la vue (déplacement à plat, comme la vue extérieure).
    toFocusHeight(pivot, frame.forward);
    const d = pivot.clone().sub(base.center);
    d.y = 0;
    const lim = Math.max(base.width, base.height) / 2;
    if (d.length() > lim) pivot.set(base.center.x, pivot.y, base.center.z).add(d.setLength(lim));
  }
  /** Ramène `p` le long du regard `dir` à la hauteur du point de focus (regard non horizontal). */
  function toFocusHeight(p: Vector3, dir: Vector3) {
    if (!base || Math.abs(dir.y) < 0.05) return p;
    return p.addScaledVector(dir, (base.center.y - p.y) / dir.y);
  }
  frame = frameOf(0);

  // ---- Rendu ------------------------------------------------------------------------
  function withMapState<T>(f: Frame, fn: () => T): T {
    const prevBg = scene.background;
    const prevClip = renderer.clippingPlanes;
    bg.set(o.config().background);
    scene.background = bg;
    renderer.clippingPlanes = [f.clip];
    try {
      return fn();
    } finally {
      scene.background = prevBg;
      renderer.clippingPlanes = prevClip;
    }
  }

  return {
    camera,
    get active() {
      return active;
    },
    get view() {
      return view;
    },
    /** Plan de coupe de la vue affichée, pour le LOD du scan. */
    get clip() {
      return frame.clip;
    },
    open(i = 0) {
      active = true;
      setView(i);
    },
    /** Points des œuvres affichés dans la vue courante. */
    get dotsShown() {
      return viewAt(view)?.dots !== false;
    },
    /** Vue telle qu'affichée (back-office) : point, orientation et zoom. */
    capture() {
      if (!active || anim) return null;
      const c = focusPoint();
      const f = frame.forward;
      const u = frame.up;
      const el = MathUtils.radToDeg(Math.asin(MathUtils.clamp(-f.y, -1, 1)));
      const az = Math.abs(f.y) < 0.999 ? Math.atan2(-f.x, -f.z) : Math.atan2(-u.x, -u.z);
      const r = (x: number, k = 100) => Math.round(x * k) / k;
      return { view, center: c.toArray().map((x) => r(x)) as [number, number, number], orient: { az: r(MathUtils.radToDeg(az), 10), el: r(el, 10) }, zoom: r(cur.zoom) };
    },
    /** La vue affichée tourne-t-elle (orientation libre) ? */
    /** Un outil du back-office (tracé vectoriel) prend les clics : la vue ne bouge pas. */
    get clickBlocked() {
      return !!o.clickBlocked?.();
    },
    get free() {
      return isFree();
    },
    /** Rotation à la main (pixels écran) : azimut, inclinaison bornée (jamais sous le sol). */
    rotateBy(dx: number, dy: number) {
      if (anim || !isFree()) return;
      orbWant.az -= dx * 0.3;
      orbWant.el = MathUtils.clamp(orbWant.el + dy * 0.3, elMin, 90);
      lastInput = performance.now();
    },
    /** Clic : la vue glisse pour centrer l'endroit cliqué (Expérience › Mode carte). */
    /**
     * Clic sur la carte : le point de focus va au point visé de la surface (vue libre : à sa
     * hauteur, comme la vue extérieure ; vue figée : sur le plan de la vue). Renvoie le point
     * touché et le déplacement (flèche), ou null.
     */
    focusAt(x: number, y: number): { hit: Vector3; from: Vector3; to: Vector3; surface: boolean; flat: boolean } | null {
      if (anim || !mode().clickMove || !base || o.clickBlocked?.()) return null;
      const { w, h } = size();
      const ray = new Ray();
      camera.updateMatrixWorld();
      ray.origin.set((x / w) * 2 - 1, -(y / h) * 2 + 1, -1).unproject(camera);
      camera.getWorldDirection(ray.direction);
      // Ce qui est devant le plan de coupe est retiré de l'image : la visée part du plan.
      const t = ray.distanceToPlane(frame.clip);
      if (t !== null && frame.clip.distanceToPoint(ray.origin) < 0) ray.origin.addScaledVector(ray.direction, t);
      const from = focusPoint();
      // Vue figée (image 2D) : le point glisse dans le plan de l'écran, à la profondeur du
      // focus — jamais vers une surface, pour ne pas sortir d'un bâtiment en vue de face.
      if (!isFree()) {
        const to = ray.origin.clone().addScaledVector(ray.direction, ray.distanceToPlane(new Plane().setFromNormalAndCoplanarPoint(frame.forward, from)) ?? 0);
        const d = to.clone().sub(from);
        want.x += d.dot(frame.right);
        want.y += d.dot(frame.up);
        clampPan(want);
        lastInput = performance.now();
        const r = { hit: to, from, to, surface: false, flat: false };
        o.onFocusClick?.(r);
        return r;
      }
      let hit = o.pick?.(ray) ?? null;
      const surface = !!hit;
      if (!hit) {
        // Rien sous le clic : le point du plan du focus.
        const p = ray.origin.clone();
        hit = isFree() ? toFocusHeight(p, ray.direction) : p.addScaledVector(ray.direction, ray.distanceToPlane(new Plane().setFromNormalAndCoplanarPoint(base.forward, base.center)) ?? 0);
      }
      const to = isFree() ? new Vector3(hit.x, from.y, hit.z) : hit.clone();
      const d = to.clone().sub(from);
      want.x += d.dot(frame.right);
      want.y += d.dot(frame.up);
      clampPan(want);
      lastInput = performance.now();
      const r = { hit, from, to, surface, flat: true };
      o.onFocusClick?.(r);
      return r;
    },
    centerAt(x: number, y: number) {
      if (anim || !mode().clickMove) return false;
      const p = screenToPlane(x, y, want);
      want.x = p.x;
      want.y = p.y;
      clampPan(want);
      lastInput = performance.now();
      return true;
    },
    /** Centre de la zone libre (px), si le clic centre la vue ; sinon null. */
    safeCenter() {
      return mode().clickMove ? { x: safe.left + safe.width / 2, y: safe.top + safe.height / 2 } : null;
    },
    /** Geste du visiteur : la rotation automatique attend de nouveau. */
    touch() {
      lastInput = performance.now();
    },
    close() {
      active = false;
      marker?.hide();
      renderer.clippingPlanes = [];
      o.cut?.(undefined, camera.position, camera.position, 0);
      o.onView?.(null);
    },
    setView,
    /** Réglages modifiés (back-office) : recadre la vue courante sans changer le zoom. */
    refresh() {
      if (!active) return;
      // Point, orientation ou zoom de la vue changés (« Prendre la vue de la carte ») : la vue
      // repart de ses nouveaux réglages, sans le décalage d'avant (sinon compté deux fois).
      const nv = viewAt(view);
      const key = nv ? JSON.stringify([nv.center, nv.orient, nv.zoom, nv.kind, nv.yaw]) : '';
      if (key !== viewKey && !anim) return setView(view);
      if (anim) {
        const end = frameOf(view);
        anim.end = end;
        anim.to = { ...end, width: end.width / anim.zoom, height: end.height / anim.zoom };
      }
      else if (isFree()) base = frameOf(view);
      else frame = frameOf(view);
      const v = viewAt(view);
      if (v) elMin = Math.min(mode().minElevationDeg, anglesOf(v).el);
      orbWant.el = MathUtils.clamp(orbWant.el, elMin, 90);
      clampPan(want);
      o.onView?.(v ?? null);
    },
    /** Visibilité de la carte IGN dans la vue rendue (0–1, fondu pendant un passage). */
    get ignOpacity() {
      return active ? ignMix : 1;
    },
    /** Coupe nette du raccord au tracé (0 : fondu réglé, 1 : nette), en fondu entre deux vues. */
    get strataCut() {
      return active ? strataMix : 0;
    },
    /** Transition en cours entre deux vues (zoom et déplacement suspendus). */
    get animating() {
      return anim !== null;
    },
    setSafeRect(r: SafeRect) {
      safe = r;
    },
    /** Zoom autour d'un point de l'écran (facteur multiplicatif). */
    zoomAt(x: number, y: number, factor: number) {
      if (anim) return;
      lastInput = performance.now();
      const before = screenToPlane(x, y, want);
      const z = zoomRange();
      want.zoom = MathUtils.clamp(want.zoom * factor, z.min, z.max);
      const after = screenToPlane(x, y, want);
      want.x += before.x - after.x;
      want.y += before.y - after.y;
      clampPan(want);
    },
    /** Déplacement de la vue (pixels écran) : suit le doigt / la souris. */
    panBy(dx: number, dy: number, immediate = false) {
      if (anim) return;
      lastInput = performance.now();
      const s = baseScale(frame, safe) / want.zoom;
      want.x -= dx * s;
      want.y += dy * s;
      clampPan(want);
      if (immediate) Object.assign(cur, want);
    },
    /** Centre la vue sur un point du monde, avec un zoom donné (animé). */
    focusOn(p: Vector3, zoom: number) {
      const d = p.clone().sub(frame.center);
      const z = zoomRange();
      want.zoom = MathUtils.clamp(zoom, z.min, z.max);
      want.x = d.dot(frame.right);
      want.y = d.dot(frame.up);
      clampPan(want);
    },
    get zoom() {
      return want.zoom;
    },
    /** Amortit zoom et déplacement, puis place la caméra. */
    update(dt: number) {
      if (anim) {
        anim.t = Math.min(anim.t + dt / TRANSITION_S, 1);
        if (anim.t >= 1) {
          // Arrivée : la vue reprend son repère et son zoom (même cadrage, sans saut).
          frame = anim.end;
          want.zoom = cur.zoom = anim.zoom;
          want.x = cur.x = 0;
          want.y = cur.y = 0;
          anim = null;
        } else frame = blend(anim.from, anim.to, ease(anim.t), anim.a?.cut !== false && anim.b?.cut !== false);
      }
      const k = 1 - Math.exp(-14 * dt);
      cur.zoom += (want.zoom - cur.zoom) * k;
      cur.x += (want.x - cur.x) * k;
      cur.y += (want.y - cur.y) * k;
      if (!anim && base && isFree()) {
        const m = mode();
        if (m.autoRotate.enabled && !o.hold?.() && viewAt(view)?.spin !== false && performance.now() - lastInput > m.autoRotate.afterMs) orbWant.az += m.autoRotate.speed * dt;
        const kr = 1 - Math.exp(-8 * dt);
        orbCur.az += (orbWant.az - orbCur.az) * kr;
        orbCur.el += (orbWant.el - orbCur.el) * kr;
        settleFree();
        frame = freeFrame(base, pivot, orbCur.az, orbCur.el);
      }
      const { w, h } = size();
      if (anim) layersBetween(anim.a, anim.b, ease(anim.t));
      else layersOf(viewAt(view));
      place(camera, frame, w, h, safe, cur.zoom, cur.x, cur.y);
      // Découpe : celle de la vue de départ s'efface sur la première moitié du passage, celle
      // de l'arrivée apparaît sur la seconde (une seule forme à la fois, comme en vue extérieure).
      if (anim) {
        const e = ease(anim.t);
        const v = e < 0.5 ? anim.a : anim.b;
        const same = JSON.stringify(anim.a?.cuts ?? []) === JSON.stringify(anim.b?.cuts ?? []);
        o.cut?.(v?.cuts, camera.position, frame.center, same ? 1 : Math.abs(1 - 2 * e));
      } else o.cut?.(viewAt(view)?.cuts, camera.position, focusPoint(), 1);
      if (marker) {
        camera.layers.enable(LAYER_FOCUS);
        if (anim || o.markerHidden?.()) marker.hide();
        else marker.place(focusPoint(), o.box.min.y);
      }
    },
    /** Point de focus de la vue affichée (au centimètre), ou null (carte fermée, transition). */
    get focus(): [number, number, number] | null {
      if (!active || anim) return null;
      return focusPoint().toArray().map((x) => Math.round(x * 100) / 100) as [number, number, number];
    },
    render() {
      withMapState(frame, () => renderer.render(scene, camera));
    },
    /**
     * Position écran (px) d'un point du monde dans la vue courante, ou null s'il est
     * coupé (devant le plan de coupe) ou hors du cadre de la vue.
     */
    project(p: Vector3, out = new Vector3()): { x: number; y: number } | null {
      if (anim || frame.clip.distanceToPoint(p) < 0) return null;
      const d = p.clone().sub(frame.center);
      if (Math.abs(d.dot(frame.right)) > frame.width / 2 || Math.abs(d.dot(frame.up)) > frame.height / 2) return null;
      out.copy(p).project(camera);
      const { w, h } = size();
      return { x: ((out.x + 1) / 2) * w, y: ((1 - out.y) / 2) * h };
    },
    /**
     * Vignettes des vues : rendu ponctuel en basse résolution (vue entière),
     * dessiné dans les canvas donnés.
     */
    /** Image de la carte telle qu'affichée (vignette d'une vue), w × h pixels. */
    snapshot(w: number, h: number): HTMLCanvasElement | null {
      if (!active || anim) return null;
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const cam = new OrthographicCamera(-1, 1, 1, -1, 0.5, 4000);
      const prevTarget = renderer.getRenderTarget();
      const rt = new WebGLRenderTarget(w, h, { samples: 4 });
      rt.texture.colorSpace = SRGBColorSpace;
      place(cam, frame, w, h, { left: 4, top: 4, width: w - 8, height: h - 8 }, cur.zoom, 0, 0);
      o.cut?.(viewAt(view)?.cuts, cam.position, frame.center, 1);
      withMapState(frame, () => {
        renderer.setRenderTarget(rt);
        renderer.clear();
        renderer.render(scene, cam);
      });
      const px = new Uint8Array(w * h * 4);
      renderer.readRenderTargetPixels(rt, 0, 0, w, h, px);
      rt.dispose();
      renderer.setRenderTarget(prevTarget);
      const img = new ImageData(w, h);
      for (let y = 0; y < h; y++) img.data.set(px.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4);
      c.getContext('2d')!.putImageData(img, 0, 0);
      return c;
    },
    /** Vignettes rendues en direct ; null : vue qui a son image (rien à rendre). */
    thumbnails(canvases: (HTMLCanvasElement | null)[]) {
      if (!canvases.some((c) => c)) return;
      const cam = new OrthographicCamera(-1, 1, 1, -1, 0.5, 4000);
      const prevTarget = renderer.getRenderTarget();
      canvases.forEach((c, i) => {
        if (!c) return;
        const f = frameOf(i);
        // Chaque vignette avec ses objets, sa carte IGN et ses couches.
        layersOf(viewAt(i));
        o.onView?.(viewAt(i) ?? null);
        const w = c.width;
        const h = c.height;
        const rt = new WebGLRenderTarget(w, h, { samples: 4 });
        rt.texture.colorSpace = SRGBColorSpace;
        place(cam, f, w, h, { left: 4, top: 4, width: w - 8, height: h - 8 }, 1, 0, 0);
        o.cut?.(viewAt(i)?.cuts, cam.position, f.center, 1);
        withMapState(f, () => {
          renderer.setRenderTarget(rt);
          renderer.clear();
          renderer.render(scene, cam);
        });
        const px = new Uint8Array(w * h * 4);
        renderer.readRenderTargetPixels(rt, 0, 0, w, h, px);
        rt.dispose();
        const img = new ImageData(w, h);
        for (let y = 0; y < h; y++) img.data.set(px.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4);
        c.getContext('2d')!.putImageData(img, 0, 0);
      });
      renderer.setRenderTarget(prevTarget);
      if (anim) layersBetween(anim.a, anim.b, ease(anim.t));
      else layersOf(viewAt(view));
      o.onView?.(active ? (viewAt(view) ?? null) : null);
    },
    /** Cadrage d'une vue depuis une caméra (back-office) : centre (position) et direction horizontale. */
    frameFromCamera(cam: { position: Vector3; getWorldDirection(v: Vector3): Vector3 }) {
      const dir = cam.getWorldDirection(new Vector3());
      const yaw = MathUtils.radToDeg(Math.atan2(-dir.x, -dir.z));
      return { center: cam.position.toArray().map((v) => Math.round(v * 100) / 100) as [number, number, number], yaw: Math.round(yaw * 10) / 10 };
    },
  };
}

export type MapViewer = ReturnType<typeof createMapView>;
