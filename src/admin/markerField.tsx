import { createUsePuck } from '@puckeditor/core';
import { useState } from 'react';
import type { DesignConfig } from '../viewer/config/design';
import type { PointMarker } from '../viewer/config/types';
import { IconPicker } from './designFields';
import { Icon } from './icons';
import { Button } from './tourFields';

const usePuck = createUsePuck();
const newId = (prefix: string) => `${prefix}-${Math.random().toString(36).slice(2, 7)}`;

/**
 * Apparence d'un point (œuvre, point d'intérêt) : rond ou icône, et couleur prise dans les
 * couleurs du design (Interface › Styles). Les points qui partagent une couleur changent
 * ensemble : on la modifie ici ou dans les styles. Une couleur peut aussi être créée ici.
 */
export function MarkerField({ value, onChange, label = 'Apparence du point' }: { value: PointMarker | undefined; onChange: (v: PointMarker | undefined) => void; label?: string }) {
  const dispatch = usePuck((s) => s.dispatch);
  const design = usePuck((s) => (s.appState.data.root?.props as { design?: DesignConfig } | undefined)?.design);
  const [adding, setAdding] = useState<{ name: string; value: string } | null>(null);
  const m = value ?? {};
  const set = (patch: Partial<PointMarker>) => {
    const next = { ...m, ...patch };
    if (!next.color) delete next.color;
    if (!next.icon) delete next.icon;
    onChange(next.color || next.icon ? next : undefined);
  };
  /** Modifie le design (couleurs, icônes du projet), dans l'historique comme un champ. */
  const setDesign = (fn: (d: DesignConfig) => DesignConfig) =>
    dispatch({
      type: 'setData',
      recordHistory: true,
      data: (prev) => {
        const props = (prev.root?.props ?? {}) as { design?: DesignConfig };
        if (!props.design) return prev;
        return { ...prev, root: { ...prev.root, props: { ...props, design: fn(props.design) } } } as typeof prev;
      },
    });
  const colors = design?.colors ?? [];
  const current = colors.find((c) => c.id === m.color);

  return (
    <div className="bo-marker">
      <span className="bo-field__label">{label}</span>
      <div className="bo-seg" role="radiogroup" aria-label="Forme du point">
        <button type="button" role="radio" aria-checked={!m.icon} className={!m.icon ? 'is-on' : ''} onClick={() => set({ icon: undefined })}>
          Point
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={!!m.icon}
          className={m.icon ? 'is-on' : ''}
          // Icône par défaut : un repère, changeable ensuite.
          onClick={() => !m.icon && set({ icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/></svg>' })}
        >
          Icône
        </button>
      </div>
      {m.icon && design && (
        <IconPicker
          value={m.icon}
          library={design.icons}
          onChange={(icon) => set({ icon })}
          onImport={(icon) => {
            setDesign((d) => ({ ...d, icons: [...d.icons, { id: newId('i'), ...icon }] }));
            set({ icon: icon.svg });
          }}
        />
      )}

      <div className="bo-marker__colors" role="radiogroup" aria-label="Couleur du point">
        <button type="button" role="radio" aria-checked={!m.color} className={`bo-marker__swatch is-default${!m.color ? ' is-on' : ''}`} title="Couleur par défaut (composant « Point »)" onClick={() => set({ color: undefined })}>
          Auto
        </button>
        {colors.map((c) => (
          <button
            key={c.id}
            type="button"
            role="radio"
            aria-checked={m.color === c.id}
            className={`bo-marker__swatch${m.color === c.id ? ' is-on' : ''}`}
            style={{ background: c.value }}
            title={c.name}
            aria-label={c.name}
            onClick={() => set({ color: c.id })}
          />
        ))}
        <Button variant="ghost" icon={<Icon.plus size={14} />} title="Nouvelle couleur (ajoutée aux styles)" onClick={() => setAdding({ name: `Couleur ${colors.length + 1}`, value: current?.value ?? '#e5484d' })} />
      </div>

      {adding && (
        <div className="bo-marker__edit">
          <label className="bo-color__swatch bo-ds__colorpick" style={{ background: adding.value }}>
            <input type="color" value={adding.value} aria-label="Nouvelle couleur" onChange={(e) => setAdding({ ...adding, value: e.currentTarget.value })} />
          </label>
          <input className="bo-input" value={adding.name} aria-label="Nom de la nouvelle couleur" onChange={(e) => setAdding({ ...adding, name: e.currentTarget.value })} />
          <Button
            onClick={() => {
              const id = newId('c');
              setDesign((d) => ({ ...d, colors: [...d.colors, { id, name: adding.name.trim() || 'Couleur', value: adding.value }] }));
              set({ color: id });
              setAdding(null);
            }}
          >
            Ajouter
          </Button>
          <Button variant="ghost" icon={<Icon.close size={14} />} title="Annuler" onClick={() => setAdding(null)} />
        </div>
      )}

      {current && !adding && (
        <div className="bo-marker__edit">
          <label className="bo-color__swatch bo-ds__colorpick" style={{ background: current.value }}>
            <input
              type="color"
              value={current.value}
              aria-label={`Couleur ${current.name}`}
              onChange={(e) => {
                const v = e.currentTarget.value;
                setDesign((d) => ({ ...d, colors: d.colors.map((c) => (c.id === current.id ? { ...c, value: v } : c)) }));
              }}
            />
          </label>
          <input
            className="bo-input"
            value={current.name}
            aria-label="Nom de la couleur"
            onChange={(e) => {
              const v = e.currentTarget.value;
              setDesign((d) => ({ ...d, colors: d.colors.map((c) => (c.id === current.id ? { ...c, name: v } : c)) }));
            }}
          />
          <small className="bo-scn__hint">Style partagé : le modifier change tous les points et éléments qui l’utilisent.</small>
        </div>
      )}
    </div>
  );
}
