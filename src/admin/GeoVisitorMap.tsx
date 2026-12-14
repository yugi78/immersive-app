import { useEffect, useMemo, useRef, useState } from 'react';
import { isGlb, isTiled, type GeoDef, type GeoMapDef, type MapBlendDef } from '../viewer/config/scene-model';
import { lambertToScene, sceneToLambert, type V3 } from '../viewer/geo/geoAlign';
import { useViewer } from './bridge';
import { Icon } from './icons';
import { Button } from './tourFields';
import { Slider } from './fields';
import { useStructure } from './structureStore';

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
  const { state } = useStructure();
  /** Maillages pouvant servir de relief au raccord (pas les nuages de splats). */
  const meshes = state.objects.filter((o) => isGlb(o) || isTiled(o));
  const map = geo.map;
  const zones = useMemo(() => map?.cut ?? [], [map?.cut]);
  const [drawing, setDrawing] = useState<'zone' | { hole: string } | null>(null);
  const [editing, setEditing] = useState(false);
  const latest = useRef({ geo, mapOrigin, k });
  latest.current = { geo, mapOrigin, k };

  const setMap = (m: GeoMapDef | undefined) => setGeo({ ...latest.current.geo, map: m });
  const patch = (p: Partial<GeoMapDef>) => {
    const m = latest.current.geo.map;
    if (m) setMap({ ...m, ...p });
  };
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
    nav.setRectHandler((pts) => {
      const ring = pts.map((p) => fromView(p as V3));
      const cur = latest.current.geo.map?.cut ?? [];
      const taken = new Set(cur.map((z) => z.id));
      let n = cur.length + 1;
      while (taken.has(`decoupe-${n}`)) n++;
      setZones([...cur, { id: `decoupe-${n}`, outline: ring }]);
    });
    return () => {
      nav.setRectHandler(null);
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
          <GradeFields grade={map.grade} onChange={(grade) => patch({ grade })} />

          <span className="bo-field__label">Découpe sous la scène</span>
          <small className="bo-field__hint">
            Zones où la carte est retirée, pour qu’elle ne passe pas à travers le sol de la scène. Tracé comme les zones de marche : un clic par point (sur la scène ou sur
            la carte), clic sur le premier point ou Entrée pour fermer, Retour arrière pour annuler le dernier point, Échap pour abandonner. Retouche : glisser un sommet (lâché
            sur un autre point, il fusionne : d’une autre forme, les deux restent soudés et bougent ensemble ; de la même forme, elle se coupe à ce point : la partie entourée devient un trou, une partie extérieure une forme séparée ; sur son voisin direct, il n’en reste qu’un), glisser un milieu de côté pour en ajouter un ; sélection au clic ou au rectangle, Suppr pour supprimer. Rectangle projeté
            (à droite de la vue) : un rectangle tiré à l’écran devient une zone posée sur la surface.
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

          <span className="bo-field__label">Raccord avec le scan</span>
          <small className="bo-field__hint">
            Autour des zones de découpe, la carte épouse le relief du maillage choisi au ras du tracé, puis retrouve progressivement le sien sur la largeur de la bande
            (comme un Map Range de Blender). Tracez la zone un peu à l’intérieur du scan. Les réglages s’appliquent en direct, ici sur la carte de calage comme
            dans les autres onglets.
          </small>
          <label className="bo-check">
            <input
              type="checkbox"
              checked={!!map.blend}
              disabled={!meshes.length}
              onChange={(e) => {
                const ref = meshes.find((o) => o.id === 'terrain') ?? meshes[0];
                patch({ blend: e.currentTarget.checked && ref ? { object: ref.id, width: 15, offset: 0.05 } : undefined });
              }}
            />{' '}
            Raccorder la carte au relief du scan
          </label>
          {!zones.length && map.blend && <p className="bo-warn">Dessinez d’abord une zone de découpe : le raccord part de son tracé.</p>}
          {map.blend && <BlendFields blend={map.blend} meshes={meshes.map((o) => ({ id: o.id, name: o.name || o.id }))} onChange={(blend) => patch({ blend })} />}
        </>
      )}
    </div>
  );
}

/** Réglages du raccord : maillage de référence, largeur de la bande, décalage, courbe. */
function BlendFields({ blend, meshes, onChange }: { blend: MapBlendDef; meshes: { id: string; name: string }[]; onChange: (b: MapBlendDef) => void }) {
  const set = (p: Partial<MapBlendDef>) => onChange({ ...blend, ...p });
  return (
    <>
      <label className="bo-geonum">
        <span className="bo-field__hint">Maillage de référence (relief)</span>
        <select className="bo-input" value={blend.object} onChange={(e) => set({ object: e.currentTarget.value })}>
          {!meshes.some((m) => m.id === blend.object) && <option value={blend.object}>{blend.object} (introuvable)</option>}
          {meshes.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
      </label>
      <Slider label="Largeur de la bande" min={1} max={60} step={0.5} unit="m" value={blend.width} onChange={(width) => set({ width })} />
      <Slider label="Décalage sous le scan" min={0} max={100} step={1} unit="cm" value={Math.round(blend.offset * 100)} onChange={(v) => set({ offset: v / 100 })} />
      <small className="bo-field__hint">Quelques centimètres suffisent en général : augmentez si la carte et le scan scintillent l’un dans l’autre.</small>
      <Slider label="Fondu du bord du scan" min={0} max={60} step={0.5} unit="m" value={blend.fade ?? 0} onChange={(v) => set({ fade: v || undefined })} />
      <small className="bo-field__hint">Le maillage s’efface en trame au-delà du tracé, sur cette largeur, pour se fondre dans la carte (0 : bord net).</small>
      <label className="bo-geonum">
        <span className="bo-field__hint">Courbe du fondu</span>
        <select className="bo-input" value={blend.curve ?? 'smooth'} onChange={(e) => set({ curve: e.currentTarget.value === 'smooth' ? undefined : (e.currentTarget.value as MapBlendDef['curve']) })}>
          <option value="linear">Linéaire</option>
          <option value="smooth">Lissée (départ et arrivée en douceur)</option>
          <option value="smoother">Très lissée</option>
        </select>
      </label>
      <span className="bo-field__label">Teinte du scan autour du tracé</span>
      <label className="bo-check">
        <input type="checkbox" checked={!!blend.tint} onChange={(e) => set({ tint: e.currentTarget.checked ? { radius: 25, strength: 0.8, band: 4 } : undefined })} /> Teinter la carte avec les
        couleurs du scan
      </label>
      <small className="bo-field__hint">
        Couleurs prélevées sur le scan au bord intérieur du tracé, étalées tout autour : la carte y prend la couleur moyenne du scan en gardant son détail. Appliquée après
        la couleur de la carte : régler celle-ci ne crée pas d’écart au bord.
      </small>
      {blend.tint && (
        <>
          <Slider label="Rayon de la teinte" min={1} max={150} step={1} unit="m" value={blend.tint.radius} onChange={(radius) => set({ tint: { ...blend.tint!, radius } })} />
          <Slider label="Force" min={0} max={100} step={1} unit="%" value={Math.round(blend.tint.strength * 100)} onChange={(v) => set({ tint: { ...blend.tint!, strength: v / 100 } })} />
          <Slider label="Bande de prélèvement" min={0.5} max={20} step={0.5} unit="m" value={blend.tint.band} onChange={(band) => set({ tint: { ...blend.tint!, band } })} />
          <Slider label="Espacement des points" min={2} max={50} step={1} unit="m" value={blend.tint.spacing ?? 10} onChange={(v) => set({ tint: { ...blend.tint!, spacing: v === 10 ? undefined : v } })} />
          <TintPoints blend={blend} onChange={onChange} />
        </>
      )}
    </>
  );
}

type Grade = NonNullable<GeoMapDef['grade']>;
/** Couleur de la photo IGN (en direct sur la carte de calage) ; valeurs neutres non gardées. */
function GradeFields({ grade, onChange }: { grade: Grade | undefined; onChange: (g: Grade | undefined) => void }) {
  const NEUTRAL: Required<Grade> = { hue: 0, saturation: 1, contrast: 1, gamma: 1, temperature: 0 };
  const g = { ...NEUTRAL, ...grade };
  const set = (k: keyof Grade, v: number) => {
    const next: Grade = { ...grade, [k]: v === NEUTRAL[k] ? undefined : v };
    const kept = Object.fromEntries(Object.entries(next).filter(([, x]) => x !== undefined)) as Grade;
    onChange(Object.keys(kept).length ? kept : undefined);
  };
  return (
    <>
      <span className="bo-field__label">Couleur de la carte</span>
      <small className="bo-field__hint">Pour rapprocher la photo IGN des couleurs du scan. Réglée en direct, ici sur la carte de calage comme dans les autres onglets.</small>
      <Slider label="Température" min={-1} max={1} step={0.01} value={g.temperature} onChange={(v) => set('temperature', v)} />
      <Slider label="Teinte" min={-180} max={180} step={1} unit="°" value={g.hue} onChange={(v) => set('hue', v)} />
      <Slider label="Saturation" min={0} max={2} step={0.01} value={g.saturation} onChange={(v) => set('saturation', v)} />
      <Slider label="Contraste" min={0.5} max={1.5} step={0.01} value={g.contrast} onChange={(v) => set('contrast', v)} />
      <Slider label="Gamma" min={0.5} max={2} step={0.01} value={g.gamma} onChange={(v) => set('gamma', v)} />
      <small className="bo-field__hint">Température : négatif plus froid, positif plus chaud. Gamma : au-dessus de 1, les tons moyens s’éclaircissent.</small>
      {grade && (
        <Button variant="ghost" onClick={() => onChange(undefined)}>
          Couleur d’origine
        </Button>
      )}
    </>
  );
}

/**
 * Pastilles des points de teinte dans la vue : clic pour choisir une couleur (gardée par sa
 * position dans la scène), clic droit pour revenir à la couleur prélevée sur le scan.
 */
function TintPoints({ blend, onChange }: { blend: MapBlendDef; onChange: (b: MapBlendDef) => void }) {
  const viewer = useViewer();
  const [shown, setShown] = useState(false);
  const latest = useRef(blend);
  latest.current = blend;
  useEffect(() => {
    if (!viewer || !shown) return;
    viewer.geo.showTintPoints(true, (p, hex) => {
      const b = latest.current;
      const t = b.tint;
      if (!t) return;
      const r = (t.spacing ?? 10) / 2;
      const others = (t.colors ?? []).filter((c) => Math.hypot(c.p[0] - p[0], c.p[1] - p[1]) >= r);
      const colors = hex ? [...others, { p: [Math.round(p[0] * 100) / 100, Math.round(p[1] * 100) / 100] as [number, number], c: hex }] : others;
      onChange({ ...b, tint: { ...t, colors: colors.length ? colors : undefined } });
    });
    return () => viewer.geo.showTintPoints(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewer, shown]);
  const n = blend.tint?.colors?.length ?? 0;
  return (
    <>
      <label className="bo-check">
        <input type="checkbox" checked={shown} onChange={(e) => setShown(e.currentTarget.checked)} /> Afficher les points de teinte dans la vue
      </label>
      {shown && <small className="bo-field__hint">Clic sur une pastille : choisir sa couleur. Clic droit : revenir à la couleur du scan. Les pastilles modifiées sont cerclées de jaune.</small>}
      {n > 0 && (
        <div className="bo-row" style={{ alignItems: 'center' }}>
          <small className="bo-field__hint">
            {n} teinte{n > 1 ? 's' : ''} modifiée{n > 1 ? 's' : ''}
          </small>
          <Button variant="ghost" onClick={() => onChange({ ...blend, tint: { ...blend.tint!, colors: undefined } })}>
            Tout remettre aux couleurs du scan
          </Button>
        </div>
      )}
    </>
  );
}
