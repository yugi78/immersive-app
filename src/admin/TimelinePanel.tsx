import { useState } from 'react';
import { DEFAULT_TIME, DEFAULT_TIME_FLOW, type TimeDef, type TimelineDef } from '../viewer/config/scene-model';
import type { SceneConfig } from '../viewer/config/types';
import { formatHour } from '../viewer/scene/timeOfDay';
import { useViewer } from './bridge';
import { Slider } from './fields';
import { Icon } from './icons';
import { activeProject } from './project';
import { saveStructure, setLighting, useStructure } from './structureStore';
import { newKeyId, useDayNight, useHour, useSetTimelines, useTimeState } from './timelineDrive';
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

/** Durée lisible (minutes) : 0.5 → « 30 s », 12 → « 12 min ». */
const formatDuration = (min: number) => (min < 1 ? `${Math.round(min * 60)} s` : `${Math.round(min * 10) / 10} min`.replace('.', ','));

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
      {!keys.length && <span className="bo-field__hint">Aucun état. Ajoutez-en (ex. Aube 6 h, Midi 12 h, Crépuscule 19 h, Nuit 23 h), puis enregistrez-y les éléments depuis l’onglet Scène.</span>}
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
        <span className="bo-field__hint">Aucun : dans Scène → Lumières (ou un matériau), choisissez « piloté par la timeline ».</span>
      )}
    </div>
  );
}

export function TimelinePanel() {
  const viewer = useViewer();
  const { state, dirty, status } = useStructure();
  const setTimelines = useSetTimelines();
  const hour = useHour();
  const { auto, setAuto } = useTimeState();
  const [neutral, setNeutralState] = useState(false);
  const dayNight = useDayNight();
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
  const flow = { ...DEFAULT_TIME_FLOW, ...time.flow };
  const setMap = (k: 'works' | 'zones', id: string, h: number | undefined) => {
    const cur = { ...time[k] };
    if (h === undefined) delete cur[id];
    else cur[id] = h;
    setTime({ [k]: Object.keys(cur).length ? cur : undefined });
  };
  const scrub = (h: number) => {
    if (auto) setAuto(false);
    viewer?.time.setHour(h);
  };

  const saveBlock = (dirty || status) && (
    <div className="bo-insp__save">
      <span>{status?.text ?? 'Structure modifiée (timelines, heures) : non enregistrée.'}</span>
      <Button variant="primary" icon={<Icon.upload size={15} />} disabled={!dirty || status?.kind === 'busy'} onClick={saveStructure}>
        Enregistrer la structure
      </Button>
    </div>
  );
  const enableSwitch = (
    <label className="bo-field bo-switch">
      <span className="bo-switch__text">
        <span className="bo-field__label">Jour / nuit actif</span>
        <span className="bo-field__hint">
          {dayNight.enabled
            ? 'L’heure pilote les éléments confiés aux timelines (lumières, matériaux, rendu) et le soleil s’il suit son cycle. Raccourci : bouton soleil-lune de la barre de l’aperçu.'
            : 'Coupé : l’heure ne change rien, chaque élément garde son réglage fixe (Scène, Rendu). Les timelines sont conservées.'}
        </span>
      </span>
      <input type="checkbox" role="switch" checked={dayNight.enabled} onChange={(e) => dayNight.setEnabled(e.currentTarget.checked)} />
      <span className="bo-switch__track" aria-hidden="true" />
    </label>
  );
  if (!dayNight.enabled)
    return (
      <div className="bo-inspector">
        {enableSwitch}
        {saveBlock}
      </div>
    );

  return (
    <div className="bo-inspector">
      {enableSwitch}
      <p className="bo-field__hint">
        Réglages locaux (scene.json), invisibles dans l’espace client. Une timeline décrit la journée par des états nommés ; les
        éléments qu’elle pilote (Scène → Lumières, matériaux, Rendu → Jour / nuit) passent d’un état à l’autre selon l’heure.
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
        <span className="bo-field__label">Heure qui avance</span>
        <span className="bo-field__hint">
          En arrivant sur un moment (mode, œuvre, zone), l’heure et la trajectoire du soleil passent en douceur aux siennes, restent figées un instant, puis
          l’heure défile. Trajectoire du soleil et heure de chaque moment : Scène → Soleil.
        </span>
        <Slider label="Vitesse" min={0} max={12} step={0.1} unit={null} value={flow.speed} onChange={(speed) => setTime({ flow: { ...flow, speed } })} />
        <span className="bo-field__hint">{flow.speed > 0 ? `${flow.speed} h par minute : une journée en ${formatDuration(24 / flow.speed)}.` : 'Heure figée.'}</span>
        {flow.speed > 0 && (
          <Slider label="Figée à l’arrivée" min={0} max={30} step={0.5} unit="s" value={flow.holdMs / 1000} onChange={(sec) => setTime({ flow: { ...flow, holdMs: Math.round(sec * 1000) } })} />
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

      {saveBlock}
    </div>
  );
}
