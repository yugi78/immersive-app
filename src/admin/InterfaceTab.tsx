import { Map3dEditor } from './map3dFields';
import { FieldGroup } from '@puckeditor/core';
import { useEffect, type ReactNode } from 'react';
import { SCREENS } from '../viewer/config/design';
import { bridge, useActiveWork, useUiScreen, useViewer, type InterfaceScreen } from './bridge';
import { Icon } from './icons';
import { MotionTimelineEditor } from './timelineFields';

/** Libellé de l'onglet (FieldTab) qui contient l'interface publique. */
export const INTERFACE_TAB = 'Interface';

/**
 * Onglet Interface : un sous-onglet par écran de l'interface publique (l'aperçu
 * l'affiche), plus « Styles », la bibliothèque commune. Chaque écran réunit ses
 * contenus (œuvres, carte, textes…) et ses éléments (composant, icône, position).
 */
export function InterfaceTab({ fields }: { fields: Record<string, ReactNode> }) {
  const screen = useUiScreen();
  const viewer = useViewer();
  const activeWork = useActiveWork();

  // L'aperçu suit l'écran choisi (sans rien relancer si c'est déjà lui).
  useEffect(() => {
    if (!viewer || screen === 'styles') return;
    if (viewer.ui.screen !== screen) viewer.ui.show(screen, activeWork ?? Math.max(viewer.ui.workIndex, 0));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewer, screen]);
  // Visite guidée : l'œuvre dépliée dans la liste est celle que montre l'aperçu.
  useEffect(() => {
    if (!viewer || screen !== 'tour' || activeWork === null) return;
    if (viewer.ui.workIndex !== activeWork) viewer.ui.show('tour', activeWork);
  }, [viewer, screen, activeWork]);

  const tabs: { id: InterfaceScreen; name: string; soon?: boolean }[] = [{ id: 'styles', name: 'Styles' }, ...SCREENS.map((s) => ({ id: s.id, name: s.name }))];
  const hint = screen === 'styles' ? 'Couleurs, arrondis, polices et composants, partagés par tous les écrans' : SCREENS.find((s) => s.id === screen)?.hint;
  const elements = <FieldGroup label="Éléments de l’écran" defaultExpanded>{fields.design}</FieldGroup>;

  return (
    <div className="bo-itab">
      <div className="bo-itab__tabs" role="tablist" aria-label="Écrans de l'interface">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={screen === t.id}
            disabled={t.soon}
            title={t.soon ? 'À venir' : undefined}
            className={`bo-itab__tab${screen === t.id ? ' is-on' : ''}${t.id === 'styles' ? ' is-styles' : ''}`}
            onClick={() => !t.soon && bridge.setUiScreen(t.id as InterfaceScreen)}
          >
            {t.id === 'styles' && <Icon.palette size={14} />}
            {t.name}
          </button>
        ))}
      </div>
      {hint && <p className="bo-itab__hint">{hint}</p>}

      {screen === 'styles' && fields.design}

      {screen === 'start' && (
        <>
          <FieldGroup label="Contenu" defaultExpanded>
            {fields.startEnabled}
            {fields.startTitle}
            {fields.startDescription}
            {fields.startImage}
            {fields.startButton}
            {fields.startPreview}
          </FieldGroup>
          {elements}
        </>
      )}

      {screen === 'exterior' && (
        <>
          {elements}
          <FieldGroup label="Points d’œuvre">{fields.tourThroughWalls}</FieldGroup>
          <FieldGroup label="Points d’intérêt des œuvres">{fields.tourExtSpotDist}</FieldGroup>
        </>
      )}

      {screen === 'walk' && elements}

      {screen === 'minimap' && (
        <>
          {elements}
          <FieldGroup label="Rotation du plan">
            {fields.minimapRotDesktop}
            {fields.minimapRotMobile}
          </FieldGroup>
        </>
      )}

      {screen === 'tour' && (
        <>
          <FieldGroup label="Œuvres" defaultExpanded>
            {/* Cliquer une œuvre ouvre sa fiche dans le panneau de droite. */}
            <div className="bo-works">{fields.tourWorks}</div>
          </FieldGroup>
          {elements}
          <FieldGroup label="Mouvement sur l’œuvre">
            {fields.tourLoopSpeed}
            {fields.tourResumeS}
            {fields.tourCubeResumeS}
            {fields.tourHotspotS}
          </FieldGroup>
          <FieldGroup label="Points d’intérêt « zone »">
            {fields.tourZoneDim}
            {fields.tourZoneMargin}
            {fields.tourZoneFade}
          </FieldGroup>
          <FieldGroup label="Transitions entre œuvres">
            {fields.tourEnterS}
            {fields.tourBetweenS}
            {fields.tourExitS}
          </FieldGroup>
          <FieldGroup label="Point central">
            {fields.tourViaHub}
            {fields.tourHub}
          </FieldGroup>
        </>
      )}

      {screen === 'map' && (
        <>
          <FieldGroup label="Fond" defaultExpanded>
            {fields.mapBackground}
            <p className="bo-scn__help">Titre, sous-titre et consigne : élément « Titre et consigne » ci-dessous (ou sélectionnez-le dans l’aperçu).</p>
          </FieldGroup>
          <FieldGroup label="Points de vue">{fields.mapViews}</FieldGroup>
          <FieldGroup label="Couches stratigraphiques">{fields.mapStrata}</FieldGroup>
          <FieldGroup label="Données du lieu (météo, air)">{fields.mapHud}</FieldGroup>
          <FieldGroup label="Objets 3D (par plan)">
            <Map3dEditor />
          </FieldGroup>
          <FieldGroup label="Boussole et coordonnées">
            {fields.mapCompass}
            {fields.mapCoords}
          </FieldGroup>
          {elements}
          <FieldGroup label="Plan (vue de dessus)">
            {fields.mapPlanRotDesktop}
            {fields.mapPlanRotMobile}
          </FieldGroup>
        </>
      )}

      {screen === 'motion' && (
        <>
          <FieldGroup label="Timeline et pastilles" defaultExpanded>
            <MotionTimelineEditor />
          </FieldGroup>
          <p className="bo-scn__help">Les plans du parcours se règlent dans Expérience › Modes › Parcours animé.</p>
          {elements}
        </>
      )}

      {screen === 'collection' && elements}

      {screen === 'about' && (
        <>
          <FieldGroup label="Texte des crédits" defaultExpanded>
            {fields.aboutHtml}
          </FieldGroup>
          {elements}
        </>
      )}
    </div>
  );
}
