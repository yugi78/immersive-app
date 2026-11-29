import { createUsePuck } from '@puckeditor/core';
import { useEffect, useMemo, useRef } from 'react';
import { Vector3 } from 'three';
import { playableShots } from '../viewer/config/motion';
import type { MotionMarker, ScenarioConfig } from '../viewer/config/types';
import { createShotCurve } from '../viewer/scene/scenario';
import { useViewer } from './bridge';
import { Slider, Switch } from './fields';
import { Icon } from './icons';
import { Button } from './tourFields';

const usePuck = createUsePuck();
const newMarkerId = () => `m-${Math.random().toString(36).slice(2, 8)}`;

/**
 * Place sur le parcours (0–1) où la caméra passe au plus près d'une œuvre : chaque plan
 * est échantillonné, la plus petite distance au point de focus de l'œuvre l'emporte.
 */
function nearestT(s: ScenarioConfig, focus: [number, number, number]) {
  const shots = playableShots(s.motion.shots);
  const d = shots.map((x) => Math.max(x.durationMs, 100));
  const total = d.reduce((a, b) => a + b, 0);
  if (!total) return 0;
  const f = new Vector3(...focus);
  const pos = new Vector3();
  const tgt = new Vector3();
  let best = { t: 0, dist: Infinity };
  let start = 0;
  shots.forEach((shot, i) => {
    const curve = createShotCurve(shot);
    for (let k = 0; k <= 80; k++) {
      curve.at(k / 80, pos, tgt);
      const dist = pos.distanceTo(f);
      if (dist < best.dist) best = { t: (start + (k / 80) * d[i]) / total, dist };
    }
    start += d[i];
  });
  return Math.round(best.t * 1000) / 1000;
}

/**
 * Interface › Parcours animé : la timeline (affichage, pastilles des œuvres, délai de
 * reprise du regard libre). Les pastilles se placent ici ou en les glissant dans
 * l'aperçu. Écrit dans `scenario.motion` (onglet Expérience pour les plans).
 */
export function MotionTimelineEditor() {
  const dispatch = usePuck((s) => s.dispatch);
  const scenario = usePuck((s) => (s.appState.data.root?.props as { scenario?: ScenarioConfig } | undefined)?.scenario);
  const tourWorks = usePuck((s) => (s.appState.data.root?.props as { tourWorks?: { infos?: { title?: string }; parcours?: { focus?: [number, number, number] } }[] } | undefined)?.tourWorks);
  const works = useMemo(() => (tourWorks ?? []).map((w, i) => ({ title: w.infos?.title || `Œuvre ${i + 1}`, focus: w.parcours?.focus ?? ([0, 0, 0] as [number, number, number]) })), [tourWorks]);
  const viewer = useViewer();
  const latest = useRef(scenario);
  latest.current = scenario;

  const setMotion = (patch: Partial<ScenarioConfig['motion']>) =>
    dispatch({
      type: 'setData',
      data: (prev) => {
        const props = (prev.root?.props ?? {}) as Record<string, unknown> & { scenario: ScenarioConfig };
        const sc = props.scenario;
        return { ...prev, root: { ...prev.root, props: { ...props, scenario: { ...sc, motion: { ...sc.motion, ...patch } } } as typeof prev.root.props } };
      },
    });
  const setMarkers = (markers: MotionMarker[]) => setMotion({ markers: [...markers].sort((a, b) => a.t - b.t) });

  // Glisser une pastille dans l'aperçu : elle se place (tant que cet écran est ouvert).
  useEffect(() => {
    if (!viewer) return;
    viewer.ui.setTimelineEdit((id, t) => {
      const m = latest.current?.motion;
      if (m) setMarkers(m.markers.map((x) => (x.id === id ? { ...x, t } : x)));
    });
    return () => viewer.ui.setTimelineEdit(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewer]);

  if (!scenario) return null;
  const m = scenario.motion;
  const usable = m.enabled && playableShots(m.shots).length > 0;
  const total = playableShots(m.shots).reduce((a, x) => a + Math.max(x.durationMs, 100), 0) / 1000;
  const fmt = (t: number) => {
    const s = Math.round(t * total);
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };

  return (
    <div className="bo-scn__wrap">
      {!usable && <p className="bo-scn__warn">Activez le parcours animé et créez ses plans dans Expérience › Modes › Parcours animé.</p>}
      <Switch label="Afficher la timeline" hint="Barre au-dessus des boutons : glisser pour avancer ou reculer, pastilles des œuvres" value={m.timeline} onChange={(timeline) => setMotion({ timeline })} />
      <div className="bo-scn__sub">
        <b>Pastilles de la timeline</b>
        <small>Une pastille par œuvre : un toucher y mène directement. Glissez-les aussi dans l’aperçu.</small>
      </div>
      {m.markers.map((mk) => (
        <div key={mk.id} className="bo-item" data-flash-key={`marker:${mk.id}`}>
          <div className="bo-item__head">
            <select className="bo-input" value={mk.work} onChange={(e) => setMarkers(m.markers.map((x) => (x.id === mk.id ? { ...x, work: Number(e.currentTarget.value) } : x)))}>
              {works.map((w, i) => (
                <option key={i} value={i}>
                  {i + 1}. {w.title}
                </option>
              ))}
            </select>
            <span className="bo-scn__actions">
              <Button
                variant="ghost"
                icon={<Icon.target size={15} />}
                title="Placer là où la caméra passe au plus près de l’œuvre"
                disabled={!usable || !works[mk.work]}
                onClick={() => setMarkers(m.markers.map((x) => (x.id === mk.id ? { ...x, t: nearestT(scenario, works[mk.work].focus) } : x)))}
              />
              <Button variant="ghost" icon={<Icon.play size={15} />} title="Aller à cette pastille dans l’aperçu" disabled={!viewer || !usable} onClick={() => viewer?.scenario.seek(mk.t)} />
              <Button variant="ghost" icon={<Icon.trash size={15} />} title="Supprimer cette pastille" onClick={() => setMarkers(m.markers.filter((x) => x.id !== mk.id))} />
            </span>
          </div>
          <Slider label={`Place sur le parcours (${fmt(mk.t)})`} min={0} max={100} step={0.5} unit="%" value={Math.round(mk.t * 1000) / 10} onChange={(v) => setMarkers(m.markers.map((x) => (x.id === mk.id ? { ...x, t: v / 100 } : x)))} />
        </div>
      ))}
      <div className="bo-scn__bar">
        <Button
          variant="dashed"
          icon={<Icon.plus size={15} />}
          disabled={!works.length}
          onClick={() => {
            const used = new Set(m.markers.map((x) => x.work));
            const w = Math.max(0, works.findIndex((_, i) => !used.has(i)));
            setMarkers([...m.markers, { id: newMarkerId(), work: w, t: usable ? nearestT(scenario, works[w].focus) : 0.5 }]);
          }}
        >
          Ajouter une pastille
        </Button>
        <Button
          icon={<Icon.target size={15} />}
          disabled={!usable || !works.length}
          title="Une pastille par œuvre, là où la caméra en passe au plus près"
          onClick={() => setMarkers(works.map((w, i) => ({ id: m.markers.find((x) => x.work === i)?.id ?? newMarkerId(), work: i, t: nearestT(scenario, w.focus) })))}
        >
          Toutes les œuvres, au plus près
        </Button>
      </div>
      <Slider
        label="Titre de l’œuvre autour de sa pastille : avant et après"
        min={0}
        max={15}
        step={0.5}
        unit="s"
        value={(m.captionMs ?? 3000) / 1000}
        onChange={(v) => setMotion({ captionMs: Math.round(v * 1000) })}
      />
      <small className="bo-scn__hint">Pendant le parcours, le titre et l’auteur s’affichent comme dans la visite guidée, sans les boutons (0 : jamais).</small>
      <Slider label="Regard libre : reprise du parcours après" min={1} max={30} step={0.5} unit="s" value={m.resumeMs / 1000} onChange={(v) => setMotion({ resumeMs: Math.round(v * 1000) })} />
    </div>
  );
}
