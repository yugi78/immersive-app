import { createUsePuck } from '@puckeditor/core';
import { useEffect, useRef, useState } from 'react';
import { MAP3D_NAMES, MAP3D_SIZE, map3dOf, type Map3dItem } from '../viewer/config/map3d';
import type { DesignConfig } from '../viewer/config/design';
import type { MapView, Vec3 } from '../viewer/config/types';
import { useDevice, useViewer } from './bridge';
import { IconPicker } from './designFields';
import { Icon } from './icons';
import { useMapFocus } from './mapFields';
import { Button } from './tourFields';

const usePuck = createUsePuck();
const newId = () => `i-${Math.random().toString(36).slice(2, 8)}`;
/** Icône d'une nouvelle icône : repère de lieu (Lucide « map-pin »). */
const PIN =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3"/></svg>';
type Mode = 'translate' | 'rotate' | 'scale';

/**
 * OUTLINER DES OBJETS 3D DE LA CARTE, par plan (vue) : repère et boussole, traits du vent,
 * flèche du vent, courbe de l'air, icônes. Visibilité écran large / mobile, position et taille
 * (champs ou gizmo dans l'aperçu), orientation de la courbe, couleur des styles.
 */
export function Map3dEditor({ readOnly }: { readOnly?: boolean }) {
  const viewer = useViewer();
  const device = useDevice();
  const props = usePuck((st) => st.appState.data.root?.props as { mapViews?: MapView[]; design?: DesignConfig } | undefined);
  const dispatch = usePuck((st) => st.dispatch);
  const views = props?.mapViews ?? [];
  const design = props?.design;
  const shown = useMapFocus().view;
  const [plan, setPlan] = useState(0);
  const [sel, setSel] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode | null>(null);
  // Le plan affiché dans l'aperçu devient celui de l'outliner.
  useEffect(() => {
    if (shown >= 0 && shown !== plan) {
      setPlan(shown);
      setSel(null);
    }
  }, [shown]); // eslint-disable-line react-hooks/exhaustive-deps
  const view = views[plan];
  const items = map3dOf(view);
  // Place et taille effectives de l'objet choisi (place d'origine comprise), relues dans l'aperçu.
  const [anchor, setAnchor] = useState<{ pos: Vec3; rot: Vec3; size: number } | null>(null);
  useEffect(() => {
    if (!viewer || !sel) {
      setAnchor(null);
      return;
    }
    const t = window.setInterval(() => {
      const a = shown === plan ? viewer.map.anchor3d(sel) : null;
      setAnchor((o) => (JSON.stringify(o) === JSON.stringify(a) ? o : a));
    }, 300);
    return () => window.clearInterval(t);
  }, [viewer, sel, shown, plan]);

  /** Liste de la vue modifiée (sa liste propre, copiée des objets d'origine au premier changement). */
  const putItems = (i: number, fn: (list: Map3dItem[]) => Map3dItem[]) =>
    dispatch({
      type: 'setData',
      recordHistory: true,
      data: (prev) => {
        const p = (prev.root?.props ?? {}) as Record<string, unknown> & { mapViews?: MapView[] };
        const vs = [...(p.mapViews ?? [])];
        if (!vs[i]) return prev;
        vs[i] = { ...vs[i], objects3d: fn(map3dOf(vs[i])) };
        return { ...prev, root: { ...prev.root, props: { ...p, mapViews: vs } as typeof prev.root.props } };
      },
    });
  const patch = (id: string, q: Partial<Map3dItem>) =>
    putItems(plan, (l) =>
      l.map((it) => {
        if (it.id !== id) return it;
        const n = { ...it, ...q } as Record<string, unknown>;
        for (const k of Object.keys(q)) if (n[k] === undefined) delete n[k];
        return n as unknown as Map3dItem;
      }),
    );

  // Gizmo dans l'aperçu : sur l'objet choisi, dans le plan affiché.
  const patchRef = useRef(patch);
  patchRef.current = patch;
  useEffect(() => {
    if (!viewer) return;
    const on = !readOnly && !!sel && !!mode && shown === plan && items.some((it) => it.id === sel);
    if (!on) {
      viewer.map.edit3d(null);
      return;
    }
    const id = sel!;
    viewer.map.edit3d(id, mode!, (p) => patchRef.current(id, p));
    return () => viewer.map.edit3d(null);
  }, [viewer, sel, mode, plan, shown, readOnly, items.length]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!views.length) return <p className="bo-scn__help">Ajoutez d’abord un point de vue à la carte.</p>;
  const name = (it: Map3dItem) => (it.kind === 'icon' ? it.name || 'Icône' : MAP3D_NAMES[it.kind]);
  const cur = items.find((it) => it.id === sel);
  const colors = design?.colors ?? [];
  const num = (v: string) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  };
  const showPlan = (i: number) => {
    setPlan(i);
    setSel(null);
    viewer?.map.open(i);
  };

  return (
    <div className="bo-m3d">
      <label className="bo-cut__row">
        <span>Plan</span>
        <select className="bo-input" value={plan} onChange={(e) => showPlan(Number(e.currentTarget.value))}>
          {views.map((v, i) => (
            <option key={i} value={i}>
              {v.name || `Vue ${i + 1}`}
              {v.objects3d ? ' — objets propres' : ''}
            </option>
          ))}
        </select>
      </label>
      {shown !== plan && (
        <p className="bo-scn__help">
          Ce plan n’est pas affiché dans l’aperçu.{' '}
          <button type="button" className="bo-link" disabled={!viewer} onClick={() => viewer?.map.open(plan)}>
            L’afficher
          </button>
        </p>
      )}
      <ul className="bo-m3d__list">
        {items.map((it) => {
          const hide = device === 'mobile' ? it.hideMobile : it.hideDesktop;
          return (
            <li key={it.id} className={`bo-m3d__row${sel === it.id ? ' is-sel' : ''}${hide ? ' is-off' : ''}`}>
              <button type="button" className="bo-m3d__name" onClick={() => setSel(sel === it.id ? null : it.id)} title="Choisir (gizmo dans l’aperçu)">
                {name(it)}
              </button>
              <Button
                variant="ghost"
                icon={it.hideDesktop ? <Icon.eyeOff size={14} /> : <Icon.desktop size={14} />}
                title={it.hideDesktop ? 'Masqué sur écran large : afficher' : 'Affiché sur écran large : masquer'}
                disabled={readOnly}
                onClick={() => patch(it.id, { hideDesktop: it.hideDesktop ? undefined : true })}
              />
              <Button
                variant="ghost"
                icon={it.hideMobile ? <Icon.eyeOff size={14} /> : <Icon.mobile size={14} />}
                title={it.hideMobile ? 'Masqué sur mobile : afficher' : 'Affiché sur mobile : masquer'}
                disabled={readOnly}
                onClick={() => patch(it.id, { hideMobile: it.hideMobile ? undefined : true })}
              />
              {it.kind === 'icon' && (
                <Button
                  variant="ghost"
                  icon={<Icon.trash size={14} />}
                  title="Supprimer l’icône"
                  disabled={readOnly}
                  onClick={() => {
                    if (sel === it.id) setSel(null);
                    putItems(plan, (l) => l.filter((x) => x.id !== it.id));
                  }}
                />
              )}
            </li>
          );
        })}
      </ul>
      <div className="bo-m3d__actions">
        <Button
          icon={<Icon.plus size={15} />}
          disabled={readOnly}
          onClick={() => {
            const id = newId();
            putItems(plan, (l) => [...l, { id, kind: 'icon', name: `Icône ${l.filter((x) => x.kind === 'icon').length + 1}`, svg: PIN }]);
            setSel(id);
            setMode('translate');
          }}
        >
          Ajouter une icône
        </Button>
        {view?.objects3d && (
          <Button
            variant="ghost"
            icon={<Icon.undo size={15} />}
            disabled={readOnly}
            title="Revenir aux objets d’origine (repère, vent, flèche, air)"
            onClick={() => {
              setSel(null);
              dispatch({
                type: 'setData',
      recordHistory: true,
                data: (prev) => {
                  const p = (prev.root?.props ?? {}) as Record<string, unknown> & { mapViews?: MapView[] };
                  const vs = [...(p.mapViews ?? [])];
                  const { objects3d: _o, ...rest } = vs[plan];
                  vs[plan] = rest as MapView;
                  return { ...prev, root: { ...prev.root, props: { ...p, mapViews: vs } as typeof prev.root.props } };
                },
              });
            }}
          >
            Objets d’origine
          </Button>
        )}
      </div>

      {cur && (
        <div className="bo-m3d__props">
          <strong>{name(cur)}</strong>
          {cur.kind === 'icon' && (
            <label className="bo-cut__row">
              <span>Nom</span>
              <input className="bo-input" value={cur.name ?? ''} disabled={readOnly} onChange={(e) => patch(cur.id, { name: e.currentTarget.value || undefined })} />
            </label>
          )}
          <div className="bo-cut__row">
            <span>Gizmo</span>
            <span className="bo-m3d__modes">
              {cur.kind !== 'compass' && (
                <Button variant={mode === 'translate' ? 'primary' : 'ghost'} icon={<Icon.move size={14} />} disabled={readOnly} onClick={() => setMode(mode === 'translate' ? null : 'translate')}>
                  Déplacer
                </Button>
              )}
              {cur.kind === 'air' && (
                <Button variant={mode === 'rotate' ? 'primary' : 'ghost'} icon={<Icon.rotate size={14} />} disabled={readOnly} onClick={() => setMode(mode === 'rotate' ? null : 'rotate')}>
                  Tourner
                </Button>
              )}
              <Button variant={mode === 'scale' ? 'primary' : 'ghost'} icon={<Icon.frame size={14} />} disabled={readOnly} onClick={() => setMode(mode === 'scale' ? null : 'scale')}>
                Taille
              </Button>
            </span>
          </div>
          {cur.kind === 'compass' ? (
            <p className="bo-scn__help">Le repère suit le point de focus de la vue : seule sa taille se règle.</p>
          ) : (
            <div className="bo-cut__row">
              <span>Position</span>
              <span className="bo-m3d__xyz">
                {[0, 1, 2].map((k) => {
                  const base = cur.pos ?? anchor?.pos;
                  return (
                    <input
                      key={k}
                      className="bo-input"
                      type="number"
                      step={0.1}
                      placeholder={base && !cur.pos ? String(base[k]) : ''}
                      value={cur.pos ? cur.pos[k] : ''}
                      disabled={readOnly || !base}
                      title={['X', 'Y (hauteur)', 'Z'][k]}
                      onChange={(e) => {
                        const n = num(e.currentTarget.value);
                        if (n == null || !base) return;
                        const p = [...base] as Vec3;
                        p[k] = n;
                        patch(cur.id, { pos: p });
                      }}
                    />
                  );
                })}
                {cur.pos ? (
                  <Button variant="ghost" icon={<Icon.undo size={14} />} title="Place d’origine (calculée)" disabled={readOnly} onClick={() => patch(cur.id, { pos: undefined })} />
                ) : null}
              </span>
            </div>
          )}
          {!cur.pos && cur.kind !== 'compass' && <p className="bo-scn__help">Place d’origine (calculée, en gris) : saisissez une valeur ou glissez le gizmo « Déplacer » dans l’aperçu pour la fixer.</p>}
          <label className="bo-cut__row">
            <span>{cur.kind === 'wind' ? 'Rayon (m)' : cur.kind === 'air' ? 'Largeur (m)' : 'Taille (px)'}</span>
            <span className="bo-m3d__xyz">
              <input
                className="bo-input"
                type="number"
                min={1}
                step={cur.kind === 'wind' || cur.kind === 'air' ? 0.5 : 1}
                placeholder={String(anchor?.size ?? MAP3D_SIZE[cur.kind] ?? 'auto')}
                value={cur.size ?? ''}
                disabled={readOnly}
                onChange={(e) => {
                  const v = e.currentTarget.value;
                  const n = num(v);
                  patch(cur.id, { size: v === '' || n == null || n <= 0 ? undefined : n });
                }}
              />
            </span>
          </label>
          {cur.kind === 'air' && (
            <>
              <div className="bo-cut__row">
                <span>Rotation (°)</span>
                <span className="bo-m3d__xyz">
                  {[0, 1, 2].map((k) => {
                    const base = cur.rot ?? anchor?.rot;
                    return (
                      <input
                        key={k}
                        className="bo-input"
                        type="number"
                        step={5}
                        placeholder={base && !cur.rot ? String(base[k]) : ''}
                        value={cur.rot ? cur.rot[k] : ''}
                        disabled={readOnly || !base}
                        title={['X (basculer)', 'Y (tourner sur place)', 'Z (pencher)'][k]}
                        onChange={(e) => {
                          const n = num(e.currentTarget.value);
                          if (n == null || !base) return;
                          const r = [...base] as Vec3;
                          r[k] = n;
                          patch(cur.id, { rot: r });
                        }}
                      />
                    );
                  })}
                  {cur.rot ? (
                    <Button variant="ghost" icon={<Icon.undo size={14} />} title="Rotation d’origine (face à la vue de départ)" disabled={readOnly} onClick={() => patch(cur.id, { rot: undefined })} />
                  ) : null}
                </span>
              </div>
              <p className="bo-scn__help">La courbe est fixe dans la scène : elle ne suit pas la caméra.</p>
            </>
          )}
          {cur.kind !== 'compass' && cur.kind !== 'air' && (
            <label className="bo-cut__row">
              <span>Couleur</span>
              <select className="bo-input" value={cur.color ?? ''} disabled={readOnly} onChange={(e) => patch(cur.id, { color: e.currentTarget.value || undefined })}>
                <option value="">{cur.kind === 'icon' ? 'Blanc (par défaut)' : 'Bleu (par défaut)'}</option>
                {colors.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name || c.id} ({c.value})
                  </option>
                ))}
              </select>
            </label>
          )}
          {cur.kind === 'icon' && design && (
            <>
              <div className="bo-cut__row bo-cut__row--top">
                <span>Icône</span>
                <IconPicker
                  value={cur.svg}
                  library={design.icons}
                  readOnly={readOnly}
                  onChange={(svg) => patch(cur.id, { svg: svg ?? PIN })}
                  onImport={(icon) =>
                    dispatch({
                      type: 'setData',
      recordHistory: true,
                      data: (prev) => {
                        const p = (prev.root?.props ?? {}) as Record<string, unknown> & { mapViews?: MapView[]; design?: DesignConfig };
                        const vs = [...(p.mapViews ?? [])];
                        vs[plan] = { ...vs[plan], objects3d: map3dOf(vs[plan]).map((x) => (x.id === cur.id ? { ...x, svg: icon.svg } : x)) };
                        const d = p.design;
                        const nd = d ? { ...d, icons: [...d.icons, { id: `i-${Math.random().toString(36).slice(2, 7)}`, ...icon }] } : d;
                        return { ...prev, root: { ...prev.root, props: { ...p, mapViews: vs, ...(nd ? { design: nd } : {}) } as typeof prev.root.props } };
                      },
                    })
                  }
                />
              </div>
              <label className="bo-cut__row">
                <span>Pose</span>
                <select className="bo-input" value={cur.flat ? 'flat' : 'face'} disabled={readOnly} onChange={(e) => patch(cur.id, { flat: e.currentTarget.value === 'flat' ? true : undefined })}>
                  <option value="face">Face à la vue</option>
                  <option value="flat">À plat (horizontale)</option>
                </select>
              </label>
              <p className="bo-scn__help">L’icône reste toujours lisible : elle tourne avec la vue.</p>
            </>
          )}
          {(cur.kind === 'wind' || cur.kind === 'arrow') && <p className="bo-scn__help">Direction : celle du vent du moment (données du lieu).</p>}
        </div>
      )}
    </div>
  );
}
