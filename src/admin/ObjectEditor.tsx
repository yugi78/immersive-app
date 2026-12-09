import { useEffect, useState } from 'react';
import { IDENTITY, isSplat, isTiled, type ObjectTransform, type SceneObject } from '../viewer/config/scene-model';
import type { Vec3 } from '../viewer/config/types';
import { bridge, useViewer } from './bridge';
import { Icon } from './icons';
import { Inspect } from './inspector';
import { Button, XYZ } from './tourFields';
import { AlignTargets } from './AlignTargets';
import { SplatClassify } from './SplatClassify';
import { ModelImport } from './ModelImport';
import { ScanTiler } from './ScanTiler';
import { SplatImport } from './SplatImport';
import { kindIcon, kindName, Section } from './StructurePanel';
import { setStructure, useStructure } from './structureStore';
import { useSelectedObject } from './selectionStore';

/**
 * Onglet Éditeur, partie « objets » (administration complète, en local) : préparer les données
 * 3D. Liste des objets (sélection partagée avec l'onglet Scène) ; à droite, l'objet choisi :
 * placement, calage sur un autre objet, tri d'un nuage. Plus bas, import et conversion.
 * Le géoréférencement de la scène (GeoPanel) suit dans le même onglet.
 */
export function ObjectEditor() {
  const viewer = useViewer();
  const { state } = useStructure();
  const [sel, setSel] = useSelectedObject();
  const [gizmo, setGizmo] = useState<'translate' | 'rotate' | 'scale' | null>(null);
  const { objects } = state;
  const selected = objects.find((o) => o.id === sel) ?? null;

  const patchObject = (id: string, patch: Partial<SceneObject>) =>
    setStructure((s) => ({ ...s, objects: s.objects.map((o) => (o.id === id ? ({ ...o, ...patch } as SceneObject) : o)) }));

  // Surlignage de l'objet choisi ; gizmo retiré au changement d'objet et en quittant l'onglet.
  useEffect(() => {
    const ed = viewer?.editor;
    if (!ed) return;
    ed.detachGizmo();
    setGizmo(null);
    ed.highlight(sel ? viewer.objects.root(sel) : null);
  }, [viewer, sel]);
  useEffect(
    () => () => {
      viewer?.editor?.detachGizmo();
      viewer?.editor?.highlight(null);
    },
    [viewer],
  );

  const setTransform = (o: SceneObject, t: ObjectTransform) => {
    patchObject(o.id, { transform: t } as Partial<SceneObject>);
    viewer?.objects.setTransform(o.id, t);
    if (viewer?.editor) viewer.editor.highlight(viewer.objects.root(o.id));
  };
  const toggleGizmo = (o: SceneObject, mode: 'translate' | 'rotate' | 'scale') => {
    const ed = viewer?.editor;
    const root = viewer?.objects.root(o.id);
    if (!ed || !root) return;
    if (gizmo === mode) {
      ed.detachGizmo();
      setGizmo(null);
      ed.highlight(root);
      return;
    }
    ed.attachObject(`object:${o.id}`, root, mode, (t) => patchObject(o.id, { transform: t } as Partial<SceneObject>));
    setGizmo(mode);
  };

  const t: ObjectTransform = (selected && !isTiled(selected) && selected.transform) || IDENTITY;
  const missing = !!selected && !viewer?.objects.root(selected.id);

  return (
    <>
      <Section title="Objets" icon={<Icon.move size={16} />} actions={<span className="bo-field__hint">placer, caler, trier</span>}>
        <small className="bo-field__hint">Choisissez un objet : son placement, son calage et le tri de ses splats s’ouvrent à droite. Seul cet objet bouge.</small>
        <ul className="bo-outliner" role="listbox" aria-label="Objets à éditer">
          {objects.map((o) => (
            <li key={o.id} role="option" aria-selected={o.id === sel} className={`bo-outliner__row${o.id === sel ? ' is-on' : ''}${o.visible === false ? ' is-hidden' : ''}`}>
              <button type="button" className="bo-outliner__main" aria-pressed={o.id === sel} onClick={() => setSel(o.id === sel ? null : o.id)}>
                <span className="bo-outliner__icon">{kindIcon(o)}</span>
                <span className="bo-outliner__name">{o.name || o.id}</span>
                {o.reference && (
                  <span className="bo-tag bo-tag--accent" title="Objet de référence">
                    réf.
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
      </Section>

      {selected && (
        <Inspect
          id={`edit:${selected.id}`}
          open
          close={() => setSel((x) => (x === selected.id ? null : x))}
          title={selected.name || selected.id}
          subtitle={`${kindName(selected)} · édition`}
          icon={kindIcon(selected)}
        >
          <div className="bo-inspector">
            {missing && <p className="bo-warn">Objet absent de l’aperçu (ajouté depuis le dernier chargement) : enregistrez la structure, puis rechargez l’aperçu.</p>}
            {isTiled(selected) ? (
              <small className="bo-field__hint">Ensemble tuilé : placé par son manifeste, pas d’édition ici.</small>
            ) : (
              <>
                <div className="bo-field">
                  <span className="bo-field__label">Placement (en plus de celui du fichier)</span>
                  {selected.reference && (
                    <p className="bo-warn">Objet de référence : le déplacer décale aussi le centre, le sol et le focus, mais pas les points déjà placés (visite, carte).</p>
                  )}
                  <span className="bo-field__hint">Position (m)</span>
                  <XYZ value={t.position as Vec3} onChange={(p) => setTransform(selected, { ...t, position: p })} />
                  <span className="bo-field__hint">Rotation (°)</span>
                  <XYZ value={t.rotation as Vec3} onChange={(r) => setTransform(selected, { ...t, rotation: r })} />
                  <span className="bo-field__hint">Échelle</span>
                  <XYZ value={t.scale as Vec3} onChange={(sc) => setTransform(selected, { ...t, scale: sc })} />
                  <div className="bo-row">
                    <Button on={gizmo === 'translate'} icon={<Icon.move size={15} />} disabled={!viewer?.editor || missing} onClick={() => toggleGizmo(selected, 'translate')}>
                      Déplacer
                    </Button>
                    <Button on={gizmo === 'rotate'} icon={<Icon.rotate size={15} />} disabled={!viewer?.editor || missing} onClick={() => toggleGizmo(selected, 'rotate')}>
                      Tourner
                    </Button>
                    <Button on={gizmo === 'scale'} icon={<Icon.frame size={15} />} disabled={!viewer?.editor || missing} onClick={() => toggleGizmo(selected, 'scale')}>
                      Échelle
                    </Button>
                    <Button variant="ghost" icon={<Icon.undo size={15} />} title="Réinitialiser le placement" onClick={() => setTransform(selected, IDENTITY)} />
                  </div>
                </div>
                <AlignTargets
                  object={selected}
                  objects={objects}
                  transform={t}
                  onApply={(align, tr) => {
                    patchObject(selected.id, { align, transform: tr } as Partial<SceneObject>);
                    viewer?.objects.setTransform(selected.id, tr);
                    if (viewer?.editor && !bridge.gizmoKey) viewer.editor.highlight(viewer.objects.root(selected.id));
                  }}
                />
                {isSplat(selected) && <SplatClassify object={selected} transform={t} />}
              </>
            )}
          </div>
        </Inspect>
      )}
    </>
  );
}

/** Onglet Éditeur, partie « import » : modèles, scans à tuiler, nuages de splats. */
export function ImportTools() {
  const { state, dirty } = useStructure();
  return (
    <Section title="Importer et convertir" defaultOpen={false} icon={<Icon.upload size={16} />}>
      <ModelImport objects={state.objects.map((o) => ({ id: o.id, name: o.name }))} materials={Object.keys(state.materials)} dirty={dirty} />
      <ScanTiler dirty={dirty} />
      <SplatImport dirty={dirty} />
    </Section>
  );
}
