import type { SunCycleDef } from '../config/scene-model';
import { cycleSun } from './sunCycle';

/**
 * MÉLANGE DES MOMENTS CAPTURÉS (sondes de lumière), selon l'heure.
 *
 * Les moments sont rangés sur le cercle des 24 h. Entre deux moments voisins A puis B, la
 * lumière passe en douceur de A (à son heure) à B (à la sienne). La POIGNÉE de l'intervalle
 * (`fade` de A, par défaut au milieu) est le point de passage, moitié A, moitié B, comme le
 * losange entre deux couleurs d'un dégradé : rapprochée de B, A domine plus longtemps et le
 * passage se fait tard ; rapprochée de A, l'inverse. La DURÉE du fondu (`fadeSpan` de A, part
 * de 0 à 1, par défaut 1 : tout l'intervalle) le resserre autour du passage, des deux côtés en
 * proportion : A seul plus longtemps avant, B seul plus tôt après. Un moment seul éclaire toute
 * la journée.
 *
 * Heure de la lumière : celle de la scène quand le soleil suit le cycle de référence (celui
 * des captures). Sur un autre cycle (autre saison, autre trajectoire), l'heure du cycle de
 * référence où le soleil est à la même hauteur, dans le même sens (voir `equivalentHours`).
 */

export type MomentStop = { hour: number; fade?: number; fadeSpan?: number };

const smooth = (t: number) => t * t * (3 - 2 * t);
const wrap = (h: number) => ((h % 24) + 24) % 24;

/** Part de l'intervalle où la poignée reste au moins de chaque moment. */
const EDGE = 0.04;
/**
 * Point de passage (heure) de A (heure `ha`) à B (heure `hb` > ha, peut dépasser 24) : la
 * poignée `fade`, bornée à l'intervalle ; par défaut, au milieu.
 */
export function fadeMid(ha: number, hb: number, fade?: number) {
  const lo = ha + (hb - ha) * EDGE;
  const hi = hb - (hb - ha) * EDGE;
  if (fade === undefined) return (ha + hb) / 2;
  let f = wrap(fade);
  while (f < ha - 1e-6) f += 24;
  return Math.min(Math.max(f, lo), hi);
}

/** Plus petite durée du fondu (part de l'intervalle). */
export const MIN_SPAN = 0.05;
/**
 * Fondu de A à B : début, passage et fin (heures, de `ha` à `hb`). `span` : part de l'intervalle
 * gardée autour du passage (même proportion avant et après).
 */
export function fadeWindow(ha: number, hb: number, fade?: number, span?: number) {
  const mid = fadeMid(ha, hb, fade);
  const k = span === undefined ? 1 : Math.min(1, Math.max(MIN_SPAN, span));
  return { start: mid - k * (mid - ha), mid, end: mid + k * (hb - mid) };
}

/** Poids (somme 1) de chaque moment à l'heure h, ajoutés à `out`. */
function at(stops: readonly MomentStop[], h: number, out: number[], scale: number) {
  const order = stops
    .map((s, i) => ({ i, h: wrap(s.hour), fade: s.fade, span: s.fadeSpan }))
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
  // Courbe du dégradé sur la fenêtre du fondu : moitié-moitié au point de passage (biais de
  // puissance), douce aux deux bouts ; A seul avant, B seul après.
  const w = fadeWindow(ha, hb, a.fade, a.span);
  const m = (w.mid - w.start) / (w.end - w.start);
  const u = Math.min(1, Math.max(0, (xx - w.start) / (w.end - w.start)));
  const t = smooth(Math.pow(u, Math.log(0.5) / Math.log(m)));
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
