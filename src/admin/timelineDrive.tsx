import { useEffect, useState } from 'react';
import type { TimeDef, TimelineDef, TimelineKey, TimelineTarget } from '../viewer/config/scene-model';
import { formatHour } from '../viewer/scene/timeOfDay';
import { useViewer } from './bridge';
import { Icon } from './icons';
import { setLighting, useStructure } from './structureStore';
import { Button } from './tourFields';

/** Heure de l'aperçu (curseur), suivie en direct. */
export function useHour() {
  const viewer = useViewer();
  const [hour, setHour] = useState(viewer?.time.hour ?? 12);
  useEffect(() => {
    if (!viewer) return;
    setHour(viewer.time.hour);
    return viewer.time.onChange(setHour);
  }, [viewer]);
  return hour;
}

/**
 * État de l'heure de l'aperçu : suit l'expérience (auto) ou heure manuelle, et pause de
 * réglage en cours (ms restantes). Partagé par la barre de l'aperçu et l'onglet Expérience.
 */
export function useTimeState() {
  const viewer = useViewer();
  const read = () => ({ auto: viewer?.time.auto ?? true, holdLeft: viewer?.time.holdLeft ?? 0 });
  const [st, setSt] = useState(read);
  useEffect(() => {
    if (!viewer) return;
    const id = setInterval(() => {
      const n = read();
      setSt((p) => (p.auto === n.auto && Math.ceil(p.holdLeft / 1000) === Math.ceil(n.holdLeft / 1000) ? p : n));
    }, 200);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewer]);
  const setAuto = (on: boolean) => {
    viewer?.time.setAuto(on);
    setSt(read());
  };
  return { ...st, setAuto };
}

/**
 * Valeurs à AFFICHER dans un inspecteur : celles de l'aperçu quand l'élément est piloté par
 * une timeline (valeur à l'heure du curseur), sinon le réglage fixe. Le composant appelant
 * suit l'heure avec useHour() pour se mettre à jour.
 */
export function liveValues<T extends object>(viewer: ReturnType<typeof useViewer>, target: TimelineTarget, base: T): T {
  if (!viewer?.time.driverOf(target)) return base;
  const v = viewer.time.capture(target);
  if (!v) return base;
  // Valeurs interpolées : arrondies pour l'affichage (2 décimales).
  const round = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, typeof x === 'number' ? Math.round(x * 100) / 100 : x]));
  return { ...base, ...round } as T;
}

/** Même état : à moins de 10 min (évite deux états collés, au passage brusque). */
const near = (a: number, b: number) => Math.min(Math.abs(a - b), 24 - Math.abs(a - b)) < 1 / 6;
export const newKeyId = () => `etat-${Math.random().toString(36).slice(2, 8)}`;

/** Applique une nouvelle liste de timelines : structure (scene.json) et aperçu. */
export function useSetTimelines() {
  const viewer = useViewer();
  return (fn: (list: TimelineDef[]) => TimelineDef[]) => {
    let next: TimelineDef[] = [];
    setLighting((l) => {
      next = fn(structuredClone(l?.timelines ?? []));
      return { ...l, timelines: next.length ? next : undefined };
    });
    viewer?.time.setTimelines(next);
  };
}

/**
 * Modifie les réglages d'heure (lighting.time de scene.json) et l'aperçu. `fn` reçoit les
 * réglages les plus récents (plusieurs appels par image au gizmo restent cohérents).
 */
export function useSetTime() {
  const viewer = useViewer();
  return (fn: (t: TimeDef) => TimeDef) => {
    let next: TimeDef = {};
    setLighting((l) => {
      next = Object.fromEntries(Object.entries(fn({ ...l?.time })).filter(([, v]) => v !== undefined)) as TimeDef;
      return { ...l, time: Object.keys(next).length ? next : undefined };
    });
    viewer?.time.setConfig(next);
    return next;
  };
}

/**
 * Jour / nuit actif ou coupé (lighting.time.enabled de scene.json ; absent : actif). Partagé
 * par l'onglet Expérience et le raccourci de la barre de l'aperçu.
 */
export function useDayNight() {
  const { state } = useStructure();
  const setTime = useSetTime();
  const enabled = state.lighting?.time?.enabled !== false;
  const setEnabled = (on: boolean) => setTime((t) => ({ ...t, enabled: on ? undefined : false }));
  return { enabled, setEnabled };
}

/**
 * Bloc « Timeline » d'un élément (inspecteurs de l'outliner) : timeline qui le pilote, et
 * « Enregistrer l'état actuel » à l'heure du curseur (dans l'état à cette heure, sinon un
 * nouvel état).
 */
export function TimelineDrive({ target, label }: { target: TimelineTarget; label: string }) {
  const viewer = useViewer();
  const { state } = useStructure();
  const timelines = state.lighting?.timelines ?? [];
  const setTimelines = useSetTimelines();
  const hour = useHour();
  const driver = timelines.find((t) => t.targets.includes(target)) ?? null;
  const at = driver?.keys.find((k) => near(k.hour, hour)) ?? null;
  const recorded = driver ? driver.keys.filter((k) => k.values[target]) : [];

  const choose = (id: string) =>
    setTimelines((list) =>
      list.map((t) => ({ ...t, targets: t.id === id ? [...new Set([...t.targets, target])] : t.targets.filter((x) => x !== target) })),
    );

  const record = () => {
    if (!driver || !viewer) return;
    const values = viewer.time.capture(target);
    if (!values) return;
    setTimelines((list) =>
      list.map((t) => {
        if (t.id !== driver.id) return t;
        const keys: TimelineKey[] = t.keys.some((k) => near(k.hour, hour))
          ? t.keys.map((k) => (near(k.hour, hour) ? { ...k, values: { ...k.values, [target]: values } } : k))
          : [...t.keys, { id: newKeyId(), name: formatHour(hour), hour: Math.round(hour * 100) / 100, values: { [target]: values } }].sort((a, b) => a.hour - b.hour);
        return { ...t, keys };
      }),
    );
  };
  const forget = (keyId: string) =>
    setTimelines((list) =>
      list.map((t) =>
        t.id !== driver?.id ? t : { ...t, keys: t.keys.map((k) => (k.id !== keyId ? k : { ...k, values: Object.fromEntries(Object.entries(k.values).filter(([x]) => x !== target)) })) },
      ),
    );

  return (
    <div className="bo-field bo-drive">
      <span className="bo-field__label">Jour / nuit</span>
      {!timelines.length ? (
        <span className="bo-field__hint">Aucune timeline : créez-en une dans l’onglet Expérience (Jour / nuit).</span>
      ) : (
        <>
          <label className="bo-field">
            <span className="bo-field__hint">{label} piloté par la timeline</span>
            <select className="bo-input" value={driver?.id ?? ''} onChange={(e) => choose(e.currentTarget.value)}>
              <option value="">Aucune (réglage fixe)</option>
              {timelines.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
          {driver && (
            <>
              <div className="bo-row">
                <Button variant="primary" icon={<Icon.check size={15} />} disabled={!viewer} onClick={record}>
                  Enregistrer l’état actuel · {at ? at.name : formatHour(hour)}
                </Button>
              </div>
              {target === 'sun' && (
                <span className="bo-field__hint">La direction du soleil n’est jamais enregistrée dans un état : elle vient de sa trajectoire jour / nuit (réglages ci-dessus).</span>
              )}
              <span className="bo-field__hint">
                {at ? `Remplace les valeurs de l’état « ${at.name} ».` : `Crée un état à ${formatHour(hour)} (déplacez le curseur de l’heure sur un état pour le modifier).`} Les
                réglages ci-dessus changent l’aperçu ; ils ne comptent pour la timeline qu’une fois enregistrés dans un état.
              </span>
              {recorded.length > 0 && (
                <div className="bo-chips">
                  {recorded.map((k) => (
                    <span key={k.id} className={`bo-chip${near(k.hour, hour) ? ' is-on' : ''}`}>
                      <button type="button" title="Aller à cet état" onClick={() => viewer && (viewer.time.setAuto(false), viewer.time.setHour(k.hour))}>
                        {k.name} · {formatHour(k.hour)}
                      </button>
                      <button type="button" aria-label={`Retirer cet élément de l’état ${k.name}`} title="Retirer de cet état" onClick={() => forget(k.id)}>
                        <Icon.close size={12} />
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
