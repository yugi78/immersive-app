import { Color, MathUtils, Vector3 } from 'three';
import type { PointLightDef, SunCycleDef, TimelineDef, TimelineTarget, TimelineValues } from '../config/scene-model';
import { cycleSun, mixCycles, sameCycle } from './sunCycle';

/**
 * HEURE DE LA SCÈNE et TIMELINES JOUR / NUIT.
 *
 * Une timeline est une suite d'états nommés sur 24 h (cycle). À l'heure h, chaque élément
 * piloté prend la valeur interpolée entre les deux états qui l'encadrent :
 * - couleurs mélangées en espace linéaire (pas de teintes ternes à mi-chemin) ;
 * - soleil : direction interpolée sur la sphère (azimut et hauteur ensemble, sans tour
 *   par le mauvais côté) ;
 * - nombres : linéaire, avec un adoucissement aux états (smoothstep).
 * Les valeurs ne sont recalculées que quand l'heure (ou une timeline) change, jamais à
 * chaque image sinon ; l'ombre suit, à cadence limitée (scene/shadows.ts).
 *
 * L'heure change en douceur (setHour avec une durée), par le chemin le plus court sur 24 h.
 */

/** Propriétés pilotables par type d'élément (et leurs bornes de lecture). */
export const DRIVEN: Record<string, string[]> = {
  environment: ['intensity', 'tint', 'rotation'],
  // Direction du soleil : jamais par état, elle vient du cycle (scene/sunCycle.ts).
  sun: ['color', 'intensity', 'twilight', 'moonColor', 'moonIntensity'],
  pl: ['color', 'intensity', 'range'],
  mat: ['exposure', 'emissive', 'emissiveIntensity'],
  // Rendu : exposition, bloom, brume (et fond, de la couleur de la brume).
  render: ['exposure', 'bloomStrength', 'bloomThreshold', 'mistColor', 'mistStart', 'mistEnd'],
};
export const kindOf = (target: TimelineTarget) => (target.startsWith('pl:') ? 'pl' : target.startsWith('mat:') ? 'mat' : target);

export interface TimeSinks {
  /** Valeurs actuelles (non pilotées) d'un élément : base des propriétés non enregistrées. */
  read(target: TimelineTarget): TimelineValues | null;
  /** Applique des valeurs à un élément (à chaud). */
  write(target: TimelineTarget, values: TimelineValues): void;
}

const wrap = (h: number) => ((h % 24) + 24) % 24;
const ca = new Color();
const cb = new Color();
const da = new Vector3();
const db = new Vector3();
const dirOf = (az: number, el: number, out: Vector3) => {
  const a = MathUtils.degToRad(az);
  const e = MathUtils.degToRad(el);
  return out.set(Math.cos(e) * Math.sin(a), Math.sin(e), Math.cos(e) * Math.cos(a));
};

/** Mélange de deux jeux de valeurs (t déjà adouci). */
function mix(a: TimelineValues, b: TimelineValues, t: number): TimelineValues {
  const out: TimelineValues = { ...a, ...b };
  for (const k of Object.keys(out)) {
    const x = a[k];
    const y = b[k];
    if (x === undefined || y === undefined) continue;
    if (typeof x === 'string' && typeof y === 'string') {
      // Hex sRGB → linéaire (three convertit), mélange, retour en hex sRGB.
      out[k] = `#${ca.set(x).lerp(cb.set(y), t).getHexString()}`;
    } else if (typeof x === 'number' && typeof y === 'number') out[k] = x + (y - x) * t;
  }
  // Soleil : direction sur la sphère (slerp), puis retour en azimut / hauteur.
  if (typeof a.azimuth === 'number' && typeof b.azimuth === 'number' && typeof a.elevation === 'number' && typeof b.elevation === 'number') {
    dirOf(a.azimuth, a.elevation, da);
    dirOf(b.azimuth, b.elevation, db);
    const angle = da.angleTo(db);
    if (angle > Math.PI - 0.05) {
      // Directions (presque) opposées, ex. −90° → +90° : le chemin sur la sphère n'est pas
      // défini. Hauteur interpolée simplement, azimut par le plus court.
      let dAz = (((b.azimuth - a.azimuth) % 360) + 540) % 360 - 180;
      if (Math.abs(dAz) < 1e-6) dAz = 0;
      out.azimuth = a.azimuth + dAz * t;
      out.elevation = a.elevation + (b.elevation - a.elevation) * t;
    } else if (angle > 1e-4) {
      const s = Math.sin(angle);
      const d = da.multiplyScalar(Math.sin((1 - t) * angle) / s).add(db.multiplyScalar(Math.sin(t * angle) / s));
      out.azimuth = MathUtils.radToDeg(Math.atan2(d.x, d.z));
      out.elevation = MathUtils.radToDeg(Math.asin(MathUtils.clamp(d.y, -1, 1)));
    }
  }
  return out;
}

/** Valeurs d'un élément à l'heure h selon une timeline (null : aucun état ne le renseigne). */
export function evaluate(tl: TimelineDef, target: TimelineTarget, hour: number): TimelineValues | null {
  const keys = tl.keys.filter((k) => k.values[target]).sort((x, y) => x.hour - y.hour);
  if (!keys.length) return null;
  if (keys.length === 1) return { ...keys[0].values[target] };
  const h = wrap(hour);
  // État précédent (le dernier à h ou avant, sinon le dernier de la veille) et suivant.
  let i = keys.length - 1;
  for (let k = 0; k < keys.length; k++) if (keys[k].hour <= h) i = k;
  const prev = keys[i];
  const next = keys[(i + 1) % keys.length];
  const span = wrap(next.hour - prev.hour) || 24;
  const t = MathUtils.clamp(wrap(h - prev.hour) / span, 0, 1);
  return mix(prev.values[target], next.values[target], t * t * (3 - 2 * t));
}

export function createTimeOfDay(sinks: TimeSinks, initial: { timelines?: TimelineDef[]; hour: number; enabled?: boolean }) {
  let timelines: TimelineDef[] = structuredClone(initial.timelines ?? []);
  // Jour / nuit coupé : rien n'est piloté. Valeurs fixes de chaque élément gardées avant sa
  // première écriture, rendues quand on coupe (back-office).
  let enabled = initial.enabled !== false;
  const base = new Map<TimelineTarget, TimelineValues>();
  const write = (target: TimelineTarget, v: TimelineValues) => {
    if (!base.has(target)) {
      const cur = sinks.read(target);
      if (cur) {
        const keep = [...(DRIVEN[kindOf(target)] ?? []), ...(target === 'sun' ? ['azimuth', 'elevation'] : [])];
        base.set(target, structuredClone(Object.fromEntries(Object.entries(cur).filter(([k, x]) => keep.includes(k) && x !== undefined))));
      }
    }
    sinks.write(target, v);
  };
  let hour = wrap(initial.hour);
  let anim: { from: number; delta: number; t: number; ms: number } | null = null;
  let dirty = true;
  // Cycle du soleil (null : position fixe) et son changement en cours.
  let cycle: SunCycleDef | null = null;
  let cycleAnim: { from: SunCycleDef; to: SunCycleDef; t: number; ms: number } | null = null;
  const listeners = new Set<(h: number) => void>();

  /** Timeline qui pilote un élément (la première qui le déclare). */
  const driverOf = (target: TimelineTarget) => timelines.find((t) => t.targets.includes(target)) ?? null;

  /** Éléments à réappliquer seuls à la prochaine image (sans toucher aux autres). */
  const partial = new Set<TimelineTarget>();

  function apply(only?: ReadonlySet<TimelineTarget>) {
    if (!only) dirty = false;
    if (!enabled) return;
    for (const tl of timelines)
      for (const target of tl.targets) {
        if (only && !only.has(target)) continue;
        if (driverOf(target) !== tl) continue;
        const v = evaluate(tl, target, hour);
        if (!v) continue;
        // Anciennes timelines : la direction du soleil enregistrée dans un état est ignorée.
        if (target === 'sun') {
          delete v.azimuth;
          delete v.elevation;
        }
        write(target, v);
      }
    // Soleil sur son cycle : la direction suit l'heure.
    if (cycle && (!only || only.has('sun'))) write('sun', cycleSun(cycle, hour));
  }

  return {
    get hour() {
      return hour;
    },
    /** Change l'heure : immédiatement (ms = 0) ou en douceur, par le plus court chemin sur 24 h. */
    setHour(h: number, ms = 0) {
      const target = wrap(h);
      if (ms <= 0) {
        anim = null;
        if (target !== hour) {
          hour = target;
          dirty = true;
        }
        return;
      }
      let delta = wrap(target - hour);
      if (delta > 12) delta -= 24;
      if (Math.abs(delta) < 1e-4) return;
      anim = { from: hour, delta, t: 0, ms };
    },
    /** Changement d'heure en cours. */
    get animating() {
      return !!anim || !!cycleAnim;
    },
    get timelines(): readonly TimelineDef[] {
      return timelines;
    },
    setTimelines(list: TimelineDef[]) {
      timelines = structuredClone(list);
      dirty = true;
    },
    /** Timeline qui pilote un élément (null aussi quand le jour / nuit est coupé). */
    driverOf: (target: TimelineTarget) => (enabled ? driverOf(target) : null),
    get enabled() {
      return enabled;
    },
    /** Active ou coupe le jour / nuit ; coupé, chaque élément reprend sa valeur fixe. */
    setEnabled(on: boolean) {
      if (on === enabled) return;
      enabled = on;
      if (!on) for (const [t, v] of base) sinks.write(t, v);
      base.clear();
      dirty = true;
    },
    /**
     * Cycle du soleil : immédiatement (ms = 0) ou en douceur depuis le cycle actuel ;
     * null : position fixe (réglée à la main).
     */
    setCycle(next: SunCycleDef | null, ms = 0) {
      const target = cycleAnim?.to ?? cycle;
      if (sameCycle(target, next)) return;
      if (!next || !cycle || ms <= 0) {
        cycleAnim = null;
        cycle = next ? structuredClone(next) : null;
      } else cycleAnim = { from: structuredClone(cycle), to: structuredClone(next), t: 0, ms };
      dirty = true;
    },
    /** Cycle affiché (pendant un changement : le mélange en cours). */
    get cycle(): Readonly<SunCycleDef> | null {
      return cycle;
    },
    /** Valeurs actuelles d'un élément, prêtes à enregistrer dans un état. */
    capture(target: TimelineTarget): TimelineValues | null {
      const v = sinks.read(target);
      if (!v) return null;
      const keep = DRIVEN[kindOf(target)] ?? [];
      return Object.fromEntries(Object.entries(v).filter(([k, x]) => keep.includes(k) && x !== undefined));
    },
    /**
     * Réapplique les timelines à la prochaine image (après un changement de réglage) : toutes,
     * ou seulement celle d'un élément (les réglages en cours des autres ne sont pas écrasés).
     */
    invalidate(target?: TimelineTarget) {
      if (target) partial.add(target);
      else dirty = true;
    },
    onChange(l: (h: number) => void) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    /** Chaque image : avance le changement d'heure ; applique seulement si l'heure a changé. */
    update(dt: number) {
      if (anim) {
        anim.t = Math.min(1, anim.t + (dt * 1000) / anim.ms);
        const e = anim.t * anim.t * (3 - 2 * anim.t);
        hour = wrap(anim.from + anim.delta * e);
        dirty = true;
        if (anim.t >= 1) anim = null;
      }
      if (cycleAnim) {
        cycleAnim.t = Math.min(1, cycleAnim.t + (dt * 1000) / cycleAnim.ms);
        const e = cycleAnim.t * cycleAnim.t * (3 - 2 * cycleAnim.t);
        cycle = mixCycles(cycleAnim.from, cycleAnim.to, e);
        dirty = true;
        if (cycleAnim.t >= 1) cycleAnim = null;
      }
      if (!dirty) {
        if (partial.size) {
          apply(partial);
          partial.clear();
        }
        return;
      }
      partial.clear();
      apply();
      for (const l of listeners) l(hour);
    },
  };
}
export type TimeOfDay = ReturnType<typeof createTimeOfDay>;

/** Remplace les valeurs pilotées d'une lumière ponctuelle dans une liste. */
export function patchPointLight(list: readonly PointLightDef[], id: string, v: TimelineValues): PointLightDef[] {
  return list.map((l) => (l.id === id ? { ...l, ...(v as Partial<PointLightDef>) } : l));
}

/** Heure lisible : 18.5 → « 18 h 30 ». */
export const formatHour = (h: number) => {
  const m = Math.round(wrap(h) * 60) % (24 * 60);
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`;
};
