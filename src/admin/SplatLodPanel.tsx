import { useEffect, useState } from 'react';
import { DEFAULT_SPLAT_LOD, splatLodOf, type SplatDeviceLod, type SplatLodDef } from '../viewer/config/scene-model';
import { useViewer } from './bridge';
import { Slider } from './fields';
import { Icon } from './icons';
import { saveStructure, setStructure, useStructure } from './structureStore';
import { Button } from './tourFields';

type Device = 'desktop' | 'mobile';
type Stats = NonNullable<ReturnType<NonNullable<ReturnType<typeof useViewer>>['splats']['stats']>>;

const fr = (n: number, d = 1) => n.toFixed(d).replace('.', ',');

/**
 * Onglet Rendu → « Splats : niveaux de détail » (administration complète, en local) :
 * budget de splats par image, taille minimale à l'écran et mémoire, pour ordinateur et pour
 * mobile ; détail selon la direction du regard. L'onglet de l'appareil choisi règle aussi
 * l'aperçu (« Mobile » : l'aperçu imite un mobile, sauf la mémoire). Enregistré dans
 * scene.json (structure).
 */
export function SplatLodPanel() {
  const viewer = useViewer();
  const { state, dirty, status } = useStructure();
  const lod = splatLodOf(state.splatLod);
  const [device, setDevice] = useState<Device>(() => (viewer?.splats.mobile ? 'mobile' : 'desktop'));
  const [stats, setStats] = useState<Stats | null>(null);

  // Aperçu : réglages de l'appareil choisi ; en quittant, ceux de l'appareil réel.
  useEffect(() => {
    viewer?.splats.setLod(state.splatLod, device);
  }, [viewer, state.splatLod, device]);
  useEffect(() => () => viewer?.splats.setLod(state.splatLod), [viewer]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!viewer) return;
    const tick = () => setStats(viewer.splats.stats());
    tick();
    const id = window.setInterval(tick, 500);
    return () => window.clearInterval(id);
  }, [viewer]);

  const set = (patch: Partial<SplatLodDef>) => setStructure((s) => ({ ...s, splatLod: { ...splatLodOf(s.splatLod), ...patch } }));
  const setDev = (patch: Partial<SplatDeviceLod>) => set({ [device]: { ...lod[device], ...patch } });
  const d = lod[device];
  const real: Device = viewer?.splats.mobile ? 'mobile' : 'desktop';

  if (viewer && !viewer.splats.stats()) {
    return <span className="bo-field__hint">Aucun nuage de splats dans cette scène.</span>;
  }

  return (
    <div className="bo-field">
      <div className="bo-seg bo-seg--block" role="radiogroup" aria-label="Appareil">
        {(['desktop', 'mobile'] as const).map((k) => (
          <button key={k} type="button" role="radio" aria-checked={device === k} className={device === k ? 'is-on' : ''} onClick={() => setDevice(k)}>
            {k === 'desktop' ? 'Ordinateur' : 'Mobile'}
          </button>
        ))}
      </div>
      {device !== real && <span className="bo-field__hint">L’aperçu imite cet appareil (budget, taille minimale, détail selon le regard). La mémoire reste celle de cet ordinateur.</span>}

      <Slider label="Splats affichés par image" min={0.2} max={6} step={0.1} unit="M" value={d.budget} onChange={(budget) => setDev({ budget })} />
      <span className="bo-field__hint">Spark remplit ce budget : tant qu’il en reste, il affine aussi ce qui est loin (et le télécharge).</span>
      <Slider label="Taille minimale d’un splat" min={0.5} max={6} step={0.1} unit="px" value={d.minPixels} onChange={(minPixels) => setDev({ minPixels })} />
      <span className="bo-field__hint">Au-dessus de 1 px : moins de détail invisible, moins de calcul et de téléchargement.</span>
      <Slider label="Mémoire des nuages par morceaux (.rad)" min={2} max={32} step={0.1} unit="M" value={d.memory} onChange={(memory) => setDev({ memory })} />
      <span className="bo-field__hint">Splats gardés chargés (≈ 64 octets chacun en mémoire graphique). Appliqué au chargement de la page. Mobile : 6,3 M au plus sur iPhone.</span>

      <span className="bo-field__label">Détail selon la direction du regard (tous appareils)</span>
      <Slider label="Cône de détail plein" min={0} max={180} step={1} unit="°" value={lod.coneFull} onChange={(coneFull) => set({ coneFull })} />
      <Slider label="Cône réduit (bord)" min={0} max={180} step={1} unit="°" value={lod.coneEdge} onChange={(coneEdge) => set({ coneEdge })} />
      <Slider label="Détail au bord du cône" min={0} max={1} step={0.01} unit={null} value={lod.edgeDetail} onChange={(edgeDetail) => set({ edgeDetail })} />
      <Slider label="Détail derrière la caméra" min={0} max={1} step={0.01} unit={null} value={lod.behindDetail} onChange={(behindDetail) => set({ behindDetail })} />
      <Slider label="Libérer la mémoire d’un nuage masqué après" min={0} max={60} step={1} unit="s" value={lod.releaseSeconds} onChange={(releaseSeconds) => set({ releaseSeconds })} />
      <span className="bo-field__hint">Nuage masqué (vue, outliner) ou hors de sa distance d’affichage : ses morceaux sont libérés, puis rechargés à son retour.</span>

      {stats && (
        <div className="bo-field__hint bo-mono">
          Affichés : {fr(stats.active / 1e6, 2)} M / {fr(stats.budget / 1e6, 2)} M
          <br />
          En mémoire : {fr((stats.pages * stats.pageSplats) / 1e6)} M / {fr((stats.maxPages * stats.pageSplats) / 1e6)} M ({stats.pages} / {stats.maxPages} pages)
          <br />
          Téléchargés depuis l’ouverture : {stats.chunks} morceaux · {fr(stats.downloadedMB, 0)} Mo
        </div>
      )}

      <Button icon={<Icon.undo size={15} />} disabled={!state.splatLod} onClick={() => setStructure((s) => ({ ...s, splatLod: undefined }))}>
        Valeurs par défaut
      </Button>
      <span className="bo-field__hint">
        Par défaut : ordinateur {fr(DEFAULT_SPLAT_LOD.desktop.budget)} M, {fr(DEFAULT_SPLAT_LOD.desktop.minPixels)} px · mobile {fr(DEFAULT_SPLAT_LOD.mobile.budget)} M, {fr(DEFAULT_SPLAT_LOD.mobile.minPixels)} px.
      </span>

      {(dirty || status) && (
        <div className="bo-insp__save">
          <span>{status?.text ?? 'Structure modifiée : non enregistrée.'}</span>
          <Button variant="primary" icon={<Icon.upload size={15} />} disabled={!dirty || status?.kind === 'busy'} onClick={saveStructure}>
            Enregistrer la structure
          </Button>
        </div>
      )}
    </div>
  );
}
