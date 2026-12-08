/**
 * Tests de splat-io : `node integrations/splat-io.test.mts [fichier.spz|.ply]`.
 * Aller-retour .ply (écriture → relecture identique), sous-ensemble, .spz synthétique
 * (versions 2 et 3, avec harmoniques) et, si présent, lecture d'un vrai fichier.
 */
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { bounds, decodeSpz, emptyCloud, readPly, readSplats, sigmoid, writePly } from './splat-io.ts';

let fails = 0;
const ok = (cond: boolean, msg: string) => {
  console.log(`${cond ? 'OK ' : 'ÉCHEC'}  ${msg}`);
  if (!cond) fails++;
};
const near = (a: number, b: number, eps: number) => Math.abs(a - b) <= eps;
const sameArr = (a: Float32Array, b: Float32Array) => a.length === b.length && a.every((v, i) => v === b[i]);

const dir = await mkdtemp(join(tmpdir(), 'splat-io-'));
try {
  // 1. Aller-retour .ply, degré 1.
  const n = 1000;
  const c = emptyCloud(n, 1);
  for (const arr of [c.positions, c.scales, c.rotations, c.opacities, c.colors, c.sh])
    for (let i = 0; i < arr.length; i++) arr[i] = Math.fround(Math.sin(i * 12.9898 + arr.length) * 43.7);
  const p = join(dir, 'a.ply');
  ok((await writePly(p, c)) === n, 'écriture .ply : 1000 splats');
  const r = await readPly(p);
  ok(r.count === n && r.shDegree === 1, 'relecture : nombre et degré');
  ok(
    sameArr(r.positions, c.positions) && sameArr(r.scales, c.scales) && sameArr(r.rotations, c.rotations) &&
      sameArr(r.opacities, c.opacities) && sameArr(r.colors, c.colors) && sameArr(r.sh, c.sh),
    'relecture : valeurs identiques au bit près',
  );

  // 2. Sous-ensemble (calque).
  const idx = [5, 7, 999];
  const ps = join(dir, 'b.ply');
  await writePly(ps, c, idx);
  const s = await readPly(ps);
  ok(s.count === 3 && s.positions[3 * 2 + 1] === c.positions[999 * 3 + 1] && s.sh[9 + 4] === c.sh[7 * 9 + 4], 'sous-ensemble écrit dans l’ordre');

  // 3. .spz synthétique : 2 splats, degré 1, versions 2 et 3.
  for (const version of [2, 3]) {
    const count = 2, frac = 12, sh = 9;
    const rotBytes = version >= 3 ? 4 : 3;
    const body = Buffer.alloc(16 + count * (9 + 1 + 3 + 3 + rotBytes + sh));
    body.writeUInt32LE(0x5053474e, 0);
    body.writeUInt32LE(version, 4);
    body.writeUInt32LE(count, 8);
    body[12] = 1;
    body[13] = frac;
    let o = 16;
    const pos = [1.5, -2.25, 3, -0.5, 0, 100];
    for (const v of pos) {
      const q = Math.round(v * (1 << frac)) & 0xffffff;
      body[o++] = q & 255; body[o++] = (q >> 8) & 255; body[o++] = (q >> 16) & 255;
    }
    body[o++] = 255; body[o++] = 51; // opacités 1 et 0,2
    body[o++] = 128; body[o++] = 255; body[o++] = 0; body[o++] = 0; body[o++] = 0; body[o++] = 0; // couleurs
    body[o++] = 160; body[o++] = 160; body[o++] = 160; body[o++] = 144; body[o++] = 144; body[o++] = 144; // échelles : 0 et −1
    if (version >= 3) {
      // Splat 0 : identité (w plus grand, indice 3, reste nul). Splat 1 : x = 1 (indice 0).
      body.writeUInt32LE((3 << 30) >>> 0, o); o += 4;
      body.writeUInt32LE((0 << 30) >>> 0, o); o += 4;
    } else {
      body[o++] = 128; body[o++] = 128; body[o++] = 128;
      body[o++] = 255; body[o++] = 128; body[o++] = 128;
    }
    // Harmoniques : splat 0, coefficient 1 (k=1), canal V (d=1) = 192 → 0,5 ; le reste à 128.
    for (let i = 0; i < count * sh; i++) body[o + i] = 128;
    body[o + 1 * 3 + 1] = 192;
    const cl = decodeSpz(gzipSync(body));
    ok(cl.count === 2 && cl.shDegree === 1, `spz v${version} : en-tête`);
    ok(pos.every((v, i) => near(cl.positions[i], v, 1e-6)), `spz v${version} : positions`);
    ok(near(sigmoid(cl.opacities[1]), 0.2, 1e-4) && sigmoid(cl.opacities[0]) > 0.999, `spz v${version} : opacités`);
    ok(near(cl.scales[0], 0, 1e-9) && near(cl.scales[3], -1, 1e-9), `spz v${version} : échelles (log)`);
    ok(near(cl.colors[1], (1 - 0.5) / 0.15, 1e-6), `spz v${version} : couleur f_dc`);
    const w0 = cl.rotations[0], x1 = cl.rotations[5];
    ok(near(w0, 1, 0.01) && near(Math.abs(x1), 1, 0.01), `spz v${version} : rotations (w, x, y, z)`);
    // Canal par canal : f_rest[d * 3 + k] → d = 1, k = 1 → 4.
    ok(near(cl.sh[4], 0.5, 1e-9) && cl.sh.filter((v) => v !== 0).length === 1, `spz v${version} : harmoniques canal par canal`);
  }

  // 4. Vrai fichier.
  const real = process.argv[2] ?? 'public/projects/domaine-du-grand-charme/models/drone_cloud.spz';
  if (existsSync(real)) {
    const t = performance.now();
    const cl = await readSplats(real);
    const ms = Math.round(performance.now() - t);
    const b = bounds(cl);
    let opaq = 0;
    for (let i = 0; i < cl.count; i++) opaq += sigmoid(cl.opacities[i]);
    let qerr = 0;
    for (let i = 0; i < cl.count; i++) {
      const [w, x, y, z] = cl.rotations.subarray(i * 4, i * 4 + 4);
      qerr = Math.max(qerr, Math.abs(Math.hypot(w, x, y, z) - 1));
    }
    console.log(`     ${real} : ${cl.count} splats, degré ${cl.shDegree}, ${ms} ms`);
    console.log(`     boîte min ${b.min.map((v) => v.toFixed(2))} max ${b.max.map((v) => v.toFixed(2))}, opacité moyenne ${(opaq / cl.count).toFixed(3)}`);
    ok(cl.count > 0 && Number.isFinite(b.min[0]) && qerr < 0.01, 'fichier réel lu (positions finies, quaternions unitaires)');
    const out = join(dir, 'reel.ply');
    await writePly(out, cl);
    const back = await readPly(out);
    ok(back.count === cl.count && sameArr(back.positions, cl.positions) && sameArr(back.opacities, cl.opacities), 'fichier réel : aller-retour .ply');
    if (process.env.KEEP_PLY) {
      await writePly(process.env.KEEP_PLY, cl);
      console.log(`     .ply gardé : ${process.env.KEEP_PLY}`);
    }
  } else console.log(`     (pas de fichier réel : ${real})`);
} finally {
  await rm(dir, { recursive: true, force: true });
}
console.log(fails ? `${fails} échec(s)` : 'Tout est bon');
process.exit(fails ? 1 : 0);
