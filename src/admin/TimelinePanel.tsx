import { useState } from 'react';
import { DEFAULT_SUN_PATH, DEFAULT_TIME, type SunPathDef, type TimeDef, type TimelineDef } from '../viewer/config/scene-model';
import type { SceneConfig } from '../viewer/config/types';
import { declination, formatHour } from '../viewer/scene/timeOfDay';
import { useViewer } from './bridge';
import { Slider } from './fields';
import { Icon } from './icons';
import { activeProject } from './project';
import { saveStructure, setLighting, useStructure } from './structureStore';
import { newKeyId, useHour, useSetTimelines } from './timelineDrive';
import { Button } from './tourFields';

/**
 * Onglet Expérience → « Jour / nuit » (administration complète, en local) : timelines
 * (états nommés sur 24 h), curseur de l'heure de l'aperçu, heures de l'expérience (départ,
 * modes, œuvres, zones) et options de la carte. Enregistré dans scene.json.
 * Les éléments (environnement, soleil, lumières, matériaux) se rattachent à une timeline
 * dans l'onglet Outils, où l'on enregistre leurs valeurs dans les états.
 */
const TARGET_LABEL = (t: string, names: { pl: Record<string, string> }) =>
  t === 'environment' ? 'Environnement' : t === 'sun' ? 'Soleil / lune' : t.startsWith('pl:') ? `Lumière ${names.pl[t.slice(3)] ?? t.slice(3)}` : `Matériau ${t.slice(4)}`;

const LATITUDES: [string, number][] = [
  ['Paris', 48.85],
  ['Équateur', 0],
  ['Cercle polaire', 66.6],
];
const SEASONS: [string, number][] = [
  ['Été (21 juin)', 172],
  ['Équinoxe', 80],
  ['Hiver (21 déc.)', 355],
];
const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const dateOf = (day: number) => {
  const d = new Date(Date.UTC(2025, 0, Math.round(day)));
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
};
/** Résumé lisible : date, hauteur à midi, lever et coucher (heure solaire). */
function describeSunPath(p: SunPathDef) {
  const phi = (p.latitude * Math.PI) / 180;
  const dec = declination(p.day);
  const noon = Math.round(90 - Math.abs(p.latitude - (dec * 180) / Math.PI));
  const c = -Math.tan(phi) * Math.tan(dec);
  const day =
    c <= -1
      ? 'soleil de minuit : il ne se couche pas'
      : c >= 1
        ? 'nuit polaire : il ne se lève pas'
        : (() => {
            const h0 = (Math.acos(c) * 180) / Math.PI / 15;
            return `lever ${formatHour(12 - h0)}, coucher ${formatHour(12 + h0)}`;
          })();
  return `${dateOf(p.day)} : soleil à ${noon}° au plus haut (midi), ${day}. Heure solaire ; déplacez le curseur de l’heure pour vérifier.`;
}

function HourSlider({ label, value, onChange }: { label: string; value: number; onChange: (h: number) => void }) {
  return (
    <div className="bo-field">
      <Slider label={label} min={0} max={24} step={0.25} unit={null} value={value} onChange={onChange} />
      <span className="bo-field__hint bo-mono">{formatHour(value)}</span>
    </div>
  );
}

/** Heure facultative (case « réglée » + curseur). */
function OptionalHour({ label, hint, value, onChange }: { label: string; hint?: string; value: number | undefined; onChange: (h: number | undefined) => void }) {
  return (
    <div className="bo-field">
      <label className="bo-check">
        <input type="checkbox" checked={value !== undefined} onChange={(e) => onChange(e.currentTarget.checked ? 12 : undefined)} />
        <span>
          {label}
          {value !== undefined ? ` · ${formatHour(value)}` : ' · heure inchangée'}
        </span>
      </label>
      {hint && <span className="bo-field__hint">{hint}</span>}
      {value !== undefined && <Slider label="Heure" min={0} max={24} step={0.25} unit={null} value={value} onChange={onChange} />}
    </div>
  );
}

function TimelineCard({ tl, hour, names }: { tl: TimelineDef; hour: number; names: { pl: Record<string, string> } }) {
  const viewer = useViewer();
  const setTimelines = useSetTimelines();
  const patch = (fn: (t: TimelineDef) => TimelineDef | null) => setTimelines((list) => list.map((t) => (t.id === tl.id ? fn(t) : t)).filter((t): t is TimelineDef => !!t));
  const goTo = (h: number) => {
    viewer?.time.setAuto(false);
    viewer?.time.setHour(h);
  };
  const keys = [...tl.keys].sort((a, b) => a.hour - b.hour);
  return (
    <div className="bo-timeline">
      <label className="bo-field">
        <span className="bo-field__label">Nom de la timeline</span>
        <input className="bo-input" value={tl.name} onChange={(e) => patch((t) => ({ ...t, name: e.currentTarget.value || 'Timeline' }))} />
      </label>
      <div className="bo-timeline__track" title="0 h → 24 h ; cliquez un état pour y placer le curseur">
        {keys.map((k) => (
          <button key={k.id} type="button" className="bo-timeline__key" style={{ left: `${(k.hour / 24) * 100}%` }} title={`${k.name} · ${formatHour(k.hour)}`} onClick={() => goTo(k.hour)} />
        ))}
        <span className="bo-timeline__cursor" style={{ left: `${(hour / 24) * 100}%` }} />
      </div>
      <span className="bo-field__label">États ({keys.length})</span>
      {keys.length > 1 &&
        keys.map((k, i) => {
          const next = keys[(i + 1) % keys.length];
          const gap = (((next.hour - k.hour) % 24) + 24) % 24 || 24;
          return gap < 0.25 ? (
            <p key={`gap-${k.id}`} className="bo-warn">
              « {k.name} » et « {next.name} » sont à {Math.round(gap * 60)} min d’écart : le passage de l’un à l’autre est presque instantané. Supprimez-en un ou
              écartez-les.
            </p>
          ) : null;
        })}
      {!keys.length && <span className="bo-field__hint">Aucun état. Ajoutez-en (ex. Aube 6 h, Midi 12 h, Crépuscule 19 h, Nuit 23 h), puis enregistrez-y les éléments depuis l’onglet Outils.</span>}
      {keys.map((k) => (
        <div key={k.id} className="bo-row" style={{ alignItems: 'center' }}>
          <input
            className="bo-input"
            style={{ flex: 1, minWidth: 0 }}
            value={k.name}
            aria-label="Nom de l’état"
            onChange={(e) => patch((t) => ({ ...t, keys: t.keys.map((x) => (x.id === k.id ? { ...x, name: e.currentTarget.value || 'État' } : x)) }))}
          />
          <input
            className="bo-input"
            style={{ width: 78 }}
            type="number"
            min={0}
            max={24}
            step={0.25}
            aria-label="Heure de l’état"
            value={k.hour}
            onChange={(e) => {
              const h = Math.min(24, Math.max(0, Number(e.currentTarget.value) || 0));
              patch((t) => ({ ...t, keys: t.keys.map((x) => (x.id === k.id ? { ...x, hour: h } : x)) }));
            }}
          />
          <span className="bo-tag" title="Éléments enregistrés dans cet état">
            {Object.keys(k.values).length}
          </span>
          <Button variant="ghost" icon={<Icon.target size={15} />} title="Placer le curseur sur cet état" onClick={() => goTo(k.hour)} />
          <Button variant="ghost" icon={<Icon.trash size={15} />} title="Supprimer l’état" onClick={() => patch((t) => ({ ...t, keys: t.keys.filter((x) => x.id !== k.id) }))} />
        </div>
      ))}
      <div className="bo-row">
        <Button
          icon={<Icon.plus size={15} />}
          onClick={() => patch((t) => ({ ...t, keys: [...t.keys, { id: newKeyId(), name: formatHour(hour), hour: Math.round(hour * 100) / 100, values: {} }] }))}
        >
          État à {formatHour(hour)}
        </Button>
        <Button variant="ghost" icon={<Icon.trash size={15} />} onClick={() => patch(() => null)}>
          Supprimer la timeline
        </Button>
      </div>
      <span className="bo-field__label">Éléments pilotés</span>
      {tl.targets.length ? (
        <div className="bo-chips">
          {tl.targets.map((t) => (
            <span key={t} className="bo-chip">
              <button type="button">{TARGET_LABEL(t, names)}</button>
              <button type="button" title="Ne plus piloter cet élément" aria-label="Ne plus piloter cet élément" onClick={() => patch((x) => ({ ...x, targets: x.targets.filter((y) => y !== t) }))}>
                <Icon.close size={12} />
              </button>
            </span>
          ))}
        </div>
      ) : (
        <span className="bo-field__hint">Aucun : dans Outils → Lumières (ou un matériau), choisissez « piloté par la timeline ».</span>
      )}
    </div>
  );
}

export function TimelinePanel() {
  const viewer = useViewer();
  const { state, dirty, status } = useStructure();
  const setTimelines = useSetTimelines();
  const hour = useHour();
  const [auto, setAutoState] = useState(viewer?.time.auto ?? true);
  const [neutral, setNeutralState] = useState(false);
  const timelines = state.lighting?.timelines ?? [];
  const time = { ...DEFAULT_TIME, ...state.lighting?.time };
  const cfg = activeProject().cfg as SceneConfig;
  const works = cfg.tour?.works ?? [];
  const zones = cfg.scenario?.motion?.zones ?? [];
  const names = { pl: Object.fromEntries((state.lighting?.pointLights ?? []).map((l) => [l.id, l.name || l.id])) };

  const setTime = (patch: Partial<TimeDef>) => {
    let next: TimeDef = {};
    setLighting((l) => {
      next = Object.fromEntries(Object.entries({ ...l?.time, ...patch }).filter(([, v]) => v !== undefined));
      return { ...l, time: Object.keys(next).length ? next : undefined };
    });
    viewer?.time.setConfig(next);
  };
  const sunPath: SunPathDef = { ...DEFAULT_SUN_PATH, ...time.sunPath };
  const setSunPath = (patch: Partial<SunPathDef>) => {
    const next = { ...sunPath, ...patch };
    setTime({ sunPath: next.enabled || time.sunPath ? next : undefined });
  };
  const setMap = (k: 'works' | 'zones', id: string, h: number | undefined) => {
    const cur = { ...time[k] };
    if (h === undefined) delete cur[id];
    else cur[id] = h;
    setTime({ [k]: Object.keys(cur).length ? cur : undefined });
  };
  const setAuto = (on: boolean) => {
    viewer?.time.setAuto(on);
    setAutoState(on);
  };
  const scrub = (h: number) => {
    if (auto) setAuto(false);
    viewer?.time.setHour(h);
  };

  return (
    <div className="bo-inspector">
      <p className="bo-field__hint">
        Réglages locaux (scene.json), invisibles dans l’espace client. Une timeline décrit la journée par des états nommés ; les
        éléments qu’elle pilote (Outils → Lumières, matériaux) passent d’un état à l’autre selon l’heure.
      </p>

      <div className="bo-field">
        <span className="bo-field__label">Heure de l’aperçu</span>
        <Slider label="Curseur" min={0} max={24} step={0.25} unit={null} value={Math.round(hour * 100) / 100} onChange={scrub} />
        <span className="bo-field__hint bo-mono">
          {formatHour(hour)} · {auto ? 'suit l’expérience (mode, œuvre, zone)' : 'heure manuelle'}
        </span>
        <div className="bo-row">
          <Button on={auto} icon={<Icon.play size={15} />} disabled={!viewer} onClick={() => setAuto(!auto)}>
            Suivre l’expérience
          </Button>
          <Button
            on={neutral}
            icon={<Icon.sun size={15} />}
            disabled={!viewer}
            onClick={() => {
              viewer?.time.setNeutral(!neutral);
              setNeutralState(!neutral);
            }}
          >
            Sans éclairage
          </Button>
        </div>
      </div>

      <div className="bo-field">
        <span className="bo-field__label">Timelines ({timelines.length})</span>
        {timelines.map((tl) => (
          <TimelineCard key={tl.id} tl={tl} hour={hour} names={names} />
        ))}
        <div className="bo-row">
          <Button
            icon={<Icon.plus size={15} />}
            onClick={() => {
              let i = timelines.length + 1;
              while (timelines.some((t) => t.id === `timeline-${i}`)) i++;
              setTimelines((list) => [...list, { id: `timeline-${i}`, name: i === 1 ? 'Jour / nuit' : `Timeline ${i}`, keys: [], targets: [] }]);
            }}
          >
            Nouvelle timeline
          </Button>
        </div>
        <span className="bo-field__hint">Plusieurs timelines possibles (ex. une pour le ciel, une pour les lumières intérieures) ; toutes suivent la même heure.</span>
      </div>

      <div className="bo-field">
        <label className="bo-switch">
          <span className="bo-switch__text">
            <span className="bo-field__label">Course du soleil sur 24 h</span>
            <span className="bo-field__hint">
              Le soleil fait le tour complet du ciel en 24 h, comme le vrai : lever à l’est, au plus haut à midi, coucher à l’ouest, puis sous l’horizon où la
              lune prend le relais. Sa hauteur et la durée du jour dépendent de la latitude et de la date. Remplace l’azimut et la hauteur du soleil (y compris
              ceux des timelines) ; sa couleur et son intensité restent réglables et pilotables.
            </span>
          </span>
          <input type="checkbox" role="switch" checked={!!sunPath.enabled} onChange={(e) => setSunPath({ enabled: e.currentTarget.checked })} />
          <span className="bo-switch__track" aria-hidden="true" />
        </label>
        {sunPath.enabled && (
          <>
            <Slider label="Nord de la scène" min={-180} max={180} step={1} unit="°" value={sunPath.north} onChange={(north) => setSunPath({ north })} />
            <span className="bo-field__hint">Azimut du nord dans la scène (même repère que l’azimut du soleil). Pour vérifier : curseur de l’heure à midi, le soleil doit être plein sud (hémisphère nord).</span>
            <Slider label="Latitude" min={-90} max={90} step={0.1} unit="°" value={sunPath.latitude} onChange={(latitude) => setSunPath({ latitude })} />
            <div className="bo-row">
              {LATITUDES.map(([label, lat]) => (
                <Button key={label} on={Math.abs(sunPath.latitude - lat) < 0.05} onClick={() => setSunPath({ latitude: lat })}>
                  {label}
                </Button>
              ))}
            </div>
            <Slider label="Date" min={1} max={365} step={1} unit={null} value={sunPath.day} onChange={(day) => setSunPath({ day })} />
            <div className="bo-row">
              {SEASONS.map(([label, day]) => (
                <Button key={label} on={sunPath.day === day} onClick={() => setSunPath({ day })}>
                  {label}
                </Button>
              ))}
            </div>
            <span className="bo-field__hint">{describeSunPath(sunPath)}</span>
          </>
        )}
      </div>

      <div className="bo-field">
        <span className="bo-field__label">Heures de l’expérience</span>
        <HourSlider label="Au démarrage et en vue extérieure" value={time.startHour} onChange={(startHour) => setTime({ startHour })} />
        <OptionalHour label="Visite guidée" hint="Hors œuvre réglée ci-dessous" value={time.tourHour} onChange={(tourHour) => setTime({ tourHour })} />
        <OptionalHour label="Parcours animé" hint="Hors zone réglée ci-dessous" value={time.motionHour} onChange={(motionHour) => setTime({ motionHour })} />
        <Slider label="Durée d’un changement d’heure" min={0} max={20} step={0.5} unit="s" value={time.transitionMs / 1000} onChange={(s) => setTime({ transitionMs: Math.round(s * 1000) })} />
      </div>

      {works.length > 0 && (
        <div className="bo-field">
          <span className="bo-field__label">Œuvres (visite guidée)</span>
          <span className="bo-field__hint">L’heure passe en douceur à celle de l’œuvre quand la visite y arrive.</span>
          {works.map((w) => (
            <OptionalHour key={w.id} label={w.title || w.id} value={time.works?.[w.id]} onChange={(h) => setMap('works', w.id, h)} />
          ))}
        </div>
      )}
      {zones.length > 0 && (
        <div className="bo-field">
          <span className="bo-field__label">Zones du parcours animé</span>
          {zones.map((z) => (
            <OptionalHour key={z.id} label={z.name || z.id} value={time.zones?.[z.id]} onChange={(h) => setMap('zones', z.id, h)} />
          ))}
        </div>
      )}

      <label className="bo-field bo-switch">
        <span className="bo-switch__text">
          <span className="bo-field__label">Carte : réglage de l’heure par le visiteur</span>
          <span className="bo-field__hint">Tirette de l’heure et bouton « sans éclairage » dans la carte interactive</span>
        </span>
        <input type="checkbox" role="switch" checked={time.mapControls} onChange={(e) => setTime({ mapControls: e.currentTarget.checked || undefined })} />
        <span className="bo-switch__track" aria-hidden="true" />
      </label>

      {(dirty || status) && (
        <div className="bo-insp__save">
          <span>{status?.text ?? 'Structure modifiée (timelines, heures) : non enregistrée.'}</span>
          <Button variant="primary" icon={<Icon.upload size={15} />} disabled={!dirty || status?.kind === 'busy'} onClick={saveStructure}>
            Enregistrer la structure
          </Button>
        </div>
      )}
    </div>
  );
}
