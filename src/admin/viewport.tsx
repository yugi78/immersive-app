import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { bridge } from './bridge';
import { Icon } from './icons';

/**
 * Dimensions de l'aperçu, comme le mode appareil des outils de développement de Chrome :
 * un format (ajusté à la fenêtre, appareil, personnalisé), largeur × hauteur en pixels CSS,
 * et un zoom (ajusté à la place disponible, ou un pourcentage). L'aperçu est rendu à sa
 * vraie taille puis mis à l'échelle : l'interface publique voit la largeur choisie (version
 * mobile sous 720 px). Préférence de ce navigateur.
 */
export type Viewport = { preset: string; w: number; h: number; zoom: 'fit' | number };

type Preset = { id: string; name: string; w: number; h: number; group: string };
export const PRESETS: Preset[] = [
  { id: 'fhd', name: 'Écran Full HD', w: 1920, h: 1080, group: 'Ordinateurs' },
  { id: 'laptop14', name: 'Portable 14″', w: 1440, h: 900, group: 'Ordinateurs' },
  { id: 'laptop15', name: 'Portable 15″', w: 1366, h: 768, group: 'Ordinateurs' },
  { id: 'hd', name: 'Petit écran', w: 1280, h: 720, group: 'Ordinateurs' },
  { id: 'tablet', name: 'Tablette (portrait)', w: 820, h: 1180, group: 'Tablettes' },
  { id: 'tabletl', name: 'Tablette (paysage)', w: 1180, h: 820, group: 'Tablettes' },
  { id: 'iphone', name: 'iPhone 15', w: 393, h: 852, group: 'Téléphones' },
  { id: 'iphonese', name: 'iPhone SE', w: 375, h: 667, group: 'Téléphones' },
  { id: 'android', name: 'Android (Pixel 7)', w: 412, h: 915, group: 'Téléphones' },
];
const ZOOMS = [25, 50, 75, 100, 125, 150, 200];
/** Largeur sous laquelle l'interface publique passe en version mobile (@container pv). */
export const MOBILE_MAX = 719;

const KEY = 'immersive-app:viewport';
// Par défaut un écran de portable, ajusté à la place : l'aperçu garde la version écran large
// même quand les deux panneaux laissent peu de place.
const DEFAULT: Viewport = { preset: 'laptop14', w: 1440, h: 900, zoom: 'fit' };
function load(): Viewport {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Viewport | null;
    if (v && typeof v.w === 'number' && typeof v.h === 'number') return { ...DEFAULT, ...v };
  } catch {
    // Stockage indisponible : format par défaut.
  }
  return DEFAULT;
}

const clampSize = (n: number) => Math.max(240, Math.min(3840, Math.round(n) || 0));

/** État du format + taille de la place disponible + échelle calculée. */
export function useViewport() {
  const [vp, setVpState] = useState<Viewport>(load);
  const setVp = (next: Viewport) => {
    setVpState(next);
    try {
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      // Préférence non mémorisée, sans gravité.
    }
  };
  const area = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    const measure = () => {
      const cs = getComputedStyle(el);
      const w = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      const h = el.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
      setRoom((r) => (r.w === w && r.h === h ? r : { w, h }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const fill = vp.preset === 'fit';
  const w = fill ? Math.max(1, Math.floor(room.w)) : vp.w;
  const h = fill ? Math.max(1, Math.floor(room.h)) : vp.h;
  const scale = fill ? 1 : vp.zoom === 'fit' ? Math.min(1, room.w / w, room.h / h) || 1 : vp.zoom / 100;
  // Version mobile de l'interface : réglages par appareil (positions, formes) du panneau.
  const mobile = w <= MOBILE_MAX;
  useEffect(() => {
    bridge.setDevice(mobile ? 'mobile' : 'desktop');
  }, [mobile]);
  return { vp, setVp, area, w, h, scale, fill, mobile };
}

function NumberBox({ value, label, onCommit }: { value: number; label: string; onCommit: (n: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    const n = clampSize(Number(text));
    if (n && n !== value) onCommit(n);
    else setText(String(value));
  };
  return (
    <input
      className="bo-vp__num"
      inputMode="numeric"
      aria-label={label}
      title={label}
      value={text}
      onChange={(e) => setText(e.currentTarget.value.replace(/[^\d]/g, ''))}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur();
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          onCommit(clampSize(value + (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 10 : 1)));
        }
      }}
    />
  );
}

/** Barre des dimensions, au-dessus de l'aperçu. */
export function ViewportBar({ state, start, end }: { state: ReturnType<typeof useViewport>; start?: ReactNode; end?: ReactNode }) {
  const { vp, setVp, w, h, scale, fill, mobile } = state;
  const groups = [...new Set(PRESETS.map((p) => p.group))];
  const pick = (id: string) => {
    if (id === 'fit') return setVp({ ...vp, preset: 'fit' });
    if (id === 'custom') return setVp({ ...vp, preset: 'custom', w, h });
    const p = PRESETS.find((x) => x.id === id)!;
    setVp({ ...vp, preset: id, w: p.w, h: p.h });
  };
  // Saisir une taille : format personnalisé (depuis la taille affichée).
  const size = (nw: number, nh: number) => setVp({ ...vp, preset: 'custom', w: nw, h: nh });
  const pct = Math.round(scale * 100);
  return (
    <div className="bo-vp">
      {start}
      <span className="bo-spacer" />
      <div className="bo-vp__dims" role="toolbar" aria-label="Dimensions de l'aperçu">
      <label className="bo-vp__field">
        <span>Dimensions</span>
        <select className="bo-vp__select" value={vp.preset} onChange={(e) => pick(e.currentTarget.value)}>
          <option value="fit">Ajustées à la fenêtre</option>
          <option value="custom">Personnalisées</option>
          {groups.map((g) => (
            <optgroup key={g} label={g}>
              {PRESETS.filter((p) => p.group === g).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} · {p.w} × {p.h}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </label>
      <span className="bo-vp__size">
        <NumberBox value={w} label="Largeur (px)" onCommit={(n) => size(n, h)} />
        <span aria-hidden="true">×</span>
        <NumberBox value={h} label="Hauteur (px)" onCommit={(n) => size(w, n)} />
      </span>
      <button type="button" className="bo-iconbtn bo-vp__rotate" title="Pivoter (échanger largeur et hauteur)" aria-label="Pivoter" onClick={() => size(h, w)}>
        <Icon.rotate size={15} />
      </button>
      <label className="bo-vp__field">
        <span className="bo-vp__sr">Zoom</span>
        <select
          className="bo-vp__select"
          value={fill ? '100' : String(vp.zoom)}
          disabled={fill}
          title={fill ? 'L’aperçu remplit la place disponible (100 %)' : 'Zoom de l’aperçu'}
          onChange={(e) => {
            const v = e.currentTarget.value;
            setVp({ ...vp, zoom: v === 'fit' ? 'fit' : Number(v) });
          }}
        >
          <option value="fit">Ajuster à la fenêtre{!fill && vp.zoom === 'fit' ? ` (${pct} %)` : ''}</option>
          {ZOOMS.map((z) => (
            <option key={z} value={z}>
              {z} %
            </option>
          ))}
        </select>
      </label>
      <span className={`bo-vp__badge${mobile ? ' is-mobile' : ''}`} title={mobile ? `Largeur ≤ ${MOBILE_MAX} px : version mobile de l’interface` : 'Version écran large de l’interface'}>
        {mobile ? <Icon.mobile size={14} /> : <Icon.desktop size={14} />}
        {mobile ? 'Mobile' : 'Écran large'}
      </span>
      {end}
      </div>
    </div>
  );
}
