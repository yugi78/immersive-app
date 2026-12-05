import { useMemo, useState } from 'react';
import { Color } from 'three';
import type { SkyLightRampDef, SunCycleDef } from '../viewer/config/scene-model';
import { formatHour } from '../viewer/scene/timeOfDay';
import { fullRamp, rampColor, rampColorAt, rampMarkers } from '../viewer/scene/skyLightRamp';
import { Slider } from './fields';

/**
 * DÉGRADÉ DE LA LUMIÈRE DU CIEL (mode « ramp ») : barre de 24 h, de minuit à minuit, avec la
 * couleur de la lumière à chaque heure. Les repères ne se déplacent pas à la main : ils sont
 * placés là où le soleil atteint chaque étape (hauteur), donc suivent le cycle du soleil
 * (lever, coucher, décalage d'heure). Cliquer sur un repère (ou une étape dessous) règle sa
 * couleur et, pour la nuit, la lumière dorée et le plein jour, la hauteur du soleil.
 */
type Step = 'night' | 'sunrise' | 'golden' | 'day' | 'sunset';
const STEPS: { step: Step; label: string; el?: 'nightElevation' | 'goldenElevation' | 'dayElevation'; min?: number; max?: number }[] = [
  { step: 'night', label: 'Nuit', el: 'nightElevation', min: -30, max: -0.5 },
  { step: 'sunrise', label: 'Lever' },
  { step: 'golden', label: 'Lumière dorée', el: 'goldenElevation', min: 0.5, max: 45 },
  { step: 'day', label: 'Jour', el: 'dayElevation', min: 2, max: 60 },
  { step: 'sunset', label: 'Coucher' },
];

const c = new Color();
/** Couleur affichable (sRGB) d'une couleur de lumière (linéaire). */
const css = (lin: Color) => `#${lin.getHexString()}`;

export function SkyLightRampField({ ramp, cycle, hour, onChange }: { ramp?: Partial<SkyLightRampDef>; cycle: SunCycleDef | null; hour: number; onChange: (r: Partial<SkyLightRampDef>) => void }) {
  const r = fullRamp(ramp);
  const [sel, setSel] = useState<Step>('day');
  const key = JSON.stringify([r, cycle]);
  const { gradient, markers } = useMemo(() => {
    if (!cycle) return { gradient: '', markers: [] };
    const stops: string[] = [];
    for (let i = 0; i <= 96; i++) stops.push(`${css(rampColorAt(r, cycle, i / 4, c))} ${((i / 96) * 100).toFixed(2)}%`);
    return { gradient: `linear-gradient(to right, ${stops.join(', ')})`, markers: rampMarkers(r, cycle) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const info = STEPS.find((s) => s.step === sel)!;
  const set = (patch: Partial<SkyLightRampDef>) => onChange({ ...ramp, ...patch });
  const fixed = !cycle ? css(rampColor(r, 45, 0.5, c)) : '';

  return (
    <div className="bo-field bo-ramp">
      <span className="bo-field__label">Dégradé de la lumière sur 24 h</span>
      <span className="bo-field__hint">
        Repères placés par la hauteur du soleil : ils suivent le cycle (lever, coucher, décalage d’heure) et ne se déplacent pas à la main. Couleurs
        multipliées par l’Intensité.
      </span>
      {cycle ? (
        <>
          <div className="bo-ramp__bar bo-skyramp__bar" style={{ background: gradient }}>
            <span className="bo-skyramp__now" style={{ left: `${(hour / 24) * 100}%` }} title={`Maintenant : ${formatHour(hour)}`} />
            {markers.map((m, k) => (
              <button
                key={k}
                type="button"
                className={`bo-ramp__stop${m.step === sel ? ' is-on' : ''}`}
                style={{ left: `${(m.hour / 24) * 100}%`, background: r[m.step], cursor: 'pointer' }}
                title={`${STEPS.find((s) => s.step === m.step)!.label} — ${formatHour(m.hour)}`}
                aria-label={`${STEPS.find((s) => s.step === m.step)!.label} à ${formatHour(m.hour)}`}
                onClick={() => setSel(m.step)}
              />
            ))}
          </div>
          <div className="bo-ramp__ends bo-field__hint">
            <span>0 h</span>
            <span>12 h</span>
            <span>24 h</span>
          </div>
        </>
      ) : (
        <span className="bo-field__hint">
          Soleil fixe (sans cycle) : une seule couleur, celle de sa hauteur. <span className="bo-skyramp__chip" style={{ background: fixed }} />
        </span>
      )}
      <div className="bo-skyramp__steps">
        {STEPS.map((s) => (
          <button key={s.step} type="button" className={`bo-skyramp__step${s.step === sel ? ' is-on' : ''}`} onClick={() => setSel(s.step)}>
            <span className="bo-skyramp__chip" style={{ background: r[s.step] }} />
            {s.label}
          </button>
        ))}
      </div>
      <div className="bo-ramp__edit">
        <label className="bo-color__swatch" style={{ background: r[sel] }} title={`Couleur — ${info.label}`}>
          <input type="color" value={r[sel]} onChange={(e) => set({ [sel]: e.currentTarget.value })} />
        </label>
        <div className="bo-ramp__pos">
          {info.el ? (
            <Slider
              label={`${info.label} — hauteur du soleil (°)`}
              min={info.min!}
              max={info.max!}
              step={0.5}
              unit={null}
              value={r[info.el]}
              onChange={(v) => {
                // Ordre gardé : nuit < 0 < doré < jour.
                if (info.el === 'goldenElevation') set({ goldenElevation: v, dayElevation: Math.max(r.dayElevation, v + 1) });
                else if (info.el === 'dayElevation') set({ dayElevation: v, goldenElevation: Math.max(0.5, Math.min(r.goldenElevation, v - 1)) });
                else set({ nightElevation: v });
              }}
            />
          ) : (
            <span className="bo-field__hint">{info.label} : soleil à l’horizon (0°), {sel === 'sunrise' ? 'montant' : 'descendant'}.</span>
          )}
        </div>
      </div>
    </div>
  );
}
