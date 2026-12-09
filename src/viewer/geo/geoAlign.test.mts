import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lambertToScene, sceneToLambert, solveGeo, type V3 } from './geoAlign.ts';

const k = 0.99905;
const truth = { origin: [607622.41, 6880166.79, 119.2] as V3, rotation: 23.5, scale: 1.012 };
const pts: V3[] = [
  [0, 0, 0],
  [40, 2, -10],
  [-25, 5, 30],
  [12, 8, 45],
  [-30, -1, -35],
];
const pairs = pts.map((p) => ({ source: p, target: sceneToLambert(truth, k, p) }));

test('aller-retour scène ↔ Lambert', () => {
  for (const p of pts) {
    const q = lambertToScene(truth, k, sceneToLambert(truth, k, p));
    p.forEach((x, i) => assert.ok(Math.abs(x - q[i]) < 1e-6));
  }
});

test('rotation de three.js : +90° envoie l’Est (+X) vers le Nord', () => {
  const l = sceneToLambert({ origin: [0, 0, 0], rotation: 90, scale: 1 }, 1, [1, 0, 0]);
  assert.ok(Math.abs(l[0]) < 1e-9 && Math.abs(l[1] - 1) < 1e-9);
  // Même chose que three.js : Ry(90°) envoie (1, 0, 0) en (0, 0, −1), c'est-à-dire au Nord.
});

test('calage exact retrouvé (sans bruit)', () => {
  const r = solveGeo(pairs, k, { rotation: 0, scale: 1 })!;
  assert.equal(r.mode, 'similarity');
  r.origin.forEach((x, i) => assert.ok(Math.abs(x - truth.origin[i]) < 1e-4, `origine ${i}`));
  assert.ok(Math.abs(r.rotation - truth.rotation) < 1e-3);
  assert.ok(Math.abs(r.scale - truth.scale) < 1e-5);
  assert.ok(r.rms < 1e-4);
});

test('bruit de 5 cm : écart moyen de l’ordre du bruit', () => {
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.1;
  const noisy = pairs.map((p) => ({ source: p.source, target: p.target.map((x) => x + rnd()) as V3 }));
  const r = solveGeo(noisy, k, { rotation: 0, scale: 1 })!;
  assert.ok(r.rms < 0.08, `rms ${r.rms}`);
  assert.ok(Math.abs(r.rotation - truth.rotation) < 0.2);
});

test('une paire : translation seule, rotation et échelle gardées', () => {
  const r = solveGeo(pairs.slice(1, 2), k, { rotation: 23.5, scale: 1.012 })!;
  assert.equal(r.mode, 'translation');
  r.origin.forEach((x, i) => assert.ok(Math.abs(x - truth.origin[i]) < 1e-4));
});

test('échelle bloquée : gardée, rotation calculée', () => {
  const r = solveGeo(pairs, k, { rotation: 0, scale: 1 }, { lockScale: true })!;
  assert.equal(r.scale, 1);
  assert.ok(Math.abs(r.rotation - truth.rotation) < 1e-3);
  assert.ok(r.rms > 0.1);
});

test('altitudes fausses : échelle et rotation intactes, seule la hauteur s’en ressent', () => {
  const off = pairs.map((p, i) => ({ source: p.source, target: [p.target[0], p.target[1], p.target[2] + [3, -1, 0, 4, -2][i]] as V3 }));
  const r = solveGeo(off, k, { rotation: 0, scale: 1 })!;
  assert.ok(Math.abs(r.scale - truth.scale) < 1e-5);
  assert.ok(Math.abs(r.rotation - truth.rotation) < 1e-3);
  assert.ok(r.residuals.every((x) => x.h < 1e-4));
});
