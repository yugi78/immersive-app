/**
 * CALAGE DE LA SCÈNE SUR LA CARTE (géoréférencement par points) : paires « point de la scène »
 * (coordonnées de la scène, m) → « point du terrain » (Lambert 93 : E, N, altitude NGF-IGN69).
 *
 * La scène est posée comme un bloc (voir GeoDef) : un point p de la scène est en Lambert 93
 *   L = origine + c × Rz(θ) × a,   a = (p.x, −p.z, p.y)  (Est, Nord, haut),
 * avec c = k × échelle (k : facteur d'échelle de la projection au lieu) et θ la rotation autour
 * de la verticale (sens trigonométrique vu du dessus, comme la rotation Y de three.js).
 * Pas d'inclinaison : une scène penchée se corrige dans ses objets (recalage par cibles).
 *
 * Moindres carrés : 1 paire → translation seule ; 2 et plus → + rotation et échelle (sauf
 * échelle bloquée). Rotation et échelle viennent du plan horizontal seul (formule exacte,
 * nombres complexes) : une scène s'étend surtout à plat, et une altitude douteuse (point pris
 * au sol au lieu du toit) ne doit pas fausser l'échelle ; l'altitude ne règle que la hauteur.
 */
export type V3 = [number, number, number];
export interface GeoPair {
  /** Point de la scène (m). */
  source: V3;
  /** Point du terrain [E, N, altitude] en Lambert 93. */
  target: V3;
}
export interface GeoSolve {
  origin: V3;
  /** Degrés, sens de three.js (rotation Y). */
  rotation: number;
  scale: number;
  /** Écart de chaque paire sur le terrain (m) : total, horizontal, vertical (signé : scène − terrain). */
  residuals: { d: number; h: number; v: number }[];
  rms: number;
  mode: 'translation' | 'similarity';
}

const toEnu = (p: V3): V3 => [p[0], -p[2], p[1]];

/** Point de la scène → Lambert 93, d'après une géo-origine. */
export function sceneToLambert(geo: { origin: V3; rotation: number; scale: number }, k: number, p: V3): V3 {
  const [x, y, z] = toEnu(p);
  const t = (geo.rotation * Math.PI) / 180;
  const c = k * geo.scale;
  return [geo.origin[0] + c * (x * Math.cos(t) - y * Math.sin(t)), geo.origin[1] + c * (x * Math.sin(t) + y * Math.cos(t)), geo.origin[2] + c * z];
}

/** Lambert 93 → point de la scène (inverse de sceneToLambert). */
export function lambertToScene(geo: { origin: V3; rotation: number; scale: number }, k: number, l: V3): V3 {
  const t = (geo.rotation * Math.PI) / 180;
  const c = k * geo.scale;
  const dx = (l[0] - geo.origin[0]) / c;
  const dy = (l[1] - geo.origin[1]) / c;
  const x = dx * Math.cos(t) + dy * Math.sin(t);
  const y = -dx * Math.sin(t) + dy * Math.cos(t);
  return [x, (l[2] - geo.origin[2]) / c, -y];
}

/**
 * Géo-origine calée sur les paires. `current` : rotation et échelle gardées quand elles ne
 * peuvent pas être calculées (1 paire) ou que l'échelle est bloquée.
 */
export function solveGeo(pairs: GeoPair[], k: number, current: { rotation: number; scale: number }, opts: { lockScale?: boolean } = {}): GeoSolve | null {
  const n = pairs.length;
  if (!n) return null;
  const A = pairs.map((p) => toEnu(p.source));
  // Coordonnées du terrain ramenées près de zéro (précision) : relatives à la première cible.
  const ref = pairs[0].target;
  const B = pairs.map((p) => [p.target[0] - ref[0], p.target[1] - ref[1], p.target[2] - ref[2]] as V3);
  const mean = (P: V3[]) => P.reduce((s, p) => [s[0] + p[0] / n, s[1] + p[1] / n, s[2] + p[2] / n] as V3, [0, 0, 0] as V3);
  const ca = mean(A);
  const cb = mean(B);
  const a = A.map((p) => [p[0] - ca[0], p[1] - ca[1], p[2] - ca[2]] as V3);
  const b = B.map((p) => [p[0] - cb[0], p[1] - cb[1], p[2] - cb[2]] as V3);

  let theta = (current.rotation * Math.PI) / 180;
  let c = k * current.scale;
  let mode: GeoSolve['mode'] = 'translation';
  if (n >= 2) {
    // Σ conj(a) × b dans le plan horizontal : son argument est la rotation optimale.
    let re = 0;
    let im = 0;
    let aa = 0;
    for (let i = 0; i < n; i++) {
      re += a[i][0] * b[i][0] + a[i][1] * b[i][1];
      im += a[i][0] * b[i][1] - a[i][1] * b[i][0];
      aa += a[i][0] ** 2 + a[i][1] ** 2;
    }
    const mod = Math.hypot(re, im);
    if (mod > 1e-9 && aa > 1e-9) {
      theta = Math.atan2(im, re);
      if (!opts.lockScale) c = mod / aa;
      mode = 'similarity';
    }
  }
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  const map = (p: V3): V3 => [c * (p[0] * cos - p[1] * sin), c * (p[0] * sin + p[1] * cos), c * p[2]];
  const rc = map(ca);
  const o: V3 = [cb[0] - rc[0], cb[1] - rc[1], cb[2] - rc[2]];
  const residuals = A.map((p, i) => {
    const m = map(p);
    const dx = (o[0] + m[0] - B[i][0]) / k;
    const dy = (o[1] + m[1] - B[i][1]) / k;
    const dz = o[2] + m[2] - B[i][2];
    return { d: Math.hypot(dx, dy, dz), h: Math.hypot(dx, dy), v: dz };
  });
  let deg = (theta * 180) / Math.PI;
  deg = ((((deg + 180) % 360) + 360) % 360) - 180;
  return {
    origin: [o[0] + ref[0], o[1] + ref[1], o[2] + ref[2]],
    rotation: Math.round(deg * 1e4) / 1e4,
    scale: Math.round((c / k) * 1e6) / 1e6,
    residuals,
    rms: Math.sqrt(residuals.reduce((s, r) => s + r.d * r.d, 0) / n),
    mode,
  };
}
