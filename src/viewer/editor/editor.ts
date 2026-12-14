import {
  Box3Helper,
  BoxHelper,
  BoxGeometry,
  BufferGeometry,
  CanvasTexture,
  CylinderGeometry,
  SphereGeometry,
  LineLoop,
  Color,
  Euler,
  EdgesGeometry,
  Group,
  Line,
  LineBasicMaterial,
  LineSegments,
  MathUtils,
  Mesh,
  MeshBasicMaterial,
  Quaternion,
  Raycaster,
  SRGBColorSpace,
  Sprite,
  SpriteMaterial,
  Vector2,
  Vector3,
  Object3D,
  PerspectiveCamera,
  type Camera,
  type Scene,
  type WebGLRenderer,
} from 'three';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { TourBounds, TourConfig, TourHotspot, TourZoneShape, Vec3 } from '../config/types';
import type { SceneReference } from '../scene/reference';
import { Path } from '../tour/path';
import type { Tour } from '../tour/tour';
import { createFly } from './fly';
import { createNavEditor } from './navEditor';

/** Vue de l'aperçu : la caméra de l'expérience, ou une caméra de contrôle (orbite, vol libre). */
export type ViewMode = 'experience' | 'orbit' | 'fly';

export interface EditorContext {
  scene: Scene;
  camera: PerspectiveCamera;
  /** Changement de vue : l'expérience ne doit plus recevoir les gestes en vue de contrôle. */
  onViewMode?: (mode: ViewMode) => void;
  renderer: WebGLRenderer;
  controls: OrbitControls;
  tour: Tour;
  reference: SceneReference;
  /** Objets visés par le pointage : tous les maillages affichés. */
  pickTargets: () => Object3D[];
  /**
   * Surface visible sous un point de l'écran (maillages visés et nuages de splats) ; à défaut,
   * rayon sur `pickTargets`.
   */
  pickSurface?: (camera: Camera, ndc: Vector2, targets?: Object3D[], withSplats?: boolean) => Vector3 | null;
  /** Carte ouverte : sa caméra, pour tracer les formes depuis la carte. */
  mapCamera?: () => Camera | null;
  /** Carte ouverte : la surface qui reçoit ses gestes. */
  mapSurface?: () => HTMLElement | null;
}

/** Ce qui est affiché dans la vue 3D, selon l'onglet Puck et l'œuvre ouverte. */
export interface EditorView {
  /** Onglet Puck courant (« Caméra orbitale », « Visite guidée »…). */
  tab: string;
  /** Œuvre dépliée dans la liste (points, tracé et boîte affichés), ou null. */
  activeWork: number | null;
  /** Interrupteur général des repères de la visite (onglet Debug). */
  tourHelpers: boolean;
}

/** Onglets du back-office où s'affichent les repères (point de focus, visite, scénario). */
export const TAB_ORBIT = 'Expérience';
export const TAB_TOUR = 'Œuvres';
export const TAB_SCENARIO = 'Expérience';

/** Pointage limité : seulement ces maillages, et les nuages de splats ou non. */
export interface PickOptions {
  targets: Object3D[];
  splats: boolean;
  /** Pointé au relâcher d'un clic sans mouvement : un glisser continue de tourner la vue. */
  click?: boolean;
}

/**
 * Recalage par cibles : points numérotés sur l'objet (orange) et sur la référence
 * (bleu-vert), en coordonnées de la scène ; un trait relie les paires complètes.
 */
export interface AlignHelpers {
  pairs: { source: Vec3 | null; target: Vec3 | null }[];
}

/** Repères du scénario, étape par étape : trajets (points, regard), boucles, vues de départ. */
export interface ScenarioHelpers {
  /** Trajets point par point : points de passage, point regardé, arrivée sur l'étape suivante. */
  paths: { id: string; waypoints: Vec3[]; look: Vec3; end: Vec3 | null }[];
  /** Boucles d'attente : positions des points. */
  loops: { id: string; points: Vec3[]; closed?: boolean }[];
  /** Prises en main : vue de départ. */
  homes: { id: string; position: Vec3 }[];
}

const COLORS = { zone: '#fcc419', hotspot: '#ffffff', hub: '#f59f00', focus: '#e03131', point: '#1c7ed6', bounds: '#2f9e44', orbit: '#e8590c', path: '#1c7ed6', intro: '#7048e8', loop: '#0c8599' };
const AXIS_COLORS = ['#e03131', '#2f9e44', '#1c7ed6'];
/** Taille à l'écran des repères (fraction de la hauteur de vue), constante quelle que soit la distance. */
const SIZE = { hotspot: 0.028, focus: 0.045, point: 0.032, hub: 0.04, orbit: 0.04, handle: 0.026, boxCenter: 0.03 };

const r2 = (v: number) => Math.round(v * 100) / 100;

/**
 * Pastille ronde avec un libellé centré (numéro), en sprite : toujours face à la
 * caméra, taille constante à l'écran (sizeAttenuation: false), visible à travers
 * les murs. `active` : contour blanc épais (repère attaché au gizmo).
 */
function badgeMaterial(color: string, label: string, active = false) {
  const s = 128;
  const c = document.createElement('canvas');
  c.width = c.height = s;
  const g = c.getContext('2d')!;
  g.beginPath();
  g.arc(s / 2, s / 2, s / 2 - 6, 0, Math.PI * 2);
  g.fillStyle = color;
  g.fill();
  g.lineWidth = active ? 14 : 6;
  g.strokeStyle = active ? '#ffd43b' : color.toLowerCase() === '#ffffff' ? 'rgba(0,0,0,0.6)' : 'rgba(255,255,255,0.85)';
  g.stroke();
  if (label) {
    g.fillStyle = color.toLowerCase() === '#ffffff' ? '#111111' : '#ffffff';
    g.font = `700 ${label.length > 1 ? 58 : 70}px system-ui, sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(label, s / 2, s / 2 + 4);
  }
  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  return new SpriteMaterial({ map: tex, sizeAttenuation: false, depthTest: false, transparent: true });
}

/**
 * Outils d'édition (back-office uniquement, chargés à la demande) : vol libre,
 * repères (point central, focus numérotés, points caméra, tracés, boîtes de
 * limite, point de focus orbital), gizmo, pointage sur le scan, capture, aperçus.
 * Les repères ne s'affichent que dans l'onglet Puck qui les concerne.
 */
export function createEditorTools(ctx: EditorContext) {
  const { scene, camera, renderer, controls, tour, reference } = ctx;
  const dom = renderer.domElement;
  let view: EditorView = { tab: '', activeWork: null, tourHelpers: true };

  // ---- Repères de la visite ---------------------------------------------------
  const tourGroup = new Group();
  tourGroup.name = 'tour-helpers';
  scene.add(tourGroup);
  const lineMat = new LineBasicMaterial({ color: COLORS.path, depthTest: false, transparent: true, opacity: 0.85 });
  const boxGeo = new BoxGeometry(1, 1, 1);
  const boxEdges = new EdgesGeometry(boxGeo);
  const boxMat = new MeshBasicMaterial({ color: COLORS.bounds, transparent: true, opacity: 0.08, depthTest: false, depthWrite: false });
  const boxLineMat = new LineBasicMaterial({ color: COLORS.bounds, transparent: true, opacity: 0.9, depthTest: false });

  /** Repères pouvant recevoir le gizmo, par clé : hub, focus:i, cam:i:j, bounds:i, orbitFocus. */
  const markers = new Map<string, Object3D>();
  /** Sous-groupe par œuvre : points caméra, tracé et boîte (affichés si l'œuvre est ouverte). */
  const workGroups: Group[] = [];
  const badgeCache = new Map<string, SpriteMaterial>();
  const badge = (color: string, label: string, active: boolean) => {
    const k = `${color}|${label}|${active}`;
    if (!badgeCache.has(k)) badgeCache.set(k, badgeMaterial(color, label, active));
    return badgeCache.get(k)!;
  };

  function sprite(key: string, color: string, label: string, size: number, parent: Object3D, pos: Vec3) {
    const s = new Sprite(badge(color, label, false));
    s.userData = { color, label };
    s.scale.setScalar(size);
    s.position.set(...pos);
    s.renderOrder = 1000;
    s.name = key;
    parent.add(s);
    markers.set(key, s);
    return s;
  }
  function setActiveLook(key: string | null, on: boolean) {
    const o = key ? markers.get(key) : null;
    if (o instanceof Sprite) o.material = badge(o.userData.color, o.userData.label, on);
    if (o instanceof Group && !o.userData.zone) boxLineMat.color.set(on ? '#ffffff' : COLORS.bounds);
  }

  // Formes et tracés des points « zone » (jaune, visibles à travers la scène).
  const zoneGeo = { box: boxGeo, sphere: new SphereGeometry(0.5, 32, 16), cylinder: new CylinderGeometry(0.5, 0.5, 1, 40, 1) };
  const zoneEdges = { box: boxEdges, sphere: new EdgesGeometry(zoneGeo.sphere, 25), cylinder: new EdgesGeometry(zoneGeo.cylinder, 25) };
  const zoneMat = new MeshBasicMaterial({ color: COLORS.zone, transparent: true, opacity: 0.1, depthTest: false, depthWrite: false });
  const zoneLineMat = new LineBasicMaterial({ color: COLORS.zone, transparent: true, opacity: 0.95, depthTest: false });
  const zoneHoleMat = new LineBasicMaterial({ color: '#fa5252', transparent: true, opacity: 0.95, depthTest: false });
  function placeZoneShape(g: Object3D, f: TourZoneShape) {
    g.position.set(...f.position);
    g.rotation.set(...(f.rotation.map((d) => MathUtils.degToRad(d)) as Vec3));
    g.scale.set(...f.scale);
  }
  /** Repères d'un point « zone » : formes (gizmo : `zs:<œuvre>:<point>:<forme>`), tracés. */
  function zoneHelpers(h: TourHotspot, i: number, j: number, parent: Object3D) {
    if (h.kind !== 'zone') return;
    for (const f of h.shapes ?? []) {
      const g = new Group();
      g.userData.zone = true;
      const fill = new Mesh(zoneGeo[f.shape], zoneMat);
      const edges = new LineSegments(zoneEdges[f.shape], zoneLineMat);
      fill.renderOrder = edges.renderOrder = 998;
      g.add(fill, edges);
      placeZoneShape(g, f);
      parent.add(g);
      markers.set(`zs:${i}:${j}:${f.id}`, g);
    }
    for (const t of h.traces ?? []) {
      const rings = [t.points, ...(t.holes ?? [])];
      rings.forEach((r, k) => {
        const geo = new BufferGeometry().setFromPoints(r.map((p) => new Vector3(...p)));
        const line = t.closed ? new LineLoop(geo, k ? zoneHoleMat : zoneLineMat) : new Line(geo, zoneLineMat);
        line.renderOrder = 999;
        parent.add(line);
      });
    }
  }
  const zoneKey = (h: TourHotspot) =>
    h.kind === 'zone' ? `z${(h.shapes ?? []).map((f) => f.id + f.shape).join(',')}t${JSON.stringify(h.traces ?? [])}` : '';

  function placeBox(g: Object3D, b: TourBounds) {
    g.position.set(...b.center);
    g.rotation.set(0, MathUtils.degToRad(b.rotationY ?? 0), 0);
    g.scale.set(...b.size);
  }
  const pathGeo = (points: Vec3[]) =>
    new BufferGeometry().setFromPoints(new Path(points.map((p) => new Vector3(...p)), true).sample(120));

  function keysOf(cfg: TourConfig) {
    return cfg.works.map((w) => `${w.cameraPoints.length}${w.bounds ? 'b' : ''}h${w.hotspots?.length ?? 0}${(w.hotspots ?? []).map(zoneKey).join(';')}`).join('|');
  }
  /** null : jamais construits (un projet sans œuvre a une signature vide, il faut quand même le point central). */
  let builtKeys: string | null = null;
  let lastCfg: TourConfig | null = null;

  /**
   * Met à jour les repères de la visite. Même structure : positions mises à jour
   * en place (un glisser de gizmo en cours n'est pas interrompu) ; sinon reconstruits.
   */
  function setHelpers(cfg: TourConfig) {
    lastCfg = cfg;
    const keys = keysOf(cfg);
    if (keys !== builtKeys) rebuild(cfg, keys);
    markers.get('hub')!.position.set(...cfg.hub.position);
    cfg.works.forEach((w, i) => {
      markers.get(`focus:${i}`)!.position.set(...w.focus);
      w.cameraPoints.forEach((p, j) => markers.get(`cam:${i}:${j}`)!.position.set(...p));
      (w.hotspots ?? []).forEach((h, j) => {
        markers.get(`hot:${i}:${j}`)!.position.set(...h.position);
        for (const f of h.shapes ?? []) {
          const g = markers.get(`zs:${i}:${j}:${f.id}`);
          if (g) placeZoneShape(g, f);
        }
      });
      const line = workGroups[i].getObjectByName('path') as Line | undefined;
      if (line) {
        line.geometry.dispose();
        line.geometry = pathGeo(w.cameraPoints);
      }
      const box = markers.get(`bounds:${i}`);
      if (box && w.bounds) placeBox(box, w.bounds);
    });
    placeHandles();
    applyView();
  }

  function rebuild(cfg: TourConfig, keys: string) {
    builtKeys = keys;
    for (const o of [...tourGroup.children]) {
      tourGroup.remove(o);
      // Géométries partagées (boîtes, formes) gardées ; tracés et chemins libérés.
      o.traverse((c) => c instanceof Line && !(c instanceof LineSegments) && c.geometry.dispose());
    }
    for (const k of [...markers.keys()]) if (k !== 'orbitFocus' && !k.startsWith('scn:')) markers.delete(k);
    workGroups.length = 0;
    sprite('hub', COLORS.hub, 'C', SIZE.hub, tourGroup, cfg.hub.position);
    cfg.works.forEach((w, i) => {
      // Focus numéroté (n° de l'œuvre), toujours affiché dans l'onglet Visite.
      sprite(`focus:${i}`, COLORS.focus, String(i + 1), SIZE.focus, tourGroup, w.focus);
      const g = new Group();
      g.name = `work:${i}`;
      tourGroup.add(g);
      workGroups.push(g);
      w.cameraPoints.forEach((p, j) => sprite(`cam:${i}:${j}`, COLORS.point, String(j + 1), SIZE.point, g, p));
      // Points d'intérêt (blancs, numérotés en noir).
      (w.hotspots ?? []).forEach((h, j) => {
        sprite(`hot:${i}:${j}`, COLORS.hotspot, String(j + 1), SIZE.hotspot, g, h.position);
        zoneHelpers(h, i, j, g);
      });
      if (w.cameraPoints.length >= 2) {
        const line = new Line(pathGeo(w.cameraPoints), lineMat);
        line.name = 'path';
        line.renderOrder = 999;
        g.add(line);
      }
      if (w.bounds) {
        const box = new Group();
        const fill = new Mesh(boxGeo, boxMat);
        const edges = new LineSegments(boxEdges, boxLineMat);
        fill.renderOrder = edges.renderOrder = 998;
        box.add(fill, edges);
        box.name = `bounds:${i}`;
        g.add(box);
        markers.set(`bounds:${i}`, box);
      }
    });
    // Le gizmo suit le repère recréé (ou se détache si le repère a disparu).
    if (gizmoKey && markers.has(gizmoKey)) {
      setActiveLook(gizmoKey, true);
      gizmo.attach(markers.get(gizmoKey)!);
    } else if (gizmoKey) {
      detachGizmo();
    }
  }

  // ---- Point de focus de l'orbite (onglet Caméra orbitale) ---------------------
  const orbitGroup = new Group();
  orbitGroup.name = 'orbit-helpers';
  scene.add(orbitGroup);
  orbitGroup.add(new Box3Helper(reference.box, new Color(COLORS.orbit)));
  const orbitFocus = sprite('orbitFocus', COLORS.orbit, '', SIZE.orbit, orbitGroup, reference.focus.toArray() as Vec3);
  orbitFocus.onBeforeRender = () => {
    // Suit les réglages à chaud, sauf pendant un glisser au gizmo.
    if (!(gizmo.dragging && gizmoKey === 'orbitFocus')) orbitFocus.position.copy(reference.focus);
  };

  // ---- Repères du scénario (onglet Scénario) ---------------------------------------
  const scnGroup = new Group();
  scnGroup.name = 'scenario-helpers';
  scene.add(scnGroup);
  const introLineMat = new LineBasicMaterial({ color: COLORS.intro, depthTest: false, transparent: true, opacity: 0.9 });
  const loopLineMat = new LineBasicMaterial({ color: COLORS.loop, depthTest: false, transparent: true, opacity: 0.9 });
  let scnKeys = '';
  const lineGeo = (pts: Vec3[], closed: boolean) =>
    new BufferGeometry().setFromPoints(new Path(pts.map((p) => new Vector3(...p)), closed).sample(160));

  /**
   * Met à jour les repères du scénario (en place si la structure n'a pas changé).
   * Clés : scn:<étape>:<n° de point>, scn:<étape>:look, scn:<étape>:home.
   */
  function setScenarioHelpers(h: ScenarioHelpers) {
    const keys = JSON.stringify([
      h.paths.map((p) => [p.id, p.waypoints.length, !!p.end]),
      h.loops.map((l) => [l.id, l.points.length, l.closed !== false]),
      h.homes.map((x) => x.id),
    ]);
    if (keys !== scnKeys) {
      scnKeys = keys;
      for (const o of [...scnGroup.children]) {
        scnGroup.remove(o);
        if (o instanceof Line) o.geometry.dispose();
      }
      for (const k of [...markers.keys()]) if (k.startsWith('scn:')) markers.delete(k);
      for (const x of h.homes) sprite(`scn:${x.id}:home`, COLORS.orbit, 'D', SIZE.orbit, scnGroup, x.position);
      for (const p of h.paths) {
        sprite(`scn:${p.id}:look`, COLORS.focus, 'R', SIZE.focus, scnGroup, p.look);
        p.waypoints.forEach((w, j) => sprite(`scn:${p.id}:${j}`, COLORS.intro, String(j + 1), SIZE.point, scnGroup, w));
        const line = new Line(new BufferGeometry(), introLineMat);
        line.name = `scn:${p.id}:path`;
        line.renderOrder = 999;
        scnGroup.add(line);
      }
      for (const l of h.loops) {
        l.points.forEach((w, j) => sprite(`scn:${l.id}:${j}`, COLORS.loop, String(j + 1), SIZE.point, scnGroup, w));
        const line = new Line(new BufferGeometry(), loopLineMat);
        line.name = `scn:${l.id}:path`;
        line.renderOrder = 999;
        scnGroup.add(line);
      }
      if (gizmoKey?.startsWith('scn:')) {
        if (markers.has(gizmoKey)) {
          setActiveLook(gizmoKey, true);
          gizmo.attach(markers.get(gizmoKey)!);
        } else detachGizmo();
      }
    }
    // Positions (pas pendant un glisser du repère au gizmo : c'est lui qui la fixe).
    const put = (key: string, p: Vec3) => {
      const m = markers.get(key);
      if (m && !(gizmo.dragging && gizmoKey === key)) m.position.set(...p);
    };
    const setLine = (name: string, pts: Vec3[], closed: boolean) => {
      const line = scnGroup.getObjectByName(name) as Line | undefined;
      if (!line) return;
      line.geometry.dispose();
      line.geometry = pts.length >= (closed ? 3 : 2) ? lineGeo(pts, closed) : new BufferGeometry();
    };
    for (const x of h.homes) put(`scn:${x.id}:home`, x.position);
    for (const p of h.paths) {
      put(`scn:${p.id}:look`, p.look);
      p.waypoints.forEach((w, j) => put(`scn:${p.id}:${j}`, w));
      setLine(`scn:${p.id}:path`, [...p.waypoints, ...(p.end ? [p.end] : [])], false);
    }
    for (const l of h.loops) {
      l.points.forEach((w, j) => put(`scn:${l.id}:${j}`, w));
      setLine(`scn:${l.id}:path`, l.points, l.closed !== false);
    }
  }

  // ---- Recalage par cibles : paires numérotées, trait de l'objet vers sa cible -------
  // Clés : aln:<n°>:src (point de l'objet), aln:<n°>:tgt (cible, déplaçable au gizmo).
  const alignGroup = new Group();
  alignGroup.name = 'align-helpers';
  scene.add(alignGroup);
  const alignLineMat = new LineBasicMaterial({ color: '#ffffff', depthTest: false, transparent: true, opacity: 0.85 });
  let alignCount: string | null = null;
  function setAlignHelpers(h: AlignHelpers | null) {
    const n = h ? h.pairs.map((p) => `${p.source ? 's' : '-'}${p.target ? 't' : '-'}`).join('') : '';
    if (n !== alignCount) {
      alignCount = n;
      for (const o of [...alignGroup.children]) {
        alignGroup.remove(o);
        if (o instanceof LineSegments) o.geometry.dispose();
      }
      for (const k of [...markers.keys()]) if (k.startsWith('aln:')) markers.delete(k);
      h?.pairs.forEach((p, i) => {
        if (p.source) sprite(`aln:${i}:src`, COLORS.orbit, String(i + 1), SIZE.point, alignGroup, p.source);
        if (p.target) sprite(`aln:${i}:tgt`, COLORS.loop, String(i + 1), SIZE.point, alignGroup, p.target);
      });
      const lines = new LineSegments(new BufferGeometry(), alignLineMat);
      lines.name = 'aln:lines';
      lines.renderOrder = 999;
      alignGroup.add(lines);
      if (gizmoKey?.startsWith('aln:')) {
        if (markers.has(gizmoKey)) {
          setActiveLook(gizmoKey, true);
          gizmo.attach(markers.get(gizmoKey)!);
        } else detachGizmo();
      }
    }
    if (!h) return;
    const put = (key: string, p: Vec3) => {
      const m = markers.get(key);
      if (m && !(gizmo.dragging && gizmoKey === key)) m.position.set(...p);
    };
    h.pairs.forEach((p, i) => {
      if (p.source) put(`aln:${i}:src`, p.source);
      if (p.target) put(`aln:${i}:tgt`, p.target);
    });
    const lines = alignGroup.getObjectByName('aln:lines') as LineSegments;
    lines.geometry.dispose();
    lines.geometry = new BufferGeometry().setFromPoints(h.pairs.flatMap((p) => (p.source && p.target ? [new Vector3(...p.source), new Vector3(...p.target)] : [])));
  }

  // ---- Visibilité selon l'onglet -------------------------------------------------
  function applyView() {
    const inTour = view.tab === TAB_TOUR && view.tourHelpers;
    tourGroup.visible = inTour;
    workGroups.forEach((g, i) => (g.visible = i === view.activeWork));
    // Bouton « Repères » de l'aperçu : masque tous les repères d'édition, quel que soit l'onglet.
    orbitGroup.visible = view.tab === TAB_ORBIT && view.tourHelpers;
    scnGroup.visible = view.tab === TAB_SCENARIO && view.tourHelpers;
    placeHandles();
  }
  const visibleInScene = (o: Object3D | null) => {
    for (let p = o; p; p = p.parent) if (!p.visible) return false;
    return !!o;
  };

  // ---- Gizmo (TransformControls) --------------------------------------------
  const gizmo = new TransformControls(camera, dom);
  gizmo.setSize(0.8);
  scene.add(gizmo.getHelper());
  let gizmoKey: string | null = null;
  let gizmoMove: ((v: Vec3) => void) | null = null;
  let gizmoRotate: ((deg: number) => void) | null = null;
  const yaw = new Euler();
  gizmo.addEventListener('dragging-changed', (e) => {
    gizmoDragging = !!e.value;
    restoreControls();
  });
  gizmo.addEventListener('objectChange', () => {
    const o = gizmo.object;
    if (!o) return;
    if (objectChange) {
      objectChange(transformOf(o));
      selBox.update();
      return;
    }
    // Lacet lu en ordre YXZ : plage complète ±180° (l'ordre XYZ replie au-delà de 90°).
    if (gizmo.mode === 'rotate') gizmoRotate?.(r2(MathUtils.radToDeg(yaw.setFromQuaternion(o.quaternion, 'YXZ').y)));
    else gizmoMove?.(o.position.toArray().map(r2) as Vec3);
  });

  /**
   * Attache le gizmo au repère `key`. Déplacement : onMove(position).
   * Rotation (boîte) : opts.rotate(degrés), autour de la verticale seulement.
   */
  function attachGizmo(key: string, onMove: (v: Vec3) => void, opts: { rotate?: (deg: number) => void } = {}) {
    const m = markers.get(key);
    if (!m) return false;
    setActiveLook(gizmoKey, false);
    gizmoKey = key;
    gizmoMove = onMove;
    gizmoRotate = opts.rotate ?? null;
    // Le gizmo quitte l'objet éventuel (outliner) : ses déplacements ne le pilotent plus.
    objectChange = null;
    const rotate = !!opts.rotate;
    gizmo.setMode(rotate ? 'rotate' : 'translate');
    gizmo.setSpace('world');
    gizmo.showX = gizmo.showZ = !rotate;
    gizmo.showY = true;
    setActiveLook(key, true);
    gizmo.attach(m);
    return true;
  }
  function detachGizmo(key?: string) {
    if (key && key !== gizmoKey) return;
    setActiveLook(gizmoKey, false);
    gizmoKey = null;
    gizmoMove = null;
    gizmoRotate = null;
    objectChange = null;
    gizmo.detach();
  }

  // ---- Objets de la scène (outliner) : gizmo sur la racine, surlignage ---------------
  type ObjTransform = { position: Vec3; rotation: Vec3; scale: Vec3 };
  let objectChange: ((t: ObjTransform) => void) | null = null;
  const transformOf = (o: Object3D): ObjTransform => ({
    position: o.position.toArray().map(r2) as Vec3,
    rotation: [o.rotation.x, o.rotation.y, o.rotation.z].map((v) => r2(MathUtils.radToDeg(v))) as Vec3,
    scale: o.scale.toArray().map((v) => Math.round(v * 1000) / 1000) as Vec3,
  });
  const selBox = new BoxHelper(new Object3D(), 0x3b5bff);
  selBox.visible = false;
  (selBox.material as LineBasicMaterial).depthTest = false;
  selBox.renderOrder = 998;
  scene.add(selBox);
  /** Surligne un objet (boîte bleue) ; null : rien. */
  function highlight(o: Object3D | null) {
    selBox.visible = !!o;
    if (o) selBox.setFromObject(o);
  }
  /** Gizmo sur la racine d'un objet : déplacer, tourner ou mettre à l'échelle. */
  function attachObject(key: string, o: Object3D, mode: 'translate' | 'rotate' | 'scale', onChange: (t: ObjTransform) => void, opts: { yawOnly?: boolean } = {}) {
    setActiveLook(gizmoKey, false);
    gizmoKey = key;
    gizmoMove = null;
    gizmoRotate = null;
    objectChange = onChange;
    gizmo.setMode(mode);
    // Déplacement et échelle dans le repère de l'objet (après une rotation, les flèches
    // suivent l'objet) ; rotation autour des axes du monde.
    gizmo.setSpace(mode === 'rotate' ? 'world' : 'local');
    gizmo.showX = gizmo.showY = gizmo.showZ = true;
    // Rotation autour de la verticale seulement (ex. scène posée sur la carte).
    if (opts.yawOnly && mode === 'rotate') gizmo.showX = gizmo.showZ = false;
    gizmo.attach(o);
    highlight(o);
    return true;
  }

  // ---- Pointage sur le scan -------------------------------------------------
  const raycaster = new Raycaster();
  let pickResolve: ((v: Vec3 | null) => void) | null = null;
  /** Pointage limité (recalage) : maillages visés, nuages de splats compris ou non. */
  let pickOnly: PickOptions | null = null;
  const ndcOf = (e: PointerEvent) => {
    const r = dom.getBoundingClientRect();
    return new Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  };
  const pickAt = (e: PointerEvent) => {
    let p: Vector3 | null;
    const targets = pickOnly?.targets;
    if (ctx.pickSurface) p = ctx.pickSurface(viewCam, ndcOf(e), targets, pickOnly?.splats ?? true);
    else {
      raycaster.setFromCamera(ndcOf(e), viewCam);
      p = raycaster.intersectObjects(targets ?? ctx.pickTargets(), true)[0]?.point ?? null;
    }
    return p ? (p.toArray().map(r2) as Vec3) : null;
  };
  let pickDown: { x: number; y: number } | null = null;
  const onPick = (e: PointerEvent) => {
    if (!pickResolve || e.button !== 0) return;
    // Pointage au clic : la vue tourne toujours au glisser, le point se pose au relâcher.
    if (pickOnly?.click) {
      pickDown = { x: e.clientX, y: e.clientY };
      return;
    }
    e.stopPropagation();
    finishPick(pickAt(e));
  };
  const onPickUp = (e: PointerEvent) => {
    const d = pickDown;
    pickDown = null;
    if (!pickResolve || !pickOnly?.click || !d || e.button !== 0) return;
    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 5) return;
    const p = pickAt(e);
    // Clic dans le vide : on attend le suivant (Échap pour arrêter).
    if (p) finishPick(p);
  };
  const onPickKey = (e: KeyboardEvent) => e.key === 'Escape' && finishPick(null);
  function finishPick(v: Vec3 | null) {
    const res = pickResolve;
    pickResolve = null;
    pickOnly = null;
    dom.style.cursor = '';
    window.removeEventListener('keydown', onPickKey);
    res?.(v);
  }
  dom.addEventListener('pointerdown', onPick, { capture: true });
  dom.addEventListener('pointerup', onPickUp, { capture: true });

  // ---- Zones de marche (dessin sur la surface visible) --------------------------------
  const nav = createNavEditor({
    scene,
    dom,
    camera: () => ctx.mapCamera?.() ?? viewCam,
    extraDom: () => ctx.mapSurface?.() ?? null,
    pickSurface: (cam, ndc, withSplats = true) => {
      if (ctx.pickSurface) return ctx.pickSurface(cam, ndc, undefined, withSplats);
      raycaster.setFromCamera(ndc, cam);
      return raycaster.intersectObjects(ctx.pickTargets(), true)[0]?.point ?? null;
    },
  });

  // ---- Poignées de la boîte : chaque face glisse le long de sa normale ---------
  const handles = new Group();
  handles.name = 'bounds-handles';
  scene.add(handles);
  // Une poignée par face : axe local (0 x, 1 y, 2 z) et côté (-1 / +1).
  const faces = [0, 1, 2].flatMap((axis) => [-1, 1].map((side) => ({ axis, side })));
  const handleSprites = faces.map(({ axis }) => {
    const s = new Sprite(badgeMaterial(AXIS_COLORS[axis], ''));
    s.scale.setScalar(SIZE.handle);
    s.renderOrder = 1001;
    handles.add(s);
    return s;
  });
  let boundsEdit: { work: number; onChange: (b: TourBounds) => void } | null = null;
  const editedBounds = () => (boundsEdit ? lastCfg?.works[boundsEdit.work]?.bounds : undefined);
  /** Axe local `axis` de la boîte, en repère monde (rotation autour de la verticale). */
  const axisDir = (b: TourBounds, axis: number) =>
    new Vector3().setComponent(axis, 1).applyAxisAngle(new Vector3(0, 1, 0), MathUtils.degToRad(b.rotationY ?? 0));
  function placeHandles() {
    const b = editedBounds();
    handles.visible = !!b && view.tab === TAB_TOUR && view.tourHelpers && boundsEdit?.work === view.activeWork;
    if (!b) return;
    faces.forEach(({ axis, side }, k) => {
      handleSprites[k].position.set(...b.center).addScaledVector(axisDir(b, axis), (side * b.size[axis]) / 2);
    });
  }
  // Glisser une poignée : point de l'axe de la face le plus proche du rayon souris.
  let faceDrag: { k: number; origin: Vector3; dir: Vector3; start: number; bounds: TourBounds } | null = null;
  function axisParam(e: PointerEvent, origin: Vector3, dir: Vector3) {
    raycaster.setFromCamera(ndcOf(e), viewCam);
    const o = raycaster.ray.origin;
    const d = raycaster.ray.direction;
    const w0 = origin.clone().sub(o);
    const b = dir.dot(d);
    const denom = 1 - b * b;
    if (denom < 1e-6) return 0;
    return (b * d.dot(w0) - dir.dot(w0)) / denom;
  }
  const onHandleDown = (e: PointerEvent) => {
    const b = editedBounds();
    if (!b || !handles.visible || e.button !== 0 || pickResolve) return;
    raycaster.setFromCamera(ndcOf(e), viewCam);
    const hit = raycaster.intersectObjects(handleSprites, false)[0];
    if (!hit) return;
    e.stopImmediatePropagation();
    const k = handleSprites.indexOf(hit.object as Sprite);
    const dir = axisDir(b, faces[k].axis);
    const origin = handleSprites[k].position.clone();
    faceDrag = { k, origin, dir, start: axisParam(e, origin, dir), bounds: structuredClone(b) };
    controls.enabled = false;
    obsOrbit.enabled = false;
    try {
      dom.setPointerCapture(e.pointerId);
    } catch {
      // Pointeur déjà relâché : le glisser s'arrêtera au prochain pointerup.
    }
  };
  const onHandleMove = (e: PointerEvent) => {
    if (!faceDrag || !boundsEdit) return;
    const { axis, side } = faces[faceDrag.k];
    const b0 = faceDrag.bounds;
    // Déplacement de la face le long de sa normale ; la face opposée reste en place.
    let delta = axisParam(e, faceDrag.origin, faceDrag.dir) - faceDrag.start;
    const size = Math.max(b0.size[axis] + side * delta, 0.2);
    delta = (size - b0.size[axis]) * side;
    const center = new Vector3(...b0.center).addScaledVector(faceDrag.dir, delta / 2);
    const next: TourBounds = { ...b0, center: center.toArray().map(r2) as Vec3, size: [...b0.size] as Vec3 };
    next.size[axis] = r2(size);
    boundsEdit.onChange(next);
  };
  const onHandleUp = () => {
    if (!faceDrag) return;
    faceDrag = null;
    restoreControls();
  };
  dom.addEventListener('pointerdown', onHandleDown, { capture: true });
  dom.addEventListener('pointermove', onHandleMove);
  dom.addEventListener('pointerup', onHandleUp);

  // ---- Poignées d'un objet (volumes de cull) : une par face, dans le repère de l'objet ----
  // Même geste que la boîte d'une œuvre : glisser une face, la face opposée reste en place.
  // L'objet est une forme unitaire (côté / diamètre 1) dont l'échelle donne les dimensions.
  const objHandles = new Group();
  objHandles.name = 'object-handles';
  objHandles.visible = false;
  scene.add(objHandles);
  const objHandleSprites = faces.map(({ axis }) => {
    const s = new Sprite(badgeMaterial(AXIS_COLORS[axis], ''));
    s.scale.setScalar(SIZE.handle);
    s.renderOrder = 1001;
    objHandles.add(s);
    return s;
  });
  let objEdit: { o: Object3D; onChange: (t: ObjTransform) => void } | null = null;
  const hp = new Vector3();
  const hq = new Quaternion();
  const hs = new Vector3();
  const localAxis = (axis: number, q: Quaternion) => new Vector3().setComponent(axis, 1).applyQuaternion(q);
  function placeObjHandles() {
    objHandles.visible = !!objEdit && visibleInScene(objEdit.o);
    if (!objEdit || !objHandles.visible) return;
    objEdit.o.updateMatrixWorld();
    objEdit.o.matrixWorld.decompose(hp, hq, hs);
    faces.forEach(({ axis, side }, k) => objHandleSprites[k].position.copy(hp).addScaledVector(localAxis(axis, hq), (side * hs.getComponent(axis)) / 2));
  }
  let objDrag: { k: number; origin: Vector3; dir: Vector3; start: number; pos: Vector3; scale: Vector3 } | null = null;
  const onObjHandleDown = (e: PointerEvent) => {
    if (!objEdit || !objHandles.visible || e.button !== 0 || pickResolve) return;
    raycaster.setFromCamera(ndcOf(e), viewCam);
    const hit = raycaster.intersectObjects(objHandleSprites, false)[0];
    if (!hit) return;
    e.stopImmediatePropagation();
    const k = objHandleSprites.indexOf(hit.object as Sprite);
    const o = objEdit.o;
    const dir = localAxis(faces[k].axis, o.getWorldQuaternion(hq));
    const origin = objHandleSprites[k].position.clone();
    objDrag = { k, origin, dir, start: axisParam(e, origin, dir), pos: o.position.clone(), scale: o.scale.clone() };
    controls.enabled = false;
    obsOrbit.enabled = false;
    try {
      dom.setPointerCapture(e.pointerId);
    } catch {
      // Pointeur déjà relâché : le glisser s'arrêtera au prochain pointerup.
    }
  };
  const onObjHandleMove = (e: PointerEvent) => {
    if (!objDrag || !objEdit) return;
    const { axis, side } = faces[objDrag.k];
    const s0 = objDrag.scale.getComponent(axis);
    const size = Math.max(s0 + side * (axisParam(e, objDrag.origin, objDrag.dir) - objDrag.start), 0.05);
    const o = objEdit.o;
    o.position.copy(objDrag.pos).addScaledVector(objDrag.dir, ((size - s0) * side) / 2);
    o.scale.setComponent(axis, size);
    o.updateMatrixWorld(true);
    placeObjHandles();
    if (selBox.visible) selBox.setFromObject(o);
    objEdit.onChange(transformOf(o));
  };
  const onObjHandleUp = () => {
    if (!objDrag) return;
    objDrag = null;
    restoreControls();
  };
  dom.addEventListener('pointerdown', onObjHandleDown, { capture: true });
  dom.addEventListener('pointermove', onObjHandleMove);
  dom.addEventListener('pointerup', onObjHandleUp);

  // ---- Vue de contrôle -----------------------------------------------------------
  // Une caméra à part (orbite ou vol libre) regarde l'expérience de l'extérieur :
  // l'expérience continue avec sa propre caméra (dessinée en filaire), ses commandes
  // restent pilotables depuis l'interface.
  let mode: ViewMode = 'experience';
  const obsCam = new PerspectiveCamera(camera.fov, camera.aspect, camera.near, camera.far);
  let viewCam: PerspectiveCamera = camera;
  const obsOrbit = new OrbitControls(obsCam, dom);
  obsOrbit.enabled = false;
  obsOrbit.enableDamping = true;
  obsOrbit.dampingFactor = 0.1;
  obsOrbit.screenSpacePanning = true;
  let gizmoDragging = false;
  /** Commandes après un glisser (gizmo, poignée) : celles de la vue en cours. */
  function restoreControls() {
    if (mode === 'experience') {
      obsOrbit.enabled = false;
      controls.enabled = !gizmoDragging && !tour.active;
    } else {
      controls.enabled = false;
      obsOrbit.enabled = mode === 'orbit' && !gizmoDragging;
    }
  }
  // Clic gauche : regard, sauf sur le gizmo ou pendant un pointage sur le scan.
  const fly = createFly(obsCam, dom, undefined, () => !!pickResolve || !!gizmo.axis || gizmo.dragging);
  const ahead = new Vector3();

  // Caméra de l'expérience en filaire (façon Blender) : pyramide, cadre, triangle « haut ».
  const camGizmo = new Group();
  camGizmo.name = 'experience-camera';
  camGizmo.matrixAutoUpdate = false;
  camGizmo.visible = false;
  const camLineMat = new LineBasicMaterial({ color: '#ff8a1f', depthTest: false, transparent: true });
  const camLines = new LineSegments(new BufferGeometry(), camLineMat);
  camLines.renderOrder = 1001;
  camGizmo.add(camLines);
  const camTarget = new Line(new BufferGeometry(), new LineBasicMaterial({ color: '#ff8a1f', depthTest: false, transparent: true, opacity: 0.35 }));
  camTarget.renderOrder = 1001;
  scene.add(camGizmo, camTarget);
  let camKey = '';
  function drawCamera() {
    const key = `${camera.fov}|${camera.aspect}`;
    if (key !== camKey) {
      camKey = key;
      const d = 3;
      const h = Math.tan(MathUtils.degToRad(camera.fov / 2)) * d;
      const w = h * camera.aspect;
      const c = [new Vector3(-w, -h, -d), new Vector3(w, -h, -d), new Vector3(w, h, -d), new Vector3(-w, h, -d)];
      const o = new Vector3();
      const up = [new Vector3(-w * 0.6, h * 1.15, -d), new Vector3(w * 0.6, h * 1.15, -d), new Vector3(0, h * 1.6, -d)];
      const pts = [o, c[0], o, c[1], o, c[2], o, c[3], c[0], c[1], c[1], c[2], c[2], c[3], c[3], c[0], up[0], up[1], up[1], up[2], up[2], up[0]];
      camLines.geometry.dispose();
      camLines.geometry = new BufferGeometry().setFromPoints(pts);
    }
    camera.updateMatrixWorld();
    camGizmo.matrix.copy(camera.matrixWorld);
    camGizmo.matrixWorldNeedsUpdate = true;
  }
  /** Ligne caméra → point regardé (fourni par le viewer). */
  function drawLook(target: Vector3 | null) {
    camTarget.visible = !!target && camGizmo.visible;
    if (!target) return;
    camTarget.geometry.dispose();
    camTarget.geometry = new BufferGeometry().setFromPoints([camera.position.clone(), target.clone()]);
  }

  // Double-clic en orbite de contrôle : le point de focus vient se poser sur la surface
  // touchée (glissement doux, la caméra reste en place).
  let focusGoal: Vector3 | null = null;
  const onDblClick = (e: MouseEvent) => {
    if (mode !== 'orbit' || pickResolve) return;
    const helpers = new Set<Object3D>([tourGroup, orbitGroup, scnGroup, alignGroup, handles, objHandles, selBox, camGizmo, camTarget, gizmo.getHelper()]);
    const targets = scene.children.filter((o) => o.visible && !helpers.has(o));
    const ndc = ndcOf(e as PointerEvent);
    raycaster.setFromCamera(ndc, viewCam);
    const hit = raycaster.intersectObjects(targets, true).find((h) => (h.object as Mesh).isMesh && visibleInScene(h.object));
    // Nuages de splats : surface lue sur la carte graphique (aucune cible maillage passée).
    const splat = ctx.pickSurface?.(viewCam, ndc, []) ?? null;
    if (splat && (!hit || splat.distanceTo(raycaster.ray.origin) < hit.distance)) focusGoal = splat;
    else if (hit) focusGoal = hit.point.clone();
  };
  dom.addEventListener('dblclick', onDblClick);

  /** Passe d'une vue à l'autre ; la caméra de contrôle part de derrière celle de l'expérience. */
  function setViewMode(next: ViewMode) {
    if (next === mode) return;
    const was = mode;
    mode = next;
    if (was === 'experience') {
      camera.getWorldDirection(ahead);
      obsCam.position.copy(camera.position).addScaledVector(ahead, -14).add(new Vector3(0, 6, 0));
      obsOrbit.target.copy(camera.position);
      obsCam.lookAt(obsOrbit.target);
    } else if (was === 'fly' && next === 'orbit') {
      // L'orbite reprend autour d'un point situé devant la caméra de contrôle.
      obsCam.getWorldDirection(ahead);
      obsOrbit.target.copy(obsCam.position).addScaledVector(ahead, 20);
    }
    fly.setEnabled(next === 'fly');
    viewCam = next === 'experience' ? camera : obsCam;
    gizmo.camera = viewCam;
    camGizmo.visible = next !== 'experience';
    restoreControls();
    if (next === 'orbit') obsOrbit.update();
    ctx.onViewMode?.(next);
  }

  // ---- Aperçus ------------------------------------------------------------------
  let saved: { position: Vector3; quaternion: Quaternion } | null = null;
  function savePose() {
    if (!saved) saved = { position: camera.position.clone(), quaternion: camera.quaternion.clone() };
    controls.enabled = false;
  }
  function stopPreview() {
    const pose = saved;
    saved = null;
    tour.cancel();
    if (!pose) return;
    camera.position.copy(pose.position);
    camera.quaternion.copy(pose.quaternion);
    restoreControls();
    controls.update();
  }
  // Visite quittée autrement (bouton ✕ : retour animé à l'orbite) : l'aperçu est terminé.
  const offTour = tour.onChange((s) => {
    if (s.state === 'idle') saved = null;
  });

  return {
    /** Vue de l'aperçu : expérience, ou caméra de contrôle (orbite, vol libre). */
    get viewMode() {
      return mode;
    },
    /** En vue de contrôle (l'expérience continue, vue de l'extérieur). */
    get observing() {
      return mode !== 'experience';
    },
    /** Caméra qui rend l'aperçu. */
    get viewCamera() {
      return viewCam;
    },
    /** Point visé par la caméra de contrôle (cible d'orbite, ou devant elle en vol libre). */
    observerTarget(out = new Vector3()) {
      if (mode === 'orbit') return out.copy(obsOrbit.target);
      obsCam.getWorldDirection(out);
      return out.multiplyScalar(20).add(obsCam.position);
    },
    /** Place la caméra de contrôle (aperçu d'un point en vue de contrôle). */
    placeObserver(position: Vector3, target: Vector3) {
      obsCam.position.copy(position);
      obsCam.lookAt(target);
      obsOrbit.target.copy(target);
      if (mode === 'orbit') obsOrbit.update();
    },
    setViewMode,
    setFlySpeed(speed: number) {
      fly.setSpeed(speed);
    },
    /** Ligne de la caméra de l'expérience vers le point qu'elle regarde. */
    setExperienceLook: drawLook,
    get previewing() {
      return saved !== null;
    },
    /** Chaque image : vol libre ; pas d'autoRotate avec un gizmo ; gizmo masqué avec son repère. */
    update(dt: number) {
      if (mode !== 'experience') {
        // Même objectif que la caméra de l'expérience (format de l'aperçu).
        if (obsCam.aspect !== camera.aspect || obsCam.fov !== camera.fov) {
          obsCam.aspect = camera.aspect;
          obsCam.fov = camera.fov;
          obsCam.updateProjectionMatrix();
        }
        if (mode === 'orbit') {
          if (focusGoal) {
            obsOrbit.target.lerp(focusGoal, 1 - Math.exp(-10 * dt));
            if (obsOrbit.target.distanceTo(focusGoal) < 0.01) focusGoal = null;
          }
          obsOrbit.update();
        } else focusGoal = null;
        fly.update(dt);
        drawCamera();
      }
      if (gizmoKey && mode === 'experience') controls.autoRotate = false;
      placeObjHandles();
      gizmo.getHelper().visible = !!gizmo.object && visibleInScene(gizmo.object);
      gizmo.enabled = gizmo.getHelper().visible;
    },
    setHelpers,
    setScenarioHelpers,
    setAlignHelpers,
    /** Onglet courant, œuvre ouverte, interrupteur des repères. */
    setView(next: Partial<EditorView>) {
      view = { ...view, ...next };
      applyView();
    },
    attachGizmo,
    detachGizmo,
    attachObject,
    /** Repère d'édition par sa clé (formes des points « zone » : `zs:<œuvre>:<point>:<forme>`). */
    marker: (key: string) => markers.get(key) ?? null,
    highlight,
    /** Poignées de redimensionnement sur les faces d'un objet unitaire (volume) ; null : masque. */
    editHandles(o: Object3D | null, onChange?: (t: ObjTransform) => void) {
      objDrag = null;
      objEdit = o && onChange ? { o, onChange } : null;
      placeObjHandles();
    },
    /** Affiche les poignées de la boîte de l'œuvre `work` ; null : masque. */
    editBounds(work: number | null, onChange?: (b: TourBounds) => void) {
      boundsEdit = work === null || !onChange ? null : { work, onChange };
      placeHandles();
    },
    /** Boîte englobant le focus et les points caméra de l'œuvre, avec une marge (m). */
    suggestBounds(work: number, margin = 2): TourBounds | null {
      const w = lastCfg?.works[work];
      if (!w) return null;
      const pts = [w.focus, ...w.cameraPoints];
      const min = [0, 1, 2].map((k) => Math.min(...pts.map((p) => p[k])) - margin);
      const max = [0, 1, 2].map((k) => Math.max(...pts.map((p) => p[k])) + margin);
      return {
        center: min.map((v, k) => r2((v + max[k]) / 2)) as Vec3,
        size: min.map((v, k) => r2(max[k] - v)) as Vec3,
        rotationY: 0,
      };
    },
    get gizmoKey() {
      return gizmoKey;
    },
    /**
     * Vignette : rendu de la vue actuelle sans repères ni gizmo, recadré en 16:10,
     * en WebP (largeur `width`).
     */
    async captureThumbnail(width = 960): Promise<Blob> {
      // Tous les repères d'édition masqués le temps du rendu : visite, focus, scénario,
      // poignées, gizmo, cadre de sélection.
      const hidden = [tourGroup, orbitGroup, scnGroup, alignGroup, handles, objHandles, selBox, gizmo.getHelper()].map((o) => [o, o.visible] as const);
      hidden.forEach(([o]) => (o.visible = false));
      try {
        renderer.render(scene, viewCam);
        const src = renderer.domElement;
        const ratio = 16 / 10;
        const sw = Math.min(src.width, src.height * ratio);
        const sh = sw / ratio;
        const out = document.createElement('canvas');
        out.width = width;
        out.height = Math.round(width / ratio);
        out.getContext('2d')!.drawImage(src, (src.width - sw) / 2, (src.height - sh) / 2, sw, sh, 0, 0, out.width, out.height);
        return await new Promise<Blob>((res, rej) => out.toBlob((b) => (b ? res(b) : rej(new Error('capture impossible'))), 'image/webp', 0.86));
      } finally {
        hidden.forEach(([o, v]) => (o.visible = v));
      }
    },
    /** Position actuelle de la caméra de la vue (arrondie au cm). */
    capture: (): Vec3 => viewCam.position.toArray().map(r2) as Vec3,
    /**
     * Prochain clic sur le scan → point touché (Échap : annulé). `only` : seulement ces
     * maillages, et les nuages de splats ou non (recalage : l'objet, puis la référence).
     */
    /** Arrête le pointage en cours (comme Échap). */
    cancelPick: () => finishPick(null),
    pick(only?: PickOptions): Promise<Vec3 | null> {
      finishPick(null);
      pickOnly = only ?? null;
      dom.style.cursor = 'crosshair';
      window.addEventListener('keydown', onPickKey);
      return new Promise((res) => (pickResolve = res));
    },
    /** Joue le parcours d'une œuvre (boucle), depuis son premier point. */
    previewWork(i: number) {
      savePose();
      tour.jumpTo(i);
    },
    /** Joue la transition de l'œuvre `from` vers l'œuvre `to` (via le point central). */
    previewTransition(from: number, to: number) {
      savePose();
      tour.jumpTo(from);
      tour.goTo(to);
    },
    stopPreview,
    /** Dessin des zones de marche. */
    nav,
    dispose() {
      nav.dispose();
      offTour();
      finishPick(null);
      dom.removeEventListener('pointerdown', onPick, { capture: true });
      dom.removeEventListener('pointerup', onPickUp, { capture: true });
      dom.removeEventListener('pointerdown', onHandleDown, { capture: true });
      dom.removeEventListener('pointermove', onHandleMove);
      dom.removeEventListener('pointerup', onHandleUp);
      dom.removeEventListener('pointerdown', onObjHandleDown, { capture: true });
      dom.removeEventListener('pointermove', onObjHandleMove);
      dom.removeEventListener('pointerup', onObjHandleUp);
      gizmo.detach();
      gizmo.dispose();
      fly.dispose();
      obsOrbit.dispose();
      dom.removeEventListener('dblclick', onDblClick);
      scene.remove(camGizmo, camTarget);
      scene.remove(tourGroup, orbitGroup, scnGroup, alignGroup, handles, objHandles, gizmo.getHelper());
      for (const m of badgeCache.values()) {
        m.map?.dispose();
        m.dispose();
      }
    },
  };
}

export type EditorTools = ReturnType<typeof createEditorTools>;
