import { useEffect, useState } from 'react';
import { isSplat, type SceneObject } from '../viewer/config/scene-model';
import { useViewer } from './bridge';
import { Slider } from './fields';

/**
 * Outliner → « Affichage selon la distance » : distance d'affichage en mètres (l'objet est
 * masqué quand la caméra est plus loin que cela de sa boîte englobante ; un nuage masqué
 * libère sa mémoire) et, pour un nuage de splats, priorité de détail face aux autres nuages.
 */
export function ObjectRange({ object, onChange }: { object: SceneObject; onChange: (patch: Partial<SceneObject>) => void }) {
  const viewer = useViewer();
  const [live, setLive] = useState<{ d: number | null; out: boolean }>({ d: null, out: false });
  useEffect(() => {
    if (!viewer) return;
    const tick = () => setLive({ d: viewer.objects.distance(object.id), out: viewer.objects.outOfRange(object.id) });
    tick();
    const id = window.setInterval(tick, 400);
    return () => window.clearInterval(id);
  }, [viewer, object.id]);

  const on = object.maxDistance !== undefined;
  const setDist = (d: number | undefined) => {
    onChange({ maxDistance: d });
    viewer?.objects.setMaxDistance(object.id, d);
  };
  const splat = isSplat(object);
  const fr = (n: number) => Math.round(n).toLocaleString('fr-FR');

  return (
    <div className="bo-field">
      <span className="bo-field__label">Affichage selon la distance</span>
      <label className="bo-field bo-switch">
        <span className="bo-switch__text">
          <span className="bo-field__label">Masquer au-delà d’une distance</span>
          <span className="bo-field__hint">Distance entre la caméra et la boîte englobante de l’objet{splat ? ' ; masqué, le nuage libère sa mémoire' : ''}</span>
        </span>
        <input type="checkbox" role="switch" checked={on} onChange={(e) => setDist(e.currentTarget.checked ? Math.max(10, Math.ceil(((live.d ?? 0) + 50) / 10) * 10) : undefined)} />
        <span className="bo-switch__track" aria-hidden="true" />
      </label>
      {on && <Slider label="Distance d’affichage" min={5} max={3000} step={5} value={object.maxDistance ?? 100} onChange={(d) => setDist(Math.max(1, Math.round(d)))} />}
      <span className="bo-field__hint bo-mono">
        {live.d === null ? (splat ? 'Boîte du nuage : en attente de ses premiers morceaux' : 'Boîte : en attente du chargement') : `Caméra à ${fr(live.d)} m de l’objet${live.out ? ' · hors de portée (masqué)' : ''}`}
      </span>
      {splat && (
        <>
          <Slider
            label="Priorité de détail"
            min={0.25}
            max={4}
            step={0.05}
            unit={null}
            value={object.lodDetail ?? 1}
            onChange={(v) => {
              const lodDetail = Math.abs(v - 1) < 1e-3 ? undefined : v;
              onChange({ lodDetail } as Partial<SceneObject>);
              viewer?.objects.setLodDetail(object.id, lodDetail);
            }}
          />
          <span className="bo-field__hint">Part de ce nuage dans le budget de splats : au-dessus de 1, il est affiné avant les autres ; en dessous, après.</span>
        </>
      )}
    </div>
  );
}
