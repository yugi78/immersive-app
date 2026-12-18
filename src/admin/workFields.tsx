import { FieldLabel, type CustomField } from '@puckeditor/core';
import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Icon } from './icons';
import { MarkerField } from './markerField';
import type { ContentBlock, TourHotspot, Vec3 } from '../viewer/config/types';
import { withBase } from '../viewer/url';
import { uploadImage } from './backend';
import { useViewer } from './bridge';
import { RichText } from './richText';
import { Button, GizmoButton, workIndex } from './tourFields';
import { ZoneFields } from './hotspotZone';

/**
 * Champs Puck du contenu d'une œuvre : vignette (capture 3D ou import),
 * points d'intérêt (pointage sur le scan, texte, ordre), blocs « En savoir plus »
 * (texte riche ou image).
 */

const row: CSSProperties = { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' };
const muted: CSSProperties = { fontSize: 12, color: 'var(--bo-muted)' };


const extOf = (f: File) => (/\.(webp|jpe?g|png|avif)$/i.exec(f.name)?.[1] ?? 'jpg').toLowerCase();
const stamp = () => Date.now().toString(36);
/** Réordonne une liste : déplace l'élément `from` à l'index `to`. */
const moved = <T,>(list: T[], from: number, to: number) => {
  const next = [...list];
  const [x] = next.splice(from, 1);
  next.splice(to, 0, x);
  return next;
};

/** Sélecteur de fichier image caché derrière un bouton. */
export function ImportButton({ label, onFile, icon }: { label: string; onFile: (f: File) => void; icon?: ReactNode }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <Button icon={icon ?? <Icon.upload size={15} />} onClick={() => input.current?.click()}>
        {label}
      </Button>
      <input
        ref={input}
        type="file"
        accept="image/webp,image/jpeg,image/png,image/avif"
        hidden
        onChange={(e) => {
          const f = e.currentTarget.files?.[0];
          e.currentTarget.value = '';
          if (f) onFile(f);
        }}
      />
    </>
  );
}

// ---- Vignette --------------------------------------------------------------------

export function ThumbnailUI({ value, onChange, name, label = 'Vignette (bandeau, collection)', prefix, empty = 'Aucune vignette' }: { value: string; onChange: (v: string) => void; name: string; label?: string; prefix?: string; empty?: string }) {
  const viewer = useViewer();
  const [busy, setBusy] = useState<string | null>(null);
  const work = workIndex(name);
  const base = prefix ?? `oeuvre-${work + 1}`;
  const run = async (what: string, fn: () => Promise<string>) => {
    setBusy(what);
    try {
      onChange(await fn());
      setBusy(null);
    } catch (err) {
      setBusy(`Erreur : ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  return (
    <FieldLabel el="div" label={label}>
      <div style={{ display: 'grid', gap: 6 }}>
        {value ? (
          <img src={withBase(value)} alt="" className="bo-thumb" />
        ) : (
          <span className="bo-thumb bo-thumb--empty">
            <Icon.image size={22} />
            {empty}
          </span>
        )}
        <div style={row}>
          <Button
            variant="primary"
            icon={<Icon.camera size={15} />}
            disabled={!viewer?.editor || !!busy}
            title="Rendu de la vue 3D actuelle, sans repères (place d'abord la caméra : aperçu ou vol libre)"
            onClick={() => run('capture', async () => uploadImage(await viewer!.editor!.captureThumbnail(), `${base}-${stamp()}.webp`))}
          >
            Capturer la vue 3D
          </Button>
          <ImportButton label="Importer" onFile={(f) => run('import', () => uploadImage(f, `${base}-${stamp()}.${extOf(f)}`))} />
          {value && <Button variant="ghost" icon={<Icon.trash size={15} />} title="Retirer la vignette" onClick={() => onChange('')} />}
        </div>
        {busy && <span style={muted}>{busy === 'capture' || busy === 'import' ? 'Enregistrement…' : busy}</span>}
      </div>
    </FieldLabel>
  );
}

/** Champ image (capture de la vue 3D ou import), enregistrée dans les médias du projet. */
export function imageField(label: string, prefix: string, empty = 'Aucune image'): CustomField<string> {
  return {
    type: 'custom',
    label,
    render: (p) => <ThumbnailUI value={p.value ?? ''} onChange={p.onChange} name={p.name} label={label} prefix={prefix} empty={empty} />,
  };
}

export const thumbnailField: CustomField<string> = {
  type: 'custom',
  label: 'Vignette',
  render: (p) => <ThumbnailUI value={p.value ?? ''} onChange={p.onChange} name={p.name} />,
};

// ---- Points d'intérêt -----------------------------------------------------------

const newHotspotId = () => `h-${Math.random().toString(36).slice(2, 8)}`;

function HotspotsUI({ value, onChange, name }: { value: TourHotspot[]; onChange: (v: TourHotspot[]) => void; name: string }) {
  const viewer = useViewer();
  const ed = viewer?.editor;
  const list = value ?? [];
  const work = workIndex(name);
  const [drag, setDrag] = useState<number | null>(null);
  const [picking, setPicking] = useState<number | 'new' | null>(null);
  /** Points « zone » dépliés (fiche longue). */
  const [open, setOpen] = useState<Set<string>>(new Set());
  const latest = useRef(list);
  latest.current = list;
  const set = (j: number, patch: Partial<TourHotspot>) => onChange(latest.current.map((h, k) => (k === j ? { ...h, ...patch } : h)));
  const pick = async (j: number | 'new') => {
    if (!ed) return;
    setPicking(j);
    const p = await ed.pick();
    setPicking(null);
    if (!p) return;
    if (j === 'new') onChange([...latest.current, { id: newHotspotId(), position: p, text: '' }]);
    else set(j, { position: p });
  };

  return (
    <FieldLabel el="div" label="Points d'intérêt (cycle automatique ou clic)">
      <div style={{ display: 'grid', gap: 8 }}>
        {list.map((h, j) => (
          <div
            key={h.id}
            data-flash-key={`spot:${work}:${j}`}
            draggable
            onDragStart={(e) => {
              // Pas de glisser depuis un champ (sélection du texte).
              if ((e.target as HTMLElement).closest('textarea, input, [contenteditable]')) return e.preventDefault();
              setDrag(j);
              e.dataTransfer.effectAllowed = 'move';
            }}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              if (drag !== null && drag !== j) onChange(moved(list, drag, j));
              setDrag(null);
            }}
            onDragEnd={() => setDrag(null)}
            className={`bo-item${drag === j ? ' is-drag' : ''}`}
          >
            <div className="bo-item__head">
              <span className="bo-item__handle" title="Glisser pour réordonner">
                <span className="bo-num">{j + 1}</span>
                {h.kind === 'zone' ? h.card?.title || 'Point « zone »' : "Point d'intérêt"}
              </span>
              <span style={row}>
                <Button
                  on={picking === j}
                  icon={<Icon.target size={15} />}
                  disabled={!ed}
                  title={picking === j ? 'Cliquez sur le scan… (Échap : annuler)' : 'Repointer sur le scan'}
                  onClick={() => pick(j)}
                />
                <GizmoButton markerKey={`hot:${work}:${j}`} label="" onMove={(v: Vec3) => set(j, { position: v })} />
                <Button variant="ghost" icon={<Icon.trash size={15} />} title="Supprimer ce point" onClick={() => onChange(list.filter((_, k) => k !== j))} />
              </span>
            </div>
            <div style={row}>
              <span className="bo-seg" role="radiogroup" aria-label="Type de point">
                {(
                  [
                    ['text', 'Texte'],
                    ['zone', 'Zone'],
                  ] as const
                ).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    role="radio"
                    aria-checked={(h.kind ?? 'text') === k}
                    className={(h.kind ?? 'text') === k ? 'is-on' : ''}
                    onClick={() => {
                      set(j, { kind: k === 'text' ? undefined : 'zone', ...(k === 'zone' && !h.card ? { card: { title: '' } } : {}) });
                      if (k === 'zone') setOpen((o) => new Set(o).add(h.id));
                    }}
                  >
                    {label}
                  </button>
                ))}
              </span>
              <label style={{ ...row, ...muted }} title="Vide : durée générale (Interface › Visite guidée)">
                Durée
                <input
                  className="bo-input"
                  type="number"
                  min={1}
                  max={120}
                  step={0.5}
                  style={{ width: 64 }}
                  placeholder="auto"
                  value={h.durationMs ? h.durationMs / 1000 : ''}
                  onChange={(e) => {
                    const v = e.currentTarget.valueAsNumber;
                    set(j, { durationMs: Number.isFinite(v) && v > 0 ? Math.round(Math.max(1, Math.min(120, v)) * 1000) : undefined });
                  }}
                />
                s
              </label>
            </div>
            <MarkerField value={h.marker} onChange={(marker) => set(j, { marker })} />
            <textarea
              className="bo-textarea"
              value={h.text}
              rows={3}
              placeholder={h.kind === 'zone' ? 'Texte affiché près de la zone (bulle noire sur mobile)' : 'Texte affiché à côté du point'}
              onChange={(e) => set(j, { text: e.currentTarget.value })}
            />
            {h.kind === 'zone' && (
              <>
                <Button
                  variant="ghost"
                  icon={open.has(h.id) ? <Icon.chevronUp size={15} /> : <Icon.chevronDown size={15} />}
                  onClick={() =>
                    setOpen((o) => {
                      const n = new Set(o);
                      if (!n.delete(h.id)) n.add(h.id);
                      return n;
                    })
                  }
                >
                  {open.has(h.id) ? 'Replier la zone, la bulle et le volet' : 'Zone, miniature, bulle et volet'}
                </Button>
                {open.has(h.id) && (
                  <ZoneFields
                    h={h}
                    work={work}
                    index={j}
                    latest={() => latest.current.find((x) => x.id === h.id)}
                    patch={(p) => {
                      const k = latest.current.findIndex((x) => x.id === h.id);
                      if (k >= 0) set(k, p);
                    }}
                  />
                )}
              </>
            )}
          </div>
        ))}
        <Button
          variant={picking === 'new' ? 'primary' : 'dashed'}
          icon={picking === 'new' ? <Icon.target size={15} /> : <Icon.plus size={15} />}
          disabled={!ed}
          title="Cliquer ensuite sur le scan, à l'endroit du point"
          onClick={() => pick('new')}
        >
          {picking === 'new' ? 'Cliquez sur le scan… (Échap : annuler)' : 'Ajouter un point (pointer sur le scan)'}
        </Button>
      </div>
    </FieldLabel>
  );
}

export const hotspotsField: CustomField<TourHotspot[]> = {
  type: 'custom',
  label: "Points d'intérêt",
  render: (p) => <HotspotsUI value={p.value} onChange={p.onChange} name={p.name} />,
};

// ---- Contenu « En savoir plus » --------------------------------------------------

function BlocksUI({ value, onChange, name }: { value: ContentBlock[]; onChange: (v: ContentBlock[]) => void; name: string }) {
  const work = workIndex(name);
  const [drag, setDrag] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Liste tenue ici : Puck ne renvoie pas la nouvelle valeur tout de suite, et chaque
  // modification repartait de l'ancienne (ajouter un texte effaçait l'image ajoutée juste
  // avant ; taper dans un texte effaçait les blocs).
  const [blocks, setBlocks] = useState<ContentBlock[]>(value ?? []);
  const latest = useRef(blocks);
  const sent = useRef(JSON.stringify(value ?? []));
  // Valeur changée ailleurs (annuler, autre œuvre) : elle remplace la liste.
  useLayoutEffect(() => {
    const v = JSON.stringify(value ?? []);
    if (v === sent.current) return;
    sent.current = v;
    latest.current = value ?? [];
    setBlocks(value ?? []);
  }, [value]);
  const commit = (next: ContentBlock[]) => {
    latest.current = next;
    sent.current = JSON.stringify(next);
    setBlocks(next);
    onChange(next);
  };
  const set = (j: number, b: ContentBlock) => commit(latest.current.map((x, k) => (k === j ? b : x)));

  return (
    <FieldLabel el="div" label="Contenu « En savoir plus » (blocs)">
      <div style={{ display: 'grid', gap: 6 }}>
        {blocks.map((b, j) => (
          <div
            key={j}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              if (drag !== null && drag !== j) commit(moved(latest.current, drag, j));
              setDrag(null);
            }}
            className={`bo-item${drag === j ? ' is-drag' : ''}`}
          >
            <div className="bo-item__head">
              <span
                className="bo-item__handle"
                draggable
                onDragStart={(e) => {
                  setDrag(j);
                  e.dataTransfer.effectAllowed = 'move';
                }}
                onDragEnd={() => setDrag(null)}
                title="Glisser pour réordonner"
              >
                <span className="bo-num">{b.type === 'text' ? <Icon.text size={12} /> : <Icon.image size={12} />}</span>
                {b.type === 'text' ? 'Texte' : 'Image'}
              </span>
              <Button variant="ghost" icon={<Icon.trash size={15} />} title="Supprimer ce bloc" onClick={() => commit(latest.current.filter((_, k) => k !== j))} />
            </div>
            {b.type === 'text' ? (
              <RichText value={b.html} onChange={(html) => set(j, { type: 'text', html })} placeholder="Texte du bloc…" />
            ) : (
              <>
                {b.src ? (
                  <img src={withBase(b.src)} alt={b.alt} className="bo-thumb" style={{ aspectRatio: 'auto' }} />
                ) : (
                  <span style={muted}>Aucune image.</span>
                )}
                <div style={row}>
                  <ImportButton
                    label={b.src ? 'Remplacer' : 'Importer une image'}
                    onFile={async (f) => {
                      setError(null);
                      try {
                        const src = await uploadImage(f, `oeuvre-${work + 1}-contenu-${stamp()}.${extOf(f)}`);
                        // Bloc relu après l'envoi : il a pu changer pendant ce temps (texte).
                        const cur = latest.current[j];
                        if (cur?.type === 'image') set(j, { ...cur, src });
                      } catch (err) {
                        setError(err instanceof Error ? err.message : String(err));
                      }
                    }}
                  />
                </div>
                <input
                  type="text"
                  value={b.alt}
                  placeholder="Description de l'image (accessibilité)"
                  onChange={(e) => set(j, { ...b, alt: e.currentTarget.value })}
                  className="bo-input"
                />
              </>
            )}
          </div>
        ))}
        {error && <span style={{ ...muted, color: '#b42318' }}>{error}</span>}
        <div style={row}>
          <Button variant="dashed" icon={<Icon.text size={15} />} onClick={() => commit([...latest.current, { type: 'text', html: '' }])}>
            Ajouter un texte
          </Button>
          <Button variant="dashed" icon={<Icon.image size={15} />} onClick={() => commit([...latest.current, { type: 'image', src: '', alt: '' }])}>
            Ajouter une image
          </Button>
        </div>
      </div>
    </FieldLabel>
  );
}

export const blocksField: CustomField<ContentBlock[]> = {
  type: 'custom',
  label: 'Contenu',
  render: (p) => <BlocksUI value={p.value} onChange={p.onChange} name={p.name} />,
};

// ---- Identifiant externe (synchronisation) ------------------------------------------

/** Identifiant de l'œuvre dans la source externe : affiché, jamais modifié ici. */
export const externalIdField: CustomField<string | undefined> = {
  type: 'custom',
  label: 'Identifiant externe',
  render: ({ value }) => (
    <FieldLabel el="div" label="Identifiant externe (synchronisation)">
      <div style={{ display: 'grid', gap: 4 }}>
        <code className="bo-code">{value || 'aucun'}</code>
        <span style={muted}>
          {value
            ? 'Relie l’œuvre à sa ligne dans la source (CSV, tableur). Titre, auteur, vignette et contenu peuvent être remplacés par la synchronisation ; la caméra et les points d’intérêt jamais.'
            : 'Attribué par l’export de la synchronisation. Sans lui, l’œuvre n’est pas synchronisée.'}
        </span>
      </div>
    </FieldLabel>
  ),
};

/** Résumé d'une œuvre dans la liste : vignette, titre, auteur, nombre de points. */
export function WorkSummary({ title, author, thumbnail, points, index }: { title: string; author: string; thumbnail: string; points: number; index: number }) {
  return (
    <span className="bo-worksum">
      {thumbnail ? <img src={withBase(thumbnail)} alt="" /> : <span className="bo-worksum__empty"><Icon.image size={16} /></span>}
      <span className="bo-worksum__text">
        <b>{title || `Œuvre ${index + 1}`}</b>
        <small>
          {author || 'Auteur ?'} · {points} point{points > 1 ? 's' : ''}
        </small>
      </span>
      <span className="bo-num">{index + 1}</span>
    </span>
  );
}
