import { Color, MathUtils } from 'three';
import { DEFAULT_SKY_LIGHT_RAMP, type SkyLightRampDef, type SunCycleDef } from '../config/scene-model';
import { cycleSun } from './sunCycle';

/**
 * LUMIÈRE UNIE DU CIEL, en dégradé selon la hauteur du soleil (mode « ramp »).
 *
 * Étapes, du bas vers le haut : nuit (nightElevation) → horizon (0° : lever ou coucher) →
 * lumière dorée (goldenElevation) → plein jour (dayElevation). Entre deux étapes, courbe douce
 * et monotone (voir pchip), en espace linéaire (comme la lumière). À l'horizon, la couleur est celle du lever
 * quand le soleil monte, du coucher quand il descend ; près du point le plus haut (ou le plus
 * bas) de sa course, les deux se mélangent sans saut.
 */

export const fullRamp = (r?: Partial<SkyLightRampDef>): SkyLightRampDef => ({ ...DEFAULT_SKY_LIGHT_RAMP, ...r });

const b = new Color();

/**
 * Part du lever (0 : coucher, 1 : lever) selon la pente de la course (°/h) : nette dès que
 * le soleil monte ou descend franchement, moitié-moitié quand il plafonne.
 */
export const risingWeight = (slope: number) => MathUtils.clamp(0.5 + slope / 4, 0, 1);

/** Pente de la course du soleil (°/h) à l'heure h ; sans cycle (soleil fixe) : 0. */
export function sunSlope(c: SunCycleDef | null, hour: number) {
  if (!c) return 0;
  return (cycleSun(c, hour + 0.1).elevation - cycleSun(c, hour - 0.1).elevation) / 0.2;
}

const xs = [0, 0, 0, 0];
const ys = [0, 0, 0, 0];
const keys = [new Color(), new Color(), new Color(), new Color()];
const chans = ['r', 'g', 'b'] as const;
/**
 * Interpolation monotone (PCHIP) entre les étapes : courbe sans angle (pas de changement
 * brusque d'allure en passant une étape) et sans dépassement (jamais plus clair ou plus
 * sombre que les étapes voisines). Pente nulle à la nuit et au plein jour : on y entre en
 * douceur.
 */
function pchip(x: number) {
  let k = 0;
  while (k < 2 && x > xs[k + 1]) k++;
  const slope = (i: number) => (ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]);
  const tangent = (i: number) => {
    if (i === 0 || i === 3) return 0;
    const d0 = slope(i - 1);
    const d1 = slope(i);
    if (d0 * d1 <= 0) return 0;
    const h0 = xs[i] - xs[i - 1];
    const h1 = xs[i + 1] - xs[i];
    const w1 = 2 * h1 + h0;
    const w2 = h1 + 2 * h0;
    return (w1 + w2) / (w1 / d0 + w2 / d1);
  };
  const h = xs[k + 1] - xs[k];
  const t = (x - xs[k]) / h;
  const t2 = t * t;
  const t3 = t2 * t;
  return (2 * t3 - 3 * t2 + 1) * ys[k] + (t3 - 2 * t2 + t) * h * tangent(k) + (-2 * t3 + 3 * t2) * ys[k + 1] + (t3 - t2) * h * tangent(k + 1);
}

/** Couleur de la lumière (espace linéaire) pour une hauteur du soleil (°) et une part du lever. */
export function rampColor(r: SkyLightRampDef, elevation: number, rising: number, out = new Color()) {
  xs[0] = Math.min(r.nightElevation, -0.01);
  xs[1] = 0;
  xs[2] = Math.max(r.goldenElevation, 0.01);
  xs[3] = Math.max(r.dayElevation, xs[2] + 0.01);
  if (elevation <= xs[0]) return out.set(r.night);
  if (elevation >= xs[3]) return out.set(r.day);
  keys[0].set(r.night);
  keys[1].set(r.sunset).lerp(b.set(r.sunrise), rising);
  keys[2].set(r.golden);
  keys[3].set(r.day);
  for (const c of chans) {
    for (let i = 0; i < 4; i++) ys[i] = keys[i][c];
    out[c] = Math.max(pchip(elevation), 0);
  }
  return out;
}

/** Couleur à l'heure h sur un cycle (back-office : aperçu du dégradé sur 24 h). */
export function rampColorAt(r: SkyLightRampDef, c: SunCycleDef, hour: number, out = new Color()) {
  return rampColor(r, cycleSun(c, hour).elevation, risingWeight(sunSlope(c, hour)), out);
}

/**
 * Heures où le soleil franchit chaque étape (repères du back-office), sur 24 h : montée
 * (nuit, lever, doré, jour) puis descente (jour, doré, coucher, nuit). Étape jamais
 * atteinte (jour polaire, soleil trop bas) : absente.
 */
export function rampMarkers(r: SkyLightRampDef, c: SunCycleDef) {
  const keys: { key: keyof SkyLightRampDef; el: number }[] = [
    { key: 'nightElevation', el: r.nightElevation },
    { key: 'sunrise', el: 0 },
    { key: 'goldenElevation', el: r.goldenElevation },
    { key: 'dayElevation', el: r.dayElevation },
  ];
  const out: { hour: number; step: 'night' | 'sunrise' | 'golden' | 'day' | 'sunset'; rising: boolean }[] = [];
  const step = 1 / 30;
  let prev = cycleSun(c, 0).elevation;
  for (let h = step; h <= 24 + 1e-9; h += step) {
    const el = cycleSun(c, h).elevation;
    for (const k of keys) {
      const up = prev < k.el && el >= k.el;
      const down = prev >= k.el && el < k.el;
      if (!up && !down) continue;
      const at = h - step * ((el - k.el) / (el - prev));
      const name = k.key === 'nightElevation' ? 'night' : k.key === 'sunrise' ? (up ? 'sunrise' : 'sunset') : k.key === 'goldenElevation' ? 'golden' : 'day';
      out.push({ hour: ((at % 24) + 24) % 24, step: name, rising: up });
    }
    prev = el;
  }
  return out.sort((x, y) => x.hour - y.hour);
}
