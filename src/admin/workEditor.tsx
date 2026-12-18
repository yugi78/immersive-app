import { createUsePuck, useGetPuck, type CustomField } from '@puckeditor/core';
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { isSplat } from '../viewer/config/scene-model';
import { useStructure } from './structureStore';
import type { ContentBlock, PointMarker, TourBounds, TourHotspot, Vec3 } from '../viewer/config/types';
import { bridge, useWorkTab } from './bridge';
import { Icon } from './icons';
import { Inspect } from './inspector';
import { boundsField, cameraPointsField, pointField, previewField, workIndex } from './tourFields';
import { MarkerField } from './markerField';
import { blocksField, externalIdField, hotspotsField, ThumbnailUI } from './workFields';

const usePuck = createUsePuck();

/** Champ Puck de la liste des œuvres (état d'ouverture : appState.ui.arrayState). */
export const WORKS_ARRAY = 'root_array_tourWorks';

type Item = {
  id: string;
  externalId?: string;
  infos?: { title: string; author: string; thumbnail: string };
  marker?: PointMarker;
  parcours?: { focus: Vec3; cameraPoints: Vec3[]; bounds: TourBounds | null; occluders?: string[]; zoomOutExit?: boolean };
  hotspots?: TourHotspot[];
  blocks?: ContentBlock[];
};

const TABS: { key: string; label: string }[] = [
  { key: 'infos', label: 'Infos' },
  { key: 'parcours', label: 'Parcours' },
  { key: 'points', label: 'Points' },
  { key: 'contenu', label: 'Contenu' },
];

const focusField = pointField('Point de focus', { key: (name) => `focus:${workIndex(name)}`, pick: true, capture: true });

/**
 * « Point masqué par » : liste déroulante des objets qui peuvent cacher le point de l'œuvre
 * (nuages de splats et maillages pointables). Absent : les maillages seulement ; vide : aucun.
 */
function OccludersField({ value, onChange }: { value: string[] | undefined; onChange: (v: string[] | undefined) => void }) {
  const { state } = useStructure();
  // Tous les objets de la scène ; par défaut (rien d'enregistré) : les maillages visés par le pointage.
  const candidates = state.objects;
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);
  if (!candidates.length) return null;
  const ids = candidates.map((o) => o.id);
  // Par défaut (rien d'enregistré) : les maillages seulement, pour toutes les œuvres.
  const meshes = candidates.filter((o) => !isSplat(o) && o.pick).map((o) => o.id);
  const chosen = value ? ids.filter((id) => value.includes(id)) : meshes;
  const name = (id: string) => candidates.find((o) => o.id === id)?.name ?? id;
  const isDefault = (l: string[]) => l.length === meshes.length && meshes.every((id) => l.includes(id));
  const summary = isDefault(chosen) ? `${chosen.map(name).join(', ') || 'Aucun'} (par défaut)` : chosen.length === ids.length ? 'Tous les objets' : chosen.length ? chosen.map(name).join(', ') : 'Aucun (toujours affiché)';
  const set = (next: string[]) => onChange(isDefault(next) ? undefined : next);
  const list: CSSProperties = { position: 'absolute', zIndex: 20, top: '100%', left: 0, right: 0, marginTop: 4, padding: 6, display: 'grid', gap: 2, background: 'var(--bo-surface)', border: '1px solid var(--bo-line-strong)', borderRadius: 10, boxShadow: '0 6px 20px rgba(0,0,0,.15)' };
  return (
    <div className="bo-field">
      <span className="bo-field__label">Point masqué par</span>
      <div ref={box} style={{ position: 'relative' }}>
        <button type="button" className="bo-input" aria-expanded={open} onClick={() => setOpen(!open)} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, textAlign: 'left', cursor: 'pointer' }}>
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{summary}</span>
          <span style={{ display: 'inline-flex', transform: open ? undefined : 'rotate(180deg)' }}>
            <Icon.chevronUp size={14} />
          </span>
        </button>
        {open && (
          <div role="group" aria-label="Objets qui masquent le point" style={list}>
            {candidates.map((o) => (
              <label key={o.id} className="bo-check" style={{ padding: '4px 6px' }}>
                <input
                  type="checkbox"
                  checked={chosen.includes(o.id)}
                  onChange={(e) => set(e.currentTarget.checked ? ids.filter((id) => id === o.id || chosen.includes(id)) : chosen.filter((id) => id !== o.id))}
                />
                <span>
                  {o.name ?? o.id}
                  <span className="bo-field__hint"> · {isSplat(o) ? 'splats' : 'maillage'}</span>
                </span>
              </label>
            ))}
            <div style={{ display: 'flex', gap: 6, paddingTop: 4 }}>
              <button type="button" className="bo-btn" onClick={() => set(ids)}>
                Tous
              </button>
              <button type="button" className="bo-btn" onClick={() => set([])}>
                Aucun
              </button>
            </div>
          </div>
        )}
      </div>
      <span className="bo-field__hint">Parcours animé : le point se cache quand un objet coché passe devant l'œuvre.</span>
    </div>
  );
}

/** Rend un champ sur mesure (ses composants) hors de la liste de Puck. */
function Custom<T>({ field, name, value, onChange }: { field: CustomField<T>; name: string; value: T; onChange: (v: T) => void }) {
  const render = field.render as unknown as (p: Record<string, unknown>) => ReactNode;
  return <>{render({ field, name, id: name, value, onChange, readOnly: false })}</>;
}

/** Œuvre dépliée : ses repères (points, tracé, boîte) s'affichent dans la 3D. */
function ActiveWork({ index }: { index: number }) {
  useEffect(() => bridge.openWork(index), [index]);
  return null;
}

/**
 * Fiche d'une œuvre, dans le panneau de droite. Dans la liste de gauche, l'œuvre dépliée
 * (Puck) n'affiche rien d'autre que sa carte : ses réglages sont ici, en sous-onglets.
 */
function WorkEditor({ name }: { name: string }) {
  const i = workIndex(name);
  const item = usePuck((s) => (s.appState.data.root?.props as { tourWorks?: Item[] } | undefined)?.tourWorks?.[i]);
  const dispatch = usePuck((s) => s.dispatch);
  const getPuck = useGetPuck();
  const tab = useWorkTab(String(i));
  if (!item) return null;

  const patch = (p: Partial<Item>) =>
    dispatch({
      type: 'setData',
      // Comme un champ Puck : la modification entre dans l'historique (Annuler / Rétablir).
      recordHistory: true,
      data: (prev) => {
        const props = (prev.root?.props ?? {}) as Record<string, unknown>;
        const works = [...((props.tourWorks as Item[] | undefined) ?? [])];
        if (!works[i]) return prev;
        works[i] = { ...works[i], ...p };
        return { ...prev, root: { ...prev.root, props: { ...props, tourWorks: works } } } as typeof prev;
      },
    });
  const infos = item.infos ?? { title: '', author: '', thumbnail: '' };
  const parcours = item.parcours ?? { focus: [0, 0, 0] as Vec3, cameraPoints: [], bounds: null };
  const base = `tourWorks[${i}]`;
  const close = () => {
    const ui = getPuck().appState.ui;
    const cur = ui.arrayState?.[WORKS_ARRAY];
    if (!cur || !cur.openId) return;
    dispatch({ type: 'setUi', ui: { arrayState: { ...ui.arrayState, [WORKS_ARRAY]: { ...cur, openId: '' } } } });
  };

  return (
    <Inspect
      id={`work:${item.id || i}`}
      open
      close={close}
      title={infos.title || `Œuvre ${i + 1}`}
      subtitle={`Œuvre ${i + 1} · ${infos.author || 'auteur ?'}`}
      icon={<Icon.image size={15} />}
    >
      <ActiveWork index={i} />
      <div className="bo-work" data-flash-key={`work:${i}`}>
        <div className="bo-seg bo-worktabs" role="tablist" aria-label="Réglages de l'œuvre">
          {TABS.map((t) => (
            <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} className={tab === t.key ? 'is-on' : ''} onClick={() => bridge.setWorkTab(String(i), t.key)}>
              {t.label}
            </button>
          ))}
        </div>

        {tab === 'infos' && (
          <div className="bo-work__section">
            <label className="bo-field">
              <span className="bo-field__label">Titre</span>
              <input className="bo-input" value={infos.title} onChange={(e) => patch({ infos: { ...infos, title: e.currentTarget.value } })} />
            </label>
            <label className="bo-field">
              <span className="bo-field__label">Auteur</span>
              <input className="bo-input" value={infos.author} onChange={(e) => patch({ infos: { ...infos, author: e.currentTarget.value } })} />
            </label>
            <ThumbnailUI value={infos.thumbnail} name={`${base}.infos.thumbnail`} onChange={(thumbnail) => patch({ infos: { ...infos, thumbnail } })} />
            <MarkerField label="Point de l’œuvre (vue extérieure, carte)" value={item.marker} onChange={(marker) => patch({ marker })} />
            <Custom field={externalIdField} name={`${base}.externalId`} value={item.externalId} onChange={() => {}} />
          </div>
        )}

        {tab === 'parcours' && (
          <div className="bo-work__section">
            <Custom field={previewField} name={`${base}.preview`} value={null} onChange={() => {}} />
            <Custom field={focusField} name={`${base}.parcours.focus`} value={parcours.focus} onChange={(focus) => patch({ parcours: { ...parcours, focus } })} />
            <OccludersField
              value={parcours.occluders}
              onChange={(occluders) => {
                const { occluders: _old, ...rest } = parcours;
                patch({ parcours: occluders ? { ...rest, occluders } : rest });
              }}
            />
            <Custom field={cameraPointsField} name={`${base}.parcours.cameraPoints`} value={parcours.cameraPoints} onChange={(cameraPoints) => patch({ parcours: { ...parcours, cameraPoints } })} />
            <Custom field={boundsField} name={`${base}.parcours.bounds`} value={parcours.bounds} onChange={(bounds) => patch({ parcours: { ...parcours, bounds } })} />
            <label className="bo-check" title={parcours.bounds ? undefined : 'Demande une zone permise à la caméra (boîte ci-dessus)'}>
              <input
                type="checkbox"
                checked={!!parcours.zoomOutExit}
                disabled={!parcours.bounds}
                onChange={(e) => {
                  const { zoomOutExit: _old, ...rest } = parcours;
                  patch({ parcours: e.currentTarget.checked ? { ...rest, zoomOutExit: true } : rest });
                }}
              />
              <span>
                Dézoomer pour revenir à la vue extérieure
                <span className="bo-field__hint"> · en orbite libre, continuer de dézoomer contre la limite de la boîte</span>
              </span>
            </label>
          </div>
        )}

        {tab === 'points' && (
          <div className="bo-work__section">
            <Custom field={hotspotsField} name={`${base}.hotspots`} value={item.hotspots ?? []} onChange={(hotspots) => patch({ hotspots })} />
          </div>
        )}

        {tab === 'contenu' && (
          <div className="bo-work__section">
            <Custom field={blocksField} name={`${base}.blocks`} value={item.blocks ?? []} onChange={(blocks) => patch({ blocks })} />
          </div>
        )}
      </div>
    </Inspect>
  );
}

/** Seul champ de chaque œuvre dans la liste : il affiche la fiche à droite. */
export const workEditorField: CustomField<null> = {
  type: 'custom',
  label: 'Fiche',
  render: ({ name }) => <WorkEditor name={name} />,
};
