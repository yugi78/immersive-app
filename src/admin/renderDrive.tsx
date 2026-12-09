import { useReducer } from 'react';
import { useViewer } from './bridge';
import { Slider } from './fields';
import { TimelineDrive, useHour } from './timelineDrive';
import { useStructure } from './structureStore';

/**
 * RENDU PILOTÉ PAR LE JOUR / NUIT (onglet Rendu, en local) : exposition, bloom et brume
 * peuvent suivre une timeline (même logique d'états que l'éclairage). Les curseurs
 * ci-dessous règlent l'aperçu à l'heure du curseur ; « Enregistrer l'état actuel » les
 * garde dans l'état de cette heure. Les réglages fixes (au-dessus) servent hors timeline.
 */
export function RenderDrive() {
  const viewer = useViewer();
  useHour();
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  const driven = !!viewer?.time.driverOf('render');
  const v = viewer?.time.capture('render') ?? null;
  const num = (k: string) => Math.round(Number(v?.[k] ?? 0) * 100) / 100;

  const setPost = (patch: Record<string, number>) => {
    viewer?.time.hold();
    viewer?.setPost(patch);
    refresh();
  };
  const setMist = (patch: Record<string, number | string>) => {
    viewer?.time.hold();
    viewer?.setMist(patch);
    refresh();
  };

  return (
    <div className="bo-field">
      {driven && v && (
        <>
          <span className="bo-field__hint">Valeurs de l’aperçu à l’heure du curseur : réglez-les puis enregistrez-les dans l’état de cette heure.</span>
          <Slider label="Exposition" min={0.1} max={4} step={0.01} unit={null} value={num('exposure')} onChange={(exposure) => setPost({ exposure })} />
          <Slider label="Bloom — seuil" min={0} max={4} step={0.01} unit={null} value={num('bloomThreshold')} onChange={(bloomThreshold) => setPost({ bloomThreshold })} />
          <Slider label="Bloom — force" min={0} max={3} step={0.01} unit={null} value={num('bloomStrength')} onChange={(bloomStrength) => setPost({ bloomStrength })} />
          <Slider label="Brume — début" min={0} max={3000} step={10} value={num('mistStart')} onChange={(startDistance) => setMist({ startDistance })} />
          <Slider label="Brume — fin" min={0} max={3000} step={10} value={num('mistEnd')} onChange={(endDistance) => setMist({ endDistance })} />
          <label className="bo-field bo-color">
            <span className="bo-color__swatch" style={{ background: String(v.mistColor) }}>
              <input type="color" value={String(v.mistColor)} onChange={(e) => setMist({ color: e.currentTarget.value })} />
            </span>
            <span className="bo-switch__text">
              <span className="bo-field__label">Brume — couleur</span>
              <span className="bo-field__hint bo-mono">{String(v.mistColor).toUpperCase()}</span>
            </span>
          </label>
          <span className="bo-field__hint">Le bloom doit être activé (au-dessus) pour que sa force et son seuil comptent.</span>
        </>
      )}
      <TimelineDrive target="render" label="Exposition, bloom et brume" />
    </div>
  );
}

/**
 * Avertissement dans les groupes Brume, Exposition et Bloom : quand une timeline jour / nuit
 * pilote le rendu, elle remplace ces réglages fixes (ils ne servent qu'hors timeline).
 */
export function RenderDrivenNotice() {
  const { state } = useStructure();
  const t = state.lighting?.timelines?.find((x) => x.targets.includes('render'));
  if (!t) return null;
  return (
    <span className="bo-field__hint">
      Piloté par la timeline « {t.name} » : ces réglages fixes ne s’appliquent pas. Réglez-les à l’heure voulue dans « Jour / nuit (en local) », en bas de cet onglet, ou retirez le rendu de cette timeline.
    </span>
  );
}
