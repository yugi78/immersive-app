import { useRef, useState } from 'react';
import { Slider } from './fields';

/**
 * DÉGRADÉ À ÉTAPES (comme la « color ramp » de Blender) : une barre de couleur avec des
 * repères. Cliquer sur la barre ajoute une étape (couleur du dégradé à cet endroit),
 * glisser un repère le déplace ; l'étape choisie se règle dessous (couleur, position) ou
 * se retire. Positions de 0 (à gauche) à 1 (à droite).
 */
export type RampStop = [number, string];

const hex = (c: string) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
const toHex = (rgb: number[]) => `#${rgb.map((x) => Math.round(x).toString(16).padStart(2, '0')).join('')}`;
const sorted = (stops: RampStop[]) => [...stops].sort((a, b) => a[0] - b[0]);

/** Couleur du dégradé à la position t (mélange linéaire entre étapes, en sRGB). */
export function rampAt(stops: RampStop[], t: number): string {
  const s = sorted(stops);
  if (t <= s[0][0]) return s[0][1];
  for (let i = 1; i < s.length; i++) {
    if (t <= s[i][0]) {
      const k = (t - s[i - 1][0]) / Math.max(s[i][0] - s[i - 1][0], 1e-4);
      const a = hex(s[i - 1][1]);
      const b = hex(s[i][1]);
      return toHex(a.map((x, j) => x + (b[j] - x) * k));
    }
  }
  return s[s.length - 1][1];
}

export function ColorRamp({ label, hint, stops, max = 8, left, right, onChange }: { label: string; hint?: string; stops: RampStop[]; max?: number; left: string; right: string; onChange: (stops: RampStop[]) => void }) {
  const bar = useRef<HTMLDivElement>(null);
  const [sel, setSel] = useState(0);
  const i = Math.min(sel, stops.length - 1);
  const s = sorted(stops);
  const gradient = `linear-gradient(to right, ${s.map(([p, c]) => `${c} ${(p * 100).toFixed(1)}%`).join(', ')})`;
  const posAt = (clientX: number) => {
    const r = bar.current!.getBoundingClientRect();
    return Math.round(Math.min(Math.max((clientX - r.left) / r.width, 0), 1) * 1000) / 1000;
  };
  const patch = (k: number, stop: RampStop) => onChange(stops.map((x, j) => (j === k ? stop : x)));

  return (
    <div className="bo-field bo-ramp">
      <span className="bo-field__label">{label}</span>
      {hint && <span className="bo-field__hint">{hint}</span>}
      <div
        ref={bar}
        className="bo-ramp__bar"
        style={{ background: gradient }}
        title="Cliquer pour ajouter une étape"
        onPointerDown={(e) => {
          if (e.target !== bar.current || stops.length >= max) return;
          const p = posAt(e.clientX);
          onChange([...stops, [p, rampAt(stops, p)]]);
          setSel(stops.length);
        }}
      >
        {stops.map(([p, c], k) => (
          <button
            key={k}
            type="button"
            className={`bo-ramp__stop${k === i ? ' is-on' : ''}`}
            style={{ left: `${p * 100}%`, background: c }}
            aria-label={`Étape ${k + 1} : ${c} à ${Math.round(p * 100)} %`}
            onPointerDown={(e) => {
              e.stopPropagation();
              setSel(k);
              const el = e.currentTarget;
              el.setPointerCapture(e.pointerId);
              const move = (ev: PointerEvent) => patch(k, [posAt(ev.clientX), stops[k][1]]);
              const up = () => {
                el.removeEventListener('pointermove', move);
                el.removeEventListener('pointerup', up);
              };
              el.addEventListener('pointermove', move);
              el.addEventListener('pointerup', up);
            }}
          />
        ))}
      </div>
      <div className="bo-ramp__ends bo-field__hint">
        <span>{left}</span>
        <span>{right}</span>
      </div>
      {stops[i] && (
        <div className="bo-ramp__edit">
          <label className="bo-color__swatch" style={{ background: stops[i][1] }} title="Couleur de l’étape">
            <input type="color" value={stops[i][1]} onChange={(e) => patch(i, [stops[i][0], e.currentTarget.value])} />
          </label>
          <div className="bo-ramp__pos">
            <Slider label={`Étape ${i + 1} — position`} min={0} max={1} step={0.01} unit={null} value={stops[i][0]} onChange={(p) => patch(i, [p, stops[i][1]])} />
          </div>
          <button
            type="button"
            className="bo-ramp__del"
            disabled={stops.length <= 1}
            onClick={() => {
              onChange(stops.filter((_, j) => j !== i));
              setSel(0);
            }}
          >
            Retirer
          </button>
        </div>
      )}
    </div>
  );
}
