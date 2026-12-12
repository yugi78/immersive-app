import { useEffect, useRef, useState } from 'react';
import { DEFAULT_MINIMAP, type DesignConfig, type MinimapCamera, type MinimapDesign } from '../viewer/config/design';
import { isSplat } from '../viewer/config/scene-model';
import { uploadImage } from './backend';
import { useViewer } from './bridge';
import { Button } from './tourFields';
import { Icon } from './icons';
import { useStructure } from './structureStore';

const ISO = { azimuth: 45, elevation: 35.3 };

/**
 * Onglet Interface › Mini-carte. L'aperçu montre la vue de la caméra de capture
 * (orthogonale, de dessus ou isométrique), réglable à la souris ou ici ; « Capturer »
 * enregistre cette vue (objets cochés seulement) comme image de la mini-carte, avec son
 * calage : la position de la caméra de la visite tombe au bon endroit sur l'image.
 */
export function MinimapPanel({ design, onChange, readOnly }: { design: DesignConfig; onChange: (v: DesignConfig) => void; readOnly?: boolean }) {
  const viewer = useViewer();
  const { state } = useStructure();
  const m: MinimapDesign = { ...DEFAULT_MINIMAP, ...design.minimap };
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [px, setPx] = useState(2048);
  // Valeurs à jour pour les gestes de l'aperçu (rappel du viewer).
  const latest = useRef({ design, onChange });
  latest.current = { design, onChange };
  const set = (patch: Partial<MinimapDesign>) => onChange({ ...design, minimap: { ...m, ...patch } });

  const cam: MinimapCamera | null = m.camera ?? viewer?.minimapCapture.defaultCamera() ?? null;
  // Aperçu par la caméra de capture tant que l'onglet est ouvert.
  useEffect(() => {
    if (!viewer || !cam) return;
    let pending: MinimapCamera | null = null;
    let raf = 0;
    viewer.minimapCapture.start(cam, m.objects, (c) => {
      pending = c;
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const { design: d, onChange: ch } = latest.current;
        if (pending) ch({ ...d, minimap: { ...DEFAULT_MINIMAP, ...d.minimap, camera: pending } });
      });
    });
    return () => {
      cancelAnimationFrame(raf);
      viewer.minimapCapture.stop();
    };
    // Démarrage une fois par visionneuse ; les réglages suivent par set().
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewer]);
  useEffect(() => {
    if (viewer && cam) viewer.minimapCapture.set(cam, m.objects);
  }, [viewer, JSON.stringify(cam), JSON.stringify(m.objects)]); // eslint-disable-line react-hooks/exhaustive-deps

  const setCam = (patch: Partial<MinimapCamera>) => cam && set({ camera: { ...cam, ...patch } });
  const objects = state.objects;
  const ids = [...objects.map((o) => o.id), 'ign'];
  const isOn = (id: string) => !m.objects || m.objects.includes(id);
  const toggleObject = (id: string, on: boolean) => {
    const cur = m.objects ?? ids;
    const next = on ? [...new Set([...cur, id])] : cur.filter((x) => x !== id);
    set({ objects: ids.every((x) => next.includes(x)) ? undefined : next });
  };
  async function capture() {
    if (!viewer || !cam) return;
    setBusy(true);
    setMsg(null);
    try {
      const shot = await viewer.minimapCapture.capture(px);
      const url = await uploadImage(shot.blob, `minimap-${Date.now().toString(36)}.webp`);
      // Première capture : la photo garde ses couleurs (le négatif reste au choix).
      set({ image: url, matrix: shot.matrix, camera: cam, ...(m.image ? {} : { invert: false }) });
      setMsg({ ok: true, text: `Image capturée (${shot.width} × ${shot.height} px) : publiez pour l’enregistrer.` });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  }
  const check = (label: string, hint: string, on: boolean, change: (v: boolean) => void) => (
    <label className="bo-cut__row">
      <span>
        {label}
        <small className="bo-scn__hint"> {hint}</small>
      </span>
      <input type="checkbox" checked={on} disabled={readOnly} onChange={(e) => change(e.currentTarget.checked)} />
    </label>
  );
  const slider = (label: string, value: number, min: number, max: number, step: number, unit: string, change: (v: number) => void) => (
    <label className="bo-cut__row">
      <span>{label}</span>
      <span className="bo-mmcap__slider">
        <input type="range" min={min} max={max} step={step} value={value} disabled={readOnly} onChange={(e) => change(Number(e.currentTarget.value))} />
        <input className="bo-input" type="number" min={min} max={max} step={step} value={Math.round(value * 100) / 100} disabled={readOnly} onChange={(e) => change(Math.min(max, Math.max(min, Number(e.currentTarget.value) || min)))} />
        <small>{unit}</small>
      </span>
    </label>
  );

  return (
    <div className="bo-scn__wrap">
      <div className="bo-scn__section">
        <div className="bo-scn__sechead">
          <b>Caméra de capture</b>
          <small>L’aperçu montre sa vue : glisser pour tourner, clic droit pour déplacer, molette pour cadrer</small>
        </div>
        <div className="bo-mmcap__presets">
          <Button disabled={readOnly || !cam} onClick={() => setCam({ elevation: 90 })}>
            Vue de dessus
          </Button>
          <Button disabled={readOnly || !cam} onClick={() => setCam(ISO)}>
            Isométrique
          </Button>
          <Button disabled={readOnly || !viewer} onClick={() => viewer && set({ camera: viewer.minimapCapture.defaultCamera() })}>
            Toute la scène
          </Button>
        </div>
        {cam && (
          <>
            {slider('Orientation', cam.azimuth, -180, 180, 1, '°', (azimuth) => setCam({ azimuth }))}
            {slider('Inclinaison', cam.elevation, 10, 90, 0.5, '°', (elevation) => setCam({ elevation }))}
            {slider('Largeur cadrée', cam.width, 5, 2000, 1, 'm', (width) => setCam({ width }))}
          </>
        )}
      </div>
      <div className="bo-scn__section">
        <div className="bo-scn__sechead">
          <b>Objets capturés</b>
          <small>Seuls les objets cochés sont dessinés (ni interface, ni points, ni ciel)</small>
        </div>
        {objects.map((o) => (
          <label key={o.id} className="bo-cut__row">
            <span>
              {o.name || o.id}
              <small className="bo-scn__hint"> {isSplat(o) ? 'splats' : 'maillage'}</small>
            </span>
            <input type="checkbox" checked={isOn(o.id)} disabled={readOnly} onChange={(e) => toggleObject(o.id, e.currentTarget.checked)} />
          </label>
        ))}
        <label className="bo-cut__row">
          <span>
            Carte IGN
            <small className="bo-scn__hint"> si elle est affichée (Éditeur › Géoréférencement)</small>
          </span>
          <input type="checkbox" checked={isOn('ign')} disabled={readOnly} onChange={(e) => toggleObject('ign', e.currentTarget.checked)} />
        </label>
      </div>
      <div className="bo-scn__section">
        <div className="bo-scn__sechead">
          <b>Capture</b>
          <small>L’image prend les proportions de l’aperçu</small>
        </div>
        <label className="bo-cut__row">
          <span>Taille de l’image</span>
          <select className="bo-input" value={px} disabled={readOnly || busy} onChange={(e) => setPx(Number(e.currentTarget.value))}>
            <option value={1024}>1024 px (légère)</option>
            <option value={2048}>2048 px</option>
            <option value={4096}>4096 px (détaillée)</option>
          </select>
        </label>
        <div className="bo-mmcap__presets">
          <Button variant="primary" icon={<Icon.target size={15} />} disabled={readOnly || busy || !cam} onClick={() => void capture()}>
            {busy ? 'Capture…' : m.image ? 'Capturer à nouveau' : 'Capturer la mini-carte'}
          </Button>
          {m.image && (
            <Button disabled={readOnly} onClick={() => set({ image: undefined, matrix: undefined })}>
              Retirer l’image
            </Button>
          )}
        </div>
        {msg && <small className={`bo-scn__hint${msg.ok ? '' : ' is-error'}`}>{msg.text}</small>}
        {!m.image && <small className="bo-scn__hint">Sans image capturée, la mini-carte reprend l’ancien plan dessiné au chargement.</small>}
      </div>
      <div className="bo-scn__section">
        <div className="bo-scn__sechead">
          <b>Affichage</b>
          <small>La mini-carte est la forme « Mini-carte » du bouton carte, sur chaque écran</small>
        </div>
        {slider('Zoom autour de la position', Math.round((1 / m.zoom) * 10) / 10, 1, 10, 0.1, '×', (z) => set({ zoom: Math.round((1 / z) * 1000) / 1000 }))}
        <small className="bo-scn__hint">À 1×, toute l’image ; au-delà, seule la partie autour de la caméra, qui suit ses déplacements.</small>
        <label className="bo-cut__row bo-cut__row--top">
          <span>Titre</span>
          <input className="bo-input" value={m.title} maxLength={60} placeholder="Aucun titre" disabled={readOnly} onChange={(e) => set({ title: e.currentTarget.value.replace(/[<>]/g, '') })} />
        </label>
        {check('Bouton d’agrandissement', 'ouvre la carte ; son icône se règle plus bas', m.expand, (expand) => set({ expand }))}
        {check('Points des œuvres', 'sinon la position de la caméra seule', m.works, (works) => set({ works }))}
        {check('Image en négatif', 'effet « rayon X »', m.invert, (invert) => set({ invert }))}
        {check('Carte qui tourne avec la caméra', 'style GPS : la direction regardée toujours vers le haut, le nord tourne autour', m.rotate !== false, (rotate) => set({ rotate: rotate ? undefined : false }))}
        {check('Indicateur du nord', 'rond « N » au bord, dans la direction du nord', m.north !== false, (north) => set({ north: north ? undefined : false }))}
        {check('Coordonnées GPS', 'position de la caméra en direct ; un clic les copie', m.coords !== false, (coords) => set({ coords: coords ? undefined : false }))}
        {m.coords !== false && (
          <label className="bo-cut__row">
            <span>Couleur des coordonnées</span>
            <span className="bo-mmcap__slider">
              <input type="color" value={m.coordsColor ?? '#d9d9d9'} disabled={readOnly} onChange={(e) => set({ coordsColor: e.currentTarget.value })} />
              {m.coordsColor && <Button variant="ghost" disabled={readOnly} onClick={() => set({ coordsColor: undefined })}>Par défaut</Button>}
            </span>
          </label>
        )}
        <small className="bo-scn__hint">Titre vide : pas de bandeau en haut, la mini-carte est plus basse. Toute la boîte ouvre la carte.</small>
      </div>
    </div>
  );
}
