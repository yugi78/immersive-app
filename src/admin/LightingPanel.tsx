import { useEffect, useRef, useState, type ReactNode } from 'react';
import { DEFAULT_ENVIRONMENT, DEFAULT_SKY_SHADER, DEFAULT_POINT_LIGHT, type SkyShaderDef, DEFAULT_SUN, MAX_CULL_VOLUMES, MAX_POINT_LIGHTS, type CullVolumeDef, type PointLightDef, type EnvironmentDef, type LightingDef, type SunDef, type ProbeShapeDef, type ProbesDef, MAX_PROBE_SHAPES } from '../viewer/config/scene-model';
import type { Vec3 } from '../viewer/config/types';
import { activeProject } from './project';
import { useViewer } from './bridge';
import { Icon } from './icons';
import { Inspect } from './inspector';
import { Button, XYZ } from './tourFields';
import { liveValues, TimelineDrive, useHour } from './timelineDrive';
import { useStructure } from './structureStore';
import { SunCycleFields } from './sunCycleFields';
import { useSetTime } from './timelineDrive';
import { fullCycle } from '../viewer/scene/sunCycle';
import { formatHour } from '../viewer/scene/timeOfDay';
import { Slider } from './fields';
import { ColorRamp } from './colorRamp';
import { SkyLightRampField } from './skyLightRampField';
import { ProbeShapeEditor, ProbesSettings, probeShapeIcon, probeShapeLabel } from './probesFields';

/**
 * Lumières de la scène (outliner de l'onglet Outils, administration locale) :
 * ENVIRONNEMENT des matériaux éclairés (couleur unie ou image HDR), SOLEIL (ombre portée)
 * et VOLUMES DE CULL D'OMBRE (boîtes / sphères qui laissent passer le soleil). Réglages
 * appliqués à chaud dans l'aperçu, enregistrés dans scene.json avec la structure.
 */
type Env = typeof DEFAULT_ENVIRONMENT;

export function ColorField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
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

type HdrFile = { file: string; mb: number };
/** Choix d'une image HDR du dossier env/ du projet. */
function HdrSelect({ label, value, files, none = '— choisir —', onChange }: { label: string; value: string; files: HdrFile[]; none?: string; onChange: (file: string) => void }) {
  return (
    <label className="bo-field">
      <span className="bo-field__label">{label}</span>
      <select className="bo-input" value={value} onChange={(e) => onChange(e.currentTarget.value)}>
        <option value="">{none}</option>
        {!files.some((f) => f.file === value) && value && <option value={value}>{value} (introuvable)</option>}
        {files.map((f) => (
          <option key={f.file} value={f.file}>
            {f.file.split('/').pop()} · {f.mb} Mo
          </option>
        ))}
      </select>
    </label>
  );
}

/** Fondu entre deux heures [début, fin], au quart d'heure, dans l'ordre et dans [min, max]. */
function FadeField({ label, value, min, max, onChange }: { label: string; value: [number, number]; min: number; max: number; onChange: (v: [number, number]) => void }) {
  const q = (h: number) => Math.round(h * 4) / 4;
  return (
    <div className="bo-field">
      <span className="bo-field__label">{label}</span>
      <Slider label="Début" min={0} max={24} step={0.25} unit={null} value={value[0]} onChange={(a) => onChange([q(Math.min(Math.max(a, min), value[1])), value[1]])} />
      <Slider label="Fin" min={0} max={24} step={0.25} unit={null} value={value[1]} onChange={(b) => onChange([value[0], q(Math.max(Math.min(b, max), value[0]))])} />
      <span className="bo-field__hint bo-mono">
        {formatHour(value[0])} → {formatHour(value[1])}
      </span>
    </div>
  );
}

/**
 * Ciel procédural (shader « webgl_shaders_sky » de three) : mêmes réglages que l'exemple.
 * Hauteur et azimut ne se règlent pas ici : ce sont ceux du soleil de la scène (trajectoire,
 * gizmo, heure), affichés en lecture.
 */
function SkyFields({ env, onChange }: { env: Env; onChange: (patch: EnvironmentDef) => void }) {
  const viewer = useViewer();
  const hour = useHour();
  const sky: SkyShaderDef = { ...DEFAULT_SKY_SHADER, ...env.sky };
  const set = (patch: Partial<SkyShaderDef>) => onChange({ sky: { ...env.sky, ...patch } });
  const sun = viewer?.lighting.sun;
  const num = (label: string, key: keyof SkyShaderDef, min: number, max: number, step: number) => (
    <Slider label={label} min={min} max={max} step={step} unit={null} value={sky[key] as number} onChange={(v) => set({ [key]: v })} />
  );
  const isDefault = (Object.keys(DEFAULT_SKY_SHADER) as (keyof SkyShaderDef)[]).every((k) => sky[k] === DEFAULT_SKY_SHADER[k]);
  return (
    <>
      <span className="bo-field__hint">
        Ciel de l’exemple « webgl_shaders_sky » de three.js (diffusion de l’atmosphère, disque solaire, nuages), étendu à
        la nuit : crépuscule, étoiles et lune.
      </span>
      {num('turbidity', 'turbidity', 0, 20, 0.1)}
      {num('rayleigh', 'rayleigh', 0, 4, 0.001)}
      {num('mieCoefficient', 'mieCoefficient', 0, 0.1, 0.001)}
      {num('mieDirectionalG', 'mieDirectionalG', 0, 1, 0.001)}
      <div className="bo-field">
        <span className="bo-field__label">elevation / azimuth</span>
        <span className="bo-field__hint bo-mono">
          {sun ? `${sun.elevation.toFixed(1)}° / ${sun.azimuth.toFixed(1)}°` : '—'} · ceux du soleil de la scène (Soleil, trajectoire, heure)
        </span>
      </div>
      {num('exposure', 'exposure', 0, 1, 0.0001)}
      <Switch label="showSunDisc" hint="Disque du soleil (caché sous l’horizon)" checked={sky.showSunDisc} onChange={(showSunDisc) => set({ showSunDisc })} />
      <span className="bo-field__label">Soleil et coucher</span>
      {num('Soleil — taille', 'sunSize', 0.1, 20, 0.1)}
      {num('Coucher — éclat', 'sunset', 0, 10, 0.1)}
      <span className="bo-field__hint">Ciel et nuages embrasés quand le soleil est bas, jusqu’à la fin du crépuscule (0 : comme l’exemple).</span>
      <Switch label="Le soleil prend la couleur du ciel" hint="Sa lumière devient orangée au coucher, comme le disque du shader (multipliée à la couleur du Soleil)" checked={sky.sunColor} onChange={(sunColor) => set({ sunColor })} />
      <span className="bo-field__label">Clouds</span>
      {num('coverage', 'cloudCoverage', 0, 1, 0.01)}
      {num('density', 'cloudDensity', 0, 1, 0.01)}
      {num('elevation', 'cloudElevation', 0, 1, 0.01)}
      {num('Détail (couches de bruit)', 'cloudDetail', 1, 4, 1)}
      <span className="bo-field__hint">4 : comme l’exemple. Moins de couches : nuages plus doux et ciel plus léger à dessiner.</span>
      <Switch label="Nuages animés" hint="Figés : même dessin, mais la lumière du ciel n’est plus recalculée pour eux" checked={sky.cloudMotion} onChange={(cloudMotion) => set({ cloudMotion })} />
      <span className="bo-field__label">Nuit</span>
      <ColorRamp
        label="Dégradé du ciel de nuit"
        hint="Couleur du fond de nuit, de l’horizon au zénith. Cliquer sur la barre ajoute une étape ; glisser un repère la déplace."
        stops={sky.nightRamp}
        left="Horizon"
        right="Zénith"
        onChange={(nightRamp) => set({ nightRamp })}
      />
      <ColorField label="Nuages la nuit" value={sky.nightCloud} onChange={(nightCloud) => set({ nightCloud })} />
      {num('Étoiles — intensité', 'stars', 0, 5, 0.01)}
      {num('Voie lactée — intensité', 'milkyWay', 0, 5, 0.01)}
      {num('Lune — taille', 'moonSize', 0, 5, 0.01)}
      <span className="bo-field__hint">La lune suit la lune du Soleil (à l’opposé du soleil) : elle n’apparaît que si elle y est activée.</span>
      <div className="bo-row">
        <Button variant="ghost" icon={<Icon.undo size={15} />} disabled={isDefault} onClick={() => onChange({ sky: {} })}>
          Réglages de l’exemple
        </Button>
      </div>
      <label className="bo-field bo-switch">
        <span className="bo-switch__text">
          <span className="bo-field__label">Le ciel éclaire la scène</span>
          <span className="bo-field__hint">Sinon il n’est qu’un fond : la lumière ambiante vient de la couleur unie ci-dessous. L’Intensité (plus bas) règle sa lumière sur la scène, pas le ciel affiché</span>
        </span>
        <input type="checkbox" role="switch" checked={env.skyLight} onChange={(e) => onChange({ skyLight: e.currentTarget.checked })} />
        <span className="bo-switch__track" aria-hidden="true" />
      </label>
      {!env.skyLight && <ColorField label="Couleur de la lumière" value={env.color} onChange={(color) => onChange({ color })} />}
      {env.skyLight && (
        <Switch
          label="Lumière unie en dégradé selon l’heure"
          hint="Au lieu de la lumière cuite du ciel affiché : une couleur unie, la même dans toutes les directions, qui suit la hauteur du soleil (nuit, lever, lumière dorée, jour, coucher). Le ciel affiché ne change pas"
          checked={env.skyLightMode === 'ramp'}
          onChange={(on) => onChange({ skyLightMode: on ? 'ramp' : 'bake' })}
        />
      )}
      {env.skyLight && env.skyLightMode === 'ramp' && (
        <SkyLightRampField ramp={env.skyLightRamp} cycle={viewer?.time.cycle ?? null} hour={hour} onChange={(skyLightRamp) => onChange({ skyLightRamp })} />
      )}
      {env.skyLight && env.skyLightMode !== 'ramp' && (
        <>
          {num('Lumière du ciel — contraste dessus / côtés', 'lightContrast', 0, 1.5, 0.01)}
          <span className="bo-field__hint">
            1 : comme le ciel l’envoie (côtés éclairés par l’horizon, plus clair ; dessus par le zénith, plus bleu). 0 : même lumière dans toutes les
            directions.
          </span>
        </>
      )}
    </>
  );
}

function EnvironmentEditor({ env, onChange }: { env: Env; onChange: (patch: EnvironmentDef) => void }) {
  const [files, setFiles] = useState<HdrFile[]>([]);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const api = `/__admin/env?project=${encodeURIComponent(activeProject().slug)}`;
  const refresh = () =>
    fetch(api)
      .then((r) => r.json())
      .then((j: { files?: HdrFile[] }) => setFiles(j.files ?? []))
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
              ['sky', 'Ciel'],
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
      ) : env.mode === 'sky' ? (
        <SkyFields env={env} onChange={onChange} />
      ) : (
        <>
          <HdrSelect label="Image HDR du jour" value={env.file} files={files} onChange={(file) => onChange({ file })} />
          <HdrSelect label="Image HDR de la nuit (facultative)" value={env.nightFile} files={files} none="— aucune : la même jour et nuit —" onChange={(nightFile) => onChange({ nightFile })} />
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
          <div className="bo-row">
            <Button icon={<Icon.upload size={15} />} disabled={!!busy} onClick={() => input.current?.click()}>
              {busy || 'Envoyer un .hdr'}
            </Button>
          </div>
          {error && <p className="bo-warn">{error}</p>}
          {!env.file && <span className="bo-field__hint">Sans image, la couleur unie est utilisée.</span>}
          {env.file && env.nightFile && (
            <>
              <FadeField label="Fondu du matin (nuit → jour)" value={env.dawn} min={0} max={env.dusk[0]} onChange={(dawn) => onChange({ dawn })} />
              <FadeField label="Fondu du soir (jour → nuit)" value={env.dusk} min={env.dawn[1]} max={24} onChange={(dusk) => onChange({ dusk })} />
            </>
          )}
          <label className="bo-field bo-switch">
            <span className="bo-switch__text">
              <span className="bo-field__label">L’image éclaire la scène</span>
              <span className="bo-field__hint">Sinon elle n’est qu’un fond (ciel) : la lumière ambiante vient de la couleur unie ci-dessous</span>
            </span>
            <input type="checkbox" role="switch" checked={env.hdrLight} onChange={(e) => onChange({ hdrLight: e.currentTarget.checked })} />
            <span className="bo-switch__track" aria-hidden="true" />
          </label>
          {!env.hdrLight && <ColorField label="Couleur de la lumière" value={env.color} onChange={(color) => onChange({ color })} />}
        </>
      )}
      <Slider label={env.mode === 'sky' ? 'Intensité de la lumière' : 'Intensité'} min={0} max={5} step={0.01} unit={null} value={env.intensity} onChange={(intensity) => onChange({ intensity })} />
      {env.mode === 'hdr' && <Slider label="Rotation" min={-180} max={180} step={1} unit="°" value={env.rotation} onChange={(rotation) => onChange({ rotation })} />}
      <ColorField label="Teinte" value={env.tint} onChange={(tint) => onChange({ tint })} />
      <label className="bo-field bo-switch">
        <span className="bo-switch__text">
          <span className="bo-field__label">Afficher en arrière-plan</span>
          <span className="bo-field__hint">
            {env.mode === 'hdr' && env.file
              ? 'Le ciel est l’image HDR (multipliée par l’intensité) ; la brume se fond dedans. Sinon, le fond reste la couleur de la brume (Rendu)'
              : env.mode === 'sky'
                ? 'Le fond est le ciel (sa luminosité : exposure) ; la brume se fond dedans. Sinon, le fond reste la couleur de la brume (Rendu)'
                : 'Sinon, le fond reste la couleur de la brume (Rendu)'}
          </span>
        </span>
        <input type="checkbox" role="switch" checked={env.background} onChange={(e) => onChange({ background: e.currentTarget.checked })} />
        <span className="bo-switch__track" aria-hidden="true" />
      </label>
      <div className="bo-row">
        <Button variant="ghost" icon={<Icon.undo size={15} />} disabled={neutral} onClick={() => onChange({ mode: 'color', color: '#ffffff', intensity: 1, tint: '#ffffff', rotation: 0, background: false })}>
          Neutre (comme sans ombrage)
        </Button>
      </div>
      <TimelineDrive target="environment" label="Intensité, teinte et rotation" />
    </div>
  );
}


function Switch({ label, hint, checked, disabled, onChange }: { label: string; hint?: string; checked: boolean; disabled?: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="bo-field bo-switch">
      <span className="bo-switch__text">
        <span className="bo-field__label">{label}</span>
        {hint && <span className="bo-field__hint">{hint}</span>}
      </span>
      <input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.currentTarget.checked)} />
      <span className="bo-switch__track" aria-hidden="true" />
    </label>
  );
}

type Sun = typeof DEFAULT_SUN;
type Gizmo = 'translate' | 'rotate' | 'scale' | null;

function SunEditor({ sun, gizmo, onGizmo, onChange }: { sun: Sun; gizmo: boolean; onGizmo: () => void; onChange: (patch: SunDef) => void }) {
  const viewer = useViewer();
  const stats = viewer?.lighting.stats();
  const { state } = useStructure();
  const setTime = useSetTime();
  const cycleOn = !!state.lighting?.time?.cycleOn;
  /** Trajectoire jour / nuit ou position fixe (azimut et hauteur réglés à la main). */
  const setCycleOn = (on: boolean) => {
    const next = setTime((t) => ({ ...t, cycleOn: on || undefined }));
    viewer?.time.setAuto(false);
    if (on) viewer?.time.setCycle(fullCycle(next.cycle), 0);
    else {
      viewer?.time.setCycle(null);
      // Position fixe : celle enregistrée.
      const fixed = state.lighting?.sun;
      viewer?.lighting.setSun({ azimuth: fixed?.azimuth ?? DEFAULT_SUN.azimuth, elevation: fixed?.elevation ?? DEFAULT_SUN.elevation });
    }
  };
  return (
    <div className="bo-inspector">
      <p className="bo-field__hint">
        Lumière directionnelle unique. Elle s’AJOUTE à l’environnement sur les matériaux éclairés : les zones au soleil
        s’éclaircissent, les zones à l’ombre gardent leur texture. Le bâtiment étant fermé, l’intérieur reste à l’ombre :
        placez des volumes de cull d’ombre sur les fenêtres pour laisser entrer la lumière.
      </p>
      <Switch label="Allumé" hint="Éteint : rendu identique à sans soleil, aucun coût" checked={sun.enabled} onChange={(enabled) => onChange({ enabled })} />
      {cycleOn ? (
        <SunCycleFields onFixed={() => setCycleOn(false)} />
      ) : (
        <>
          <div className="bo-row">
            <Button variant="primary" icon={<Icon.sun size={15} />} onClick={() => setCycleOn(true)}>
              Trajectoire jour / nuit
            </Button>
          </div>
          <span className="bo-field__hint">Le soleil suit sa course sur 24 h selon l’heure, au lieu d’une position fixe.</span>
          <Slider label="Azimut" min={-180} max={180} step={0.5} unit="°" value={sun.azimuth} onChange={(azimuth) => onChange({ azimuth })} />
          <Slider label="Hauteur" min={-90} max={90} step={0.5} unit="°" value={sun.elevation} onChange={(elevation) => onChange({ elevation })} />
          <div className="bo-row">
            <Button on={gizmo} icon={<Icon.move size={15} />} disabled={!viewer?.editor || !sun.enabled} onClick={onGizmo}>
              Orienter au gizmo
            </Button>
          </div>
          <span className="bo-field__hint">Déplacez la sphère jaune : la lumière vient de sa direction, vers le centre du bâtiment.</span>
        </>
      )}
      <span className="bo-field__hint">
        {sun.elevation >= 0 ? 'Jour : le soleil éclaire.' : sun.moon ? 'Nuit : le soleil est couché, la lune éclaire.' : 'Nuit : aucune lumière directe (lune désactivée).'} En dessous
        de 0°, le soleil se couche.
      </span>
      <ColorField label="Couleur" value={sun.color} onChange={(color) => onChange({ color })} />
      <Slider label="Intensité" min={0} max={5} step={0.01} unit={null} value={sun.intensity} onChange={(intensity) => onChange({ intensity })} />
      <Slider label="Crépuscule" min={0} max={20} step={0.5} unit="°" value={sun.twilight} onChange={(twilight) => onChange({ twilight })} />
      <span className="bo-field__hint">
        Le soleil s’éteint en fondu entre cette hauteur et l’horizon, puis la lune s’allume en fondu : à l’horizon, plus aucune
        lumière directe (pas d’ombres rasantes).
      </span>
      <div className="bo-field">
        <span className="bo-field__label">Lune</span>
        <Switch
          label="Lune la nuit"
          hint="Même lumière et même ombre, à l’opposé du soleil (sphère bleue), quand le soleil est couché : aucun coût en plus"
          checked={sun.moon}
          onChange={(moon) => onChange({ moon })}
        />
        {sun.moon && (
          <>
            <ColorField label="Couleur de la lune" value={sun.moonColor} onChange={(moonColor) => onChange({ moonColor })} />
            <Slider label="Intensité de la lune" min={0} max={2} step={0.01} unit={null} value={sun.moonIntensity} onChange={(moonIntensity) => onChange({ moonIntensity })} />
          </>
        )}
        <span className="bo-field__hint">La nuit, baissez aussi l’intensité de l’environnement (sinon la scène reste éclairée comme en plein jour).</span>
      </div>
      <Switch label="Ombre portée" hint="Sinon : lumière seule, sans ombre (aucune carte d’ombre)" checked={sun.shadows} onChange={(shadows) => onChange({ shadows })} />
      {sun.shadows && (
        <>
          <Slider label="Flou des bords" min={0} max={60} step={0.5} unit={null} value={sun.softness} onChange={(softness) => onChange({ softness })} />
          <span className="bo-field__hint">Même largeur de flou au sol quelle que soit la résolution. Sur mobile, le flou est plafonné (bords plus nets).</span>
          <label className="bo-field">
            <span className="bo-field__label">Résolution de la carte d’ombre</span>
            <select className="bo-input" value={sun.resolution} onChange={(e) => onChange({ resolution: Number(e.currentTarget.value) as Sun['resolution'] })}>
              <option value={1024}>1024 px · léger</option>
              <option value={2048}>2048 px · conseillé</option>
              <option value={4096}>4096 px · net, lourd (ordinateur)</option>
            </select>
            <span className="bo-field__hint">Mobile : plafonnée à 1024 px, ombre PCF (plus légère que VSM).</span>
          </label>
          <Slider label="Biais" min={-0.005} max={0.005} step={0.0001} unit={null} value={sun.bias} onChange={(bias) => onChange({ bias })} />
          <Slider label="Biais normal" min={0} max={0.5} step={0.005} unit="m" value={sun.normalBias} onChange={(normalBias) => onChange({ normalBias })} />
          <Slider label="Marge autour du bâtiment" min={0} max={60} step={1} unit="m" value={sun.margin} onChange={(margin) => onChange({ margin })} />
          <span className="bo-field__hint">
            Biais : à augmenter si des stries (« acné ») apparaissent ; trop fort, l’ombre se détache des pieds des murs. Marge : zone
            couverte par l’ombre autour de l’objet de référence (plus grande = ombre moins nette).
          </span>
        </>
      )}
      {stats && sun.enabled && sun.shadows && (
        <p className="bo-field__hint bo-mono">
          Ombre {stats.type} · {stats.mapSize} px · {stats.mapMB} Mo de mémoire vidéo · recalculée {stats.updates} fois
        </p>
      )}
      <TimelineDrive target="sun" label="Couleurs, intensités et crépuscule" />
      <div className="bo-row">
        <Button variant="ghost" icon={<Icon.undo size={15} />} onClick={() => onChange({ ...DEFAULT_SUN, enabled: sun.enabled })}>
          Réglages par défaut
        </Button>
      </div>
    </div>
  );
}

function VolumeEditor({
  volume,
  groups,
  objects,
  gizmo,
  onGizmo,
  onChange,
  onDuplicate,
  onDelete,
}: {
  volume: CullVolumeDef;
  groups: string[];
  objects: { id: string; name?: string }[];
  gizmo: Gizmo;
  onGizmo: (mode: Exclude<Gizmo, null>) => void;
  onChange: (patch: Partial<CullVolumeDef>) => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  const viewer = useViewer();
  const all = !volume.targets?.length;
  return (
    <div className="bo-inspector">
      <p className="bo-field__hint">
        Perce les ombres du soleil sans rien changer à l’affichage : les parties des objets situées dans le volume ne projettent
        plus d’ombre, la lumière passe (fenêtre, oculus…). Visible en filaire orange dans l’aperçu du back-office seulement.
      </p>
      <label className="bo-field">
        <span className="bo-field__label">Nom</span>
        <input className="bo-input" maxLength={60} value={volume.name ?? ''} placeholder={volume.id} onChange={(e) => onChange({ name: e.currentTarget.value || undefined })} />
      </label>
      <label className="bo-field">
        <span className="bo-field__label">Groupe</span>
        <input className="bo-input" list="bo-volume-groups" value={volume.group ?? ''} placeholder="Sans groupe" onChange={(e) => onChange({ group: e.currentTarget.value || undefined })} />
        <datalist id="bo-volume-groups">
          {groups.map((g) => (
            <option key={g} value={g} />
          ))}
        </datalist>
      </label>
      <div className="bo-field">
        <span className="bo-field__label">Forme</span>
        <div className="bo-seg" role="radiogroup">
          {(
            [
              ['box', 'Boîte'],
              ['sphere', 'Sphère'],
              ['cylinder', 'Cylindre'],
            ] as const
          ).map(([id, label]) => (
            <button key={id} type="button" role="radio" aria-checked={volume.shape === id} className={volume.shape === id ? 'is-on' : ''} onClick={() => onChange({ shape: id })}>
              {label}
            </button>
          ))}
        </div>
      </div>
      <Switch label="Actif" checked={volume.enabled !== false} onChange={(v) => onChange({ enabled: v ? undefined : false })} />
      <div className="bo-field">
        <span className="bo-field__label">Placement</span>
        <span className="bo-field__hint">Position (m)</span>
        <XYZ value={volume.position as Vec3} onChange={(position) => onChange({ position })} />
        <span className="bo-field__hint">Rotation (°)</span>
        <XYZ value={volume.rotation as Vec3} onChange={(rotation) => onChange({ rotation })} />
        <span className="bo-field__hint">{volume.shape === 'box' ? 'Dimensions (m)' : volume.shape === 'sphere' ? 'Diamètres (m)' : 'Diamètres et hauteur (m)'}</span>
        <XYZ value={volume.scale as Vec3} onChange={(scale) => onChange({ scale: scale.map((x) => Math.max(0.01, x)) as Vec3 })} />
        <div className="bo-row">
          <Button on={gizmo === 'translate'} icon={<Icon.move size={15} />} disabled={!viewer?.editor} onClick={() => onGizmo('translate')}>
            Déplacer
          </Button>
          <Button on={gizmo === 'rotate'} icon={<Icon.rotate size={15} />} disabled={!viewer?.editor} onClick={() => onGizmo('rotate')}>
            Tourner
          </Button>
          <Button on={gizmo === 'scale'} icon={<Icon.frame size={15} />} disabled={!viewer?.editor} onClick={() => onGizmo('scale')}>
            Échelle
          </Button>
        </div>
      </div>
      <div className="bo-field">
        <span className="bo-field__label">Objets percés</span>
        <Switch
          label="Tous les objets"
          hint="Ceux dont l’option « Percé par les volumes » est active (inspecteur de l’objet)"
          checked={all}
          onChange={(v) => onChange({ targets: v ? undefined : objects.map((o) => o.id) })}
        />
        {!all &&
          objects.map((o) => (
            <label key={o.id} className="bo-check">
              <input
                type="checkbox"
                checked={!!volume.targets?.includes(o.id)}
                onChange={(e) => {
                  const on = e.currentTarget.checked;
                  const next = objects.map((x) => x.id).filter((id) => (id === o.id ? on : volume.targets?.includes(id)));
                  onChange({ targets: next });
                }}
              />
              <span>{o.name || o.id}</span>
            </label>
          ))}
      </div>
      <div className="bo-row">
        <Button icon={<Icon.copy size={15} />} onClick={onDuplicate}>
          Dupliquer
        </Button>
        <Button variant="ghost" icon={<Icon.trash size={15} />} onClick={onDelete}>
          Supprimer
        </Button>
      </div>
    </div>
  );
}

function PointLightEditor({
  light,
  groups,
  gizmo,
  onGizmo,
  onChange,
  onDuplicate,
  onDelete,
}: {
  light: PointLightDef;
  groups: string[];
  gizmo: boolean;
  onGizmo: () => void;
  onChange: (patch: Partial<PointLightDef>) => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  const viewer = useViewer();
  const d = { ...DEFAULT_POINT_LIGHT, ...light };
  return (
    <div className="bo-inspector">
      <p className="bo-field__hint">
        Lumière qui rayonne depuis un point, sans ombre (elle traverse les murs : réglez sa portée). Elle s’ajoute aux autres
        lumières sur les matériaux éclairés. Au plus {MAX_POINT_LIGHTS.desktop} actives sur ordinateur et {MAX_POINT_LIGHTS.mobile} sur
        mobile (les suivantes, dans l’ordre de la liste, sont ignorées).
      </p>
      <label className="bo-field">
        <span className="bo-field__label">Nom</span>
        <input className="bo-input" maxLength={60} value={light.name ?? ''} placeholder={light.id} onChange={(e) => onChange({ name: e.currentTarget.value || undefined })} />
      </label>
      <label className="bo-field">
        <span className="bo-field__label">Groupe</span>
        <input className="bo-input" list="bo-light-groups" value={light.group ?? ''} placeholder="Sans groupe" onChange={(e) => onChange({ group: e.currentTarget.value || undefined })} />
        <datalist id="bo-light-groups">
          {groups.map((g) => (
            <option key={g} value={g} />
          ))}
        </datalist>
      </label>
      <Switch label="Allumée" checked={light.enabled !== false} onChange={(v) => onChange({ enabled: v ? undefined : false })} />
      <div className="bo-field">
        <span className="bo-field__label">Position (m)</span>
        <XYZ value={light.position as Vec3} onChange={(position) => onChange({ position })} />
        <div className="bo-row">
          <Button on={gizmo} icon={<Icon.move size={15} />} disabled={!viewer?.editor} onClick={onGizmo}>
            Déplacer au gizmo
          </Button>
        </div>
      </div>
      <ColorField label="Couleur" value={d.color} onChange={(color) => onChange({ color })} />
      <Slider label="Intensité" min={0} max={500} step={0.5} unit={null} value={d.intensity} onChange={(intensity) => onChange({ intensity })} />
      <span className="bo-field__hint">1 : à 1 m, une surface face à la lumière reçoit l’équivalent de sa texture ; à 5 m, il en faut 25.</span>
      <Slider label="Portée" min={0} max={100} step={0.5} unit="m" value={d.range} onChange={(range) => onChange({ range })} />
      <span className="bo-field__hint">Au-delà, plus aucune lumière (0 : sans limite, déconseillé). Sphère en filaire dans l’aperçu.</span>
      <Slider label="Atténuation" min={0} max={2} step={0.05} unit={null} value={d.decay} onChange={(decay) => onChange({ decay })} />
      <span className="bo-field__hint">2 : physique (décroît avec le carré de la distance) ; 0 : constante jusqu’à la portée.</span>
      <TimelineDrive target={`pl:${light.id}`} label="Couleur, intensité et portée" />
      <div className="bo-row">
        <Button icon={<Icon.copy size={15} />} onClick={onDuplicate}>
          Dupliquer
        </Button>
        <Button variant="ghost" icon={<Icon.trash size={15} />} onClick={onDelete}>
          Supprimer
        </Button>
      </div>
    </div>
  );
}

const shapeLabel = (v: CullVolumeDef) => (v.shape === 'sphere' ? 'sphère' : v.shape === 'cylinder' ? 'cylindre' : 'boîte');
const shapeIcon = (v: CullVolumeDef) => (v.shape === 'sphere' ? <Icon.globe size={15} /> : v.shape === 'cylinder' ? <Icon.cylinder size={15} /> : <Icon.box size={15} />);
const SHAPE_NAME = { box: 'Boîte', sphere: 'Sphère', cylinder: 'Cylindre' } as const;

/**
 * Section « Lumières » de l'outliner. `lighting` : état de la structure (scene.json) ;
 * `objects` : objets de la scène (cibles des volumes).
 */
export function LightingSection({
  lighting,
  objects,
  onChange,
}: {
  lighting: LightingDef | undefined;
  objects: { id: string; name?: string }[];
  onChange: (next: LightingDef) => void;
}) {
  const viewer = useViewer();
  const [sel, setSel] = useState<string | null>(null);
  const [gizmo, setGizmo] = useState<Gizmo>(null);
  // Dernier état connu : les rappels du gizmo (plusieurs par image) partent toujours du plus récent.
  const latest = useRef(lighting);
  latest.current = lighting;
  const commit = (next: LightingDef) => {
    latest.current = next;
    onChange(next);
  };

  // Éléments pilotés par une timeline : l'inspecteur montre la valeur à l'heure du curseur.
  useHour();
  const env: Env = liveValues(viewer, 'environment', { ...DEFAULT_ENVIRONMENT, ...lighting?.environment });
  const sun: Sun = liveValues(viewer, 'sun', { ...DEFAULT_SUN, ...lighting?.sun });
  const volumes = lighting?.cullVolumes ?? [];
  const activeCount = volumes.filter((v) => v.enabled !== false).length;
  const lights = lighting?.pointLights ?? [];
  const maxLights = viewer?.lighting.maxPointLights ?? MAX_POINT_LIGHTS.desktop;
  const lightsOn = lights.filter((l) => l.enabled !== false).length;

  // Repères (soleil, volumes) affichés tant que l'outliner est ouvert ; gizmo retiré au changement de sélection.
  useEffect(() => {
    viewer?.lighting.showHelpers(true);
    return () => {
      viewer?.lighting.showHelpers(false);
      viewer?.editor?.detachGizmo();
    };
  }, [viewer]);
  useEffect(() => {
    const ed = viewer?.editor;
    if (!ed) return;
    ed.detachGizmo();
    setGizmo(null);
    const obj = sel?.startsWith('vol:')
      ? viewer.lighting.volumeObject(sel.slice(4))
      : sel?.startsWith('pl:')
        ? viewer.lighting.pointLightObject(sel.slice(3))
        : sel?.startsWith('ps:')
          ? viewer.lighting.probes.shapeObject(sel.slice(3))
          : null;
    ed.highlight(obj);
    viewer.lighting.focusHelper(sel);
    return () => {
      ed.highlight(null);
      viewer.lighting.focusHelper(null);
    };
  }, [viewer, sel]);
  // Volume sélectionné : poignées sur ses faces pour le redimensionner (comme la zone d'une œuvre).
  const selVolShape = sel?.startsWith('vol:') ? volumes.find((v) => v.id === sel.slice(4))?.shape : undefined;
  useEffect(() => {
    const ed = viewer?.editor;
    if (!ed || !sel?.startsWith('vol:')) return;
    const id = sel.slice(4);
    const obj = viewer.lighting.volumeObject(id);
    ed.editHandles(obj, (t) => patchVolume(id, { position: t.position, scale: t.scale.map((x) => Math.max(0.01, Math.abs(x))) as Vec3 }));
    return () => ed.editHandles(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewer, sel, selVolShape]);
  // Forme de sondes sélectionnée : mêmes poignées.
  const probes = lighting?.probes ?? {};
  const shapes = probes.shapes ?? [];
  const selShapeKind = sel?.startsWith('ps:') ? shapes.find((v) => v.id === sel.slice(3))?.shape : undefined;
  useEffect(() => {
    const ed = viewer?.editor;
    if (!ed || !sel?.startsWith('ps:')) return;
    const id = sel.slice(3);
    const obj = viewer.lighting.probes.shapeObject(id);
    ed.editHandles(obj, (t) => patchShape(id, { position: t.position, scale: t.scale.map((x) => Math.max(0.01, Math.abs(x))) as Vec3 }));
    return () => ed.editHandles(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewer, sel, selShapeKind]);

  const patchEnv = (patch: EnvironmentDef) => {
    const cur = latest.current;
    commit({ ...cur, environment: { ...cur?.environment, ...patch } });
    viewer?.time.hold();
    viewer?.lighting.setEnvironment(patch);
  };
  const patchSun = (patch: SunDef) => {
    const cur = latest.current;
    commit({ ...cur, sun: { ...cur?.sun, ...patch } });
    viewer?.time.hold();
    viewer?.lighting.setSun(patch);
    if (patch.enabled === false && gizmo) {
      viewer?.editor?.detachGizmo();
      setGizmo(null);
    }
  };
  const setVolumes = (list: CullVolumeDef[]) => {
    const cur = latest.current;
    commit({ ...cur, cullVolumes: list.length ? list : undefined });
    viewer?.lighting.setVolumes(list);
  };
  const patchVolume = (id: string, patch: Partial<CullVolumeDef>) => {
    const list = (latest.current?.cullVolumes ?? []).map((v) => (v.id === id ? Object.fromEntries(Object.entries({ ...v, ...patch }).filter(([, x]) => x !== undefined)) as unknown as CullVolumeDef : v));
    setVolumes(list);
    const obj = viewer?.lighting.volumeObject(id);
    if (obj && sel === `vol:${id}`) viewer?.editor?.highlight(obj);
  };

  const setLights = (list: PointLightDef[]) => {
    const cur = latest.current;
    commit({ ...cur, pointLights: list.length ? list : undefined });
    viewer?.time.hold();
    viewer?.lighting.setPointLights(list);
  };
  const patchLight = (id: string, patch: Partial<PointLightDef>) => {
    const list = (latest.current?.pointLights ?? []).map((l) => (l.id === id ? (Object.fromEntries(Object.entries({ ...l, ...patch }).filter(([, x]) => x !== undefined)) as unknown as PointLightDef) : l));
    setLights(list);
    const obj = viewer?.lighting.pointLightObject(id);
    if (obj && sel === `pl:${id}`) viewer?.editor?.highlight(obj);
  };
  /** Position à 8 m devant la caméra de la vue. */
  const inFront = (dist: number): Vec3 => {
    const cam = viewer?.editor?.viewCamera;
    const p = cam ? cam.getWorldDirection(cam.position.clone()).multiplyScalar(dist).add(cam.position) : null;
    const r = (x: number) => Math.round(x * 100) / 100;
    return p ? [r(p.x), r(p.y), r(p.z)] : [0, 0, 0];
  };
  const addLight = () => {
    let i = lights.length + 1;
    while (lights.some((l) => l.id === `lumiere-${i}`)) i++;
    const id = `lumiere-${i}`;
    const group = sel?.startsWith('pl:') ? lights.find((l) => l.id === sel.slice(3))?.group : undefined;
    setLights([...lights, { id, name: `Lumière ${i}`, position: inFront(8), ...DEFAULT_POINT_LIGHT, ...(group ? { group } : {}) }]);
    setSel(`pl:${id}`);
  };
  /** Nom d'une copie : « Boîte 1 (copie) », puis « (copie 2) »… sans empiler les suffixes. */
  const copyName = (name: string, taken: (string | undefined)[]) => {
    const base = name.replace(/(\s*\(copie(?: \d+)?\))+$/, '').slice(0, 45);
    let n = 1;
    const label = () => `${base} (copie${n > 1 ? ` ${n}` : ''})`;
    while (taken.includes(label())) n++;
    return label();
  };
  const duplicateLight = (l: PointLightDef) => {
    let i = lights.length + 1;
    while (lights.some((x) => x.id === `lumiere-${i}`)) i++;
    const id = `lumiere-${i}`;
    setLights([...lights, { ...structuredClone(l), id, name: copyName(l.name || l.id, lights.map((x) => x.name)), position: [l.position[0] + 1, l.position[1], l.position[2]] }]);
    setSel(`pl:${id}`);
  };
  const removeLight = (id: string) => {
    setLights(lights.filter((l) => l.id !== id));
    setSel(null);
  };
  const toggleLightGizmo = (id: string) => {
    const ed = viewer?.editor;
    const obj = viewer?.lighting.pointLightObject(id);
    if (!ed || !obj) return;
    if (gizmo) {
      ed.detachGizmo();
      setGizmo(null);
      ed.highlight(obj);
      return;
    }
    ed.attachObject(`pl:${id}`, obj, 'translate', (t) => patchLight(id, { position: t.position }));
    setGizmo('translate');
  };

  const newId = () => {
    let i = volumes.length + 1;
    while (volumes.some((v) => v.id === `volume-${i}`)) i++;
    return `volume-${i}`;
  };
  /** Nouveau volume à 15 m devant la caméra de la vue. */
  const addVolume = (shape: CullVolumeDef['shape']) => {
    const cam = viewer?.editor?.viewCamera;
    const p = cam ? cam.getWorldDirection(cam.position.clone()).multiplyScalar(15).add(cam.position) : null;
    const r = (x: number) => Math.round(x * 100) / 100;
    const id = newId();
    const group = sel?.startsWith('vol:') ? volumes.find((v) => v.id === sel.slice(4))?.group : undefined;
    const v: CullVolumeDef = { id, name: `${SHAPE_NAME[shape]} ${id.split('-')[1]}`, shape, position: p ? [r(p.x), r(p.y), r(p.z)] : [0, 0, 0], rotation: [0, 0, 0], scale: [4, 4, 4], ...(group ? { group } : {}) };
    setVolumes([...volumes, v]);
    setSel(`vol:${id}`);
  };
  const duplicate = (v: CullVolumeDef) => {
    const id = newId();
    const copy: CullVolumeDef = { ...structuredClone(v), id, name: copyName(v.name || v.id, volumes.map((x) => x.name)), position: [v.position[0] + 1, v.position[1], v.position[2]] };
    setVolumes([...volumes, copy]);
    setSel(`vol:${id}`);
  };
  const remove = (id: string) => {
    setVolumes(volumes.filter((v) => v.id !== id));
    setSel(null);
  };

  // ---- Sondes de lumière : formes de remplissage et réglages ----
  const setProbes = (next: ProbesDef) => {
    const cur = latest.current;
    const clean = Object.fromEntries(Object.entries(next).filter(([, x]) => x !== undefined && !(Array.isArray(x) && !x.length))) as ProbesDef;
    commit({ ...cur, probes: Object.keys(clean).length ? clean : undefined });
    viewer?.lighting.probes.set(clean);
  };
  const patchProbes = (patch: Partial<ProbesDef>) => setProbes({ ...latest.current?.probes, ...patch });
  const setShapes = (list: ProbeShapeDef[]) => patchProbes({ shapes: list.length ? list : undefined });
  const patchShape = (id: string, patch: Partial<ProbeShapeDef>) => {
    const list = (latest.current?.probes?.shapes ?? []).map((v) => (v.id === id ? (Object.fromEntries(Object.entries({ ...v, ...patch }).filter(([, x]) => x !== undefined)) as unknown as ProbeShapeDef) : v));
    setShapes(list);
    const obj = viewer?.lighting.probes.shapeObject(id);
    if (obj && sel === `ps:${id}`) viewer?.editor?.highlight(obj);
  };
  const newShapeId = () => {
    let i = shapes.length + 1;
    while (shapes.some((v) => v.id === `forme-${i}`)) i++;
    return `forme-${i}`;
  };
  /** Nouvelle forme de 10 m à 15 m devant la caméra de la vue. */
  const addShape = (shape: ProbeShapeDef['shape']) => {
    const id = newShapeId();
    const group = sel?.startsWith('ps:') ? shapes.find((v) => v.id === sel.slice(3))?.group : undefined;
    setShapes([...shapes, { id, name: `${SHAPE_NAME[shape]} ${id.split('-')[1]}`, shape, position: inFront(15), rotation: [0, 0, 0], scale: [10, 10, 10], ...(group ? { group } : {}) }]);
    setSel(`ps:${id}`);
  };
  const duplicateShape = (v: ProbeShapeDef) => {
    const id = newShapeId();
    setShapes([...shapes, { ...structuredClone(v), id, name: copyName(v.name || v.id, shapes.map((x) => x.name)), position: [v.position[0] + 1, v.position[1], v.position[2]] }]);
    setSel(`ps:${id}`);
  };
  const removeShape = (id: string) => {
    setShapes(shapes.filter((v) => v.id !== id));
    setSel(null);
  };
  const toggleShapeGizmo = (id: string, mode: Exclude<Gizmo, null>) => {
    const ed = viewer?.editor;
    const obj = viewer?.lighting.probes.shapeObject(id);
    if (!ed || !obj) return;
    if (gizmo === mode) {
      ed.detachGizmo();
      setGizmo(null);
      ed.highlight(obj);
      return;
    }
    ed.attachObject(`ps:${id}`, obj, mode, (t) => patchShape(id, { position: t.position, rotation: t.rotation, scale: t.scale.map((x) => Math.max(0.01, Math.abs(x))) as Vec3 }));
    setGizmo(mode);
  };
  const shapeGroups = [...new Set(shapes.map((v) => v.group).filter((g): g is string => !!g))];
  const shapesByGroup: [string | null, ProbeShapeDef[]][] = [...shapeGroups.map((g) => [g, shapes.filter((v) => v.group === g)] as [string, ProbeShapeDef[]]), [null, shapes.filter((v) => !v.group)]];
  const setShapeGroupEnabled = (g: string, on: boolean) => setShapes(shapes.map((v) => (v.group === g ? { ...v, enabled: on ? undefined : false } : v)));
  const shapesOn = shapes.filter((v) => v.enabled !== false).length;
  const probeLayout = viewer?.lighting.probes.layout() ?? null;
  const probeCaptured = viewer?.lighting.probes.captured ?? null;

  const toggleSunGizmo = () => {
    const ed = viewer?.editor;
    if (!ed || !viewer) return;
    if (gizmo) {
      ed.detachGizmo();
      setGizmo(null);
      return;
    }
    ed.attachObject('light:sun', viewer.lighting.sunHandle, 'translate', () => patchSun(viewer.lighting.sunFromHandle()));
    setGizmo('translate');
  };
  const toggleVolumeGizmo = (id: string, mode: Exclude<Gizmo, null>) => {
    const ed = viewer?.editor;
    const obj = viewer?.lighting.volumeObject(id);
    if (!ed || !obj) return;
    if (gizmo === mode) {
      ed.detachGizmo();
      setGizmo(null);
      ed.highlight(obj);
      return;
    }
    ed.attachObject(`vol:${id}`, obj, mode, (t) => patchVolume(id, { position: t.position, rotation: t.rotation, scale: t.scale.map((x) => Math.max(0.01, Math.abs(x))) as Vec3 }));
    setGizmo(mode);
  };

  // Volumes par groupe (ordre d'apparition) ; sans groupe en dernier.
  const groups = [...new Set(volumes.map((v) => v.group).filter((g): g is string => !!g))];
  const byGroup: [string | null, CullVolumeDef[]][] = [...groups.map((g) => [g, volumes.filter((v) => v.group === g)] as [string, CullVolumeDef[]]), [null, volumes.filter((v) => !v.group)]];
  const setGroupEnabled = (g: string, on: boolean) => setVolumes(volumes.map((v) => (v.group === g ? { ...v, enabled: on ? undefined : false } : v)));
  const lightGroups = [...new Set(lights.map((l) => l.group).filter((g): g is string => !!g))];
  const lightsByGroup: [string | null, PointLightDef[]][] = [...lightGroups.map((g) => [g, lights.filter((l) => l.group === g)] as [string, PointLightDef[]]), [null, lights.filter((l) => !l.group)]];
  const setLightGroupEnabled = (g: string, on: boolean) => setLights(lights.map((l) => (l.group === g ? { ...l, enabled: on ? undefined : false } : l)));
  /** En-tête d'un groupe repliable : nom, nombre, interrupteur du groupe. */
  const groupHead = (g: string, count: number, anyOn: boolean, set: (on: boolean) => void) => (
    <div className="bo-outliner__group bo-outliner__group--sub">
      <span>{g}</span>
      <span className="bo-tag">{count}</span>
      <button type="button" className="bo-outliner__eye" title={anyOn ? 'Désactiver le groupe' : 'Activer le groupe'} aria-label={anyOn ? 'Désactiver le groupe' : 'Activer le groupe'} onClick={() => set(!anyOn)}>
        {anyOn ? <Icon.eye size={15} /> : <Icon.close size={15} />}
      </button>
    </div>
  );

  const row = (key: string, icon: ReactNode, name: string, tag: string, toggle?: { on: boolean; set: (v: boolean) => void }, child = false) => (
    <li key={key} role="option" aria-selected={sel === key} className={`bo-outliner__row${child ? ' bo-outliner__row--child' : ''}${sel === key ? ' is-on' : ''}${toggle && !toggle.on ? ' is-hidden' : ''}`}>
      <button type="button" className="bo-outliner__main" aria-pressed={sel === key} onClick={() => setSel((s) => (s === key ? null : key))}>
        <span className="bo-outliner__icon">{icon}</span>
        <span className="bo-outliner__name">{name}</span>
        <span className="bo-tag">{tag}</span>
      </button>
      {toggle && (
        <button type="button" className="bo-outliner__eye" aria-label={toggle.on ? 'Désactiver' : 'Activer'} title={toggle.on ? 'Désactiver' : 'Activer'} onClick={() => toggle.set(!toggle.on)}>
          {toggle.on ? <Icon.eye size={15} /> : <Icon.close size={15} />}
        </button>
      )}
    </li>
  );

  const envLabel = env.mode === 'hdr' && env.file ? env.file.split('/').pop()! : env.mode === 'sky' ? 'ciel (shader)' : `couleur ${env.color}`;
  const selVolume = sel?.startsWith('vol:') ? volumes.find((v) => v.id === sel.slice(4)) : undefined;
  const selLight = sel?.startsWith('pl:') ? lights.find((l) => l.id === sel.slice(3)) : undefined;
  const selShape = sel?.startsWith('ps:') ? shapes.find((v) => v.id === sel.slice(3)) : undefined;
  return (
    <>
      <ul className="bo-outliner" role="listbox" aria-label="Lumières de la scène">
        {row('environment', <Icon.globe size={15} />, 'Environnement', `${envLabel} · ${env.intensity}`)}
        {row('sun', <Icon.sun size={15} />, 'Soleil', sun.enabled ? `${Math.round(sun.azimuth)}° / ${Math.round(sun.elevation)}° · ${sun.intensity}` : 'éteint', { on: sun.enabled, set: (enabled) => patchSun({ enabled }) })}
      </ul>
      <div className="bo-outliner__group">
        <span>Lumières ponctuelles</span>
        <span className={`bo-tag${lightsOn > maxLights ? ' bo-tag--warn' : ''}`} title={`Au plus ${maxLights} lumières allumées à la fois sur cet appareil`}>
          {lightsOn} / {maxLights}
        </span>
        <Button variant="ghost" icon={<Icon.plus size={15} />} title="Nouvelle lumière (devant la caméra)" onClick={addLight} />
      </div>
      {lightsOn > MAX_POINT_LIGHTS.mobile && (
        <p className="bo-warn">
          {lightsOn > maxLights ? `Plus de ${maxLights} lumières allumées : les suivantes sont ignorées. ` : ''}Sur mobile, seules les {MAX_POINT_LIGHTS.mobile} premières sont
          allumées.
        </p>
      )}
      <ul className="bo-outliner" role="listbox" aria-label="Lumières ponctuelles">
        {lightsByGroup.map(([g, list]) =>
          !list.length ? null : (
            <li key={g ?? '-'} className="bo-outliner__nest">
              {g && groupHead(g, list.length, list.some((l) => l.enabled !== false), (on) => setLightGroupEnabled(g, on))}
              <ul className="bo-outliner">
                {list.map((l) =>
                  row(`pl:${l.id}`, <Icon.target size={15} />, l.name || l.id, `${l.intensity ?? DEFAULT_POINT_LIGHT.intensity} · ${l.range ?? DEFAULT_POINT_LIGHT.range} m`, { on: l.enabled !== false, set: (on) => patchLight(l.id, { enabled: on ? undefined : false }) }, !!g),
                )}
              </ul>
            </li>
          ),
        )}
      </ul>
      <div className="bo-outliner__group">
        <span>Volumes de cull d’ombre</span>
        <span className={`bo-tag${activeCount > MAX_CULL_VOLUMES ? ' bo-tag--warn' : ''}`} title={`Au plus ${MAX_CULL_VOLUMES} volumes actifs à la fois`}>
          {activeCount} / {MAX_CULL_VOLUMES} actifs
        </span>
        <Button variant="ghost" icon={<Icon.box size={15} />} title="Nouvelle boîte (devant la caméra)" onClick={() => addVolume('box')} />
        <Button variant="ghost" icon={<Icon.globe size={15} />} title="Nouvelle sphère (devant la caméra)" onClick={() => addVolume('sphere')} />
        <Button variant="ghost" icon={<Icon.cylinder size={15} />} title="Nouveau cylindre, vertical (devant la caméra)" onClick={() => addVolume('cylinder')} />
      </div>
      {activeCount > MAX_CULL_VOLUMES && <p className="bo-warn">Plus de {MAX_CULL_VOLUMES} volumes actifs : les suivants (dans l’ordre de la liste) sont ignorés.</p>}
      {!volumes.length && <p className="bo-field__hint">Aucun volume. Ajoutez une boîte, une sphère ou un cylindre, puis placez-la sur une fenêtre au gizmo.</p>}
      <ul className="bo-outliner" role="listbox" aria-label="Volumes de cull d’ombre">
        {byGroup.map(([g, list]) =>
          !list.length ? null : (
            <li key={g ?? '-'} className="bo-outliner__nest">
              {g && (
                <div className="bo-outliner__group bo-outliner__group--sub">
                  <span>{g}</span>
                  <span className="bo-tag">{list.length}</span>
                  <button
                    type="button"
                    className="bo-outliner__eye"
                    title={list.some((v) => v.enabled !== false) ? 'Désactiver le groupe' : 'Activer le groupe'}
                    aria-label={list.some((v) => v.enabled !== false) ? 'Désactiver le groupe' : 'Activer le groupe'}
                    onClick={() => setGroupEnabled(g, !list.some((v) => v.enabled !== false))}
                  >
                    {list.some((v) => v.enabled !== false) ? <Icon.eye size={15} /> : <Icon.close size={15} />}
                  </button>
                </div>
              )}
              <ul className="bo-outliner">
                {list.map((v) =>
                  row(`vol:${v.id}`, shapeIcon(v), v.name || v.id, shapeLabel(v), { on: v.enabled !== false, set: (on) => patchVolume(v.id, { enabled: on ? undefined : false }) }, !!g),
                )}
              </ul>
            </li>
          ),
        )}
      </ul>
      <div className="bo-outliner__group">
        <span>Sondes de lumière</span>
        <span className={`bo-tag${shapes.length > MAX_PROBE_SHAPES ? ' bo-tag--warn' : ''}`} title={`Au plus ${MAX_PROBE_SHAPES} formes`}>
          {shapesOn} forme{shapesOn > 1 ? 's' : ''}
        </span>
        <Button variant="ghost" icon={<Icon.box size={15} />} title="Nouvelle boîte de sondes (devant la caméra)" onClick={() => addShape('box')} />
        <Button variant="ghost" icon={<Icon.globe size={15} />} title="Nouvelle sphère de sondes (devant la caméra)" onClick={() => addShape('sphere')} />
        <Button variant="ghost" icon={<Icon.cylinder size={15} />} title="Nouveau cylindre de sondes, vertical (devant la caméra)" onClick={() => addShape('cylinder')} />
      </div>
      <ul className="bo-outliner" role="listbox" aria-label="Sondes de lumière">
        {row(
          'probes',
          <Icon.gear size={15} />,
          'Réglages et capture',
          probeLayout ? `${probeLayout.count.toLocaleString('fr-FR')} sondes${probeCaptured ? (viewer?.lighting.probes.stale() ? ' · à refaire' : ' · capturées') : ''}` : 'aucune',
          { on: probes.enabled !== false, set: (on) => patchProbes({ enabled: on ? undefined : false }) },
        )}
        {shapesByGroup.map(([g, list]) =>
          !list.length ? null : (
            <li key={g ?? '-'} className="bo-outliner__nest">
              {g && groupHead(g, list.length, list.some((v) => v.enabled !== false), (on) => setShapeGroupEnabled(g, on))}
              <ul className="bo-outliner">
                {list.map((v) =>
                  row(`ps:${v.id}`, probeShapeIcon(v), v.name || v.id, `${v.mode === 'remove' ? 'retrait · ' : ''}${probeShapeLabel(v)}`, { on: v.enabled !== false, set: (on) => patchShape(v.id, { enabled: on ? undefined : false }) }, !!g),
                )}
              </ul>
            </li>
          ),
        )}
      </ul>
      {!shapes.length && <p className="bo-field__hint">Aucune forme. Ajoutez des boîtes, sphères ou cylindres qui épousent l’intérieur du bâtiment.</p>}

      {sel === 'environment' && (
        <Inspect id="light:environment" open close={() => setSel(null)} title="Environnement" subtitle={`Lumière ambiante · ${envLabel}`} icon={<Icon.globe size={15} />}>
          <EnvironmentEditor env={env} onChange={patchEnv} />
        </Inspect>
      )}
      {sel === 'sun' && (
        <Inspect id="light:sun" open close={() => setSel(null)} title="Soleil" subtitle={sun.enabled ? 'Lumière directionnelle · ombre portée' : 'Éteint'} icon={<Icon.sun size={15} />}>
          <SunEditor sun={sun} gizmo={!!gizmo} onGizmo={toggleSunGizmo} onChange={patchSun} />
        </Inspect>
      )}
      {selLight && (
        <Inspect
          id={`light:pl:${selLight.id}`}
          open
          close={() => setSel(null)}
          title={selLight.name || selLight.id}
          subtitle={`Lumière ponctuelle · sans ombre${selLight.group ? ` · ${selLight.group}` : ''}`}
          icon={<Icon.target size={15} />}
        >
          <PointLightEditor
            light={liveValues(viewer, `pl:${selLight.id}`, selLight)}
            groups={lightGroups}
            gizmo={!!gizmo}
            onGizmo={() => toggleLightGizmo(selLight.id)}
            onChange={(patch) => patchLight(selLight.id, patch)}
            onDuplicate={() => duplicateLight(selLight)}
            onDelete={() => removeLight(selLight.id)}
          />
        </Inspect>
      )}
      {sel === 'probes' && (
        <Inspect id="light:probes" open close={() => setSel(null)} title="Sondes de lumière" subtitle="Réglages et capture" icon={<Icon.gear size={15} />}>
          <ProbesSettings probes={probes} objects={objects} onChange={patchProbes} />
        </Inspect>
      )}
      {selShape && (
        <Inspect
          id={`light:ps:${selShape.id}`}
          open
          close={() => setSel(null)}
          title={selShape.name || selShape.id}
          subtitle={`Forme de sondes · ${selShape.mode === 'remove' ? 'retrait' : 'ajout'} · ${probeShapeLabel(selShape)}${selShape.group ? ` · ${selShape.group}` : ''}`}
          icon={probeShapeIcon(selShape)}
        >
          <ProbeShapeEditor
            shape={selShape}
            groups={shapeGroups}
            gizmo={gizmo}
            onGizmo={(mode) => toggleShapeGizmo(selShape.id, mode)}
            onChange={(patch) => patchShape(selShape.id, patch)}
            onDuplicate={() => duplicateShape(selShape)}
            onDelete={() => removeShape(selShape.id)}
            gridYaw={probes.yaw ?? 0}
            onAlignGrid={(yaw) => patchProbes({ yaw: yaw || undefined })}
          />
        </Inspect>
      )}
      {selVolume && (
        <Inspect
          id={`light:vol:${selVolume.id}`}
          open
          close={() => setSel(null)}
          title={selVolume.name || selVolume.id}
          subtitle={`Volume de cull d’ombre · ${shapeLabel(selVolume)}${selVolume.group ? ` · ${selVolume.group}` : ''}`}
          icon={shapeIcon(selVolume)}
        >
          <VolumeEditor
            volume={selVolume}
            groups={groups}
            objects={objects}
            gizmo={gizmo}
            onGizmo={(mode) => toggleVolumeGizmo(selVolume.id, mode)}
            onChange={(patch) => patchVolume(selVolume.id, patch)}
            onDuplicate={() => duplicate(selVolume)}
            onDelete={() => remove(selVolume.id)}
          />
        </Inspect>
      )}
    </>
  );
}
