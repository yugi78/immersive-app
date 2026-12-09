import { useEffect, useMemo, useRef, useState } from 'react';
import type { GeoDef } from '../viewer/config/scene-model';
import type { Vec3 } from '../viewer/config/types';
import { lambertToScene, sceneToLambert, solveGeo, type V3 } from '../viewer/geo/geoAlign';
import { bridge, useViewer } from './bridge';
import { Icon } from './icons';
import { Button, GizmoButton } from './tourFields';

/**
 * CALAGE DE LA SCÈNE SUR LA CARTE par points, en trois temps (comme le recalage par cibles) :
 *   1. points posés sur la scène (objets choisis affichés, carte masquée), repères orange ;
 *   2. mêmes détails, dans le même ordre, sur la carte (scène masquée), repères bleu-vert :
 *      l'altitude vient du LiDAR HD de l'IGN (sol ou toits, maille de 50 cm), pas du relief
 *      de la carte (plus grossier) ;
 *   3. « Caler la scène » : position, rotation autour de la verticale, échelle (sauf bloquée).
 * Ensuite chaque point se déplace au gizmo, le calage suit en direct.
 */
export type GeoPhase = 'source' | 'target' | null;
type Pair = NonNullable<GeoDef['pairs']>[number];

const WMS = 'https://data.geopf.fr/wms-r';
const LAYER = { mnt: 'IGNF_LIDAR-HD_MNT_ELEVATION.ELEVATIONGRIDCOVERAGE.LAMB93', mns: 'IGNF_LIDAR-HD_MNS_ELEVATION.ELEVATIONGRIDCOVERAGE.LAMB93' };
const RGE = 'ELEVATION.ELEVATIONGRIDCOVERAGE.HIGHRES';

/** Valeur du modèle d'élévation au point (E, N) : une cellule de 50 cm centrée dessus. */
async function gridValue(layer: string, e: number, n: number): Promise<number | null> {
  const bbox = [e - 0.25, n - 0.25, e + 0.25, n + 0.25].join(',');
  const url = `${WMS}?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=${layer}&STYLES=&CRS=EPSG:2154&BBOX=${bbox}&WIDTH=1&HEIGHT=1&FORMAT=image/x-bil;bits=32`;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const r = await fetch(url);
      if (r.status === 429 || r.status >= 500) {
        await new Promise((res) => setTimeout(res, 600 * 2 ** attempt));
        continue;
      }
      const b = await r.arrayBuffer();
      if (b.byteLength !== 4) return null;
      const z = new DataView(b).getFloat32(0, true);
      return Number.isFinite(z) && z > -1000 && z < 10000 ? z : null;
    } catch {
      return null;
    }
  }
  return null;
}
/** Altitude NGF-IGN69 au point : LiDAR HD (sol ou sursol), sinon RGE ALTI (sol, plus grossier). */
export async function heightAt(e: number, n: number, surface: 'mnt' | 'mns'): Promise<{ h: number; from: string } | null> {
  const z = await gridValue(LAYER[surface], e, n);
  if (z !== null) return { h: z, from: surface === 'mns' ? 'LiDAR HD, sursol' : 'LiDAR HD, sol' };
  const g = await gridValue(RGE, e, n);
  return g !== null ? { h: g, from: 'RGE ALTI (LiDAR HD absent ici)' } : null;
}

const complete = (pts: Pair[]) => pts.flatMap((p, i) => (p.source && p.target ? [{ i, pair: { source: p.source as V3, target: p.target as V3 } }] : []));
const cm = (m: number) => (Math.abs(m) < 0.995 ? `${Math.round(m * 100)} cm` : `${m.toFixed(2).replace('.', ',')} m`);

export function GeoPoints({
  geo,
  setGeo,
  mapOrigin,
  k,
  phase,
  setPhase,
  pickSources,
}: {
  geo: GeoDef;
  setGeo: (g: GeoDef) => void;
  /** Centre de la carte [E, N, altitude] (repère de la vue). */
  mapOrigin: [number, number, number];
  /** Facteur d'échelle du Lambert 93 au lieu. */
  k: number;
  phase: GeoPhase;
  setPhase: (p: GeoPhase) => void;
  /** Cibles du pointage sur la scène (objets affichés) et nuages de splats compris ou non. */
  pickSources: () => { targets: import('three').Object3D[]; splats: boolean };
}) {
  const viewer = useViewer();
  const ed = viewer?.editor;
  const points = useMemo(() => geo.pairs ?? [], [geo.pairs]);
  const [live, setLive] = useState(false);
  const [surface, setSurface] = useState<'mnt' | 'mns'>('mnt');
  const [info, setInfo] = useState<Record<number, string>>({});
  const latest = useRef({ geo, live, mapOrigin, k });
  latest.current = { geo, live, mapOrigin, k };
  const before = useRef<GeoDef>(geo);

  // Vue ↔ Lambert : la vue est centrée sur la carte (X Est, Y haut, −Z Nord).
  const toView = (l: V3): Vec3 => [l[0] - mapOrigin[0], l[2] - mapOrigin[2], -(l[1] - mapOrigin[1])];
  const fromView = (p: Vec3, m = latest.current.mapOrigin): V3 => [p[0] + m[0], -p[2] + m[1], p[1] + m[2]];

  const full = complete(points);
  const solved = useMemo(() => solveGeo(complete(points).map((x) => x.pair), k, geo, { lockScale: geo.lockScale }), [points, k, geo]);
  const residual = new Map(full.map((x, n) => [x.i, solved?.residuals[n]]));

  /** Enregistre les points ; recale si demandé (bouton, ou déplacement une fois calé). */
  const commit = (next: Pair[], recalc: boolean) => {
    const { geo: g, k: kk } = latest.current;
    const base: GeoDef = { ...g, pairs: next.length ? next : undefined };
    const pairs = complete(next).map((x) => x.pair);
    if (!recalc || !pairs.length) return setGeo(base);
    const r = solveGeo(pairs, kk, g, { lockScale: g.lockScale })!;
    setGeo({ ...base, origin: r.origin, rotation: r.rotation, scale: r.scale });
  };

  // Repères : points de la scène (suivent le calage) et points du terrain.
  useEffect(() => {
    ed?.setAlignHelpers({
      pairs: points.map((p) => ({
        source: p.source ? toView(sceneToLambert(geo, k, p.source as V3)) : null,
        target: p.target ? toView(p.target as V3) : null,
      })),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ed, points, geo, k, mapOrigin.join(',')]);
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

  // Pendant la pose, Échap arrête la pose seulement.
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

  /** Altitude du LiDAR pour la cible n° i (après pose, déplacement ou changement de surface). */
  const snapHeight = async (i: number, surf: 'mnt' | 'mns') => {
    const t = latest.current.geo.pairs?.[i]?.target;
    if (!t) return;
    setInfo((s) => ({ ...s, [i]: 'altitude…' }));
    const r = await heightAt(t[0], t[1], surf);
    const cur = latest.current.geo.pairs ?? [];
    const now = cur[i]?.target;
    // Point déplacé entre-temps : on laisse la demande suivante répondre.
    if (!now || now[0] !== t[0] || now[1] !== t[1]) return;
    setInfo((s) => ({ ...s, [i]: r ? r.from : 'altitude indisponible (celle de la carte est gardée)' }));
    if (!r) return;
    commit(
      cur.map((x, n) => (n === i ? { ...x, target: [t[0], t[1], Math.round(r.h * 1000) / 1000] as V3, surface: surf === 'mns' ? ('mns' as const) : undefined } : x)),
      latest.current.live,
    );
  };

  const place = async (which: 'source' | 'target') => {
    if (!ed || !viewer || phase) return;
    const map = viewer.geo.map;
    if (which === 'target' && !map) return;
    if (bridge.gizmoKey?.startsWith('aln:')) {
      ed.detachGizmo();
      bridge.setGizmoKey(null);
    }
    setPhase(which);
    // Laisse le panneau appliquer les visibilités de la phase avant le premier clic.
    await new Promise((r) => setTimeout(r, 50));
    try {
      const opts = which === 'source' ? { ...pickSources(), click: true } : { targets: [map!.group], splats: false, click: true };
      for (;;) {
        const p = await ed.pick(opts);
        if (!p) break;
        const { geo: g, k: kk, live: isLive } = latest.current;
        const l = fromView(p);
        const cur = g.pairs ?? [];
        const v: V3 = which === 'source' ? (lambertToScene(g, kk, l).map((x) => Math.round(x * 1000) / 1000) as V3) : l;
        const idx = cur.findIndex((x) => !x[which]);
        const i = idx >= 0 ? idx : cur.length;
        const next = idx >= 0 ? cur.map((x, n) => (n === idx ? { ...x, [which]: v } : x)) : [...cur, { [which]: v }];
        commit(next, isLive);
        await new Promise((r) => setTimeout(r, 0));
        if (which === 'target') void snapHeight(i, surface);
      }
    } finally {
      setPhase(null);
    }
  };

  const movePoint = (i: number, which: 'source' | 'target', view: Vec3) => {
    const { geo: g, k: kk, live: isLive } = latest.current;
    const l = fromView(view);
    const v: V3 = which === 'source' ? lambertToScene(g, kk, l) : l;
    commit(
      (g.pairs ?? []).map((x, n) => (n === i ? { ...x, [which]: v.map((c) => Math.round(c * 1000) / 1000) as V3 } : x)),
      isLive,
    );
  };
  const remove = (i: number) => {
    if (bridge.gizmoKey?.startsWith('aln:')) {
      ed?.detachGizmo();
      bridge.setGizmoKey(null);
    }
    setInfo({});
    commit(points.filter((_, n) => n !== i), live);
  };

  const nSource = points.filter((p) => p.source).length;
  const nTarget = points.filter((p) => p.target).length;
  const modeText = !solved ? '' : solved.mode === 'translation' ? 'Position seule (2 paires : rotation et échelle)' : geo.lockScale ? 'Position et rotation (échelle bloquée)' : 'Position, rotation et échelle';
  const current = full.length
    ? Math.sqrt(
        full.reduce((a, x) => {
          const s = sceneToLambert(geo, k, x.pair.source);
          return a + ((s[0] - x.pair.target[0]) / k) ** 2 + ((s[1] - x.pair.target[1]) / k) ** 2 + (s[2] - x.pair.target[2]) ** 2;
        }, 0) / full.length,
      )
    : 0;

  return (
    <div className="bo-field">
      <span className="bo-field__label">Caler toute la scène sur la carte (par points)</span>
      <small className="bo-field__hint">
        1. Posez des points sur la scène (objets cochés affichés, carte masquée). 2. Posez les mêmes détails, dans le même ordre, sur la carte (scène masquée) : l’altitude est
        lue dans le LiDAR HD de l’IGN. 3. « Caler la scène ». Ensuite, déplacez un point au gizmo : le calage suit. Un clic pose un point, glisser tourne la vue, Échap arrête.
        Prenez des détails nets et bien répartis (angles de murs, bordures, pieds de poteaux), au moins 3.
      </small>
      <div className="bo-row">
        <Button icon={<Icon.box size={15} />} on={phase === 'source'} disabled={!ed || (!!phase && phase !== 'source')} onClick={() => (phase === 'source' ? ed?.cancelPick() : place('source'))}>
          {phase === 'source' ? 'Terminer' : `Points sur la scène (${nSource})`}
        </Button>
        <Button icon={<Icon.target size={15} />} on={phase === 'target'} disabled={!ed || !viewer?.geo.map || (!!phase && phase !== 'target')} onClick={() => (phase === 'target' ? ed?.cancelPick() : place('target'))}>
          {phase === 'target' ? 'Terminer' : `Points sur la carte (${nTarget})`}
        </Button>
      </div>
      <div className="bo-row" role="radiogroup" aria-label="Altitude des nouveaux points de la carte">
        <small className="bo-field__hint">Altitude des points posés sur la carte :</small>
        <Button on={surface === 'mnt'} variant="ghost" onClick={() => setSurface('mnt')} title="Modèle numérique de terrain : le sol nu">
          Sol
        </Button>
        <Button on={surface === 'mns'} variant="ghost" onClick={() => setSurface('mns')} title="Modèle numérique de surface : toits, murs, arbres">
          Toits, sursol
        </Button>
      </div>
      {phase && (
        <p className="bo-warn">
          {phase === 'source'
            ? `Cliquez des détails sur la scène : point ${points.findIndex((p) => !p.source) + 1 || points.length + 1} à poser.`
            : `Cliquez sur la carte le détail du point ${points.findIndex((p) => !p.target) + 1 || points.length + 1}.`}
        </p>
      )}
      {points.map((p, i) => {
        const r = residual.get(i);
        return (
          <div key={i} className="bo-item">
            <div className="bo-item__head">
              <span className="bo-item__handle">
                <span className="bo-num">{i + 1}</span>
                <small className="bo-field__hint">
                  {p.source ? 'scène ✓' : 'scène —'} · {p.target ? `carte ✓ alt. ${p.target[2].toFixed(2).replace('.', ',')} m` : 'carte —'}
                  {info[i] && ` (${info[i]})`}
                  {r && live && ` · écart ${cm(r.h)} à plat, ${r.v >= 0 ? '+' : ''}${cm(r.v)} en hauteur`}
                </small>
              </span>
              <span className="bo-scn__actions">
                {p.target && (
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
                {p.target && <GizmoButton markerKey={`aln:${i}:tgt`} label="" onMove={(v) => movePoint(i, 'target', v)} />}
                {p.target && (
                  <Button variant="ghost" icon={<Icon.upload size={15} />} title="Reprendre l’altitude du LiDAR à cet endroit" disabled={!!phase} onClick={() => snapHeight(i, p.surface ?? 'mnt')} />
                )}
                <Button variant="ghost" icon={<Icon.trash size={15} />} title="Retirer ce point et sa cible" disabled={!!phase} onClick={() => remove(i)} />
              </span>
            </div>
          </div>
        );
      })}
      <label className="bo-check">
        <input type="checkbox" checked={!!geo.lockScale} onChange={(e) => setGeo({ ...geo, lockScale: e.currentTarget.checked || undefined })} /> Bloquer l’échelle (seules la
        position et la rotation sont calculées)
      </label>
      <Button
        variant="primary"
        icon={<Icon.target size={15} />}
        disabled={!full.length || !!phase}
        title={full.length ? undefined : 'Il faut au moins un point de la scène avec son point de la carte'}
        onClick={() => {
          commit(points, true);
          setLive(true);
        }}
      >
        Caler la scène
      </Button>
      {solved && (
        <small className="bo-field__hint">
          {live
            ? `${modeText}. Écart moyen : ${cm(solved.rms)} · rotation ${solved.rotation.toFixed(2).replace('.', ',')}° · échelle ${solved.scale.toFixed(5).replace('.', ',')}`
            : `${full.length} paire${full.length > 1 ? 's' : ''} complète${full.length > 1 ? 's' : ''} : écart actuel ${cm(current)}`}
        </small>
      )}
      <div className="bo-row">
        {points.length > 0 && (
          <Button variant="ghost" icon={<Icon.trash size={15} />} disabled={!!phase} title="Retirer tous les points (le placement actuel est gardé)" onClick={() => commit([], false)}>
            Effacer les points
          </Button>
        )}
        {JSON.stringify([before.current.origin, before.current.rotation, before.current.scale]) !== JSON.stringify([geo.origin, geo.rotation, geo.scale]) && (
          <Button
            variant="ghost"
            icon={<Icon.undo size={15} />}
            disabled={!!phase}
            title="Placement tel qu’à l’ouverture de l’onglet (les points sont gardés)"
            onClick={() => {
              setLive(false);
              setGeo({ ...geo, origin: before.current.origin, rotation: before.current.rotation, scale: before.current.scale });
            }}
          >
            Revenir au placement d’avant
          </Button>
        )}
      </div>
    </div>
  );
}
