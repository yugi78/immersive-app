import { useEffect, useRef, useState } from 'react';
import { DEFAULT_SUN_CYCLE, type SunCycleDef, type TimeDef } from '../viewer/config/scene-model';
import type { SceneConfig, Vec3 } from '../viewer/config/types';
import { cycleSummary, fullCycle } from '../viewer/scene/sunCycle';
import { formatHour } from '../viewer/scene/timeOfDay';
import { useViewer } from './bridge';
import { Slider } from './fields';
import { Icon } from './icons';
import { activeProject } from './project';
import { useStructure } from './structureStore';
import { useHour, useSetTime } from './timelineDrive';
import { Button, XYZ } from './tourFields';

/**
 * TRAJECTOIRE DU SOLEIL (inspecteur du Soleil, onglet Outils).
 *
 * Le soleil suit toujours une trajectoire logique sur 24 h ; on l'oriente en entier
 * (gizmo de rotation sur le cercle dessiné dans l'aperçu) au lieu de placer le soleil à la
 * main. Chaque moment de l'expérience (démarrage, visite guidée, parcours, œuvre, zone)
 * peut avoir son heure et sa propre trajectoire ; sinon il reprend celle par défaut.
 */

type Moment = 'default' | 'tour' | 'motion' | `work:${string}` | `zone:${string}`;

/** Cycle propre d'un moment (undefined : reprend celui par défaut). */
function ownCycle(t: TimeDef, m: Moment): SunCycleDef | undefined {
  if (m === 'default') return t.cycle;
  if (m === 'tour') return t.tourCycle;
  if (m === 'motion') return t.motionCycle;
  if (m.startsWith('work:')) return t.workCycles?.[m.slice(5)];
  return t.zoneCycles?.[m.slice(5)];
}
function withCycle(t: TimeDef, m: Moment, c: SunCycleDef | undefined): TimeDef {
  const map = (cur: Record<string, SunCycleDef> | undefined, id: string) => {
    const next = { ...cur };
    if (c) next[id] = c;
    else delete next[id];
    return Object.keys(next).length ? next : undefined;
  };
  if (m === 'default') return { ...t, cycle: c };
  if (m === 'tour') return { ...t, tourCycle: c };
  if (m === 'motion') return { ...t, motionCycle: c };
  if (m.startsWith('work:')) return { ...t, workCycles: map(t.workCycles, m.slice(5)) };
  return { ...t, zoneCycles: map(t.zoneCycles, m.slice(5)) };
}
/** Heure d'un moment (undefined : inchangée en arrivant). */
function hourOf(t: TimeDef, m: Moment): number | undefined {
  if (m === 'default') return t.startHour ?? 12;
  if (m === 'tour') return t.tourHour;
  if (m === 'motion') return t.motionHour;
  if (m.startsWith('work:')) return t.works?.[m.slice(5)];
  return t.zones?.[m.slice(5)];
}
function withHour(t: TimeDef, m: Moment, h: number | undefined): TimeDef {
  const map = (cur: Record<string, number> | undefined, id: string) => {
    const next = { ...cur };
    if (h === undefined) delete next[id];
    else next[id] = h;
    return Object.keys(next).length ? next : undefined;
  };
  if (m === 'default') return { ...t, startHour: h ?? 12 };
  if (m === 'tour') return { ...t, tourHour: h };
  if (m === 'motion') return { ...t, motionHour: h };
  if (m.startsWith('work:')) return { ...t, works: map(t.works, m.slice(5)) };
  return { ...t, zones: map(t.zones, m.slice(5)) };
}

export function SunCycleFields({ onFixed }: { onFixed: () => void }) {
  const viewer = useViewer();
  const { state } = useStructure();
  const setTime = useSetTime();
  const hour = useHour();
  const time: TimeDef = state.lighting?.time ?? {};
  const [moment, setMoment] = useState<Moment>('default');
  const [gizmo, setGizmo] = useState(false);
  const momentRef = useRef(moment);
  momentRef.current = moment;

  const cfg = activeProject().cfg as SceneConfig;
  const works = cfg.tour?.works ?? [];
  const zones = cfg.scenario?.motion?.zones ?? [];
  const own = ownCycle(time, moment);
  const effective = fullCycle(own ?? time.cycle);
  const momentHour = hourOf(time, moment);
  const sum = cycleSummary(effective);

  /** Aperçu figé sur ce moment (l'expérience ne reprend pas la main pendant le réglage). */
  const preview = (t: TimeDef, m: Moment) => {
    viewer?.time.setAuto(false);
    viewer?.time.setCycle(fullCycle(ownCycle(t, m) ?? t.cycle), 0);
  };
  // Changement de moment : son cycle et son heure dans l'aperçu.
  useEffect(() => {
    if (!viewer) return;
    preview(time, moment);
    const h = hourOf(time, moment);
    if (h !== undefined) viewer.time.setHour(h, 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewer, moment]);
  // Gizmo retiré en quittant le panneau.
  useEffect(() => () => viewer?.editor?.detachGizmo('light:cycle'), [viewer]);

  /** Modifie le cycle du moment édité (il devient son cycle propre). */
  const patch = (p: Partial<SunCycleDef>) => {
    const m = momentRef.current;
    const next = setTime((t) => withCycle(t, m, { ...fullCycle(ownCycle(t, m) ?? t.cycle), ...p }));
    preview(next, m);
  };
  const toggleGizmo = () => {
    const ed = viewer?.editor;
    if (!ed || !viewer) return;
    if (gizmo) {
      ed.detachGizmo();
      setGizmo(false);
      return;
    }
    ed.attachObject('light:cycle', viewer.time.cycleObject, 'rotate', () => patch({ rotation: viewer.time.cycleFromObject() }));
    setGizmo(true);
  };
  const scrub = (h: number) => {
    viewer?.time.setAuto(false);
    viewer?.time.setHour(h);
  };
  const dayText =
    sum.rise === null || sum.set === null
      ? sum.max < 0
        ? 'Le soleil ne se lève pas (nuit toute la journée).'
        : 'Le soleil ne se couche pas (jour toute la journée).'
      : `Lever ${formatHour(sum.rise)}, coucher ${formatHour(sum.set)}.`;

  return (
    <div className="bo-field">
      <span className="bo-field__label">Trajectoire jour / nuit</span>
      <span className="bo-field__hint">
        Le soleil suit toujours sa trajectoire sur 24 h (cercle dans l’aperçu : jaune le jour, bleu la nuit). Orientez-la en entier ; l’heure place le
        soleil dessus.
      </span>
      <label className="bo-field">
        <span className="bo-field__hint">Moment réglé</span>
        <select className="bo-input" value={moment} onChange={(e) => setMoment(e.currentTarget.value as Moment)}>
          <option value="default">Par défaut (démarrage, vue extérieure)</option>
          <option value="tour">Visite guidée</option>
          <option value="motion">Parcours animé</option>
          {works.length > 0 && (
            <optgroup label="Œuvres">
              {works.map((w) => (
                <option key={w.id} value={`work:${w.id}`}>
                  {w.title || w.id}
                  {time.workCycles?.[w.id] ? ' · trajectoire propre' : ''}
                </option>
              ))}
            </optgroup>
          )}
          {zones.length > 0 && (
            <optgroup label="Zones du parcours">
              {zones.map((z) => (
                <option key={z.id} value={`zone:${z.id}`}>
                  {z.name || z.id}
                  {time.zoneCycles?.[z.id] ? ' · trajectoire propre' : ''}
                </option>
              ))}
            </optgroup>
          )}
        </select>
      </label>

      <Slider label="Heure (aperçu)" min={0} max={24} step={0.25} unit={null} value={Math.round(hour * 100) / 100} onChange={scrub} />
      <span className="bo-field__hint bo-mono">{formatHour(hour)}</span>
      <div className="bo-row">
        <Button variant="ghost" icon={<Icon.check size={15} />} onClick={() => setTime((t) => withHour(t, moment, Math.round(hour * 4) / 4))}>
          Heure de ce moment : {formatHour(hour)}
        </Button>
        {moment !== 'default' && momentHour !== undefined && (
          <Button variant="ghost" icon={<Icon.close size={15} />} onClick={() => setTime((t) => withHour(t, moment, undefined))}>
            Retirer
          </Button>
        )}
      </div>
      <span className="bo-field__hint">
        {momentHour === undefined ? 'Pas d’heure propre : en arrivant, l’heure ne change pas.' : `En arrivant : ${formatHour(momentHour)}.`}
      </span>

      {moment !== 'default' && !own ? (
        <>
          <span className="bo-field__hint">Ce moment reprend la trajectoire par défaut.</span>
          <div className="bo-row">
            <Button icon={<Icon.plus size={15} />} onClick={() => patch({})}>
              Trajectoire propre à ce moment
            </Button>
          </div>
        </>
      ) : (
        <>
          <span className="bo-field__hint">Orientation (°) : Y = côté du lever et du coucher, X = hauteur de la course, Z = bascule matin / soir</span>
          <XYZ value={effective.rotation as Vec3} onChange={(rotation) => patch({ rotation: rotation as SunCycleDef['rotation'] })} />
          <div className="bo-row">
            <Button on={gizmo} icon={<Icon.rotate size={15} />} disabled={!viewer?.editor} onClick={toggleGizmo}>
              Tourner la trajectoire
            </Button>
            <Button variant="ghost" icon={<Icon.undo size={15} />} onClick={() => patch({ ...DEFAULT_SUN_CYCLE })}>
              Par défaut
            </Button>
          </div>
          <Slider label="Durée du jour" min={-1} max={1} step={0.01} unit={null} value={effective.season} onChange={(season) => patch({ season })} />
          <span className="bo-field__hint">Gauche : jour court, soleil bas (hiver). Droite : jour long, soleil haut (été).</span>
          <Slider label="Décalage d’heure" min={-6} max={6} step={0.25} unit="h" value={effective.offset} onChange={(offset) => patch({ offset })} />
          <span className="bo-field__hint">Avance (négatif) ou retarde (positif) le lever et le coucher, sans changer la trajectoire.</span>
          {moment !== 'default' && (
            <div className="bo-row">
              <Button variant="ghost" icon={<Icon.trash size={15} />} onClick={() => preview(setTime((t) => withCycle(t, moment, undefined)), moment)}>
                Reprendre la trajectoire par défaut
              </Button>
            </div>
          )}
        </>
      )}
      <p className="bo-field__hint bo-mono">
        {dayText} Au plus haut : {sum.max}° vers {formatHour(sum.maxHour)}.
      </p>
      <span className="bo-field__hint">Passage d’un moment à l’autre : transition en douceur (durée et heure qui avance : Expérience → Jour / nuit).</span>
      <div className="bo-row">
        <Button variant="ghost" onClick={onFixed}>
          Revenir à une position fixe
        </Button>
      </div>
    </div>
  );
}
