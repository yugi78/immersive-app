import { createUsePuck, type CustomField } from '@puckeditor/core';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { DEFAULT_EDGE_RANGE, DEFAULT_FADE, DEFAULT_TURN, defaultRanges, MODES, modeLabel, newTransition, TRANSITIONS } from '../viewer/config/scenario';
import { DEFAULT_MAP_MODE, type MapMode, type MapView } from '../viewer/config/types';
import type { CutPreset, ModeId, ModeTransition, Passage, PassageId, ScenarioConfig, TransitionId, Vec3, WalkMode } from '../viewer/config/types';
import { DEFAULT_REVEAL, DEFAULT_WALK, DEFAULT_WALK_EASE, type WalkReveal } from '../viewer/config/types';
import { playableShots, playableZones } from '../viewer/config/motion';
import { useEditedZone, withZone, ZoneList, ZonePicker } from './zoneFields';
import { EaseEditor, ShotList } from './shotFields';
import { bridge, useViewer } from './bridge';
import { Slider, Switch } from './fields';
import { Icon } from './icons';
import { Inspect } from './inspector';
import { Button, GizmoButton, XYZ } from './tourFields';
import { useStructure } from './structureStore';
import { FocusFields, useMapFocus } from './mapFields';
import { isSplat } from '../viewer/config/scene-model';

/**
 * Onglet Expérience → « Scénario » :
 *   ACCUEIL   intro → boucle d'attente → premier mode (une fois, à l'arrivée)
 *   MODES     vue extérieure, visite guidée, parcours animé, au sol
 *   TRANSITIONS  comment la caméra va d'un mode à l'autre : découpes (selon le mode
 *                d'origine et d'arrivée), orientation, trajet éventuel
 * Une seule valeur Puck (`scenario`), au format de content.json.
 */

type S = ScenarioConfig;
/** D'où viennent les découpes de chaque mode (transitions). */
const CUT_OF: Record<ModeId, string> = { orbit: 'découpe de la vue extérieure', tour: 'découpe sur une œuvre (visite)', motion: 'découpes des plans du parcours' };
const usePuck = createUsePuck();
const sec = (msv: number) => Math.round(msv / 100) / 10;
const ms = (s: number) => Math.round(s * 1000);
const fmtS = (msv: number) => `${sec(msv).toLocaleString('fr-FR')} s`;

/** Choix exclusif (boutons segmentés). */
function Seg<T extends string>({ value, options, onChange, readOnly }: { value: T; options: { value: T; label: string; disabled?: boolean; title?: string }[]; onChange: (v: T) => void; readOnly?: boolean }) {
  return (
    <div className="bo-seg bo-seg--block" role="radiogroup">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          className={value === o.value ? 'is-on' : ''}
          disabled={readOnly || o.disabled}
          title={o.title}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/**
 * Carte : icône, titre, résumé ; interrupteur (élément optionnel). Un clic affiche son
 * contenu dans le panneau de droite (inspecteur).
 */
function Card(p: { icon: ReactNode; tone: string; title: string; summary: string; enabled?: boolean; onToggle?: (v: boolean) => void; soon?: boolean; readOnly?: boolean; children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const on = p.enabled ?? true;
  const shown = open && on && !!p.children;
  return (
    <section className={`bo-scn bo-step bo-step--${p.tone}${shown ? ' is-open is-selected' : ''}${on ? '' : ' is-off'}`}>
      <header className="bo-scn__head bo-step__head">
        <button type="button" className="bo-step__toggle" aria-pressed={shown} disabled={p.soon || !on || !p.children} onClick={() => setOpen(!shown)}>
          <span className="bo-step__icon" aria-hidden="true">
            {p.icon}
          </span>
          <span className="bo-step__title">
            <b>{p.title}</b>
            <small>{p.summary}</small>
          </span>
        </button>
        {p.onToggle && (
          <label className="bo-scn__toggle">
            <input type="checkbox" role="switch" checked={on} disabled={p.readOnly} aria-label={`${p.title} : activer`} onChange={(e) => p.onToggle!(e.currentTarget.checked)} />
            <span className="bo-switch__track" aria-hidden="true" />
          </label>
        )}
        {on && p.children && (
          <span className="bo-step__chev" aria-hidden="true">
            <Icon.chevronRight size={16} />
          </span>
        )}
      </header>
      <Inspect id={`scn:${p.title}`} open={shown} close={() => setOpen(false)} title={p.title} subtitle={p.summary} icon={p.icon}>
        <div className={`bo-scn__body bo-step--${p.tone}`}>{p.children}</div>
      </Inspect>
    </section>
  );
}

function Section({ title, hint, children }: { title: string; hint: string; children: ReactNode }) {
  return (
    <div className="bo-scn__section">
      <div className="bo-scn__sechead">
        <b>{title}</b>
        <small>{hint}</small>
      </div>
      {children}
    </div>
  );
}

/** Lien entre deux cartes de l'accueil. */
function Link({ text }: { text: string }) {
  return (
    <div className="bo-scn__link" aria-hidden="true">
      <span />
      <small>{text}</small>
    </div>
  );
}

/** Formes de découpe à cocher (bibliothèque de l'onglet Rendu) ; un cylindre et une sphère au plus. */
/**
 * Fondu de chaque forme sur un trajet : part du trajet (en %) sur laquelle elle apparaît
 * au départ et disparaît à l'arrivée (ou, `edge`, s'éteint / se rallume).
 */
function FadeRows({ ids, fades, presets, onFades, readOnly }: { ids: string[]; fades: Record<string, number>; presets: CutPreset[]; onFades: (f: Record<string, number>) => void; readOnly?: boolean }) {
  const shown = ids.map((id) => presets.find((p) => p.id === id)).filter((p): p is CutPreset => !!p);
  if (!shown.length) return null;
  return (
    <div className="bo-fades">
      {shown.map((p) => {
        const v = fades[p.id] ?? DEFAULT_FADE;
        return (
          <label key={p.id} className="bo-fades__row" title="La forme apparaît sur cette part du trajet au départ et disparaît sur la même part à l’arrivée">
            <span className={`bo-cutdot bo-cutdot--${p.kind}`} aria-hidden="true" />
            <span className="bo-fades__name">{p.name}</span>
            <span className="bo-fades__hint">fondu sur</span>
            <input
              type="number"
              min={1}
              max={50}
              step={1}
              value={Math.round(v * 100)}
              disabled={readOnly}
              aria-label={`Fondu de ${p.name} (% du trajet)`}
              onChange={(e) => {
                const n = Number(e.currentTarget.value);
                if (Number.isFinite(n)) onFades({ ...fades, [p.id]: Math.min(Math.max(n, 1), 50) / 100 });
              }}
            />
            <span className="bo-fades__unit">% du trajet</span>
          </label>
        );
      })}
    </div>
  );
}

/**
 * Entrée / sortie de la visite : pour chaque découpe de la caméra de départ, la plage du
 * trajet d'entrée (début → fin, en %) sur laquelle elle s'efface. À la sortie, elle
 * réapparaît sur la même plage, dans l'autre sens. Curseur à deux poignées.
 */
function RangeRows({
  ids,
  ranges,
  presets,
  onRanges,
  readOnly,
  verb = 's’efface de',
  fallback = DEFAULT_EDGE_RANGE,
}: {
  ids: string[];
  ranges: Record<string, [number, number]>;
  presets: CutPreset[];
  onRanges: (r: Record<string, [number, number]>) => void;
  readOnly?: boolean;
  verb?: string;
  fallback?: [number, number];
}) {
  const shown = ids.map((id) => presets.find((p) => p.id === id)).filter((p): p is CutPreset => !!p);
  if (!shown.length) return null;
  const pct = (x: number) => Math.round(x * 100);
  return (
    <div className="bo-fades">
      {shown.map((p) => {
        const [a, b] = ranges[p.id] ?? fallback;
        const set = (na: number, nb: number) => {
          const lo = Math.min(Math.max(na, 0), 100);
          const hi = Math.min(Math.max(nb, 0), 100);
          onRanges({ ...ranges, [p.id]: [Math.min(lo, hi) / 100, Math.max(lo, hi) / 100] });
        };
        const num = (v: number, onV: (n: number) => void, label: string) => (
          <input
            type="number"
            min={0}
            max={100}
            step={1}
            value={pct(v)}
            disabled={readOnly}
            aria-label={label}
            onChange={(e) => {
              const n = Number(e.currentTarget.value);
              if (Number.isFinite(n)) onV(n);
            }}
          />
        );
        return (
          <div key={p.id} className="bo-range2__item">
            <div className="bo-fades__row">
              <span className={`bo-cutdot bo-cutdot--${p.kind}`} aria-hidden="true" />
              <span className="bo-fades__name">{p.name}</span>
              <span className="bo-fades__hint">{verb}</span>
              {num(a, (n) => set(n, pct(b)), `${p.name} : début de l’effacement (% du trajet)`)}
              <span className="bo-fades__unit">à</span>
              {num(b, (n) => set(pct(a), n), `${p.name} : fin de l’effacement (% du trajet)`)}
              <span className="bo-fades__unit">%</span>
            </div>
            <div className="bo-range2" style={{ ['--a' as string]: `${pct(a)}%`, ['--b' as string]: `${pct(b)}%` }}>
              <span className="bo-range2__track" aria-hidden="true" />
              <span className="bo-range2__fill" aria-hidden="true" />
              <input type="range" min={0} max={100} step={1} value={pct(a)} disabled={readOnly} aria-label={`${p.name} : début`} onChange={(e) => set(Number(e.currentTarget.value), pct(b))} />
              <input type="range" min={0} max={100} step={1} value={pct(b)} disabled={readOnly} aria-label={`${p.name} : fin`} onChange={(e) => set(pct(a), Number(e.currentTarget.value))} />
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** Orientation de la caméra pendant une transition : elle tourne entre ces deux points du trajet. */
function TurnRange({ value, onChange, readOnly }: { value: [number, number]; onChange: (v: [number, number]) => void; readOnly?: boolean }) {
  const [a, b] = value;
  const pct = (x: number) => Math.round(x * 100);
  const set = (na: number, nb: number) => {
    const lo = Math.min(Math.max(na, 0), 100);
    const hi = Math.min(Math.max(nb, 0), 100);
    onChange([Math.min(lo, hi) / 100, Math.max(lo, hi) / 100]);
  };
  const num = (v: number, onV: (n: number) => void, label: string) => (
    <input
      type="number"
      min={0}
      max={100}
      step={1}
      value={pct(v)}
      disabled={readOnly}
      aria-label={label}
      onChange={(e) => {
        const n = Number(e.currentTarget.value);
        if (Number.isFinite(n)) onV(n);
      }}
    />
  );
  return (
    <div className="bo-fades">
      <div className="bo-range2__item">
        <div className="bo-fades__row">
          <span className="bo-fades__name">Orientation</span>
          <span className="bo-fades__hint">tourne de</span>
          {num(a, (n) => set(n, pct(b)), 'Début de la rotation (% du trajet)')}
          <span className="bo-fades__unit">à</span>
          {num(b, (n) => set(pct(a), n), 'Fin de la rotation (% du trajet)')}
          <span className="bo-fades__unit">%</span>
        </div>
        <div className="bo-range2" style={{ ['--a' as string]: `${pct(a)}%`, ['--b' as string]: `${pct(b)}%` }}>
          <span className="bo-range2__track" aria-hidden="true" />
          <span className="bo-range2__fill" aria-hidden="true" />
          <input type="range" min={0} max={100} step={1} value={pct(a)} disabled={readOnly} aria-label="Orientation : début" onChange={(e) => set(Number(e.currentTarget.value), pct(b))} />
          <input type="range" min={0} max={100} step={1} value={pct(b)} disabled={readOnly} aria-label="Orientation : fin" onChange={(e) => set(pct(a), Number(e.currentTarget.value))} />
        </div>
      </div>
    </div>
  );
}

function CutPicker({ label, value, presets, onChange, readOnly, fades, onFades }: { label: string; value: string[]; presets: CutPreset[]; onChange: (ids: string[]) => void; readOnly?: boolean; fades?: Record<string, number>; onFades?: (f: Record<string, number>) => void }) {
  return (
    <div className="bo-cutpick">
      <span>{label}</span>
      <div>
        {presets.length === 0 && <small className="bo-scn__hint">Aucune forme : créez-en dans Rendu → Découpes.</small>}
        {presets.map((p) => {
          const on = value.includes(p.id);
          return (
            <button
              key={p.id}
              type="button"
              className={`bo-cutchip${on ? ' is-on' : ''}`}
              aria-pressed={on}
              disabled={readOnly}
              onClick={() => onChange(on ? value.filter((x) => x !== p.id) : [...value.filter((x) => presets.find((q) => q.id === x)?.kind !== p.kind), p.id])}
              title={p.kind === 'cylinder' ? 'Cylindre vers le point regardé' : 'Sphère autour de la caméra'}
            >
              <span className={`bo-cutdot bo-cutdot--${p.kind}`} aria-hidden="true" />
              {p.name}
            </button>
          );
        })}
      </div>
      {fades && onFades && <FadeRows ids={value} fades={fades} presets={presets} onFades={onFades} readOnly={readOnly} />}
    </div>
  );
}

/** Points de passage d'un trajet, et son point regardé. `id` : clé des repères 3D (intro, orbit>tour…). */
function Waypoints(p: { id: string; waypoints: Vec3[]; look: Vec3 | null; endsOnNext: boolean; onChange: (v: { waypoints?: Vec3[]; look?: Vec3 | null }) => void; readOnly?: boolean; children?: ReactNode }) {
  const viewer = useViewer();
  const ed = viewer?.editor;
  const pts = p.waypoints;
  const latest = useRef(pts);
  latest.current = pts;
  const [drag, setDrag] = useState<number | null>(null);
  const [picking, setPicking] = useState(false);
  const focus = viewer ? (viewer.reference.focus.toArray().map((x) => Math.round(x * 100) / 100) as Vec3) : ([0, 0, 0] as Vec3);
  const look = p.look ?? focus;
  const set = (j: number, v: Vec3) => p.onChange({ waypoints: latest.current.map((x, k) => (k === j ? v : x)) });
  const move = (from: number, to: number) => {
    if (to < 0 || to >= pts.length || from === to) return;
    const next = [...pts];
    const [x] = next.splice(from, 1);
    next.splice(to, 0, x);
    ed?.detachGizmo();
    bridge.setGizmoKey(null);
    p.onChange({ waypoints: next });
  };
  const roleOf = (j: number) => (j === 0 ? 'Départ' : j === pts.length - 1 && !p.endsOnNext ? 'Arrivée' : 'Passage');
  return (
    <div className="bo-scn__points">
      {pts.map((w, j) => (
        <div
          key={j}
          className={`bo-item${drag === j ? ' is-drag' : ''}`}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            if (drag !== null) move(drag, j);
            setDrag(null);
          }}
        >
          <div className="bo-item__head">
            <span className="bo-item__handle">
              <span
                className="bo-grip"
                draggable={!p.readOnly}
                title="Glisser pour changer l'ordre"
                onDragStart={(e) => {
                  setDrag(j);
                  e.dataTransfer.effectAllowed = 'move';
                }}
                onDragEnd={() => setDrag(null)}
              >
                <Icon.grip size={16} />
              </span>
              <span className="bo-num bo-num--intro">{j + 1}</span>
              {roleOf(j)}
            </span>
            <span className="bo-scn__actions">
              <GizmoButton markerKey={`scn:${p.id}:${j}`} label="" onMove={(v) => set(j, v)} />
              <Button variant="ghost" icon={<Icon.camera size={15} />} title="Remplacer par la position actuelle de la caméra" disabled={p.readOnly || !ed} onClick={() => set(j, ed!.capture())} />
              <Button variant="ghost" icon={<Icon.eye size={15} />} title="Placer la caméra sur ce point (regard sur le point visé)" disabled={!viewer} onClick={() => viewer?.view.setPose(w, look)} />
              <Button variant="ghost" icon={<Icon.trash size={15} />} title="Supprimer ce point" disabled={p.readOnly} onClick={() => p.onChange({ waypoints: pts.filter((_, k) => k !== j) })} />
            </span>
          </div>
          <XYZ value={w} onChange={(v) => set(j, v)} readOnly={p.readOnly} />
        </div>
      ))}
      <Button variant="dashed" icon={<Icon.plus size={15} />} disabled={p.readOnly || !ed} onClick={() => p.onChange({ waypoints: [...pts, ed!.capture()] })}>
        Capturer la position actuelle
      </Button>
      {p.children}
      <div className="bo-scn__sub">
        <b>Point regardé</b>
        <small>{p.look ? 'Repère R dans la vue 3D' : 'Le point de focus (centre de la vue extérieure)'}</small>
      </div>
      <XYZ value={look} onChange={(v) => p.onChange({ look: v })} readOnly={p.readOnly} />
      <div className="bo-scn__bar">
        <Button
          icon={<Icon.target size={15} />}
          on={picking}
          disabled={p.readOnly || !ed}
          title="Cliquer ensuite sur le scan dans la vue 3D (Échap : annuler)"
          onClick={async () => {
            setPicking(true);
            const v = await ed!.pick();
            setPicking(false);
            if (v) p.onChange({ look: v });
          }}
        >
          {picking ? 'Cliquez sur le scan…' : 'Pointer sur le scan'}
        </Button>
        <GizmoButton markerKey={`scn:${p.id}:look`} onMove={(v) => p.onChange({ look: v })} />
        {p.look && (
          <Button variant="ghost" title="Revenir au point de focus" disabled={p.readOnly} onClick={() => p.onChange({ look: null })}>
            Point de focus
          </Button>
        )}
      </div>
    </div>
  );
}

/** Déplacement au sol : hauteur des yeux, vitesse, point de départ (sinon le point des zones le plus proche de la vue). */
/** Apparition par vagues des nuages affichés seulement au sol (descente au sol). */
function RevealFields({ walk, onChange, readOnly }: { walk: WalkMode; onChange: (r: Partial<WalkReveal>) => void; readOnly?: boolean }) {
  const r = { ...DEFAULT_REVEAL, ...walk.reveal };
  const set = (v: Partial<WalkReveal>) => onChange({ ...walk.reveal, ...v });
  const clouds = useStructure().state.objects.filter(isSplat);
  // Automatique : nuages affichés seulement au sol (comme le moteur, sans la distance d'affichage).
  const auto = clouds.filter((o) => (!walk.groundShow || walk.groundShow.includes(o.id)) && (walk.aerialHide?.includes(o.id) || !!o.maxDistance)).map((o) => o.id);
  const chosen = r.clouds ?? auto;
  return (
    <div className="bo-cutpick">
      <span>Apparition du nuage au sol</span>
      <small className="bo-scn__hint">
        Les nuages de splats affichés seulement au sol (masqués en vue aérienne ou par leur distance d’affichage) apparaissent par vagues autour d’un point devant la caméra : d’abord en petits points, puis à leur taille.
      </small>
      <Switch label="Apparition par vagues" hint={r.enabled ? 'À l’arrivée au sol' : 'Le nuage apparaît d’un coup'} value={r.enabled} readOnly={readOnly} onChange={(enabled) => set({ enabled })} />
      {r.enabled && (
        <>
          <div className="bo-scn__sub">
            <b>Nuages concernés</b>
            <small>
              {r.clouds
                ? 'Choix manuel (4 au plus). Un nuage aussi affiché en vue aérienne disparaît pendant la descente puis réapparaît par vagues.'
                : 'Automatique : les nuages affichés seulement au sol. Cocher ou décocher passe en choix manuel.'}
            </small>
          </div>
          {clouds.length === 0 && <small className="bo-scn__hint">Aucun nuage de splats dans la scène : rien à faire apparaître.</small>}
          {clouds.map((o) => (
            <label key={o.id} className="bo-check">
              <input
                type="checkbox"
                disabled={readOnly || (!chosen.includes(o.id) && chosen.length >= 4)}
                checked={chosen.includes(o.id)}
                onChange={(e) => set({ clouds: e.currentTarget.checked ? [...chosen, o.id] : chosen.filter((id) => id !== o.id) })}
              />{' '}
              {o.name ?? o.id}
            </label>
          ))}
          {r.clouds && (
            <Button variant="ghost" disabled={readOnly} onClick={() => set({ clouds: undefined })}>
              Revenir au choix automatique
            </Button>
          )}
          <Slider label="Durée" min={0.3} max={15} step={0.1} unit="s" value={sec(r.durationMs)} readOnly={readOnly} onChange={(v) => set({ durationMs: ms(v) })} />
          <Slider label="Portée des vagues" min={5} max={200} step={1} unit="m" value={r.range} readOnly={readOnly} onChange={(range) => set({ range })} />
          <Slider label="Épicentre devant la caméra" min={0} max={20} step={0.5} unit="m" value={r.ahead} readOnly={readOnly} onChange={(ahead) => set({ ahead })} />
          <Slider label="Bruit des fronts" min={0} max={15} step={0.5} unit="m" value={r.noise} readOnly={readOnly} onChange={(noise) => set({ noise })} />
          <Slider label="Taille des motifs du bruit" min={1} max={40} step={0.5} unit="m" value={r.noiseSize} readOnly={readOnly} onChange={(noiseSize) => set({ noiseSize })} />
          <Slider label="Taille des splats (1re vague)" min={0} max={100} step={1} unit="%" value={Math.round(r.small * 100)} readOnly={readOnly} onChange={(v) => set({ small: v / 100 })} />
          <Slider label="Retard de la 2de vague" min={0} max={90} step={1} unit="%" value={Math.round(r.delay * 100)} readOnly={readOnly} onChange={(v) => set({ delay: v / 100 })} />
          <Slider label="Largeur des fronts" min={0.5} max={15} step={0.5} unit="m" value={r.edge} readOnly={readOnly} onChange={(edge) => set({ edge })} />
          <label className="bo-cut__row">
            <input type="checkbox" checked={!!r.color} disabled={readOnly} onChange={(e) => set({ color: e.currentTarget.checked ? '#ffffff' : null })} /> Teinte sur le front de la 2de vague
          </label>
          {r.color && (
            <label className="bo-cut__row">
              <span>Couleur du front</span>
              <input type="color" value={r.color} disabled={readOnly} onChange={(e) => set({ color: e.currentTarget.value })} />
            </label>
          )}
        </>
      )}
    </div>
  );
}

/** Mode carte : caméra orthogonale des vues à orientation libre (Interface › Carte). */
/**
 * Point de focus de la vue affichée par la carte (sinon de la première) : il se règle vue par
 * vue (Interface › Carte › Points de vue) ; repris ici pour le voir et l'ajuster sur place.
 */
function MapFocusOfView({ readOnly }: { readOnly?: boolean }) {
  const views = usePuck((st) => st.appState.data.root?.props?.mapViews) as MapView[] | undefined;
  const dispatch = usePuck((st) => st.dispatch);
  const focus = useMapFocus();
  const i = focus.view >= 0 ? focus.view : 0;
  const v = views?.[i];
  if (!v) return null;
  const patch = (p: Partial<MapView>) =>
    dispatch({
      type: 'setData',
      data: (prev) => {
        const list = [...(((prev.root?.props as { mapViews?: MapView[] })?.mapViews ?? []) as MapView[])];
        if (list[i]) list[i] = { ...list[i], ...p };
        return { ...prev, root: { ...prev.root, props: { ...(prev.root?.props ?? {}), mapViews: list } } };
      },
    });
  return (
    <>
      <span className="bo-scn__help">
        Vue « {v.name} »{focus.view >= 0 ? ' (affichée)' : ' (première vue)'} : les autres se règlent dans Interface › Carte › Points de vue.
      </span>
      <FocusFields v={v} onPatch={patch} live={focus.view === i ? focus.focus : null} readOnly={readOnly} />
    </>
  );
}

function MapModeCard({ map, onChange, readOnly }: { map: MapMode | undefined; onChange: (v: MapMode) => void; readOnly?: boolean }) {
  const viewer = useViewer();
  const m = { ...DEFAULT_MAP_MODE, ...map, autoRotate: { ...DEFAULT_MAP_MODE.autoRotate, ...map?.autoRotate } };
  const set = (v: Partial<MapMode>) => onChange({ ...m, ...v });
  const rot = (v: Partial<MapMode['autoRotate']>) => set({ autoRotate: { ...m.autoRotate, ...v } });
  return (
    <Card
      icon={<Icon.map size={15} />}
      tone="control"
      title="Carte"
      summary={`Vue orthogonale · zoom ×${m.zoomMin}–×${m.zoomMax}${m.autoRotate.enabled ? ` · rotation après ${fmtS(m.autoRotate.afterMs)}` : ''}`}
    >
      <p className="bo-scn__help">
        S’applique aux points de vue de la carte en orientation libre (Interface › Carte) : la caméra tourne autour du point de la vue, à sa hauteur. Les vues figées
        gardent leur orientation. Comme la vue extérieure : glisser (clic gauche ou un doigt) fait tourner ; clic droit (ou Maj + glisser), et deux doigts, déplacent ; un clic amène le point de focus à l’endroit visé, avec la flèche.
      </p>
      <div className="bo-scn__sub">
        <b>Rotation automatique</b>
      </div>
      <Switch label="Tourner seule après une inactivité" value={m.autoRotate.enabled} readOnly={readOnly} onChange={(enabled) => rot({ enabled })} />
      {m.autoRotate.enabled && (
        <>
          <Slider label="Après" min={0.5} max={120} step={0.5} unit="s" value={sec(m.autoRotate.afterMs)} readOnly={readOnly} onChange={(v) => rot({ afterMs: ms(v) })} />
          <Slider label="Vitesse" min={0.2} max={30} step={0.2} unit="°/s" value={m.autoRotate.speed} readOnly={readOnly} onChange={(speed) => rot({ speed })} />
        </>
      )}
      <div className="bo-scn__sub">
        <b>Zoom et inclinaison</b>
      </div>
      <Slider label="Zoom minimum (1 : la vue entière)" min={0.2} max={10} step={0.1} unit={null} value={m.zoomMin} readOnly={readOnly} onChange={(zoomMin) => set({ zoomMin, zoomMax: Math.max(m.zoomMax, zoomMin) })} />
      <Slider label="Zoom maximum" min={1} max={60} step={0.5} unit={null} value={m.zoomMax} readOnly={readOnly} onChange={(zoomMax) => set({ zoomMax, zoomMin: Math.min(m.zoomMin, zoomMax) })} />
      <Slider label="Inclinaison la plus basse (au-dessus de l’horizon)" min={0} max={89} step={1} unit="°" value={m.minElevationDeg} readOnly={readOnly} onChange={(minElevationDeg) => set({ minElevationDeg })} />
      <div className="bo-scn__sub">
        <b>Clic sur la carte</b>
      </div>
      <Switch label="Centrer l’endroit cliqué" hint="Le double-clic zoome ensuite sur le centre" value={m.clickMove} readOnly={readOnly} onChange={(clickMove) => set({ clickMove })} />
      <div className="bo-scn__bar">
        <Button icon={<Icon.eye size={15} />} disabled={!viewer} onClick={() => viewer?.map.open(0)}>
          Ouvrir la carte
        </Button>
      </div>
      <MapFocusOfView readOnly={readOnly} />
      <p className="bo-scn__help">La découpe de la carte est celle de chaque vue (plan de coupe passant par son point) : les formes de découpe de la bibliothèque suivent une caméra en perspective et ne s’appliquent pas à une vue orthogonale.</p>
    </Card>
  );
}

function WalkCard({ walk, onChange, readOnly }: { walk: WalkMode | undefined; onChange: (v: WalkMode) => void; readOnly?: boolean }) {
  const viewer = useViewer();
  const ed = viewer?.editor;
  const w = { ...DEFAULT_WALK, ...walk };
  const set = (v: Partial<WalkMode>) => onChange({ ...w, ...v });
  const [picking, setPicking] = useState<'position' | 'look' | null>(null);
  const objects = useStructure().state.objects;
  // Les zones de marche se dessinent ailleurs (onglet Structure) : relu chaque seconde.
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    const read = () => setAvailable(!!viewer?.walk.available);
    read();
    const t = setInterval(read, 1000);
    return () => clearInterval(t);
  }, [viewer]);
  const pick = async (what: 'position' | 'look') => {
    if (!ed) return;
    setPicking(what);
    const v = await ed.pick();
    setPicking(null);
    if (!v) return;
    if (what === 'position') set({ start: { position: v, look: w.start?.look } });
    else if (w.start) set({ start: { ...w.start, look: v } });
  };
  return (
    <Card
      icon={<Icon.route size={15} />}
      tone="control"
      title="Au sol"
      summary={!w.enabled ? 'Désactivé' : available ? `Yeux à ${w.eyeHeight.toFixed(2).replace(".", ",")} m · ${w.speed.toFixed(1).replace(".", ",")} m/s` : 'Aucune zone de marche'}
      enabled={w.enabled}
      onToggle={(enabled) => set({ enabled })}
      readOnly={readOnly}
    >
      <p className="bo-scn__help">
        Le visiteur marche dans les zones dessinées (onglet Structure › Zones de marche) : il glisse pour regarder autour et touche le sol pour s’y rendre. Le bouton « Au sol » n’apparaît que s’il existe au moins une zone.
      </p>
      <Slider label="Hauteur des yeux" min={0.3} max={5} step={0.05} unit="m" value={w.eyeHeight} readOnly={readOnly} onChange={(eyeHeight) => set({ eyeHeight })} />
      <Slider label="Vitesse moyenne" min={0.2} max={10} step={0.1} unit="m/s" value={w.speed} readOnly={readOnly} onChange={(speed) => set({ speed })} />
      <div className="bo-scn__sub">
        <b>Rotation de la caméra</b>
        <small>Regard : 1 = le paysage suit le doigt ou la souris ; 2 = deux fois plus vite. Virage : la caméra se tourne vers la direction de marche (0 : jamais ; plus haut : plus vite).</small>
      </div>
      <Slider label="Vitesse du regard" min={0.25} max={5} step={0.05} unit="×" value={w.lookSpeed ?? 1} readOnly={readOnly} onChange={(v) => set({ lookSpeed: Math.abs(v - 1) < 0.01 ? undefined : v })} />
      <Slider label="Vitesse du virage en marchant" min={0} max={10} step={0.1} unit={null} value={w.turnSpeed ?? 2.6} readOnly={readOnly} onChange={(v) => set({ turnSpeed: Math.abs(v - 2.6) < 0.01 ? undefined : v })} />
      <div className="bo-scn__sub">
        <b>Courbe de vitesse</b>
        <small>Pour chaque déplacement : avancement le long du chemin en fonction du temps ; la durée vient de la longueur du trajet et de la vitesse moyenne.</small>
      </div>
      <EaseEditor value={w.ease ?? DEFAULT_WALK_EASE} readOnly={readOnly} onChange={(ease) => set({ ease })} />
      <div className="bo-scn__sub">
        <b>Affichés au sol</b>
        <small>Objets de l’outliner visibles pendant la marche ; les autres sont masqués (et la carte IGN retirée).</small>
      </div>
      {objects.map((o) => (
        <label key={o.id} className="bo-check">
          <input
            type="checkbox"
            disabled={readOnly}
            checked={!w.groundShow || w.groundShow.includes(o.id)}
            onChange={(e) => {
              const cur = w.groundShow ?? objects.map((x) => x.id);
              const next = e.currentTarget.checked ? [...cur, o.id] : cur.filter((id) => id !== o.id);
              set({ groundShow: objects.every((x) => next.includes(x.id)) ? undefined : next });
            }}
          />{' '}
          {o.name ?? o.id}
        </label>
      ))}
      <div className="bo-scn__sub">
        <b>Masqués en vue aérienne</b>
        <small>Objets de l’outliner cachés hors de la marche (dans le back-office, ils réapparaissent pendant le dessin des zones de marche).</small>
      </div>
      {objects.map((o) => (
        <label key={o.id} className="bo-check">
          <input
            type="checkbox"
            disabled={readOnly}
            checked={!!w.aerialHide?.includes(o.id)}
            onChange={(e) => {
              const cur = w.aerialHide ?? [];
              const next = e.currentTarget.checked ? [...cur, o.id] : cur.filter((id) => id !== o.id);
              set({ aerialHide: next.length ? next : undefined });
            }}
          />{' '}
          {o.name ?? o.id}
        </label>
      ))}
      <div className="bo-scn__sub">
        <b>Point de départ</b>
        <small>{w.start ? 'Point choisi (ramené dans la zone la plus proche)' : 'Sinon : le point des zones le plus proche de ce que regarde la caméra'}</small>
      </div>
      {w.start && <XYZ value={w.start.position} readOnly={readOnly} onChange={(position) => set({ start: { ...w.start!, position } })} />}
      <div className="bo-scn__bar">
        <Button icon={<Icon.target size={15} />} on={picking === 'position'} disabled={readOnly || !ed} title="Cliquer ensuite sur le sol dans la vue 3D (Échap : annuler)" onClick={() => pick('position')}>
          {picking === 'position' ? 'Cliquez sur le sol…' : 'Pointer le départ'}
        </Button>
        {w.start && (
          <Button variant="ghost" disabled={readOnly} title="Revenir au départ automatique" onClick={() => set({ start: null })}>
            Automatique
          </Button>
        )}
      </div>
      {w.start && (
        <>
          <div className="bo-scn__sub">
            <b>Regard au départ</b>
            <small>{w.start.look ? 'Point regardé en arrivant au sol' : 'Sinon : la direction de la caméra au moment d’entrer'}</small>
          </div>
          <div className="bo-scn__bar">
            <Button icon={<Icon.eye size={15} />} on={picking === 'look'} disabled={readOnly || !ed} title="Cliquer ensuite sur le scan dans la vue 3D (Échap : annuler)" onClick={() => pick('look')}>
              {picking === 'look' ? 'Cliquez sur le scan…' : 'Pointer le regard'}
            </Button>
            {w.start.look && (
              <Button variant="ghost" disabled={readOnly} onClick={() => set({ start: { position: w.start!.position } })}>
                Retirer
              </Button>
            )}
          </div>
        </>
      )}
      <div className="bo-scn__bar">
        <Button icon={<Icon.play size={15} />} disabled={!available || !w.enabled} title={available ? 'Essayer dans l’aperçu' : 'Dessinez d’abord une zone de marche'} onClick={() => (viewer?.walk.active ? viewer.walk.leave() : viewer?.walk.enter())}>
          Essayer
        </Button>
      </div>
    </Card>
  );
}

function ScenarioUI({ value, onChange, readOnly }: { value: S; onChange: (v: S) => void; readOnly?: boolean }) {
  const viewer = useViewer();
  const s = value;
  // Valeurs brutes (références stables), dérivées ensuite : un sélecteur qui crée un
  // nouveau tableau à chaque appel ferait boucler le rendu.
  const cutaway = usePuck((st) => st.appState.data.root?.props?.cutaway) as { presets?: CutPreset[] } | undefined;
  const tourWorks = usePuck((st) => st.appState.data.root?.props?.tourWorks) as { infos?: { title?: string } }[] | undefined;
  const presets = useMemo(() => cutaway?.presets ?? [], [cutaway]);
  const works = useMemo(() => (tourWorks ?? []).map((w, i) => w.infos?.title || `Œuvre ${i + 1}`), [tourWorks]);
  const patch = <K extends keyof S>(k: K, v: Partial<S[K]>) => onChange({ ...s, [k]: { ...(s[k] as object), ...v } } as S);
  const setPassage = (id: PassageId, v: Partial<Passage>) => onChange({ ...s, passages: { ...s.passages, [id]: { ...s.passages[id], ...v } } });
  const setTransition = (id: TransitionId, v: Partial<ModeTransition>) =>
    onChange({ ...s, transitions: { ...s.transitions, [id]: { ...(s.transitions[id] ?? newTransition()), ...v } } });
  // Durées d'entrée et de sortie de la visite (réglages de la visite, communs à toutes les entrées).
  const dispatch = usePuck((st) => st.dispatch);
  const tourEnterS = usePuck((st) => st.appState.data.root?.props?.tourEnterS) as number | undefined;
  const tourExitS = usePuck((st) => st.appState.data.root?.props?.tourExitS) as number | undefined;
  const loopOk = s.loop.enabled && playableShots(s.loop.shots).length > 0;
  const m = s.motion;
  const allShots = m.zones.flatMap((z) => z.shots);
  const motionShots = playableZones(m).flatMap((z) => playableShots(z.shots));
  /** Zone dont les plans sont édités (et joués par l'aperçu). */
  const { zone } = useEditedZone(m);
  /** Découpes possibles pendant le parcours : la sienne et celles des plans qui ont la leur (toutes zones). */
  const shotCuts = [...new Set([...(m.cut ?? []), ...allShots.filter((x) => x.ownCut).flatMap((x) => x.cut)])];
  /** Découpes d'un mode : celles qui peuvent s'effacer (départ) ou apparaître (arrivée) pendant une transition. */
  const modeCuts = (mode: ModeId) => (mode === 'orbit' ? s.orbit.cut : mode === 'tour' ? s.tour.workCut : shotCuts);
  /** Découpe d'un plan : celle de son mode, ou la sienne. */
  const cutOfShot = (modeName: string) => (shot: { cut: string[]; ownCut: boolean }, set: (patch: { cut?: string[]; ownCut?: boolean }) => void) => (
    <>
      <Switch
        label="Découpe propre à ce plan"
        hint={shot.ownCut ? 'Remplace celle du mode pendant ce plan' : `Sinon : la découpe ${modeName}`}
        value={shot.ownCut}
        readOnly={readOnly}
        onChange={(ownCut) => set({ ownCut })}
      />
      {shot.ownCut && <CutPicker label="Découpe pendant ce plan" value={shot.cut} presets={presets} readOnly={readOnly} onChange={(cut) => set({ cut })} />}
    </>
  );
  const i = s.intro;
  const o = s.orbit;

  return (
    <div className="bo-scn__wrap">
      <div className="bo-scn__bar">
        <Button variant="primary" icon={<Icon.play size={15} />} disabled={!viewer} onClick={() => viewer?.scenario.replay()}>
          Jouer l’accueil
        </Button>
        <Button icon={<Icon.stop size={15} />} disabled={!viewer} title="Arrêter et revenir à la vue de départ" onClick={() => viewer?.scenario.goHome()}>
          Vue de départ
        </Button>
      </div>
      <p className="bo-scn__help">Repères dans la vue 3D : D (vue de départ), R (point regardé), trajets en violet, boucle en bleu-vert.</p>

      <Section title="Accueil" hint="Joué une fois à l’arrivée, dans cet ordre">
        <Card
          icon={<Icon.arrowRight size={15} />}
          tone="path"
          title="Intro"
          summary={i.enabled ? `${i.style === 'sky' ? 'Arrivée du ciel' : `${i.waypoints.length} point${i.waypoints.length > 1 ? 's' : ''}`} · ${fmtS(i.durationMs)}` : 'Désactivée'}
          enabled={i.enabled}
          onToggle={(enabled) => patch('intro', { enabled })}
          readOnly={readOnly}
        >
          <Seg
            value={i.style}
            readOnly={readOnly}
            onChange={(style) => patch('intro', { style })}
            options={[
              { value: 'sky', label: 'Arrivée du ciel' },
              { value: 'points', label: 'Point par point' },
            ]}
          />
          <Slider label="Durée totale" min={0.5} max={30} step={0.1} unit="s" value={sec(i.durationMs)} readOnly={readOnly} onChange={(v) => patch('intro', { durationMs: ms(v) })} />
          {i.style === 'sky' ? (
            <>
              <Slider label="Hauteur de départ (au-dessus du sol)" min={10} max={1000} step={5} value={i.startHeightAboveGround} readOnly={readOnly} onChange={(v) => patch('intro', { startHeightAboveGround: v })} />
              <Slider label="Distance de départ" min={10} max={2000} step={5} value={i.startDistance} readOnly={readOnly} onChange={(v) => patch('intro', { startDistance: v })} />
              <Slider label="Arc parcouru autour du bâtiment" min={-360} max={360} step={1} unit="°" value={i.sweepDeg} readOnly={readOnly} onChange={(v) => patch('intro', { sweepDeg: v })} />
              <p className="bo-scn__help">Descend du ciel en tournant autour du point de focus et finit sur la vue de départ (repère D).</p>
            </>
          ) : (
            <Waypoints id="intro" waypoints={i.waypoints} look={i.look} endsOnNext={i.endAtNext} readOnly={readOnly} onChange={(v) => patch('intro', v)}>
              <Switch
                label="Arriver sur le départ de la suite"
                hint="La boucle d’attente, ou la vue de départ (repère D), sans raccord"
                value={i.endAtNext}
                readOnly={readOnly}
                onChange={(endAtNext) => patch('intro', { endAtNext })}
              />
            </Waypoints>
          )}
          <Switch label="Le visiteur peut l’interrompre" hint="Il arrive alors dans le premier mode, sur place" value={i.interruptible} readOnly={readOnly} onChange={(interruptible) => patch('intro', { interruptible })} />
          <CutPicker label="Découpe pendant l’intro" value={i.cut} presets={presets} readOnly={readOnly} onChange={(cut) => patch('intro', { cut })} />
        </Card>
        <Link text={`raccord ${fmtS(s.blend.durationMs)}`} />
        <Card
          icon={<Icon.rotate size={15} />}
          tone="loop"
          title="Boucle d’attente"
          summary={s.loop.enabled ? `${s.loop.shots.length} plan${s.loop.shots.length > 1 ? 's' : ''} · jusqu’au premier geste` : 'Désactivée'}
          enabled={s.loop.enabled}
          onToggle={(enabled) => patch('loop', { enabled })}
          readOnly={readOnly}
        >
          <CutPicker label="Découpe de la boucle (tous ses plans)" value={s.loop.cut ?? []} presets={presets} readOnly={readOnly} onChange={(cut) => patch('loop', { cut })} />
          <ShotList kind="loop" shots={s.loop.shots} readOnly={readOnly} onChange={(shots) => patch('loop', { shots })} renderCut={cutOfShot('de la boucle')} />
          <p className="bo-scn__help">Les plans s’enchaînent puis reprennent au premier, jusqu’au premier geste. Revient aussi en vue extérieure après une inactivité, si vous le choisissez.</p>
        </Card>
        <Link text={`raccord ${fmtS(s.blend.durationMs)}`} />
        <label className="bo-cut__row bo-scn__first">
          <span>Puis le visiteur arrive dans</span>
          <select className="bo-input" value={s.firstMode} disabled={readOnly} onChange={(e) => onChange({ ...s, firstMode: e.currentTarget.value as ModeId | 'map' })}>
            <option value="orbit">{modeLabel('orbit')}</option>
            <option value="tour">{modeLabel('tour')}</option>
            <option value="motion" disabled={!m.enabled || !motionShots.length}>
              {modeLabel('motion')}
            </option>
            <option value="map">Carte</option>
          </select>
        </label>
        <div className="bo-scn__raccords">
          <Slider label="Durée des raccords" min={0} max={10} step={0.1} unit="s" value={sec(s.blend.durationMs)} readOnly={readOnly} onChange={(v) => patch('blend', { durationMs: ms(v) })} />
          <CutPicker label="Découpe pendant les raccords" value={s.blend.cut} presets={presets} readOnly={readOnly} onChange={(cut) => patch('blend', { cut })} fades={s.blend.cutFade} onFades={(cutFade) => patch('blend', { cutFade })} />
        </div>
      </Section>

      <Section title="Modes" hint="Où se trouve le visiteur ; il en change avec les boutons">
        <Card
          icon={<Icon.move size={15} />}
          tone="control"
          title={modeLabel('orbit')}
          summary={`Orbite · inactivité : ${o.idle.action === 'none' ? 'rien' : o.idle.action === 'rotate' ? `rotation après ${fmtS(o.idle.afterMs)}` : `boucle après ${fmtS(o.idle.afterMs)}`}`}
        >
          <div className="bo-scn__sub">
            <b>Vue de départ</b>
            <small>Repère D ; aussi le retour en fin de visite</small>
          </div>
          <Slider label="Distance au point de focus" min={1} max={2000} step={1} value={o.start.distance} readOnly={readOnly} onChange={(distance) => patch('orbit', { start: { ...o.start, distance } })} />
          <Slider label="Direction (azimut)" min={-180} max={360} step={1} unit="°" value={o.start.azimuthDeg} readOnly={readOnly} onChange={(azimuthDeg) => patch('orbit', { start: { ...o.start, azimuthDeg } })} />
          <Slider label="Hauteur (élévation)" min={-89} max={89} step={1} unit="°" value={o.start.elevationDeg} readOnly={readOnly} onChange={(elevationDeg) => patch('orbit', { start: { ...o.start, elevationDeg } })} />
          <div className="bo-scn__bar">
            <Button icon={<Icon.camera size={15} />} disabled={readOnly || !viewer} title="Vue de départ = position actuelle de la caméra autour du focus" onClick={() => viewer && patch('orbit', { start: viewer.view.orbitStart() })}>
              Depuis la caméra
            </Button>
            <Button icon={<Icon.eye size={15} />} disabled={!viewer} onClick={() => viewer?.scenario.goHome()}>
              Aperçu
            </Button>
          </div>
          <Slider label="Distance minimale (zoom)" min={0.5} max={500} step={0.5} value={o.minDistance} readOnly={readOnly} onChange={(minDistance) => patch('orbit', { minDistance })} />
          <Slider label="Distance maximale (zoom)" min={5} max={5000} step={5} value={o.maxDistance} readOnly={readOnly} onChange={(maxDistance) => patch('orbit', { maxDistance })} />
          <div className="bo-scn__sub">
            <b>Sans interaction</b>
          </div>
          <Seg
            value={o.idle.action}
            readOnly={readOnly}
            onChange={(action) => patch('orbit', { idle: { ...o.idle, action } })}
            options={[
              { value: 'none', label: 'Rien' },
              { value: 'rotate', label: 'Rotation' },
              { value: 'loop', label: 'Boucle d’attente', disabled: !loopOk, title: loopOk ? undefined : 'Activez une boucle d’attente avec au moins un plan de 2 points' },
            ]}
          />
          {o.idle.action !== 'none' && <Slider label="Après" min={1} max={120} step={0.5} unit="s" value={sec(o.idle.afterMs)} readOnly={readOnly} onChange={(v) => patch('orbit', { idle: { ...o.idle, afterMs: ms(v) } })} />}
          {o.idle.action === 'rotate' && <Slider label="Vitesse de rotation" min={0.05} max={5} step={0.05} unit={null} value={o.autoRotateSpeed} readOnly={readOnly} onChange={(autoRotateSpeed) => patch('orbit', { autoRotateSpeed })} />}
          <div className="bo-scn__sub">
            <b>Clic sur la scène</b>
            <small>Le point de focus glisse à l’endroit cliqué (à sa hauteur), la caméra avec lui.</small>
          </div>
          <label className="bo-check">
            <input
              type="checkbox"
              disabled={readOnly}
              checked={o.clickMove?.enabled ?? true}
              onChange={(e) => patch('orbit', { clickMove: { ...(o.clickMove ?? { durationMs: 1200, ease: 'inOut' }), enabled: e.currentTarget.checked } })}
            />{' '}
            Déplacer le point de focus au clic
          </label>
          {(o.clickMove?.enabled ?? true) && (
            <label className="bo-check">
              <input
                type="checkbox"
                disabled={readOnly}
                checked={o.clickMove?.arrow !== false}
                onChange={(e) => patch('orbit', { clickMove: { ...(o.clickMove ?? { enabled: true, durationMs: 1200, ease: 'inOut' }), arrow: e.currentTarget.checked ? undefined : false } })}
              />{' '}
              Flèche au point visé (icône, taille et contour : Interface › Vue extérieure)
            </label>
          )}
          {(o.clickMove?.enabled ?? true) && (
            <>
              <Slider label="Durée du déplacement" min={0.2} max={6} step={0.1} unit="s" value={sec(o.clickMove?.durationMs ?? 1200)} readOnly={readOnly} onChange={(v) => patch('orbit', { clickMove: { enabled: true, ease: o.clickMove?.ease ?? 'inOut', durationMs: ms(v) } })} />
              <Seg
                value={o.clickMove?.ease ?? 'inOut'}
                readOnly={readOnly}
                onChange={(ease) => patch('orbit', { clickMove: { enabled: true, durationMs: o.clickMove?.durationMs ?? 1200, ease } })}
                options={[
                  { value: 'inOut', label: 'Douce' },
                  { value: 'out', label: 'Freinée' },
                  { value: 'in', label: 'Accélérée' },
                  { value: 'linear', label: 'Constante' },
                ]}
              />
            </>
          )}
          <CutPicker label="Découpe" value={o.cut} presets={presets} readOnly={readOnly} onChange={(cut) => patch('orbit', { cut })} />
        </Card>
        <Card icon={<Icon.route size={15} />} tone="tour" title={modeLabel('tour')} summary={`Bouton « Visite guidée » · ${works.length} œuvre${works.length > 1 ? 's' : ''}`}>
          <label className="bo-cut__row">
            <span>Œuvre de départ (en arrivant par l’accueil)</span>
            <select className="bo-input" value={s.tour.startWork} disabled={readOnly} onChange={(e) => patch('tour', { startWork: Number(e.currentTarget.value) })}>
              {works.map((w, k) => (
                <option key={k} value={k}>
                  {k + 1}. {w}
                </option>
              ))}
            </select>
          </label>
          <CutPicker label="Découpe sur une œuvre" value={s.tour.workCut} presets={presets} readOnly={readOnly} onChange={(workCut) => patch('tour', { workCut })} />
          <CutPicker
            label="Découpe entre deux œuvres"
            value={s.tour.transitCut}
            presets={presets}
            readOnly={readOnly}
            onChange={(transitCut) => patch('tour', { transitCut })}
            fades={s.tour.transitFade}
            onFades={(transitFade) => patch('tour', { transitFade })}
          />
          <p className="bo-scn__help">Les œuvres et leurs parcours se règlent dans l’onglet Œuvres.</p>
        </Card>
        <Card
          icon={<Icon.camera size={15} />}
          tone="loop"
          title={modeLabel('motion')}
          summary={m.enabled ? `${m.zones.length > 1 ? `${m.zones.length} zones · ` : ''}${allShots.length} plan${allShots.length > 1 ? 's' : ''}${m.repeat ? ' · en boucle' : ''}` : 'Désactivé'}
          enabled={m.enabled}
          onToggle={(enabled) => patch('motion', { enabled })}
          readOnly={readOnly}
        >
          <p className="bo-scn__help">
            Une suite de plans de caméra : chaque plan est un chemin parcouru du premier au dernier point, à la vitesse et selon la courbe choisies ; d’un plan à
            l’autre, la caméra coupe (cut) ou fait un raccord doux. Le visiteur le lance avec le bouton « Parcours animé » de la vue extérieure.
          </p>
          <CutPicker label="Découpe du parcours (tous ses plans)" value={m.cut ?? []} presets={presets} readOnly={readOnly} onChange={(cut) => patch('motion', { cut })} />
          <ZoneList motion={m} readOnly={readOnly} onChange={(v) => patch('motion', v)} />
          {zone && (
            <>
              <div className="bo-scn__sub">
                <b>Plans de « {zone.name || 'zone sans nom'} »</b>
                <small>Joués par l’aperçu ; les autres zones ont leurs propres plans.</small>
              </div>
              <ZonePicker motion={m} />
              <ShotList key={zone.id} kind="motion" shots={zone.shots} readOnly={readOnly} onChange={(shots) => patch('motion', withZone(m, zone.id, { shots }))} renderCut={cutOfShot('du parcours')} />
            </>
          )}
          <p className="bo-scn__help">Entrée et sortie du parcours (durée, découpes, orientation) : section Transitions, plus bas.</p>
          <Switch
            label="Flou de profondeur pendant le parcours"
            hint="Désactivé : image nette pendant le parcours (le flou revient en douceur en le quittant)"
            value={!!m.dof}
            readOnly={readOnly}
            onChange={(dof) => patch('motion', { dof })}
          />
          <Switch label="Rejouer en boucle" hint="Sinon, retour à la vue extérieure après le dernier plan" value={m.repeat} readOnly={readOnly} onChange={(repeat) => patch('motion', { repeat })} />
          <Switch label="Regard libre au toucher" hint="Glisser fait regarder autour ; le parcours reprend avec le bouton ou après le délai" value={m.interruptible} readOnly={readOnly} onChange={(interruptible) => patch('motion', { interruptible })} />
          {m.interruptible && (
            <Slider label="Reprise automatique après" min={1} max={30} step={0.5} unit="s" value={sec(m.resumeMs)} readOnly={readOnly} onChange={(v) => patch('motion', { resumeMs: ms(v) })} />
          )}
          <p className="bo-scn__help">Boutons de l’écran, timeline et pastilles : onglet Interface › Parcours animé.</p>
        </Card>
        <WalkCard walk={s.walk} readOnly={readOnly} onChange={(walk) => onChange({ ...s, walk })} />
        <MapModeCard map={s.map} readOnly={readOnly} onChange={(map) => onChange({ ...s, map })} />
        {MODES.filter((x) => x.soon).map((x) => (
          <Card key={x.id} icon={<Icon.fly size={15} />} tone="soon" title={x.label} summary="Bientôt" soon enabled={false} />
        ))}
      </Section>

      <Section title="Transitions" hint="D’un mode à l’autre : découpes du départ et de l’arrivée, orientation de la caméra">
        {TRANSITIONS.map((tr) => {
          const t = s.transitions[tr.id] ?? newTransition();
          const ranges = defaultRanges(tr.id);
          const ps = tr.id === 'orbit>tour' || tr.id === 'tour>orbit' ? (tr.id as PassageId) : null;
          const v = ps ? s.passages[ps] : null;
          const motionSide = tr.from === 'motion' || tr.to === 'motion';
          const off = motionSide && (!m.enabled || !motionShots.length);
          // Durée propre à la transition ; sans réglage : l'ancienne durée commune.
          const shared = motionSide && tr.to !== 'tour' ? m.transition.durationMs : tr.to === 'tour' ? (tourEnterS ?? 3) * 1000 : (tourExitS ?? 3) * 1000;
          const dur = t.durationMs ?? shared;
          const outs = modeCuts(tr.from);
          const ins = modeCuts(tr.to);
          // Sphères autour de la caméra : plage du trajet où aucune n'est active (la caméra
          // peut alors traverser un mur, coupé net par l'objectif).
          const isSph = (id: string) => presets.find((p) => p.id === id)?.kind === 'sphere';
          const sOut = outs.filter(isSph);
          const sIn = ins.filter(isSph);
          const outEnd = sOut.length ? Math.max(...sOut.map((id) => (sIn.includes(id) ? 1 : (t.outRange[id] ?? ranges.out)[1]))) : 0;
          const inStart = sIn.length ? Math.min(...sIn.map((id) => (sOut.includes(id) ? 0 : (t.inRange[id] ?? ranges.in)[0]))) : 1;
          const gap = (sOut.length || sIn.length) && inStart - outEnd > 0.02 ? [outEnd, inStart] : null;
          return (
            <Card
              key={tr.id}
              icon={<Icon.arrowRight size={15} />}
              tone="path"
              title={`${modeLabel(tr.from)} → ${modeLabel(tr.to)}`}
              summary={off ? 'Parcours animé désactivé' : `${tr.hint} · ${v?.kind === 'path' ? `trajet ${v.waypoints.length} point${v.waypoints.length > 1 ? 's' : ''}, ` : ''}${fmtS(dur)}`}
            >
              {v && ps && (
                <>
                  <Seg
                    value={v.kind}
                    readOnly={readOnly}
                    onChange={(kind) => setPassage(ps, { kind })}
                    options={[
                      { value: 'direct', label: 'Direct' },
                      { value: 'path', label: 'Trajet' },
                    ]}
                  />
                  {v.kind === 'path' && (
                    <>
                      <Slider label="Durée du trajet" min={0.5} max={30} step={0.1} unit="s" value={sec(v.durationMs)} readOnly={readOnly} onChange={(x) => setPassage(ps, { durationMs: ms(x) })} />
                      <p className="bo-scn__help">
                        Le trajet part de la caméra, passe par ces points
                        {ps === 'tour>orbit' ? ' et arrive sur la vue de départ (repère D).' : ', puis la visite entre vers l’œuvre choisie.'}
                      </p>
                      <Waypoints id={ps} waypoints={v.waypoints} look={v.look} endsOnNext={ps === 'tour>orbit'} readOnly={readOnly} onChange={(x) => setPassage(ps, x)} />
                      <CutPicker label="Découpe pendant le trajet" value={v.cut} presets={presets} readOnly={readOnly} onChange={(cut) => setPassage(ps, { cut })} fades={v.cutFade} onFades={(cutFade) => setPassage(ps, { cutFade })} />
                    </>
                  )}
                </>
              )}
              <Slider
                label={v?.kind === 'path' && tr.to === 'tour' ? 'Durée de cette transition (entrée vers l’œuvre, après le trajet)' : 'Durée de cette transition'}
                min={0.5}
                max={15}
                step={0.1}
                unit="s"
                value={sec(dur)}
                readOnly={readOnly}
                onChange={(x) => setTransition(tr.id, { durationMs: ms(x) })}
              />
              <div className="bo-cutpick">
                <span>Orientation de la caméra</span>
                <small className="bo-scn__hint">
                  La position suit le trajet ; l’orientation, elle, ne passe de celle du départ à celle de l’arrivée qu’entre ces deux moments (en % de la durée : 0 %
                  au départ, 100 % à l’arrivée). Avant, la caméra garde sa direction ; après, elle vise l’arrivée.
                </small>
                <TurnRange value={t.turn ?? DEFAULT_TURN} readOnly={readOnly} onChange={(turn) => setTransition(tr.id, { turn })} />
              </div>
              <div className="bo-cutpick">
                <span>Découpes</span>
                <small className="bo-scn__hint">
                  Seules les découpes des deux modes concernés existent ici : celles du départ s’effacent, celles de l’arrivée apparaissent, chacune sur sa plage (en %
                  de la durée de la transition : 0 % = son tout début). Une forme présente des deux côtés reste. Une sphère plus grande à l’arrivée prend le relais
                  dès son début.
                </small>
                <b className="bo-fades__from">Départ : {CUT_OF[tr.from]}</b>
                {outs.length ? (
                  <RangeRows ids={outs} ranges={t.outRange} fallback={ranges.out} presets={presets} readOnly={readOnly} onRanges={(outRange) => setTransition(tr.id, { outRange })} />
                ) : (
                  <small className="bo-scn__hint">Aucune découpe : rien à effacer.</small>
                )}
                <b className="bo-fades__from">Arrivée : {CUT_OF[tr.to]}</b>
                {ins.length ? (
                  <RangeRows ids={ins} ranges={t.inRange} fallback={ranges.in} verb="apparaît de" presets={presets} readOnly={readOnly} onRanges={(inRange) => setTransition(tr.id, { inRange })} />
                ) : (
                  <small className="bo-scn__hint">Aucune découpe : rien à faire apparaître.</small>
                )}
              </div>
              {gap && (
                <p className="bo-scn__warn">
                  De {Math.round(gap[0] * 100)} % à {Math.round(gap[1] * 100)} % de la transition, aucune sphère n’entoure la caméra : si elle passe un mur à ce
                  moment, elle le traverse (coupure nette à l’écran). Faites commencer une sphère d’arrivée plus tôt, ou finir celle du départ plus tard.
                </p>
              )}
              <div className="bo-scn__bar">
                <Button icon={<Icon.play size={15} />} disabled={!viewer || off} onClick={() => viewer?.scenario.playTransition(tr.id)}>
                  Jouer cette transition
                </Button>
              </div>
            </Card>
          );
        })}
        {(['enter', 'exit'] as const).map((k) => {
          const w = { ...DEFAULT_WALK, ...s.walk };
          const t = w[k] as NonNullable<WalkMode['exit']> | undefined;
          const dur = t?.durationMs ?? s.blend.durationMs;
          const set = (v: Partial<NonNullable<WalkMode['exit']>>) => onChange({ ...s, walk: { ...w, [k]: { durationMs: dur, ...t, ...v } } });
          const exit = k === 'exit';
          return (
            <Card
              key={k}
              icon={<Icon.arrowRight size={15} />}
              tone="path"
              title={exit ? `${modeLabel('walk' as ModeId)} → ${modeLabel('orbit')}` : `${modeLabel('orbit')} → ${modeLabel('walk' as ModeId)}`}
              summary={`${exit ? 'Bouton « Vue aérienne »' : 'Bouton « Au sol », bonhomme déposé'} · ${fmtS(dur)}${exit && t?.arrival === 'here' ? ' · au-dessus de l’endroit quitté' : ''}`}
            >
              {!w.enabled && <p className="bo-scn__warn">La vue au sol est désactivée.</p>}
              {exit && (
                <>
                  <span className="bo-field__label">Arrivée</span>
                  <Seg
                    value={t?.arrival ?? 'home'}
                    readOnly={readOnly}
                    onChange={(arrival) => set({ arrival })}
                    options={[
                      { value: 'home', label: 'Vue de départ' },
                      { value: 'here', label: 'Au-dessus de l’endroit quitté' },
                    ]}
                  />
                  <small className="bo-scn__hint">
                    {t?.arrival === 'here'
                      ? 'La caméra remonte au-dessus du point où l’on était au sol, à la distance et sous l’angle de la vue de départ ; la vue extérieure tourne ensuite autour de ce point.'
                      : 'La caméra retourne à la vue de départ de la vue extérieure (repère D).'}
                  </small>
                </>
              )}
              <Slider label="Durée de cette transition" min={0.2} max={15} step={0.1} unit="s" value={sec(dur)} readOnly={readOnly} onChange={(x) => set({ durationMs: ms(x) })} />
              <span className="bo-field__label">Courbe de vitesse</span>
              <Seg
                value={t?.ease ?? 'inOut'}
                readOnly={readOnly}
                onChange={(ease) => set({ ease })}
                options={[
                  { value: 'inOut', label: 'Douce' },
                  { value: 'out', label: 'Freinée' },
                  { value: 'in', label: 'Accélérée' },
                  { value: 'linear', label: 'Constante' },
                ]}
              />
              <div className="bo-cutpick">
                <span>Orientation de la caméra</span>
                <small className="bo-scn__hint">
                  {exit
                    ? 'Entre ces deux moments (en % de la durée), la caméra passe du regard au sol à celui de la vue extérieure.'
                    : 'Entre ces deux moments (en % de la durée), la caméra passe de la vue extérieure au regard au sol.'}
                </small>
                <TurnRange value={t?.turn ?? DEFAULT_TURN} readOnly={readOnly} onChange={(turn) => set({ turn })} />
              </div>
              {!exit && <RevealFields walk={w} readOnly={readOnly} onChange={(reveal) => onChange({ ...s, walk: { ...w, reveal } })} />}
              <div className="bo-scn__bar">
                <Button
                  icon={<Icon.play size={15} />}
                  disabled={!viewer || !w.enabled}
                  title={exit ? 'Remonter depuis la vue au sol (il faut y être)' : 'Descendre au sol dans l’aperçu'}
                  onClick={() => (exit ? viewer?.walk.active && viewer.walk.leave() : !viewer?.walk.active && viewer?.walk.enter())}
                >
                  Jouer cette transition
                </Button>
              </div>
              {!t && <small className="bo-scn__hint">Sans réglage : le raccord commun de l’accueil ({fmtS(s.blend.durationMs)}), courbe douce.</small>}
            </Card>
          );
        })}
      </Section>
    </div>
  );
}

export const scenarioField: CustomField<S> = {
  type: 'custom',
  label: 'Scénario',
  render: ({ value, onChange, readOnly }) => <ScenarioUI value={value} onChange={onChange} readOnly={readOnly} />,
};

/**
 * Réglages de la vue de contrôle (orbite, vol libre), dans le menu du rouage de la barre
 * de l'aperçu. Découpe et vitesse : préférences d'édition de ce navigateur (jamais publiées).
 */
export function ObserverSettings() {
  const dispatch = usePuck((st) => st.dispatch);
  const cutaway = usePuck((st) => st.appState.data.root?.props?.cutaway) as { presets?: CutPreset[] } | undefined;
  const orbitCut = usePuck((st) => st.appState.data.root?.props?.observerCut) as string[] | undefined;
  const flySpeed = usePuck((st) => st.appState.data.root?.props?.flySpeed) as number | undefined;
  const flyCut = usePuck((st) => st.appState.data.root?.props?.observerCutFly) as string[] | undefined;
  const presets = useMemo(() => cutaway?.presets ?? [], [cutaway]);
  const setProp = (key: string, v: unknown) =>
    dispatch({ type: 'setData', data: (prev) => ({ ...prev, root: { ...prev.root, props: { ...(prev.root?.props ?? {}), [key]: v } } }) });
  return (
    <div className="bo-observer__body">
      <p>
        « Orbite » et « Vol libre » regardent l’expérience de l’extérieur : elle continue (sa caméra est dessinée en orange) et ses boutons restent actifs.
        « Expérience » revient à la vue du visiteur. Ces réglages restent dans ce navigateur et ne sont pas publiés.
      </p>
      <div className="bo-observer__mode">
        <b>
          <Icon.rotate size={14} /> Orbite
        </b>
        <small>On tourne autour d’un point : un cylindre ouvre les murs entre la caméra et ce point.</small>
        <CutPicker label="Découpe" value={orbitCut ?? []} presets={presets} onChange={(ids) => setProp('observerCut', ids)} />
      </div>
      <div className="bo-observer__mode">
        <b>
          <Icon.fly size={14} /> Vol libre
        </b>
        <small>On traverse la scène : une sphère autour de la caméra efface murs et piliers. ZQSD pour avancer, A / E : bas / haut, Maj : vite.</small>
        <CutPicker label="Découpe" value={flyCut ?? []} presets={presets} onChange={(ids) => setProp('observerCutFly', ids)} />
        <Slider label="Vitesse (aussi à la molette)" min={0.2} max={30} step={0.1} unit="m/s" value={flySpeed ?? 3} onChange={(v) => setProp('flySpeed', v)} />
      </div>
    </div>
  );
}

/** Champ conservé pour la clé `observerCut` ; réglé depuis la barre de l'aperçu. */
export const observerCutField: CustomField<string[]> = {
  type: 'custom',
  label: 'Vue de contrôle',
  render: () => <></>,
};
