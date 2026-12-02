import { createUsePuck, useGetPuck, type CustomField } from '@puckeditor/core';
import { useEffect, type ReactNode } from 'react';
import type { ContentBlock, TourBounds, TourHotspot, Vec3 } from '../viewer/config/types';
import { bridge, useWorkTab } from './bridge';
import { Icon } from './icons';
import { Inspect } from './inspector';
import { boundsField, cameraPointsField, pointField, previewField, workIndex } from './tourFields';
import { blocksField, externalIdField, hotspotsField, ThumbnailUI } from './workFields';

const usePuck = createUsePuck();

/** Champ Puck de la liste des œuvres (état d'ouverture : appState.ui.arrayState). */
export const WORKS_ARRAY = 'root_array_tourWorks';

type Item = {
  id: string;
  externalId?: string;
  infos?: { title: string; author: string; thumbnail: string };
  parcours?: { focus: Vec3; cameraPoints: Vec3[]; bounds: TourBounds | null };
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
            <Custom field={externalIdField} name={`${base}.externalId`} value={item.externalId} onChange={() => {}} />
          </div>
        )}

        {tab === 'parcours' && (
          <div className="bo-work__section">
            <Custom field={previewField} name={`${base}.preview`} value={null} onChange={() => {}} />
            <Custom field={focusField} name={`${base}.parcours.focus`} value={parcours.focus} onChange={(focus) => patch({ parcours: { ...parcours, focus } })} />
            <Custom field={cameraPointsField} name={`${base}.parcours.cameraPoints`} value={parcours.cameraPoints} onChange={(cameraPoints) => patch({ parcours: { ...parcours, cameraPoints } })} />
            <Custom field={boundsField} name={`${base}.parcours.bounds`} value={parcours.bounds} onChange={(bounds) => patch({ parcours: { ...parcours, bounds } })} />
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
