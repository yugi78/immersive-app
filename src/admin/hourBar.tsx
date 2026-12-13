import { formatHour } from '../viewer/scene/timeOfDay';
import { useViewer } from './bridge';
import { Icon } from './icons';
import { useDayNight, useHour, useTimeState } from './timelineDrive';

/**
 * HEURE DE L'APERÇU, dans la barre de l'aperçu (administration complète) : curseur sur
 * 24 h, bouton « suivre l'expérience » (aperçu animé) ou heure manuelle, et pause de
 * réglage en cours (l'aperçu animé reprend après quelques secondes sans réglage).
 */
export function HourBar() {
  const viewer = useViewer();
  const hour = useHour();
  const { auto, holdLeft, setAuto } = useTimeState();
  const { enabled, setEnabled } = useDayNight();
  const scrub = (h: number) => {
    if (auto) setAuto(false);
    viewer?.time.setHour(h);
  };
  const pct = (hour / 24) * 100;
  return (
    <span className={`bo-hourbar${enabled ? '' : ' is-off'}`} role="group" aria-label="Heure de l’aperçu">
      {/* Raccourci de l'interrupteur d'Expérience › Jour / nuit (même réglage). */}
      <button
        type="button"
        className={`is-icon${enabled ? ' is-soft' : ''}`}
        aria-pressed={enabled}
        title={enabled ? 'Jour / nuit actif. Cliquer : le couper (réglages fixes)' : 'Jour / nuit coupé : réglages fixes. Cliquer : l’activer'}
        onClick={() => setEnabled(!enabled)}
      >
        <Icon.dayNight size={15} />
      </button>
      <button
        type="button"
        className={`is-icon${auto ? ' is-soft' : ''}`}
        aria-pressed={auto}
        disabled={!viewer || !enabled}
        title={auto ? 'L’heure suit l’expérience (mode, œuvre, zone). Cliquer : heure manuelle' : 'Heure manuelle. Cliquer : l’heure suit l’expérience (aperçu animé)'}
        onClick={() => setAuto(!auto)}
      >
        {auto ? <Icon.play size={15} /> : <Icon.sun size={15} />}
      </button>
      <input
        type="range"
        min={0}
        max={24}
        step={0.25}
        value={Math.round(hour * 100) / 100}
        disabled={!viewer || !enabled}
        aria-label="Heure de l’aperçu"
        style={{ ['--pct' as string]: `${pct}%` }}
        onChange={(e) => scrub(Number(e.currentTarget.value))}
      />
      <span className="bo-hourbar__time" title={holdLeft > 0 ? 'Réglage en cours : l’aperçu animé reprend dans un instant' : undefined}>
        {enabled ? formatHour(hour) : 'coupé'}
        {enabled && auto && holdLeft > 0 && <small> · pause{Number.isFinite(holdLeft) ? ` ${Math.ceil(holdLeft / 1000)} s` : ' (capture)'}</small>}
      </span>
    </span>
  );
}
