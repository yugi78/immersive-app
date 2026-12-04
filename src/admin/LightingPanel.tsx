import { useEffect, useRef, useState } from 'react';
import { DEFAULT_ENVIRONMENT, type EnvironmentDef, type LightingDef } from '../viewer/config/scene-model';
import { activeProject } from './project';
import { useViewer } from './bridge';
import { Icon } from './icons';
import { Inspect } from './inspector';
import { Button } from './tourFields';
import { Slider } from './fields';

/**
 * Lumières de la scène (outliner de l'onglet Outils, administration locale) : pour
 * l'instant l'ENVIRONNEMENT des matériaux éclairés (couleur unie ou image HDR). Réglages
 * appliqués à chaud dans l'aperçu, enregistrés dans scene.json avec la structure.
 */
type Env = typeof DEFAULT_ENVIRONMENT;

function ColorField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <label className="bo-field bo-color">
      <span className="bo-color__swatch" style={{ background: value }}>
        <input type="color" value={value} onChange={(e) => onChange(e.currentTarget.value)} />
      </span>
      <span className="bo-switch__text">
        <span className="bo-field__label">{label}</span>
        <span className="bo-field__hint bo-mono">{value.toUpperCase()}</span>
      </span>
    </label>
  );
}

function EnvironmentEditor({ env, onChange }: { env: Env; onChange: (patch: EnvironmentDef) => void }) {
  const [files, setFiles] = useState<{ file: string; mb: number }[]>([]);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const api = `/__admin/env?project=${encodeURIComponent(activeProject().slug)}`;
  const refresh = () =>
    fetch(api)
      .then((r) => r.json())
      .then((j: { files?: { file: string; mb: number }[] }) => setFiles(j.files ?? []))
      .catch(() => setFiles([]));
  useEffect(() => {
    refresh();
  }, []);

  async function send(file: File) {
    setError('');
    setBusy(`Envoi de ${file.name}…`);
    try {
      const res = await fetch(`${api}&name=${encodeURIComponent(file.name)}`, { method: 'POST', body: file });
      const out = (await res.json().catch(() => ({}))) as { file?: string; error?: string };
      if (!res.ok || !out.file) throw new Error(out.error ?? `HTTP ${res.status}`);
      await refresh();
      onChange({ mode: 'hdr', file: out.file });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy('');
    }
  }

  const neutral = env.mode === 'color' && env.color === '#ffffff' && env.intensity === 1 && env.tint === '#ffffff';
  return (
    <div className="bo-inspector">
      <p className="bo-field__hint">
        Lumière ambiante globale, sans ombre, des matériaux éclairés (non « unlit »). Blanc d’intensité 1 : la texture
        s’affiche exactement comme sans ombrage. Le soleil et les lumières s’y ajouteront.
      </p>
      <div className="bo-field">
        <span className="bo-field__label">Source</span>
        <div className="bo-seg" role="radiogroup">
          {(
            [
              ['color', 'Couleur unie'],
              ['hdr', 'Image HDR'],
            ] as const
          ).map(([id, label]) => (
            <button key={id} type="button" role="radio" aria-checked={env.mode === id} className={env.mode === id ? 'is-on' : ''} onClick={() => onChange({ mode: id })}>
              {label}
            </button>
          ))}
        </div>
      </div>
      {env.mode === 'color' ? (
        <ColorField label="Couleur" value={env.color} onChange={(color) => onChange({ color })} />
      ) : (
        <div className="bo-field">
          <span className="bo-field__label">Image HDR (dossier env/ du projet)</span>
          <select className="bo-input" value={env.file} onChange={(e) => onChange({ file: e.currentTarget.value })}>
            <option value="">— choisir —</option>
            {!files.some((f) => f.file === env.file) && env.file && <option value={env.file}>{env.file} (introuvable)</option>}
            {files.map((f) => (
              <option key={f.file} value={f.file}>
                {f.file.split('/').pop()} · {f.mb} Mo
              </option>
            ))}
          </select>
          <input
            ref={input}
            type="file"
            accept=".hdr"
            hidden
            onChange={(e) => {
              const f = e.currentTarget.files?.[0];
              e.currentTarget.value = '';
              if (f) send(f);
            }}
          />
          <Button icon={<Icon.upload size={15} />} disabled={!!busy} onClick={() => input.current?.click()}>
            {busy || 'Envoyer un .hdr'}
          </Button>
          {error && <p className="bo-warn">{error}</p>}
          {!env.file && <span className="bo-field__hint">Sans image, la couleur unie est utilisée.</span>}
        </div>
      )}
      <Slider label="Intensité" min={0} max={5} step={0.01} unit={null} value={env.intensity} onChange={(intensity) => onChange({ intensity })} />
      {env.mode === 'hdr' && <Slider label="Rotation" min={-180} max={180} step={1} unit="°" value={env.rotation} onChange={(rotation) => onChange({ rotation })} />}
      <ColorField label="Teinte" value={env.tint} onChange={(tint) => onChange({ tint })} />
      <label className="bo-field bo-switch">
        <span className="bo-switch__text">
          <span className="bo-field__label">Afficher en arrière-plan</span>
          <span className="bo-field__hint">Sinon, le fond reste la couleur de la brume (Rendu)</span>
        </span>
        <input type="checkbox" role="switch" checked={env.background} onChange={(e) => onChange({ background: e.currentTarget.checked })} />
        <span className="bo-switch__track" aria-hidden="true" />
      </label>
      <div className="bo-row">
        <Button variant="ghost" icon={<Icon.undo size={15} />} disabled={neutral} onClick={() => onChange({ mode: 'color', color: '#ffffff', intensity: 1, tint: '#ffffff', rotation: 0, background: false })}>
          Neutre (comme sans ombrage)
        </Button>
      </div>
    </div>
  );
}

/** Section « Lumières » de l'outliner. `lighting` : état de la structure (scene.json). */
export function LightingSection({ lighting, onChange }: { lighting: LightingDef | undefined; onChange: (next: LightingDef) => void }) {
  const viewer = useViewer();
  const [open, setOpen] = useState(false);
  const env: Env = { ...DEFAULT_ENVIRONMENT, ...lighting?.environment };
  const patchEnv = (patch: EnvironmentDef) => {
    onChange({ ...lighting, environment: { ...lighting?.environment, ...patch } });
    viewer?.lighting.setEnvironment(patch);
  };
  const label = env.mode === 'hdr' && env.file ? env.file.split('/').pop() : `couleur ${env.color}`;
  return (
    <>
      <ul className="bo-outliner" role="listbox" aria-label="Lumières de la scène">
        <li role="option" aria-selected={open} className={`bo-outliner__row${open ? ' is-on' : ''}`}>
          <button type="button" className="bo-outliner__main" aria-pressed={open} onClick={() => setOpen((v) => !v)}>
            <span className="bo-outliner__icon">
              <Icon.globe size={15} />
            </span>
            <span className="bo-outliner__name">Environnement</span>
            <span className="bo-tag">
              {label} · {env.intensity}
            </span>
          </button>
        </li>
      </ul>
      {open && (
        <Inspect id="light:environment" open close={() => setOpen(false)} title="Environnement" subtitle={`Lumière ambiante · ${label}`} icon={<Icon.globe size={15} />}>
          <EnvironmentEditor env={env} onChange={patchEnv} />
        </Inspect>
      )}
    </>
  );
}
