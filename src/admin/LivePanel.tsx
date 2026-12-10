import { createUsePuck } from '@puckeditor/core';
import { useEffect, useRef, useState } from 'react';
import { splatLodOf, type RenderMode } from '../viewer/config/scene-model';
import { useViewer } from './bridge';
import { Slider, Switch } from './fields';
import { Icon } from './icons';
import { SplatLodPanel } from './SplatLodPanel';
import { kindIcon, Section } from './StructurePanel';
import { saveStructure, setStructure, useStructure } from './structureStore';
import { Button } from './tourFields';

const usePuck = createUsePuck();

/** Panneau du mode Live replié ou ouvert : préférence de ce navigateur. */
const OPEN_KEY = 'immersive-app:live-panel';
function loadOpen() {
  try {
    return localStorage.getItem(OPEN_KEY) !== '0';
  } catch {
    return true;
  }
}

/**
 * MODE LIVE (back-office) : panneau flottant à gauche de l'aperçu plein écran, avec les
 * réglages qui changent l'image en direct : rendu des splats (compteur, budget, taille,
 * résolution…), image (exposition, champ de vision, brume, flou), objets affichés et
 * mode de rendu. Repliable ; « Éditeur avancé » revient à la mise en page complète.
 * Contenu (exposition…) : publié avec « Publier » ; structure (splats, objets) : « Enregistrer ».
 */
export function LivePanel({ onExit }: { onExit: () => void }) {
  const [open, setOpen] = useState(loadOpen);
  const toggle = (on: boolean) => {
    setOpen(on);
    try {
      localStorage.setItem(OPEN_KEY, on ? '1' : '0');
    } catch {
      // préférence non gardée
    }
  };

  if (!open) {
    return (
      <button type="button" className="bo-live__fab" onClick={() => toggle(true)} title="Afficher les réglages en direct">
        <Icon.gear size={16} />
        Réglages
      </button>
    );
  }
  return (
    <aside className="bo-live" aria-label="Réglages en direct">
      <div className="bo-live__head">
        <b>Réglages en direct</b>
        <span className="bo-spacer" />
        <button type="button" className="bo-iconbtn" title="Replier le panneau" aria-label="Replier le panneau" onClick={() => toggle(false)}>
          <Icon.chevronLeft size={16} />
        </button>
      </div>
      <div className="bo-live__body">
        <LiveSplats />
        <LiveImage />
        <LiveObjects />
      </div>
      <div className="bo-live__foot">
        <Button icon={<Icon.layout size={15} />} onClick={onExit}>
          Éditeur avancé
        </Button>
      </div>
    </aside>
  );
}

function LiveSplats() {
  const viewer = useViewer();
  if (!viewer?.splats.stats()) return null;
  return (
    <Section title="Rendu des splats" icon={<Icon.scene size={16} />}>
      <SplatLodPanel compact />
    </Section>
  );
}

/** Réglages de contenu (racine Puck) : l'aperçu les applique aussitôt. */
function LiveImage() {
  const dispatch = usePuck((s) => s.dispatch);
  const props = usePuck((s) => (s.appState.data.root?.props ?? {}) as Record<string, unknown>);
  const set = (key: string, value: unknown) =>
    dispatch({ type: 'setData', data: (prev) => ({ ...prev, root: { ...prev.root, props: { ...(prev.root?.props ?? {}), [key]: value } } }) });
  const num = (k: string, d: number) => (typeof props[k] === 'number' ? (props[k] as number) : d);
  return (
    <Section title="Image" icon={<Icon.sun size={16} />} defaultOpen={false}>
      <Slider label="Exposition" min={0.1} max={3} step={0.01} unit={null} value={num('postExposure', 1)} onChange={(v) => set('postExposure', v)} />
      <Slider label="Champ de vision" min={20} max={100} step={1} unit="°" value={num('lensFov', 50)} onChange={(v) => set('lensFov', v)} />
      <Slider label="Brume : début" min={0} max={2000} step={1} value={num('mistStart', 0)} onChange={(v) => set('mistStart', v)} />
      <Slider label="Brume : fin" min={10} max={5000} step={1} value={num('mistEnd', 500)} onChange={(v) => set('mistEnd', v)} />
      <Switch label="Flou de profondeur" value={props.dofEnabled === true} onChange={(v) => set('dofEnabled', v)} />
      <small className="bo-field__hint">Réglages du contenu : enregistrés avec « Publier ».</small>
    </Section>
  );
}

function LiveObjects() {
  const viewer = useViewer();
  const { state, dirty, status } = useStructure();
  const hasSplats = state.objects.some((o) => o.type === 'splat');
  const renderMode: RenderMode = state.renderMode ?? (hasSplats ? 'splat' : 'mesh');
  const setRenderMode = (mode: RenderMode) => {
    setStructure((s) => ({ ...s, renderMode: mode }));
    viewer?.setRenderMode(mode);
  };
  const setVisible = (id: string, v: boolean) => {
    setStructure((s) => ({ ...s, objects: s.objects.map((o) => (o.id === id ? { ...o, visible: v ? undefined : false } : o)) }));
    viewer?.objects.setVisible(id, v);
  };
  return (
    <Section title="Objets affichés" icon={<Icon.box size={16} />} defaultOpen={false}>
      {hasSplats && (
        <div className="bo-seg bo-seg--block" role="radiogroup" aria-label="Mode de rendu">
          {(
            [
              ['mesh', 'Maillages'],
              ['splat', 'Splats + maillages'],
            ] as const
          ).map(([id, label]) => (
            <button key={id} type="button" role="radio" aria-checked={renderMode === id} className={renderMode === id ? 'is-on' : ''} onClick={() => setRenderMode(id)}>
              {label}
            </button>
          ))}
        </div>
      )}
      <ul className="bo-live__objects">
        {state.objects.map((o) => {
          const on = o.visible !== false;
          return (
            <li key={o.id} className={on ? '' : 'is-off'}>
              {kindIcon(o)}
              <span>{o.name || o.id}</span>
              <button type="button" className="bo-iconbtn" aria-pressed={on} aria-label={on ? `Masquer ${o.name || o.id}` : `Afficher ${o.name || o.id}`} title={on ? 'Masquer' : 'Afficher'} onClick={() => setVisible(o.id, !on)}>
                {on ? <Icon.eye size={15} /> : <Icon.close size={15} />}
              </button>
            </li>
          );
        })}
      </ul>
      <small className="bo-field__hint">Visibilité de départ (structure). La vue au sol ou aérienne peut masquer certains objets.</small>
      {(dirty || status) && (
        <div className="bo-insp__save">
          <span>{status?.text ?? 'Structure modifiée : non enregistrée.'}</span>
          <Button variant="primary" icon={<Icon.upload size={15} />} disabled={!dirty || status?.kind === 'busy'} onClick={saveStructure}>
            Enregistrer la structure
          </Button>
        </div>
      )}
    </Section>
  );
}

/** Couleur du compteur : vert ≥ 50 i/s, orange ≥ 30, rouge en dessous. */
const fpsTone = (fps: number) => (fps >= 50 ? 'is-good' : fps >= 30 ? 'is-mid' : 'is-bad');

/**
 * Compteur d'images par seconde du mode Live (en bas à gauche de l'aperçu) : moyenne,
 * temps par image, pire image récente, splats affichés et courbe des 180 dernières
 * images (trait : 60 i/s). Lu 4 fois par seconde, sans effet sur le rendu.
 */
export function LiveFps() {
  const viewer = useViewer();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [info, setInfo] = useState<{ fps: number; ms: number; worst: number; splats: number | null; tier: string | null; auto: boolean } | null>(null);
  const { state } = useStructure();
  const tiers = splatLodOf(state.splatLod).tiers;
  useEffect(() => {
    if (!viewer) return;
    const tick = () => {
      const times = viewer.splats.frameTimes();
      if (!times.length) return;
      const recent = times.slice(-60);
      const avg = recent.reduce((a, b) => a + b, 0) / recent.length;
      const stats = viewer.splats.stats();
      const t = viewer.splats.tier();
      setInfo({ fps: Math.round(1000 / avg), ms: avg, worst: Math.max(...recent), splats: stats ? stats.active : null, tier: t ? t.id : null, auto: !!t?.adaptive });
      const c = canvas.current;
      const g = c?.getContext('2d');
      if (!c || !g) return;
      const w = c.width;
      const h = c.height;
      g.clearRect(0, 0, w, h);
      // Échelle : 0 à 50 ms (20 i/s) ; au-delà, la barre touche le haut.
      const y = (ms: number) => h - Math.min(ms / 50, 1) * h;
      g.strokeStyle = 'rgba(255,255,255,0.35)';
      g.beginPath();
      g.moveTo(0, y(1000 / 60) + 0.5);
      g.lineTo(w, y(1000 / 60) + 0.5);
      g.stroke();
      const bw = w / 180;
      times.forEach((ms, i) => {
        g.fillStyle = ms <= 20 ? '#5ee08a' : ms <= 33.4 ? '#f2b84b' : '#ff6b5e';
        const top = y(ms);
        g.fillRect(w - (times.length - i) * bw, top, Math.max(bw - 0.5, 0.5), h - top);
      });
    };
    tick();
    const id = window.setInterval(tick, 250);
    return () => window.clearInterval(id);
  }, [viewer]);
  if (!info) return null;
  const fr1 = (n: number) => n.toFixed(1).replace('.', ',');
  return (
    <div className="bo-livefps" role="status" aria-label="Images par seconde">
      <div className="bo-livefps__line">
        <b className={fpsTone(info.fps)}>{info.fps}</b>
        <span>i/s · {fr1(info.ms)} ms · pire {Math.round(info.worst)} ms{info.splats !== null ? ` · ${(info.splats / 1e6).toFixed(2).replace('.', ',')} M splats` : ''}</span>
      </div>
      {info.tier && (
        <div>
          Niveau {tiers.find((x) => x.id === info.tier)?.name ?? info.tier}
          {info.auto ? ' (auto)' : ''}
        </div>
      )}
      <canvas ref={canvas} width={360} height={48} />
    </div>
  );
}
