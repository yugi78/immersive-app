import { useReducer, type ReactNode } from 'react';
import { useViewer } from './bridge';
import { Slider } from './fields';
import { TimelineDrive, useDayNight, useHour } from './timelineDrive';
import { useStructure } from './structureStore';

/**
 * RENDU › JOUR / NUIT : exposition, bloom, brume et atmosphère réunis. Un seul jeu de
 * curseurs : réglages fixes quand le jour / nuit est coupé ou que le rendu n'est confié à
 * aucune timeline ; sinon, les valeurs pilotées (exposition, seuil et force du bloom,
 * brume) règlent l'état de l'heure du curseur, à enregistrer dans cet état.
 * Les autres réglages (tone mapping, rayon du bloom, atmosphère…) restent fixes.
 */
export function RenderDayNight({ fields, full }: { fields: Record<string, ReactNode>; full: boolean }) {
  if (!full) return <>{Object.values(fields)}</>;
  return <RenderDayNightLocal fields={fields} />;
}

function RenderDayNightLocal({ fields: f }: { fields: Record<string, ReactNode> }) {
  const viewer = useViewer();
  const { state } = useStructure();
  const { enabled } = useDayNight();
  useHour();
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  const tl = enabled ? (state.lighting?.timelines?.find((t) => t.targets.includes('render')) ?? null) : null;
  const v = tl && viewer?.time.driverOf('render') ? viewer.time.capture('render') : null;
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
  const head = (t: string) => <span className="bo-subhead">{t}</span>;

  return (
    <>
      <span className="bo-field__hint">
        {!enabled
          ? 'Jour / nuit coupé (Expérience › Jour / nuit) : ces réglages s’appliquent tels quels.'
          : v
            ? `Piloté par la timeline « ${tl!.name} » : exposition, bloom (seuil, force) et brume ci-dessous sont les valeurs de l’heure du curseur. Enregistre-les dans l’état de cette heure, en bas du groupe.`
            : 'Jour / nuit actif, mais le rendu n’est confié à aucune timeline : ces réglages s’appliquent tels quels (choix de la timeline en bas du groupe).'}
      </span>

      {head('Exposition')}
      {v ? <Slider label="Exposition" min={0.1} max={4} step={0.01} unit={null} value={num('exposure')} onChange={(exposure) => setPost({ exposure })} /> : f.postExposure}
      {f.postToneMapping}

      {head('Bloom')}
      {f.bloomEnabled}
      {v ? (
        <>
          <Slider label="Bloom — seuil" min={0} max={4} step={0.01} unit={null} value={num('bloomThreshold')} onChange={(bloomThreshold) => setPost({ bloomThreshold })} />
          <Slider label="Bloom — force" min={0} max={3} step={0.01} unit={null} value={num('bloomStrength')} onChange={(bloomStrength) => setPost({ bloomStrength })} />
        </>
      ) : (
        <>
          {f.bloomThreshold}
          {f.bloomStrength}
        </>
      )}
      {f.bloomRadius}

      {head('Brume')}
      {v ? (
        <>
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
        </>
      ) : (
        <>
          {f.mistStart}
          {f.mistEnd}
          {f.mistColor}
        </>
      )}
      {f.mistLit}

      {head('Atmosphère')}
      <SplatCutNotice />
      {f.atmoEnabled}
      {f.atmoDensity}
      {f.atmoHeight}
      {f.atmoFalloff}
      {f.atmoColor}
      {f.atmoSunGlow}
      {f.atmoSunFocus}
      {f.atmoProbeTint}
      {f.atmoShafts}
      {f.atmoMaxDistance}

      {enabled && <TimelineDrive target="render" label="Exposition, bloom et brume" />}
    </>
  );
}

/**
 * Effets coupés d'office quand les nuages de splats sont affichés (ils n'écrivent pas la
 * profondeur) : flou de profondeur, occlusion ambiante, atmosphère, halos.
 */
export function SplatCutNotice() {
  const { state } = useStructure();
  const splat = (state.renderMode ?? (state.objects.some((o) => o.type === 'splat') ? 'splat' : 'mesh')) === 'splat';
  if (!splat) return null;
  return (
    <span className="bo-field__hint bo-field__hint--warn">
      Effet coupé tant que les nuages de splats sont affichés (mode « Splats + maillages », panneau Live › Objets affichés) : les splats
      n’écrivent pas la profondeur. Le réglage est gardé.
    </span>
  );
}
