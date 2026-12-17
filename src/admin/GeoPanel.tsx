import { useEffect, useMemo, useRef, useState } from 'react';
import { MathUtils, Vector3, type Group, type Object3D } from 'three';
import { isSplat } from '../viewer/config/scene-model';
import type { GeoDef } from '../viewer/config/scene-model';
import { fromLambert93, lambert93Scale, toLambert93 } from '../viewer/geo/lambert93';
import { bridge, useGizmoKey, useViewer } from './bridge';
import { GeoPoints, type GeoPhase } from './GeoPoints';
import { GeoVisitorMap } from './GeoVisitorMap';
import { Icon } from './icons';
import { activeProject } from './project';
import { saveStructure, setStructure, useStructure } from './structureStore';
import { isAligning } from './selectionStore';
import { Button } from './tourFields';

/**
 * GÉORÉFÉRENCEMENT (back-office local).
 *  - Recherche d'un lieu (géocodage de l'IGN, ou coordonnées tapées) et carte IGN en 3D
 *    autour de lui (photographies aériennes sur relief, tuiles Lambert 93).
 *  - Géo-origine de la scène (scene.json « geo ») : le (0, 0, 0) de la scène en Lambert 93,
 *    rotation autour de la verticale, échelle. La scène entière est posée sur la carte comme
 *    un tronc commun (les objets gardent leurs coordonnées), déplaçable au gizmo ou par valeurs.
 * Carte et placement n'existent que dans cet onglet ; tout est rétabli en le quittant.
 */
const GEOCODE = 'https://data.geopf.fr/geocodage/search';
const ALTI = 'https://data.geopf.fr/altimetrie/1.0/calcul/alti/rest/elevation.json';
const TRUNK_KEY = 'geo:scene';

interface Place {
  label: string;
  detail?: string;
  /** Lambert 93. */
  x: number;
  y: number;
  lon: number;
  lat: number;
}
interface Saved {
  place: Place;
  /** Centre de la carte [E, N, altitude]. */
  origin: [number, number, number];
}
type GizmoMode = 'translate' | 'rotate' | 'scale' | null;

const storeKey = () => `pv-geo-${activeProject().slug}`;
const load = (): Saved | null => {
  try {
    return JSON.parse(localStorage.getItem(storeKey()) ?? 'null') as Saved | null;
  } catch {
    return null;
  }
};
const fr = (n: number, d = 2) => n.toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d });
/** Facteur d'échelle du Lambert 93 au point (E, N). */
export const kAt = (e: number, n: number) => lambert93Scale(fromLambert93(e, n)[1]);

/** Coordonnées tapées : « 607622 6880166 » (Lambert 93) ou « 49.0147, 1.7371 » (latitude, longitude). */
function parseCoords(q: string): Place | null {
  const nums = q.match(/-?\d+(?:[.,]\d+)?/g)?.map((v) => Number(v.replace(',', '.')));
  if (!nums || nums.length !== 2 || q.replace(/[-\d.,\s°;NSEOW]/gi, '').length) return null;
  const [a, b] = nums;
  if (a > 50_000 && b > 6_000_000) {
    const [lon, lat] = fromLambert93(a, b);
    return { label: `Lambert 93 : ${fr(a, 0)} ; ${fr(b, 0)}`, x: a, y: b, lon, lat };
  }
  if (Math.abs(a) <= 90 && Math.abs(b) <= 180) {
    const [x, y] = toLambert93(b, a);
    return { label: `GPS : ${fr(a, 5)} ; ${fr(b, 5)}`, x, y, lon: b, lat: a };
  }
  return null;
}

/** Altitude du sol (RGE ALTI de l'IGN, NGF-IGN69) en un point. */
async function altitude(lon: number, lat: number): Promise<number | null> {
  try {
    const r = await fetch(`${ALTI}?lon=${lon}&lat=${lat}&resource=ign_rge_alti_wld&zonly=true`);
    const d = (await r.json()) as { elevations?: number[] };
    const z = d.elevations?.[0];
    return typeof z === 'number' && z > -1000 ? z : null;
  } catch {
    return null;
  }
}

/** Champ numérique (virgule acceptée), validé à la sortie ou sur Entrée. */
function Num({ label, value, step, unit, onChange }: { label: string; value: number; step: number; unit?: string; onChange: (v: number) => void }) {
  const d = Math.max(0, Math.ceil(-Math.log10(step)));
  const [text, setText] = useState(fr(value, d));
  useEffect(() => setText(fr(value, d)), [value, d]);
  const commit = () => {
    const n = Number(text.replace(/\s/g, '').replace(',', '.'));
    if (Number.isFinite(n)) onChange(n);
    else setText(fr(value, d));
  };
  return (
    <label className="bo-geonum">
      <span className="bo-field__hint">{label}</span>
      <span className="bo-geonum__box">
        <input
          className="bo-input"
          inputMode="decimal"
          value={text}
          onChange={(e) => setText(e.currentTarget.value)}
          onBlur={commit}
          onKeyDown={(e) => e.key === 'Enter' && commit()}
        />
        {unit && <span className="bo-field__hint">{unit}</span>}
      </span>
    </label>
  );
}

/**
 * Export d'un objet en PLY, coordonnées Lambert 93 complètes en double précision (CloudCompare,
 * QGIS), d'après scene.json tel qu'enregistré.
 */
function GeoExport({ objects, savedGeo, dirty }: { objects: { id: string; name: string }[]; savedGeo: boolean; dirty: boolean }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ id: string; text: string; error?: boolean } | null>(null);
  const base = (id: string) => `/__admin/geo-export?project=${encodeURIComponent(activeProject().slug)}&id=${encodeURIComponent(id)}`;
  async function run(id: string) {
    setBusy(id);
    setMsg(null);
    try {
      const r = await fetch(`${base(id)}&check`);
      const d = (await r.json()) as { ok?: boolean; name?: string; error?: string };
      if (!r.ok || !d.ok) throw new Error(d.error ?? `HTTP ${r.status}`);
      // Téléchargement direct (le fichier est écrit au fil de l'eau par le serveur).
      const a = document.createElement('a');
      a.href = base(id);
      a.download = d.name ?? `${id}-lambert93.ply`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setMsg({ id, text: `Export lancé : ${d.name} (dans les téléchargements du navigateur)` });
    } catch (err) {
      setMsg({ id, text: err instanceof Error ? err.message : String(err), error: true });
    } finally {
      setBusy(null);
    }
  }
  const blocked = !savedGeo || dirty;
  return (
    <div className="bo-field">
      <span className="bo-field__label">Export en Lambert 93</span>
      <small className="bo-field__hint">
        Un objet par fichier PLY, en coordonnées Lambert 93 complètes (EPSG:2154, altitudes NGF-IGN69) et en double précision : il s’ouvre à sa place dans CloudCompare ou
        QGIS, superposable à un nuage LiDAR HD. Maillage : sommets colorés par sa texture et faces ; splats : points colorés, opacité en champ scalaire.
      </small>
      {blocked && <p className="bo-warn">{!savedGeo ? 'Enregistrez d’abord la géo-origine (« Enregistrer la structure »).' : 'Modifications non enregistrées : l’export suit scene.json tel qu’enregistré.'}</p>}
      {objects.map((o) => (
        <div key={o.id} className="bo-row" style={{ alignItems: 'center' }}>
          <Button icon={<Icon.upload size={15} />} disabled={blocked || !!busy} onClick={() => run(o.id)}>
            {busy === o.id ? 'Préparation…' : o.name}
          </Button>
          {msg?.id === o.id && <small className={msg.error ? 'bo-warn' : 'bo-field__hint'}>{msg.text}</small>}
        </div>
      ))}
    </div>
  );
}

export function GeoPanel() {
  const viewer = useViewer();
  const { state, dirty, status } = useStructure();
  const geo = state.geo;
  // Géo-origine présente dans scene.json tel qu'enregistré (l'export le lit).
  const savedGeo = !!(activeProject().cfg as { geo?: unknown }).geo || (!!geo && !dirty);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Place[]>([]);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState<Saved | null>(load);
  const [shown, setShown] = useState<Record<string, boolean>>({});
  const [gizmo, setGizmo] = useState<GizmoMode>(null);
  const [phase, setPhase] = useState<GeoPhase>(null);
  // Gizmo pris par un point du calage : celui de la scène se libère.
  const pointGizmo = useGizmoKey();
  useEffect(() => {
    if (pointGizmo) setGizmo(null);
  }, [pointGizmo]);
  const [stats, setStats] = useState<{ drawn: number; loaded: number; loading: number; failed: number } | null>(null);
  const seq = useRef(0);
  const trunk = useRef<Group | null>(null);

  // Centre de la carte : le dernier lieu cherché, sinon la géo-origine de la scène.
  const mapOrigin: [number, number, number] | null = saved?.origin ?? geo?.origin ?? null;
  const k = geo ? kAt(geo.origin[0], geo.origin[1]) : mapOrigin ? kAt(mapOrigin[0], mapOrigin[1]) : 1;
  const setGeo = (g: GeoDef | undefined) => setStructure((s) => ({ ...s, geo: g }));
  const latest = useRef({ geo, mapOrigin, k });
  latest.current = { geo, mapOrigin, k };

  // Carte : affichée dans cet onglet seulement.
  const originKey = mapOrigin?.join(',');
  useEffect(() => {
    if (!viewer) return;
    viewer.geo.setMap(latest.current.mapOrigin);
    return () => viewer.geo.setMap(null);
  }, [viewer, originKey]);

  // Scène posée sur la carte (tronc commun) ; rendue à sa place en quittant l'onglet.
  useEffect(() => {
    if (!viewer) return;
    trunk.current = viewer.geo.placeScene(true);
    return () => {
      viewer.editor?.detachGizmo(TRUNK_KEY);
      viewer.geo.placeScene(false);
      trunk.current = null;
    };
  }, [viewer]);
  // Placement du tronc d'après la géo-origine (sans géo-origine : au centre de la carte, tel quel).
  useEffect(() => {
    const t = trunk.current;
    if (!t) return;
    if (geo && mapOrigin) {
      t.position.set(geo.origin[0] - mapOrigin[0], geo.origin[2] - mapOrigin[2], -(geo.origin[1] - mapOrigin[1]));
      t.rotation.set(0, MathUtils.degToRad(geo.rotation), 0);
      t.scale.setScalar(k * geo.scale);
    } else {
      t.position.set(0, 0, 0);
      t.rotation.set(0, 0, 0);
      t.scale.setScalar(1);
    }
    t.updateMatrixWorld(true);
  }, [geo, originKey, k]);

  // Objets affichés (dans cet onglet seulement) ; visibilité enregistrée rétablie en sortant.
  const isShown = (id: string, visible: boolean | undefined) => shown[id] ?? visible !== false;
  useEffect(() => {
    if (!viewer) return;
    // Pose des points sur la carte : scène masquée ; sur la scène : carte masquée.
    // Recalage d'un objet en cours (panneau de l'objet) : il règle lui-même l'affichage.
    if (isAligning()) return;
    for (const o of state.objects) {
      const on = phase !== 'target' && isShown(o.id, o.visible);
      viewer.objects.setVisible(o.id, on);
      // Nuage réservé à la vue au sol (ou hors de sa distance d'affichage) : affiché ici aussi.
      viewer.objects.setEditorShow(o.id, on, 'geo');
    }
    if (viewer.geo.map) viewer.geo.map.group.visible = phase !== 'source';
  });
  const pickSources = () => {
    const vis = state.objects.filter((o) => isShown(o.id, o.visible));
    return {
      targets: vis.filter((o) => !isSplat(o)).flatMap((o) => (viewer?.objects.root(o.id) ? [viewer.objects.root(o.id) as Object3D] : [])),
      splats: vis.some(isSplat),
    };
  };
  const latestObjs = useRef(state.objects);
  latestObjs.current = state.objects;
  useEffect(() => {
    if (!viewer) return;
    return () => {
      for (const o of latestObjs.current) {
        viewer.objects.setVisible(o.id, o.visible !== false);
        viewer.objects.setEditorShow(o.id, false, 'geo');
      }
    };
  }, [viewer]);

  // Gizmo sur le tronc : déplacer, tourner autour de la verticale, échelle uniforme.
  useEffect(() => {
    const ed = viewer?.editor;
    const t = trunk.current;
    if (!ed || !t || !gizmo || !geo) {
      ed?.detachGizmo(TRUNK_KEY);
      return;
    }
    let lastScale = t.scale.x;
    if (bridge.gizmoKey) bridge.setGizmoKey(null);
    ed.attachObject(
      TRUNK_KEY,
      t,
      gizmo,
      () => {
        const { geo: g, mapOrigin: m, k: kk } = latest.current;
        if (!g || !m) return;
        if (gizmo === 'scale') {
          // Échelle uniforme : l'axe qui a le plus bougé donne la valeur.
          const s = [t.scale.x, t.scale.y, t.scale.z].reduce((a, b) => (Math.abs(b - lastScale) > Math.abs(a - lastScale) ? b : a), lastScale);
          t.scale.setScalar(s);
          lastScale = s;
        }
        if (gizmo === 'rotate') t.rotation.set(0, t.rotation.y, 0);
        setGeo({
          crs: 'EPSG:2154',
          origin: [m[0] + t.position.x, m[1] - t.position.z, m[2] + t.position.y],
          rotation: Math.round(MathUtils.radToDeg(t.rotation.y) * 1e4) / 1e4,
          scale: Math.round((t.scale.x / kk) * 1e6) / 1e6,
        });
      },
      { yawOnly: true },
    );
    return () => ed.detachGizmo(TRUNK_KEY);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewer, gizmo, !!geo]);

  // État des tuiles.
  useEffect(() => {
    const id = window.setInterval(() => setStats(viewer?.geo.map?.stats() ?? null), 500);
    return () => window.clearInterval(id);
  }, [viewer]);

  // Recherche (après une courte pause de frappe).
  useEffect(() => {
    const q = query.trim();
    setError('');
    if (q.length < 3) {
      setResults([]);
      return;
    }
    const typed = parseCoords(q);
    if (typed) {
      setResults([typed]);
      return;
    }
    const n = ++seq.current;
    const id = window.setTimeout(async () => {
      setSearching(true);
      try {
        const r = await fetch(`${GEOCODE}?q=${encodeURIComponent(q)}&limit=8&index=address,poi`);
        const d = (await r.json()) as {
          features?: { geometry: { coordinates: [number, number] }; properties: Record<string, unknown> }[];
        };
        if (n !== seq.current) return;
        setResults(
          (d.features ?? []).map((f) => {
            const [lon, lat] = f.geometry.coordinates;
            const p = f.properties;
            const [x, y] = typeof p.x === 'number' && typeof p.y === 'number' ? [p.x, p.y] : toLambert93(lon, lat);
            const names = Array.isArray(p.name) ? (p.name as string[]) : [];
            const label = String(p.label ?? names[0] ?? p.toponym ?? 'Lieu');
            const city = Array.isArray(p.city) ? (p.city as string[])[0] : p.city;
            const detail = [p.category, label.includes(String(city ?? '')) ? '' : city, p.context].flat().filter(Boolean).join(' · ');
            return { label, detail: detail || undefined, x, y, lon, lat };
          }),
        );
      } catch {
        if (n === seq.current) setError('Recherche impossible (connexion au service de l’IGN)');
      } finally {
        if (n === seq.current) setSearching(false);
      }
    }, 350);
    return () => window.clearTimeout(id);
  }, [query]);

  const lookAtTrunk = () => {
    const ed = viewer?.editor;
    const t = trunk.current;
    if (!ed) return;
    const c = t ? t.position.clone() : new Vector3();
    ed.setViewMode('orbit');
    ed.placeObserver(c.clone().add(new Vector3(0, 350, 350)), c);
  };

  async function go(place: Place) {
    const z = (await altitude(place.lon, place.lat)) ?? 0;
    const next: Saved = { place, origin: [place.x, place.y, z] };
    localStorage.setItem(storeKey(), JSON.stringify(next));
    setSaved(next);
    setResults([]);
    setQuery('');
    const ed = viewer?.editor;
    if (ed) {
      ed.setViewMode('orbit');
      ed.placeObserver(new Vector3(0, 450, 450), new Vector3(0, 0, 0));
    }
  }
  /** Carte recentrée sur la géo-origine de la scène. */
  function centerOnScene() {
    if (!geo) return;
    const [lon, lat] = fromLambert93(geo.origin[0], geo.origin[1]);
    const next: Saved = { place: { label: 'Géo-origine de la scène', x: geo.origin[0], y: geo.origin[1], lon, lat }, origin: [...geo.origin] };
    localStorage.setItem(storeKey(), JSON.stringify(next));
    setSaved(next);
    lookAtTrunk();
  }

  const objectsList = useMemo(() => state.objects.map((o) => ({ id: o.id, name: o.name ?? o.id, visible: o.visible })), [state.objects]);

  return (
    <section className="bo-tools__structure">
      <div className="bo-field">
        <span className="bo-field__label">Lieu</span>
        <div className="bo-row" style={{ alignItems: 'center' }}>
          <Icon.search size={16} />
          <input
            type="search"
            className="bo-input"
            style={{ flex: 1 }}
            placeholder="Adresse, lieu-dit, commune, ou coordonnées"
            aria-label="Rechercher un lieu"
            value={query}
            onChange={(e) => setQuery(e.currentTarget.value)}
            onKeyDown={(e) => e.key === 'Enter' && results[0] && go(results[0])}
          />
        </div>
        <small className="bo-field__hint">Coordonnées acceptées : Lambert 93 (« 607622 6880166 ») ou GPS (« 49,0147 ; 1,7371 »).</small>
        {searching && <small className="bo-field__hint">Recherche…</small>}
        {error && <p className="bo-warn">{error}</p>}
        {results.length > 0 && (
          <ul className="bo-georesults" role="listbox" aria-label="Résultats">
            {results.map((p, i) => (
              <li key={i}>
                <button type="button" className="bo-georesults__item" onClick={() => go(p)}>
                  <span>{p.label}</span>
                  {p.detail && <small className="bo-field__hint">{p.detail}</small>}
                </button>
              </li>
            ))}
          </ul>
        )}
        {saved && (
          <small className="bo-field__hint">
            Carte centrée sur : {saved.place.label} — E {fr(saved.origin[0])} · N {fr(saved.origin[1])} · alt. {fr(saved.origin[2])} m
          </small>
        )}
        {mapOrigin && stats && (
          <small className="bo-field__hint">
            Tuiles : {stats.drawn} affichées, {stats.loaded} en mémoire{stats.loading ? `, ${stats.loading} en chargement` : ''}
          </small>
        )}
      </div>

      <div className="bo-field">
        <span className="bo-field__label">Géo-origine de la scène</span>
        <small className="bo-field__hint">
          Le point (0, 0, 0) de la scène placé dans le monde réel (Lambert 93, altitudes NGF-IGN69), avec une rotation autour de la verticale et
          une échelle. Toute la scène suit comme un seul bloc ; les objets gardent leurs coordonnées.
        </small>
        {!geo ? (
          <>
            <p className="bo-field__hint">Scène pas encore placée : elle est montrée au centre de la carte, sans calage.</p>
            <Button
              icon={<Icon.pin size={15} />}
              disabled={!saved}
              onClick={() => saved && setGeo({ crs: 'EPSG:2154', origin: [...saved.origin], rotation: 0, scale: 1 })}
            >
              Poser la scène au centre de la carte
            </Button>
            {!saved && <small className="bo-field__hint">Cherchez d’abord le lieu.</small>}
          </>
        ) : (
          <>
            <div className="bo-geogrid">
              <Num label="E (X)" value={geo.origin[0]} step={0.01} unit="m" onChange={(v) => setGeo({ ...geo, origin: [v, geo.origin[1], geo.origin[2]] })} />
              <Num label="N (Y)" value={geo.origin[1]} step={0.01} unit="m" onChange={(v) => setGeo({ ...geo, origin: [geo.origin[0], v, geo.origin[2]] })} />
              <Num label="Altitude" value={geo.origin[2]} step={0.01} unit="m" onChange={(v) => setGeo({ ...geo, origin: [geo.origin[0], geo.origin[1], v] })} />
              <Num label="Rotation" value={geo.rotation} step={0.01} unit="°" onChange={(v) => setGeo({ ...geo, rotation: v })} />
              <Num label="Échelle" value={geo.scale} step={0.0001} onChange={(v) => v > 0 && setGeo({ ...geo, scale: v })} />
            </div>
            <small className="bo-field__hint">
              GPS {fr(fromLambert93(geo.origin[0], geo.origin[1])[1], 6)} ; {fr(fromLambert93(geo.origin[0], geo.origin[1])[0], 6)} · facteur
              du Lambert 93 ici : {fr((k - 1) * 1000, 2)} mm/m (pris en compte)
            </small>
            <div className="bo-row">
              <Button on={gizmo === 'translate'} icon={<Icon.move size={15} />} disabled={!viewer?.editor} onClick={() => setGizmo(gizmo === 'translate' ? null : 'translate')}>
                Déplacer
              </Button>
              <Button on={gizmo === 'rotate'} icon={<Icon.rotate size={15} />} disabled={!viewer?.editor} onClick={() => setGizmo(gizmo === 'rotate' ? null : 'rotate')}>
                Tourner
              </Button>
              <Button on={gizmo === 'scale'} icon={<Icon.frame size={15} />} disabled={!viewer?.editor} onClick={() => setGizmo(gizmo === 'scale' ? null : 'scale')}>
                Échelle
              </Button>
            </div>
            <div className="bo-row">
              <Button variant="ghost" icon={<Icon.target size={15} />} onClick={lookAtTrunk}>
                Voir la scène
              </Button>
              <Button variant="ghost" icon={<Icon.map size={15} />} onClick={centerOnScene}>
                Centrer la carte sur la scène
              </Button>
              <Button
                variant="ghost"
                icon={<Icon.pin size={15} />}
                disabled={!saved}
                title="Garde la rotation et l’échelle"
                onClick={() => saved && setGeo({ ...geo, origin: [...saved.origin] })}
              >
                Amener au centre de la carte
              </Button>
              <Button
                variant="ghost"
                icon={<Icon.trash size={15} />}
                onClick={() => {
                  setGizmo(null);
                  setGeo(undefined);
                }}
              >
                Retirer le géoréférencement
              </Button>
            </div>
          </>
        )}
      </div>

      {geo && mapOrigin && <GeoPoints geo={geo} setGeo={setGeo} mapOrigin={mapOrigin} k={k} phase={phase} setPhase={setPhase} pickSources={pickSources} />}

      <div className="bo-field">
        <span className="bo-field__label">Objets affichés</span>
        <small className="bo-field__hint">Dans cet onglet seulement (la visibilité enregistrée ne change pas).</small>
        {objectsList.map((o) => (
          <label key={o.id} className="bo-check">
            <input
              type="checkbox"
              checked={isShown(o.id, o.visible)}
              onChange={(e) => {
                const v = e.currentTarget.checked;
                setShown((s) => ({ ...s, [o.id]: v }));
              }}
            />{' '}
            {o.name}
          </label>
        ))}
      </div>

      {geo && mapOrigin && <GeoVisitorMap geo={geo} setGeo={setGeo} mapOrigin={mapOrigin} k={k} />}

      {geo && <GeoExport objects={objectsList} savedGeo={savedGeo} dirty={dirty} />}

      <div className="bo-field">
        <Button icon={<Icon.check size={15} />} disabled={!dirty || status?.kind === 'busy'} onClick={() => saveStructure()}>
          Enregistrer la structure
        </Button>
        {dirty && <small className="bo-field__hint">Structure modifiée (placement, géo-origine…) : enregistrer pour la garder dans scene.json.</small>}
        {status && <small className={status.kind === 'error' ? 'bo-warn' : 'bo-field__hint'}>{status.text}</small>}
      </div>

      <small className="bo-field__hint">
        Photographies aériennes et relief : © IGN – Géoplateforme (données ouvertes, Licence Ouverte Etalab 2.0). Carte affichée seulement dans cet onglet,
        en local.
      </small>
    </section>
  );
}
