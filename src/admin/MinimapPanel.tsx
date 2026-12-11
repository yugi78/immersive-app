import { DEFAULT_MINIMAP, type DesignConfig, type MinimapDesign } from '../viewer/config/design';
import { isSplat } from '../viewer/config/scene-model';
import { useViewer } from './bridge';
import { Button } from './tourFields';
import { Icon } from './icons';
import { saveStructure, setStructure, useStructure } from './structureStore';

/**
 * Onglet Interface › Mini-carte : titre, bouton d'agrandissement, points des œuvres,
 * couleurs, et objets de la scène dessinés sur le plan (case « Mini-carte » de l'outliner).
 * Le plan montre toujours la position de la caméra.
 */
export function MinimapPanel({ design, onChange, readOnly }: { design: DesignConfig; onChange: (v: DesignConfig) => void; readOnly?: boolean }) {
  const viewer = useViewer();
  const { state, dirty, status } = useStructure();
  const m = { ...DEFAULT_MINIMAP, ...design.minimap };
  const set = (patch: Partial<MinimapDesign>) => onChange({ ...design, minimap: { ...m, ...patch } });
  const check = (label: string, hint: string, on: boolean, change: (v: boolean) => void) => (
    <label className="bo-cut__row">
      <span>
        {label}
        <small className="bo-scn__hint"> {hint}</small>
      </span>
      <input type="checkbox" checked={on} disabled={readOnly} onChange={(e) => change(e.currentTarget.checked)} />
    </label>
  );
  const objects = state.objects;
  const toggleObject = (id: string, on: boolean) => {
    const o = objects.find((x) => x.id === id);
    if (!o) return;
    const map = { ...o.map, minimap: on || undefined };
    const clean = Object.fromEntries(Object.entries(map).filter(([, x]) => x));
    setStructure((s) => ({ ...s, objects: s.objects.map((x) => (x.id === id ? { ...x, map: Object.keys(clean).length ? clean : undefined } : x)) }));
    viewer?.objects.setMap(id, clean);
  };
  return (
    <div className="bo-scn__wrap">
      <div className="bo-scn__section">
        <div className="bo-scn__sechead">
          <b>Contenu</b>
          <small>Le plan montre toujours la position de la caméra</small>
        </div>
        <label className="bo-cut__row bo-cut__row--top">
          <span>Titre</span>
          <input className="bo-input" value={m.title} maxLength={60} placeholder="Aucun titre" disabled={readOnly} onChange={(e) => set({ title: e.currentTarget.value.replace(/[<>]/g, '') })} />
        </label>
        {check('Bouton d’agrandissement', 'ouvre la carte ; son icône se règle plus bas', m.expand, (expand) => set({ expand }))}
        {check('Points des œuvres', 'sinon la position de la caméra seule', m.works, (works) => set({ works }))}
        {check('Plan en négatif', 'effet « rayon X » ; sinon couleurs d’origine', m.invert, (invert) => set({ invert }))}
      </div>
      <div className="bo-scn__section">
        <div className="bo-scn__sechead">
          <b>Objets dessinés</b>
          <small>Vus de dessus, une fois au chargement ; redessinés tout de suite dans l’aperçu</small>
        </div>
        {objects.map((o) => (
          <label key={o.id} className="bo-cut__row">
            <span>
              {o.name || o.id}
              <small className="bo-scn__hint"> {isSplat(o) ? 'splats : pas encore dessinés sur le plan' : 'maillage'}</small>
            </span>
            <input type="checkbox" checked={!isSplat(o) && !!o.map?.minimap} disabled={readOnly || isSplat(o)} onChange={(e) => toggleObject(o.id, e.currentTarget.checked)} />
          </label>
        ))}
        {dirty && (
          <div className="bo-insp__save">
            <span>Objets de la mini-carte changés : la structure de la scène n’est pas enregistrée.</span>
            <Button variant="primary" icon={<Icon.upload size={15} />} disabled={status?.kind === 'busy'} onClick={() => void saveStructure()}>
              Enregistrer la structure
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
