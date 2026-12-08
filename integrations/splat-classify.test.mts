/**
 * Tests du tri sol / végétation : `node integrations/splat-classify.test.mts`.
 * Terrain synthétique en pente avec bosse, arbres (troncs + houppiers), buissons, bruit sous le
 * sol et splats transparents ; on vérifie la part bien classée de chaque catégorie.
 */
import { emptyCloud } from './splat-io.ts';
import { classifySplats, cleanParams, groundAt, toWorld } from './splat-classify.ts';

let fails = 0;
const ok = (cond: boolean, msg: string) => {
  console.log(`${cond ? 'OK ' : 'ÉCHEC'}  ${msg}`);
  if (!cond) fails++;
};

let seed = 1;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const terrain = (x: number, z: number) => 0.08 * x + 1.5 * Math.exp(-((x - 10) ** 2 + (z + 5) ** 2) / 60);

const pts: { p: [number, number, number]; truth: number; opacity: number; green: boolean }[] = [];
// Sol : 60 × 60 m, 1 point tous les ~0,25 m, sauf sous les houppiers (masqué depuis le ciel).
const trees = [[-15, -10], [5, 12], [18, -15], [-5, 20]];
for (let n = 0; n < 60000; n++) {
  const x = rnd() * 60 - 30, z = rnd() * 60 - 30;
  const under = trees.some(([tx, tz]) => (x - tx) ** 2 + (z - tz) ** 2 < 4 ** 2);
  if (under && rnd() < 0.95) continue;
  pts.push({ p: [x, terrain(x, z) + (rnd() - 0.5) * 0.1, z], truth: 1, opacity: 0.9, green: false });
}
// Arbres : tronc jusqu'à 4 m, houppier sphérique de rayon 4 m centré à 7 m.
for (const [tx, tz] of trees) {
  const g = terrain(tx, tz);
  for (let n = 0; n < 400; n++) pts.push({ p: [tx + (rnd() - 0.5) * 0.4, g + 2.2 + rnd() * 2, tz + (rnd() - 0.5) * 0.4], truth: 3, opacity: 0.9, green: false });
  for (let n = 0; n < 6000; n++) {
    const u = rnd() * 2 - 1, th = rnd() * Math.PI * 2, r = 4 * Math.cbrt(rnd());
    const s = Math.sqrt(1 - u * u);
    const y = g + 7 + r * u;
    if (y - g < 2.2) continue;
    pts.push({ p: [tx + r * s * Math.cos(th), y, tz + r * s * Math.sin(th)], truth: 3, opacity: 0.9, green: true });
  }
}
// Buissons : 0,6 à 1,5 m.
for (let b = 0; b < 30; b++) {
  const bx = rnd() * 50 - 25, bz = rnd() * 50 - 25;
  if (trees.some(([tx, tz]) => (bx - tx) ** 2 + (bz - tz) ** 2 < 7 ** 2)) continue;
  for (let n = 0; n < 150; n++) {
    const x = bx + (rnd() - 0.5) * 1.5, z = bz + (rnd() - 0.5) * 1.5;
    pts.push({ p: [x, terrain(x, z) + 0.6 + rnd() * 0.9, z], truth: 2, opacity: 0.9, green: true });
  }
}
// Bruit opaque isolé sous le sol, et splats transparents très bas (flotteurs).
for (let n = 0; n < 80; n++) {
  const x = rnd() * 60 - 30, z = rnd() * 60 - 30;
  pts.push({ p: [x, terrain(x, z) - 2 - rnd() * 3, z], truth: 0, opacity: 0.9, green: false });
}
for (let n = 0; n < 500; n++) {
  const x = rnd() * 60 - 30, z = rnd() * 60 - 30;
  pts.push({ p: [x, terrain(x, z) - 1 - rnd() * 4, z], truth: 0, opacity: 0.05, green: false });
}

// Nuage en coordonnées « fichier » : placé dans la scène par une rotation de 180° autour de X
// (Y vers le bas dans le fichier, comme beaucoup de nuages 3DGS) : on stocke l'inverse.
const c = emptyCloud(pts.length, 0);
const logit = (p: number) => Math.log(p / (1 - p));
pts.forEach((q, i) => {
  c.positions.set([q.p[0], -q.p[1], -q.p[2]], i * 3);
  c.opacities[i] = logit(q.opacity);
  c.rotations[i * 4] = 1;
  // Vert : f_dc tel que la couleur soit (0,2 ; 0,6 ; 0,2), sinon gris-brun (0,5 ; 0,45 ; 0,4).
  const rgb = q.green ? [0.2, 0.6, 0.2] : [0.5, 0.45, 0.4];
  rgb.forEach((v, k) => (c.colors[i * 3 + k] = (v - 0.5) / 0.28209479177387814));
});
const transform = { position: [0, 0, 0], rotation: [180, 0, 0], scale: [1, 1, 1] };
const w = toWorld(c.positions.subarray(0, 3), transform);
ok(Math.abs(w[1] - pts[0].p[1]) < 1e-5 && Math.abs(w[2] - pts[0].p[2]) < 1e-5, 'placement : rotation XYZ comme three.js');

const res = classifySplats(c, transform, cleanParams({}));
console.log(`     ${c.count} points, ${res.iterations} itérations, ${res.ms} ms, répartition ${res.counts.join(' / ')}`);
const rate = (truth: number, want: number[]) => {
  let n = 0, good = 0;
  pts.forEach((q, i) => {
    if (q.truth !== truth || q.opacity < 0.5) return;
    n++;
    if (want.includes(res.labels[i])) good++;
  });
  return good / n;
};
const g = rate(1, [1]), t = rate(3, [3]), l = rate(2, [2]), z = rate(0, [0]);
ok(g > 0.97, `sol reconnu : ${(g * 100).toFixed(1)} %`);
ok(t > 0.95, `arbres reconnus : ${(t * 100).toFixed(1)} %`);
ok(l > 0.9, `végétation basse reconnue : ${(l * 100).toFixed(1)} %`);
ok(z > 0.9, `bruit sous le sol laissé non classé : ${(z * 100).toFixed(1)} %`);

// Terrain calculé sous un arbre (pas de sol visible) : proche du vrai.
const [tx, tz] = trees[1];
const err = Math.abs(groundAt(res.cloth, tx, tz) - terrain(tx, tz));
ok(err < 0.5, `terrain sous un houppier : écart ${err.toFixed(2)} m`);

// Indice de vert : les buissons verts restent, un muret gris de 1 m devient non classé.
const res2 = classifySplats(c, transform, cleanParams({ green: true }));
ok(rate(2, [2]) > 0.9 && rate(3, [3]) > 0.8, 'indice de vert : la végétation verte reste classée');
let trunk = 0, trunkNon = 0;
pts.forEach((q, i) => {
  if (q.truth === 3 && !q.green) {
    trunk++;
    if (res2.labels[i] === 0) trunkNon++;
  }
});
ok(trunkNon / trunk > 0.9, `indice de vert : les points gris hors sol passent en non classé (${trunkNon}/${trunk})`);

console.log(fails ? `${fails} échec(s)` : 'Tout est bon');
process.exit(fails ? 1 : 0);
