import { Matrix4, Mesh, Ray, Vector3, type BufferAttribute, type Object3D } from 'three';

/**
 * Ligne de vue rapide sur de gros maillages (scan de 500 000 triangles et plus) : les
 * triangles sont rangés une fois dans une grille horizontale (cases de CELL m) ; un segment
 * ne teste que les triangles des cases qu'il traverse. Le rayon de three.js les parcourait
 * tous : ≈ 80 ms par test, à chaque image pour les points d'œuvre.
 *
 * Grille construite à la première demande, refaite si un maillage bouge (placement de la scène).
 */
const CELL = 4;

interface Built {
  meshes: Mesh[];
  /** Matrices au moment du rangement (un changement : grille refaite). */
  matrices: Float64Array;
  /** Sommets des triangles dans la scène, 9 nombres par triangle. */
  tris: Float32Array;
  x0: number;
  z0: number;
  nx: number;
  nz: number;
  /** Triangles par case (CSR) : start[c]..start[c+1] dans items. */
  start: Uint32Array;
  items: Uint32Array;
  stamp: Uint32Array;
  /** Maillage de chaque triangle (indice dans `meshes`). */
  owner: Uint32Array;
}

export function createRayGrid(roots: () => Object3D[]) {
  let built: Built | null = null;
  let key = '';
  let testId = 0;
  const ray = new Ray();
  const a = new Vector3();
  const b = new Vector3();
  const c = new Vector3();
  const hit = new Vector3();
  const v = new Vector3();

  function meshesOf(list: Object3D[]): Mesh[] {
    const out: Mesh[] = [];
    for (const r of list) r.traverse((o) => (o as Mesh).isMesh && (o as Mesh).geometry?.attributes.position && out.push(o as Mesh));
    return out;
  }

  function stale(meshes: Mesh[]): boolean {
    if (!built) return true;
    const ids = meshes.map((m) => m.id).join(',');
    if (ids !== key) return true;
    for (let i = 0; i < meshes.length; i++) {
      meshes[i].updateWorldMatrix(true, false);
      const e = meshes[i].matrixWorld.elements;
      for (let k = 0; k < 16; k++) if (Math.abs(e[k] - built.matrices[i * 16 + k]) > 1e-6) return true;
    }
    return false;
  }

  function build(meshes: Mesh[]) {
    let count = 0;
    for (const m of meshes) {
      const g = m.geometry;
      count += (g.index ? g.index.count : g.attributes.position.count) / 3;
    }
    count = Math.floor(count);
    const tris = new Float32Array(count * 9);
    const owner = new Uint32Array(count);
    const matrices = new Float64Array(meshes.length * 16);
    let t = 0;
    let minX = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxZ = -Infinity;
    const mw = new Matrix4();
    meshes.forEach((m, mi) => {
      m.updateWorldMatrix(true, false);
      mw.copy(m.matrixWorld);
      matrices.set(mw.elements, mi * 16);
      const pos = m.geometry.attributes.position as BufferAttribute;
      const idx = m.geometry.index;
      const n = Math.floor((idx ? idx.count : pos.count) / 3);
      for (let i = 0; i < n; i++) {
        for (let k = 0; k < 3; k++) {
          const vi = idx ? idx.getX(i * 3 + k) : i * 3 + k;
          v.fromBufferAttribute(pos, vi).applyMatrix4(mw);
          tris[t * 9 + k * 3] = v.x;
          tris[t * 9 + k * 3 + 1] = v.y;
          tris[t * 9 + k * 3 + 2] = v.z;
          if (v.x < minX) minX = v.x;
          if (v.x > maxX) maxX = v.x;
          if (v.z < minZ) minZ = v.z;
          if (v.z > maxZ) maxZ = v.z;
        }
        owner[t] = mi;
        t++;
      }
    });
    if (!t) return null;
    const nx = Math.max(1, Math.ceil((maxX - minX) / CELL) + 1);
    const nz = Math.max(1, Math.ceil((maxZ - minZ) / CELL) + 1);
    const cellOf = (x: number) => Math.floor((x - minX) / CELL);
    const cellOfZ = (z: number) => Math.floor((z - minZ) / CELL);
    // Deux passes : nombre de triangles par case, puis rangement.
    const counts = new Uint32Array(nx * nz + 1);
    const each = (i: number, f: (cell: number) => void) => {
      const o = i * 9;
      const cx0 = cellOf(Math.min(tris[o], tris[o + 3], tris[o + 6]));
      const cx1 = cellOf(Math.max(tris[o], tris[o + 3], tris[o + 6]));
      const cz0 = cellOfZ(Math.min(tris[o + 2], tris[o + 5], tris[o + 8]));
      const cz1 = cellOfZ(Math.max(tris[o + 2], tris[o + 5], tris[o + 8]));
      for (let z = cz0; z <= cz1; z++) for (let x = cx0; x <= cx1; x++) f(z * nx + x);
    };
    for (let i = 0; i < t; i++) each(i, (cell) => counts[cell + 1]++);
    for (let k = 1; k < counts.length; k++) counts[k] += counts[k - 1];
    const start = counts.slice();
    const fill = counts.slice(0, nx * nz);
    const items = new Uint32Array(start[nx * nz]);
    for (let i = 0; i < t; i++) each(i, (cell) => (items[fill[cell]++] = i));
    return { meshes, matrices, tris, x0: minX, z0: minZ, nx, nz, start, items, stamp: new Uint32Array(t), owner } satisfies Built;
  }

  function triHit(g: Built, i: number, far: number): boolean {
    const o = i * 9;
    a.set(g.tris[o], g.tris[o + 1], g.tris[o + 2]);
    b.set(g.tris[o + 3], g.tris[o + 4], g.tris[o + 5]);
    c.set(g.tris[o + 6], g.tris[o + 7], g.tris[o + 8]);
    if (!ray.intersectTriangle(a, b, c, false, hit)) return false;
    return hit.distanceTo(ray.origin) <= far;
  }

  const shown = (o: Object3D | null) => {
    for (let p = o; p; p = p.parent) if (!p.visible) return false;
    return true;
  };
  function ready(): Built | null {
    const meshes = meshesOf(roots());
    if (!meshes.length) return null;
    if (stale(meshes)) {
      key = meshes.map((m) => m.id).join(',');
      built = build(meshes);
    }
    return built;
  }

  return {
    /** Range les triangles tout de suite (écran de chargement plutôt qu'au premier clic). */
    prepare() {
      ready();
    },
    /**
     * Distance du triangle le plus proche coupé par le rayon [from, from + dir·far] (dir
     * unitaire), maillages affichés seulement ; null : rien.
     */
    nearest(from: Vector3, dir: Vector3, far: number): number | null {
      const g = ready();
      if (!g) return null;
      const vis = g.meshes.map((m) => shown(m));
      if (!vis.some(Boolean)) return null;
      ray.origin.copy(from);
      ray.direction.copy(dir);
      if (++testId >= 0xffffffff) {
        g.stamp.fill(0);
        testId = 1;
      }
      const ex = from.x + dir.x * far;
      const ez = from.z + dir.z * far;
      const flat = Math.hypot(ex - from.x, ez - from.z);
      const steps = Math.max(1, Math.ceil(flat / (CELL * 0.5)));
      // Avancement horizontal par mètre parcouru sur le rayon (rayon vertical : 0).
      const hPerM = flat / far;
      let best = Infinity;
      let last = -1;
      for (let s = 0; s <= steps; s++) {
        // Les cases suivantes sont plus loin que le meilleur point trouvé : fini.
        if (best < Infinity && hPerM > 0 && ((flat * s) / steps - CELL * 1.5) / hPerM > best) break;
        const px = from.x + ((ex - from.x) * s) / steps;
        const pz = from.z + ((ez - from.z) * s) / steps;
        const cx = Math.floor((px - g.x0) / CELL);
        const cz = Math.floor((pz - g.z0) / CELL);
        for (let dz = -1; dz <= 1; dz++)
          for (let dx = -1; dx <= 1; dx++) {
            const x = cx + dx;
            const z = cz + dz;
            if (x < 0 || z < 0 || x >= g.nx || z >= g.nz) continue;
            const cell = z * g.nx + x;
            if (cell === last && dx === 0 && dz === 0) continue;
            for (let k = g.start[cell]; k < g.start[cell + 1]; k++) {
              const i = g.items[k];
              if (g.stamp[i] === testId) continue;
              g.stamp[i] = testId;
              if (!vis[g.owner[i]]) continue;
              const o = i * 9;
              a.set(g.tris[o], g.tris[o + 1], g.tris[o + 2]);
              b.set(g.tris[o + 3], g.tris[o + 4], g.tris[o + 5]);
              c.set(g.tris[o + 6], g.tris[o + 7], g.tris[o + 8]);
              if (!ray.intersectTriangle(a, b, c, false, hit)) continue;
              const d = hit.distanceTo(from);
              if (d < best && d <= far) best = d;
            }
          }
        last = cz * g.nx + cx;
      }
      return best < Infinity ? best : null;
    },
    /**
     * Vrai si un triangle des maillages coupe le segment [from, from + dir·far] (dir unitaire),
     * au-delà de `near`. Un objet masqué compte aussi (comme le rayon de three.js).
     */
    blocked(from: Vector3, dir: Vector3, near: number, far: number): boolean {
      const g = ready();
      if (!g) return false;
      ray.origin.copy(from).addScaledVector(dir, near);
      ray.direction.copy(dir);
      const len = far - near;
      if (len <= 0) return false;
      if (++testId >= 0xffffffff) {
        g.stamp.fill(0);
        testId = 1;
      }
      // Cases traversées par la projection horizontale du segment (pas d'une demi-case).
      const sx = ray.origin.x;
      const sz = ray.origin.z;
      const ex = sx + dir.x * len;
      const ez = sz + dir.z * len;
      const steps = Math.max(1, Math.ceil(Math.hypot(ex - sx, ez - sz) / (CELL * 0.5)));
      let last = -1;
      for (let s = 0; s <= steps; s++) {
        const px = sx + ((ex - sx) * s) / steps;
        const pz = sz + ((ez - sz) * s) / steps;
        const cx = Math.floor((px - g.x0) / CELL);
        const cz = Math.floor((pz - g.z0) / CELL);
        // Case et voisines (le segment peut couper un coin entre deux pas).
        for (let dz = -1; dz <= 1; dz++)
          for (let dx = -1; dx <= 1; dx++) {
            const x = cx + dx;
            const z = cz + dz;
            if (x < 0 || z < 0 || x >= g.nx || z >= g.nz) continue;
            const cell = z * g.nx + x;
            if (cell === last && dx === 0 && dz === 0) continue;
            for (let k = g.start[cell]; k < g.start[cell + 1]; k++) {
              const i = g.items[k];
              if (g.stamp[i] === testId) continue;
              g.stamp[i] = testId;
              if (triHit(g, i, len)) return true;
            }
          }
        last = cz * g.nx + cx;
      }
      return false;
    },
  };
}
