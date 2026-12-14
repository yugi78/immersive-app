import {
  BufferAttribute,
  BufferGeometry,
  ClampToEdgeWrapping,
  Color,
  DataTexture,
  DoubleSide,
  LinearFilter,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  NearestFilter,
  RGBAFormat,
  SRGBColorSpace,
  Vector3,
} from 'three';
import type { StrataDef } from '../config/types';

/** Calque de rendu des couches : seules les vues de la carte qui les demandent le voient. */
export const LAYER_STRATA = 4;

type P3 = [number, number, number];

/**
 * Couleurs le long de la profondeur (0 : surface, 1 : fond) : dégradé entre les couleurs, ou
 * couches nettes (chaque couleur jusqu'à la suivante). Texture d'une colonne, lue en v.
 */
function strataTexture(def: StrataDef): DataTexture {
  const N = 256;
  const data = new Uint8Array(N * 4);
  const stops = [...def.stops].sort((a, b) => a.at - b.at);
  const cols = stops.map((s) => new Color(s.color));
  const c = new Color();
  for (let j = 0; j < N; j++) {
    const t = j / (N - 1);
    let k = stops.findIndex((s) => s.at > t);
    if (k < 0) c.copy(cols[cols.length - 1]);
    else if (k === 0) c.copy(cols[0]);
    else if (def.hard) c.copy(cols[k - 1]);
    else c.copy(cols[k - 1]).lerp(cols[k], (t - stops[k - 1].at) / Math.max(stops[k].at - stops[k - 1].at, 1e-6));
    // Couleurs écrites telles que choisies (sRGB), sans conversion.
    data.set([Math.round(c.r * 255), Math.round(c.g * 255), Math.round(c.b * 255), 255], j * 4);
  }
  const tex = new DataTexture(data, 1, N, RGBAFormat);
  tex.colorSpace = SRGBColorSpace;
  tex.wrapS = tex.wrapT = ClampToEdgeWrapping;
  tex.magFilter = def.hard ? NearestFilter : LinearFilter;
  tex.minFilter = LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Couches stratigraphiques : chaque contour du tracé (et chaque trou) descend jusqu'à un fond
 * plat, `depth` m sous son point le plus bas. La couleur suit la profondeur sous le bord du
 * tracé (0 : le bord, 1 : `depth` m plus bas) ; au-delà, la dernière couleur. Un léger ombrage
 * selon l'orientation de chaque face rend le volume lisible. Coordonnées du tracé : celles de la
 * scène, passées au monde par `toWorld`.
 */
export function buildStrata(rings: P3[][], toWorld: Matrix4, def: StrataDef): Mesh | null {
  const loops = rings.filter((r) => r.length >= 3).map((r) => r.map((p) => new Vector3(...p).applyMatrix4(toWorld)));
  if (!loops.length) return null;
  // Du point le plus haut du tracé au plus bas, plus le socle : la couleur suit l'altitude
  // (bandes horizontales), le bloc montre l'écart de relief du terrain.
  let low = Infinity;
  let high = -Infinity;
  let lowP = loops[0][0];
  let highP = loops[0][0];
  for (const r of loops)
    for (const p of r) {
      if (p.y < low) (low = p.y), (lowP = p);
      if (p.y > high) (high = p.y), (highP = p);
    }
  const bottom = low - Math.max(def.depth, 0);
  const span = Math.max(high - bottom, 0.1);
  const pos: number[] = [];
  const uv: number[] = [];
  const col: number[] = [];
  const light = new Vector3(-0.45, 0, 0.9).normalize();
  for (const r of loops) {
    for (let i = 0; i < r.length; i++) {
      const a = r[i];
      const b = r[(i + 1) % r.length];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const len = Math.hypot(dx, dz);
      if (len < 1e-4) continue;
      // Ombrage : face plus claire tournée vers la lumière (des deux côtés, la face est double).
      const shade = 0.72 + 0.28 * Math.abs((dz * light.x - dx * light.z) / len);
      // Deux triangles : haut a, haut b, bas b ; haut a, bas b, bas a.
      const quad: [Vector3, number][] = [
        [a, a.y],
        [b, b.y],
        [new Vector3(b.x, bottom, b.z), b.y],
        [a, a.y],
        [new Vector3(b.x, bottom, b.z), b.y],
        [new Vector3(a.x, bottom, a.z), a.y],
      ];
      for (const [p] of quad) {
        pos.push(p.x, p.y, p.z);
        uv.push(0.5, (high - p.y) / span);
        col.push(shade, shade, shade);
      }
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
  g.setAttribute('color', new BufferAttribute(new Float32Array(col), 3));
  g.computeBoundingSphere();
  const mat = new MeshBasicMaterial({ map: strataTexture(def), vertexColors: true, side: DoubleSide, toneMapped: false });
  const mesh = new Mesh(g, mat);
  mesh.name = 'couches-stratigraphiques';
  mesh.layers.set(LAYER_STRATA);
  mesh.frustumCulled = false;
  mesh.renderOrder = 1;
  // Repères d'altitude (point le plus haut et le plus bas du tracé), lus par la carte.
  mesh.userData.high = highP.clone();
  mesh.userData.low = lowP.clone();
  return mesh;
}

export function disposeStrata(m: Mesh | null) {
  if (!m) return;
  m.removeFromParent();
  m.geometry.dispose();
  const mat = m.material as MeshBasicMaterial;
  mat.map?.dispose();
  mat.dispose();
}
