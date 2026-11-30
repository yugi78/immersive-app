import { useEffect, useSyncExternalStore } from 'react';
import { newShotId, newZone, zoneOf } from '../viewer/config/motion';
import type { MotionMode, MotionZone } from '../viewer/config/types';
import { withBase } from '../viewer/url';
import { useViewer } from './bridge';
import { Icon } from './icons';
import { Button } from './tourFields';
import { ThumbnailUI } from './workFields';

/**
 * Zone du parcours éditée dans le back-office (plans dans Expérience, pastilles dans
 * Interface) : la même partout, et jouée par l'aperçu.
 */
let selected: string | null = null;
const listeners = new Set<() => void>();
const zoneStore = {
  get: () => selected,
  set(id: string | null) {
    if (id === selected) return;
    selected = id;
    listeners.forEach((l) => l());
  },
  subscribe(l: () => void) {
    listeners.add(l);
    return () => void listeners.delete(l);
  },
};

/** Zone éditée (identifiant valide du parcours), et son choix ; l'aperçu joue cette zone. */
export function useEditedZone(m: MotionMode | undefined) {
  const id = useSyncExternalStore(zoneStore.subscribe, zoneStore.get);
  const zone = m ? zoneOf(m, id) : undefined;
  const viewer = useViewer();
  useEffect(() => {
    viewer?.scenario.setZone(zone?.id ?? null);
  }, [viewer, zone?.id]);
  return { zone, select: zoneStore.set };
}

/** Parcours avec la zone `id` remplacée par `patch`. */
export const withZone = (m: MotionMode, id: string, patch: Partial<MotionZone>): Partial<MotionMode> => ({ zones: m.zones.map((z) => (z.id === id ? { ...z, ...patch } : z)) });

/**
 * Zones du parcours : nom, image (carte du menu « Parcours de visite »), ordre. Choisir
 * une zone affiche ses plans juste en dessous (et ses pastilles dans Interface).
 */
export function ZoneList({ motion, onChange, readOnly }: { motion: MotionMode; onChange: (patch: Partial<MotionMode>) => void; readOnly?: boolean }) {
  const { zone, select } = useEditedZone(motion);
  const zones = motion.zones;
  const move = (i: number, d: number) => {
    const next = [...zones];
    const [z] = next.splice(i, 1);
    next.splice(i + d, 0, z);
    onChange({ zones: next });
  };
  /** Copie d'une zone (plans et pastilles), juste après elle. */
  const duplicate = (i: number) => {
    const src = zones[i];
    const z: MotionZone = {
      ...newZone(`${src.name} (copie)`),
      image: src.image,
      shots: src.shots.map((x) => ({ ...structuredClone(x), id: newShotId() })),
      markers: src.markers.map((x) => ({ ...x, id: `m-${Math.random().toString(36).slice(2, 8)}` })),
    };
    const next = [...zones];
    next.splice(i + 1, 0, z);
    onChange({ zones: next });
    select(z.id);
  };
  const add = () => {
    const z = newZone(`Zone ${zones.length + 1}`);
    onChange({ zones: [...zones, z] });
    select(z.id);
  };
  return (
    <div className="bo-zones">
      <div className="bo-scn__sub">
        <b>Zones de visite</b>
        <small>
          Chaque zone a ses propres plans et pastilles : cliquez une zone pour afficher ses plans, plus bas (« Ajouter une zone » part de zéro, la copie reprend ceux de la zone). Avec deux zones ou plus, « Visite guidée » ouvre le menu « Parcours de visite » et la collection se filtre par zone
          (œuvres qui ont une pastille dans la zone).
        </small>
      </div>
      {!zones.length && <p className="bo-scn__help">Aucune zone : ajoutez-en une pour créer les plans du parcours.</p>}
      <ul className="bo-zones__list">
        {zones.map((z, i) => {
          const on = z.id === zone?.id;
          return (
            <li
              key={z.id}
              className={`bo-item bo-zone${on ? ' is-on' : ''}`}
              title={on ? undefined : 'Afficher les plans de cette zone'}
              onClick={(e) => {
                // Un clic sur la zone (hors champs et boutons) affiche ses plans.
                if (!(e.target as HTMLElement).closest('input, button, select, textarea, a')) select(z.id);
              }}
            >
              <div className="bo-item__head">
                <button type="button" className="bo-zone__pick" aria-pressed={on} title="Éditer cette zone (plans, pastilles)" onClick={() => select(z.id)}>
                  {z.image ? <img src={withBase(z.image)} alt="" /> : <Icon.image size={16} />}
                </button>
                <input className="bo-input" value={z.name} readOnly={readOnly} aria-label="Nom de la zone" onFocus={() => select(z.id)} onChange={(e) => onChange(withZone(motion, z.id, { name: e.currentTarget.value }))} />
              </div>
              <div className="bo-zone__bar">
                <span className="bo-scn__actions">
                  <small className="bo-zone__count">
                    {z.shots.length} plan{z.shots.length > 1 ? 's' : ''} · {z.markers.length} pastille{z.markers.length > 1 ? 's' : ''}
                    {on ? ' · plans affichés plus bas' : ''}
                  </small>
                  <Button variant="ghost" icon={<Icon.copy size={15} />} title="Dupliquer la zone (plans et pastilles)" disabled={readOnly} onClick={() => duplicate(i)} />
                  <Button variant="ghost" icon={<Icon.chevronUp size={15} />} title="Monter" disabled={readOnly || i === 0} onClick={() => move(i, -1)} />
                  <Button variant="ghost" icon={<Icon.chevronDown size={15} />} title="Descendre" disabled={readOnly || i === zones.length - 1} onClick={() => move(i, 1)} />
                  <Button
                    variant="ghost"
                    icon={<Icon.trash size={15} />}
                    title={zones.length > 1 ? 'Supprimer cette zone (ses plans et ses pastilles)' : 'Le parcours garde au moins une zone'}
                    disabled={readOnly || zones.length < 2}
                    onClick={() => {
                      if (!window.confirm(`Supprimer la zone « ${z.name} », ses ${z.shots.length} plans et ses pastilles ?`)) return;
                      onChange({ zones: zones.filter((x) => x.id !== z.id) });
                      if (on) select(null);
                    }}
                  />
                </span>
              </div>
              {on && (
                <ThumbnailUI
                  value={z.image}
                  onChange={(image) => onChange(withZone(motion, z.id, { image }))}
                  name={z.id}
                  label="Image du menu (sinon : vignette de sa première œuvre)"
                  prefix={`zone-${z.id}`}
                  empty="Aucune image"
                />
              )}
            </li>
          );
        })}
      </ul>
      {!readOnly && (
        <div className="bo-scn__bar">
          <Button variant="dashed" icon={<Icon.plus size={15} />} onClick={add}>
            Ajouter une zone
          </Button>
        </div>
      )}
    </div>
  );
}

/** Choix de la zone dont on édite les plans (au-dessus de la liste des plans). */
export function ZonePicker({ motion }: { motion: MotionMode }) {
  const { zone, select } = useEditedZone(motion);
  if (!zone) return null;
  if (motion.zones.length < 2) return null;
  return (
    <label className="bo-cut__row bo-zone__picker">
      <span>Plans de la zone</span>
      <select className="bo-input" value={zone.id} onChange={(e) => select(e.currentTarget.value)}>
        {motion.zones.map((z) => (
          <option key={z.id} value={z.id}>
            {z.name || 'Zone sans nom'} · {z.shots.length} plan{z.shots.length > 1 ? 's' : ''}
          </option>
        ))}
      </select>
    </label>
  );
}
