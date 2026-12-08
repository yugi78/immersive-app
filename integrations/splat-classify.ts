import type { SplatCloud } from './splat-io.ts';
import { SH_C0, sigmoid } from './splat-io.ts';
import type { ClassifyParams } from './splat-classify-options.ts';

/**
 * TRI AUTOMATIQUE D'UN NUAGE DE SPLATS (back-office local) : sol, végétation basse, arbres.
 *
 * 1. Sol par simulation de tissu (CSF, Zhang et al. 2016) : le nuage est retourné, un tissu
 *    tombe dessus et s'accroche aux points les plus bas ; sa raideur l'empêche d'épouser les
 *    creux étroits (dessous des arbres). Les points à moins de `threshold` du tissu sont le sol.
 * 2. Hauteur au-dessus du sol (le tissu sert de modèle de terrain) : jusqu'à `lowMax`,
 *    végétation basse ; au-delà, arbres. Sous le sol : bruit, laissé « non classé ».
 * 3. Indice de vert (facultatif) : un point hors sol peu vert (mur, toit, voiture) reste
 *    « non classé ».
 *
 * Le calcul se fait en coordonnées de la scène (Y vers le haut), après le placement de l'objet.
 */

export * from './splat-classify-options.ts';

/** Placement d'un objet (degrés, ordre XYZ comme three.js) appliqué aux positions → scène. */
export function toWorld(
  local: Float32Array,
  t?: { position?: number[]; rotation?: number[]; scale?: number[] },
): Float32Array {
  const [px, py, pz] = t?.position ?? [0, 0, 0];
  const [sx, sy, sz] = t?.scale ?? [1, 1, 1];
  const [rx, ry, rz] = (t?.rotation ?? [0, 0, 0]).map((d) => (d * Math.PI) / 180);
  // Matrice de rotation Euler XYZ (three.js : R = Rx · Ry · Rz).
  const a = Math.cos(rx), b = Math.sin(rx), c = Math.cos(ry), d = Math.sin(ry), e = Math.cos(rz), f = Math.sin(rz);
  const ae = a * e, af = a * f, be = b * e, bf = b * f;
  const m = [
    c * e, -c * f, d,
    af + be * d, ae - bf * d, -b * c,
    bf - ae * d, be + af * d, a * c,
  ];
  const out = new Float32Array(local.length);
  for (let i = 0; i < local.length; i += 3) {
    const x = local[i] * sx, y = local[i + 1] * sy, z = local[i + 2] * sz;
    out[i] = m[0] * x + m[1] * y + m[2] * z + px;
    out[i + 1] = m[3] * x + m[4] * y + m[5] * z + py;
    out[i + 2] = m[6] * x + m[7] * y + m[8] * z + pz;
  }
  return out;
}

export interface Cloth {
  /** Origine (x, z) de la grille et taille de maille. */
  x0: number;
  z0: number;
  cell: number;
  nx: number;
  nz: number;
  /** Hauteur Y du terrain à chaque nœud (nx × nz, x d'abord). */
  heights: Float32Array;
}

/** Hauteur du terrain sous (x, z), interpolée sur le tissu. */
export function groundAt(cl: Cloth, x: number, z: number) {
  const fx = Math.min(Math.max((x - cl.x0) / cl.cell, 0), cl.nx - 1.0001);
  const fz = Math.min(Math.max((z - cl.z0) / cl.cell, 0), cl.nz - 1.0001);
  const i = Math.floor(fx), j = Math.floor(fz);
  const u = fx - i, v = fz - j;
  const h = cl.heights, n = cl.nx;
  const a = h[j * n + i], b = h[j * n + i + 1], c = h[(j + 1) * n + i], d = h[(j + 1) * n + i + 1];
  return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
}

/** Simulation du tissu sur les positions (scène). `use[i]` : le point peut accrocher le tissu. */
export function simulateCloth(world: Float32Array, use: (i: number) => boolean, p: ClassifyParams): Cloth & { iterations: number } {
  const count = world.length / 3;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity, maxH = -Infinity;
  for (let i = 0; i < count; i++) {
    if (!use(i)) continue;
    const x = world[i * 3], y = world[i * 3 + 1], z = world[i * 3 + 2];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
    if (-y > maxH) maxH = -y;
  }
  if (!Number.isFinite(minX)) throw new Error('Aucun point assez opaque pour calculer le sol');
  const cell = p.cell;
  const x0 = minX - cell, z0 = minZ - cell;
  const nx = Math.ceil((maxX - x0) / cell) + 2;
  const nz = Math.ceil((maxZ - z0) / cell) + 2;
  if (nx * nz > 25e6) throw new Error('Tissu trop fin pour cette étendue : augmenter la taille de maille');
  const n = nx * nz;

  // Hauteur d'accroche par nœud (nuage retourné : h = −y) : le (k+1)-ième point le plus bas
  // tombé dans la maille du nœud, pour ignorer k points isolés sous le sol.
  const k = p.ignoreLowest + 1;
  const low = new Float32Array(n * k).fill(-Infinity); // les k plus grandes valeurs de h, décroissantes
  for (let i = 0; i < count; i++) {
    if (!use(i)) continue;
    const gx = Math.round((world[i * 3] - x0) / cell);
    const gz = Math.round((world[i * 3 + 2] - z0) / cell);
    const h = -world[i * 3 + 1];
    const base = (gz * nx + gx) * k;
    if (h <= low[base + k - 1]) continue;
    let j = k - 1;
    while (j > 0 && low[base + j - 1] < h) {
      low[base + j] = low[base + j - 1];
      j--;
    }
    low[base + j] = h;
  }
  const ihv = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    // Maille trop peu remplie : on garde le plus bas disponible plutôt que rien.
    let v = -Infinity;
    for (let j = k - 1; j >= 0; j--)
      if (low[i * k + j] > -Infinity) {
        v = low[i * k + j];
        break;
      }
    ihv[i] = v;
  }
  // Mailles vides (bords, zones sans points) : hauteur du voisin rempli le plus proche, de proche
  // en proche, pour que le tissu ne tombe pas sans fin (comme le CSF d'origine).
  {
    let front: number[] = [];
    for (let i = 0; i < n; i++) if (ihv[i] > -Infinity) front.push(i);
    if (!front.length) throw new Error('Aucun point pour calculer le sol');
    const filled = new Uint8Array(n);
    for (const i of front) filled[i] = 1;
    while (front.length) {
      const next: number[] = [];
      const sum = new Map<number, [number, number]>();
      for (const i of front) {
        const x = i % nx, z = (i - x) / nx;
        for (const j of [x > 0 ? i - 1 : -1, x < nx - 1 ? i + 1 : -1, z > 0 ? i - nx : -1, z < nz - 1 ? i + nx : -1]) {
          if (j < 0 || filled[j]) continue;
          const s = sum.get(j);
          if (s) {
            s[0] += ihv[i];
            s[1]++;
          } else {
            sum.set(j, [ihv[i], 1]);
            next.push(j);
          }
        }
      }
      for (const j of next) {
        const [s, c] = sum.get(j)!;
        ihv[j] = s / c;
        filled[j] = 1;
      }
      front = next;
    }
  }

  // Tissu : départ au-dessus de tout, gravité + amortissement (Verlet), ressorts entre voisins.
  const pos = new Float64Array(n).fill(maxH + 1);
  const prev = new Float64Array(n).fill(maxH + 1);
  const movable = new Uint8Array(n).fill(1);
  const dt = 0.65, gravity = 0.2, damping = 0.01;
  const step = gravity * dt * dt;
  const f = [0, 0.3, 0.51, 0.657][p.rigidness];
  let it = 0;
  for (; it < p.iterations; it++) {
    for (let i = 0; i < n; i++) {
      if (!movable[i]) continue;
      const v = (pos[i] - prev[i]) * (1 - damping) - step;
      prev[i] = pos[i];
      pos[i] += v;
    }
    // Ressorts (raideur : nombre de passes).
    for (let r = 0; r < p.rigidness; r++) {
      for (let j = 0; j < nz; j++)
        for (let i = 0; i < nx; i++) {
          const a = j * nx + i;
          if (i + 1 < nx) spring(a, a + 1);
          if (j + 1 < nz) spring(a, a + nx);
        }
    }
    let moving = 0;
    let maxDiff = 0;
    for (let i = 0; i < n; i++) {
      if (!movable[i]) continue;
      if (pos[i] <= ihv[i]) {
        pos[i] = ihv[i];
        prev[i] = ihv[i];
        movable[i] = 0;
        continue;
      }
      moving++;
      const d = Math.abs(pos[i] - prev[i]);
      if (d > maxDiff) maxDiff = d;
    }
    if (!moving || (it > 20 && maxDiff < 0.005)) break;
  }
  function spring(a: number, b: number) {
    const ma = movable[a], mb = movable[b];
    if (!ma && !mb) return;
    const diff = pos[b] - pos[a];
    if (ma && mb) {
      pos[a] += diff * f * 0.5;
      pos[b] -= diff * f * 0.5;
    } else if (ma) pos[a] += diff * f;
    else pos[b] -= diff * f;
  }

  const heights = new Float32Array(n);
  for (let i = 0; i < n; i++) heights[i] = -pos[i];
  return { x0, z0, cell, nx, nz, heights, iterations: it };
}

/** Indice de vert (2g − r − b) / (r + g + b) sur la couleur de base d'un splat. */
export function greenIndex(c: SplatCloud, i: number) {
  const r = Math.max(0, 0.5 + SH_C0 * c.colors[i * 3]);
  const g = Math.max(0, 0.5 + SH_C0 * c.colors[i * 3 + 1]);
  const b = Math.max(0, 0.5 + SH_C0 * c.colors[i * 3 + 2]);
  const s = r + g + b;
  return s > 1e-6 ? (2 * g - r - b) / s : 0;
}

export interface ClassifyResult {
  labels: Uint8Array;
  cloth: Cloth;
  counts: number[];
  iterations: number;
  ms: number;
}

/** Tri complet d'un nuage placé dans la scène par `transform`. */
export function classifySplats(
  c: SplatCloud,
  transform: { position?: number[]; rotation?: number[]; scale?: number[] } | undefined,
  params: ClassifyParams,
): ClassifyResult {
  const t0 = performance.now();
  const world = toWorld(c.positions, transform);
  const minLogit = Math.log(Math.max(params.minOpacity, 1e-6) / Math.max(1 - params.minOpacity, 1e-6));
  const cloth = simulateCloth(world, (i) => params.minOpacity <= 0 || c.opacities[i] >= minLogit, params);
  const labels = new Uint8Array(c.count);
  const counts = [0, 0, 0, 0];
  for (let i = 0; i < c.count; i++) {
    const x = world[i * 3], y = world[i * 3 + 1], z = world[i * 3 + 2];
    const dy = y - groundAt(cloth, x, z);
    let cls: number;
    if (Math.abs(dy) <= params.threshold) cls = 1;
    else if (dy < 0) cls = 0;
    else cls = dy <= params.lowMax ? 2 : 3;
    if (cls >= 2 && params.green && greenIndex(c, i) < params.greenMin) cls = 0;
    labels[i] = cls;
    counts[cls]++;
  }
  return { labels, cloth, counts, iterations: cloth.iterations, ms: Math.round(performance.now() - t0) };
}

/** Opacité réelle moyenne (0..1), pour l'affichage. */
export const meanOpacity = (c: SplatCloud) => {
  let s = 0;
  for (let i = 0; i < c.count; i++) s += sigmoid(c.opacities[i]);
  return c.count ? s / c.count : 0;
};
