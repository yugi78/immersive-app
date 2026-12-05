import { useEffect, useState } from 'react';
import { DEFAULT_PROBES, type ProbeShapeDef, type ProbesDef } from '../viewer/config/scene-model';
import type { Vec3 } from '../viewer/config/types';
import { formatHour } from '../viewer/scene/timeOfDay';
import { useViewer } from './bridge';
import { activeProject } from './project';
import { Icon } from './icons';
import { Slider } from './fields';
import { Button, XYZ } from './tourFields';

/**
 * SONDES DE LUMIÈRE (back-office, usage local) : la lumière qui rebondit à l'intérieur,
 * capturée sur une grille de sondes. Une FORME DE REMPLISSAGE faite de primitives (boîtes,
 * sphères, cylindres ; en mode « ajouter » ou « retirer ») dit où poser les sondes ; un
 * ESPACEMENT unique règle leur nombre. Seules les sondes dans la forme sont capturées ;
 * celles prises dans un mur sont écartées (remplacées par la moyenne de leurs voisines), et
 * la lumière des sondes se fond dans la lumière globale au bord de la forme.
 */
type Gizmo = 'translate' | 'rotate' | 'scale' | null;

export const probeShapeLabel = (v: ProbeShapeDef) => (v.shape === 'sphere' ? 'sphère' : v.shape === 'cylinder' ? 'cylindre' : 'boîte');
export const probeShapeIcon = (v: ProbeShapeDef) => (v.shape === 'sphere' ? <Icon.globe size={15} /> : v.shape === 'cylinder' ? <Icon.cylinder size={15} /> : <Icon.box size={15} />);

/** Durée de capture d'une sonde pour un passage (ms) ; mesurée à chaque capture. */
let msPerProbePass = 5.5;
const estimate = (count: number, bounces: number) => (count * (bounces + 2) * msPerProbePass) / 1000;
const duration = (s: number) => (s < 60 ? `${Math.max(1, Math.round(s))} s` : `${Math.floor(s / 60)} min ${String(Math.round(s % 60)).padStart(2, '0')}`);

function Switch({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void }) {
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
 * Angle de grille équivalent entre −45° et 45° (une grille est la même tous les quarts de
 * tour), arrondi au dixième.
 */
export const gridAngle = (deg: number) => Math.round((((((deg + 45) % 90) + 90) % 90) - 45) * 10) / 10;

/** Inspecteur d'une forme de remplissage. */
export function ProbeShapeEditor({
  shape,
  groups,
  gizmo,
  onGizmo,
  onChange,
  onDuplicate,
  onDelete,
}: {
  shape: ProbeShapeDef;
  groups: string[];
  gizmo: Gizmo;
  onGizmo: (mode: Exclude<Gizmo, null>) => void;
  onChange: (patch: Partial<ProbeShapeDef>) => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  const viewer = useViewer();
  const remove = shape.mode === 'remove';
  return (
    <div className="bo-inspector">
      <p className="bo-field__hint">
        Partie de la forme de remplissage des sondes : « Ajouter » y pose des sondes, « Retirer » en enlève (une alcôve fermée, l’épaisseur d’un
        pilier…). Visible en filaire bleu (ajout) ou rouge (retrait) dans l’aperçu du back-office seulement. Poignées sur les faces pour
        redimensionner.
      </p>
      <label className="bo-field">
        <span className="bo-field__label">Nom</span>
        <input className="bo-input" maxLength={60} value={shape.name ?? ''} placeholder={shape.id} onChange={(e) => onChange({ name: e.currentTarget.value || undefined })} />
      </label>
      <label className="bo-field">
        <span className="bo-field__label">Groupe</span>
        <input className="bo-input" list="bo-probe-groups" value={shape.group ?? ''} placeholder="Sans groupe" onChange={(e) => onChange({ group: e.currentTarget.value || undefined })} />
        <datalist id="bo-probe-groups">
          {groups.map((g) => (
            <option key={g} value={g} />
          ))}
        </datalist>
      </label>
      <div className="bo-field">
        <span className="bo-field__label">Effet</span>
        <div className="bo-seg" role="radiogroup">
          <button type="button" role="radio" aria-checked={!remove} className={!remove ? 'is-on' : ''} onClick={() => onChange({ mode: undefined })}>
            Ajouter
          </button>
          <button type="button" role="radio" aria-checked={remove} className={remove ? 'is-on' : ''} onClick={() => onChange({ mode: 'remove' })}>
            Retirer
          </button>
        </div>
      </div>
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
            <button key={id} type="button" role="radio" aria-checked={shape.shape === id} className={shape.shape === id ? 'is-on' : ''} onClick={() => onChange({ shape: id })}>
              {label}
            </button>
          ))}
        </div>
      </div>
      <Switch label="Active" checked={shape.enabled !== false} onChange={(v) => onChange({ enabled: v ? undefined : false })} />
      <div className="bo-field">
        <span className="bo-field__label">Placement</span>
        <span className="bo-field__hint">Position (m)</span>
        <XYZ value={shape.position as Vec3} onChange={(position) => onChange({ position })} />
        <span className="bo-field__hint">Rotation (°)</span>
        <XYZ value={shape.rotation as Vec3} onChange={(rotation) => onChange({ rotation })} />
        <span className="bo-field__hint">{shape.shape === 'box' ? 'Dimensions (m)' : shape.shape === 'sphere' ? 'Diamètres (m)' : 'Diamètres et hauteur (m)'}</span>
        <XYZ value={shape.scale as Vec3} onChange={(scale) => onChange({ scale: scale.map((x) => Math.max(0.01, x)) as Vec3 })} />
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

/** Réglages et capture des sondes (ligne « Réglages et capture » de l'outliner). */
export function ProbesSettings({ probes, objects, onChange }: { probes: ProbesDef; objects: { id: string; name?: string }[]; onChange: (patch: Partial<ProbesDef>) => void }) {
  const viewer = useViewer();
  const api = viewer?.lighting.probes;
  const s = { ...DEFAULT_PROBES, ...probes };
  const layout = api?.layout() ?? null;
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Taille du fichier enregistré à la dernière capture (Ko). */
  const [savedKb, setSavedKb] = useState<number | null>(null);
  const [dots, setDots] = useState(false);
  const [preview, setPreview] = useState(false);
  const [, bump] = useState(0);
  const captured = api?.captured ?? null;
  const stale = api?.stale() ?? false;

  // Sondes et aperçu retirés en quittant le panneau.
  useEffect(
    () => () => {
      api?.showProbes(false);
      api?.preview(false);
    },
    [api],
  );

  const capture = async () => {
    if (!api || progress !== null) return;
    setError(null);
    setPreview(false);
    api.preview(false);
    setProgress(0);
    try {
      const r = await api.capture((p) => setProgress(p));
      if (r && r.count) msPerProbePass = r.ms / (r.count * (s.bounces + 2));
      // Fichier compact dans public/projects/<projet>/probes/ (publié avec le site), référencé
      // dans la structure : le site le charge au démarrage.
      const buf = api.file();
      if (r && buf) {
        try {
          const res = await fetch(`/__admin/probes?project=${encodeURIComponent(activeProject().slug)}&name=capture`, { method: 'POST', body: buf });
          const j = (await res.json()) as { file?: string; error?: string };
          if (!res.ok || !j.file) throw new Error(j.error ?? `erreur ${res.status}`);
          setSavedKb(Math.max(1, Math.round(buf.byteLength / 1024)));
          onChange({ capture: { file: j.file, v: Date.now(), key: r.key, hour: Math.round(r.hour * 100) / 100 } });
        } catch (e) {
          setError(`capture faite mais pas enregistrée (${e instanceof Error ? e.message : String(e)}) : elle sera perdue au rechargement de la page.`);
        }
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setProgress(null);
      bump((n) => n + 1);
    }
  };
  const ignore = probes.ignore ?? [];
  /** Formes dont l'angle (autour de la verticale) peut orienter la grille. */
  const alignable = (probes.shapes ?? []).filter((v) => v.shape === 'box').map((v) => ({ id: v.id, name: v.name || v.id, yaw: gridAngle(v.rotation[1]) }));

  return (
    <div className="bo-inspector">
      <p className="bo-field__hint">
        La lumière qui entre par les ouvertures (volumes de cull d’ombre) et rebondit à l’intérieur, capturée par une grille de sondes posées
        dans la forme de remplissage. Après un changement de forme ou d’espacement, capturer à nouveau.
      </p>
      <Switch label="Lumière des sondes" hint="Éteinte : seule la lumière globale du ciel éclaire l’intérieur" checked={s.enabled !== false} onChange={(v) => onChange({ enabled: v ? undefined : false })} />
      <Slider label="Espacement entre sondes (m)" min={0.5} max={20} step={0.5} unit={null} value={s.spacing} onChange={(spacing) => onChange({ spacing })} />
      <Slider label="Orientation de la grille (°)" min={-45} max={45} step={0.1} unit={null} value={gridAngle(s.yaw)} onChange={(yaw) => onChange({ yaw: yaw || undefined })} />
      <label className="bo-field">
        <span className="bo-field__hint">
          Rotation autour de la verticale, pour suivre les murs d’un édifice tourné (sinon, effet d’escalier le long des murs).
        </span>
        <select
          className="bo-input"
          value=""
          disabled={!alignable.length}
          onChange={(e) => {
            const v = alignable.find((x) => x.id === e.currentTarget.value);
            if (v) onChange({ yaw: v.yaw || undefined });
          }}
        >
          <option value="">Aligner la grille sur une forme…</option>
          {alignable.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name} ({x.yaw.toLocaleString('fr-FR')}°){x.yaw === gridAngle(s.yaw) ? ' · alignée' : ''}
            </option>
          ))}
        </select>
      </label>
      <div className="bo-field">
        {layout?.tooBig ? (
          <span className="bo-field__hint bo-warn">Grille trop grande ({layout.resolution.join(' × ')}) : augmentez l’espacement.</span>
        ) : layout ? (
          <span className={`bo-field__hint${layout.count > 20000 ? ' bo-warn' : ''}`}>
            {layout.count.toLocaleString('fr-FR')} sondes dans la forme (grille {layout.resolution.join(' × ')}) · capture estimée à{' '}
            {duration(estimate(layout.count, s.bounces))}
          </span>
        ) : (
          <span className="bo-field__hint">Aucune forme active : ajoutez une boîte, une sphère ou un cylindre qui épouse l’intérieur.</span>
        )}
      </div>
      <Slider label="Rebonds de la lumière" min={0} max={4} step={1} unit={null} value={s.bounces} onChange={(bounces) => onChange({ bounces })} />
      <Slider label="Gain (adaptation de l’œil)" min={0} max={30} step={0.5} unit={null} value={s.gain} onChange={(gain) => onChange({ gain })} />
      <div className="bo-field">
        <span className="bo-field__label">Ignorés à la capture</span>
        <span className="bo-field__hint">Objets lointains vus seulement par les ouvertures (la ville…) : capture plus rapide.</span>
        {objects.map((o) => (
          <label key={o.id} className="bo-check">
            <input
              type="checkbox"
              checked={ignore.includes(o.id)}
              onChange={(e) => {
                const on = e.currentTarget.checked;
                const next = objects.map((x) => x.id).filter((id) => (id === o.id ? on : ignore.includes(id)));
                onChange({ ignore: next.length ? next : undefined });
              }}
            />
            <span>{o.name || o.id}</span>
          </label>
        ))}
      </div>
      <Switch
        label="Afficher les sondes"
        hint="Sphères grises avant capture, puis de la couleur de leur lumière ; rouges : prises dans un mur"
        checked={dots}
        onChange={(v) => {
          setDots(v);
          api?.showProbes(v);
        }}
      />
      <Switch
        label="Aperçu de ce que voient les sondes"
        hint="Ouvertures percées, sans découpe ni lumière globale"
        checked={preview}
        onChange={(v) => {
          setPreview(v);
          api?.preview(v);
        }}
      />
      <div className="bo-field">
        <Button icon={<Icon.camera size={15} />} disabled={!api || !layout || layout.tooBig || progress !== null} onClick={capture}>
          {progress !== null ? `Capture… ${Math.round(progress * 100)} %` : 'Capturer'}
        </Button>
        {progress !== null && (
          <div className="bo-probes__bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)}>
            <span style={{ width: `${progress * 100}%` }} />
          </div>
        )}
        {error && <p className="bo-warn">Capture interrompue : {error}</p>}
        {captured ? (
          <span className={`bo-field__hint${stale ? ' bo-warn' : ''}`}>
            {stale ? 'Forme ou espacement changés depuis la capture : capturer à nouveau. ' : ''}Capturée à {formatHour(captured.hour)} ·{' '}
            {captured.count.toLocaleString('fr-FR')} sondes, dont {captured.walls.toLocaleString('fr-FR')} dans les murs · {captured.ms ? duration(captured.ms / 1000) : 'chargée'}.{' '}
            {probes.capture?.key === captured.key
              ? `Fichier ${probes.capture.file.split('/').slice(-2).join('/')}${savedKb ? ` (${savedKb.toLocaleString('fr-FR')} Ko)` : ''}, chargé par le site : enregistrer la structure pour le garder.`
              : 'Non enregistrée : perdue au rechargement de la page.'}
          </span>
        ) : (
          <span className="bo-field__hint">Pas encore de capture.</span>
        )}
      </div>
    </div>
  );
}
