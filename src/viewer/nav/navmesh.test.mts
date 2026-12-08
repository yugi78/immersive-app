// Test manuel (node src/viewer/nav/navmesh.test.mts) : couloir en L, zone avec trou, deux zones raccordées.
import { buildNavMesh } from './navmesh.ts';
const ok = (c: boolean, m: string) => { if (!c) { console.error('ÉCHEC', m); process.exitCode = 1; } else console.log('ok', m); };
// L : de (0,0) à (10,0) puis monte à (10,10) ; largeur 2. Hauteur y = x/10 (pente).
const L = buildNavMesh({ zones: [{ id: 'l', outline: [[0,0,0],[12,1.2,0],[12,1.2,12],[10,1,12],[10,1,2],[0,0,2]] }] });
const p = L.findPath([1, 0, 1], [11, 0, 11])!;
console.log(JSON.stringify(p.map((q) => q.map((v) => +v.toFixed(2)))));
ok(!!p && p.length >= 3, 'chemin trouvé avec un coin');
ok(p.some((q) => Math.abs(q[0] - 10) < 1e-6 && Math.abs(q[2] - 2) < 1e-6), 'passe par le coin intérieur (10, 2)');
ok(Math.abs(p[0][1] - 0.1) < 1e-6, 'hauteur de départ interpolée');
const len = p.slice(1).reduce((s, q, i) => s + Math.hypot(q[0] - p[i][0], q[2] - p[i][2]), 0);
ok(Math.abs(len - (Math.hypot(9, 1) + Math.hypot(1, 9))) < 1e-6, `longueur minimale (${len.toFixed(3)})`);
// Trou : carré 0..10 avec obstacle 3..7 ; chemin d'un côté à l'autre contourne.
const H = buildNavMesh({ zones: [{ id: 'h', outline: [[0,0,0],[10,0,0],[10,0,10],[0,0,10]], holes: [[[3,0,3],[7,0,3],[7,0,7],[3,0,7]]] }] });
const q = H.findPath([5, 0, 1], [5, 0, 9])!;
console.log(JSON.stringify(q));
ok(q.every((pt) => !(pt[0] > 3.001 && pt[0] < 6.999 && pt[2] > 3.001 && pt[2] < 6.999)), 'contourne le trou');
ok(q.some((pt) => (Math.abs(pt[0] - 3) < 1e-6 || Math.abs(pt[0] - 7) < 1e-6)), 'passe par un coin du trou');
// Deux zones partageant une arête (sommets communs).
const Z = buildNavMesh({ zones: [{ id: 'a', outline: [[0,0,0],[5,0,0],[5,0,5],[0,0,5]] }, { id: 'b', outline: [[5,0,0],[10,0,0],[10,0,5],[5,0,5]] }] });
const r = Z.findPath([1, 0, 1], [9, 0, 4]);
ok(!!r && r.length >= 2, 'zones raccordées');
// Clic hors du maillage : ramené au bord.
const s = H.findPath([5, 0, 1], [5, 0, 20])!;
ok(Math.abs(s.at(-1)![2] - 10) < 1e-6, 'arrivée hors zone ramenée au bord');
// Zones disjointes : pas de chemin.
const D = buildNavMesh({ zones: [{ id: 'a', outline: [[0,0,0],[2,0,0],[2,0,2]] }, { id: 'b', outline: [[5,0,0],[7,0,0],[7,0,2]] }] });
ok(D.findPath([1.5, 0, 0.5], [6.5, 0, 0.5]) === null, 'zones séparées : pas de chemin');
