import { Euler, MathUtils, Quaternion, Vector3 } from 'three';

/**
 * RECALAGE PAR CIBLES (points de contrôle) : placement d'un objet (nuage, maillage) calculé
 * à partir de paires « point de l'objet » → « point visé sur la référence ».
 *
 * Le point de l'objet est gardé dans le repère de l'objet (il suit l'objet quand il bouge),
 * la cible en coordonnées de la scène. On cherche position, rotation et échelle uniforme
 * telles que  échelle × rotation × source + position ≈ cible  (moindres carrés) :
 *   1 paire      translation seule (rotation et échelle actuelles gardées) ;
 *   2 paires     + échelle et rotation autour de la verticale (inclinaison actuelle gardée) ;
 *   3 et plus    rotation libre (méthode de Horn, quaternion), sauf points presque alignés
 *                (traités comme 2 paires : la rotation autour de leur ligne serait arbitraire).
 */
export type V3 = [number, number, number];
export interface AlignPair {
  /** Point de l'objet, dans son repère (avant placement). */
  source: V3;
  /** Point visé, en coordonnées de la scène. */
  target: V3;
}
export interface AlignResult {
  position: V3;
  /** Degrés, ordre XYZ (comme le placement des objets). */
  rotation: V3;
  scale: number;
  /** Écart restant de chaque paire (m). */
  residuals: number[];
  /** Écart moyen (racine de la moyenne des carrés, m). */
  rms: number;
  /** Méthode retenue (1, 2 ou 3 paires et plus). */
  mode: 'translation' | 'vertical' | 'free';
}

const v = (a: V3) => new Vector3(a[0], a[1], a[2]);

export function solveAlignment(pairs: AlignPair[], current: { rotation: V3; scale: number }): AlignResult | null {
  if (!pairs.length) return null;
  const src = pairs.map((p) => v(p.source));
  const tgt = pairs.map((p) => v(p.target));
  const cs = src.reduce((a, b) => a.add(b), new Vector3()).divideScalar(src.length);
  const ct = tgt.reduce((a, b) => a.add(b), new Vector3()).divideScalar(tgt.length);
  const xs = src.map((p) => p.clone().sub(cs));
  const ys = tgt.map((p) => p.clone().sub(ct));
  const [rx, ry, rz] = current.rotation.map((d) => MathUtils.degToRad(d));
  const q = new Quaternion().setFromEuler(new Euler(rx, ry, rz, 'XYZ'));
  let s = current.scale;
  let mode: AlignResult['mode'] = 'translation';

  if (pairs.length >= 2) {
    const sx = xs.reduce((a, p) => a + p.lengthSq(), 0);
    const sy = ys.reduce((a, p) => a + p.lengthSq(), 0);
    if (sx > 1e-8 && sy > 1e-8) {
      s = Math.sqrt(sy / sx);
      if (pairs.length >= 3 && !nearlyCollinear(xs)) {
        q.copy(hornRotation(xs, ys));
        mode = 'free';
      } else {
        // Rotation autour de la verticale : aligne la direction horizontale la plus étendue.
        const [a, b] = farthestPair(src);
        const d = src[b].clone().sub(src[a]).applyQuaternion(q);
        const e = tgt[b].clone().sub(tgt[a]);
        const turn = Math.atan2(-e.z, e.x) - Math.atan2(-d.z, d.x);
        if (Math.hypot(d.x, d.z) > 1e-6 && Math.hypot(e.x, e.z) > 1e-6) q.premultiply(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), turn));
        mode = 'vertical';
      }
    }
  }
  const t = ct.clone().sub(cs.clone().applyQuaternion(q).multiplyScalar(s));
  const residuals = src.map((p, i) => p.clone().applyQuaternion(q).multiplyScalar(s).add(t).distanceTo(tgt[i]));
  const e = new Euler().setFromQuaternion(q, 'XYZ');
  const r = (x: number, k = 1e4) => Math.round(x * k) / k;
  return {
    position: t.toArray().map((x) => r(x)) as V3,
    rotation: [e.x, e.y, e.z].map((x) => r(MathUtils.radToDeg(x))) as V3,
    scale: r(s, 1e6),
    residuals,
    rms: Math.sqrt(residuals.reduce((a, x) => a + x * x, 0) / residuals.length),
    mode,
  };
}

function farthestPair(p: Vector3[]): [number, number] {
  let best: [number, number] = [0, 1];
  let d = -1;
  for (let i = 0; i < p.length; i++)
    for (let j = i + 1; j < p.length; j++) {
      const k = p[i].distanceToSquared(p[j]);
      if (k > d) [d, best] = [k, [i, j]];
    }
  return best;
}

/** Points (centrés) presque sur une ligne : écart à la ligne < 2 % de leur étendue. */
function nearlyCollinear(xs: Vector3[]) {
  const [a, b] = farthestPair(xs);
  const dir = xs[b].clone().sub(xs[a]);
  const len = dir.length();
  if (len < 1e-6) return true;
  dir.divideScalar(len);
  const off = Math.max(...xs.map((p) => p.clone().sub(xs[a]).cross(dir).length()));
  return off < 0.02 * len;
}

/** Rotation optimale (Horn 1987) : vecteur propre dominant de la matrice 4×4 symétrique N. */
function hornRotation(xs: Vector3[], ys: Vector3[]): Quaternion {
  let Sxx = 0, Sxy = 0, Sxz = 0, Syx = 0, Syy = 0, Syz = 0, Szx = 0, Szy = 0, Szz = 0;
  for (let i = 0; i < xs.length; i++) {
    const a = xs[i], b = ys[i];
    Sxx += a.x * b.x; Sxy += a.x * b.y; Sxz += a.x * b.z;
    Syx += a.y * b.x; Syy += a.y * b.y; Syz += a.y * b.z;
    Szx += a.z * b.x; Szy += a.z * b.y; Szz += a.z * b.z;
  }
  const N = [
    [Sxx + Syy + Szz, Syz - Szy, Szx - Sxz, Sxy - Syx],
    [Syz - Szy, Sxx - Syy - Szz, Sxy + Syx, Szx + Sxz],
    [Szx - Sxz, Sxy + Syx, -Sxx + Syy - Szz, Syz + Szy],
    [Sxy - Syx, Szx + Sxz, Syz + Szy, -Sxx - Syy + Szz],
  ];
  const { values, vectors } = jacobi4(N);
  let k = 0;
  for (let i = 1; i < 4; i++) if (values[i] > values[k]) k = i;
  const [w, x, y, z] = [vectors[0][k], vectors[1][k], vectors[2][k], vectors[3][k]];
  return new Quaternion(x, y, z, w).normalize();
}

/** Valeurs et vecteurs propres (colonnes) d'une matrice 4×4 symétrique, méthode de Jacobi. */
function jacobi4(m: number[][]) {
  const a = m.map((r) => [...r]);
  const V: number[][] = [0, 1, 2, 3].map((i) => [0, 1, 2, 3].map((j) => (i === j ? 1 : 0)));
  for (let sweep = 0; sweep < 50; sweep++) {
    let off = 0;
    for (let p = 0; p < 3; p++) for (let q = p + 1; q < 4; q++) off += a[p][q] * a[p][q];
    if (off < 1e-20) break;
    for (let p = 0; p < 3; p++)
      for (let q = p + 1; q < 4; q++) {
        if (Math.abs(a[p][q]) < 1e-30) continue;
        const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const s = t * c;
        for (let k = 0; k < 4; k++) {
          const akp = a[k][p], akq = a[k][q];
          a[k][p] = c * akp - s * akq;
          a[k][q] = s * akp + c * akq;
        }
        for (let k = 0; k < 4; k++) {
          const apk = a[p][k], aqk = a[q][k];
          a[p][k] = c * apk - s * aqk;
          a[q][k] = s * apk + c * aqk;
        }
        for (let k = 0; k < 4; k++) {
          const vkp = V[k][p], vkq = V[k][q];
          V[k][p] = c * vkp - s * vkq;
          V[k][q] = s * vkp + c * vkq;
        }
      }
  }
  return { values: [a[0][0], a[1][1], a[2][2], a[3][3]], vectors: V };
}
