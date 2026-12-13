import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { DEFAULT_SCAN_LIMITS, IDENTITY, isGlb, isSplat, isTiled, type RenderMode, NEUTRAL_COLOR, type MaterialDef, type ScanLimits, type TiledObject, type ObjectColor, type ObjectShadow, type ObjectTransform, type SceneObject } from '../viewer/config/scene-model';
import type { CutPreset, Vec3 } from '../viewer/config/types';
import { createUsePuck } from '@puckeditor/core';
import { bridge, useViewer } from './bridge';
import { Icon } from './icons';
import { Inspect } from './inspector';
import { Button, XYZ } from './tourFields';
import { Slider } from './fields';
import { NavZones } from './NavZones';
import { useSelectedObject } from './selectionStore';
import { EDITOR_TAB } from './tabs';
import { ObjectRange } from './ObjectRange';
import { WorksSync } from './WorksSync';
import { ProjectFiles } from './ProjectFiles';
import { ColorField, LightingSection } from './LightingPanel';
import { saveStructure, setStructure, useStructure } from './structureStore';
import { liveValues, TimelineDrive, useHour } from './timelineDrive';

/**
 * Onglet « Objets 3D » (administration complète, en local) : outliner des objets de
 * la scène, inspecteur de l'objet sélectionné, éditeur de matériaux. Modifie la
 * STRUCTURE (scene.json) — jamais publiée par l'espace client.
 *
 * En direct dans l'aperçu : visibilité, placement (gizmo), surlignage. Les options de
 * matériau et l'affectation des matériaux s'appliquent à l'enregistrement (l'aperçu
 * se recharge avec la nouvelle structure).
 */

type Materials = Record<string, MaterialDef>;
const usePuck = createUsePuck();


function Toggle({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="bo-field bo-switch">
      <span className="bo-switch__text">
        <span className="bo-field__label">{label}</span>
        {hint && <span className="bo-field__hint">{hint}</span>}
      </span>
      <input type="checkbox" role="switch" checked={checked} onChange={(e) => onChange(e.currentTarget.checked)} />
      <span className="bo-switch__track" aria-hidden="true" />
    </label>
  );
}

/**
 * Formes de découpe auxquelles réagit un matériau (bibliothèque de l'onglet Rendu) :
 * toutes, ou une sélection (ex. la ville réagit à la sphère mais pas au cylindre).
 */
function CutSubscription({ value, onChange }: { value: string[] | undefined; onChange: (v: string[] | undefined) => void }) {
  const cutaway = usePuck((st) => st.appState.data.root?.props?.cutaway) as { presets?: CutPreset[] } | undefined;
  const presets = cutaway?.presets ?? [];
  const all = value === undefined;
  return (
    <div className="bo-cutpick bo-cutpick--material">
      <Toggle label="Réagit à toutes les formes de découpe" hint="Sinon, choisissez lesquelles" checked={all} onChange={(v) => onChange(v ? undefined : presets.map((p) => p.id))} />
      {!all && (
        <div>
          {presets.map((p) => {
            const on = value.includes(p.id);
            return (
              <button key={p.id} type="button" className={`bo-cutchip${on ? ' is-on' : ''}`} aria-pressed={on} onClick={() => onChange(on ? value.filter((x) => x !== p.id) : [...value, p.id])}>
                <span className={`bo-cutdot bo-cutdot--${p.kind}`} aria-hidden="true" />
                {p.name}
              </button>
            );
          })}
          {value.length === 0 && <small className="bo-scn__hint">Aucune : ce matériau n’est jamais découpé.</small>}
        </div>
      )}
    </div>
  );
}

/**
 * Section repliable des panneaux Scène et Éditeur : un clic sur le titre l'ouvre ou la ferme ;
 * l'état est gardé par ce navigateur (clé : le titre).
 */
export function Section({
  title,
  icon,
  children,
  actions,
  defaultOpen = true,
  keepMounted = false,
}: {
  title: string;
  icon: ReactNode;
  children: ReactNode;
  actions?: ReactNode;
  defaultOpen?: boolean;
  /** Contenu gardé actif une fois replié (masqué seulement) : il pilote la vue 3D (carte…). */
  keepMounted?: boolean;
}) {
  const key = `immersive-app:section:${title}`;
  const [open, setOpen] = useState(() => {
    try {
      const v = localStorage.getItem(key);
      return v === null ? defaultOpen : v === '1';
    } catch {
      return defaultOpen;
    }
  });
  const toggle = () =>
    setOpen((o) => {
      try {
        localStorage.setItem(key, o ? '0' : '1');
      } catch {
        // préférence non gardée
      }
      return !o;
    });
  return (
    <section className={`bo-section${open ? '' : ' is-closed'}`}>
      <header className="bo-section__head">
        <button type="button" className="bo-section__title" aria-expanded={open} onClick={toggle}>
          <span className="bo-section__chevron" aria-hidden="true">
            {open ? <Icon.chevronDown size={14} /> : <Icon.chevronRight size={14} />}
          </span>
          {icon}
          {title}
        </button>
        {open && actions}
      </header>
      {keepMounted ? <div hidden={!open}>{children}</div> : open && children}
    </section>
  );
}

/**
 * Couleur commune d'une famille de matériaux (clay : maquettes, scan : photogrammétrie),
 * réglée ici depuis le matériau (anciennement onglet Rendu). Mêmes valeurs qu'avant, dans
 * content.json (publiées avec le contenu) ; la couleur propre de chaque objet s'y ajoute.
 */
const GRADE_SLIDERS = {
  clay: [
    { key: 'clayHue', label: 'Teinte', min: -180, max: 180, step: 1, unit: '°', def: 0 },
    { key: 'claySaturation', label: 'Saturation', min: 0, max: 2, step: 0.01, unit: null, def: 1 },
    { key: 'clayContrast', label: 'Contraste', min: 0, max: 2, step: 0.01, unit: null, def: 1 },
    { key: 'clayBrightness', label: 'Luminosité', min: -0.5, max: 0.5, step: 0.01, unit: null, def: 0 },
    { key: 'clayGamma', label: 'Gamma', min: 0.2, max: 3, step: 0.01, unit: null, def: 1 },
  ],
  scan: [
    { key: 'scanSaturation', label: 'Saturation', min: 0, max: 2, step: 0.01, unit: null, def: 1 },
    { key: 'scanContrast', label: 'Contraste', min: 0.5, max: 2, step: 0.01, unit: null, def: 1 },
    { key: 'scanShadows', label: 'Ombres (déboucher / assombrir)', min: -1, max: 1, step: 0.01, unit: null, def: 0 },
    { key: 'scanHighlights', label: 'Hautes lumières', min: -1, max: 1, step: 0.01, unit: null, def: 0 },
  ],
} as const;

function GradeFamily({ family, count }: { family: 'clay' | 'scan'; count: number }) {
  const props = usePuck((st) => st.appState.data.root?.props) as Record<string, unknown> | undefined;
  const dispatch = usePuck((st) => st.dispatch);
  const set = (key: string, value: number) =>
    dispatch({
      type: 'setData',
      recordHistory: true,
      data: (prev) => ({ ...prev, root: { ...prev.root, props: { ...(prev.root?.props ?? {}), [key]: value } } }),
    });
  return (
    <div className="bo-field">
      <span className="bo-field__hint">
        Commune aux {count} matériau{count > 1 ? 'x' : ''} « {family === 'clay' ? 'maquettes (clay)' : 'scan'} » ; la couleur propre de chaque objet s’y ajoute.
        Enregistrée avec le contenu (Publier).
      </span>
      {GRADE_SLIDERS[family].map((g) => (
        <Slider
          key={g.key}
          label={g.label}
          min={g.min}
          max={g.max}
          step={g.step}
          unit={g.unit}
          value={Number(props?.[g.key] ?? g.def)}
          onChange={(v) => set(g.key, v)}
        />
      ))}
    </div>
  );
}

const COLOR_SLIDERS: { key: keyof ObjectColor; label: string; min: number; max: number; step: number; unit: string | null }[] = [
  { key: 'hue', label: 'Teinte', min: -180, max: 180, step: 1, unit: '°' },
  { key: 'saturation', label: 'Saturation', min: 0, max: 2, step: 0.01, unit: null },
  { key: 'contrast', label: 'Contraste', min: 0, max: 2, step: 0.01, unit: null },
  { key: 'brightness', label: 'Luminosité', min: -0.5, max: 0.5, step: 0.01, unit: null },
  { key: 'gamma', label: 'Gamma', min: 0.2, max: 3, step: 0.01, unit: null },
  { key: 'shadows', label: 'Ombres (déboucher / assombrir)', min: -1, max: 1, step: 0.01, unit: null },
  { key: 'highlights', label: 'Hautes lumières', min: -1, max: 1, step: 0.01, unit: null },
];

/**
 * Réglage colorimétrique propre à un objet, en plus de celui de son matériau (onglet
 * Rendu : clay ou scan). Visible tout de suite ; enregistré avec la structure.
 */
function ColorSection({ object, disabled, onChange }: { object: SceneObject; disabled: boolean; onChange: (c: ObjectColor | undefined) => void }) {
  const c = { ...NEUTRAL_COLOR, ...object.color };
  const changed = !!object.color && Object.entries(object.color).some(([k, v]) => v !== NEUTRAL_COLOR[k as keyof ObjectColor]);
  const set = (k: keyof ObjectColor, v: number) => {
    const next = { ...object.color, [k]: v };
    // Valeurs neutres retirées : un objet sans réglage n'a pas de clé « color ».
    const clean = Object.fromEntries(Object.entries(next).filter(([key, x]) => x !== NEUTRAL_COLOR[key as keyof ObjectColor])) as ObjectColor;
    onChange(Object.keys(clean).length ? clean : undefined);
  };
  return (
    <div className="bo-field bo-objcolor">
      <span className="bo-field__row">
        <span className="bo-field__label">Couleur de l’objet</span>
        <Button variant="ghost" icon={<Icon.undo size={14} />} disabled={disabled || !changed} title="Revenir aux valeurs neutres" onClick={() => onChange(undefined)}>
          Neutre
        </Button>
      </span>
      {disabled ? (
        <span className="bo-field__hint">Remplissage de coupe : couleur unie réglée dans Rendu › Découpes.</span>
      ) : (
        <>
          <span className="bo-field__hint">S’ajoute au réglage de son matériau (Rendu › couleur clay ou scan) ; seul cet objet change.</span>
          {COLOR_SLIDERS.map((x) => (
            <Slider key={x.key} label={x.label} min={x.min} max={x.max} step={x.step} unit={x.unit} value={c[x.key]} onChange={(v) => set(x.key, v)} />
          ))}
        </>
      )}
    </div>
  );
}

/**
 * Tuiles d'un ensemble tuilé (scan) : mode debug des niveaux (non enregistré) et limites
 * de la définition maximale (enregistrées dans la structure, appliquées tout de suite).
 */
function TilesSection({ object, onChange }: { object: TiledObject; onChange: (lod: TiledObject['lod']) => void }) {
  const viewer = useViewer();
  const [debug, setDebug] = useState(false);
  const [info, setInfo] = useState<ReturnType<NonNullable<typeof viewer>['tiles']['stats']>>(null);
  const cur: ScanLimits = { ...DEFAULT_SCAN_LIMITS, ...object.lod };
  // Debug coupé en quittant l'inspecteur.
  useEffect(() => {
    viewer?.tiles.setDebug(debug);
  }, [viewer, debug]);
  useEffect(() => () => viewer?.tiles.setDebug(false), [viewer]);
  useEffect(() => {
    if (!viewer) return;
    const tick = () => setInfo(viewer.tiles.stats());
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [viewer]);
  const set = <K extends keyof ScanLimits>(k: K, v: ScanLimits[K]) => {
    const lod = { ...object.lod, [k]: v };
    // Valeur par défaut : non enregistrée.
    if (v === DEFAULT_SCAN_LIMITS[k]) delete (lod as Partial<ScanLimits>)[k];
    onChange(lod);
    viewer?.tiles.setLimits({ [k]: v });
  };
  const top = info?.top.level ?? object.lod.maxLevel;
  return (
    <div className="bo-field">
      <span className="bo-field__label">Tuiles</span>
      <Toggle
        label="Debug des tuiles"
        hint={`Noir : tuiles 256 ; blanc : tuiles ${top} (gris entre les deux), niveau écrit au centre. Effets du rendu suspendus pendant le debug.`}
        checked={debug}
        onChange={setDebug}
      />
      {info && (
        <span className="bo-field__hint bo-mono">
          {Object.entries(info.perLevel)
            .map(([l, n]) => `${l} px × ${n}`)
            .join(' · ')}{' '}
          · {info.textureMB} Mo · {info.fps ? `${info.fps} i/s` : '— i/s'}
          <br />
          Tuiles {top} : {info.top.granted} en mémoire · {info.top.wanted} utiles dans la vue
          {info.cap !== null ? ` · plafond ${info.cap}` : ''}
        </span>
      )}
      <Slider label={`Distance des tuiles ${top}`} min={0} max={200} step={1} value={cur.hdDistance} onChange={(v) => set('hdDistance', v)} />
      <span className="bo-field__hint">Au-delà (depuis la surface de la tuile), jamais en {top}. 0 : sans limite (seule la taille à l’écran décide).</span>
      <Slider label={`Nombre maximal de tuiles ${top}`} min={0} max={80} step={1} unit={null} value={cur.hdMax} onChange={(v) => set('hdMax', v)} />
      <span className="bo-field__hint">
        0 : sans limite. Sinon, seules les tuiles visibles y ont droit : d’abord les plus proches (sous la distance de proximité), puis les plus proches
        du centre de l’écran. Les tuiles hors champ redescendent en 256 (rechargées en tournant la tête).
      </span>
      <Slider label="Proximité prioritaire" min={0} max={20} step={0.5} value={cur.nearDistance} onChange={(v) => set('nearDistance', v)} />
      <Toggle
        label="Ajuster selon les images par seconde"
        hint="Mesure les i/s toutes les 2 s : en dessous de la cible, moins de tuiles en définition maximale ; avec de la marge, une de plus"
        checked={cur.autoFps}
        onChange={(v) => set('autoFps', v)}
      />
      {cur.autoFps && (
        <>
          <Slider label="Images par seconde visées" min={15} max={60} step={1} unit={null} value={cur.fpsTarget} onChange={(v) => set('fpsTarget', v)} />
          <Slider label="Minimum de tuiles en définition maximale" min={0} max={20} step={1} unit={null} value={cur.hdMin} onChange={(v) => set('hdMin', v)} />
          <span className="bo-field__hint">
            Les tuiles pèsent surtout sur la mémoire, peu sur les i/s : si l’image est lente pour une autre raison (ombre, ciel), l’ajustement descend
            jusqu’au minimum sans forcément regagner d’images.
          </span>
        </>
      )}
    </div>
  );
}

/** Ombres du soleil pour un objet : projette, reçoit, percé par les volumes de cull. */
function ShadowSection({ object, onChange }: { object: SceneObject; onChange: (s: ObjectShadow | undefined) => void }) {
  const viewer = useViewer();
  const eff = viewer?.lighting.objectShadow(object.id);
  const lit = eff?.lit ?? false;
  const cur = { cast: eff?.cast ?? lit, receive: eff?.receive ?? lit, cull: eff?.cull ?? true };
  const set = (k: keyof ObjectShadow, v: boolean) => {
    const next = { ...object.shadow, [k]: v };
    // Valeur par défaut (selon le matériau) : non enregistrée.
    const def = { cast: lit, receive: true, cull: true };
    const out = Object.fromEntries(Object.entries(next).filter(([key, x]) => x !== def[key as keyof ObjectShadow])) as ObjectShadow;
    onChange(Object.keys(out).length ? out : undefined);
  };
  return (
    <div className="bo-field">
      <span className="bo-field__label">Ombres du soleil</span>
      <Toggle label="Projette une ombre" hint={lit ? undefined : 'Matériau sans ombrage : désactivé par défaut'} checked={cur.cast} onChange={(v) => set('cast', v)} />
      <Toggle
        label="Reçoit les ombres"
        hint={lit ? 'Ordinateur (VSM) : un objet qui reçoit projette aussi une ombre' : 'Seulement pour un matériau éclairé'}
        checked={lit && cur.receive}
        onChange={(v) => lit && set('receive', v)}
      />
      <Toggle label="Percé par les volumes de cull d’ombre" hint="Ses parties dans un volume ne projettent plus d’ombre" checked={cur.cull} onChange={(v) => set('cull', v)} />
      {!viewer && <span className="bo-field__hint">Aperçu non chargé : valeurs par défaut affichées.</span>}
    </div>
  );
}

/** Icône et libellé d'un objet selon son type. */
const fr = (v: number, d: number) => v.toLocaleString('fr-FR', { maximumFractionDigits: d });
export const kindIcon = (o: SceneObject) => (isTiled(o) ? <Icon.layout size={15} /> : isSplat(o) ? <Icon.splat size={15} /> : <Icon.box size={15} />);
export const kindName = (o: SceneObject) => (isTiled(o) ? 'Ensemble tuilé' : isSplat(o) ? 'Nuage de splats' : 'Objet 3D');

export function StructurePanel() {
  const viewer = useViewer();
  const { state, dirty, status } = useStructure();
  const setState = setStructure;
  useHour();
  const [sel, setSel] = useSelectedObject();
  const dispatch = usePuck((s) => s.dispatch);
  const [mat, setMat] = useState<string | null>(null);
  /** Mode suppression de l'outliner (objets et fichiers 3D) ; objet en attente de confirmation. */
  const [deleting, setDeleting] = useState(false);
  const [confirmDel, setConfirmDel] = useState<string | null>(null);
  const { objects, materials } = state;
  // Mode de rendu : absent = « splat » s'il y a des nuages, sinon « mesh ».
  const hasSplats = objects.some(isSplat);
  const renderMode: RenderMode = state.renderMode ?? (hasSplats ? 'splat' : 'mesh');
  const setRenderMode = (mode: RenderMode) => {
    setState((s) => ({ ...s, renderMode: mode }));
    viewer?.setRenderMode(mode);
  };
  const selected = objects.find((o) => o.id === sel) ?? null;

  const setObjects = (fn: (list: SceneObject[]) => SceneObject[]) => setState((s) => ({ ...s, objects: fn(s.objects) }));
  const patchObject = (id: string, patch: Partial<SceneObject>) =>
    setObjects((list) => list.map((o) => (o.id === id ? ({ ...o, ...patch } as SceneObject) : o)));
  const setMaterials = (fn: (m: Materials) => Materials) => setState((s) => ({ ...s, materials: fn(s.materials) }));

  // Surlignage de l'objet sélectionné ; gizmo retiré au changement de sélection.
  useEffect(() => {
    const ed = viewer?.editor;
    if (!ed) return;
    ed.detachGizmo();
    ed.highlight(sel ? viewer.objects.root(sel) : null);
  }, [viewer, sel]);
  useEffect(
    () => () => {
      viewer?.editor?.detachGizmo();
      viewer?.editor?.highlight(null);
    },
    [viewer],
  );

  // ---- Objets -----------------------------------------------------------------------
  /** Retire l'objet de la structure (enregistrement ensuite) ; ses fichiers restent sur le disque. */
  const removeObject = (id: string) => {
    if (sel === id) setSel(null);
    viewer?.objects.setVisible(id, false);
    setObjects((list) => list.filter((o) => o.id !== id));
    setConfirmDel(null);
  };
  const setVisible = (o: SceneObject, v: boolean) => {
    patchObject(o.id, { visible: v ? undefined : false });
    viewer?.objects.setVisible(o.id, v);
  };
  const usage = useMemo(() => {
    const u: Record<string, number> = {};
    for (const o of objects) u[o.material] = (u[o.material] ?? 0) + 1;
    return u;
  }, [objects]);

  // ---- Matériaux ----------------------------------------------------------------------
  const patchMaterial = (key: string, patch: Partial<MaterialDef>) =>
    setMaterials((m) => ({ ...m, [key]: Object.fromEntries(Object.entries({ ...m[key], ...patch }).filter(([, v]) => v !== undefined && v !== null)) }));
  /** Exposition et auto-illumination : enregistrées et appliquées à chaud dans l'aperçu. */
  const patchLook = (key: string, patch: Pick<MaterialDef, 'exposure' | 'emissive' | 'emissiveIntensity'>) => {
    const next = { ...materials[key], ...patch };
    if (!next.emissive) delete next.emissiveIntensity;
    patchMaterial(key, { ...patch, ...(next.emissive ? {} : { emissiveIntensity: undefined }) });
    viewer?.time.hold();
    viewer?.materials.setLook(key, next);
  };
  const renameMaterial = (from: string, to: string) => {
    const key = to.trim().replace(/[^\w-]+/g, '-');
    if (!key || key === from || materials[key]) return;
    setState((s) => ({
      ...s,
      objects: s.objects.map((o) => (o.material === from ? { ...o, material: key } : o)),
      materials: Object.fromEntries(Object.entries(s.materials).map(([k, v]) => [k === from ? key : k, v])),
    }));
    setMat(key);
  };
  const addMaterial = () => {
    let i = 1;
    while (materials[`materiau-${i}`]) i++;
    const key = `materiau-${i}`;
    setMaterials((m) => ({ ...m, [key]: { unlit: true, mist: true } }));
    setMat(key);
  };

  // ---- Enregistrement (store partagé avec l'onglet Expérience : timelines, heures) ------
  const save = saveStructure;


  const t: ObjectTransform = (selected && !isTiled(selected) && selected.transform) || IDENTITY;
  // Matériau piloté par une timeline : exposition et auto-illumination à l'heure du curseur.
  const live = mat ? liveValues(viewer, `mat:${mat}`, materials[mat]) : null;
  const m = live && live.emissive === '#000000' ? { ...live, emissive: undefined } : live;

  return (
    <div className="bo-structure">
      <Section
        title="Objets"
        icon={<Icon.box size={16} />}
        actions={
          <>
            <span className="bo-field__hint">{objects.length} objets</span>
            <button
              type="button"
              className={`bo-iconbtn${deleting ? ' is-on' : ''}`}
              aria-pressed={deleting}
              title={deleting ? 'Quitter le mode suppression' : 'Mode suppression : retirer des objets, mettre des fichiers 3D à la corbeille'}
              aria-label="Mode suppression"
              onClick={() => {
                setDeleting((d) => !d);
                setConfirmDel(null);
              }}
            >
              <Icon.trash size={15} />
            </button>
          </>
        }
      >
        <div className="bo-field">
          <span className="bo-field__label">Mode de rendu</span>
          <div className="bo-seg bo-seg--block" role="radiogroup">
            {([
              ['mesh', 'Maillages', 'Maillages seuls, tous les effets ; les nuages de splats sont masqués'],
              ['splat', 'Splats + maillages', 'Nuages de splats affichés ; occlusion ambiante, atmosphère, halos et flou de profondeur coupés (réglages gardés)'],
            ] as const).map(([id, name, hint]) => (
              <button key={id} type="button" role="radio" aria-checked={renderMode === id} className={renderMode === id ? 'is-on' : ''} title={hint} onClick={() => setRenderMode(id)}>
                {name}
              </button>
            ))}
          </div>
          <small className="bo-field__hint">{renderMode === 'splat' ? 'Effets qui lisent la profondeur coupés, réglages gardés.' : hasSplats ? 'Nuages de splats masqués.' : 'Aucun nuage de splats dans la scène.'}</small>
        </div>
        <ul className="bo-outliner" role="listbox" aria-label="Objets de la scène">
          {objects.map((o) => (
            <li key={o.id} role="option" aria-selected={o.id === sel} className={`bo-outliner__row${o.id === sel ? ' is-on' : ''}${o.visible === false ? ' is-hidden' : ''}`}>
              <button type="button" className="bo-outliner__main" aria-pressed={o.id === sel} onClick={() => setSel(o.id === sel ? null : o.id)}>
                <span className="bo-outliner__icon">{kindIcon(o)}</span>
                <span className="bo-outliner__name">{o.name || o.id}</span>
                {o.reference && (
                  <span className="bo-tag bo-tag--accent" title="Objet de référence">
                    réf.
                  </span>
                )}
                <span className="bo-tag">{o.material}</span>
              </button>
              <button
                type="button"
                className="bo-outliner__eye"
                aria-label={o.visible === false ? 'Afficher' : 'Masquer'}
                title={o.visible === false ? 'Afficher' : 'Masquer'}
                onClick={() => setVisible(o, o.visible === false)}
              >
                {o.visible === false ? <Icon.close size={15} /> : <Icon.eye size={15} />}
              </button>
              {deleting &&
                (confirmDel === o.id ? (
                  <span className="bo-outliner__confirm">
                    <Button variant="danger" onClick={() => removeObject(o.id)}>
                      Retirer
                    </Button>
                    <button type="button" className="bo-outliner__eye" title="Annuler" aria-label="Annuler" onClick={() => setConfirmDel(null)}>
                      <Icon.close size={15} />
                    </button>
                  </span>
                ) : (
                  <button type="button" className="bo-outliner__eye bo-outliner__del" title="Retirer cet objet de la scène" aria-label={`Retirer ${o.name || o.id}`} onClick={() => setConfirmDel(o.id)}>
                    <Icon.trash size={15} />
                  </button>
                ))}
            </li>
          ))}
        </ul>
        {deleting && (
          <>
            <span className="bo-field__hint">Retirer un objet l’enlève de la scène (à enregistrer) ; ses fichiers restent dans la liste ci-dessous, à mettre à la corbeille ensuite.</span>
            <ProjectFiles />
          </>
        )}
      </Section>

      {selected && (
        <Inspect
          id={`obj:${selected.id}`}
          open
          close={() => setSel((x) => (x === selected.id ? null : x))}
          title={selected.name || selected.id}
          subtitle={`${kindName(selected)} · matériau ${selected.material}`}
          icon={kindIcon(selected)}
        >
          <div className="bo-inspector">
            <label className="bo-field">
              <span className="bo-field__label">Nom</span>
              <input className="bo-input" value={selected.name ?? ''} onChange={(e) => patchObject(selected.id, { name: e.currentTarget.value })} />
            </label>
            <div className="bo-field">
              <span className="bo-field__label">{isTiled(selected) ? 'Ensemble tuilé (manifeste)' : 'Fichier'}</span>
              <code className="bo-code">{isTiled(selected) ? selected.manifest : selected.file}</code>
            </div>
            <label className="bo-field">
              <span className="bo-field__label">Matériau</span>
              <span style={{ display: 'flex', gap: 6 }}>
                <select className="bo-input" value={selected.material} onChange={(e) => patchObject(selected.id, { material: e.currentTarget.value })}>
                  {Object.keys(materials).map((k) => (
                    <option key={k} value={k}>
                      {k}
                    </option>
                  ))}
                </select>
                <Button icon={<Icon.palette size={15} />} title="Modifier ce matériau" onClick={() => setMat(selected.material)} />
              </span>
            </label>

            {!isTiled(selected) && (
              <div className="bo-field">
                <span className="bo-field__label">Placement et calage</span>
                <small className="bo-field__hint">
                  {t.position.some((v) => v) || t.rotation.some((v) => v) || t.scale.some((v) => v !== 1)
                    ? `Position ${t.position.map((v) => fr(v, 2)).join(' ; ')} · rotation ${t.rotation.map((v) => fr(v, 2)).join(' ; ')}° · échelle ${t.scale.map((v) => fr(v, 3)).join(' ; ')}`
                    : 'À sa place d’origine.'}
                </small>
                <Button icon={<Icon.move size={15} />} onClick={() => dispatch({ type: 'setUi', ui: { fieldTab: EDITOR_TAB } })}>
                  Placer, caler ou trier dans l’Éditeur
                </Button>
              </div>
            )}
            <ObjectRange object={selected} onChange={(patch) => patchObject(selected.id, patch)} />

            <div className="bo-field">
              <span className="bo-field__label">Rôle dans la scène</span>
              <Toggle
                label="Objet de référence"
                hint="Sa boîte donne le centre, le sol et le focus"
                checked={!!selected.reference}
                onChange={(v) => v && setObjects((list) => list.map((o) => ({ ...o, reference: o.id === selected.id ? true : undefined })))}
              />
              <Toggle
                label="Pointage"
                hint="Les boutons « Pointer » (focus, points d’intérêt, points caméra) peuvent viser cet objet ; sinon le rayon le traverse"
                checked={!!selected.pick}
                onChange={(v) => {
                  patchObject(selected.id, { pick: v || undefined });
                  viewer?.objects.setPick(selected.id, v);
                }}
              />
              {isGlb(selected) && (
                <Toggle
                  label="Fusionner les maillages"
                  hint="Plus rapide à afficher ; s'applique à l'enregistrement"
                  checked={!!selected.merge}
                  onChange={(v) => patchObject(selected.id, { merge: v } as Partial<SceneObject>)}
                />
              )}
            </div>
            {isTiled(selected) && (
              <TilesSection
                object={selected}
                onChange={(lod) => patchObject(selected.id, { lod } as Partial<SceneObject>)}
              />
            )}
            <ShadowSection
              object={selected}
              onChange={(shadow) => {
                patchObject(selected.id, { shadow });
                viewer?.lighting.setObjectShadow(selected.id, shadow);
              }}
            />
            <ColorSection
              object={selected}
              disabled={materials[selected.material]?.fill === 'coupe'}
              onChange={(color) => {
                patchObject(selected.id, { color });
                viewer?.objects.setColor(selected.id, color);
              }}
            />
            <div className="bo-field">
              <span className="bo-field__label">Carte</span>
              {(
                [
                  ['views', 'Vues de la carte (plan, murs, plafonds)'],
                  ['plan', 'Calque du plan'],
                  ['minimap', 'Mini-carte de la visite'],
                ] as const
              ).map(([k, label]) => (
                <Toggle
                  key={k}
                  label={label}
                  checked={!!selected.map?.[k]}
                  onChange={(v) => {
                    const map = { ...selected.map, [k]: v || undefined };
                    const clean = Object.fromEntries(Object.entries(map).filter(([, x]) => x));
                    patchObject(selected.id, { map: Object.keys(clean).length ? clean : undefined });
                    viewer?.objects.setMap(selected.id, clean);
                  }}
                />
              ))}
              <span className="bo-field__hint">Plan et vues : visibles tout de suite dans la carte. Mini-carte : redessinée après l’enregistrement.</span>
            </div>
            {dirty && (
              <div className="bo-insp__save">
                <span>Modifications de la structure non enregistrées : elles seront perdues au rechargement.</span>
                <Button variant="primary" icon={<Icon.upload size={15} />} disabled={status?.kind === 'busy'} onClick={save}>
                  Enregistrer la structure
                </Button>
              </div>
            )}
          </div>
        </Inspect>
      )}

      <Section
        title="Matériaux"
        defaultOpen={false}
        icon={<Icon.layout size={16} />}
        actions={
          <Button variant="ghost" icon={<Icon.plus size={15} />} title="Nouveau matériau" onClick={addMaterial} />
        }
      >
        <div className="bo-chips">
          {Object.keys(materials).map((k) => (
            <button key={k} type="button" className={`bo-chip-btn${k === mat ? ' is-on' : ''}`} onClick={() => setMat(k === mat ? null : k)}>
              {k}
              <small>{usage[k] ?? 0}</small>
            </button>
          ))}
        </div>
        {mat && m && (
          <Inspect id={`mat:${mat}`} open close={() => setMat(null)} title={mat} subtitle={`Matériau · utilisé par ${usage[mat] ?? 0} objet${(usage[mat] ?? 0) > 1 ? 's' : ''}`} icon={<Icon.palette size={15} />}>
          <div className="bo-inspector">
            <label className="bo-field">
              <span className="bo-field__label">Nom</span>
              <input
                className="bo-input"
                defaultValue={mat}
                key={mat}
                onBlur={(e) => renameMaterial(mat, e.currentTarget.value)}
                onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()}
              />
            </label>
            <Toggle
              label="Sans ombrage (unlit)"
              hint="Texture affichée telle quelle (éclairage déjà cuit). Décoché : matériau éclairé par l’environnement et les lumières (section Lumières) ; s’applique à l’enregistrement"
              checked={m.unlit !== false}
              onChange={(v) => patchMaterial(mat, { unlit: v })}
            />
            <Toggle label="Double face" checked={!!m.doubleSided} onChange={(v) => patchMaterial(mat, { doubleSided: v || undefined })} />
            <Toggle
              label="Découpe"
              hint="Voir à travers les murs ; faces arrière remplies de la couleur de coupe"
              checked={!!m.cutaway}
              onChange={(v) => patchMaterial(mat, { cutaway: v || undefined, ...(v ? {} : { cuts: undefined }) })}
            />
            {m.cutaway && <CutSubscription value={m.cuts} onChange={(cuts) => patchMaterial(mat, { cuts })} />}
            <Toggle label="Remplissage de coupe" hint="Couleur de coupe unie, sans texture (tranche)" checked={m.fill === 'coupe'} onChange={(v) => patchMaterial(mat, { fill: v ? 'coupe' : undefined })} />
            <Toggle label="Brume" hint="Se fond dans la brume au loin" checked={m.mist !== false} onChange={(v) => patchMaterial(mat, { mist: v })} />
            <Slider label="Exposition" min={0} max={3} step={0.01} unit={null} value={m.exposure ?? 1} onChange={(exposure) => patchLook(mat, { exposure: exposure === 1 ? undefined : exposure })} />
            {m.unlit === false ? (
              <>
                <ColorField
                  label="Auto-illumination"
                  value={m.emissive ?? '#000000'}
                  onChange={(emissive) => patchLook(mat, { emissive: emissive === '#000000' ? undefined : emissive })}
                />
                {m.emissive && (
                  <Slider label="Intensité de l’auto-illumination" min={0} max={5} step={0.01} unit={null} value={m.emissiveIntensity ?? 1} onChange={(emissiveIntensity) => patchLook(mat, { emissiveIntensity })} />
                )}
                <span className="bo-field__hint">
                  La texture émet sa propre lumière, teintée par cette couleur, même sans lumière (vitraux, lanternes). Noir : aucune.
                  Exposition et auto-illumination : visibles tout de suite.
                </span>
              </>
            ) : (
              <span className="bo-field__hint">Exposition visible tout de suite. Auto-illumination : matériaux éclairés seulement.</span>
            )}
            <TimelineDrive target={`mat:${mat}`} label="Exposition et auto-illumination" />
            <label className="bo-field">
              <span className="bo-field__label">Couleurs de la famille</span>
              <select className="bo-input" value={m.grade ?? ''} onChange={(e) => patchMaterial(mat, { grade: (e.currentTarget.value || undefined) as MaterialDef['grade'] })}>
                <option value="">Aucun</option>
                <option value="clay">Maquettes (clay)</option>
                <option value="scan">Scan</option>
              </select>
            </label>
            {m.grade && <GradeFamily family={m.grade} count={Object.values(materials).filter((x) => x.grade === m.grade).length} />}
            <div className="bo-row">
              <span className="bo-field__hint">
                Utilisé par {usage[mat] ?? 0} objet{(usage[mat] ?? 0) > 1 ? 's' : ''}
              </span>
              <span style={{ flex: 1 }} />
              <Button
                variant="ghost"
                icon={<Icon.trash size={15} />}
                title={usage[mat] ? 'Utilisé : impossible de le supprimer' : 'Supprimer ce matériau'}
                disabled={!!usage[mat]}
                onClick={() => {
                  setMaterials((all) => Object.fromEntries(Object.entries(all).filter(([k]) => k !== mat)));
                  setMat(null);
                }}
              />
            </div>
          </div>
          </Inspect>
        )}
      </Section>

      <Section title="Lumières" defaultOpen={false} icon={<Icon.sun size={16} />}>
        <LightingSection lighting={state.lighting} objects={objects.map((o) => ({ id: o.id, name: o.name }))} onChange={(lighting) => setState((s) => ({ ...s, lighting }))} />
      </Section>

      <Section title="Zones de marche" defaultOpen={false} icon={<Icon.route size={16} />}>
        <NavZones navigation={state.navigation} onChange={(navigation) => setState((s) => ({ ...s, navigation }))} />
      </Section>

      <Section title="Œuvres : synchronisation" defaultOpen={false} icon={<Icon.link size={16} />}>
        <WorksSync />
      </Section>

      <div className="bo-savebar">
        {status && <span className={`bo-pill ${status.kind === 'ok' ? 'is-ok' : status.kind === 'error' ? 'is-error' : 'is-busy'}`}>{status.text}</span>}
        {!status && dirty && <span className="bo-pill is-dirty">Structure modifiée</span>}
        <span style={{ flex: 1 }} />
        <Button variant="primary" icon={<Icon.upload size={15} />} disabled={!dirty || status?.kind === 'busy'} onClick={save}>
          Enregistrer la structure
        </Button>
      </div>
      <p className="bo-field__hint" style={{ margin: '0 16px 16px' }}>
        Enregistre scene.json (en local). Les matériaux et la fusion s’appliquent au rechargement de l’aperçu : publie d’abord tes
        modifications de contenu en cours.
      </p>
    </div>
  );
}
