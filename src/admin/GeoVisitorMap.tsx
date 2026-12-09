import { useEffect, useMemo, useRef, useState } from 'react';
import type { GeoDef, GeoMapDef } from '../viewer/config/scene-model';
import { lambertToScene, sceneToLambert, type V3 } from '../viewer/geo/geoAlign';
import { useViewer } from './bridge';
import { Icon } from './icons';
import { Button } from './tourFields';

/**
 * CARTE POUR LES VISITEURS (scene.json « geo.map ») : la carte IGN posée sous la scène dans le
 * site, fondue dans la brume. Réglages (rayon, détail, décalage, luminosité, brume) et zones
 * où la carte est retirée (sous la scène), dessinées avec l'outil des zones de marche, sur la
 * scène ou sur la carte. Les zones sont gardées en coordonnées de la scène : elles suivent un
 * nouveau calage.
 */
type Zone = NonNullable<GeoMapDef['cut']>[number];
const DEFAULT_MAP: GeoMapDef = { radius: 2000, maxLevel: 19, offset: -0.3 };
const LEVELS = [
  { level: 20, label: 'photos à 20 cm (le plus net)' },
  { level: 19, label: 'photos à 40 cm' },
  { level: 18, label: 'photos à 80 cm' },
  { level: 17, label: 'photos à 1,6 m (le plus léger)' },
];

/** Champ numérique (virgule acceptée), validé à la sortie ou sur Entrée. */
function Num({ label, value, unit, onChange }: { label: string; value: number; unit?: string; onChange: (v: number) => void }) {
  const show = (v: number) => String(v).replace('.', ',');
  const [text, setText] = useState(show(value));
  useEffect(() => setText(show(value)), [value]);
  const commit = () => {
    const n = Number(text.replace(/\s/g, '').replace(',', '.'));
    if (Number.isFinite(n)) onChange(n);
    else setText(show(value));
  };
  return (
    <label className="bo-geonum">
      <span className="bo-field__hint">{label}</span>
      <span className="bo-geonum__box">
        <input className="bo-input" inputMode="decimal" value={text} onChange={(e) => setText(e.currentTarget.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()} />
        {unit && <span className="bo-field__hint">{unit}</span>}
      </span>
    </label>
  );
}

export function GeoVisitorMap({ geo, setGeo, mapOrigin, k }: { geo: GeoDef; setGeo: (g: GeoDef) => void; mapOrigin: [number, number, number]; k: number }) {
  const viewer = useViewer();
  const nav = viewer?.editor?.nav ?? null;
  const map = geo.map;
  const zones = useMemo(() => map?.cut ?? [], [map?.cut]);
  const [drawing, setDrawing] = useState<'zone' | { hole: string } | null>(null);
  const [editing, setEditing] = useState(false);
  const latest = useRef({ geo, mapOrigin, k });
  latest.current = { geo, mapOrigin, k };

  const setMap = (m: GeoMapDef | undefined) => setGeo({ ...latest.current.geo, map: m });
  const patch = (p: Partial<GeoMapDef>) => map && setMap({ ...map, ...p });
  const setZones = (list: Zone[]) => map && setMap({ ...map, cut: list.length ? list : undefined });

  // Scène ↔ vue de l'onglet (scène posée sur la carte selon la géo-origine).
  const toView = (p: V3, g = latest.current.geo, m = latest.current.mapOrigin, kk = latest.current.k): V3 => {
    const l = sceneToLambert(g, kk, p);
    return [l[0] - m[0], l[2] - m[2], -(l[1] - m[1])];
  };
  const fromView = (p: V3): V3 => {
    const { geo: g, mapOrigin: m, k: kk } = latest.current;
    return lambertToScene(g, kk, [p[0] + m[0], -p[2] + m[1], p[1] + m[2]]).map((x) => Math.round(x * 100) / 100) as V3;
  };
  const zonesInView = (list: Zone[]) => ({ zones: list.map((z) => ({ id: z.id, outline: z.outline.map((p) => toView(p)), holes: z.holes?.map((h) => h.map((p) => toView(p))) })) });

  // Aperçu de la découpe sur la carte de l'onglet.
  useEffect(() => {
    const m = viewer?.geo.map;
    if (!m) return;
    m.setCut(zones.length ? { rings: zones.map((z) => ({ outline: z.outline.map((p) => { const v = toView(p); return [v[0], v[2]] as [number, number]; }), holes: z.holes?.map((h) => h.map((p) => { const v = toView(p); return [v[0], v[2]] as [number, number]; })) })) } : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewer, zones, geo.origin, geo.rotation, geo.scale, mapOrigin.join(','), k, viewer?.geo.map]);
  useEffect(() => () => viewer?.geo.map?.setCut(null), [viewer]);

  // Zones affichées et retouchables dans la vue tant que l'édition est ouverte.
  useEffect(() => {
    if (!nav || !editing) return;
    nav.setActive(true, (def) => {
      const list = (def?.zones ?? []).map((z) => ({ id: z.id, outline: z.outline.map((p) => fromView(p as V3)), holes: z.holes?.length ? z.holes.map((h) => h.map((p) => fromView(p as V3))) : undefined }));
      setZones(list);
    });
    return () => {
      nav.setActive(false);
      // Les zones de marche retrouvent les leurs à la réouverture de leur section (onglet Outils).
      nav.setZones(undefined);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nav, editing]);
  useEffect(() => {
    if (editing) nav?.setZones(zonesInView(zones));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nav, editing, zones, geo.origin, geo.rotation, geo.scale, mapOrigin.join(','), k]);

  async function draw(what: 'zone' | { hole: string }) {
    if (!nav || !map) return;
    setDrawing(what);
    const pts = await nav.draw();
    setDrawing(null);
    if (!pts) return;
    const ring = pts.map((p) => fromView(p as V3));
    const cur = latest.current.geo.map?.cut ?? [];
    if (what === 'zone') {
      const taken = new Set(cur.map((z) => z.id));
      let n = cur.length + 1;
      while (taken.has(`decoupe-${n}`)) n++;
      setZones([...cur, { id: `decoupe-${n}`, outline: ring }]);
    } else setZones(cur.map((z) => (z.id === what.hole ? { ...z, holes: [...(z.holes ?? []), ring] } : z)));
  }

  return (
    <div className="bo-field">
      <span className="bo-field__label">Carte pour les visiteurs</span>
      <label className="bo-check">
        <input type="checkbox" checked={!!map} onChange={(e) => setMap(e.currentTarget.checked ? { ...DEFAULT_MAP } : undefined)} /> Afficher la carte IGN autour de la scène
        dans le site
      </label>
      {map && (
        <>
          <small className="bo-field__hint">
            Posée sous la scène d’après la géo-origine, fondue dans la brume de la scène (sa distance de fin règle jusqu’où on la voit). Sans lumière ni ombre, hors des
            sondes de lumière. Visible dans les autres onglets de l’aperçu (ici, c’est la carte de calage qui est montrée).
          </small>
          <div className="bo-geogrid">
            <Num label="Rayon" unit="m" value={map.radius} onChange={(v) => patch({ radius: Math.max(100, Math.min(30000, Math.round(v))) })} />
            <Num label="Décalage vertical" unit="m" value={map.offset ?? 0} onChange={(v) => patch({ offset: Math.max(-50, Math.min(50, v)) || undefined })} />
            <Num label="Luminosité" value={map.brightness ?? 1} onChange={(v) => patch({ brightness: Math.max(0.1, Math.min(3, v)) === 1 ? undefined : Math.max(0.1, Math.min(3, v)) })} />
          </div>
          <label className="bo-geonum">
            <span className="bo-field__hint">Détail le plus fin</span>
            <select className="bo-input" value={map.maxLevel} onChange={(e) => patch({ maxLevel: Number(e.currentTarget.value) })}>
              {LEVELS.map((l) => (
                <option key={l.level} value={l.level}>
                  {l.label}
                </option>
              ))}
            </select>
          </label>
          <label className="bo-check">
            <input type="checkbox" checked={map.mist !== false} onChange={(e) => patch({ mist: e.currentTarget.checked ? undefined : false })} /> Fondre la carte dans la brume
          </label>

          <span className="bo-field__label">Découpe sous la scène</span>
          <small className="bo-field__hint">
            Zones où la carte est retirée, pour qu’elle ne passe pas à travers le sol de la scène. Tracé comme les zones de marche : un clic par point (sur la scène ou sur
            la carte), clic sur le premier point ou Entrée pour fermer, Retour arrière pour annuler le dernier point, Échap pour abandonner. Retouche : glisser un sommet, Maj
            + clic pour le supprimer, glisser un milieu de côté pour en ajouter un.
          </small>
          {!editing ? (
            <Button variant="dashed" icon={<Icon.cut size={15} />} disabled={!nav} onClick={() => setEditing(true)}>
              Afficher et dessiner les zones ({zones.length})
            </Button>
          ) : (
            <>
              {drawing && <p className="bo-warn">{drawing === 'zone' ? 'Nouvelle zone' : 'Nouveau trou'} : cliquez les points dans la vue, puis Entrée ou clic sur le premier point.</p>}
              {zones.map((z, i) => (
                <div key={z.id} className="bo-row" style={{ alignItems: 'center' }}>
                  <small className="bo-field__hint">
                    Zone {i + 1} : {z.outline.length} points{z.holes?.length ? `, ${z.holes.length} trou${z.holes.length > 1 ? 's' : ''} (carte gardée)` : ''}
                  </small>
                  <Button variant="ghost" disabled={!!drawing} onClick={() => draw({ hole: z.id })}>
                    Ajouter un trou
                  </Button>
                  <Button variant="ghost" icon={<Icon.trash size={15} />} title="Supprimer la zone" disabled={!!drawing} onClick={() => setZones(zones.filter((x) => x.id !== z.id))} />
                </div>
              ))}
              <div className="bo-row">
                {drawing ? (
                  <Button variant="ghost" icon={<Icon.close size={15} />} onClick={() => nav?.cancel()}>
                    Annuler
                  </Button>
                ) : (
                  <Button variant="primary" icon={<Icon.plus size={15} />} onClick={() => draw('zone')}>
                    Nouvelle zone
                  </Button>
                )}
                <Button variant="ghost" disabled={!!drawing} onClick={() => setEditing(false)}>
                  Fermer
                </Button>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
