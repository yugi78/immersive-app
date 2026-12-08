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
 * référence, en trois temps (les deux objets se superposent souvent, d'où l'un puis l'autre) :
 *   1. points posés sur l'objet à caler, seul affiché (repères orange) ;
 *   2. mêmes détails, dans le même ordre, sur la référence, l'objet à caler masqué (bleu-vert) ;
 *   3. « Caler sur la cible » : position, rotation, échelle calculées sur les paires complètes.
 * Ensuite chaque point et chaque cible se déplace au gizmo, le calage suit en direct.
 *   1 paire : translation ; 2 : + échelle et rotation autour de la verticale ; 3 et plus : libre.
 */
type Phase = 'source' | 'target' | null;
type Point = AlignDef['pairs'][number];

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
const complete = (pts: Point[]) => pts.flatMap((p, i) => (p.source && p.target ? [{ i, pair: { source: p.source, target: p.target } as AlignPair }] : []));

export function AlignTargets({
  object,
  objects,
  transform,
  onApply,
}: {
  object: SceneObject;
  objects: SceneObject[];
  transform: ObjectTransform;
  /** Points et placement (enregistrés avec la structure, appliqués à l'aperçu). */
  onApply: (align: AlignDef | undefined, transform: ObjectTransform) => void;
}) {
  const viewer = useViewer();
  const ed = viewer?.editor;
  const points = useMemo(() => object.align?.pairs ?? [], [object.align]);
  const [phase, setPhase] = useState<Phase>(null);
  /** Calé au moins une fois (cette session) : un déplacement au gizmo recale en direct. */
  const [live, setLive] = useState(false);
  const latest = useRef({ points, transform, live });
  latest.current = { points, transform, live };
  // Placement à l'ouverture de cet objet : « Revenir au placement d'avant ».
  const before = useRef<{ id: string; align: AlignDef | undefined; transform: ObjectTransform } | null>(null);
  if (before.current?.id !== object.id) before.current = { id: object.id, align: object.align, transform };
  useEffect(() => setLive(false), [object.id]);

  const full = complete(points);
  const solved = useMemo(() => solveAlignment(complete(points).map((x) => x.pair), { rotation: transform.rotation, scale: transform.scale[0] }), [points, transform]);
  const residual = new Map(full.map((x, k) => [x.i, solved?.residuals[k] ?? 0]));

  /** Enregistre les points ; recale si demandé (bouton, ou gizmo une fois calé). */
  const commit = (next: Point[], recalc: boolean) => {
    const t = latest.current.transform;
    const align = next.length ? { pairs: next } : undefined;
    const pairs = complete(next).map((x) => x.pair);
    if (!recalc || !pairs.length) return onApply(align, t);
    const r = solveAlignment(pairs, { rotation: t.rotation, scale: t.scale[0] })!;
    onApply(align, { position: r.position, rotation: r.rotation, scale: [r.scale, r.scale, r.scale] });
  };

  // Repères dans la vue 3D (les points de l'objet suivent son placement).
  useEffect(() => {
    ed?.setAlignHelpers({ pairs: points.map((p) => ({ source: p.source ? toWorld(transform, p.source) : null, target: p.target ?? null })) });
  }, [ed, points, transform]);
  useEffect(
    () => () => {
      ed?.cancelPick();
      ed?.setAlignHelpers(null);
      if (bridge.gizmoKey?.startsWith('aln:')) {
        ed?.detachGizmo();
        bridge.setGizmoKey(null);
      }
    },
    [ed],
  );

  // Pendant la pose, Échap arrête la pose seulement (sans refermer le panneau de l'objet).
  useEffect(() => {
    if (!phase) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopImmediatePropagation();
      e.preventDefault();
      ed?.cancelPick();
    };
    window.addEventListener('keydown', onKey, { capture: true });
    return () => window.removeEventListener('keydown', onKey, { capture: true });
  }, [phase, ed]);

  const root = viewer?.objects.root(object.id) ?? null;
  const moving = isSplat(object);
  const others = objects.filter((o) => o.id !== object.id && o.visible !== false);

  /**
   * Pose des points sur l'objet (les autres masqués) ou sur la référence (l'objet masqué),
   * un par clic, jusqu'à Échap ou « Terminer ». Glisser tourne toujours la vue.
   */
  const place = async (which: 'source' | 'target') => {
    if (!ed || !viewer || !root || phase) return;
    if (bridge.gizmoKey?.startsWith('aln:')) {
      ed.detachGizmo();
      bridge.setGizmoKey(null);
    }
    const hide = which === 'source' ? others.map((o) => o.id) : [object.id];
    hide.forEach((id) => viewer.objects.setVisible(id, false));
    if (which === 'source' && object.visible === false) viewer.objects.setVisible(object.id, true);
    setPhase(which);
    try {
      const opts =
        which === 'source'
          ? { targets: moving ? [] : [root], splats: moving, click: true }
          : { targets: others.filter((o) => !isSplat(o)).flatMap((o) => viewer.objects.root(o.id) ?? []), splats: others.some(isSplat), click: true };
      for (;;) {
        const p = await ed.pick(opts);
        if (!p) break;
        const { points: cur, transform: t, live: isLive } = latest.current;
        const v = which === 'source' ? toLocal(t, p) : p;
        const k = cur.findIndex((x) => !x[which]);
        const next = k >= 0 ? cur.map((x, i) => (i === k ? { ...x, [which]: v } : x)) : [...cur, { [which]: v }];
        commit(next, isLive);
        // Laisse React relire les points avant le clic suivant.
        await new Promise((r) => setTimeout(r, 0));
      }
    } finally {
      // Visibilités telles qu'enregistrées dans la structure.
      for (const o of objects) viewer.objects.setVisible(o.id, o.visible !== false);
      setPhase(null);
    }
  };

  const movePoint = (i: number, which: 'source' | 'target', world: Vec3) => {
    const { points: cur, transform: t, live: isLive } = latest.current;
    const v = which === 'source' ? toLocal(t, world) : world;
    commit(cur.map((x, k) => (k === i ? { ...x, [which]: v } : x)), isLive);
  };
  const remove = (i: number) => {
    if (bridge.gizmoKey?.startsWith('aln:')) {
      ed?.detachGizmo();
      bridge.setGizmoKey(null);
    }
    commit(points.filter((_, k) => k !== i), live);
  };
  const cm = (m: number) => (m < 0.995 ? `${Math.round(m * 100)} cm` : `${m.toFixed(2).replace('.', ',')} m`);
  const what = moving ? 'le nuage' : 'l’objet';
  const nSource = points.filter((p) => p.source).length;
  const nTarget = points.filter((p) => p.target).length;
  const modeText = !solved ? '' : solved.mode === 'translation' ? 'Translation seule (2 paires : échelle et rotation)' : solved.mode === 'vertical' ? 'Échelle et rotation autour de la verticale (3 paires non alignées : rotation libre)' : 'Position, rotation et échelle libres';

  return (
    <div className="bo-field">
      <span className="bo-field__label">Recalage par cibles</span>
      <small className="bo-field__hint">
        1. Posez des points sur {what} (seul affiché). 2. Posez les mêmes détails, dans le même ordre, sur la référence ({what} masqué). 3. « Caler sur la cible ». Ensuite, déplacez un point ou une cible au gizmo : le
        calage suit. Un clic pose un point, glisser tourne la vue, Échap arrête.
      </small>
      <div className="bo-row">
        <Button icon={<Icon.box size={15} />} on={phase === 'source'} disabled={!ed || !root || (!!phase && phase !== 'source')} onClick={() => (phase === 'source' ? ed?.cancelPick() : place('source'))}>
          {phase === 'source' ? 'Terminer' : `Points sur ${what} (${nSource})`}
        </Button>
        <Button icon={<Icon.target size={15} />} on={phase === 'target'} disabled={!ed || !root || (!!phase && phase !== 'target')} onClick={() => (phase === 'target' ? ed?.cancelPick() : place('target'))}>
          {phase === 'target' ? 'Terminer' : `Cibles sur la référence (${nTarget})`}
        </Button>
      </div>
      {phase && (
        <p className="bo-warn">
          {phase === 'source'
            ? `Cliquez des détails sur ${what} : point ${(points.findIndex((p) => !p.source) + 1 || points.length + 1)} à poser.`
            : `Cliquez sur la référence le détail du point ${(points.findIndex((p) => !p.target) + 1 || points.length + 1)}.`}
        </p>
      )}
      {points.map((p, i) => (
        <div key={i} className="bo-item">
          <div className="bo-item__head">
            <span className="bo-item__handle">
              <span className="bo-num">{i + 1}</span>
              <small className="bo-field__hint">
                {p.source ? 'objet ✓' : 'objet —'} · {p.target ? 'cible ✓' : 'cible —'}
                {residual.has(i) && ` · écart ${cm(residual.get(i)!)}`}
              </small>
            </span>
            <span className="bo-scn__actions">
              {p.source && <GizmoButton markerKey={`aln:${i}:src`} label="" onMove={(v) => movePoint(i, 'source', v)} />}
              {p.target && <GizmoButton markerKey={`aln:${i}:tgt`} label="" onMove={(v) => movePoint(i, 'target', v)} />}
              <Button variant="ghost" icon={<Icon.trash size={15} />} title="Retirer ce point et sa cible" disabled={!!phase} onClick={() => remove(i)} />
            </span>
          </div>
        </div>
      ))}
      <Button
        variant="primary"
        icon={<Icon.target size={15} />}
        disabled={!full.length || !!phase}
        title={full.length ? undefined : 'Il faut au moins un point avec sa cible'}
        onClick={() => {
          commit(points, true);
          setLive(true);
        }}
      >
        Caler sur la cible
      </Button>
      {solved && (
        <small className="bo-field__hint">
          {live ? `${modeText}. Écart moyen : ${cm(solved.rms)} · échelle ${solved.scale.toFixed(4).replace('.', ',')}` : `${full.length} paire${full.length > 1 ? 's' : ''} complète${full.length > 1 ? 's' : ''} : écart actuel ${cm(Math.sqrt(full.reduce((a, x) => a + new Vector3(...toWorld(transform, x.pair.source)).distanceToSquared(new Vector3(...x.pair.target)), 0) / full.length))}`}
        </small>
      )}
      <div className="bo-row">
        {points.length > 0 && (
          <Button variant="ghost" icon={<Icon.trash size={15} />} disabled={!!phase} title="Retirer tous les points (le placement actuel est gardé)" onClick={() => onApply(undefined, transform)}>
            Effacer les points
          </Button>
        )}
        {before.current && JSON.stringify(before.current.transform) !== JSON.stringify(transform) && (
          <Button
            variant="ghost"
            icon={<Icon.undo size={15} />}
            disabled={!!phase}
            title="Placement et points tels qu’à l’ouverture de cet objet"
            onClick={() => {
              setLive(false);
              onApply(before.current!.align, before.current!.transform);
            }}
          >
            Revenir au placement d’avant
          </Button>
        )}
      </div>
    </div>
  );
}
