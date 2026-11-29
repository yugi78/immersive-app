/**
 * Tuilage du scan — 3. RANGEMENT des îlots d'une tuile, sans perte (1 px source = 1 px tuile).
 *
 * - Les morceaux d'une tuile = composantes connexes (arêtes UV partagées) de ses triangles.
 * - Chaque morceau est rasterisé sur une grille de `cell` px, gonflé de la MARGE (une seule
 *   valeur, en px) : deux morceaux rangés restent séparés d'au moins `marge` px.
 * - Placement « en bas à gauche » avec 4 orientations (quarts de tour, copie de pixels exacte),
 *   plusieurs ordres de tri, et la plus petite texture (côtés puissance de 2) qui contient tout.
 */
import type { Source } from './source.ts';

export interface PackOptions {
  /** Marge entre îlots (px). */
  margin: number;
  /** Pas de la grille de rangement (px). 1 = exact mais lent ; 2 est un bon compromis. */
  cell: number;
  /** Côté maximal de la texture (px). */
  maxSize: number;
  /** Pas des dimensions de texture (px) : 0 = puissances de 2, sinon multiples (ex. 256). */
  step?: number;
  /** Largeurs à essayer (px) ; par défaut toutes celles permises par le pas. */
  widths?: number[];
  /** Ordres de tri essayés (1 à 3). */
  orders?: number;
  /** Côté minimal (px). */
  minSize?: number;
  /** Rotations par quart de tour autorisées. */
  rotate: boolean;
}

export interface Placement {
  /** Triangles du morceau. */
  tris: number[];
  /** Primitive (atlas) source. */
  prim: number;
  /** Origine du morceau dans l'atlas source (px, multiple de `cell`). */
  ox: number;
  oy: number;
  /** Taille du morceau non tourné (px). */
  w: number;
  h: number;
  /** Rotation (quarts de tour) et position dans la tuile (px). */
  rot: 0 | 1 | 2 | 3;
  x: number;
  y: number;
}

export interface PackResult {
  width: number;
  height: number;
  placements: Placement[];
  /** Part de la texture couverte par des triangles (0..1). */
  fill: number;
  /** Surface des îlots gonflés de la marge (px²). */
  maskArea: number;
  /** Surface utile (px²). */
  texels: number;
}

interface Mask {
  w: number;
  h: number;
  /** Pour chaque ligne : suites de cellules pleines [début, longueur, début, longueur…]. */
  rows: Int32Array[];
  /** Ligne contenant la plus longue suite, et sa longueur (tri rapide des lignes). */
  kr: number;
  kl: number;
}

interface Piece {
  tris: number[];
  prim: number;
  ox: number;
  oy: number;
  /** Taille en cellules, non tourné. */
  cw: number;
  ch: number;
  masks: Mask[];
  cells: number;
}

/** Composantes connexes (arêtes UV partagées) des triangles d'une tuile. */
function pieces(s: Source, tris: Uint32Array): number[][] {
  const inTile = new Set<number>(tris);
  const seen = new Set<number>();
  const out: number[][] = [];
  for (const t0 of tris) {
    if (seen.has(t0)) continue;
    const comp: number[] = [];
    const stack = [t0];
    seen.add(t0);
    while (stack.length) {
      const t = stack.pop()!;
      comp.push(t);
      for (let e = 0; e < 3; e++) {
        const o = s.adj[t * 3 + e];
        if (o >= 0 && inTile.has(o) && !seen.has(o)) {
          seen.add(o);
          stack.push(o);
        }
      }
    }
    out.push(comp);
  }
  return out;
}

/** Distance² d'un point au triangle (2D). */
function distTri2(px: number, py: number, a: Float64Array, o: number): number {
  const ax = a[o], ay = a[o + 1], bx = a[o + 2], by = a[o + 3], cx = a[o + 4], cy = a[o + 5];
  const s1 = (bx - ax) * (py - ay) - (by - ay) * (px - ax);
  const s2 = (cx - bx) * (py - by) - (cy - by) * (px - bx);
  const s3 = (ax - cx) * (py - cy) - (ay - cy) * (px - cx);
  if ((s1 >= 0 && s2 >= 0 && s3 >= 0) || (s1 <= 0 && s2 <= 0 && s3 <= 0)) return 0;
  const seg = (x0: number, y0: number, x1: number, y1: number) => {
    const dx = x1 - x0, dy = y1 - y0;
    const l = dx * dx + dy * dy;
    let k = l > 0 ? ((px - x0) * dx + (py - y0) * dy) / l : 0;
    k = k < 0 ? 0 : k > 1 ? 1 : k;
    const ex = x0 + k * dx - px, ey = y0 + k * dy - py;
    return ex * ex + ey * ey;
  };
  return Math.min(seg(ax, ay, bx, by), seg(bx, by, cx, cy), seg(cx, cy, ax, ay));
}

function toMask(grid: Uint8Array, w: number, h: number): Mask {
  const rows: Int32Array[] = [];
  for (let y = 0; y < h; y++) {
    const runs: number[] = [];
    let x = 0;
    while (x < w) {
      if (!grid[y * w + x]) { x++; continue; }
      const a = x;
      while (x < w && grid[y * w + x]) x++;
      runs.push(a, x - a);
    }
    rows.push(Int32Array.from(runs));
  }
  let kr = 0;
  let kl = 0;
  rows.forEach((r, y) => {
    for (let i = 1; i < r.length; i += 2) if (r[i] > kl) [kl, kr] = [r[i], y];
  });
  return { w, h, rows, kr, kl };
}

/** Rotation d'un quart de tour (sens horaire, repère image) d'une grille w×h → h×w. */
function rot90(g: Uint8Array, w: number, h: number): Uint8Array {
  const r = new Uint8Array(w * h);
  // (x, y) → (h-1-y, x)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) r[x * h + (h - 1 - y)] = g[y * w + x];
  return r;
}

function buildPiece(s: Source, tris: number[], o: PackOptions): Piece {
  const c = o.cell;
  const m = o.margin;
  let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
  for (const t of tris) {
    for (let j = 0; j < 3; j++) {
      const u = s.uvpx[t * 6 + j * 2], v = s.uvpx[t * 6 + j * 2 + 1];
      if (u < minx) minx = u;
      if (u > maxx) maxx = u;
      if (v < miny) miny = v;
      if (v > maxy) maxy = v;
    }
  }
  // Pixels touchés (bords inclus) + la moitié de la marge de chaque côté : deux morceaux
  // voisins sont donc séparés par `marge` px. Origine alignée sur la grille.
  const half = m / 2;
  const ox = Math.floor((Math.floor(minx) - half) / c) * c;
  const oy = Math.floor((Math.floor(miny) - half) / c) * c;
  const cw = Math.ceil((Math.ceil(maxx) + half - ox) / c);
  const ch = Math.ceil((Math.ceil(maxy) + half - oy) / c);
  const g = new Uint8Array(cw * ch);
  // Une cellule est pleine si son carré approche un triangle à moins de (marge/2 + ½ px).
  const reach = half + 0.5 + (c * Math.SQRT2) / 2;
  const r2 = reach * reach;
  for (const t of tris) {
    const off = t * 6;
    let a = Infinity, b = Infinity, A = -Infinity, B = -Infinity;
    for (let j = 0; j < 3; j++) {
      a = Math.min(a, s.uvpx[off + j * 2]);
      A = Math.max(A, s.uvpx[off + j * 2]);
      b = Math.min(b, s.uvpx[off + j * 2 + 1]);
      B = Math.max(B, s.uvpx[off + j * 2 + 1]);
    }
    const x0 = Math.max(0, Math.floor((a - reach - ox) / c));
    const x1 = Math.min(cw - 1, Math.floor((A + reach - ox) / c));
    const y0 = Math.max(0, Math.floor((b - reach - oy) / c));
    const y1 = Math.min(ch - 1, Math.floor((B + reach - oy) / c));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        if (g[y * cw + x]) continue;
        if (distTri2(ox + (x + 0.5) * c, oy + (y + 0.5) * c, s.uvpx, off) <= r2) g[y * cw + x] = 1;
      }
    }
  }
  let cells = 0;
  for (const v of g) cells += v;
  const masks: Mask[] = [toMask(g, cw, ch)];
  if (o.rotate) {
    let cur: Uint8Array = g;
    let w = cw;
    let h = ch;
    for (let k = 1; k < 4; k++) {
      cur = rot90(cur, w, h);
      [w, h] = [h, w];
      masks.push(toMask(cur, w, h));
    }
  }
  return { tris, prim: s.primOf[tris[0]], ox, oy, cw, ch, masks, cells };
}

/** Grille d'occupation avec, pour chaque cellule, le nombre de cellules libres à sa droite. */
class Board {
  free: Int32Array;
  /** Plus longue suite libre de chaque ligne. */
  rowMax: Int32Array;
  w: number;
  h: number;
  constructor(w: number, h: number) {
    this.w = w;
    this.h = h;
    this.free = new Int32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) this.free[y * w + x] = w - x;
    this.rowMax = new Int32Array(h).fill(w);
  }
  /** Premier x ≥ x0 où le masque tient à la ligne y, ou -1 ; renvoie aussi le saut minimal. */
  fits(m: Mask, x: number, y: number): number {
    const { w, free } = this;
    for (let r = 0; r < m.h; r++) {
      const runs = m.rows[r];
      const base = (y + r) * w + x;
      for (let i = 0; i < runs.length; i += 2) {
        const f = free[base + runs[i]];
        if (f < runs[i + 1]) return f + 1; // décalage minimal vers la droite
      }
    }
    return 0;
  }
  place(m: Mask, x: number, y: number) {
    const { w, free } = this;
    for (let r = 0; r < m.h; r++) {
      const runs = m.rows[r];
      const row = (y + r) * w;
      for (let i = 0; i < runs.length; i += 2) {
        const a = x + runs[i];
        for (let k = a; k < a + runs[i + 1]; k++) free[row + k] = 0;
      }
      // Recalcul des cellules libres à gauche du dernier changement.
      let end = x + (runs.length ? runs[runs.length - 2] + runs[runs.length - 1] : 0);
      let run = end < w ? free[row + end] : 0;
      for (let k = end - 1; k >= 0; k--) {
        if (free[row + k] === 0 && k >= x) {
          run = 0;
          continue;
        }
        if (free[row + k] === 0) break;
        run++;
        free[row + k] = run;
      }
      let mx = 0;
      for (let k = 0; k < w; k++) if (free[row + k] > mx) mx = free[row + k];
      this.rowMax[y + r] = mx;
    }
  }
}

/** Range les morceaux dans une planche w×h (cellules). Null si ça ne tient pas. */
function packInto(ps: Piece[], order: number[], w: number, h: number, top = true): { rot: number; x: number; y: number }[] | null {
  const board = new Board(w, h);
  const out: { rot: number; x: number; y: number }[] = new Array(ps.length);
  for (const i of order) {
    const p = ps[i];
    let best: { rot: number; x: number; y: number } | null = null;
    let bestScore = Infinity;
    for (let rot = 0; rot < p.masks.length; rot++) {
      const m = p.masks[rot];
      if (m.w > w || m.h > h) continue;
      // Bas-gauche : plus petit y puis plus petit x (score = y*w + x) ; on s'arrête dès
      // qu'une ligne dépasse le meilleur score connu.
      const lift = top ? m.h : 0;
      for (let y = 0; y + m.h <= h; y++) {
        if ((y + lift) * w >= bestScore) break;
        if (board.rowMax[y + m.kr] < m.kl) continue;
        let x = 0;
        while (x + m.w <= w) {
          const jump = board.fits(m, x, y);
          if (jump === 0) {
            const score = (y + lift) * w + x;
            if (score < bestScore) {
              bestScore = score;
              best = { rot, x, y };
            }
            break;
          }
          x += jump;
        }
        if (best && best.rot === rot) break;
      }
    }
    if (!best) return null;
    board.place(p.masks[best.rot], best.x, best.y);
    out[i] = best;
  }
  return out;
}

export function packTile(s: Source, tris: Uint32Array, o: PackOptions): PackResult {
  const c = o.cell;
  const step = o.step ?? 0;
  const minSize = o.minSize ?? (step > 0 ? step : 64);
  const ps = pieces(s, tris).map((t) => buildPiece(s, t, o));
  let texels = 0;
  for (const t of tris) texels += s.texels[t];
  let cells = 0;
  for (const p of ps) cells += p.cells;
  // Ordres de tri essayés : surface, plus grand côté, hauteur.
  const idx = ps.map((_, i) => i);
  const orders = [
    [...idx].sort((a, b) => ps[b].cells - ps[a].cells),
    [...idx].sort((a, b) => Math.max(ps[b].cw, ps[b].ch) - Math.max(ps[a].cw, ps[a].ch)),
    [...idx].sort((a, b) => ps[b].ch * ps[b].cw - ps[a].ch * ps[a].cw),
  ];
  // Rangement en bande : pour chaque largeur candidate, on range sans limite de hauteur
  // (jusqu'au maximum) puis on arrondit la hauteur utilisée. On garde la plus petite surface.
  const round = (v: number) => {
    if (step > 0) return Math.ceil(v / step) * step;
    let p = minSize;
    while (p < v) p *= 2;
    return p;
  };
  const need = cells * c * c;
  const widths: number[] = [];
  for (let v = minSize; v <= o.maxSize; v = step > 0 ? v + step : v * 2) if (v * o.maxSize >= need && (!o.widths || o.widths.includes(v))) widths.push(v);
  let best: { W: number; H: number; r: { rot: number; x: number; y: number }[] } | null = null;
  for (const W of widths) {
    // Inutile si même une hauteur minimale ferait plus grand que le meilleur trouvé.
    if (best && W * round(need / W) > best.W * best.H) continue;
    for (const order of orders.slice(0, o.orders ?? 3)) {
      const r = packInto(ps, order, Math.floor(W / c), Math.floor(o.maxSize / c));
      if (!r) continue;
      let used = 0;
      r.forEach((q, i) => (used = Math.max(used, (q.y + ps[i].masks[q.rot].h) * c)));
      const H = Math.max(minSize, round(used));
      if (H > o.maxSize) continue;
      const better = !best || W * H < best.W * best.H || (W * H === best.W * best.H && Math.abs(Math.log2(W / H)) < Math.abs(Math.log2(best.W / best.H)));
      if (better) best = { W, H, r };
    }
  }
  if (best) {
    const { W, H, r } = best;
    const placements: Placement[] = ps.map((p, i) => ({
      tris: p.tris,
      prim: p.prim,
      ox: p.ox,
      oy: p.oy,
      w: p.cw * c,
      h: p.ch * c,
      rot: r[i].rot as 0 | 1 | 2 | 3,
      x: r[i].x * c,
      y: r[i].y * c,
    }));
    return { width: W, height: H, placements, fill: texels / (W * H), texels, maskArea: need };
  }
  throw new Error(`Tuile trop chargée pour ${o.maxSize}×${o.maxSize} px : augmentez le nombre de tuiles`);
}

/** Position dans la tuile d'un point de l'atlas source (px), pour un placement donné. */
export function mapPoint(p: Placement, u: number, v: number): [number, number] {
  const lx = u - p.ox;
  const ly = v - p.oy;
  switch (p.rot) {
    case 0: return [p.x + lx, p.y + ly];
    case 1: return [p.x + p.h - ly, p.y + lx];
    case 2: return [p.x + p.w - lx, p.y + p.h - ly];
    default: return [p.x + ly, p.y + p.w - lx];
  }
}
