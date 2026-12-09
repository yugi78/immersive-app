import { useEffect, useRef, useState } from 'react';
import { Vector3 } from 'three';
import { fromLambert93, toLambert93 } from '../viewer/geo/lambert93';
import { useViewer } from './bridge';
import { Icon } from './icons';
import { activeProject } from './project';
import { useStructure } from './structureStore';
import { Button } from './tourFields';

/**
 * GÉORÉFÉRENCEMENT (back-office local), première partie : recherche d'un lieu (géocodage de
 * l'IGN, ou coordonnées tapées) et carte IGN en 3D autour de lui (photographies aériennes sur
 * relief, en tuiles Lambert 93). La carte n'existe que dans cet onglet ; rien n'est enregistré
 * dans la scène (la géo-origine de la scène viendra avec le calage).
 */
const GEOCODE = 'https://data.geopf.fr/geocodage/search';
const ALTI = 'https://data.geopf.fr/altimetrie/1.0/calcul/alti/rest/elevation.json';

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
  /** Géo-origine de la carte [E, N, altitude]. */
  origin: [number, number, number];
}

const storeKey = () => `pv-geo-${activeProject().slug}`;
const load = (): Saved | null => {
  try {
    return JSON.parse(localStorage.getItem(storeKey()) ?? 'null') as Saved | null;
  } catch {
    return null;
  }
};
const fr = (n: number, d = 2) => n.toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d });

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

export function GeoPanel() {
  const viewer = useViewer();
  const { state } = useStructure();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Place[]>([]);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState<Saved | null>(load);
  const [showScene, setShowScene] = useState(true);
  const [stats, setStats] = useState<{ drawn: number; loaded: number; loading: number; failed: number } | null>(null);
  const seq = useRef(0);

  // Carte : affichée dans cet onglet seulement.
  useEffect(() => {
    if (!viewer) return;
    viewer.geo.setMap(saved?.origin ?? null);
    return () => viewer.geo.setMap(null);
  }, [viewer, saved]);

  // Scène masquée ou affichée par-dessus la carte ; visibilité enregistrée rétablie en sortant.
  useEffect(() => {
    if (!viewer) return;
    for (const o of state.objects) viewer.objects.setVisible(o.id, showScene && o.visible !== false);
    return () => {
      for (const o of state.objects) viewer.objects.setVisible(o.id, o.visible !== false);
    };
  }, [viewer, showScene, state.objects]);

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

  async function go(place: Place) {
    const z = (await altitude(place.lon, place.lat)) ?? 0;
    const next: Saved = { place, origin: [place.x, place.y, z] };
    localStorage.setItem(storeKey(), JSON.stringify(next));
    setSaved(next);
    setResults([]);
    setQuery('');
    // Vue de contrôle au-dessus du lieu.
    const ed = viewer?.editor;
    if (ed) {
      ed.setViewMode('orbit');
      ed.placeObserver(new Vector3(0, 450, 450), new Vector3(0, 0, 0));
    }
  }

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
      </div>

      {saved ? (
        <div className="bo-field">
          <span className="bo-field__label">Carte</span>
          <span>{saved.place.label}</span>
          <small className="bo-field__hint">
            Centre de la carte : E {fr(saved.origin[0])} m · N {fr(saved.origin[1])} m · altitude {fr(saved.origin[2])} m (Lambert 93, NGF-IGN69) — GPS{' '}
            {fr(saved.place.lat, 6)} ; {fr(saved.place.lon, 6)}
          </small>
          <label className="bo-check">
            <input type="checkbox" checked={showScene} onChange={(e) => setShowScene(e.currentTarget.checked)} /> Afficher la scène par-dessus (pas
            encore calée sur la carte)
          </label>
          <div className="bo-row">
            <Button
              icon={<Icon.target size={15} />}
              disabled={!viewer?.editor}
              onClick={() => {
                viewer?.editor?.setViewMode('orbit');
                viewer?.editor?.placeObserver(new Vector3(0, 450, 450), new Vector3(0, 0, 0));
              }}
            >
              Recentrer la vue
            </Button>
            <Button
              variant="ghost"
              icon={<Icon.trash size={15} />}
              onClick={() => {
                localStorage.removeItem(storeKey());
                setSaved(null);
              }}
            >
              Retirer la carte
            </Button>
          </div>
          {stats && (
            <small className="bo-field__hint">
              Tuiles : {stats.drawn} affichées, {stats.loaded} en mémoire{stats.loading ? `, ${stats.loading} en chargement` : ''}
              {stats.failed ? `, ${stats.failed} en échec` : ''}
            </small>
          )}
        </div>
      ) : (
        <p className="bo-field__hint">Cherchez un lieu pour afficher la carte autour de lui.</p>
      )}
      <small className="bo-field__hint">
        Photographies aériennes et relief : © IGN – Géoplateforme (données ouvertes, Licence Ouverte Etalab 2.0). Carte affichée seulement dans cet onglet,
        en local ; rien n’est enregistré dans la scène.
      </small>
    </section>
  );
}
