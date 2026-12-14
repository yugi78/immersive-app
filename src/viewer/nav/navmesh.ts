import { ShapeUtils, Vector2 } from 'three';
import type { NavigationDef } from '../config/scene-model';

/**
 * MAILLAGE DE MARCHE construit à partir des zones dessinées (scene.json → navigation) :
 * chaque zone (contour + trous) est triangulée vue de dessus, la hauteur de chaque sommet
 * est celle du point pointé. Les zones se raccordent par leurs sommets communs.
 *
 * Chemin : A* de triangle en triangle, puis « entonnoir » (le plus court chemin qui reste
 * dans le maillage), puis un point à chaque arête traversée pour suivre le relief.
 */
export type P3 = [number, number, number];
interface Tri {
  v: [number, number, number];
  /** Voisin par arête (v0-v1, v1-v2, v2-v0), -1 : bord. */
  n: [number, number, number];
  cx: number;
  cz: number;
}

const KEY = (x: number, z: number) => `${Math.round(x * 100)}|${Math.round(z * 100)}`;
/** Produit vectoriel vu de dessus : > 0 si c est à gauche de a → b (x vers la droite, z vers le bas de l'écran inversé). */
const cross = (ax: number, az: number, bx: number, bz: number, cx: number, cz: number) => (bx - ax) * (cz - az) - (bz - az) * (cx - ax);

/** Aire signée vue de dessus (x, z). */
function signedArea(r: P3[]) {
  let a = 0;
  for (let i = 0; i < r.length; i++) {
    const p = r[i];
    const q = r[(i + 1) % r.length];
    a += p[0] * q[2] - q[0] * p[2];
  }
  return a / 2;
}
function insidePoly(x: number, z: number, poly: P3[]) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, , zi] = poly[i];
    const [xj, , zj] = poly[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) c = !c;
  }
  return c;
}
/** Un point bien à l'intérieur d'un contour (centre d'un de ses triangles). */
function innerPoint(r: P3[]): [number, number] | null {
  try {
    const f = ShapeUtils.triangulateShape(r.map((p) => new Vector2(p[0], p[2])), []);
    if (!f.length) return null;
    let best = f[0];
    let bestA = 0;
    for (const t of f) {
      const [a, b, c] = t.map((k) => r[k]);
      const ar = Math.abs(cross(a[0], a[2], b[0], b[2], c[0], c[2]));
      if (ar > bestA) (bestA = ar), (best = t);
    }
    const [a, b, c] = best.map((k) => r[k]);
    return [(a[0] + b[0] + c[0]) / 3, (a[2] + b[2] + c[2]) / 3];
  } catch {
    return null;
  }
}
/**
 * Faces d'une zone découpée par ses arêtes : graphe plan (contour, trous, arêtes ; sommets
 * confondus au centimètre), arêtes pendantes retirées, puis tour de chaque face (face à
 * gauche). Une face gardée est dans la zone (hors trous) ; un contour sans arête qui le relie
 * (trou isolé) devient le trou de la face qui l'entoure. Renvoie [contour, ...trous] par face.
 */
function splitFaces(rings: P3[][], edges: P3[][]): P3[][][] {
  const pos = new Map<string, P3>();
  const adj = new Map<string, Set<string>>();
  const key = (p: P3) => {
    const k = KEY(p[0], p[2]);
    if (!pos.has(k)) pos.set(k, p);
    return k;
  };
  const link = (a: P3, b: P3) => {
    const ka = key(a);
    const kb = key(b);
    if (ka === kb) return;
    if (!adj.has(ka)) adj.set(ka, new Set());
    if (!adj.has(kb)) adj.set(kb, new Set());
    adj.get(ka)!.add(kb);
    adj.get(kb)!.add(ka);
  };
  for (const r of rings) r.forEach((p, i) => link(p, r[(i + 1) % r.length]));
  for (const e of edges) for (let i = 0; i + 1 < e.length; i++) link(e[i], e[i + 1]);
  // Arêtes pendantes (une extrémité libre) : sans effet sur les faces.
  const leaves = [...adj.keys()].filter((k) => adj.get(k)!.size < 2);
  while (leaves.length) {
    const k = leaves.pop()!;
    const ns = adj.get(k);
    if (!ns) continue;
    for (const n of ns) {
      const m = adj.get(n)!;
      m.delete(k);
      if (m.size < 2) leaves.push(n);
    }
    adj.delete(k);
  }
  // Voisins triés par angle (sens trigonométrique, vue de dessus).
  const order = new Map<string, string[]>();
  for (const [k, ns] of adj) {
    const p = pos.get(k)!;
    order.set(k, [...ns].sort((a, b) => Math.atan2(pos.get(a)![2] - p[2], pos.get(a)![0] - p[0]) - Math.atan2(pos.get(b)![2] - p[2], pos.get(b)![0] - p[0])));
  }
  const used = new Set<string>();
  const cycles: P3[][] = [];
  for (const [u, ns] of order)
    for (const v of ns) {
      if (used.has(`${u}>${v}`)) continue;
      const cyc: P3[] = [];
      let a = u;
      let b = v;
      for (let guard = 0; guard < 100000 && !used.has(`${a}>${b}`); guard++) {
        used.add(`${a}>${b}`);
        cyc.push(pos.get(a)!);
        const around = order.get(b)!;
        const idx = around.indexOf(a);
        const c = around[(idx - 1 + around.length) % around.length];
        a = b;
        b = c;
      }
      if (cyc.length >= 3) cycles.push(cyc);
    }
  const [outline, ...holes] = rings;
  const inZone = (x: number, z: number) => insidePoly(x, z, outline) && !holes.some((h) => insidePoly(x, z, h));
  const faces: P3[][] = [];
  const bounds: P3[][] = [];
  for (const c of cycles) {
    if (signedArea(c) > 0) {
      const ip = innerPoint(c);
      if (ip && inZone(ip[0], ip[1])) faces.push(c);
    } else bounds.push(c);
  }
  // Trous isolés : contour extérieur d'un bloc posé dans une face.
  const out = faces.map((f) => [f]);
  const onFace = new Set(faces.flatMap((f) => f.map((q) => KEY(q[0], q[2]))));
  for (const b of bounds) {
    // Contour d'un bloc relié à une face (contour de la zone, trou raccordé) : déjà pris en compte.
    if (b.some((q) => onFace.has(KEY(q[0], q[2])))) continue;
    const p = b[0];
    let best = -1;
    let bestA = Infinity;
    faces.forEach((f, i) => {
      if (insidePoly(p[0], p[2], f)) {
        const a = Math.abs(signedArea(f));
        if (a < bestA) (bestA = a), (best = i);
      }
    });
    if (best >= 0) out[best].push(b);
  }
  return out;
}

export function buildNavMesh(def: NavigationDef | undefined) {
  const verts: P3[] = [];
  const index = new Map<string, number>();
  const vertex = (p: P3) => {
    const k = KEY(p[0], p[2]);
    let i = index.get(k);
    if (i === undefined) {
      i = verts.length;
      verts.push([p[0], p[1], p[2]]);
      index.set(k, i);
    }
    return i;
  };
  const tris: Tri[] = [];
  for (const zone of def?.zones ?? []) {
    const rings = [zone.outline, ...(zone.holes ?? [])].map((r) => (r.length > 3 && KEY(r[0][0], r[0][2]) === KEY(r.at(-1)![0], r.at(-1)![2]) ? r.slice(0, -1) : r));
    const flat = rings.flat();
    const ids = flat.map(vertex);
    // Avec des arêtes : chaque face (découpée par les arêtes) est triangulée à part ; sans
    // arête, la zone entière comme avant.
    const pieces: { rings: P3[][]; ids: number[] }[] = zone.edges?.length ? splitFaces(rings, zone.edges).map((rs) => ({ rings: rs, ids: rs.flat().map(vertex) })) : [{ rings, ids }];
    for (const piece of pieces) {
    const v2 = piece.rings.map((r) => r.map((p) => new Vector2(p[0], p[2])));
    let faces: number[][] = [];
    try {
      faces = ShapeUtils.triangulateShape(v2[0], v2.slice(1));
    } catch {
      faces = [];
    }
    for (const f of faces) {
      let [a, b, c] = f.map((k) => piece.ids[k]);
      if (a === b || b === c || c === a) continue;
      // Sens commun (anti-horaire vu de dessus) pour tous les triangles.
      if (cross(verts[a][0], verts[a][2], verts[b][0], verts[b][2], verts[c][0], verts[c][2]) < 0) [b, c] = [c, b];
      tris.push({ v: [a, b, c], n: [-1, -1, -1], cx: (verts[a][0] + verts[b][0] + verts[c][0]) / 3, cz: (verts[a][2] + verts[b][2] + verts[c][2]) / 3 });
    }
    }
  }
  // Voisins par arête partagée (dans une zone et entre zones).
  const edges = new Map<string, [number, number]>();
  tris.forEach((t, ti) => {
    for (let e = 0; e < 3; e++) {
      const a = t.v[e];
      const b = t.v[(e + 1) % 3];
      const k = a < b ? `${a}-${b}` : `${b}-${a}`;
      const other = edges.get(k);
      if (other) {
        const [oi, oe] = other;
        t.n[e] = oi;
        tris[oi].n[oe] = ti;
      } else edges.set(k, [ti, e]);
    }
  });

  /** Triangle contenant (x, z), ou -1. */
  function locate(x: number, z: number) {
    for (let i = 0; i < tris.length; i++) {
      const [a, b, c] = tris[i].v.map((k) => verts[k]);
      const eps = -1e-6;
      if (cross(a[0], a[2], b[0], b[2], x, z) >= eps && cross(b[0], b[2], c[0], c[2], x, z) >= eps && cross(c[0], c[2], a[0], a[2], x, z) >= eps) return i;
    }
    return -1;
  }
  /** Hauteur du maillage en (x, z) dans le triangle `t` (interpolation). */
  function heightIn(t: number, x: number, z: number) {
    const [a, b, c] = tris[t].v.map((k) => verts[k]);
    const d = cross(a[0], a[2], b[0], b[2], c[0], c[2]);
    if (Math.abs(d) < 1e-12) return a[1];
    const wa = cross(b[0], b[2], c[0], c[2], x, z) / d;
    const wb = cross(c[0], c[2], a[0], a[2], x, z) / d;
    return wa * a[1] + wb * b[1] + (1 - wa - wb) * c[1];
  }
  /** Point du maillage le plus proche de (x, z) (vue de dessus) et son triangle. */
  function closest(x: number, z: number): { t: number; p: P3 } | null {
    const t = locate(x, z);
    if (t >= 0) return { t, p: [x, heightIn(t, x, z), z] };
    let best: { t: number; p: P3; d: number } | null = null;
    tris.forEach((tri, ti) => {
      for (let e = 0; e < 3; e++) {
        if (tri.n[e] >= 0) continue;
        const a = verts[tri.v[e]];
        const b = verts[tri.v[(e + 1) % 3]];
        const dx = b[0] - a[0];
        const dz = b[2] - a[2];
        const len = dx * dx + dz * dz;
        const u = len > 0 ? Math.min(1, Math.max(0, ((x - a[0]) * dx + (z - a[2]) * dz) / len)) : 0;
        const px = a[0] + dx * u;
        const pz = a[2] + dz * u;
        const d = (px - x) ** 2 + (pz - z) ** 2;
        if (!best || d < best.d) best = { t: ti, p: [px, a[1] + (b[1] - a[1]) * u, pz], d };
      }
    });
    return best ? { t: (best as { t: number }).t, p: (best as { p: P3 }).p } : null;
  }

  /** Chemin de `from` à `to` (points de la scène) ; les extrémités sont ramenées sur le maillage. */
  function findPath(from: P3, to: P3): P3[] | null {
    const s = closest(from[0], from[2]);
    const g = closest(to[0], to[2]);
    if (!s || !g) return null;
    // A* sur les triangles (coût : distance entre centres).
    const dist = (i: number, j: number) => Math.hypot(tris[i].cx - tris[j].cx, tris[i].cz - tris[j].cz);
    const cost = new Map<number, number>([[s.t, 0]]);
    const prev = new Map<number, number>();
    const open: { t: number; f: number }[] = [{ t: s.t, f: dist(s.t, g.t) }];
    const closed = new Set<number>();
    let found = s.t === g.t;
    while (open.length && !found) {
      let bi = 0;
      for (let i = 1; i < open.length; i++) if (open[i].f < open[bi].f) bi = i;
      const { t } = open.splice(bi, 1)[0];
      if (closed.has(t)) continue;
      closed.add(t);
      if (t === g.t) {
        found = true;
        break;
      }
      for (const nb of tris[t].n) {
        if (nb < 0 || closed.has(nb)) continue;
        const c = cost.get(t)! + dist(t, nb);
        if (c < (cost.get(nb) ?? Infinity)) {
          cost.set(nb, c);
          prev.set(nb, t);
          open.push({ t: nb, f: c + dist(nb, g.t) });
        }
      }
    }
    if (!found) return null;
    const chain = [g.t];
    while (chain[0] !== s.t) chain.unshift(prev.get(chain[0])!);

    // Portes (arêtes partagées), côté gauche / droit dans le sens de la marche.
    const portals: { l: P3; r: P3 }[] = [{ l: s.p, r: s.p }];
    for (let i = 0; i < chain.length - 1; i++) {
      const t = tris[chain[i]];
      const e = t.n.indexOf(chain[i + 1]);
      // Triangles anti-horaires : en sortant par l'arête v[e] → v[e+1], v[e] est à droite.
      portals.push({ r: verts[t.v[e]], l: verts[t.v[(e + 1) % 3]] });
    }
    portals.push({ l: g.p, r: g.p });

    // Entonnoir (« simple stupid funnel »), vu de dessus.
    const pts: P3[] = [s.p];
    let apex = s.p;
    let left = portals[0].l;
    let right = portals[0].r;
    let ai = 0;
    let li = 0;
    let ri = 0;
    const same = (a: P3, b: P3) => Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[2] - b[2]) < 1e-6;
    for (let i = 1; i < portals.length; i++) {
      const { l, r } = portals[i];
      // Côté droit : se resserre si le nouveau point est à gauche du bord droit actuel.
      if (cross(apex[0], apex[2], right[0], right[2], r[0], r[2]) >= 0) {
        if (same(apex, right) || cross(apex[0], apex[2], left[0], left[2], r[0], r[2]) < 0) {
          right = r;
          ri = i;
        } else {
          // Le bord droit passe la gauche : le coin gauche devient un point du chemin.
          pts.push(left);
          apex = left;
          ai = li;
          left = right = apex;
          li = ri = ai;
          i = ai;
          continue;
        }
      }
      if (cross(apex[0], apex[2], left[0], left[2], l[0], l[2]) <= 0) {
        if (same(apex, left) || cross(apex[0], apex[2], right[0], right[2], l[0], l[2]) > 0) {
          left = l;
          li = i;
        } else {
          pts.push(right);
          apex = right;
          ai = ri;
          left = right = apex;
          li = ri = ai;
          i = ai;
          continue;
        }
      }
    }
    if (!same(pts.at(-1)!, g.p)) pts.push(g.p);

    // Relief : point d'entrée de chaque arête traversée par un segment, hauteur de l'arête.
    const out: P3[] = [pts[0]];
    let k = 1;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1];
      const b = pts[i];
      for (; k < portals.length - 1; k++) {
        const { l, r } = portals[k];
        const d1 = cross(a[0], a[2], b[0], b[2], r[0], r[2]);
        const d2 = cross(a[0], a[2], b[0], b[2], l[0], l[2]);
        if (d1 === d2) break;
        const u = d1 / (d1 - d2);
        if (u < -1e-6 || u > 1 + 1e-6) break;
        const p: P3 = [r[0] + (l[0] - r[0]) * u, r[1] + (l[1] - r[1]) * u, r[2] + (l[2] - r[2]) * u];
        // Arrivé au coin (point suivant du chemin) : la suite part du segment suivant.
        if (same(p, b)) {
          k++;
          break;
        }
        // Point au-delà de b (sur le segment suivant) : on passe au segment suivant.
        const along = (p[0] - a[0]) * (b[0] - a[0]) + (p[2] - a[2]) * (b[2] - a[2]);
        const len = (b[0] - a[0]) ** 2 + (b[2] - a[2]) ** 2;
        if (along > len) break;
        out.push(p);
      }
      out.push(b);
    }
    return out.filter((p, i) => i === 0 || !same(p, out[i - 1]));
  }

  return {
    triangles: tris.length,
    /** Sommets et triangles (affichage dans le back-office). */
    geometry: () => ({ verts, tris: tris.map((t) => t.v) }),
    locate,
    closest,
    findPath,
  };
}
export type NavMesh = ReturnType<typeof buildNavMesh>;
