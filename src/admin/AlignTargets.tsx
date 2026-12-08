import { useEffect, useMemo, useRef, useState } from 'react';
import { Euler, MathUtils, Quaternion, Vector3 } from 'three';
import { isSplat, type AlignDef, type ObjectTransform, type SceneObject } from '../viewer/config/scene-model';
import type { Vec3 } from '../viewer/config/types';
import { solveAlignment, type AlignPair } from '../viewer/editor/align';
import { bridge, useViewer } from './bridge';
import { Icon } from './icons';
import { Button, GizmoButton } from './tourFields';

/**
 * RECALAGE PAR CIBLES (points de contrôle) d'un objet (nuage de splats, maillage) sur une
 * référence : chaque paire relie un point de l'objet à un point visé sur la référence.
 * Position, rotation et échelle sont recalculées à chaque changement : ajout d'une paire,
 * cible déplacée au gizmo (en direct, pour ajuster à l'œil), paire retirée.
 *   1 paire : translation ; 2 : + échelle et rotation autour de la verticale ; 3 et plus : libre.
 */
type Step = 'source' | 'target' | null;

const quat = (t: ObjectTransform) => {
  const [x, y, z] = t.rotation.map((d) => MathUtils.degToRad(d));
  return new Quaternion().setFromEuler(new Euler(x, y, z, 'XYZ'));
};
/** Point du repère de l'objet → scène (échelle, rotation, position). */
const toWorld = (t: ObjectTransform, p: Vec3): Vec3 =>
  new Vector3(...p).multiply(new Vector3(...t.scale)).applyQuaternion(quat(t)).add(new Vector3(...t.position)).toArray() as Vec3;
/** Point de la scène → repère de l'objet. */
const toLocal = (t: ObjectTransform, p: Vec3): Vec3 =>
  new Vector3(...p).sub(new Vector3(...t.position)).applyQuaternion(quat(t).invert()).divide(new Vector3(...t.scale)).toArray() as Vec3;

export function AlignTargets({
  object,
  objects,
  transform,
  onApply,
}: {
  object: SceneObject;
  objects: SceneObject[];
  transform: ObjectTransform;
  /** Paires et placement recalculé (enregistrés avec la structure, appliqués à l'aperçu). */
  onApply: (align: AlignDef | undefined, transform: ObjectTransform) => void;
}) {
  const viewer = useViewer();
  const ed = viewer?.editor;
  const pairs = useMemo(() => object.align?.pairs ?? [], [object.align]);
  const [step, setStep] = useState<Step>(null);
  // Valeurs à jour pour les rappels du gizmo (appelés pendant le glisser).
  const latest = useRef({ pairs, transform });
  latest.current = { pairs, transform };
  // Placement à l'ouverture du panneau pour cet objet : « Revenir au placement d'avant ».
  const before = useRef<{ id: string; align: AlignDef | undefined; transform: ObjectTransform } | null>(null);
  if (before.current?.id !== object.id) before.current = { id: object.id, align: object.align, transform };

  const solved = useMemo(() => solveAlignment(pairs, { rotation: transform.rotation, scale: transform.scale[0] }), [pairs, transform]);

  /** Nouvelles paires → placement recalculé et appliqué. */
  const apply = (next: AlignPair[]) => {
    const t = latest.current.transform;
    if (!next.length) return onApply(undefined, t);
    const r = solveAlignment(next, { rotation: t.rotation, scale: t.scale[0] })!;
    onApply({ pairs: next }, { position: r.position, rotation: r.rotation, scale: [r.scale, r.scale, r.scale] });
  };

  // Repères dans la vue 3D : point de l'objet (orange, suit l'objet) → cible (bleu-vert).
  useEffect(() => {
    ed?.setAlignHelpers({ pairs: pairs.map((p) => ({ source: toWorld(transform, p.source as Vec3), target: p.target as Vec3 })) });
  }, [ed, pairs, transform]);
  useEffect(
    () => () => {
      ed?.setAlignHelpers(null);
      if (bridge.gizmoKey?.startsWith('aln:')) {
        ed?.detachGizmo();
        bridge.setGizmoKey(null);
      }
    },
    [ed],
  );

  const root = viewer?.objects.root(object.id) ?? null;
  const moving = isSplat(object);
  /** Pointage sur l'objet lui-même (nuage seul, ou ce maillage seul). */
  const pickSource = () => (ed && root ? ed.pick({ targets: moving ? [] : [root], splats: moving }) : Promise.resolve(null));
  /** Pointage sur la référence : les autres objets affichés (le nuage recalé est traversé). */
  const pickTarget = () => {
    if (!ed || !viewer) return Promise.resolve(null);
    const others = objects.filter((o) => o.id !== object.id && o.visible !== false);
    const targets = others.filter((o) => !isSplat(o)).flatMap((o) => viewer.objects.root(o.id) ?? []);
    return ed.pick({ targets, splats: !moving && others.some(isSplat) });
  };

  const addPair = async () => {
    setStep('source');
    const s = await pickSource();
    if (!s) return setStep(null);
    setStep('target');
    const t = await pickTarget();
    setStep(null);
    if (!t) return;
    apply([...latest.current.pairs, { source: toLocal(latest.current.transform, s), target: t }]);
  };
  const repick = async (i: number, which: 'source' | 'target') => {
    setStep(which);
    const p = await (which === 'source' ? pickSource() : pickTarget());
    setStep(null);
    if (!p) return;
    const v = which === 'source' ? toLocal(latest.current.transform, p) : p;
    apply(latest.current.pairs.map((x, k) => (k === i ? { ...x, [which]: v } : x)));
  };
  const moveTarget = (i: number, v: Vec3) => apply(latest.current.pairs.map((x, k) => (k === i ? { ...x, target: v } : x)));
  const remove = (i: number) => {
    if (bridge.gizmoKey?.startsWith('aln:')) {
      ed?.detachGizmo();
      bridge.setGizmoKey(null);
    }
    apply(pairs.filter((_, k) => k !== i));
  };
  const cm = (m: number) => (m < 0.995 ? `${Math.round(m * 100)} cm` : `${m.toFixed(2).replace('.', ',')} m`);
  const modeText = !solved ? '' : solved.mode === 'translation' ? 'Translation seule (ajoutez une 2ᵉ paire pour l’échelle et la rotation)' : solved.mode === 'vertical' ? 'Échelle et rotation autour de la verticale (3 paires non alignées pour la rotation libre)' : 'Position, rotation et échelle libres';

  return (
    <div className="bo-field">
      <span className="bo-field__label">Recalage par cibles</span>
      <small className="bo-field__hint">
        Pointez un détail sur {moving ? 'le nuage' : 'cet objet'} (repère orange), puis le même détail sur la référence (repère bleu-vert). Le placement se recalcule à chaque paire ; déplacez une cible au gizmo pour
        ajuster à l’œil.
      </small>
      {pairs.map((p, i) => (
        <div key={i} className="bo-item">
          <div className="bo-item__head">
            <span className="bo-item__handle">
              <span className="bo-num">{i + 1}</span>
              Paire {i + 1}
              {solved && <small className="bo-field__hint"> · écart {cm(solved.residuals[i])}</small>}
            </span>
            <span className="bo-scn__actions">
              <GizmoButton markerKey={`aln:${i}:tgt`} label="" onMove={(v) => moveTarget(i, v)} />
              <Button variant="ghost" icon={<Icon.box size={15} />} title={`Repointer le point sur ${moving ? 'le nuage' : 'l’objet'}`} disabled={!ed || !!step} onClick={() => repick(i, 'source')} />
              <Button variant="ghost" icon={<Icon.target size={15} />} title="Repointer la cible sur la référence" disabled={!ed || !!step} onClick={() => repick(i, 'target')} />
              <Button variant="ghost" icon={<Icon.trash size={15} />} title="Retirer cette paire" disabled={!!step} onClick={() => remove(i)} />
            </span>
          </div>
        </div>
      ))}
      <Button variant="dashed" icon={<Icon.plus size={15} />} on={!!step} disabled={!ed || !root} onClick={() => !step && addPair()}>
        {step === 'source' ? `Cliquez sur ${moving ? 'le nuage' : 'l’objet'}… (Échap : annuler)` : step === 'target' ? 'Cliquez sur la référence… (Échap : annuler)' : 'Ajouter une paire'}
      </Button>
      {solved && (
        <small className="bo-field__hint">
          {modeText}. Écart moyen : {cm(solved.rms)} · échelle {solved.scale.toFixed(4).replace('.', ',')}
        </small>
      )}
      <div className="bo-row">
        {pairs.length > 0 && (
          <Button variant="ghost" icon={<Icon.trash size={15} />} title="Retirer toutes les paires (le placement actuel est gardé)" onClick={() => onApply(undefined, transform)}>
            Effacer les paires
          </Button>
        )}
        {before.current && JSON.stringify(before.current.transform) !== JSON.stringify(transform) && (
          <Button variant="ghost" icon={<Icon.undo size={15} />} title="Placement et paires tels qu’à l’ouverture de cet objet" onClick={() => onApply(before.current!.align, before.current!.transform)}>
            Revenir au placement d’avant
          </Button>
        )}
      </div>
    </div>
  );
}
