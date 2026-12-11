import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { TourHotspot, TourHotspotCard, TourZoneShape, TourZoneTrace, Vec3 } from '../viewer/config/types';
import { withBase } from '../viewer/url';
import { uploadImage } from './backend';
import { bridge, useGizmoKey, useViewer } from './bridge';
import { Icon } from './icons';
import { ZONE_MAX_SHAPES } from '../viewer/scene/zoneShade';
import { RichText } from './richText';
import { Button } from './tourFields';
import { ImportButton } from './workFields';

/**
 * Fiche d'un point d'intérêt « zone » : formes et tracés qui éclairent une partie de la
 * scène, miniature du point, bulle (2e clic) et volet (vidéo, texte).
 */

const row: CSSProperties = { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' };
const muted: CSSProperties = { fontSize: 12, color: 'var(--bo-muted)' };
const SHAPE_LABEL: Record<TourZoneShape['shape'], string> = { box: 'Boîte', sphere: 'Sphère', cylinder: 'Cylindre' };
const shapeIcon = (s: TourZoneShape['shape']) => (s === 'sphere' ? <Icon.globe size={14} /> : s === 'cylinder' ? <Icon.cylinder size={14} /> : <Icon.box size={14} />);
const extOf = (f: File) => (/\.(webp|jpe?g|png|avif)$/i.exec(f.name)?.[1] ?? 'jpg').toLowerCase();

function Sub({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div style={{ display: 'grid', gap: 6 }}>
      <span className="bo-field__label">{label}</span>
      {children}
    </div>
  );
}

function Text({ label, value, placeholder, onChange }: { label: string; value: string; placeholder?: string; onChange: (v: string) => void }) {
  return (
    <label style={{ display: 'grid', gap: 3 }}>
      <span style={muted}>{label}</span>
      <input className="bo-input" value={value} placeholder={placeholder} maxLength={200} onChange={(e) => onChange(e.currentTarget.value)} />
    </label>
  );
}

/** Image importée (miniature, image de la bulle) : aperçu, remplacer, retirer. */
function ImageField({ value, name, onChange, hint }: { value: string; name: string; onChange: (v: string) => void; hint: string }) {
  const [error, setError] = useState<string | null>(null);
  return (
    <div style={{ display: 'grid', gap: 6 }}>
      {value ? <img src={withBase(value)} alt="" className="bo-thumb" /> : <span style={muted}>{hint}</span>}
      <div style={row}>
        <ImportButton
          label={value ? 'Remplacer' : 'Importer une image'}
          onFile={async (f) => {
            setError(null);
            try {
              onChange(await uploadImage(f, `${name}-${Date.now().toString(36)}.${extOf(f)}`));
            } catch (err) {
              setError(err instanceof Error ? err.message : String(err));
            }
          }}
        />
        {value && (
          <Button variant="ghost" icon={<Icon.trash size={15} />} title="Retirer l'image" onClick={() => onChange('')}>
            Retirer
          </Button>
        )}
      </div>
      {error && <span style={{ ...muted, color: '#b42318' }}>{error}</span>}
    </div>
  );
}

/** Surface au sol d'une forme (largeur × profondeur ; ellipse pour la sphère et le cylindre), en m². */
const footprint = (f: TourZoneShape) => (f.shape === 'box' ? f.scale[0] * f.scale[2] : (Math.PI / 4) * f.scale[0] * f.scale[2]);

const IMAGE_RE = /\.(webp|jpe?g|png|avif)$/i;
/**
 * Diaporama de la bulle : images importées une à une ou depuis un dossier (triées par nom),
 * durée de chaque image.
 */
function SlideshowField({ images, slideMs, name, onChange }: { images: string[]; slideMs?: number; name: string; onChange: (p: { images?: string[]; slideMs?: number }) => void }) {
  const files = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const cur = useRef(images);
  cur.current = images;
  async function add(list: FileList | null) {
    const picked = [...(list ?? [])].filter((f) => IMAGE_RE.test(f.name)).sort((a, b) => a.name.localeCompare(b.name, 'fr', { numeric: true }));
    if (!picked.length) return setError('Aucune image (webp, jpg, png, avif) dans la sélection.');
    setError(null);
    const out: string[] = [];
    try {
      for (const [i, f] of picked.entries()) {
        setBusy(`Envoi ${i + 1} / ${picked.length}…`);
        out.push(await uploadImage(f, `${name}-${Date.now().toString(36)}-${i + 1}.${extOf(f)}`));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
      if (out.length) onChange({ images: [...cur.current, ...out].slice(0, 60) });
    }
  }
  const move = (from: number, to: number) => {
    const next = [...images];
    const [x] = next.splice(from, 1);
    next.splice(to, 0, x);
    onChange({ images: next });
  };
  return (
    <div style={{ display: 'grid', gap: 6 }}>
      <span style={muted}>Diaporama (remplace l’image ; 2 images au moins)</span>
      {!!images.length && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 4 }}>
          {images.map((src, k) => (
            <div key={`${src}-${k}`} style={{ position: 'relative' }}>
              <img src={withBase(src)} alt="" style={{ width: '100%', aspectRatio: '16 / 10', objectFit: 'cover', borderRadius: 4, display: 'block' }} />
              <span style={{ position: 'absolute', inset: 'auto 2px 2px auto', display: 'flex', gap: 2 }}>
                {k > 0 && (
                  <button type="button" className="bo-btn" style={{ padding: '0 4px', minHeight: 0, height: 18 }} title="Plus tôt" onClick={() => move(k, k - 1)}>
                    ‹
                  </button>
                )}
                <button type="button" className="bo-btn" style={{ padding: '0 4px', minHeight: 0, height: 18 }} title="Retirer" onClick={() => onChange({ images: images.filter((_, j) => j !== k) })}>
                  ×
                </button>
              </span>
            </div>
          ))}
        </div>
      )}
      <div style={row}>
        <Button icon={<Icon.image size={15} />} disabled={!!busy} onClick={() => files.current?.click()}>
          Ajouter des images
        </Button>
        <Button icon={<Icon.upload size={15} />} disabled={!!busy} onClick={() => folder.current?.click()}>
          Un dossier
        </Button>
        {!!images.length && (
          <Button variant="ghost" icon={<Icon.trash size={15} />} onClick={() => onChange({ images: undefined })}>
            Tout retirer
          </Button>
        )}
      </div>
      <input ref={files} type="file" accept="image/webp,image/jpeg,image/png,image/avif" multiple hidden onChange={(e) => (add(e.currentTarget.files), (e.currentTarget.value = ''))} />
      <input
        ref={folder}
        type="file"
        multiple
        hidden
        // Choix d'un dossier (Chrome, Edge, Firefox, Safari).
        {...({ webkitdirectory: '' } as Record<string, string>)}
        onChange={(e) => (add(e.currentTarget.files), (e.currentTarget.value = ''))}
      />
      <label style={{ ...row, ...muted }}>
        Durée de chaque image
        <input
          className="bo-input"
          type="number"
          min={0.5}
          max={20}
          step={0.5}
          style={{ width: 64 }}
          value={(slideMs ?? 2000) / 1000}
          onChange={(e) => {
            const v = e.currentTarget.valueAsNumber;
            if (Number.isFinite(v)) onChange({ slideMs: Math.round(Math.max(0.5, Math.min(20, v)) * 1000) === 2000 ? undefined : Math.round(Math.max(0.5, Math.min(20, v)) * 1000) });
          }}
        />
        s
      </label>
      {busy && <span style={muted}>{busy}</span>}
      {error && <span style={{ ...muted, color: '#b42318' }}>{error}</span>}
    </div>
  );
}

/** Bouton gizmo d'une forme : déplacer, tourner ou redimensionner dans la vue 3D. */
function ShapeGizmo({ markerKey, mode, onChange }: { markerKey: string; mode: 'translate' | 'rotate' | 'scale'; onChange: (t: { position: Vec3; rotation: Vec3; scale: Vec3 }) => void }) {
  const viewer = useViewer();
  const id = `${markerKey}|${mode}`;
  const active = useGizmoKey() === id;
  const cb = useRef(onChange);
  cb.current = onChange;
  const icon = mode === 'translate' ? <Icon.move size={15} /> : mode === 'rotate' ? <Icon.rotate size={15} /> : <Icon.frame size={15} />;
  const title = mode === 'translate' ? 'Déplacer dans la vue 3D' : mode === 'rotate' ? 'Tourner dans la vue 3D' : 'Redimensionner dans la vue 3D';
  return (
    <Button
      on={active}
      icon={icon}
      title={title}
      disabled={!viewer?.editor}
      onClick={() => {
        const ed = viewer?.editor;
        if (!ed) return;
        if (active) {
          ed.detachGizmo();
          bridge.setGizmoKey(null);
          return;
        }
        const o = ed.marker(markerKey);
        if (!o) return;
        ed.attachObject(markerKey, o, mode, (t) => cb.current(t));
        bridge.setGizmoKey(id);
      }}
    />
  );
}

export function ZoneFields({ h, work, index, latest, patch }: { h: TourHotspot; work: number; index: number; latest: () => TourHotspot | undefined; patch: (p: Partial<TourHotspot>) => void }) {
  const viewer = useViewer();
  const ed = viewer?.editor;
  const nav = ed?.nav;
  const [drawing, setDrawing] = useState<string | null>(null);
  /** Forme dont les poignées d'extrusion sont affichées (une à la fois). */
  const [handlesOf, setHandlesOf] = useState<string | null>(null);
  const shapeIds = (h.shapes ?? []).map((f) => f.id).join(',');
  const patchRef = useRef<(id: string, p: Partial<TourZoneShape>) => void>(() => {});
  // Poignées : une par face ; glisser une face l'étire, la face opposée reste en place.
  // Reposées sur le repère recréé quand la liste des formes change.
  useEffect(() => {
    if (!ed || !handlesOf) return;
    const o = ed.marker(`zs:${work}:${index}:${handlesOf}`);
    if (!o) return;
    ed.editHandles(o, (t) => patchRef.current(handlesOf, { position: t.position, scale: t.scale.map((v) => Math.max(0.05, Math.abs(v))) as Vec3 }));
    return () => ed.editHandles(null);
  }, [ed, handlesOf, work, index, shapeIds]);
  const shapes = h.shapes ?? [];
  const traces = h.traces ?? [];
  const card: TourHotspotCard = h.card ?? { title: '' };
  const setCard = (p: Partial<TourHotspotCard>) => {
    const cur = latest()?.card ?? { title: '' };
    const next = { ...cur, ...p } as Record<string, unknown>;
    for (const k of Object.keys(next)) if (k !== 'title' && !next[k]) delete next[k];
    patch({ card: next as unknown as TourHotspotCard });
  };
  const nextId = (prefix: string, taken: string[]) => {
    let n = taken.length + 1;
    while (taken.includes(`${prefix}-${n}`)) n++;
    return `${prefix}-${n}`;
  };
  const allIds = () => [...(latest()?.shapes ?? []).map((f) => f.id), ...(latest()?.traces ?? []).map((t) => t.id)];
  const setShapes = (list: TourZoneShape[]) => patch({ shapes: list.length ? list : undefined });
  const setTraces = (list: TourZoneTrace[]) => patch({ traces: list.length ? list : undefined });
  const patchShape = (id: string, p: Partial<TourZoneShape>) => setShapes((latest()?.shapes ?? []).map((f) => (f.id === id ? { ...f, ...p } : f)));
  patchRef.current = patchShape;
  const patchTrace = (id: string, p: Partial<TourZoneTrace>) => setTraces((latest()?.traces ?? []).map((t) => (t.id === id ? { ...t, ...p } : t)));

  /** Nouvelle forme de 6 m, posée sur le point. */
  const addShape = (shape: TourZoneShape['shape']) => {
    const cur = latest()?.shapes ?? [];
    const id = nextId('forme', allIds());
    const [x, y, z] = h.position;
    setShapes([...cur, { id, shape, position: [x, y + 2, z], rotation: [0, 0, 0], scale: [6, 6, 6] }]);
  };

  /** Dessin dans la vue (outil des zones) ; `hole` : trou dans ce tracé fermé. */
  async function draw(hole?: string) {
    if (!nav) return;
    setDrawing(hole ?? 'new');
    nav.setZones(undefined);
    nav.setActive(true);
    try {
      if (hole) {
        const pts = await nav.draw();
        const t = (latest()?.traces ?? []).find((x) => x.id === hole);
        if (pts && t) patchTrace(hole, { holes: [...(t.holes ?? []), pts as Vec3[]] });
      } else {
        const r = await nav.drawLine();
        if (r) setTraces([...(latest()?.traces ?? []), { id: nextId('trace', allIds()), points: r.points as Vec3[], closed: r.closed, height: 10 }]);
      }
    } finally {
      nav.setActive(false);
      setDrawing(null);
    }
  }
  const cancelDraw = () => nav?.cancel();

  return (
    <div style={{ display: 'grid', gap: 12, paddingTop: 4 }}>
      <Sub label="Miniature du point (affichée sur le point actif)">
        <ImageField value={h.thumbnail ?? ''} name={`oeuvre-${work + 1}-point-${index + 1}`} hint="Aucune miniature : le point actif est blanc." onChange={(v) => patch({ thumbnail: v || undefined })} />
      </Sub>

      <Sub label="Zone éclairée">
        <small className="bo-field__hint">Ce qui est dans les formes et les tracés garde sa couleur ; le reste s’assombrit (réglages généraux dans Interface › Visite guidée).</small>
        {shapes.map((f) => {
          const key = `zs:${work}:${index}:${f.id}`;
          return (
            <div key={f.id} className="bo-item" style={{ padding: '6px 8px' }}>
              <div className="bo-item__head">
                <span style={row}>
                  {shapeIcon(f.shape)} {SHAPE_LABEL[f.shape]} <span style={muted}>
                    {f.scale.map((v) => Math.round(v * 10) / 10).join(' × ')} m · {footprint(f).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} m² au sol
                  </span>
                </span>
                <span style={row}>
                  <ShapeGizmo markerKey={key} mode="translate" onChange={(t) => patchShape(f.id, { position: t.position })} />
                  <ShapeGizmo markerKey={key} mode="rotate" onChange={(t) => patchShape(f.id, { rotation: t.rotation })} />
                  <Button
                    on={handlesOf === f.id}
                    icon={<Icon.frame size={15} />}
                    disabled={!ed}
                    title="Poignées d’extrusion : glisser une face pour l’étirer"
                    onClick={() => setHandlesOf(handlesOf === f.id ? null : f.id)}
                  />
                  <Button variant="ghost" icon={<Icon.trash size={15} />} title="Supprimer cette forme" onClick={() => setShapes((latest()?.shapes ?? []).filter((x) => x.id !== f.id))} />
                </span>
              </div>
            </div>
          );
        })}
        {traces.map((t) => (
          <div key={t.id} className="bo-item" style={{ padding: '6px 8px', display: 'grid', gap: 6 }}>
            <div className="bo-item__head">
              <span style={row}>
                <Icon.route size={14} /> Tracé {t.closed ? 'fermé' : 'ouvert'}{' '}
                <span style={muted}>
                  {t.points.length} points{t.holes?.length ? `, ${t.holes.length} trou${t.holes.length > 1 ? 's' : ''}` : ''}
                </span>
              </span>
              <span style={row}>
                {t.closed && (
                  <Button on={drawing === t.id} disabled={!nav || (!!drawing && drawing !== t.id)} title="Dessiner un trou dans ce tracé" onClick={() => (drawing === t.id ? cancelDraw() : draw(t.id))}>
                    {drawing === t.id ? 'Annuler' : 'Trou'}
                  </Button>
                )}
                {!!t.holes?.length && <Button variant="ghost" title="Retirer les trous" onClick={() => patchTrace(t.id, { holes: undefined })}>Sans trou</Button>}
                <Button variant="ghost" icon={<Icon.trash size={15} />} title="Supprimer ce tracé" onClick={() => setTraces((latest()?.traces ?? []).filter((x) => x.id !== t.id))} />
              </span>
            </div>
            <label style={{ ...row, ...muted }}>
              Hauteur éclairée
              <input
                className="bo-input"
                type="number"
                min={0}
                max={500}
                step={0.5}
                style={{ width: 80 }}
                value={t.height}
                onChange={(e) => {
                  const v = e.currentTarget.valueAsNumber;
                  if (Number.isFinite(v)) patchTrace(t.id, { height: Math.max(0, Math.min(500, v)) });
                }}
              />
              m au-dessus du tracé
            </label>
          </div>
        ))}
        {!shapes.length && !traces.length && <span style={muted}>Aucune forme ni tracé : rien n’est assombri.</span>}
        <div style={row}>
          {shapes.length < ZONE_MAX_SHAPES && (
            <>
              <Button variant="dashed" icon={<Icon.box size={15} />} onClick={() => addShape('box')}>
                Boîte
              </Button>
              <Button variant="dashed" icon={<Icon.globe size={15} />} onClick={() => addShape('sphere')}>
                Sphère
              </Button>
              <Button variant="dashed" icon={<Icon.cylinder size={15} />} onClick={() => addShape('cylinder')}>
                Cylindre
              </Button>
            </>
          )}
          <Button
            variant={drawing === 'new' ? 'primary' : 'dashed'}
            icon={<Icon.route size={15} />}
            disabled={!nav || (!!drawing && drawing !== 'new')}
            onClick={() => (drawing === 'new' ? cancelDraw() : draw())}
          >
            {drawing === 'new' ? 'Annuler le tracé' : 'Tracé'}
          </Button>
        </div>
        {drawing && (
          <small className="bo-field__hint">
            {drawing === 'new'
              ? 'Cliquez sur la surface point par point. Entrée : ligne ouverte ; clic sur le premier point : forme fermée. Retour arrière : enlever le dernier point, Échap : annuler.'
              : 'Dessinez le trou, puis cliquez sur son premier point pour le fermer (Échap : annuler).'}
          </small>
        )}
      </Sub>

      <Sub label="Bulle (2e clic sur la miniature)">
        <Text label="Titre" value={card.title} placeholder="Appartement 3 pièces" onChange={(title) => setCard({ title })} />
        <Text label="Sous-titre" value={card.subtitle ?? ''} placeholder="2e étage · 68 m²" onChange={(subtitle) => setCard({ subtitle })} />
        <Text label="Texte du bouton" value={card.button ?? ''} placeholder="Découvrir l’intérieur" onChange={(button) => setCard({ button })} />
        <span style={muted}>Image de la bulle (sans image : la miniature)</span>
        <ImageField value={card.image ?? ''} name={`oeuvre-${work + 1}-point-${index + 1}-bulle`} hint="Aucune image dédiée." onChange={(image) => setCard({ image })} />
        <SlideshowField
          images={card.images ?? []}
          slideMs={card.slideMs}
          name={`oeuvre-${work + 1}-point-${index + 1}-diapo`}
          onChange={(p) => setCard(p as Partial<TourHotspotCard>)}
        />
      </Sub>

      <Sub label="Volet (bouton de la bulle)">
        <Text label="Vidéo : lien YouTube, Vimeo ou fichier .mp4" value={card.video ?? ''} placeholder="https://www.youtube.com/watch?v=…" onChange={(video) => setCard({ video: video.trim() })} />
        <span style={muted}>Paragraphe (sans paragraphe : vidéo sur toute la largeur)</span>
        <RichText value={card.html ?? ''} onChange={(html) => setCard({ html: html.replace(/^<p><\/p>$/, '') })} placeholder="Description de l’appartement…" />
      </Sub>
    </div>
  );
}
