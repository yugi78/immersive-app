import { useEffect, useMemo, useRef, useState } from 'react';
import { Euler, MathUtils, Quaternion, Vector3 } from 'three';
import { isSplat, type AlignDef, type ObjectTransform, type SceneObject } from '../viewer/config/scene-model';
import type { Vec3 } from '../viewer/config/types';
import { solveAlignment, type AlignPair } from '../viewer/editor/align';
import { lambertToScene, type V3 } from '../viewer/geo/geoAlign';
import { bridge, useViewer } from './bridge';
import { kAt } from './GeoPanel';
import { heightAt } from './GeoPoints';
import { Icon } from './icons';
import { setAligning } from './selectionStore';
import { useStructure } from './structureStore';
import { Button, GizmoButton } from './tourFields';

/**
 * RECALAGE PAR CIBLES (points de contrôle) d'un objet (nuage de splats, maillage), en trois
 * temps (les deux se superposent souvent, d'où l'un puis l'autre) :
 *   1. points posés sur l'objet à caler, seul affiché (repères orange) ;
 *   2. mêmes détails, dans le même ordre, sur une cible, l'objet masqué (bleu-vert) :
 *      - sur les autres objets (cible gardée dans le repère de la scène),
 *      - ou sur la carte IGN (cible gardée en Lambert 93, altitude lue dans le LiDAR HD ;
 *        convertie par la géo-origine : la scène calée ensuite, la cible suit la carte) ;
 *   3. « Caler sur la cible » : position, rotation, échelle de l'objet seul.
 * Ensuite chaque point et chaque cible se déplace au gizmo, le calage suit en direct.
 *   1 paire : translation ; 2 : + échelle et rotation autour de la verticale ; 3 et plus : libre.
 *
 * Dans l'onglet Éditeur, la scène est posée sur la carte (groupe « tronc » tourné et mis à
 * l'échelle) : les points cliqués et les repères passent par ce groupe (vue ↔ scène).
 */
type Phase = 'source' | 'target' | null;
type Point = AlignDef['pairs'][number];
type Surface = 'mnt' | 'mns';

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
const hasTarget = (p: Point) => !!(p.target || p.lambert);
const mm = (v: number[]) => v.map((x) => Math.round(x * 1000) / 1000) as [number, number, number];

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
  const geo = useStructure().state.geo;
  const k = geo ? kAt(geo.origin[0], geo.origin[1]) : 1;
  const points = useMemo(() => object.align?.pairs ?? [], [object.align]);
  const [phase, setPhase] = useState<Phase>(null);
  const map = viewer?.geo.map ?? null;
  const [targetOn, setTargetOn] = useState<'objects' | 'map'>(() => (points.some((p) => p.lambert) ? 'map' : 'objects'));
  const [surface, setSurface] = useState<Surface>('mnt');
  const [info, setInfo] = useState<Record<number, string>>({});
  /** Calé au moins une fois (cette session) : un déplacement au gizmo recale en direct. */
  const [live, setLive] = useState(false);

  /** Cible d'une paire dans le repère de la scène (carte : par la géo-origine). */
  const targetOf = (p: Point, g = geo, kk = k): Vec3 | undefined => (p.target ? p.target : p.lambert && g ? (lambertToScene(g, kk, p.lambert as V3) as Vec3) : undefined);
  const complete = (pts: Point[], g = geo, kk = k) =>
    pts.flatMap((p, i) => {
      const target = targetOf(p, g, kk);
      return p.source && target ? [{ i, pair: { source: p.source, target } as AlignPair }] : [];
    });

  const latest = useRef({ points, transform, live, geo, k });
  latest.current = { points, transform, live, geo, k };
  // Placement à l'ouverture de cet objet : « Revenir au placement d'avant ».
  const before = useRef<{ id: string; align: AlignDef | undefined; transform: ObjectTransform } | null>(null);
  if (before.current?.id !== object.id) before.current = { id: object.id, align: object.align, transform };
  useEffect(() => {
    setLive(false);
    setInfo({});
  }, [object.id]);

  // Vue ↔ scène : par le groupe qui pose la scène sur la carte (onglet Éditeur), sinon identique.
  const sceneOf = (p: Vec3): Vec3 => {
    const t = viewer?.geo.trunk;
    return t ? (t.worldToLocal(new Vector3(...p)).toArray() as Vec3) : p;
  };
  const viewOf = (p: Vec3): Vec3 => {
    const t = viewer?.geo.trunk;
    if (!t) return p;
    t.updateMatrixWorld(true);
    return t.localToWorld(new Vector3(...p)).toArray() as Vec3;
  };

  const full = complete(points);
  const solved = useMemo(
    () => solveAlignment(complete(points).map((x) => x.pair), { rotation: transform.rotation, scale: transform.scale[0] }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [points, transform, geo, k],
  );
  const residual = new Map(full.map((x, n) => [x.i, solved?.residuals[n] ?? 0]));

  /** Enregistre les points ; recale si demandé (bouton, ou gizmo une fois calé). */
  const commit = (next: Point[], recalc: boolean) => {
    const { transform: t, geo: g, k: kk } = latest.current;
    const align = next.length ? { pairs: next } : undefined;
    const pairs = complete(next, g, kk).map((x) => x.pair);
    if (!recalc || !pairs.length) return onApply(align, t);
    const r = solveAlignment(pairs, { rotation: t.rotation, scale: t.scale[0] })!;
    onApply(align, { position: r.position, rotation: r.rotation, scale: [r.scale, r.scale, r.scale] });
  };

  // Repères dans la vue 3D (les points de l'objet suivent son placement, les cibles de carte la géo-origine).
  useEffect(() => {
    ed?.setAlignHelpers({
      pairs: points.map((p) => {
        const target = targetOf(p);
        return { source: p.source ? viewOf(toWorld(transform, p.source)) : null, target: target ? viewOf(target) : null };
      }),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ed, points, transform, geo, k]);
  useEffect(
    () => () => {
      ed?.cancelPick();
      ed?.setAlignHelpers(null);
      setAligning(false);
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
  const onMap = targetOn === 'map';

  /** Altitude du LiDAR pour la cible de carte n° i (après pose ou déplacement). */
  const snapHeight = async (i: number, surf: Surface) => {
    const l = latest.current.points[i]?.lambert;
    if (!l) return;
    setInfo((s) => ({ ...s, [i]: 'altitude…' }));
    const r = await heightAt(l[0], l[1], surf);
    const cur = latest.current.points;
    const now = cur[i]?.lambert;
    if (!now || now[0] !== l[0] || now[1] !== l[1]) return;
    setInfo((s) => ({ ...s, [i]: r ? r.from : 'altitude indisponible (celle de la carte est gardée)' }));
    if (!r) return;
    commit(
      cur.map((x, n) => (n === i ? { ...x, lambert: [l[0], l[1], Math.round(r.h * 1000) / 1000] as V3, surface: surf === 'mns' ? ('mns' as const) : undefined } : x)),
      latest.current.live,
    );
  };

  /** Cible posée (vue) → champs de la paire : Lambert 93 sur la carte, repère de la scène sinon. */
  const targetFields = (view: Vec3): Partial<Point> | null => {
    if (onMap) {
      const l = viewer?.geo.map?.toLambert(new Vector3(...view));
      return l ? { target: undefined, lambert: mm(l), surface: surface === 'mns' ? 'mns' : undefined } : null;
    }
    return { target: mm(sceneOf(view)), lambert: undefined, surface: undefined };
  };

  /**
   * Pose des points sur l'objet (le reste masqué) ou des cibles (l'objet masqué : autres objets,
   * ou carte seule), un par clic, jusqu'à Échap ou « Terminer ». Glisser tourne toujours la vue.
   */
  const place = async (which: 'source' | 'target') => {
    if (!ed || !viewer || !root || phase) return;
    const m = viewer.geo.map;
    if (which === 'target' && onMap && !m) return;
    if (bridge.gizmoKey?.startsWith('aln:')) {
      ed.detachGizmo();
      bridge.setGizmoKey(null);
    }
    setAligning(true);
    const hide = which === 'source' || onMap ? objects.filter((o) => o.id !== object.id).map((o) => o.id) : [object.id];
    if (which === 'target' && onMap) hide.push(object.id);
    hide.forEach((id) => viewer.objects.setVisible(id, false));
    if (which === 'source') viewer.objects.setVisible(object.id, true);
    const mapWas = m?.group.visible;
    if (m) m.group.visible = which === 'target' && onMap;
    setPhase(which);
    try {
      const opts =
        which === 'source'
          ? { targets: moving ? [] : [root], splats: moving, click: true }
          : onMap
            ? { targets: [m!.group], splats: false, click: true }
            : { targets: others.filter((o) => !isSplat(o)).flatMap((o) => viewer.objects.root(o.id) ?? []), splats: others.some(isSplat), click: true };
      for (;;) {
        const p = await ed.pick(opts);
        if (!p) break;
        const { points: cur, transform: t, live: isLive } = latest.current;
        const has = which === 'source' ? (x: Point) => !!x.source : hasTarget;
        const fields = which === 'source' ? { source: mm(toLocal(t, sceneOf(p))) } : targetFields(p);
        if (!fields) continue;
        const idx = cur.findIndex((x) => !has(x));
        const i = idx >= 0 ? idx : cur.length;
        const next = idx >= 0 ? cur.map((x, n) => (n === idx ? clean({ ...x, ...fields }) : x)) : [...cur, clean(fields)];
        commit(next, isLive);
        // Laisse React relire les points avant le clic suivant.
        await new Promise((r) => setTimeout(r, 0));
        if (which === 'target' && onMap) void snapHeight(i, surface);
      }
    } finally {
      // Visibilités telles qu'enregistrées dans la structure ; carte comme avant.
      for (const o of objects) viewer.objects.setVisible(o.id, o.visible !== false);
      if (m && mapWas !== undefined) m.group.visible = mapWas;
      setAligning(false);
      setPhase(null);
    }
  };

  const movePoint = (i: number, which: 'source' | 'target', view: Vec3) => {
    const { points: cur, transform: t, live: isLive } = latest.current;
    const p = cur[i];
    if (!p) return;
    let fields: Partial<Point> | null;
    if (which === 'source') fields = { source: mm(toLocal(t, sceneOf(view))) };
    else if (p.lambert) {
      const l = viewer?.geo.map?.toLambert(new Vector3(...view));
      fields = l ? { lambert: mm(l) } : null;
    } else fields = { target: mm(sceneOf(view)) };
    if (!fields) return;
    commit(cur.map((x, n) => (n === i ? clean({ ...x, ...fields }) : x)), isLive);
    if (which === 'target' && p.lambert) void snapHeight(i, p.surface ?? 'mnt');
  };
  const remove = (i: number) => {
    if (bridge.gizmoKey?.startsWith('aln:')) {
      ed?.detachGizmo();
      bridge.setGizmoKey(null);
    }
    setInfo({});
    commit(points.filter((_, n) => n !== i), live);
  };
  const cm = (m: number) => (m < 0.995 ? `${Math.round(m * 100)} cm` : `${m.toFixed(2).replace('.', ',')} m`);
  const what = moving ? 'le nuage' : 'l’objet';
  const nSource = points.filter((p) => p.source).length;
  const nTarget = points.filter(hasTarget).length;
  const modeText = !solved ? '' : solved.mode === 'translation' ? 'Translation seule (2 paires : échelle et rotation)' : solved.mode === 'vertical' ? 'Échelle et rotation autour de la verticale (3 paires non alignées : rotation libre)' : 'Position, rotation et échelle libres';
  const where = onMap ? 'la carte' : 'les autres objets';
  const mixed = points.some((p) => p.lambert) && points.some((p) => p.target);

  return (
    <div className="bo-field">
      <span className="bo-field__label">Caler l’objet (par points)</span>
      <small className="bo-field__hint">
        Seul cet objet bouge. 1. Posez des points sur {what} (seul affiché). 2. Posez les mêmes détails, dans le même ordre, sur la cible ({what} masqué). 3. « Caler sur la cible ».
        Ensuite, déplacez un point ou une cible au gizmo : le calage suit. Un clic pose un point, glisser tourne la vue, Échap arrête.
      </small>
      <div className="bo-row" role="radiogroup" aria-label="Où poser les cibles">
        <small className="bo-field__hint">Cibles sur :</small>
        <Button on={!onMap} variant="ghost" disabled={!!phase} onClick={() => setTargetOn('objects')} title="Les mêmes détails sur les autres objets de la scène">
          Autres objets
        </Button>
        <Button on={onMap} variant="ghost" disabled={!!phase || !map || !geo} onClick={() => setTargetOn('map')} title={map && geo ? 'Les mêmes détails sur la carte IGN (altitude du LiDAR HD)' : 'Carte IGN indisponible : géo-origine de la scène à définir'}>
          Carte IGN
        </Button>
      </div>
      {onMap && (
        <div className="bo-row" role="radiogroup" aria-label="Altitude des nouvelles cibles sur la carte">
          <small className="bo-field__hint">Altitude :</small>
          <Button on={surface === 'mnt'} variant="ghost" onClick={() => setSurface('mnt')} title="Modèle numérique de terrain : le sol nu">
            Sol
          </Button>
          <Button on={surface === 'mns'} variant="ghost" onClick={() => setSurface('mns')} title="Modèle numérique de surface : toits, murs, arbres">
            Toits, sursol
          </Button>
        </div>
      )}
      <div className="bo-row">
        <Button icon={<Icon.box size={15} />} on={phase === 'source'} disabled={!ed || !root || (!!phase && phase !== 'source')} onClick={() => (phase === 'source' ? ed?.cancelPick() : place('source'))}>
          {phase === 'source' ? 'Terminer' : `Points sur ${what} (${nSource})`}
        </Button>
        <Button
          icon={<Icon.target size={15} />}
          on={phase === 'target'}
          disabled={!ed || !root || (onMap && !map) || (!!phase && phase !== 'target')}
          onClick={() => (phase === 'target' ? ed?.cancelPick() : place('target'))}
        >
          {phase === 'target' ? 'Terminer' : `Cibles sur ${where} (${nTarget})`}
        </Button>
      </div>
      {mixed && <small className="bo-field__hint">Cibles mêlées (objets et carte) : prises ensemble dans le calage.</small>}
      {phase && (
        <p className="bo-warn">
          {phase === 'source'
            ? `Cliquez des détails sur ${what} : point ${points.findIndex((p) => !p.source) + 1 || points.length + 1} à poser.`
            : `Cliquez sur ${where} le détail du point ${points.findIndex((p) => !hasTarget(p)) + 1 || points.length + 1}.`}
        </p>
      )}
      {points.map((p, i) => (
        <div key={i} className="bo-item">
          <div className="bo-item__head">
            <span className="bo-item__handle">
              <span className="bo-num">{i + 1}</span>
              <small className="bo-field__hint">
                {p.source ? 'objet ✓' : 'objet —'} · {p.lambert ? `carte ✓ alt. ${p.lambert[2].toFixed(2).replace('.', ',')} m` : p.target ? 'cible ✓' : 'cible —'}
                {info[i] && ` (${info[i]})`}
                {residual.has(i) && ` · écart ${cm(residual.get(i)!)}`}
              </small>
            </span>
            <span className="bo-scn__actions">
              {p.lambert && (
                <Button
                  variant="ghost"
                  title={p.surface === 'mns' ? 'Altitude au sursol (toits) : passer au sol' : 'Altitude au sol : passer au sursol (toits)'}
                  disabled={!!phase}
                  onClick={() => snapHeight(i, p.surface === 'mns' ? 'mnt' : 'mns')}
                >
                  {p.surface === 'mns' ? 'Toit' : 'Sol'}
                </Button>
              )}
              {p.source && <GizmoButton markerKey={`aln:${i}:src`} label="" onMove={(v) => movePoint(i, 'source', v)} />}
              {hasTarget(p) && (p.target || map) && <GizmoButton markerKey={`aln:${i}:tgt`} label="" onMove={(v) => movePoint(i, 'target', v)} />}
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
          {live
            ? `${modeText}. Écart moyen : ${cm(solved.rms)} · échelle ${solved.scale.toFixed(4).replace('.', ',')}`
            : `${full.length} paire${full.length > 1 ? 's' : ''} complète${full.length > 1 ? 's' : ''} : écart actuel ${cm(Math.sqrt(full.reduce((a, x) => a + new Vector3(...toWorld(transform, x.pair.source)).distanceToSquared(new Vector3(...x.pair.target)), 0) / full.length))}`}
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

/** Paire sans champs vides (undefined retirés). */
function clean(p: Partial<Point>): Point {
  return Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined)) as Point;
}
