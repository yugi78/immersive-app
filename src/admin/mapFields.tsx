import { createUsePuck, FieldLabel, type CustomField } from '@puckeditor/core';
import { useEffect, useState, type CSSProperties } from 'react';
import { DEFAULT_STRATA, type CutPreset, type MapHud, type MapView, type StrataDef, type Vec3 } from '../viewer/config/types';
import { uploadImage } from './backend';
import { useViewer } from './bridge';
import { useStructure } from './structureStore';
import { Icon } from './icons';
import { Button } from './tourFields';

/**
 * Champs Puck de la carte interactive : les 4 vues de face des murs (centre du
 * plan de coupe, direction du regard, cadre) avec cadrage depuis la caméra et aperçu.
 */

const usePuck = createUsePuck();

const row: CSSProperties = { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' };
const small: CSSProperties = { fontSize: 12, color: 'var(--bo-muted)' };

function Num({ label, value, onChange, step = 1, min, max }: { label: string; value: number; onChange: (v: number) => void; step?: number; min?: number; max?: number }) {
  return (
    <label className="bo-mini">
      {label}
      <input
        type="number"
        step={step}
        min={min}
        max={max}
        value={value}
        onChange={(e) => {
          const n = Number(e.currentTarget.value);
          if (Number.isFinite(n)) onChange(n);
        }}
      />
    </label>
  );
}

const KIND_LABEL: Record<MapView['kind'], string> = { plan: 'Plan · regard vers le bas', wall: 'Vue de face', ceiling: 'Plafonds · regard vers le haut' };

/** Retire les clés valant undefined (réglage revenu à sa valeur par défaut). */
const clean = (v: MapView): MapView => Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined)) as unknown as MapView;

/** Réglages propres à une vue : orientation prise sur la carte, rotation, points, coupe, objets. */
/** Point de focus affiché par la carte (null : carte fermée), relu quatre fois par seconde. */
export function useMapFocus() {
  const viewer = useViewer();
  const [state, setState] = useState<{ view: number; focus: Vec3 | null }>({ view: -1, focus: null });
  useEffect(() => {
    if (!viewer) return;
    const t = window.setInterval(() => {
      const view = viewer.map.view;
      const focus = viewer.map.focus;
      setState((s) => (s.view === view && JSON.stringify(s.focus) === JSON.stringify(focus) ? s : { view, focus }));
    }, 250);
    return () => window.clearInterval(t);
  }, [viewer]);
  return state;
}

/**
 * POINT DE FOCUS d'une vue : centre de rotation et de zoom (vues libres), point par lequel
 * passe le plan de coupe. Sa hauteur est celle à laquelle la carte se déplace. Repère dans
 * l'aperçu : rond noir cerclé de blanc, relié au bas de la scène.
 */
export function FocusFields({ v, onPatch, live, readOnly }: { v: MapView; onPatch: (p: Partial<MapView>) => void; live: Vec3 | null; readOnly?: boolean }) {
  const c = v.center;
  const f = (x: number) => x.toLocaleString('fr-FR', { maximumFractionDigits: 2 });
  return (
    <div style={{ display: 'grid', gap: 4, padding: '6px 8px', borderRadius: 8, background: 'var(--bo-soft, rgba(0,0,0,.04))' }}>
      <b style={{ fontSize: 12 }}>Point de focus</b>
      <span style={small}>
        Centre de rotation et de zoom, et point par lequel passe la coupe. Dans l’aperçu : rond noir cerclé de blanc, relié au bas de la scène. Cliquez la carte
        pour l’y déplacer.
      </span>
      <div style={row}>
        <Num label="X (m)" value={c[0]} step={0.5} onChange={(x) => onPatch({ center: [x, c[1], c[2]] })} />
        <Num label="Z (m)" value={c[2]} step={0.5} onChange={(z) => onPatch({ center: [c[0], c[1], z] })} />
        <Num label="Hauteur (m)" value={c[1]} step={0.25} onChange={(y) => onPatch({ center: [c[0], y, c[2]] })} />
      </div>
      {live ? (
        <div style={row}>
          <span style={small}>
            Sur la carte : X {f(live[0])} · Z {f(live[2])} · hauteur {f(live[1])} m
          </span>
          <Button variant="ghost" disabled={readOnly} title="Le point de focus de la vue = celui de la carte affichée (orientation et zoom inchangés)" onClick={() => onPatch({ center: live })}>
            Prendre ce point
          </Button>
        </div>
      ) : (
        <span style={small}>Ouvrez la carte sur cette vue (« Aperçu ») pour voir le point et le déplacer.</span>
      )}
    </div>
  );
}

function ViewOptions({ v, i, set, readOnly }: { v: MapView; i: number; set: (i: number, patch: Partial<MapView>) => void; readOnly?: boolean }) {
  const viewer = useViewer();
  const structure = useStructure().state;
  const objects = structure.objects;
  const hasCut = !!structure.geo?.map?.cut?.length;
  const cutaway = usePuck((st) => st.appState.data.root?.props?.cutaway) as { presets?: CutPreset[] } | undefined;
  const cylinders = (cutaway?.presets ?? []).filter((p) => p.kind === 'cylinder');
  const [msg, setMsg] = useState('');
  /** Vue de la carte telle qu'affichée, si la carte est ouverte. */
  const take = () => {
    const c = viewer?.map.capture();
    if (!c) {
      setMsg('Ouvrez la carte (« Aperçu ») et cadrez la vue, puis recommencez.');
      return null;
    }
    setMsg('');
    return c;
  };
  const shown = (id: string, def: boolean) => v.objects?.[id] ?? def;
  const setObj = (id: string, on: boolean, def: boolean) => {
    const next = { ...(v.objects ?? {}) };
    if (on === def) delete next[id];
    else next[id] = on;
    set(i, { objects: Object.keys(next).length ? next : undefined });
  };
  const check = (label: string, value: boolean, onChange: (on: boolean) => void, disabled = false) => (
    <label className="bo-check" style={{ fontSize: 12 }}>
      <input type="checkbox" disabled={readOnly || disabled} checked={value} onChange={(e) => onChange(e.currentTarget.checked)} /> {label}
    </label>
  );
  return (
    <div style={{ display: 'grid', gap: 4 }}>
      <div style={row}>
        <Button
          variant="primary"
          icon={<Icon.camera size={15} />}
          disabled={!viewer || readOnly}
          title="Point, orientation et zoom = la carte telle qu’elle est affichée"
          onClick={async () => {
            const c = take();
            if (!c) return;
            const patch: Partial<MapView> = { center: c.center, orient: c.orient, zoom: c.zoom, ...(v.kind === 'wall' ? { yaw: c.orient.az } : {}) };
            // Vignette : image de la carte telle qu'affichée (petite), au lieu d'un rendu en direct.
            const pic = viewer?.map.snapshot(480, 400);
            const blob = pic ? await new Promise<Blob | null>((ok) => pic.toBlob(ok, 'image/webp', 0.82)) : null;
            if (blob) {
              try {
                patch.thumb = await uploadImage(blob, `carte-vue-${i + 1}-${Date.now().toString(36)}.webp`);
              } catch (err) {
                setMsg(`Vignette non enregistrée : ${err instanceof Error ? err.message : String(err)}`);
              }
            }
            set(i, patch);
          }}
        >
          Prendre la vue de la carte
        </Button>
        {v.orient && (
          <Button variant="ghost" disabled={readOnly} title="Revenir à l’orientation du type de vue, zoom 1" onClick={() => set(i, { orient: undefined, zoom: undefined })}>
            Orientation d’origine
          </Button>
        )}
        {v.thumb && (
          <Button variant="ghost" disabled={readOnly} title="La vignette est de nouveau rendue en direct" onClick={() => set(i, { thumb: undefined })}>
            Retirer l’image de la vignette
          </Button>
        )}
      </div>
      {msg && <span style={{ ...small, color: 'var(--bo-danger, #c33)' }}>{msg}</span>}
      {v.orient && (
        <span style={small}>
          Orientation {Math.round(v.orient.az)}° · inclinaison {Math.round(v.orient.el)}° · zoom ×{v.zoom ?? 1}
        </span>
      )}
      {v.kind !== 'ceiling' &&
        check(
          'Orientation figée : on ne peut que déplacer et zoomer',
          !v.free,
          (on) => {
            // Figer : l'orientation affichée sur la carte (cette vue) devient celle de la vue.
            const c = on && viewer?.map.view === i ? viewer.map.capture() : null;
            set(i, { free: on ? undefined : true, ...(c ? { orient: c.orient } : {}) });
          },
        )}
      {v.free && check('Sans rotation automatique', v.spin === false, (on) => set(i, { spin: on ? false : undefined }))}
      {check('Points des œuvres', v.dots !== false, (on) => set(i, { dots: on ? undefined : false }))}
      <div className="bo-cutpick">
        <span style={small}>Découpe (formes de Rendu, visées sur le point de focus : tout ce qui est entre la caméra et le point est retiré)</span>
        <div>
          {cylinders.length === 0 && <small style={small}>Aucun cylindre : créez-en un dans Rendu › Découpes.</small>}
          {cylinders.map((p) => {
            const on = v.cuts?.includes(p.id) ?? false;
            return (
              <button
                key={p.id}
                type="button"
                className={`bo-cutchip${on ? ' is-on' : ''}`}
                aria-pressed={on}
                disabled={readOnly}
                title={`Cylindre de ${p.radius} m de rayon, du point de vue jusqu’au point de focus`}
                onClick={() => set(i, { cuts: on ? undefined : [p.id] })}
              >
                <span className="bo-cutdot bo-cutdot--cylinder" aria-hidden="true" />
                {p.name}
              </button>
            );
          })}
        </div>
      </div>
      {v.cut !== false &&
        check('Ancienne coupe au point de la vue (décochez-la une fois la découpe choisie ci-dessus)', true, (on) => set(i, { cut: on ? undefined : false }))}
      {check(
        !hasCut
          ? 'Couches stratigraphiques (dessinez d’abord un tracé de découpe : Éditeur › Géoréférencement)'
          : v.ign
            ? 'Couches stratigraphiques (masquez d’abord la carte IGN)'
            : 'Couches stratigraphiques sous le tracé de découpe (coupe nette du maillage)',
        v.strata === true && !v.ign,
        (on) => set(i, { strata: on ? true : undefined }),
        v.ign === true || (!hasCut && v.strata !== true),
      )}
      <details>
        <summary style={{ ...small, cursor: 'pointer' }}>Calques vectoriels affichés{v.layers?.length ? ` (${v.layers.length})` : ''}</summary>
        <div style={{ display: 'grid', gap: 2, paddingTop: 4 }}>
          {(structure.vectors?.layers ?? []).map((l) => (
            <span key={l.id}>
              {check(
                `${l.name}${l.hidden ? ' (masqué partout)' : ''}`,
                !!v.layers?.includes(l.id),
                (on) => {
                  const next = on ? [...(v.layers ?? []), l.id] : (v.layers ?? []).filter((x) => x !== l.id);
                  set(i, { layers: next.length ? next : undefined });
                },
              )}
            </span>
          ))}
          {!structure.vectors?.layers?.length && <span style={small}>Aucun calque : Scène › Calques vectoriels.</span>}
          {!!structure.vectors?.layers?.length &&
            check('Légende : nom des calques affichés, dans leur couleur, en bas à droite', v.legend === true, (on) => set(i, { legend: on ? true : undefined }))}
        </div>
      </details>
      <details>
        <summary style={{ ...small, cursor: 'pointer' }}>Données du lieu, boussole, coordonnées</summary>
        <div style={{ display: 'grid', gap: 2, paddingTop: 4 }}>
          {v.layout ? (
            <span style={small}>Cette vue a sa propre disposition : masquez ou affichez ces éléments avec l’œil, dans Interface › Carte › Disposition (plan « {v.name || `Vue ${i + 1}`} »).</span>
          ) : (
            <>
              {check('Données du lieu (météo, air) dans cette vue', v.hud !== false, (on) => set(i, { hud: on ? undefined : false }))}
              {check('Boussole dans cette vue', v.compass !== false, (on) => set(i, { compass: on ? undefined : false }))}
              {check('Coordonnées du point de focus dans cette vue', v.coords !== false, (on) => set(i, { coords: on ? undefined : false }))}
              <span style={small}>Elles s’affichent seulement si elles sont activées pour la carte (groupes « Données du lieu » et « Boussole et coordonnées »). Même effet que l’œil dans Interface › Carte › Disposition, plan de cette vue.</span>
            </>
          )}
        </div>
      </details>
      <details>
        <summary style={{ ...small, cursor: 'pointer' }}>Objets affichés dans cette vue</summary>
        <div style={{ display: 'grid', gap: 2, paddingTop: 4 }}>
          {check('Carte IGN', v.ign === true, (on) => set(i, { ign: on ? true : undefined }))}
          {objects.map((o) => {
            const def = !!o.map?.views;
            return (
              <span key={o.id}>
                {check(`${o.name || o.id}${(v.objects?.[o.id] ?? null) !== null ? ' (propre à cette vue)' : ''}`, shown(o.id, def), (on) => setObj(o.id, on, def))}
              </span>
            );
          })}
          <span style={small}>Par défaut : le réglage « Carte » de chaque objet (onglet Scène).</span>
        </div>
      </details>
    </div>
  );
}

function MapViewsUI({ value, onChange, readOnly }: { value: MapView[]; onChange: (v: MapView[]) => void; readOnly?: boolean }) {
  const viewer = useViewer();
  const focus = useMapFocus();
  const views = value ?? [];
  const set = (i: number, patch: Partial<MapView>) => onChange(views.map((v, j) => (j === i ? clean({ ...v, ...patch }) : v)));
  /** Change l'ordre des vues (= ordre des vignettes de la carte). */
  const move = (from: number, to: number) => {
    if (to < 0 || to >= views.length || from === to) return;
    const next = [...views];
    const [v] = next.splice(from, 1);
    next.splice(to, 0, v);
    onChange(next);
  };
  const [drag, setDrag] = useState<number | null>(null);
  const addWall = () => {
    const ref = views.find((v) => v.kind === 'wall') ?? views[0];
    const wall: MapView = {
      name: `Vue ${views.filter((v) => v.kind === 'wall').length + 1}`,
      kind: 'wall',
      center: ref ? ([...ref.center] as Vec3) : [0, 100, 0],
      yaw: 0,
      width: ref?.width ?? 130,
      height: ref?.height ?? 90,
      free: true,
      // Nouvelle vue : pas d'ancienne coupe (les découpes de Rendu la remplacent).
      cut: false,
    };
    // Avant les plafonds (dernière vignette), s'ils existent.
    const at = views.findIndex((v) => v.kind === 'ceiling');
    onChange(at < 0 ? [...views, wall] : [...views.slice(0, at), wall, ...views.slice(at)]);
  };
  return (
    <FieldLabel el="div" label="Points de vue (une vignette chacun)" readOnly={readOnly}>
      <div style={{ display: 'grid', gap: 8 }}>
        <div style={row}>
          <Button variant="primary" icon={<Icon.map size={15} />} disabled={!viewer} onClick={() => viewer?.map.open(0)}>
            Ouvrir la carte
          </Button>
          <Button icon={<Icon.close size={15} />} disabled={!viewer} onClick={() => viewer?.map.close()}>
            Fermer
          </Button>
        </div>
        <p style={{ ...small, margin: 0 }}>
          Chaque vue est un point : le plan de coupe y passe, perpendiculaire au regard, et tout ce qui est devant est coupé. La carte
          glisse d'un point à l'autre. Astuce : en vol libre, placez-vous au bon endroit puis « Depuis la caméra ».
        </p>
        {views.map((v, i) => (
          <div
            key={i}
            className={`bo-item${drag === i ? ' is-drag' : ''}`}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              if (drag !== null) move(drag, i);
              setDrag(null);
            }}
          >
            <div className="bo-item__head">
              <span className="bo-item__handle">
                <span
                  className="bo-grip"
                  draggable={!readOnly}
                  title="Glisser pour changer l'ordre"
                  onDragStart={(e) => {
                    setDrag(i);
                    e.dataTransfer.effectAllowed = 'move';
                  }}
                  onDragEnd={() => setDrag(null)}
                >
                  <Icon.grip size={16} />
                </span>
                <span className="bo-num">{i + 1}</span>
                <input className="bo-input bo-input--title" value={v.name} disabled={readOnly} aria-label="Nom de la vue" onChange={(e) => set(i, { name: e.currentTarget.value })} />
              </span>
              <span style={{ ...row, flexWrap: 'nowrap', gap: 2 }}>
                <Button variant="ghost" icon={<Icon.chevronUp size={15} />} title="Monter (vignette précédente)" disabled={readOnly || i === 0} onClick={() => move(i, i - 1)} />
                <Button variant="ghost" icon={<Icon.chevronDown size={15} />} title="Descendre (vignette suivante)" disabled={readOnly || i === views.length - 1} onClick={() => move(i, i + 1)} />
              {v.kind === 'wall' && views.filter((x) => x.kind === 'wall').length > 1 && (
                <Button variant="ghost" icon={<Icon.trash size={15} />} title="Supprimer cette vue" onClick={() => onChange(views.filter((_, j) => j !== i))} />
              )}
              </span>
            </div>
            <span style={small}>{KIND_LABEL[v.kind]}</span>
            <ViewOptions v={v} i={i} set={set} readOnly={readOnly} />
            <FocusFields v={v} onPatch={(p) => set(i, p)} live={focus.view === i ? focus.focus : null} readOnly={readOnly} />
            {v.kind === 'wall' && (
              <>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <span style={small}>Regard</span>
                  <span className="bo-slider" style={{ flex: 1, display: 'flex' }}>
                    <input
                      type="range"
                      min={-180}
                      max={180}
                      step={0.5}
                      value={v.yaw}
                      aria-label="Direction du regard"
                      disabled={readOnly}
                      onChange={(e) => set(i, { yaw: Number(e.currentTarget.value) })}
                      style={{ ['--bo-fill' as string]: `${((v.yaw + 180) / 360) * 100}%` }}
                    />
                  </span>
                  <Num label="°" value={v.yaw} step={0.5} onChange={(yaw) => set(i, { yaw })} />
                </div>
                <div style={row}>
                  <Num label="Largeur (m)" value={v.width} min={1} onChange={(width) => set(i, { width: Math.max(width, 1) })} />
                  <Num label="Hauteur (m)" value={v.height} min={1} onChange={(height) => set(i, { height: Math.max(height, 1) })} />
                </div>
              </>
            )}
            <div style={row}>
              <Button
                variant="primary"
                icon={<Icon.camera size={15} />}
                disabled={!viewer || readOnly}
                title={v.kind === 'wall' ? 'Point = position de la caméra, regard = sa direction (horizontale)' : 'Point = position de la caméra (sa hauteur = hauteur de coupe)'}
                onClick={() => {
                  const f = viewer!.map.frameFromCamera();
                  set(i, v.kind === 'wall' ? { center: f.center, yaw: f.yaw } : { center: f.center });
                }}
              >
                Depuis la caméra
              </Button>
              <Button icon={<Icon.eye size={15} />} disabled={!viewer} onClick={() => viewer?.map.open(i)}>
                Aperçu
              </Button>
            </div>
          </div>
        ))}
        <Button variant="dashed" icon={<Icon.plus size={15} />} disabled={readOnly} onClick={addWall}>
          Ajouter une vue de face
        </Button>
      </div>
    </FieldLabel>
  );
}

/**
 * Couleurs des couches : une barre de dégradé (0 : surface, à gauche ; 1 : fond, à droite) avec
 * ses repères à glisser, comme une timeline. Clic sur un repère : sa couleur ; double-clic sur la
 * barre : un repère de plus.
 */
function StrataUI({ value, onChange, readOnly }: { value: StrataDef | undefined; onChange: (v: StrataDef | undefined) => void; readOnly?: boolean }) {
  const d = value ?? DEFAULT_STRATA;
  const stops = [...d.stops].sort((a, b) => a.at - b.at);
  const [sel, setSel] = useState(0);
  const cur = stops[Math.min(sel, stops.length - 1)];
  const put = (next: Partial<StrataDef>) => onChange({ ...d, ...next });
  const setStops = (s: StrataDef['stops']) => put({ stops: s.map((x) => ({ at: Math.round(x.at * 1000) / 1000, color: x.color })) });
  const grad = d.hard
    ? stops.map((s, k) => `${s.color} ${s.at * 100}% ${(stops[k + 1]?.at ?? 1) * 100}%`).join(', ')
    : stops.map((s) => `${s.color} ${s.at * 100}%`).join(', ');
  const bar = (e: { currentTarget: Element; clientX: number }) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return Math.min(Math.max((e.clientX - r.left) / r.width, 0), 1);
  };
  return (
    <FieldLabel el="div" label="Couches stratigraphiques" readOnly={readOnly}>
      <div style={{ display: 'grid', gap: 8 }}>
        <p style={{ ...small, margin: 0 }}>
          Pour les points de vue qui les affichent (case « Couches stratigraphiques », carte IGN masquée) : le bord du tracé de découpe (Géoréférencement) descend
          en couches. De gauche (surface) à droite (fond). Glissez un repère pour le déplacer ; double-cliquez sur la barre pour en ajouter un.
        </p>
        <div
          style={{ position: 'relative', height: 26, borderRadius: 6, background: `linear-gradient(to right, ${grad})`, border: '1px solid var(--bo-border, #ccc)', cursor: readOnly ? 'default' : 'copy' }}
          onDoubleClick={(e) => {
            if (readOnly || stops.length >= 16) return;
            const at = bar(e);
            const next = [...stops, { at, color: cur?.color ?? '#888888' }].sort((a, b) => a.at - b.at);
            setStops(next);
            setSel(next.findIndex((s) => s.at === at));
          }}
        >
          {stops.map((s, k) => (
            <span
              key={k}
              title={`${Math.round(s.at * 100)} % de la hauteur`}
              onPointerDown={(e) => {
                e.stopPropagation();
                setSel(k);
                if (readOnly) return;
                const el = e.currentTarget.parentElement!;
                const move = (ev: PointerEvent) => {
                  const r = el.getBoundingClientRect();
                  const at = Math.min(Math.max((ev.clientX - r.left) / r.width, 0), 1);
                  setStops(stops.map((x, j) => (j === k ? { ...x, at } : x)));
                };
                const up = () => {
                  window.removeEventListener('pointermove', move);
                  window.removeEventListener('pointerup', up);
                };
                window.addEventListener('pointermove', move);
                window.addEventListener('pointerup', up);
              }}
              style={{
                position: 'absolute',
                left: `calc(${s.at * 100}% - 7px)`,
                top: -4,
                width: 14,
                height: 32,
                borderRadius: 4,
                background: s.color,
                border: k === sel ? '2px solid #ff8a00' : '2px solid #fff',
                boxShadow: '0 0 0 1px rgba(0,0,0,.35)',
                cursor: readOnly ? 'default' : 'ew-resize',
              }}
            />
          ))}
        </div>
        {cur && (
          <div style={row}>
            <label className="bo-mini">
              Couleur
              <input type="color" disabled={readOnly} value={cur.color} onChange={(e) => setStops(stops.map((x) => (x === cur ? { ...x, color: e.currentTarget.value } : x)))} />
            </label>
            <Num label="Position (%)" value={Math.round(cur.at * 100)} min={0} max={100} onChange={(p) => setStops(stops.map((x) => (x === cur ? { ...x, at: Math.min(Math.max(p, 0), 100) / 100 } : x)))} />
            <span style={small}>0 % : point le plus haut du sol · 100 % : bas du socle</span>
            <Button variant="ghost" icon={<Icon.trash size={15} />} title="Retirer cette couleur" disabled={readOnly || stops.length <= 1} onClick={() => {
              setStops(stops.filter((x) => x !== cur));
              setSel(0);
            }} />
          </div>
        )}
        <div style={row}>
          <Num label="Socle sous le point le plus bas (m)" value={d.depth} min={0} max={500} step={0.5} onChange={(depth) => put({ depth: Math.min(Math.max(depth, 0), 500) })} />
          <label className="bo-check" style={{ fontSize: 12 }}>
            <input type="checkbox" disabled={readOnly} checked={!!d.hard} onChange={(e) => put({ hard: e.currentTarget.checked ? true : undefined })} /> Couches nettes (sinon dégradé)
          </label>
          {value && (
            <Button variant="ghost" disabled={readOnly} onClick={() => onChange(undefined)}>
              Couleurs par défaut
            </Button>
          )}
        </div>
      </div>
    </FieldLabel>
  );
}

const HUD_BLOCKS: { k: Exclude<keyof MapHud, 'place'>; label: string }[] = [
  { k: 'weather', label: 'Température, ciel, humidité, heure locale' },
  { k: 'chart', label: 'Courbe des températures du jour' },
  { k: 'wind', label: 'Vent' },
  { k: 'sun', label: 'Course du soleil ou de la lune' },
  { k: 'air', label: 'Qualité de l’air' },
];

/** Données du lieu en direct dans la carte (Open-Meteo) : activées, puis bloc par bloc. */
function HudUI({ value, onChange, readOnly }: { value: MapHud | undefined; onChange: (v: MapHud | undefined) => void; readOnly?: boolean }) {
  const on = !!value;
  return (
    <div style={{ display: 'grid', gap: 4 }}>
      <label className="bo-check" style={{ fontSize: 12 }}>
        <input type="checkbox" disabled={readOnly} checked={on} onChange={(e) => onChange(e.currentTarget.checked ? {} : undefined)} /> Afficher les données du lieu dans la carte
      </label>
      {on &&
        HUD_BLOCKS.map(({ k, label }) => (
          <label key={k} className="bo-check" style={{ fontSize: 12, paddingLeft: 18 }}>
            <input
              type="checkbox"
              disabled={readOnly}
              checked={value![k] !== false}
              onChange={(e) => {
                const next = { ...value! };
                if (e.currentTarget.checked) delete next[k];
                else next[k] = false;
                onChange(next);
              }}
            />{' '}
            {label}
          </label>
        ))}
      {on && (
        <label style={{ display: 'grid', gap: 3, fontSize: 12 }}>
          Nom du lieu
          <input
            className="bo-input"
            type="text"
            maxLength={80}
            disabled={readOnly}
            placeholder="Vide : la commune"
            value={value!.place ?? ''}
            onChange={(e) => {
              const next = { ...value! };
              const t = e.currentTarget.value;
              if (t) next.place = t;
              else delete next.place;
              onChange(next);
            }}
          />
        </label>
      )}
      <span style={small}>
        Chaque donnée est un élément de la disposition (Interface › Carte) : l’œil la masque ou la réaffiche. Données en direct d’Open-Meteo (gratuit, licence CC BY 4.0), au point de la première vue. Le navigateur du visiteur les demande avec les coordonnées du lieu, arrondies à 1 km. Il faut un géoréférencement (Éditeur › Géoréférencement). Sans nom saisi : la commune (geo.api.gouv.fr, France seulement).
      </span>
    </div>
  );
}

export const mapHudField: CustomField<MapHud | undefined> = {
  type: 'custom',
  label: 'Données du lieu',
  render: ({ value, onChange, readOnly }) => <HudUI value={value} onChange={onChange} readOnly={readOnly} />,
};

export const mapStrataField: CustomField<StrataDef | undefined> = {
  type: 'custom',
  label: 'Couches stratigraphiques',
  render: ({ value, onChange, readOnly }) => <StrataUI value={value} onChange={onChange} readOnly={readOnly} />,
};

export const mapViewsField: CustomField<MapView[]> = {
  type: 'custom',
  label: 'Points de vue',
  render: ({ value, onChange, readOnly }) => <MapViewsUI value={value} onChange={onChange} readOnly={readOnly} />,
};
