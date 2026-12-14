import polygonClipping from 'polygon-clipping';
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
  /** `withSplats` (vrai par défaut) : faux pour ne viser que les maillages (rapide). */
  pickSurface: (camera: Camera, ndc: Vector2, withSplats?: boolean) => Vector3 | null;
  /**
   * Autre surface qui reçoit les gestes par-dessus la vue (la carte ouverte) : le tracé s'y
   * fait aussi, avec la caméra que donne `camera()`.
   */
  extraDom?: () => HTMLElement | null;
}

const COLORS = { fill: '#20c997', outline: '#0ca678', hole: '#fa5252', draft: '#fcc419', path: '#339af0', selected: '#ffffff', picked: '#ff8a00', edge: '#ffd43b' };
/** Deux points confondus (2 cm près). */
const sameP = (a: P3, b: P3) => Math.abs(a[0] - b[0]) < 0.02 && Math.abs(a[1] - b[1]) < 0.02 && Math.abs(a[2] - b[2]) < 0.02;
/**
 * Aimantation adaptive (pixels à l'écran) : large de loin (les points voisins sont absorbés
 * facilement), fine de près (les détails restent possibles sans fusion gênante).
 */
const snapPx = (dist: number) => Math.min(26, Math.max(6, 6 + 5 * Math.log2(1 + dist / 8)));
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

/** Ligne d'une zone : 0 contour, 1… trous, −1, −2… arêtes (lignes ouvertes). */
type Ring = { zone: number; ring: number };
/** Lignes d'une zone, avec leur indice et leur nature (fermée ou ouverte). */
const linesOf = (z: NavZone) => [
  { ring: 0, pts: z.outline, closed: true },
  ...(z.holes ?? []).map((pts, k) => ({ ring: k + 1, pts, closed: true })),
  ...(z.edges ?? []).map((pts, k) => ({ ring: -(k + 1), pts, closed: false })),
];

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
    pickedLine: new LineBasicMaterial({ color: COLORS.picked, transparent: true, opacity: 1, depthTest: false }),
    hole: new LineBasicMaterial({ color: COLORS.hole, transparent: true, opacity: 0.95, depthTest: false }),
    edge: new LineBasicMaterial({ color: COLORS.edge, transparent: true, opacity: 1, depthTest: false }),
    edgeVertex: new PointsMaterial({ color: COLORS.edge, size: 11, sizeAttenuation: false, map: dot, alphaTest: 0.5, depthTest: false, transparent: true }),
    draft: new LineBasicMaterial({ color: COLORS.draft, depthTest: false, transparent: true }),
    path: new LineBasicMaterial({ color: COLORS.path, depthTest: false, transparent: true }),
    snap: new PointsMaterial({ color: '#ffffff', size: 24, sizeAttenuation: false, map: dot, alphaTest: 0.5, depthTest: false, transparent: true, opacity: 0.9 }),
    picked: new PointsMaterial({ color: COLORS.picked, size: 15, sizeAttenuation: false, map: dot, alphaTest: 0.5, depthTest: false, transparent: true }),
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
  /** Sommets sélectionnés : « zone:anneau:indice ». */
  const picked = new Set<string>();
  /** Dernière arête tracée (décrite dans le cadre d'infos tant que rien n'est sélectionné). */
  let lastEdge: Ring | null = null;
  /** Outil « Arête » proposé (zones de marche seulement). */
  let edgesOn = false;
  /** Point visé par l'aimant pendant un glisser (anneau blanc). */
  let snapHint: P3 | null = null;
  /** Formes entières sélectionnées (clic dans la forme), par identifiant. */
  const pickedZones = new Set<string>();
  /** Formes visées par les opérations : sélectionnées, ou dont un sommet est sélectionné. */
  const targetIds = () => {
    const out = new Set(pickedZones);
    for (const k of picked) {
      const z = zones[Number(k.split(':')[0])];
      if (z) out.add(z.id);
    }
    return [...out].filter((id) => zones.some((z) => z.id === id));
  };
  const keyOf = (at: Ring, i: number) => `${at.zone}:${at.ring}:${i}`;
  const parseKey = (k: string) => {
    const [zone, ring, i] = k.split(':').map(Number);
    return { at: { zone, ring }, i };
  };
  let active = false;
  let onEdit: ((def: NavigationDef | undefined) => void) | null = null;
  const zonesGroup = new Group();
  const draftGroup = new Group();
  const pathGroup = new Group();
  group.add(zonesGroup, draftGroup, pathGroup);
  for (const g of [zonesGroup, draftGroup, pathGroup]) g.renderOrder = 999;

  /** Couleur propre à chaque forme (calques) ; absente : couleurs des zones de marche. */
  let zoneColors: Record<string, string> | null = null;
  const colorMats = new Map<string, { fill: MeshBasicMaterial; line: LineBasicMaterial }>();
  const matsOf = (c: string) => {
    let m = colorMats.get(c);
    if (!m) {
      m = {
        fill: new MeshBasicMaterial({ color: c, transparent: true, opacity: 0.3, depthTest: false, depthWrite: false, side: DoubleSide }),
        line: new LineBasicMaterial({ color: c, depthTest: false, transparent: true }),
      };
      colorMats.set(c, m);
    }
    return m;
  };
  /** Forme désignée par la sélection (dernier point choisi, ou une seule forme choisie). */
  let onPick: ((id: string | null) => void) | null = null;
  let pickedSent: string | null | undefined;
  function reportPick() {
    if (!onPick) return;
    const last = [...picked].at(-1);
    const id = last ? (zones[parseKey(last).at.zone]?.id ?? null) : pickedZones.size === 1 ? [...pickedZones][0] : null;
    if (id === pickedSent) return;
    pickedSent = id;
    onPick(id);
  }

  function redraw() {
    clearGroup(zonesGroup);
    const fillOf = (list: NavZone[], material: MeshBasicMaterial) => {
      const { verts, tris } = buildNavMesh(list.length ? { zones: list } : undefined).geometry();
      if (!tris.length) return;
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(new Float32Array(verts.flatMap((p) => lift(p, 0.03))), 3));
      g.setIndex(tris.flat());
      const m = new Mesh(g, material);
      m.renderOrder = 998;
      zonesGroup.add(m);
    };
    if (zoneColors) for (const z of zones) fillOf([z], matsOf(zoneColors[z.id] ?? COLORS.fill).fill);
    else fillOf(zones, mat.fill);
    const vpts: P3[] = [];
    const epts: P3[] = [];
    const mids: P3[] = [];
    zones.forEach((z) => {
      for (const { ring: k, pts: r, closed } of linesOf(z)) {
        const line = closed
          ? new LineLoop(geo(r), k ? mat.hole : pickedZones.has(z.id) ? mat.pickedLine : z.id === selected ? mat.selected : zoneColors?.[z.id] ? matsOf(zoneColors[z.id]).line : mat.outline)
          : new Line(geo(r), mat.edge);
        line.renderOrder = closed ? 1000 : 1001;
        zonesGroup.add(line);
        (closed ? vpts : epts).push(...r);
        const n = closed ? r.length : r.length - 1;
        for (let i = 0; i < n; i++) {
          const p = r[i];
          const q = r[(i + 1) % r.length];
          mids.push([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2]);
        }
      }
    });
    if (epts.length) {
      const pts = new Points(geo(epts), mat.edgeVertex);
      pts.renderOrder = 1002;
      zonesGroup.add(pts);
    }
    if (vpts.length) {
      const pts = new Points(geo(vpts), mat.vertex);
      pts.renderOrder = 1001;
      zonesGroup.add(pts);
      const m = new Points(geo(mids), mat.mid);
      m.renderOrder = 1001;
      zonesGroup.add(m);
    }
    const sel: P3[] = [];
    for (const k of picked) {
      const { at, i } = parseKey(k);
      const p = zones[at.zone] && ringAt(at)?.[i];
      if (p) sel.push(p);
    }
    if (sel.length) {
      const pts = new Points(geo(sel), mat.picked);
      pts.renderOrder = 1004;
      zonesGroup.add(pts);
    }
    if (snapHint) {
      const h = new Points(geo([snapHint]), mat.snap);
      h.renderOrder = 1000;
      zonesGroup.add(h);
    }
    hud.update();
  }
  const ringAt = (at: Ring): P3[] | undefined =>
    at.ring === 0 ? zones[at.zone]?.outline : at.ring > 0 ? zones[at.zone]?.holes?.[at.ring - 1] : zones[at.zone]?.edges?.[-at.ring - 1];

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
  const near = (p: P3, e: PointerEvent | MouseEvent, px?: number) => {
    const s = screenOf(p);
    const r = px ?? snapPx(ctx.camera().position.distanceTo(new Vector3(...p)));
    return s.front && Math.hypot(s.x - e.clientX, s.y - e.clientY) <= r;
  };
  /** Sommet existant sous le pointeur (zones, puis tracé en cours). */
  function vertexAt(e: PointerEvent | MouseEvent): { at: Ring; i: number; p: P3 } | null {
    for (let zi = 0; zi < zones.length; zi++)
      for (const { ring, pts } of linesOf(zones[zi])) {
        const i = pts.findIndex((p) => near(p, e));
        if (i >= 0) return { at: { zone: zi, ring }, i, p: pts[i] };
      }
    return null;
  }
  function midAt(e: PointerEvent): { at: Ring; i: number } | null {
    for (let zi = 0; zi < zones.length; zi++)
      for (const { ring, pts: r, closed } of linesOf(zones[zi])) {
        const n = closed ? r.length : r.length - 1;
        for (let i = 0; i < n; i++) {
          const q = r[(i + 1) % r.length];
          if (near([(r[i][0] + q[0]) / 2, (r[i][1] + q[1]) / 2, (r[i][2] + q[2]) / 2], e, 8)) return { at: { zone: zi, ring }, i };
        }
      }
    return null;
  }
  const ringOf = (z: NavZone[], at: Ring) => (at.ring === 0 ? z[at.zone].outline : at.ring > 0 ? z[at.zone].holes![at.ring - 1] : z[at.zone].edges![-at.ring - 1]);
  const pick = (e: PointerEvent | MouseEvent) => {
    const p = ctx.pickSurface(ctx.camera(), ndcOf(e));
    return p ? round(p) : null;
  };
  // Annulation propre à l'outil (la structure n'a pas d'historique) : état avant chaque retouche.
  const undoStack: NavZone[][] = [];
  let saved: NavZone[] = [];
  const pushUndo = (z: NavZone[]) => {
    undoStack.push(z);
    if (undoStack.length > 50) undoStack.shift();
  };
  const emit = () => {
    autoSplit();
    pushUndo(saved);
    saved = structuredClone(zones);
    redraw();
    onEdit?.(zones.length ? { zones: structuredClone(zones) } : undefined);
  };
  function undo() {
    const prev = undoStack.pop();
    if (!prev) return;
    zones = structuredClone(prev);
    saved = structuredClone(prev);
    picked.clear();
    pickedZones.clear();
    redraw();
    onEdit?.(zones.length ? { zones: structuredClone(zones) } : undefined);
  }

  // ---- Sélection, fusion, suppression -----------------------------------------------
  /** Indices décalés après une insertion (`by` = 1) ou une suppression (`by` = -1) dans un anneau. */
  function shiftPicked(at: Ring, from: number, by: number) {
    const next = [...picked].map((k) => {
      const q = parseKey(k);
      if (q.at.zone !== at.zone || q.at.ring !== at.ring || q.i < from) return k;
      return keyOf(q.at, q.i + by);
    });
    picked.clear();
    next.forEach((k) => picked.add(k));
  }
  /** Sommets à la même position (2 cm près), du même contour ou d'un autre : fusionnés avec celui-ci. */
  function coincident(at: Ring, i: number): { at: Ring; i: number }[] {
    const p = ringOf(zones, at)[i];
    const out: { at: Ring; i: number }[] = [];
    zones.forEach((z, zi) =>
      linesOf(z).forEach(({ ring: ri, pts: r }) =>
        r.forEach((q, k) => {
          if (zi === at.zone && ri === at.ring && k === i) return;
          if (Math.abs(q[0] - p[0]) < 0.02 && Math.abs(q[1] - p[1]) < 0.02 && Math.abs(q[2] - p[2]) < 0.02) out.push({ at: { zone: zi, ring: ri }, i: k });
        }),
      ),
    );
    return out;
  }
  /**
   * Aimant pendant le glisser (rayon adaptatif à la distance) : le sommet le plus proche sous le
   * pointeur, de n'importe quelle forme. Au lâcher : même contour, les deux points n'en font
   * plus qu'un ; autre forme, ils sont collés et bougent ensemble ensuite.
   */
  function snapTarget(e: PointerEvent, d: NonNullable<typeof drag>): { at: Ring; i: number; p: P3; side?: number } | null {
    let best: { at: Ring; i: number; p: P3 } | null = null;
    let bestD = Infinity;
    zones.forEach((z, zi) =>
      linesOf(z).forEach(({ ring: ri, pts: r, closed }) => {
        const same = zi === d.at.zone && ri === d.at.ring;
        // Même contour : pas de fusion sous 4 points (il en resterait moins de 3) ; une arête
        // ne se soude pas sur elle-même.
        if (same && (!closed || r.length <= 3)) return;
        r.forEach((q, k) => {
          if (same && k === d.i) return;
          if (d.linked.some((l) => l.at.zone === zi && l.at.ring === ri && l.i === k)) return;
          if (!near(q, e)) return;
          const sp = screenOf(q);
          const dd = Math.hypot(sp.x - e.clientX, sp.y - e.clientY);
          if (dd < bestD) (bestD = dd), (best = { at: { zone: zi, ring: ri }, i: k, p: [...q] as P3 });
        });
      }),
    );
    // Extrémité d'arête sans sommet visé : elle s'accroche sur un côté (un point y sera ajouté).
    if (!best && d.at.ring < 0) {
      const len = ringOf(zones, d.at).length;
      if (d.i === 0 || d.i === len - 1) {
        const sd = sideAt(e);
        if (sd) return { at: sd.at, i: -1, p: sd.p, side: sd.i };
      }
    }
    return best;
  }
  /**
   * Côté de contour ou de trou sous le pointeur (aimant adaptatif) : le segment et le point
   * visé dessus (hauteur interpolée).
   */
  function sideAt(e: PointerEvent | MouseEvent): { at: Ring; i: number; p: P3 } | null {
    let best: { at: Ring; i: number; p: P3 } | null = null;
    let bestD = Infinity;
    zones.forEach((z, zi) =>
      linesOf(z).forEach(({ ring, pts: r, closed }) => {
        if (!closed) return;
        r.forEach((a, i) => {
          const b = r[(i + 1) % r.length];
          const sa = screenOf(a);
          const sb = screenOf(b);
          if (!sa.front || !sb.front) return;
          const dx = sb.x - sa.x;
          const dy = sb.y - sa.y;
          const l2 = dx * dx + dy * dy;
          if (l2 < 1) return;
          const u = Math.min(1, Math.max(0, ((e.clientX - sa.x) * dx + (e.clientY - sa.y) * dy) / l2));
          if (u < 0.02 || u > 0.98) return;
          const dd = Math.hypot(sa.x + dx * u - e.clientX, sa.y + dy * u - e.clientY);
          const mid: P3 = [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u];
          if (dd <= snapPx(ctx.camera().position.distanceTo(new Vector3(...mid))) && dd < bestD) {
            bestD = dd;
            best = { at: { zone: zi, ring }, i, p: [r2(mid[0]), r2(mid[1]), r2(mid[2])] };
          }
        });
      }),
    );
    return best;
  }
  /** Point posé sur un côté (2 cm près, vu de dessus) : indice du côté, ou −1. */
  function sideIndex(r: P3[], p: P3): number {
    for (let i = 0; i < r.length; i++) {
      const a = r[i];
      const b = r[(i + 1) % r.length];
      const dx = b[0] - a[0];
      const dz = b[2] - a[2];
      const l2 = dx * dx + dz * dz;
      if (!l2) continue;
      const u = ((p[0] - a[0]) * dx + (p[2] - a[2]) * dz) / l2;
      if (u <= 0 || u >= 1) continue;
      if (Math.hypot(a[0] + dx * u - p[0], a[2] + dz * u - p[2]) < 0.03) return i;
    }
    return -1;
  }
  /** Raccorde une extrémité d'arête : point du contour confondu, sinon point ajouté sur le côté. */
  function anchorEnd(z: NavZone, p: P3) {
    const rings = [z.outline, ...(z.holes ?? [])];
    if (rings.some((r) => r.some((q) => sameP(q, p)))) return;
    for (const r of rings) {
      const i = sideIndex(r, p);
      if (i >= 0) {
        r.splice(i + 1, 0, [...p] as P3);
        return;
      }
    }
  }
  /** Nouvelle arête : rangée dans la zone qu'elle touche (ou qui contient son début). */
  function attachEdge(pts: P3[]) {
    const ends = [pts[0], pts.at(-1)!];
    const touches = (z: NavZone) => ends.some((p) => [z.outline, ...(z.holes ?? [])].some((r) => r.some((q) => sameP(q, p)) || sideIndex(r, p) >= 0));
    const insideXZ = (p: P3, poly: P3[]) => {
      let c = false;
      for (let k = 0, l = poly.length - 1; k < poly.length; l = k++) {
        const [xi, , zi] = poly[k];
        const [xj, , zj] = poly[l];
        if (zi > p[2] !== zj > p[2] && p[0] < ((xj - xi) * (p[2] - zi)) / (zj - zi) + xi) c = !c;
      }
      return c;
    };
    let z = zones.find(touches) ?? zones.find((q) => insideXZ(pts[0], q.outline)) ?? zones.find((q) => q.id === selected);
    if (!z) {
      window.alert('Tracez l’arête dans une zone de marche.');
      return;
    }
    for (const p of ends) anchorEnd(z, p);
    z.edges = [...(z.edges ?? []), pts.map((p) => [...p] as P3)];
    lastEdge = { zone: zones.indexOf(z), ring: -z.edges.length };
    emit();
  }
  /** Fusion au lâcher dans le même contour : le point glissé disparaît dans le point visé. */
  function mergeSameRing(at: Ring, i: number, target: number) {
    const ring = ringOf(zones, at);
    const wasPicked = picked.has(keyOf(at, i));
    picked.delete(keyOf(at, i));
    ring.splice(i, 1);
    shiftPicked(at, i + 1, -1);
    if (wasPicked) picked.add(keyOf(at, target > i ? target - 1 : target));
  }
  /** Retire les doublons consécutifs et les « aller-retour » (A → B → A) : côtés de largeur nulle. */
  function cleanRing(r: P3[]): P3[] {
    const same = (a: P3, b: P3) => Math.abs(a[0] - b[0]) < 0.02 && Math.abs(a[1] - b[1]) < 0.02 && Math.abs(a[2] - b[2]) < 0.02;
    const out = r.map((p) => [...p] as P3);
    let changed = true;
    while (changed && out.length >= 3) {
      changed = false;
      for (let i = 0; i < out.length && out.length >= 3; i++) {
        const n = out.length;
        if (same(out[i], out[(i + 1) % n])) {
          out.splice((i + 1) % n, 1);
          changed = true;
          break;
        }
        if (same(out[(i + n - 1) % n], out[(i + 1) % n])) {
          // Pointe d'un aller-retour : on retire la pointe et le retour.
          const a = i;
          const b = (i + 1) % n;
          out.splice(Math.max(a, b), 1);
          out.splice(Math.min(a, b), 1);
          changed = true;
          break;
        }
      }
    }
    return out;
  }
  function areaXZ(r: P3[]): number {
    let a = 0;
    for (let i = 0; i < r.length; i++) {
      const p = r[i];
      const q = r[(i + 1) % r.length];
      a += p[0] * q[2] - q[0] * p[2];
    }
    return Math.abs(a) / 2;
  }
  /**
   * Deux points non voisins d'un même contour soudés : le contour se coupe au point de soudure
   * (le tracé qui reliait les deux parties disparaît). Une partie entourée par la plus grande
   * devient un trou ; une partie extérieure devient une nouvelle zone ; un trou donne deux
   * trous. Les morceaux sans surface sont retirés.
   */
  function splitRing(at: Ring, i: number, t: number) {
    const z = zones[at.zone];
    const r = ringOf(zones, at);
    const a = Math.min(i, t);
    const b = Math.max(i, t);
    const parts = [r.slice(a, b), [...r.slice(b), ...r.slice(0, a)]]
      .map(cleanRing)
      .filter((p) => p.length >= 3 && areaXZ(p) > 0.05)
      .sort((p, q) => areaXZ(q) - areaXZ(p));
    picked.clear();
    if (at.ring > 0) {
      const holes = [...(z.holes ?? [])];
      holes.splice(at.ring - 1, 1, ...parts);
      z.holes = holes.length ? holes : undefined;
      if (!z.holes) delete z.holes;
      return;
    }
    if (!parts.length) return;
    const inside = (p: P3, poly: P3[]) => {
      let c = false;
      for (let k = 0, l = poly.length - 1; k < poly.length; l = k++) {
        const [xi, , zi] = poly[k];
        const [xj, , zj] = poly[l];
        if (zi > p[2] !== zj > p[2] && p[0] < ((xj - xi) * (p[2] - zi)) / (zj - zi) + xi) c = !c;
      }
      return c;
    };
    const [main, ...rest] = parts;
    // Une partie entourée par la forme principale (contour qui passait autour d'un bâtiment)
    // devient un trou : la forme reste creuse. Sinon, c'est une forme séparée.
    const weld = r[i];
    const probe = (o: P3[]) => {
      const q = o.find((p) => Math.hypot(p[0] - weld[0], p[2] - weld[2]) > 0.05) ?? o[0];
      return inside(q, main);
    };
    const newHoles = rest.filter(probe);
    const others = rest.filter((o) => !probe(o));
    const oldHoles = z.holes ?? [];
    z.outline = main;
    const keep = [...oldHoles.filter((h) => !others.some((o) => inside(h[0], o))), ...newHoles];
    // Arêtes : suivent la partie qui les contient.
    const edgeProbe = (e: P3[]): P3 => [(e[0][0] + e[1][0]) / 2, (e[0][1] + e[1][1]) / 2, (e[0][2] + e[1][2]) / 2];
    const movedEdges = (z.edges ?? []).filter((e) => others.some((o) => inside(edgeProbe(e), o)));
    if (movedEdges.length) {
      z.edges = (z.edges ?? []).filter((e) => !movedEdges.includes(e));
      if (!z.edges.length) delete z.edges;
    }
    z.holes = keep.length ? keep : undefined;
    if (!z.holes) delete z.holes;
    const taken = new Set(zones.map((q) => q.id));
    const prefix = z.id.replace(/-?\d+$/, '') || 'zone';
    const made = others.map((o, k) => {
      let n = 1;
      while (taken.has(`${prefix}-${n}`)) n++;
      const id = `${prefix}-${n}`;
      taken.add(id);
      const hs = oldHoles.filter((h) => inside(h[0], o));
      const es = movedEdges.filter((e) => inside(edgeProbe(e), o));
      const nz: NavZone = { ...z, id, outline: o, holes: hs.length ? hs : undefined, edges: es.length ? es : undefined };
      if (!nz.holes) delete nz.holes;
      if (!nz.edges) delete nz.edges;
      if (z.name) nz.name = `${z.name} (${k + 2})`;
      return nz;
    });
    zones.splice(at.zone + 1, 0, ...made);
  }
  /** Tout contour qui repasse par un même point (deux sommets non voisins soudés) est séparé. */
  function autoSplit() {
    const same = (a: P3, b: P3) => Math.abs(a[0] - b[0]) < 0.02 && Math.abs(a[1] - b[1]) < 0.02 && Math.abs(a[2] - b[2]) < 0.02;
    for (let guard = 0; guard < 50; guard++) {
      let hit: { at: Ring; i: number; j: number } | null = null;
      zones.forEach((z, zi) =>
        [z.outline, ...(z.holes ?? [])].forEach((r, ri) => {
          const n = r.length;
          for (let i = 0; i < n && !hit; i++)
            for (let j = i + 2; j < n && !hit; j++) {
              if (i === 0 && j === n - 1) continue;
              if (same(r[i], r[j])) hit = { at: { zone: zi, ring: ri }, i, j };
            }
        }),
      );
      if (!hit) return;
      const h = hit as { at: Ring; i: number; j: number };
      splitRing(h.at, h.i, h.j);
    }
  }
  /** Supprime les sommets sélectionnés ; un anneau de moins de 3 points disparaît (une zone sans contour aussi). */
  function removePicked() {
    if (!picked.size) return;
    const byRing = new Map<string, number[]>();
    for (const k of picked) {
      const { at, i } = parseKey(k);
      const rk = `${at.zone}:${at.ring}`;
      byRing.set(rk, [...(byRing.get(rk) ?? []), i]);
    }
    const deadZones = new Set<number>();
    const deadHoles = new Map<number, Set<number>>();
    const deadEdges = new Map<number, Set<number>>();
    for (const [rk, idx] of byRing) {
      const [zone, ring] = rk.split(':').map(Number);
      const r = ringAt({ zone, ring });
      if (!r) continue;
      const left = r.length - new Set(idx).size;
      if (ring < 0) {
        // Arête : retirée sous 2 points.
        if (left < 2) deadEdges.set(zone, new Set([...(deadEdges.get(zone) ?? []), -ring - 1]));
        else for (const i of [...new Set(idx)].sort((a, b) => b - a)) r.splice(i, 1);
        continue;
      }
      if (left < 3) {
        if (ring === 0) deadZones.add(zone);
        else deadHoles.set(zone, new Set([...(deadHoles.get(zone) ?? []), ring - 1]));
        continue;
      }
      for (const i of [...new Set(idx)].sort((a, b) => b - a)) r.splice(i, 1);
    }
    if (deadZones.size && !window.confirm(`${deadZones.size > 1 ? `${deadZones.size} formes n'auraient` : "Une forme n'aurait"} plus que 2 points : ${deadZones.size > 1 ? 'les' : 'la'} supprimer ?`)) {
      // Annulé : les autres suppressions sont gardées, les formes concernées restent.
      deadZones.clear();
    }
    zones = zones
      .map((z, zi) => (deadHoles.has(zi) ? { ...z, holes: z.holes?.filter((_, hi) => !deadHoles.get(zi)!.has(hi)) } : z))
      .map((z) => (z.holes && !z.holes.length ? { ...z, holes: undefined } : z))
      .map((z, zi) => (deadEdges.has(zi) ? { ...z, edges: z.edges?.filter((_, ei) => !deadEdges.get(zi)!.has(ei)) } : z))
      .map((z) => (z.edges && !z.edges.length ? { ...z, edges: undefined } : z))
      .filter((_, zi) => !deadZones.has(zi));
    picked.clear();
    emit();
  }

  /** Supprime les formes entières sélectionnées. */
  function removeZones() {
    if (!pickedZones.size) return;
    zones = zones.filter((z) => !pickedZones.has(z.id));
    pickedZones.clear();
    picked.clear();
    emit();
  }
  const removeSelection = () => (picked.size ? removePicked() : removeZones());

  // ---- Opérations entre formes (comme le Pathfinder d'Illustrator) --------------------
  type Op = 'union' | 'minus' | 'intersect';
  /**
   * Calcul à plat (X, Z) ; la hauteur des nouveaux points est reprise sur le côté d'origine le
   * plus proche (interpolée). « Soustraire l'avant » : la forme la plus ancienne (en haut de la
   * liste) reste, les autres en sont retirées.
   */
  function applyOp(op: Op) {
    const ids = targetIds();
    if (ids.length < 2) return;
    const idx = ids.map((id) => zones.findIndex((z) => z.id === id)).sort((a, b) => a - b);
    const src = idx.map((i) => zones[i]);
    const poly = (z: NavZone) => [z.outline, ...(z.holes ?? [])].map((r) => r.map((p) => [p[0], p[2]] as [number, number]));
    const polys = src.map(poly);
    const out =
      op === 'union'
        ? polygonClipping.union(polys[0], ...polys.slice(1))
        : op === 'intersect'
          ? polygonClipping.intersection(polys[0], ...polys.slice(1))
          : polygonClipping.difference(polys[0], ...polys.slice(1));
    // Hauteur : côté d'origine le plus proche à plat.
    const segs: [P3, P3][] = [];
    src.forEach((z) => [z.outline, ...(z.holes ?? [])].forEach((r) => r.forEach((p, i) => segs.push([p, r[(i + 1) % r.length]]))));
    const yAt = (x: number, z: number) => {
      let best = Infinity;
      let y = 0;
      for (const [a, b] of segs) {
        const dx = b[0] - a[0];
        const dz = b[2] - a[2];
        const l = dx * dx + dz * dz;
        const t = l ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[2]) * dz) / l)) : 0;
        const d = (a[0] + dx * t - x) ** 2 + (a[2] + dz * t - z) ** 2;
        if (d < best) (best = d), (y = a[1] + (b[1] - a[1]) * t);
      }
      return y;
    };
    const ringOut = (r: [number, number][]): P3[] => {
      const pts = r.slice(0, r.length > 1 && r[0][0] === r.at(-1)![0] && r[0][1] === r.at(-1)![1] ? -1 : undefined);
      return pts.map(([x, z]) => [r2(x), r2(yAt(x, z)), r2(z)] as P3);
    };
    const shapes = out
      .map((pg) => pg.map(ringOut).filter((r) => r.length >= 3))
      .filter((pg) => pg.length && pg[0].length >= 3);
    if (!shapes.length) {
      window.alert(op === 'intersect' ? 'Les formes ne se recouvrent pas : il ne resterait rien.' : 'Il ne resterait rien de la forme.');
      return;
    }
    const base = src[0];
    const removed = new Set(ids);
    const taken = new Set(zones.filter((z) => !removed.has(z.id)).map((z) => z.id));
    taken.add(base.id);
    const prefix = base.id.replace(/-?\d+$/, '') || 'zone';
    const made: NavZone[] = shapes.map(([outline, ...holes], k) => {
      let id = base.id;
      if (k) {
        let n = 1;
        while (taken.has(`${prefix}-${n}`)) n++;
        id = `${prefix}-${n}`;
        taken.add(id);
      }
      // Arêtes des formes d'origine : gardées sur la première forme obtenue.
      const edges = k ? [] : src.flatMap((q) => q.edges ?? []);
      const z: NavZone = { ...base, id, outline, holes: holes.length ? holes : undefined, edges: edges.length ? edges : undefined };
      if (k && base.name) z.name = `${base.name} (${k + 1})`;
      if (!z.holes) delete z.holes;
      if (!z.edges) delete z.edges;
      return z;
    });
    const at = idx[0];
    const rest = zones.filter((z) => !removed.has(z.id));
    const insertAt = zones.slice(0, at).filter((z) => !removed.has(z.id)).length;
    zones = [...rest.slice(0, insertAt), ...made, ...rest.slice(insertAt)];
    picked.clear();
    pickedZones.clear();
    made.forEach((z) => pickedZones.add(z.id));
    emit();
  }

  /** Forme sous le pointeur (contour projeté à l'écran, hors trous) ; la plus récente d'abord. */
  function zoneAt(e: PointerEvent | MouseEvent): NavZone | null {
    const inside = (r: P3[]) => {
      const sp = r.map(screenOf);
      if (sp.some((q) => !q.front)) return false;
      let c = false;
      for (let i = 0, j = sp.length - 1; i < sp.length; j = i++) {
        const a = sp[i];
        const b = sp[j];
        if (a.y > e.clientY !== b.y > e.clientY && e.clientX < ((b.x - a.x) * (e.clientY - a.y)) / (b.y - a.y) + a.x) c = !c;
      }
      return c;
    };
    for (let i = zones.length - 1; i >= 0; i--) {
      const z = zones[i];
      if (inside(z.outline) && !(z.holes ?? []).some(inside)) return z;
    }
    return null;
  }

  // ---- Infos et outils dans la vue ---------------------------------------------------
  const area = (r: P3[]) => {
    let a = 0;
    for (let i = 0; i < r.length; i++) {
      const p = r[i];
      const q = r[(i + 1) % r.length];
      a += p[0] * q[2] - q[0] * p[2];
    }
    return Math.abs(a) / 2;
  };
  const fmt = (v: number, d = 1) => v.toLocaleString('fr-FR', { maximumFractionDigits: d });
  const hud = (() => {
    const host = () => dom.parentElement;
    const box = document.createElement('div');
    box.style.cssText =
      'position:absolute;left:12px;top:50%;transform:translateY(-50%);z-index:30;pointer-events:none;font:12px/1.45 system-ui,sans-serif;color:#fff;background:rgba(20,22,28,.78);padding:8px 10px;border-radius:10px;min-width:150px;display:none';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:absolute;right:12px;top:50%;transform:translateY(-50%);z-index:30;display:none;flex-direction:column;gap:10px';
    const btn = (title: string, svg: string, onClick: () => void) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.title = title;
      b.setAttribute('aria-label', title);
      b.innerHTML = svg;
      b.style.cssText = 'width:44px;height:44px;border-radius:50%;border:0;display:grid;place-items:center;cursor:pointer;background:#16181d;color:#fff;box-shadow:0 2px 8px rgba(0,0,0,.35)';
      b.addEventListener('pointerdown', (e) => e.stopPropagation());
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        onClick();
      });
      bar.appendChild(b);
      return b;
    };
    const icon = (d: string) =>
      `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
    const rectBtn = btn(
      'Rectangle projeté : tirer un rectangle, il est posé sur la surface en suivant le relief',
      icon('<rect x="5" y="5" width="14" height="14" rx="1"/><circle cx="5" cy="5" r="1.6" fill="currentColor"/><circle cx="19" cy="5" r="1.6" fill="currentColor"/><circle cx="19" cy="19" r="1.6" fill="currentColor"/><circle cx="5" cy="19" r="1.6" fill="currentColor"/>'),
      () => {
        rectTool = !rectTool;
        if (rectTool) marqueeTool = false;
        update();
      },
    );
    const edgeBtn = btn(
      'Arête : tracer une ligne dans la zone (départ et arrivée sur le contour pour découper la pente)',
      icon('<path d="M4 18 10 8l5 6 5-9"/><circle cx="4" cy="18" r="1.8" fill="currentColor"/><circle cx="10" cy="8" r="1.8" fill="currentColor"/><circle cx="15" cy="14" r="1.8" fill="currentColor"/><circle cx="20" cy="5" r="1.8" fill="currentColor"/>'),
      () => (draft?.edge ? finishDraft(false) : startEdge()),
    );
    const selBtn = btn(
      'Sélection : tirer un rectangle pour sélectionner les points (Maj : ajouter)',
      icon('<path d="M5 3a2 2 0 0 0-2 2"/><path d="M19 3a2 2 0 0 1 2 2"/><path d="M21 19a2 2 0 0 1-2 2"/><path d="M5 21a2 2 0 0 1-2-2"/><path d="M9 3h1"/><path d="M9 21h1"/><path d="M14 3h1"/><path d="M14 21h1"/><path d="M3 9v1"/><path d="M21 9v1"/><path d="M3 14v1"/><path d="M21 14v1"/>'),
      () => {
        marqueeTool = !marqueeTool;
        if (marqueeTool) rectTool = false;
        update();
      },
    );
    const delBtn = btn(
      'Supprimer les points sélectionnés (Suppr)',
      icon('<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/><line x1="10" x2="10" y1="11" y2="17"/><line x1="14" x2="14" y1="11" y2="17"/>'),
      () => removeSelection(),
    );
    const undoBtn = btn('Annuler la dernière retouche (Ctrl+Z)', icon('<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>'), () => undo());
    // Opérations en haut de la vue (2 formes au moins).
    const ops = document.createElement('div');
    ops.style.cssText = 'position:absolute;left:50%;top:12px;transform:translateX(-50%);z-index:30;display:none;gap:8px;padding:6px;border-radius:999px;background:rgba(20,22,28,.78)';
    const opBtn = (title: string, svg: string, op: Op) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.title = title;
      b.setAttribute('aria-label', title);
      b.innerHTML = svg;
      b.style.cssText = 'width:38px;height:38px;border-radius:50%;border:0;display:grid;place-items:center;cursor:pointer;background:#16181d;color:#fff';
      b.addEventListener('pointerdown', (e) => e.stopPropagation());
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        applyOp(op);
      });
      ops.appendChild(b);
      return b;
    };
    const sq = (inner: string) => `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round">${inner}</svg>`;
    const opBtns = [
      opBtn('Unir : les formes sélectionnées n’en font plus qu’une', sq('<path d="M3 3h11v6h7v12H10v-6H3z" fill="currentColor" fill-opacity=".85"/>'), 'union'),
      opBtn('Soustraire l’avant : les formes plus récentes sont retirées de la plus ancienne', sq('<path d="M3 3h11v6h-4v6H3z" fill="currentColor" fill-opacity=".85"/><path d="M10 9h11v12H10z" stroke-dasharray="2 2"/>'), 'minus'),
      opBtn('Intersection : ne garder que la partie commune', sq('<path d="M3 3h11v12H3z" stroke-dasharray="2 2"/><path d="M10 9h11v12H10z" stroke-dasharray="2 2"/><path d="M10 9h4v6h-4z" fill="currentColor"/>'), 'intersect'),
    ];
    function mount() {
      const h = host();
      if (!h) return;
      if (getComputedStyle(h).position === 'static') h.style.position = 'relative';
      if (box.parentElement !== h) h.appendChild(box);
      if (bar.parentElement !== h) h.appendChild(bar);
      if (ops.parentElement !== h) h.appendChild(ops);
    }
    function update() {
      reportPick();
      const canRect = draft ? !draft.edge : !!onRect;
      const show = active && (zones.length > 0 || !!draft || !!onRect);
      if (show) mount();
      box.style.display = bar.style.display = show ? '' : 'none';
      if (show) bar.style.display = 'flex';
      if (!canRect) rectTool = false;
      rectBtn.style.display = canRect ? '' : 'none';
      rectBtn.style.background = rectTool ? '#20c997' : '#16181d';
      rectBtn.setAttribute('aria-pressed', String(rectTool));
      selBtn.style.display = zones.length ? '' : 'none';
      edgeBtn.style.display = edgesOn && onEdit && zones.length && (!draft || draft.edge) ? '' : 'none';
      edgeBtn.style.background = draft?.edge ? COLORS.edge : '#16181d';
      edgeBtn.style.color = draft?.edge ? '#16181d' : '#fff';
      edgeBtn.setAttribute('aria-pressed', String(!!draft?.edge));
      delBtn.style.display = zones.length ? '' : 'none';
      selBtn.style.background = marqueeTool ? '#ff8a00' : '#16181d';
      selBtn.setAttribute('aria-pressed', String(marqueeTool));
      undoBtn.disabled = !undoStack.length;
      undoBtn.style.opacity = undoStack.length ? '1' : '0.4';
      undoBtn.style.display = zones.length || undoStack.length ? '' : 'none';
      const any = picked.size + pickedZones.size;
      delBtn.disabled = !any;
      delBtn.style.opacity = any ? '1' : '0.4';
      delBtn.title = picked.size ? 'Supprimer les points sélectionnés (Suppr)' : 'Supprimer les formes sélectionnées (Suppr)';
      const nT = show ? targetIds().length : 0;
      ops.style.display = show && zones.length >= 2 && !draft ? 'flex' : 'none';
      if (ops.style.display !== 'none') {
        // Sous la bulle « Vue de contrôle » du back-office quand elle est affichée.
        const h = host();
        const badge = document.querySelector<HTMLElement>('.bo-observing-badge');
        const b = badge?.getBoundingClientRect();
        const hr = h?.getBoundingClientRect();
        ops.style.top = b && hr && b.height && b.bottom > hr.top && b.top < hr.top + hr.height / 2 ? `${Math.round(b.bottom - hr.top + 8)}px` : '12px';
      }
      opBtns.forEach((b) => {
        b.disabled = nT < 2;
        b.style.opacity = nT < 2 ? '0.4' : '1';
      });
      dom.style.cursor = rectBusy ? 'progress' : draft || pathTest || rectTool ? 'crosshair' : marqueeTool ? 'cell' : '';
      if (!show) return;
      // Forme décrite : celle du dernier point sélectionné, sinon la zone mise en évidence, sinon le tracé en cours.
      let z: NavZone | undefined;
      const last = [...picked].at(-1);
      if (last) z = zones[parseKey(last).at.zone];
      const lastZone = [...pickedZones].at(-1);
      if (lastZone) z ??= zones.find((x) => x.id === lastZone);
      z ??= zones.find((x) => x.id === selected);
      const lines: string[] = [`<b style="color:#ff8a00">Points sélectionnés : ${picked.size}</b>`];
      // Arête : celle du tracé en cours, du dernier point sélectionné, ou la dernière tracée.
      const lastAt = last ? parseKey(last).at : null;
      const edgePts = draft?.edge ? (draft.cursor ? [...draft.points, draft.cursor] : draft.points) : lastAt && lastAt.ring < 0 ? ringAt(lastAt) : !picked.size && !pickedZones.size && lastEdge ? ringAt(lastEdge) : undefined;
      if (edgePts && edgePts.length >= 2) {
        let len = 0;
        let flat = 0;
        for (let k = 1; k < edgePts.length; k++) {
          const a = edgePts[k - 1];
          const b = edgePts[k];
          len += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
          flat += Math.hypot(b[0] - a[0], b[2] - a[2]);
        }
        const rise = edgePts.at(-1)![1] - edgePts[0][1];
        lines.push(`<span style="color:${COLORS.edge}">Arête : ${fmt(len, 2)} m · ${edgePts.length} points</span>`);
        lines.push(`<span style="color:${COLORS.edge}">Dénivelé : ${rise >= 0 ? '+' : ''}${fmt(rise, 2)} m · pente ${flat > 0 ? fmt((Math.abs(rise) / flat) * 100) : '0'} %</span>`);
      } else if (draft?.edge) lines.push(`<span style="color:${COLORS.edge}">Arête : cliquez un point ou un côté du contour pour commencer</span>`);
      if (pickedZones.size) lines.push(`<b style="color:#ff8a00">Formes sélectionnées : ${pickedZones.size}</b>`);
      const ring = z?.outline ?? draft?.points;
      if (ring?.length) {
        const all = z ? [z.outline, ...(z.holes ?? [])] : [ring];
        lines.push(`<span style="color:#20c997">Points de la forme : ${all.reduce((n, r) => n + r.length, 0)}</span>`);
        if (ring.length >= 3) lines.push(`Surface : ${fmt(area(ring) - (z?.holes ?? []).reduce((s, h) => s + area(h), 0))} m²`);
        const xs = ring.map((p) => p[0]);
        const ys = ring.map((p) => p[1]);
        const zs = ring.map((p) => p[2]);
        const dx = Math.max(...xs) - Math.min(...xs);
        const dz = Math.max(...zs) - Math.min(...zs);
        const dy = Math.max(...ys) - Math.min(...ys);
        lines.push(`Dimensions : ${fmt(Math.max(dx, dz))} × ${fmt(Math.min(dx, dz))} × ${fmt(dy)} m`);
      } else lines.push('<span style="opacity:.7">Cliquez un point ou une forme pour la sélectionner</span>');
      if (zones.length >= 2 && nT < 2) lines.push('<span style="opacity:.7">Maj + clic : plusieurs formes</span>');
      box.innerHTML = lines.join('<br>');
    }
    return { update, remove: () => (box.remove(), bar.remove(), ops.remove()) };
  })();

  // ---- Tracé d'un contour ---------------------------------------------------------
  /** `open` : Entrée termine une ligne ouverte (2 points au moins) ; un clic sur le 1er point la ferme. */
  let draft: { points: P3[]; resolve: (r: P3[] | null, closed: boolean) => void; cursor: P3 | null; open?: boolean; edge?: boolean } | null = null;
  /** Tracé d'une arête : ligne ouverte, terminée en touchant un point ou un côté (ou Entrée). */
  function startEdge() {
    cancel();
    (document.activeElement as HTMLElement | null)?.blur?.();
    picked.clear();
    pickedZones.clear();
    draft = { points: [], cursor: null, open: true, edge: true, resolve: (pts) => pts && attachEdge(pts) };
    redraw();
  }
  function drawDraft() {
    clearGroup(draftGroup);
    hud.update();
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
    hud.update();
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
  /** `linked` : sommets fusionnés avec celui-ci (même position, autres contours) : ils bougent ensemble. */
  let drag: {
    at: Ring;
    i: number;
    insert: boolean;
    moved: boolean;
    shift: boolean;
    linked: { at: Ring; i: number }[];
    /** Sommet attrapé par l'aimant (fusion au lâcher) ; `side` : côté où ajouter un point. */
    target: { at: Ring; i: number; p: P3; side?: number } | null;
  } | null = null;
  /** Outil « sélection » : cliquer-glisser tire un rectangle qui sélectionne les sommets. */
  let marqueeTool = false;
  /** Rectangle projeté : remplit le tracé en cours, sinon crée une forme (voir `setRectHandler`). */
  let rectTool = false;
  let rectBusy = false;
  let rect: { x: number; y: number; el: HTMLDivElement } | null = null;
  let onRect: ((ring: P3[]) => void) | null = null;
  /**
   * Pose le rectangle d'écran sur la surface : son pourtour est visé point par point (48 visées
   * au plus, sur les maillages ; sur les splats là où il n'y en a pas), les visées dans le vide
   * sont ignorées, puis chaque côté est simplifié (écart de
   * 0,3 m) : le contour suit le relief sans points inutiles.
   */
  function projectRect(x0: number, y0: number, x1: number, y1: number): P3[] | null {
    const r = dom.getBoundingClientRect();
    const cam = ctx.camera();
    const corners: [number, number][] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    const per = Math.max(1, Math.min(12, Math.round((2 * (x1 - x0 + y1 - y0)) / 4 / 14)));
    const sides: P3[][] = [];
    for (let s = 0; s < 4; s++) {
      const [ax, ay] = corners[s];
      const [bx, by] = corners[(s + 1) % 4];
      const n = Math.max(1, Math.round(per * (Math.hypot(bx - ax, by - ay) / Math.max(1, (x1 - x0 + y1 - y0) / 2))));
      const side: P3[] = [];
      for (let k = 0; k < n; k++) {
        const x = ax + ((bx - ax) * k) / n;
        const y = ay + ((by - ay) * k) / n;
        const ndc = new Vector2(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1);
        // Maillages d'abord (rapide, et le contour reste au sol sous les arbres) ; les splats
        // seulement là où aucun maillage n'est touché (lecture du GPU, ≈ 60 ms par visée).
        const hit = ctx.pickSurface(cam, ndc, false) ?? ctx.pickSurface(cam, ndc);
        if (hit) side.push(round(hit));
      }
      sides.push(side);
    }
    const dist = (p: P3, a: P3, b: P3) => {
      const ab = new Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      const ap = new Vector3(p[0] - a[0], p[1] - a[1], p[2] - a[2]);
      const l = ab.lengthSq();
      if (!l) return ap.length();
      return ap.sub(ab.multiplyScalar(Math.max(0, Math.min(1, ap.dot(ab) / l)))).length();
    };
    const simplify = (pts: P3[]): P3[] => {
      if (pts.length < 3) return pts;
      let worst = 0;
      let at = -1;
      for (let i = 1; i < pts.length - 1; i++) {
        const d = dist(pts[i], pts[0], pts.at(-1)!);
        if (d > worst) (worst = d), (at = i);
      }
      if (worst <= 0.3) return [pts[0], pts.at(-1)!];
      return [...simplify(pts.slice(0, at + 1)).slice(0, -1), ...simplify(pts.slice(at))];
    };
    // Chaque côté va de son coin au coin suivant (inclus pour la simplification, puis retiré).
    const ring: P3[] = [];
    sides.forEach((side, i) => {
      const next = sides[(i + 1) % 4][0];
      const pts = next ? [...side, next] : side;
      ring.push(...simplify(pts).slice(0, next ? -1 : undefined));
    });
    const out = ring.filter((p, i) => i === 0 || Math.hypot(p[0] - ring[i - 1][0], p[2] - ring[i - 1][2]) > 0.05);
    return out.length >= 3 ? out : null;
  }
  let marquee: { x: number; y: number; add: boolean; el: HTMLDivElement } | null = null;
  let dragPending: PointerEvent | null = null;
  const onDown = (e: PointerEvent) => {
    if (!active || e.button !== 0) return;
    down = { x: e.clientX, y: e.clientY };
    if (rectTool && !pathTest && !rectBusy) {
      e.stopPropagation();
      e.stopImmediatePropagation();
      const el = document.createElement('div');
      el.style.cssText = 'position:fixed;z-index:50;pointer-events:none;border:2px dashed #20c997;background:rgba(32,201,151,.14)';
      document.body.appendChild(el);
      rect = { x: e.clientX, y: e.clientY, el };
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      return;
    }
    if (draft || pathTest) return;
    // Retouche : un sommet ou un milieu de côté sous le pointeur capte le geste.
    const v = vertexAt(e);
    if (v) {
      e.stopPropagation();
      e.stopImmediatePropagation();
      drag = { at: v.at, i: v.i, insert: false, moved: false, shift: e.shiftKey, linked: coincident(v.at, v.i), target: null };
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      return;
    }
    if (marqueeTool) {
      e.stopPropagation();
      e.stopImmediatePropagation();
      const el = document.createElement('div');
      el.style.cssText = 'position:fixed;z-index:50;pointer-events:none;border:1px dashed #ff8a00;background:rgba(255,138,0,.12)';
      document.body.appendChild(el);
      marquee = { x: e.clientX, y: e.clientY, add: e.shiftKey, el };
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      return;
    }
    const m = midAt(e);
    if (m) {
      e.stopPropagation();
      e.stopImmediatePropagation();
      const r = ringOf(zones, m.at);
      const a = r[m.i];
      const b = r[(m.i + 1) % r.length];
      r.splice(m.i + 1, 0, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]);
      drag = { at: m.at, i: m.i + 1, insert: true, moved: false, shift: false, linked: [], target: null };
      shiftPicked(m.at, m.i + 1, 1);
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      redraw();
    }
  };
  // Un seul pointage par image pendant le glissement (≈ 7 ms chacun).
  let raf = 0;
  const onMove = (e: PointerEvent) => {
    if (draft) onDraftMove(e);
    if (rect) {
      Object.assign(rect.el.style, { left: `${Math.min(rect.x, e.clientX)}px`, top: `${Math.min(rect.y, e.clientY)}px`, width: `${Math.abs(e.clientX - rect.x)}px`, height: `${Math.abs(e.clientY - rect.y)}px` });
      return;
    }
    if (marquee) {
      const x0 = Math.min(marquee.x, e.clientX);
      const y0 = Math.min(marquee.y, e.clientY);
      Object.assign(marquee.el.style, { left: `${x0}px`, top: `${y0}px`, width: `${Math.abs(e.clientX - marquee.x)}px`, height: `${Math.abs(e.clientY - marquee.y)}px` });
      return;
    }
    if (!drag) return;
    if (!drag.moved && down && Math.hypot(e.clientX - down.x, e.clientY - down.y) <= CLICK_PX) return;
    drag.moved = true;
    dragPending = e;
    if (!raf)
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (!drag || !dragPending) return;
        drag.target = snapTarget(dragPending, drag);
        snapHint = drag.target?.p ?? null;
        const p = drag.target ? ([...drag.target.p] as P3) : pick(dragPending);
        if (p) {
          ringOf(zones, drag.at)[drag.i] = p;
          for (const l of drag.linked) ringOf(zones, l.at)[l.i] = [...p] as P3;
          redraw();
        }
      });
  };
  const onUp = (e: PointerEvent) => {
    if (rect) {
      const m = rect;
      rect = null;
      (e.currentTarget as HTMLElement | null)?.releasePointerCapture?.(e.pointerId);
      down = null;
      const x0 = Math.min(m.x, e.clientX);
      const x1 = Math.max(m.x, e.clientX);
      const y0 = Math.min(m.y, e.clientY);
      const y1 = Math.max(m.y, e.clientY);
      if (x1 - x0 < 8 || y1 - y0 < 8) {
        m.el.remove();
        return;
      }
      rectBusy = true;
      hud.update();
      // Une image pour afficher l'attente avant les visées.
      requestAnimationFrame(() =>
        setTimeout(() => {
          let ring: P3[] | null = null;
          try {
            ring = projectRect(x0, y0, x1, y1);
          } finally {
            m.el.remove();
            rectBusy = false;
            rectTool = false;
          }
          if (ring) {
            if (draft) {
              draft.points = ring;
              finishDraft(true, true);
            } else onRect?.(ring);
          }
          hud.update();
        }, 0),
      );
      return;
    }
    if (marquee) {
      const m = marquee;
      marquee = null;
      m.el.remove();
      (e.currentTarget as HTMLElement | null)?.releasePointerCapture?.(e.pointerId);
      down = null;
      const x0 = Math.min(m.x, e.clientX);
      const x1 = Math.max(m.x, e.clientX);
      const y0 = Math.min(m.y, e.clientY);
      const y1 = Math.max(m.y, e.clientY);
      if (!m.add) picked.clear();
      zones.forEach((z, zi) =>
        [z.outline, ...(z.holes ?? [])].forEach((r, ri) =>
          r.forEach((p, i) => {
            const sp = screenOf(p);
            if (sp.front && sp.x >= x0 && sp.x <= x1 && sp.y >= y0 && sp.y <= y1) picked.add(keyOf({ zone: zi, ring: ri }, i));
          }),
        ),
      );
      redraw();
      return;
    }
    if (drag) {
      const d = drag;
      drag = null;
      (e.currentTarget as HTMLElement | null)?.releasePointerCapture?.(e.pointerId);
      down = null;
      snapHint = null;
      if (!d.moved && !d.insert) {
        // Clic sur un sommet : sélection (Maj : ajoute ou retire).
        const k = keyOf(d.at, d.i);
        if (d.shift) picked.has(k) ? picked.delete(k) : picked.add(k);
        else {
          picked.clear();
          pickedZones.clear();
          picked.add(k);
        }
        redraw();
        return;
      }
      const t = d.moved ? d.target : null;
      // Même contour : un voisin direct n'en fait plus qu'un ; sinon le contour se referme
      // en deux formes séparées au point de soudure.
      if (t && t.side !== undefined) {
        const r = ringOf(zones, t.at);
        r.splice(t.side + 1, 0, [...t.p] as P3);
        shiftPicked(t.at, t.side + 1, 1);
      } else if (t && t.at.ring >= 0 && t.at.zone === d.at.zone && t.at.ring === d.at.ring) {
        const n = ringOf(zones, d.at).length;
        if (t.i === (d.i + 1) % n || d.i === (t.i + 1) % n) mergeSameRing(d.at, d.i, t.i);

      }
      emit();
      return;
    }
    if (!active || e.button !== 0 || !down) return;
    const click = Math.hypot(e.clientX - down.x, e.clientY - down.y) <= CLICK_PX;
    down = null;
    if (!click) return;
    if (!draft && !pathTest) {
      // Clic dans une forme : sélection de la forme (Maj : ajoute ou retire) ; dans le vide : tout est vidé.
      const z = zoneAt(e);
      if (z) {
        if (e.shiftKey) pickedZones.has(z.id) ? pickedZones.delete(z.id) : pickedZones.add(z.id);
        else {
          picked.clear();
          pickedZones.clear();
          pickedZones.add(z.id);
        }
        redraw();
        return;
      }
      if ((picked.size || pickedZones.size) && !e.shiftKey) {
        picked.clear();
        pickedZones.clear();
        redraw();
        return;
      }
    }
    if (draft) {
      if (!draft.edge && draft.points.length >= 3 && near(draft.points[0], e)) return finishDraft(true, true);
      // Aimantation : un sommet existant est repris tel quel (raccord entre zones) ; une arête
      // s'accroche aussi sur un côté.
      const v = vertexAt(e)?.p;
      const sd = draft.edge && !v ? sideAt(e)?.p : undefined;
      const p = v ?? sd ?? draft.points.find((q) => near(q, e)) ?? pick(e);
      if (p) {
        draft.points.push([...p] as P3);
        draft.cursor = null;
        // Arête : touchée sur un point ou un côté après le départ, elle est terminée.
        if (draft.edge && draft.points.length >= 2 && (v || sd)) return finishDraft(true);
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
    } else if (!pathTest && (e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && undoStack.length) {
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      undo();
    } else if (!pathTest && (picked.size || pickedZones.size) && (e.key === 'Delete' || e.key === 'Backspace')) {
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      e.preventDefault();
      e.stopPropagation();
      removeSelection();
    } else if (!pathTest && (picked.size || pickedZones.size) && e.key === 'Escape') {
      picked.clear();
      pickedZones.clear();
      redraw();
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
  // Carte ouverte : ses gestes passent d'abord par l'outil (phase de capture), qui garde
  // ceux qu'il prend (sommet, rectangle…) ; les autres déplacent ou tournent la carte.
  let extra: HTMLElement | null = null;
  const attachExtra = () => {
    const el = ctx.extraDom?.() ?? null;
    if (el === extra) return;
    detachExtra();
    extra = el;
    if (!el) return;
    el.addEventListener('pointerdown', onDown, { capture: true });
    el.addEventListener('pointermove', onMove, { capture: true });
    el.addEventListener('pointerup', onUp, { capture: true });
  };
  const detachExtra = () => {
    if (!extra) return;
    extra.removeEventListener('pointerdown', onDown, { capture: true });
    extra.removeEventListener('pointermove', onMove, { capture: true });
    extra.removeEventListener('pointerup', onUp, { capture: true });
    extra = null;
  };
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
    /** Repères dessinés dans la scène (zones, tracé en cours, chemin). */
    get helpers() {
      return group;
    },
    /** La carte s'ouvre ou se ferme : ses gestes passent (ou non) par l'outil. */
    syncSurface() {
      if (active) attachExtra();
    },
    /** Affiche les zones et active les gestes de dessin ; `edit` reçoit chaque retouche. */
    setActive(on: boolean, edit?: (def: NavigationDef | undefined) => void) {
      active = on;
      if (on) attachExtra();
      else detachExtra();
      group.visible = on;
      onEdit = on ? (edit ?? null) : null;
      if (!on) {
        cancel();
        showPath(null);
        picked.clear();
        pickedZones.clear();
        undoStack.length = 0;
        marqueeTool = false;
        rectTool = false;
        // Réglages propres à l'outil qui ferme (calques) : l'outil suivant repart des défauts.
        zoneColors = null;
        onPick = null;
      }
      hud.update();
    },
    /** Zones affichées (copie de travail). */
    setZones(def: NavigationDef | undefined) {
      const next = structuredClone(def?.zones ?? []);
      // Sélection gardée si la forme des anneaux ne change pas (retour d'une retouche).
      const same =
        next.length === zones.length &&
        next.every((z, i) => z.outline.length === zones[i].outline.length && (z.holes?.length ?? 0) === (zones[i].holes?.length ?? 0) && (z.edges?.length ?? 0) === (zones[i].edges?.length ?? 0));
      if (!same) picked.clear();
      // Changement venu du panneau (zone tracée, supprimée…) : annulable aussi ; l'écho d'une retouche ne compte pas.
      // Signature à 5 cm près : les allers-retours de coordonnées (géoréférencement) ne comptent pas.
      const sig = (list: NavZone[]) => JSON.stringify(list.map((z) => [z.id, linesOf(z).map((l) => l.pts.map((q) => q.map((v) => Math.round(v * 20))))]));
      if (active && sig(next) !== sig(saved)) pushUndo(saved);
      saved = structuredClone(next);
      zones = next;
      for (const id of [...pickedZones]) if (!zones.some((z) => z.id === id)) pickedZones.delete(id);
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
        hud.update();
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
        hud.update();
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
    /**
     * Ce que devient un rectangle projeté quand aucun tracé n'est en cours (nouvelle zone,
     * nouvelle découpe…) ; null : l'outil n'est proposé que pendant un tracé.
     */
    setRectHandler(fn: ((ring: P3[]) => void) | null) {
      onRect = fn;
      hud.update();
    },
    /** Couleur de chaque forme (calques vectoriels) ; null : couleurs des zones de marche. */
    setColors(map: Record<string, string> | null) {
      zoneColors = map;
      redraw();
    },
    /** Forme désignée par la sélection (clic sur un point : toute sa forme). */
    setPickHandler(fn: ((id: string | null) => void) | null) {
      onPick = fn;
      pickedSent = undefined;
      reportPick();
    },
    /** Outil « Arête » proposé dans la barre (zones de marche). */
    setEdgeTool(on: boolean) {
      edgesOn = on;
      if (!on && draft?.edge) finishDraft(false);
      hud.update();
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
      detachExtra();
      window.removeEventListener('keydown', onKey, { capture: true });
      clearGroup(zonesGroup);
      clearGroup(draftGroup);
      clearGroup(pathGroup);
      hud.remove();
      scene.remove(group);
      Object.values(mat).forEach((m) => m.dispose());
      dot.dispose();
    },
  };
}
export type NavEditor = ReturnType<typeof createNavEditor>;
