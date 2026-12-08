// Test manuel (node src/viewer/editor/align.test.mts) : placement connu retrouvé à partir de paires.
import { Euler, MathUtils, Quaternion, Vector3 } from 'three';
import { solveAlignment, type AlignPair, type V3 } from './align.ts';
const ok = (c: boolean, m: string) => { if (!c) { console.error('ÉCHEC', m); process.exitCode = 1; } else console.log('ok', m); };

const truth = { position: [12.5, -3.2, 40] as V3, rotation: [4, -37, 2.5] as V3, scale: 1.08 };
const [rx, ry, rz] = truth.rotation.map((d) => MathUtils.degToRad(d));
const q = new Quaternion().setFromEuler(new Euler(rx, ry, rz, 'XYZ'));
const place = (p: V3): V3 => new Vector3(...p).applyQuaternion(q).multiplyScalar(truth.scale).add(new Vector3(...truth.position)).toArray() as V3;
const src: V3[] = [[0, 0, 0], [10, 1, 2], [-4, 3, 8], [5, -1, -6], [2, 6, 1]];
const pairs: AlignPair[] = src.map((s) => ({ source: s, target: place(s) }));
const start = { rotation: [0, 0, 0] as V3, scale: 1 };

const r = solveAlignment(pairs, start)!;
console.log(JSON.stringify(r));
ok(r.mode === 'free', '5 paires : rotation libre');
ok(r.rms < 1e-6, `écart nul (${r.rms.toExponential(2)})`);
ok(Math.abs(r.scale - truth.scale) < 1e-6, 'échelle retrouvée');
ok(r.position.every((x, i) => Math.abs(x - truth.position[i]) < 1e-3), 'position retrouvée');
ok(r.rotation.every((x, i) => Math.abs(x - truth.rotation[i]) < 1e-3), 'rotation retrouvée');

// Bruit de 2 cm : écart moyen de l'ordre du bruit.
const noisy = pairs.map((p, i) => ({ ...p, target: p.target.map((x, k) => x + (((i * 7 + k * 3) % 5) - 2) * 0.01) as V3 }));
const n = solveAlignment(noisy, start)!;
ok(n.rms < 0.03, `bruit 2 cm → écart ${(n.rms * 100).toFixed(1)} cm`);

// 1 paire : translation seule, rotation et échelle actuelles gardées.
const one = solveAlignment([{ source: [1, 2, 3], target: [11, 2, 3] }], { rotation: [0, 90, 0], scale: 2 })!;
ok(one.mode === 'translation' && one.scale === 2 && Math.abs(one.rotation[1] - 90) < 1e-6, '1 paire : rotation et échelle gardées');
ok(one.residuals[0] < 1e-9, '1 paire : point posé sur sa cible');

// 2 paires : échelle + lacet, verticale gardée.
const qy = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), MathUtils.degToRad(30));
const two = [[0, 0, 0], [10, 0, 0]].map((s) => ({ source: s as V3, target: new Vector3(...(s as V3)).applyQuaternion(qy).multiplyScalar(1.5).add(new Vector3(5, 1, 5)).toArray() as V3 }));
const t2 = solveAlignment(two, start)!;
ok(t2.mode === 'vertical' && Math.abs(t2.scale - 1.5) < 1e-6 && Math.abs(t2.rotation[1] - 30) < 1e-4 && Math.abs(t2.rotation[0]) < 1e-6, '2 paires : échelle 1,5 et lacet 30°');
ok(t2.rms < 1e-6, '2 paires : écart nul');

// 3 paires alignées : traitées comme 2 (pas de rotation arbitraire autour de la ligne).
const line = [[0, 0, 0], [5, 0, 0], [10, 0, 0]].map((s) => ({ source: s as V3, target: [s[0] + 1, 0, 0] as V3 }));
ok(solveAlignment(line, start)!.mode === 'vertical', '3 paires alignées : comme 2 paires');
