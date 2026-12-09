/** Tests Lambert 93 : `node src/viewer/geo/lambert93.test.mts`. */
import { fromLambert93, lambert93Scale, toLambert93 } from './lambert93.ts';

let fails = 0;
const ok = (cond: boolean, msg: string) => {
  console.log(`${cond ? 'OK ' : 'ÉCHEC'}  ${msg}`);
  if (!cond) fails++;
};

// Point de référence renvoyé par le géocodage de l'IGN (rue Notre-Dame-des-Champs, Paris).
const [x, y] = toLambert93(2.331512, 48.843025);
ok(Math.abs(x - 650938.34) < 0.5 && Math.abs(y - 6860538.5) < 0.5, `GPS → Lambert 93 : ${x.toFixed(2)} ${y.toFixed(2)} (IGN : 650938.34 6860538.50)`);
const [lon, lat] = fromLambert93(650938.34, 6860538.5);
ok(Math.abs(lon - 2.331512) < 1e-5 && Math.abs(lat - 48.843025) < 1e-5, `Lambert 93 → GPS : ${lon.toFixed(6)} ${lat.toFixed(6)}`);

// Aller-retour sur toute la France.
let worst = 0;
for (const [lo, la] of [[-4.5, 48.4], [7.7, 48.6], [3, 46.5], [9.4, 42.5], [-1.5, 43.5], [5.4, 43.3]]) {
  const [a, b] = toLambert93(lo, la);
  const [c, d] = fromLambert93(a, b);
  const [e, f] = toLambert93(c, d);
  worst = Math.max(worst, Math.hypot(e - a, f - b));
}
ok(worst < 1e-4, `aller-retour : écart maximal ${(worst * 1000).toFixed(3)} mm`);

// Origine de la projection : (3° E, 46,5° N) → (700 000, 6 600 000).
const [x0, y0] = toLambert93(3, 46.5);
ok(Math.abs(x0 - 700000) < 1e-3 && Math.abs(y0 - 6600000) < 1e-3, `origine de la projection : ${x0.toFixed(3)} ${y0.toFixed(3)}`);

// Facteur d'échelle : de −1 mm/m (vers 46,5° N) à environ +3 mm/m (extrême nord et sud).
const k46 = lambert93Scale(46.5), k51 = lambert93Scale(51), k42 = lambert93Scale(42);
ok(Math.abs(k46 - 0.999) < 2e-4 && k51 > 1.002 && k42 > 1.002, `facteur d'échelle : ${k46.toFixed(5)} (46,5°), ${k51.toFixed(5)} (51°), ${k42.toFixed(5)} (42°)`);
// Contrôle par différence finie : 1 m vers l'Est sur le parallèle.
const lat0 = 48.85, dLon = 1 / ((6378137 / Math.sqrt(1 - 0.00669438 * Math.sin((lat0 * Math.PI) / 180) ** 2)) * Math.cos((lat0 * Math.PI) / 180)) * (180 / Math.PI);
const [p1x, p1y] = toLambert93(2.35, lat0), [p2x, p2y] = toLambert93(2.35 + dLon, lat0);
ok(Math.abs(Math.hypot(p2x - p1x, p2y - p1y) - lambert93Scale(lat0)) < 1e-6, 'facteur d’échelle cohérent avec la projection');

console.log(fails ? `${fails} échec(s)` : 'Tout est bon');
process.exit(fails ? 1 : 0);
