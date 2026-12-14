import { useEffect, useRef, useState } from 'react';
import type { NavZone, VectorLayer, VectorShape, VectorsDef } from '../viewer/config/scene-model';
import { useViewer } from './bridge';
import { Icon } from './icons';
import { Button } from './tourFields';

/**
 * CALQUES VECTORIELS (administration complète, locale) : des formes dessinées avec l'outil de
 * tracé habituel (contours, trous, arêtes), rangées dans des calques nommés et colorés. Clic sur
 * un point d'une forme : toute la forme est choisie, et peut changer de calque. Chaque point de
 * vue de la carte choisit ses calques (Interface › Carte).
 */
const PALETTE = ['#4dabf7', '#ff922b', '#51cf66', '#f06595', '#fcc419', '#845ef7', '#20c997', '#ff6b6b'];

const freeId = (taken: Iterable<string>, prefix: string) => {
  const t = new Set(taken);
  let n = 1;
  while (t.has(`${prefix}-${n}`)) n++;
  return `${prefix}-${n}`;
};

export function VectorLayers({ vectors, onChange }: { vectors: VectorsDef | undefined; onChange: (v: VectorsDef | undefined) => void }) {
  const viewer = useViewer();
  const nav = viewer?.editor?.nav ?? null;
  const [open, setOpen] = useState(false);
  const [drawing, setDrawing] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const layers = vectors?.layers ?? [];
  const shapes = vectors?.shapes ?? [];
  const [active, setActiveLayer] = useState<string | null>(layers[0]?.id ?? null);
  const current = layers.find((l) => l.id === active) ?? layers[0] ?? null;

  const save = (ls: VectorLayer[], ss: VectorShape[]) => onChange(ls.length || ss.length ? { layers: ls, shapes: ss } : undefined);
  const ref = useRef({ layers, shapes, current });
  ref.current = { layers, shapes, current };

  // Carte : essai immédiat (sans enregistrer).
  useEffect(() => {
    viewer?.setVectors(vectors);
  }, [viewer, vectors]);

  // Outil de tracé : les formes, dans la couleur de leur calque ; retouches → formes du calque.
  useEffect(() => {
    if (!nav || !open) return;
    nav.setActive(true, (def) => {
      const { layers: ls, shapes: ss, current: cur } = ref.current;
      const layerOf = new Map(ss.map((s) => [s.id, s.layer]));
      // Formes nées d'une retouche (forme coupée, opération) : calque de la forme d'origine
      // (son identifiant en préfixe), sinon le calque actif.
      const origin = (id: string) => ss.find((s) => id.startsWith(`${s.id}-`))?.layer ?? cur?.id ?? ls[0]?.id;
      const next = (def?.zones ?? []).map((z) => ({ ...z, layer: layerOf.get(z.id) ?? origin(z.id) })).filter((s): s is VectorShape => !!s.layer);
      save(ls, next);
    });
    nav.setEdgeTool(true);
    nav.setPickHandler((id) => setPicked(id));
    nav.setRectHandler((ring) => addShape(ring));
    return () => {
      nav.setRectHandler(null);
      nav.setEdgeTool(false);
      nav.setActive(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nav, open]);
  useEffect(() => {
    if (!nav || !open) return;
    nav.setZones(shapes.length ? { zones: shapes.map(({ layer: _l, ...z }) => z as NavZone) } : undefined);
    const colors: Record<string, string> = {};
    for (const s of shapes) colors[s.id] = layers.find((l) => l.id === s.layer)?.color ?? '#888888';
    nav.setColors(colors);
  }, [nav, open, vectors]); // eslint-disable-line react-hooks/exhaustive-deps

  function addLayer() {
    const id = freeId(layers.map((l) => l.id), 'calque');
    const color = PALETTE[layers.length % PALETTE.length];
    save([...layers, { id, name: `Calque ${layers.length + 1}`, color }], shapes);
    setActiveLayer(id);
  }
  function addShape(points: NavZone['outline']) {
    const { layers: ls, shapes: ss, current: cur } = ref.current;
    if (!cur) return;
    const id = freeId(ss.map((s) => s.id), 'forme');
    save(ls, [...ss, { id, name: `Forme ${ss.length + 1}`, layer: cur.id, outline: points }]);
  }
  async function draw() {
    if (!nav || !current) return;
    setDrawing(true);
    const points = await nav.draw();
    setDrawing(false);
    if (points) addShape(points);
  }
  const patchLayer = (id: string, p: Partial<VectorLayer>) => save(layers.map((l) => (l.id === id ? ({ ...l, ...p } as VectorLayer) : l)), shapes);
  const removeLayer = (l: VectorLayer) => {
    const n = shapes.filter((s) => s.layer === l.id).length;
    if (n && !confirm(`Supprimer le calque « ${l.name} » et ses ${n} forme${n > 1 ? 's' : ''} ?`)) return;
    save(
      layers.filter((x) => x.id !== l.id),
      shapes.filter((s) => s.layer !== l.id),
    );
  };
  const pickedShape = shapes.find((s) => s.id === picked) ?? null;

  if (!viewer?.editor) return <p className="bo-field__hint">Aperçu non chargé.</p>;
  return (
    <div className="bo-import__form">
      <small className="bo-scn__hint">
        Formes de mesure et d’emprise, rangées par calque. Chaque point de vue de la carte choisit les calques qu’il montre (Interface › Carte › Points de vue). Le
        tracé et les retouches sont ceux des zones de marche (rectangle projeté, arêtes, sélection, opérations, Ctrl+Z).
      </small>
      {layers.length > 0 && (
        <ul className="bo-tiler__outs">
          {layers.map((l) => {
            const n = shapes.filter((s) => s.layer === l.id).length;
            return (
              <li key={l.id} className={l.id === current?.id ? 'is-current' : ''}>
                <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <input type="radio" name="calque-actif" title="Calque actif : les nouvelles formes y sont rangées" checked={l.id === current?.id} onChange={() => setActiveLayer(l.id)} />
                  <input type="color" value={l.color} title="Couleur du calque" onChange={(e) => patchLayer(l.id, { color: e.currentTarget.value })} style={{ width: 28, height: 24, padding: 0, border: 0 }} />
                  <input className="bo-input" value={l.name} onFocus={() => setActiveLayer(l.id)} onChange={(e) => patchLayer(l.id, { name: e.currentTarget.value })} />
                  <small>
                    {n} forme{n > 1 ? 's' : ''}
                  </small>
                </span>
                <span className="bo-tiler__acts">
                  <Button
                    variant="ghost"
                    icon={l.hidden ? <Icon.eyeOff size={15} /> : <Icon.eye size={15} />}
                    title={l.hidden ? 'Masqué partout : cliquer pour l’afficher' : 'Affiché (dans les vues qui le demandent) : cliquer pour le masquer partout'}
                    onClick={() => patchLayer(l.id, { hidden: l.hidden ? undefined : true })}
                  />
                  <Button variant="ghost" icon={<Icon.trash size={15} />} title="Supprimer le calque" onClick={() => removeLayer(l)} />
                </span>
                <span style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', flexBasis: '100%', fontSize: 12 }}>
                  <small>Sur la carte :</small>
                  <label className="bo-check">
                    <input type="checkbox" checked={!!l.area} onChange={(e) => patchLayer(l.id, { area: e.currentTarget.checked ? true : undefined })} /> Surface (m²)
                  </label>
                  <label className="bo-check">
                    <input type="checkbox" checked={!!l.lengths} onChange={(e) => patchLayer(l.id, { lengths: e.currentTarget.checked ? true : undefined })} /> Longueurs des côtés et arêtes
                  </label>
                  {(l.area || l.lengths) && (
                    <label className="bo-mini" title="Zoom de la carte (comme « zoom ×1,8 » des points de vue) à partir duquel les mesures apparaissent">
                      dès le zoom ×
                      <input
                        type="number"
                        className="bo-input"
                        style={{ width: 64 }}
                        min={1}
                        max={60}
                        step={0.5}
                        value={l.labelZoom ?? 1}
                        onChange={(e) => {
                          const z = Math.min(Math.max(Number(e.currentTarget.value) || 1, 1), 60);
                          patchLayer(l.id, { labelZoom: z > 1 ? z : undefined });
                        }}
                      />
                    </label>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {open && pickedShape && (
        <div className="bo-scn__bar" style={{ alignItems: 'center' }}>
          <small>
            Forme choisie : <b>{pickedShape.name || pickedShape.id}</b> · calque
          </small>
          <select
            className="bo-input"
            value={pickedShape.layer}
            onChange={(e) => {
              const layer = e.currentTarget.value;
              save(layers, shapes.map((s) => (s.id === pickedShape.id ? { ...s, layer } : s)));
            }}
          >
            {layers.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
        </div>
      )}
      {drawing && <p className="bo-warn">Nouvelle forme ({current?.name}) : cliquez les points dans la vue 3D, puis Entrée ou clic sur le premier point pour fermer.</p>}
      <div className="bo-scn__bar">
        <Button variant="ghost" icon={<Icon.plus size={15} />} disabled={drawing} onClick={addLayer}>
          Nouveau calque
        </Button>
        {open ? (
          <>
            {drawing ? (
              <Button variant="ghost" icon={<Icon.close size={15} />} onClick={() => nav?.cancel()}>
                Annuler
              </Button>
            ) : (
              <Button variant="primary" icon={<Icon.plus size={15} />} disabled={!current} title={current ? `Rangée dans « ${current.name} »` : 'Créez d’abord un calque'} onClick={draw}>
                Nouvelle forme
              </Button>
            )}
            <Button variant="ghost" disabled={drawing} onClick={() => setOpen(false)}>
              Fermer
            </Button>
          </>
        ) : (
          <Button variant="dashed" icon={<Icon.route size={15} />} disabled={!layers.length} onClick={() => setOpen(true)}>
            Afficher et dessiner
          </Button>
        )}
      </div>
    </div>
  );
}
