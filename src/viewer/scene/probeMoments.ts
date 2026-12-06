import type { SunCycleDef } from '../config/scene-model';
import { cycleSun } from './sunCycle';

/**
 * MÉLANGE DES MOMENTS CAPTURÉS (sondes de lumière), selon l'heure.
 *
 * Les moments sont rangés sur le cercle des 24 h. Entre deux moments voisins A puis B, A reste
 * seul jusqu'au DÉBUT DU FONDU (poignée de A : `fade`, par défaut l'heure de A), puis la
 * lumière passe en douceur de A à B, qu'elle atteint à l'heure de B. Un moment seul éclaire
 * toute la journée.
 *
 * Heure de la lumière : celle de la scène quand le soleil suit le cycle de référence (celui
 * des captures). Sur un autre cycle (autre saison, autre trajectoire), l'heure du cycle de
 * référence où le soleil est à la même hauteur, dans le même sens (voir `equivalentHours`).
 */

export type MomentStop = { hour: number; fade?: number };

const smooth = (t: number) => t * t * (3 - 2 * t);
const wrap = (h: number) => ((h % 24) + 24) % 24;

/** Début du fondu de A (heure `ha`) vers B (heure `hb` ≥ ha, peut dépasser 24), borné à l'intervalle. */
export function fadeStart(ha: number, hb: number, fade?: number) {
  if (fade === undefined) return ha;
  let f = wrap(fade);
  while (f < ha - 1e-6) f += 24;
  return Math.min(Math.max(f, ha), hb);
}

/** Poids (somme 1) de chaque moment à l'heure h, ajoutés à `out`. */
function at(stops: readonly MomentStop[], h: number, out: number[], scale: number) {
  const order = stops
    .map((s, i) => ({ i, h: wrap(s.hour), fade: s.fade }))
    .sort((a, b) => a.h - b.h)
    .filter((s, k, l) => k === 0 || Math.abs(s.h - l[k - 1].h) > 1e-6);
  if (order.length === 1) return void (out[order[0].i] += scale);
  const x = wrap(h);
  // Intervalle [a, b) qui contient x (le dernier moment rejoint le premier le lendemain).
  let k = order.length - 1;
  for (let j = 0; j < order.length; j++) if (order[j].h <= x) k = j;
  const a = order[k];
  const b = order[(k + 1) % order.length];
  const ha = a.h;
  const hb = b.h > ha ? b.h : b.h + 24;
  const xx = x >= ha ? x : x + 24;
  const s = fadeStart(ha, hb, a.fade);
  const t = xx <= s || hb - s < 1e-6 ? 0 : smooth(Math.min(1, (xx - s) / (hb - s)));
  out[a.i] += scale * (1 - t);
  out[b.i] += scale * t;
}

/**
 * Poids (somme 1) de chaque moment. `up` / `down` : heures (cycle de référence) où le soleil est
 * à la hauteur actuelle en montant / en descendant ; `rising` : part du lever (0 à 1). Sur le
 * cycle de référence, passer l'heure de la scène aux deux.
 */
export function momentWeights(stops: readonly MomentStop[], up: number, down: number, rising: number) {
  const out = new Array<number>(stops.length).fill(0);
  if (!stops.length) return out;
  if (rising > 0) at(stops, up, out, rising);
  if (rising < 1) at(stops, down, out, 1 - rising);
  return out;
}

let memo: { key: string; el: Float32Array; lo: number; hi: number } | null = null;
const STEPS = 24 * 12;
/** Hauteur du soleil toutes les 5 min sur le cycle, heures du plus bas et du plus haut. */
function table(c: SunCycleDef) {
  const key = JSON.stringify(c);
  if (memo?.key === key) return memo;
  const el = new Float32Array(STEPS);
  let lo = 0;
  let hi = 0;
  for (let i = 0; i < STEPS; i++) {
    el[i] = cycleSun(c, (i * 24) / STEPS).elevation;
    if (el[i] < el[lo]) lo = i;
    if (el[i] > el[hi]) hi = i;
  }
  return (memo = { key, el, lo, hi });
}

/** Heure de la branche (de i0 à i1, sens croissant du temps) où le soleil passe à `e`, bornée. */
function along(el: Float32Array, i0: number, i1: number, e: number) {
  const n = (i1 - i0 + STEPS) % STEPS;
  const v = (k: number) => el[(i0 + k) % STEPS];
  const asc = v(n) >= v(0);
  if (asc ? e <= v(0) : e >= v(0)) return (i0 * 24) / STEPS;
  for (let k = 0; k < n; k++) {
    const p = v(k);
    const q = v(k + 1);
    if (asc ? e >= p && e <= q : e <= p && e >= q) return wrap(((i0 + k + (q !== p ? (e - p) / (q - p) : 0)) * 24) / STEPS);
  }
  return (i1 * 24) / STEPS;
}

/** Heures du cycle de référence où le soleil est à `elevation` en montant et en descendant. */
export function equivalentHours(c: SunCycleDef, elevation: number) {
  const { el, lo, hi } = table(c);
  return { up: along(el, lo, hi, elevation), down: along(el, hi, lo, elevation) };
}
