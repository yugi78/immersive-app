import {
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  DoubleSide,
  Group,
  Line,
  LineBasicMaterial,
  LineLoop,
  Mesh,
  MeshBasicMaterial,
  Plane,
  Points,
  PointsMaterial,
  Raycaster,
  Vector2,
  Vector3,
  type Camera,
  type Scene,
} from 'three';
import type { NavigationDef, NavZone } from '../config/scene-model';
import { buildNavMesh, type P3 } from '../nav/navmesh';

/**
 * DESSIN DES ZONES DE MARCHE (back-office local) dans la vue 3D. Chaque point est pointé sur
 * la surface visible (maillages et nuages de splats). Les zones sont affichées (surface
 * marchable, contours, trous) quand la section est ouverte.
 *
 * - Tracé : clic = point (aimanté à un sommet existant à moins de 12 px, ce qui raccorde les
 *   zones), clic sur le premier point ou Entrée = fermer, Retour arrière = annuler le dernier
 *   point, Échap = abandonner. Glisser fait toujours tourner la vue.
 * - Retouche : glisser un sommet le déplace (pointé sur la surface), Maj + clic le supprime,
 *   glisser le point au milieu d'un côté ajoute un sommet.
 */
export interface NavEditorContext {
  scene: Scene;
  dom: HTMLElement;
  camera: () => Camera;
  pickSurface: (camera: Camera, ndc: Vector2) => Vector3 | null;
}

const COLORS = { fill: '#20c997', outline: '#0ca678', hole: '#fa5252', draft: '#fcc419', path: '#339af0', selected: '#ffffff' };
const SNAP_PX = 12;
const CLICK_PX = 5;
const r2 = (v: number) => Math.round(v * 100) / 100;
const round = (p: Vector3): P3 => [r2(p.x), r2(p.y), r2(p.z)];

function dotTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  g.beginPath();
  g.arc(32, 32, 26, 0, Math.PI * 2);
  g.fillStyle = '#ffffff';
  g.fill();
  g.lineWidth = 8;
  g.strokeStyle = 'rgba(0,0,0,0.55)';
  g.stroke();
  return new CanvasTexture(c);
}

type Ring = { zone: number; ring: number };

export function createNavEditor(ctx: NavEditorContext) {
  const { scene, dom } = ctx;
  const group = new Group();
  group.name = 'nav-helpers';
  group.visible = false;
  group.renderOrder = 999;
  scene.add(group);
  const dot = dotTexture();
  const mat = {
    fill: new MeshBasicMaterial({ color: COLORS.fill, transparent: true, opacity: 0.22, depthTest: false, depthWrite: false, side: DoubleSide }),
    outline: new LineBasicMaterial({ color: COLORS.outline, transparent: true, opacity: 0.95, depthTest: false }),
    selected: new LineBasicMaterial({ color: COLORS.selected, transparent: true, opacity: 1, depthTest: false }),
    hole: new LineBasicMaterial({ color: COLORS.hole, transparent: true, opacity: 0.95, depthTest: false }),
    draft: new LineBasicMaterial({ color: COLORS.draft, depthTest: false, transparent: true }),
    path: new LineBasicMaterial({ color: COLORS.path, depthTest: false, transparent: true }),
    vertex: new PointsMaterial({ color: COLORS.outline, size: 11, sizeAttenuation: false, map: dot, alphaTest: 0.5, depthTest: false, transparent: true }),
    mid: new PointsMaterial({ color: '#ffffff', size: 7, sizeAttenuation: false, map: dot, alphaTest: 0.5, depthTest: false, transparent: true, opacity: 0.8 }),
    draftVertex: new PointsMaterial({ color: COLORS.draft, size: 12, sizeAttenuation: false, map: dot, alphaTest: 0.5, depthTest: false, transparent: true }),
    pathVertex: new PointsMaterial({ color: COLORS.path, size: 10, sizeAttenuation: false, map: dot, alphaTest: 0.5, depthTest: false, transparent: true }),
  };
  const lift = (p: P3, h = 0.05): [number, number, number] => [p[0], p[1] + h, p[2]];
  const geo = (pts: P3[]) => new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array(pts.flatMap((p) => lift(p))), 3));
  function clearGroup(g: Group) {
    for (const o of [...g.children]) {
      (o as Mesh).geometry?.dispose();
      g.remove(o);
    }
  }

  let zones: NavZone[] = [];
  let selected: string | null = null;
  let active = false;
  let onEdit: ((def: NavigationDef | undefined) => void) | null = null;
  const zonesGroup = new Group();
  const draftGroup = new Group();
  const pathGroup = new Group();
  group.add(zonesGroup, draftGroup, pathGroup);
  for (const g of [zonesGroup, draftGroup, pathGroup]) g.renderOrder = 999;

  function redraw() {
    clearGroup(zonesGroup);
    const def = zones.length ? { zones } : undefined;
    const mesh = buildNavMesh(def);
    const { verts, tris } = mesh.geometry();
    if (tris.length) {
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(new Float32Array(verts.flatMap((p) => lift(p, 0.03))), 3));
      g.setIndex(tris.flat());
      const m = new Mesh(g, mat.fill);
      m.renderOrder = 998;
      zonesGroup.add(m);
    }
    const vpts: P3[] = [];
    const mids: P3[] = [];
    zones.forEach((z) => {
      [z.outline, ...(z.holes ?? [])].forEach((r, k) => {
        const line = new LineLoop(geo(r), k ? mat.hole : z.id === selected ? mat.selected : mat.outline);
        line.renderOrder = 1000;
        zonesGroup.add(line);
        vpts.push(...r);
        r.forEach((p, i) => {
          const q = r[(i + 1) % r.length];
          mids.push([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2]);
        });
      });
    });
    if (vpts.length) {
      const pts = new Points(geo(vpts), mat.vertex);
      pts.renderOrder = 1001;
      zonesGroup.add(pts);
      const m = new Points(geo(mids), mat.mid);
      m.renderOrder = 1001;
      zonesGroup.add(m);
    }
  }

  // ---- Pointage -------------------------------------------------------------------
  const ndcOf = (e: PointerEvent | MouseEvent) => {
    const r = dom.getBoundingClientRect();
    return new Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  };
  const screenOf = (p: P3) => {
    const v = new Vector3(...p).project(ctx.camera());
    const r = dom.getBoundingClientRect();
    return { x: ((v.x + 1) / 2) * r.width + r.left, y: ((1 - v.y) / 2) * r.height + r.top, front: v.z < 1 };
  };
  const near = (p: P3, e: PointerEvent | MouseEvent, px: number) => {
    const s = screenOf(p);
    return s.front && Math.hypot(s.x - e.clientX, s.y - e.clientY) <= px;
  };
  /** Sommet existant sous le pointeur (zones, puis tracé en cours). */
  function vertexAt(e: PointerEvent | MouseEvent): { at: Ring; i: number; p: P3 } | null {
    for (let zi = 0; zi < zones.length; zi++) {
      const rings = [zones[zi].outline, ...(zones[zi].holes ?? [])];
      for (let ri = 0; ri < rings.length; ri++) {
        const i = rings[ri].findIndex((p) => near(p, e, SNAP_PX));
        if (i >= 0) return { at: { zone: zi, ring: ri }, i, p: rings[ri][i] };
      }
    }
    return null;
  }
  function midAt(e: PointerEvent): { at: Ring; i: number } | null {
    for (let zi = 0; zi < zones.length; zi++) {
      const rings = [zones[zi].outline, ...(zones[zi].holes ?? [])];
      for (let ri = 0; ri < rings.length; ri++) {
        const r = rings[ri];
        for (let i = 0; i < r.length; i++) {
          const q = r[(i + 1) % r.length];
          if (near([(r[i][0] + q[0]) / 2, (r[i][1] + q[1]) / 2, (r[i][2] + q[2]) / 2], e, 8)) return { at: { zone: zi, ring: ri }, i };
        }
      }
    }
    return null;
  }
  const ringOf = (z: NavZone[], at: Ring) => (at.ring === 0 ? z[at.zone].outline : z[at.zone].holes![at.ring - 1]);
  const pick = (e: PointerEvent | MouseEvent) => {
    const p = ctx.pickSurface(ctx.camera(), ndcOf(e));
    return p ? round(p) : null;
  };
  const emit = () => {
    redraw();
    onEdit?.(zones.length ? { zones: structuredClone(zones) } : undefined);
  };

  // ---- Tracé d'un contour ---------------------------------------------------------
  /** `open` : Entrée termine une ligne ouverte (2 points au moins) ; un clic sur le 1er point la ferme. */
  let draft: { points: P3[]; resolve: (r: P3[] | null, closed: boolean) => void; cursor: P3 | null; open?: boolean } | null = null;
  function drawDraft() {
    clearGroup(draftGroup);
    if (!draft) return;
    const pts = draft.cursor ? [...draft.points, draft.cursor] : draft.points;
    if (pts.length >= 2) {
      const l = new Line(geo(pts), mat.draft);
      l.renderOrder = 1002;
      draftGroup.add(l);
    }
    if (draft.points.length) {
      const p = new Points(geo(draft.points), mat.draftVertex);
      p.renderOrder = 1003;
      draftGroup.add(p);
    }
  }
  function finishDraft(close: boolean, snapped = false) {
    if (!draft) return;
    const d = draft;
    draft = null;
    clearGroup(draftGroup);
    dom.style.cursor = '';
    const closed = !d.open || snapped;
    d.resolve(close && d.points.length >= (closed ? 3 : 2) ? d.points : null, closed);
  }
  // Élastique : du dernier point au pointeur, sur le plan horizontal du dernier point (sans pointage).
  const ray = new Raycaster();
  const onDraftMove = (e: PointerEvent) => {
    if (!draft?.points.length) return;
    ray.setFromCamera(ndcOf(e), ctx.camera());
    const last = draft.points.at(-1)!;
    const hit = ray.ray.intersectPlane(new Plane(new Vector3(0, 1, 0), -last[1]), new Vector3());
    draft.cursor = hit ? round(hit) : null;
    drawDraft();
  };

  // ---- Test de chemin -------------------------------------------------------------
  let pathTest: { from: P3 | null; resolve: (r: { points: P3[]; length: number } | null) => void } | null = null;
  function showPath(points: P3[] | null, from?: P3) {
    clearGroup(pathGroup);
    if (from) {
      const p = new Points(geo([from]), mat.pathVertex);
      p.renderOrder = 1003;
      pathGroup.add(p);
    }
    if (!points?.length) return;
    const l = new Line(geo(points.map((p) => lift(p, 0.15))), mat.path);
    l.renderOrder = 1002;
    pathGroup.add(l);
    const v = new Points(geo(points.map((p) => lift(p, 0.15))), mat.pathVertex);
    v.renderOrder = 1003;
    pathGroup.add(v);
  }

  // ---- Gestes ---------------------------------------------------------------------
  let down: { x: number; y: number } | null = null;
  let drag: { at: Ring; i: number; insert: boolean; moved: boolean } | null = null;
  let dragPending: PointerEvent | null = null;
  const onDown = (e: PointerEvent) => {
    if (!active || e.button !== 0) return;
    down = { x: e.clientX, y: e.clientY };
    if (draft || pathTest) return;
    // Retouche : un sommet ou un milieu de côté sous le pointeur capte le geste.
    const v = vertexAt(e);
    if (v) {
      e.stopPropagation();
      if (e.shiftKey) {
        const r = ringOf(zones, v.at);
        if (r.length > 3) {
          r.splice(v.i, 1);
          emit();
        }
        down = null;
        return;
      }
      drag = { at: v.at, i: v.i, insert: false, moved: false };
      dom.setPointerCapture(e.pointerId);
      return;
    }
    const m = midAt(e);
    if (m) {
      e.stopPropagation();
      const r = ringOf(zones, m.at);
      const a = r[m.i];
      const b = r[(m.i + 1) % r.length];
      r.splice(m.i + 1, 0, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]);
      drag = { at: m.at, i: m.i + 1, insert: true, moved: false };
      dom.setPointerCapture(e.pointerId);
      redraw();
    }
  };
  // Un seul pointage par image pendant le glissement (≈ 7 ms chacun).
  let raf = 0;
  const onMove = (e: PointerEvent) => {
    if (draft) onDraftMove(e);
    if (!drag) return;
    drag.moved = true;
    dragPending = e;
    if (!raf)
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (!drag || !dragPending) return;
        const p = pick(dragPending);
        if (p) {
          ringOf(zones, drag.at)[drag.i] = p;
          redraw();
        }
      });
  };
  const onUp = (e: PointerEvent) => {
    if (drag) {
      const d = drag;
      drag = null;
      dom.releasePointerCapture?.(e.pointerId);
      if (d.moved || d.insert) emit();
      down = null;
      return;
    }
    if (!active || e.button !== 0 || !down) return;
    const click = Math.hypot(e.clientX - down.x, e.clientY - down.y) <= CLICK_PX;
    down = null;
    if (!click) return;
    if (draft) {
      if (draft.points.length >= 3 && near(draft.points[0], e, SNAP_PX)) return finishDraft(true, true);
      // Aimantation : un sommet existant est repris tel quel (raccord entre zones).
      const p = vertexAt(e)?.p ?? draft.points.find((q) => near(q, e, SNAP_PX)) ?? pick(e);
      if (p) {
        draft.points.push([...p] as P3);
        draft.cursor = null;
        drawDraft();
      }
      return;
    }
    if (pathTest) {
      const p = pick(e);
      if (!p) return;
      if (!pathTest.from) {
        pathTest.from = p;
        showPath(null, p);
        return;
      }
      const t = pathTest;
      pathTest = null;
      dom.style.cursor = '';
      const points = buildNavMesh(zones.length ? { zones } : undefined).findPath(t.from!, p);
      showPath(points);
      t.resolve(points ? { points, length: points.slice(1).reduce((s, q, i) => s + Math.hypot(q[0] - points[i][0], q[1] - points[i][1], q[2] - points[i][2]), 0) } : null);
    }
  };
  const onKey = (e: KeyboardEvent) => {
    if (!active) return;
    if (draft) {
      if (e.key === 'Escape') finishDraft(false);
      else if (e.key === 'Enter') finishDraft(true);
      else if (e.key === 'Backspace') {
        draft.points.pop();
        draft.cursor = null;
        drawDraft();
      } else return;
      e.preventDefault();
      e.stopPropagation();
    } else if (pathTest && e.key === 'Escape') {
      const t = pathTest;
      pathTest = null;
      dom.style.cursor = '';
      showPath(null);
      t.resolve(null);
    }
  };
  dom.addEventListener('pointerdown', onDown, { capture: true });
  dom.addEventListener('pointermove', onMove);
  dom.addEventListener('pointerup', onUp);
  // Capture : Entrée ne doit pas aussi activer le bouton du panneau qui a le focus.
  window.addEventListener('keydown', onKey, { capture: true });

  function cancel() {
    finishDraft(false);
    if (pathTest) {
      const t = pathTest;
      pathTest = null;
      t.resolve(null);
    }
    dom.style.cursor = '';
  }

  return {
    /** Outil des zones de marche ouvert. */
    get active() {
      return active;
    },
    /** Affiche les zones et active les gestes de dessin ; `edit` reçoit chaque retouche. */
    setActive(on: boolean, edit?: (def: NavigationDef | undefined) => void) {
      active = on;
      group.visible = on;
      onEdit = on ? (edit ?? null) : null;
      if (!on) {
        cancel();
        showPath(null);
      }
    },
    /** Zones affichées (copie de travail). */
    setZones(def: NavigationDef | undefined) {
      zones = structuredClone(def?.zones ?? []);
      redraw();
    },
    /** Zone mise en évidence (contour blanc). */
    select(id: string | null) {
      selected = id;
      redraw();
    },
    /** Trace un contour fermé (null : abandonné). */
    draw(): Promise<P3[] | null> {
      cancel();
      (document.activeElement as HTMLElement | null)?.blur?.();
      dom.style.cursor = 'crosshair';
      return new Promise((resolve) => {
        draft = { points: [], resolve, cursor: null };
      });
    },
    /**
     * Trace une ligne : Entrée la termine ouverte (2 points au moins), un clic sur le premier
     * point la ferme (3 points au moins). null : abandonnée.
     */
    drawLine(): Promise<{ points: P3[]; closed: boolean } | null> {
      cancel();
      (document.activeElement as HTMLElement | null)?.blur?.();
      dom.style.cursor = 'crosshair';
      return new Promise((resolve) => {
        draft = { points: [], resolve: (points, closed) => resolve(points ? { points, closed } : null), cursor: null, open: true };
      });
    },
    /** Deux clics : départ et arrivée ; affiche le chemin calculé (null : abandonné ou impossible). */
    testPath(): Promise<{ points: P3[]; length: number } | null> {
      cancel();
      showPath(null);
      dom.style.cursor = 'crosshair';
      return new Promise((resolve) => {
        pathTest = { from: null, resolve };
      });
    },
    /** Nombre de points du tracé en cours (null : pas de tracé). */
    draftCount: () => draft?.points.length ?? null,
    cancel,
    dispose() {
      cancel();
      cancelAnimationFrame(raf);
      dom.removeEventListener('pointerdown', onDown, { capture: true });
      dom.removeEventListener('pointermove', onMove);
      dom.removeEventListener('pointerup', onUp);
      window.removeEventListener('keydown', onKey, { capture: true });
      clearGroup(zonesGroup);
      clearGroup(draftGroup);
      clearGroup(pathGroup);
      scene.remove(group);
      Object.values(mat).forEach((m) => m.dispose());
      dot.dispose();
    },
  };
}
export type NavEditor = ReturnType<typeof createNavEditor>;
