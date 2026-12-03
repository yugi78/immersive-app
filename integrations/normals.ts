/**
 * Normales de sommet pour l'éclairage, calculées sur une « soupe » de triangles (3 coins
 * par triangle, sans sommets partagés). Utilisé à l'import des modèles et au tuilage du
 * scan (serveur de dev uniquement). Aucun import : fichier lu aussi par le navigateur
 * (types et valeurs par défaut).
 *
 * - Les coins de même position sont regroupés (tolérance relative à la taille du modèle),
 *   même s'ils appartiennent à des îlots UV différents : pas de couture d'éclairage le
 *   long des coutures de texture, ni (scan) entre deux tuiles.
 * - Mode « angle » : un coin ne moyenne que les faces voisines dont l'orientation s'écarte
 *   de moins de `angle` degrés de la sienne (arêtes vives conservées : murs, corniches).
 * - Mode « smooth » : toutes les faces voisines (surfaces organiques, scan).
 * Moyenne pondérée par la surface des faces.
 */
export type NormalMode = 'strip' | 'keep' | 'smooth' | 'angle';

export const NORMAL_MODES: { id: NormalMode; name: string; hint: string }[] = [
  { id: 'angle', name: 'Calculées, arêtes vives', hint: 'Lissées, sauf entre faces qui forment un angle plus grand que le seuil (architecture, maquettes).' },
  { id: 'smooth', name: 'Calculées, lissées', hint: 'Toutes les faces voisines lissées entre elles (scan, surfaces organiques).' },
  { id: 'keep', name: 'Celles du fichier', hint: 'Normales exportées par le logiciel 3D (Blender), gardées telles quelles ; aucune si le fichier n’en a pas.' },
  { id: 'strip', name: 'Aucune', hint: 'Plus léger, mais le modèle ne pourra être affiché que sans lumière (unlit).' },
];
export const DEFAULT_NORMAL_ANGLE = 40;

/**
 * Normale de chaque coin. `pos(c, out)` écrit la position du coin `c` (0 … corners-1,
 * triangle = c / 3) dans `out`. Renvoie un Float32Array de corners × 3.
 */
export function cornerNormals(corners: number, pos: (c: number, out: number[]) => void, mode: 'smooth' | 'angle', angle = DEFAULT_NORMAL_ANGLE): Float32Array<ArrayBuffer> {
  const tris = Math.floor(corners / 3);
  const p = new Float64Array(corners * 3);
  const tmp = [0, 0, 0];
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let c = 0; c < corners; c++) {
    pos(c, tmp);
    for (let a = 0; a < 3; a++) {
      p[c * 3 + a] = tmp[a];
      if (tmp[a] < min[a]) min[a] = tmp[a];
      if (tmp[a] > max[a]) max[a] = tmp[a];
    }
  }

  // Normale de face non normalisée (longueur = 2 × surface) et unitaire.
  const fn = new Float64Array(tris * 3);
  const fu = new Float64Array(tris * 3);
  for (let t = 0; t < tris; t++) {
    const o = t * 9;
    const ux = p[o + 3] - p[o], uy = p[o + 4] - p[o + 1], uz = p[o + 5] - p[o + 2];
    const vx = p[o + 6] - p[o], vy = p[o + 7] - p[o + 1], vz = p[o + 8] - p[o + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz);
    fn.set([nx, ny, nz], t * 3);
    if (l > 0) fu.set([nx / l, ny / l, nz / l], t * 3);
  }

  // Regroupement des coins par position (grille de tolérance).
  const diag = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) || 1;
  const eps = diag * 1e-6;
  const groupOf = new Int32Array(corners);
  const ids = new Map<string, number>();
  for (let c = 0; c < corners; c++) {
    const key = `${Math.round(p[c * 3] / eps)},${Math.round(p[c * 3 + 1] / eps)},${Math.round(p[c * 3 + 2] / eps)}`;
    let g = ids.get(key);
    if (g === undefined) ids.set(key, (g = ids.size));
    groupOf[c] = g;
  }
  // Coins de chaque groupe (stockage compact : start / list).
  const count = new Int32Array(ids.size + 1);
  for (let c = 0; c < corners; c++) count[groupOf[c] + 1]++;
  for (let g = 0; g < ids.size; g++) count[g + 1] += count[g];
  const list = new Int32Array(corners);
  const fill = count.slice(0, ids.size);
  for (let c = 0; c < corners; c++) list[fill[groupOf[c]]++] = c;

  const cos = mode === 'smooth' ? -2 : Math.cos((Math.max(0, Math.min(180, angle)) * Math.PI) / 180);
  const out = new Float32Array(corners * 3);
  for (let c = 0; c < corners; c++) {
    const f = (c / 3) | 0;
    const g = groupOf[c];
    let x = 0, y = 0, z = 0;
    for (let k = count[g]; k < count[g + 1]; k++) {
      const h = (list[k] / 3) | 0;
      if (h !== f && fu[f * 3] * fu[h * 3] + fu[f * 3 + 1] * fu[h * 3 + 1] + fu[f * 3 + 2] * fu[h * 3 + 2] < cos) continue;
      x += fn[h * 3];
      y += fn[h * 3 + 1];
      z += fn[h * 3 + 2];
    }
    let l = Math.hypot(x, y, z);
    if (l === 0) {
      // Face dégénérée isolée : normale de la face, ou verticale à défaut.
      [x, y, z] = [fu[f * 3], fu[f * 3 + 1], fu[f * 3 + 2]];
      l = Math.hypot(x, y, z);
      if (l === 0) [x, y, z, l] = [0, 1, 0, 1];
    }
    out.set([x / l, y / l, z / l], c * 3);
  }
  return out;
}
