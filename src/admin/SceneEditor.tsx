import { createUsePuck, FieldGroup, FieldTab, Puck, type Config, type CustomField, type Data } from '@puckeditor/core';
import '@puckeditor/core/puck.css';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createViewer, type Viewer } from '../viewer';
import { type ContentBlock, type CutawayConfig, type ScenarioConfig, type SceneConfig, type StartConfig, type MapHud, type MapView, type PointMarker, type StrataDef, type TourBounds, type TourConfig, type TourHotspot, type UiConfig, type Vec3 } from '../viewer/config/types';
import { newWorkId, uniqueSlugs } from '../viewer/tour/slug';
import { bridge, useActiveWork, useUiScreen, useViewer } from './bridge';
import { INTERFACE_TAB, InterfaceTab } from './InterfaceTab';
import { checkbox, colorField, selectField, slider, Slider } from './fields';
import { normalizePost, QUALITIES, TONE_MAPPINGS, type PostConfig, type QualityId, type ToneMappingId } from '../viewer/config/post';
import { RenderDayNight, SplatCutNotice } from './renderDrive';
import { SplatLodPanel } from './SplatLodPanel';
import { Button, focusOffsetField, pointField } from './tourFields';
import { Icon } from './icons';
import { imageField, WorkSummary } from './workFields';
import { workEditorField } from './workEditor';
import { mapHudField, mapStrataField, mapViewsField } from './mapFields';
import { observerCutField, scenarioField } from './scenarioFields';
import { cutawayField, tourCutsField, type TourCuts } from './cutawayFields';
import { designField } from './designFields';
import type { DesignConfig } from '../viewer/config/design';
import { AdminLayout, type SaveState } from './AdminLayout';
import { EDITOR_TAB, TOOLS_TAB } from './tabs';
import { isFull, publishContent, trackVersion } from './backend';
import { TimelinePanel } from './TimelinePanel';
import { saveStructure, structureDirty } from './structureStore';
import { activeProject, setActiveProject } from './project';
import './admin.css';

const usePuckState = createUsePuck();

/** Réglages du vol libre : préférences d'édition de ce navigateur (jamais publiées). */
const FLY_KEY = 'immersive-app:fly';
type FlyPrefs = Partial<Pick<SceneProps, 'flySpeed' | 'observerCut' | 'observerCutFly'>>;
function loadFlyPrefs(): FlyPrefs {
  try {
    return JSON.parse(localStorage.getItem(FLY_KEY) ?? '{}') as FlyPrefs;
  } catch {
    return {};
  }
}
function saveFlyPrefs(p: SceneProps) {
  try {
    const prefs: FlyPrefs = { flySpeed: p.flySpeed, observerCut: p.observerCut, observerCutFly: p.observerCutFly };
    localStorage.setItem(FLY_KEY, JSON.stringify(prefs));
  } catch {
    // Stockage indisponible (navigation privée) : réglages non mémorisés, sans gravité.
  }
}
const flyPrefs = loadFlyPrefs();

/**
 * Back-office Puck : réglages de scène (hauteur du focus, découpe) avec aperçu
 * 3D en direct. « Publier » écrit les valeurs dans src/viewer/config/content.json
 * via l'API de dev (integrations/scene-config-api.ts).
 */

type SceneProps = {
  /** Design de l'interface publique (onglet Design UI), tel quel. */
  design: DesignConfig;
  // Écran de démarrage.
  startEnabled: boolean;
  startTitle: string;
  startDescription: string;
  startImage: string;
  startButton: string;
  /** Scénario d'ouverture (intro, boucle d'attente, prise en main, inactivité), tel quel. */
  scenario: ScenarioConfig;
  /** [x, hauteur, z] : décalage du focus depuis le centre de la bbox. */
  focusOffset: Vec3;
  /** Découpes : bibliothèque des formes et couleur (onglet Rendu). */
  cutaway: CutawayConfig;
  /** Découpes de la visite (onglet Œuvres) : réunies à `cutaway` pour l'aperçu et la publication. */
  tourCuts: TourCuts;
  mistStart: number;
  mistEnd: number;
  mistColor: string;
  mistLit: boolean;
  clayHue: number;
  claySaturation: number;
  clayContrast: number;
  clayBrightness: number;
  clayGamma: number;
  scanSaturation: number;
  scanContrast: number;
  scanShadows: number;
  scanHighlights: number;
  /** Champ de vision vertical des caméras en perspective (degrés). */
  lensFov: number;
  dofEnabled: boolean;
  dofAutoFocus: boolean;
  dofFocusDistance: number;
  dofFocusRange: number;
  dofAperture: number;
  dofMaxBlur: number;
  // Post-traitement (content.json → post).
  postExposure: number;
  postToneMapping: ToneMappingId;
  bloomEnabled: boolean;
  bloomThreshold: number;
  bloomStrength: number;
  bloomRadius: number;
  aoEnabled: boolean;
  aoIntensity: number;
  aoRadius: number;
  quality: QualityId;
  atmoEnabled: boolean;
  atmoDensity: number;
  atmoHeight: number;
  atmoFalloff: number;
  atmoColor: string;
  atmoSunGlow: number;
  atmoSunFocus: number;
  atmoProbeTint: number;
  atmoMaxDistance: number;
  atmoShafts: number;
  haloEnabled: boolean;
  haloDensity: number;
  haloRadius: number;
  // Visite guidée (durées en secondes dans Puck, en ms dans content.json).
  tourEnterS: number;
  tourBetweenS: number;
  tourExitS: number;
  tourLoopSpeed: number;
  tourCutFadeStart: number;
  tourResumeS: number;
  tourCubeResumeS: number;
  tourHotspotS: number;
  tourZoneDim: number;
  tourZoneMargin: number;
  tourZoneFade: number;
  tourExtSpotDist: number;
  tourHub: Vec3;
  tourViaHub: boolean;
  tourThroughWalls: boolean;
  tourWorks: TourWorkItem[];
  // Interface publique.
  aboutHtml: string;
  minimapRotDesktop: string;
  minimapRotMobile: string;
  mapTitle: string;
  mapSubtitle: string;
  mapHint: string;
  mapBackground: string;
  mapPlanRotDesktop: number;
  mapPlanRotMobile: number;
  mapViews: MapView[];
  mapStrata?: StrataDef;
  mapHud?: MapHud;
  mapCompass: boolean;
  mapCoords: boolean;
  // Debug (non enregistré).
  // Vue de contrôle (préférences d'édition de ce navigateur, jamais publiées).
  flySpeed: number;
  /** Découpe de la vue de contrôle en orbite. */
  observerCut: string[];
  /** Découpe de la vue de contrôle en vol libre. */
  observerCutFly: string[];
  showTourHelpers: boolean;
  /** Comparaison avec / sans chaque effet (onglet Outils, jamais enregistrée) : coché = actif. */
  cmpAtmo: boolean;
  cmpAtmoHeight: boolean;
  cmpAtmoSun: boolean;
  cmpAtmoProbes: boolean;
  cmpAtmoShafts: boolean;
  cmpHalos: boolean;
  cmpBloom: boolean;
  cmpAo: boolean;
};

/**
 * Œuvre telle qu'éditée dans Puck, rangée en sous-volets (le slug est recalculé
 * à la publication ; le reste de `content` est conservé tel quel).
 */
type TourWorkItem = {
  id: string;
  /** Identifiant dans la source externe (synchronisation), en lecture seule. */
  externalId?: string;
  infos: { title: string; author: string; thumbnail: string };
  marker?: PointMarker;
  parcours: { focus: Vec3; cameraPoints: Vec3[]; bounds: TourBounds | null; occluders?: string[]; zoomOutExit?: boolean };
  hotspots: TourHotspot[];
  blocks: ContentBlock[];
  contentRest?: Record<string, unknown>;
};

const SCENE_KEYS = [
  'design',
  'startEnabled',
  'startTitle',
  'startDescription',
  'startImage',
  'startButton',
  'scenario',
  'focusOffset',
  'cutaway',
  'tourCuts',
  'mistStart',
  'mistEnd',
  'mistColor',
  'mistLit',
  'clayHue',
  'claySaturation',
  'clayContrast',
  'clayBrightness',
  'clayGamma',
  'scanSaturation',
  'scanContrast',
  'scanShadows',
  'scanHighlights',
  'lensFov',
  'dofEnabled',
  'dofAutoFocus',
  'dofFocusDistance',
  'dofFocusRange',
  'dofAperture',
  'dofMaxBlur',
  'postExposure',
  'postToneMapping',
  'bloomEnabled',
  'bloomThreshold',
  'bloomStrength',
  'bloomRadius',
  'aoEnabled',
  'aoIntensity',
  'aoRadius',
  'quality',
  'atmoEnabled',
  'atmoDensity',
  'atmoHeight',
  'atmoFalloff',
  'atmoColor',
  'atmoSunGlow',
  'atmoSunFocus',
  'atmoProbeTint',
  'atmoMaxDistance',
  'atmoShafts',
  'haloEnabled',
  'haloDensity',
  'haloRadius',
  'tourEnterS',
  'tourBetweenS',
  'tourExitS',
  'tourLoopSpeed',
  'tourCutFadeStart',
  'tourResumeS',
  'tourCubeResumeS',
  'tourHotspotS',
  'tourZoneDim',
  'tourZoneMargin',
  'tourZoneFade',
  'tourExtSpotDist',
  'aboutHtml',
  'minimapRotDesktop',
  'minimapRotMobile',
  'mapTitle',
  'mapSubtitle',
  'mapHint',
  'mapBackground',
  'mapPlanRotDesktop',
  'mapPlanRotMobile',
  'mapViews',
  'mapStrata',
  'mapHud',
  'mapCompass',
  'mapCoords',
  'tourHub',
  'tourViaHub',
  'tourThroughWalls',
  'tourWorks',
  'flySpeed',
  'observerCut',
  'observerCutFly',
  'showTourHelpers',
  'cmpAtmo',
  'cmpAtmoHeight',
  'cmpAtmoSun',
  'cmpAtmoProbes',
  'cmpAtmoShafts',
  'cmpHalos',
  'cmpBloom',
  'cmpAo',
] as const satisfies readonly (keyof SceneProps)[];

/** Extrait nos réglages des props Puck (qui contiennent aussi puck, id, children…). */
function pickSceneProps(props: Record<string, unknown>): SceneProps {
  return Object.fromEntries(SCENE_KEYS.map((k) => [k, props[k]])) as SceneProps;
}

/** Réglage colorimétrique des textures du scan. */
function scanGradePatch(p: SceneProps) {
  return {
    saturation: p.scanSaturation,
    contrast: p.scanContrast,
    shadows: p.scanShadows,
    highlights: p.scanHighlights,
  };
}

/** Réglage colorimétrique commun aux maquettes clay (ville, Panthéon, sol). */
function clayPatch(p: SceneProps) {
  return {
    hue: p.clayHue,
    saturation: p.claySaturation,
    contrast: p.clayContrast,
    brightness: p.clayBrightness,
    gamma: p.clayGamma,
  };
}

/** Flou de profondeur de champ. */
function dofPatch(p: SceneProps) {
  return {
    enabled: p.dofEnabled,
    autoFocus: p.dofAutoFocus,
    focusDistance: p.dofFocusDistance,
    focusRange: p.dofFocusRange,
    aperture: p.dofAperture,
    maxBlur: p.dofMaxBlur,
  };
}

/** Post-traitement : exposition, tone mapping, bloom, AO, qualité. */
function postPatch(p: SceneProps): PostConfig {
  return normalizePost({
    exposure: p.postExposure,
    toneMapping: p.postToneMapping,
    bloomEnabled: p.bloomEnabled,
    bloomThreshold: p.bloomThreshold,
    bloomStrength: p.bloomStrength,
    bloomRadius: p.bloomRadius,
    aoEnabled: p.aoEnabled,
    aoIntensity: p.aoIntensity,
    aoRadius: p.aoRadius,
    quality: p.quality,
    atmoEnabled: p.atmoEnabled,
    atmoDensity: p.atmoDensity,
    atmoHeight: p.atmoHeight,
    atmoFalloff: p.atmoFalloff,
    atmoColor: p.atmoColor,
    atmoSunGlow: p.atmoSunGlow,
    atmoSunFocus: p.atmoSunFocus,
    atmoProbeTint: p.atmoProbeTint,
    atmoMaxDistance: p.atmoMaxDistance,
    atmoShafts: p.atmoShafts,
    haloEnabled: p.haloEnabled,
    haloDensity: p.haloDensity,
    haloRadius: p.haloRadius,
  });
}

/** Données de la visite au format de content.json (slugs dérivés des titres, uniques). */
function tourFromProps(p: SceneProps): TourConfig {
  const works = p.tourWorks ?? [];
  const slugs = uniqueSlugs(works.map((w) => w.infos?.title ?? ''));
  return {
    durations: {
      enterMs: Math.round(p.tourEnterS * 1000),
      betweenMs: Math.round(p.tourBetweenS * 1000),
      exitMs: Math.round(p.tourExitS * 1000),
    },
    loopSpeed: p.tourLoopSpeed,
    cutFadeStart: p.tourCutFadeStart,
    resumeDelayMs: Math.round(p.tourResumeS * 1000),
    cubeResumeMs: Math.round((p.tourCubeResumeS ?? 5) * 1000),
    hotspotIntervalMs: Math.round(p.tourHotspotS * 1000),
    // Réglages par défaut : rien d'écrit (les projets sans point « zone » ne changent pas).
    ...((p.tourZoneDim ?? 0.5) !== 0.5 || (p.tourZoneMargin ?? 2) !== 2 || (p.tourZoneFade ?? 4) !== 4
      ? { zone: { dim: p.tourZoneDim ?? 0.5, margin: p.tourZoneMargin ?? 2, fade: p.tourZoneFade ?? 4 } }
      : {}),
    // Toujours écrit : la publication fusionne les réglages (une valeur absente garderait l'ancienne).
    extSpotDistance: p.tourExtSpotDist ?? 0,
    viaHub: !!p.tourViaHub,
    pointsThroughWalls: !!p.tourThroughWalls,
    hub: { position: p.tourHub },
    works: works.map((w, i) => ({
      id: w.id || `w-sans-id-${i}`,
      ...(w.externalId ? { externalId: w.externalId } : {}),
      title: w.infos?.title ?? '',
      author: w.infos?.author ?? '',
      thumbnail: w.infos?.thumbnail ?? '',
      slug: slugs[i],
      focus: w.parcours?.focus ?? p.tourHub,
      ...(w.marker && (w.marker.color || w.marker.icon) ? { marker: w.marker } : {}),
      ...(w.parcours?.occluders ? { occluders: w.parcours.occluders } : {}),
      ...(w.parcours?.zoomOutExit ? { zoomOutExit: true } : {}),
      cameraPoints: w.parcours?.cameraPoints ?? [],
      ...(w.parcours?.bounds ? { bounds: w.parcours.bounds } : {}),
      hotspots: w.hotspots ?? [],
      content: { ...(w.contentRest ?? {}), blocks: w.blocks ?? [] },
    })),
  };
}

/** Découpes au format de content.json : bibliothèque (Rendu) + découpes de la visite (Œuvres). */
function cutawayFromProps(p: SceneProps): CutawayConfig {
  return { ...p.cutaway, use: { ...p.cutaway.use, ...p.tourCuts?.use }, transitFade: p.tourCuts?.transitFade ?? p.cutaway.transitFade };
}

/** Écran de démarrage au format de content.json. */
function startFromProps(p: SceneProps): StartConfig {
  return {
    enabled: !!p.startEnabled,
    title: p.startTitle ?? '',
    description: p.startDescription ?? '',
    image: p.startImage ?? '',
    button: p.startButton ?? 'Entrer',
  };
}

/** Réglages de l'interface publique au format de content.json. */
function uiFromProps(p: SceneProps): UiConfig {
  return {
    aboutHtml: p.aboutHtml ?? '',
    minimap: { rotationDesktop: Number(p.minimapRotDesktop), rotationMobile: Number(p.minimapRotMobile) },
    map: {
      title: p.mapTitle ?? '',
      subtitle: p.mapSubtitle ?? '',
      hint: p.mapHint ?? '',
      background: p.mapBackground,
      planRotationDesktop: p.mapPlanRotDesktop,
      planRotationMobile: p.mapPlanRotMobile,
      views: p.mapViews ?? [],
      ...(p.mapStrata ? { strata: p.mapStrata } : {}),
      ...(p.mapHud ? { hud: p.mapHud } : {}),
      ...(p.mapCompass === false ? { compass: false as const } : {}),
      ...(p.mapCoords === false ? { coords: false as const } : {}),
    },
  };
}

/** Aperçu alimenté par les données brutes de Puck (HTML des textes riches). */
function ViewerPreviewFromData() {
  const raw = usePuckState((s) => s.appState.data.root.props) as Record<string, unknown> | undefined;
  const props = useMemo(() => pickSceneProps(raw ?? {}), [raw]);
  return <ViewerPreview {...props} />;
}

/** Aperçu 3D : le viewer est créé une fois, puis piloté à chaud par les props. */
function ViewerPreview(props: SceneProps) {
  const el = useRef<HTMLDivElement>(null);
  const viewer = useRef<Viewer | null>(null);
  const latest = useRef(props);
  latest.current = props;

  const apply = (v: Viewer, p: SceneProps) => {
    v.setFocusOffset(p.focusOffset);
    if (p.scenario) v.setScenario(p.scenario);
    v.setStart(startFromProps(p));
    if (p.cutaway) v.setCutaway(cutawayFromProps(p));
    if (p.design) v.setDesign(p.design);
    v.setMist({ startDistance: p.mistStart, endDistance: p.mistEnd, color: p.mistColor, lit: !!p.mistLit });
    v.setClay(clayPatch(p));
    v.setScanGrade(scanGradePatch(p));
    v.setDof(dofPatch(p));
    if (p.lensFov) v.setLens(p.lensFov);
    v.setPost(postPatch(p));
    // Exposition, bloom et brume pilotés par une timeline jour / nuit : elle garde la main
    // (seulement eux : l'environnement ou le soleil en cours de réglage ne sont pas écrasés).
    v.time.invalidate('render');
    const tour = tourFromProps(p);
    v.setTour(tour);
    v.setUi(uiFromProps(p));
    v.editor?.setHelpers(tour);
    v.editor?.setFlySpeed(p.flySpeed);
    v.setObserverCut({ orbit: p.observerCut ?? [], fly: p.observerCutFly ?? [] });
    saveFlyPrefs(p);
  };

  useEffect(() => {
    let disposed = false;
    createViewer(el.current!, { config: activeProject().cfg, skipIntro: true, debug: true, urlHash: false, editor: true }).then((v) => {
      if (disposed) return v.dispose();
      viewer.current = v;
      apply(v, latest.current);
      bridge.setViewer(v);
    });
    return () => {
      disposed = true;
      if (bridge.viewer === viewer.current) bridge.setViewer(null);
      viewer.current?.dispose();
      viewer.current = null;
    };
  }, []);

  useEffect(() => {
    if (viewer.current) apply(viewer.current, props);
  }, [props]);

  // Repères 3D affichés selon l'onglet Puck ouvert et l'œuvre dépliée.
  const tab = usePuckState((s) => s.appState.ui.fieldTab);
  const activeWork = useActiveWork();
  const live = useViewer();
  const screen = useUiScreen();
  useEffect(() => {
    // Repères de la visite : écran Visite guidée de l'onglet Interface.
    const t = String(tab ?? 'Expérience');
    const view = t === INTERFACE_TAB && screen === 'tour' ? 'Œuvres' : t;
    live?.editor?.setView({ tab: view, activeWork, tourHelpers: props.showTourHelpers });
  }, [live, tab, screen, activeWork, props.showTourHelpers]);
  // Comparaison avec / sans (Outils) : coché = effet actif ; jamais enregistrée.
  useEffect(() => {
    live?.setPostCompare({
      atmo: props.cmpAtmo === false,
      atmoHeight: props.cmpAtmoHeight === false,
      atmoSun: props.cmpAtmoSun === false,
      atmoProbes: props.cmpAtmoProbes === false,
      atmoShafts: props.cmpAtmoShafts === false,
      halos: props.cmpHalos === false,
      bloom: props.cmpBloom === false,
      ao: props.cmpAo === false,
    });
  }, [live, props.cmpAtmo, props.cmpAtmoHeight, props.cmpAtmoSun, props.cmpAtmoProbes, props.cmpAtmoShafts, props.cmpHalos, props.cmpBloom, props.cmpAo]);

  return <div ref={el} className="pantheon-viewer bo-viewer" />;
}

/**
 * Focale des caméras en perspective (expérience, visite, parcours, vue de contrôle),
 * en mm équivalent plein format (capteur 24 mm de haut) ; enregistrée en degrés de
 * champ vertical. La carte, en projection orthogonale, n'est pas concernée.
 */
const SENSOR_H = 24;
const mmOf = (fov: number) => SENSOR_H / 2 / Math.tan(((fov || 40) * Math.PI) / 360);
const fovOf = (mm: number) => (2 * Math.atan(SENSOR_H / 2 / mm) * 180) / Math.PI;
const lensField: CustomField<number> = {
  type: 'custom',
  label: 'Focale',
  render: ({ value, onChange, readOnly }) => (
    <div className="bo-field">
      <Slider label="Focale (équivalent plein format)" min={12} max={135} step={1} unit="mm" value={Math.round(mmOf(value))} readOnly={readOnly} onChange={(mm) => onChange(Math.round(fovOf(mm) * 100) / 100)} />
      <span className="bo-field__hint">
        Champ de vision vertical : {Math.round((value || 40) * 10) / 10}° · court = grand angle, long = téléobjectif. S’applique à toutes les caméras sauf la
        carte (vue orthogonale). Les cadrages déjà posés gardent leur position : vérifiez-les après un grand changement.
      </span>
    </div>
  ),
};

/** Bouton d'aperçu de l'écran de démarrage (aucune valeur enregistrée). */
const startPreviewField: CustomField<null> = {
  type: 'custom',
  label: 'Aperçu',
  render: () => <StartPreviewButton />,
};
function StartPreviewButton() {
  const viewer = useViewer();
  return (
    <Button icon={<Icon.eye size={15} />} disabled={!viewer} onClick={() => viewer?.previewStart()}>
      Aperçu de l’écran de démarrage
    </Button>
  );
}

const config: Config<{}, Record<string, unknown>> = {
  components: {},
  root: {
    fields: {
      design: designField,
      startEnabled: checkbox('Afficher un écran de démarrage', 'Titre, description et bouton « Entrer » ; la scène se charge derrière'),
      startTitle: { type: 'text', label: 'Titre' },
      startDescription: { type: 'richtext', label: 'Description' },
      startImage: imageField('Image de fond (sinon : la scène, voilée)', 'demarrage'),
      startButton: { type: 'text', label: 'Texte du bouton' },
      startPreview: startPreviewField,
      scenario: scenarioField,
      focusOffset: focusOffsetField,
      cutaway: cutawayField,
      tourCuts: tourCutsField,
      tourViaHub: checkbox('Passer par le point central', 'Sinon trajet direct d’une œuvre à l’autre, la sphère de découpe traverse les obstacles'),
      mistStart: slider('Brume — début (distance au Panthéon)', 0, 3000, 10),
      mistEnd: slider('Brume — fin (distance au Panthéon)', 0, 3000, 10),
      mistColor: colorField('Brume — couleur'),
      mistLit: checkbox('Éclairée par l’environnement', 'La couleur de la brume (et du ciel uni) suit la lumière de l’environnement : elle s’assombrit la nuit avec lui'),
      clayHue: slider('Clay — teinte', -180, 180, 1, '°'),
      claySaturation: slider('Clay — saturation', 0, 2, 0.01, null),
      clayContrast: slider('Clay — contraste', 0, 2, 0.01, null),
      clayBrightness: slider('Clay — luminosité', -0.5, 0.5, 0.01, null),
      clayGamma: slider('Clay — gamma', 0.2, 3, 0.01, null),
      scanSaturation: slider('Scan — saturation', 0, 2, 0.01, null),
      scanContrast: slider('Scan — contraste', 0.5, 2, 0.01, null),
      scanShadows: slider('Scan — ombres (déboucher / assombrir)', -1, 1, 0.01, null),
      scanHighlights: slider('Scan — hautes lumières', -1, 1, 0.01, null),
      lensFov: lensField,
      dofEnabled: checkbox('Flou de profondeur — activé'),
      dofAutoFocus: checkbox('Flou — mise au point auto sur le Panthéon'),
      dofFocusDistance: slider('Flou — distance de mise au point (si auto décoché)', 5, 1500, 5),
      dofFocusRange: slider('Flou — profondeur de la zone nette', 0, 300, 1),
      dofAperture: slider('Flou — ouverture (intensité)', 0, 10, 0.1, null),
      dofMaxBlur: slider('Flou — rayon maximal', 0, 30, 0.5, 'px'),
      postExposure: slider('Exposition', 0.1, 4, 0.01, null),
      postToneMapping: selectField('Tone mapping', TONE_MAPPINGS, 'Compresse les hautes lumières (lampes, vitres) sans les brûler. « Aucun » garde le rendu actuel.'),
      bloomEnabled: checkbox('Bloom (halo des lumières)', 'Les zones très lumineuses débordent en halo : lampes et vitres la nuit'),
      bloomThreshold: slider('Bloom — seuil', 0, 4, 0.01, null),
      bloomStrength: slider('Bloom — force', 0, 3, 0.01, null),
      bloomRadius: slider('Bloom — rayon', 0, 1, 0.01, null),
      aoEnabled: checkbox('Occlusion ambiante (AO)', 'Assombrit coins et contacts. Désactivée par défaut : la texture du scan en contient déjà'),
      aoIntensity: slider('AO — intensité', 0, 1, 0.01, null),
      aoRadius: slider('AO — rayon', 0.2, 5, 0.1),
      atmoEnabled: checkbox('Atmosphère (air chargé)', 'Brume, poussière : l’air voile le lointain et prend la lumière (ciel, soleil, sondes à l’intérieur). Plus dense près du sol'),
      atmoDensity: slider('Atmosphère — densité au sol', 0, 0.05, 0.0005, null),
      atmoHeight: slider('Atmosphère — niveau de référence (au-dessus du sol)', -20, 100, 1),
      atmoFalloff: slider('Atmosphère — décroissance avec l’altitude (0 : uniforme)', 0, 0.2, 0.001, null),
      atmoColor: colorField('Atmosphère — couleur de l’air'),
      atmoSunGlow: slider('Atmosphère — éclat du soleil', 0, 5, 0.01, null),
      atmoSunFocus: slider('Atmosphère — éclat concentré autour du soleil', 0, 0.95, 0.01, null),
      atmoProbeTint: slider('Atmosphère — lumière des sondes à l’intérieur', 0, 1, 0.01, null),
      atmoMaxDistance: slider('Atmosphère — distance maximale (ciel, lointain)', 50, 3000, 10),
      atmoShafts: slider('Atmosphère — rais de soleil (force ; 0 : aucun)', 0, 10, 0.05, null),
      haloEnabled: checkbox('Halos des lumières', 'L’air autour de chaque lumière ponctuelle s’éclaire (sans l’atmosphère aussi). Jusqu’à la portée de la lumière ; effacé quand elle est cachée derrière un mur'),
      haloDensity: slider('Halos — force (densité de l’air autour des lampes)', 0, 0.5, 0.005, null),
      haloRadius: slider('Halos — rayon maximal', 0.5, 30, 0.5),
      quality: selectField('Qualité', QUALITIES, 'Basse : bloom simplifié, sans AO, ombres plus légères, 4 lumières au plus. Ombres et lumières : appliqué au rechargement de l’aperçu.'),
      tourEnterS: slider('Entrée (orbite → première œuvre)', 0.5, 15, 0.1, 's'),
      tourBetweenS: slider('Entre deux œuvres', 0.5, 15, 0.1, 's'),
      tourExitS: slider('Sortie (retour à l’orbite)', 0.5, 15, 0.1, 's'),
      tourLoopSpeed: slider('Vitesse de la caméra sur l’œuvre (mouvement entre les points)', 0.05, 5, 0.05, 'm/s'),
      tourCutFadeStart: slider('Extinction de la découpe à l’entrée (fraction du trajet)', 0.3, 0.98, 0.01, null),
      tourResumeS: slider('Reprise du parcours après un glisser (prise en main)', 0.5, 20, 0.5, 's'),
      tourCubeResumeS: slider('Reprise du parcours après le bouton cube, sans interaction', 1, 30, 0.5, 's'),
      tourHotspotS: slider('Points d’intérêt : durée d’affichage de chaque point', 1, 30, 0.5, 's'),
      tourZoneDim: slider('Points « zone » : assombrissement hors des zones', 0, 1, 0.05, null),
      tourZoneMargin: slider('Points « zone » : marge éclairée autour des tracés', 0, 50, 0.5, 'm'),
      tourZoneFade: slider('Points « zone » : largeur du dégradé', 0, 100, 0.5, 'm'),
      tourThroughWalls: checkbox('Points d’œuvre visibles à travers les murs', 'Aucun test de visibilité : jamais cachés, aucune saccade. Sinon cachés derrière les objets choisis dans « Masqué par »'),
      tourExtSpotDist: slider('Vue extérieure : points d’intérêt visibles à moins de (0 : jamais)', 0, 500, 5, 'm'),
      aboutHtml: { type: 'richtext', label: '« À propos » : crédits' },
      minimapRotDesktop: {
        type: 'select',
        label: 'Mini-carte : rotation du plan (écran large)',
        options: [0, 90, 180, 270].map((d) => ({ label: `${d}°`, value: String(d) })),
      },
      minimapRotMobile: {
        type: 'select',
        label: 'Mini-carte : rotation du plan (mobile)',
        options: [0, 90, 180, 270].map((d) => ({ label: `${d}°`, value: String(d) })),
      },
      mapTitle: { type: 'text', label: 'Titre' },
      mapSubtitle: { type: 'text', label: 'Sous-titre (souligné)' },
      mapHint: { type: 'textarea', label: 'Consigne' },
      mapBackground: colorField('Couleur de fond (par défaut : celle du sol)'),
      mapPlanRotDesktop: slider('Plan : rotation (écran large)', -180, 180, 1, '°'),
      mapPlanRotMobile: slider('Plan : rotation (mobile)', -180, 180, 1, '°'),
      mapViews: mapViewsField,
      mapStrata: mapStrataField,
      mapHud: mapHudField,
      mapCompass: {
        type: 'radio',
        label: 'Boussole (tourne avec la vue ; géoréférencement requis)',
        options: [
          { label: 'Affichée', value: true },
          { label: 'Masquée', value: false },
        ],
      },
      mapCoords: {
        type: 'radio',
        label: 'Coordonnées GPS du point de focus (un clic les copie)',
        options: [
          { label: 'Affichées', value: true },
          { label: 'Masquées', value: false },
        ],
      },
      tourHub: pointField('Point central (passage entre deux œuvres)', { key: () => 'hub', pick: true, capture: true }),
      tourWorks: {
        type: 'array',
        label: 'Œuvres (glisser pour réordonner)',
        // Sous-volets repliables : chaque œuvre reste lisible même avec beaucoup de réglages.
        // Un seul champ : la fiche de l'œuvre dépliée s'affiche dans le panneau de droite
        // (workEditor.tsx) ; les données de l'œuvre (infos, parcours…) sont inchangées.
        arrayFields: {
          editor: workEditorField,
        },
        defaultItemProps: (index: number) => ({
          id: newWorkId(),
          infos: { title: `Œuvre ${index + 1}`, author: '', thumbnail: '' },
          parcours: { focus: [...activeProject().cfg.tour.hub.position] as Vec3, cameraPoints: [], bounds: null },
          hotspots: [],
          blocks: [],
        }),
        getItemSummary: (item: TourWorkItem, index?: number) => (
          <WorkSummary
            title={item.infos?.title ?? ''}
            author={item.infos?.author ?? ''}
            thumbnail={item.infos?.thumbnail ?? ''}
            points={item.hotspots?.length ?? 0}
            index={index ?? 0}
          />
        ),
      },
      flySpeed: slider('Vitesse du vol libre (aussi à la molette)', 0.2, 30, 0.1, 'm/s'),
      observerCut: observerCutField,
      cmpAtmo: checkbox('Atmosphère', 'Comparaison seulement : décocher coupe l’effet dans l’aperçu ; rien n’est enregistré'),
      cmpAtmoHeight: checkbox('Atmosphère — densité selon la hauteur', 'Décoché : densité uniforme partout (celle du niveau de référence)'),
      cmpAtmoSun: checkbox('Atmosphère — éclat du soleil'),
      cmpAtmoProbes: checkbox('Atmosphère — lumière des sondes à l’intérieur'),
      cmpAtmoShafts: checkbox('Atmosphère — rais de soleil', 'Dans la boîte des sondes, d’après l’ombre du soleil (il faut les sondes et l’ombre du soleil)'),
      cmpHalos: checkbox('Halos des lumières'),
      cmpBloom: checkbox('Bloom'),
      cmpAo: checkbox('Occlusion ambiante (AO)'),
      showTourHelpers: checkbox('Afficher les repères d’édition', 'Points, trajets, plans et boîtes dans la vue 3D (aussi : bouton repère de la barre de l’aperçu)'),
    },
    // Réglages rangés par onglets (Puck FieldTab) ; les clés et le JSON sont inchangés.
    renderFields: ({ fields }) => (
      <>
        {/* Un onglet = une partie de ce que voit le visiteur, dans l'ordre où il la
            découvre, puis l'apparence, puis les outils d'édition. */}
        <FieldTab label="Expérience">
          <FieldGroup label="Ouverture" defaultExpanded>
            {fields.scenario}
          </FieldGroup>
          <FieldGroup label="Point de focus (centre de l’orbite)">
            {fields.focusOffset}
          </FieldGroup>
          {isFull && (
            <FieldGroup label="Jour / nuit (en local)">
              <TimelinePanel />
            </FieldGroup>
          )}
        </FieldTab>
        <FieldTab label={INTERFACE_TAB}>
          <InterfaceTab fields={fields} />
        </FieldTab>
        <FieldTab label="Rendu">
          <FieldGroup label="Découpes" defaultExpanded>
            {fields.cutaway}
          </FieldGroup>
          <FieldGroup label="Jour / nuit (exposition, bloom, brume, atmosphère)">
            <RenderDayNight
              full={isFull}
              fields={{
                postExposure: fields.postExposure,
                postToneMapping: fields.postToneMapping,
                bloomEnabled: fields.bloomEnabled,
                bloomThreshold: fields.bloomThreshold,
                bloomStrength: fields.bloomStrength,
                bloomRadius: fields.bloomRadius,
                mistStart: fields.mistStart,
                mistEnd: fields.mistEnd,
                mistColor: fields.mistColor,
                mistLit: fields.mistLit,
                atmoEnabled: fields.atmoEnabled,
                atmoDensity: fields.atmoDensity,
                atmoHeight: fields.atmoHeight,
                atmoFalloff: fields.atmoFalloff,
                atmoColor: fields.atmoColor,
                atmoSunGlow: fields.atmoSunGlow,
                atmoSunFocus: fields.atmoSunFocus,
                atmoProbeTint: fields.atmoProbeTint,
                atmoShafts: fields.atmoShafts,
                atmoMaxDistance: fields.atmoMaxDistance,
              }}
            />
          </FieldGroup>
          <FieldGroup label="Caméra (focale)">
            {fields.lensFov}
          </FieldGroup>
          <FieldGroup label="Flou de profondeur de champ">
            {isFull && <SplatCutNotice />}
            {fields.dofEnabled}
            {fields.dofAutoFocus}
            {fields.dofFocusDistance}
            {fields.dofFocusRange}
            {fields.dofAperture}
            {fields.dofMaxBlur}
          </FieldGroup>
          <FieldGroup label="Occlusion ambiante (AO)">
            {isFull && <SplatCutNotice />}
            {fields.aoEnabled}
            {fields.aoIntensity}
            {fields.aoRadius}
          </FieldGroup>
          <FieldGroup label="Halos des lumières">
            {isFull && <SplatCutNotice />}
            {fields.haloEnabled}
            {fields.haloDensity}
            {fields.haloRadius}
          </FieldGroup>
          <FieldGroup label="Qualité">
            {fields.quality}
          </FieldGroup>
          {isFull && (
            <FieldGroup label="Splats : niveaux de détail (en local)">
              <SplatLodPanel />
            </FieldGroup>
          )}
        </FieldTab>
        {/* Éditeur : panneaux propres (AdminLayout : ObjectEditor, GeoPanel), aucun réglage Puck. */}
        {isFull && <FieldTab label={EDITOR_TAB}>{null}</FieldTab>}
        <FieldTab label={TOOLS_TAB}>
          <FieldGroup label="Repères" defaultExpanded>
            {fields.showTourHelpers}
          </FieldGroup>
          <FieldGroup label="Comparer les effets (avec / sans)">
            {fields.cmpAtmo}
            {fields.cmpAtmoHeight}
            {fields.cmpAtmoSun}
            {fields.cmpAtmoProbes}
            {fields.cmpAtmoShafts}
            {fields.cmpHalos}
            {fields.cmpBloom}
            {fields.cmpAo}
          </FieldGroup>
        </FieldTab>
      </>
    ),
    // Props brutes lues dans l'état Puck : les champs texte riche y sont du HTML,
    // alors que les props de rendu les transforment en éléments React.
    render: () => <ViewerPreviewFromData />,
  },
};

/** Données initiales de Puck : réglages du projet ouvert. */
function initialDataFor(cfg: SceneConfig): Data<{}, Record<string, unknown>> {
  const { focus, cutaway, mist, clay, scanGrade, dof, tour, ui, scenario } = cfg;
  const post = normalizePost((cfg as { post?: Partial<PostConfig> }).post);
  return {
  root: {
    props: {
      design: structuredClone(cfg.design),
      startEnabled: cfg.start.enabled,
      startTitle: cfg.start.title,
      startDescription: cfg.start.description,
      startImage: cfg.start.image,
      startButton: cfg.start.button,
      scenario: structuredClone(scenario),
      focusOffset: [focus.offsetX ?? 0, focus.heightOffset, focus.offsetZ ?? 0] as Vec3,
      cutaway: structuredClone(cutaway),
      tourCuts: { use: { ...cutaway.use }, transitFade: cutaway.transitFade },
      mistStart: mist.startDistance,
      mistEnd: mist.endDistance,
      mistColor: mist.color,
      mistLit: !!(mist as { lit?: boolean }).lit,
      clayHue: clay.hue,
      claySaturation: clay.saturation,
      clayContrast: clay.contrast,
      clayBrightness: clay.brightness,
      clayGamma: clay.gamma,
      scanSaturation: scanGrade.saturation,
      scanContrast: scanGrade.contrast,
      scanShadows: scanGrade.shadows,
      scanHighlights: scanGrade.highlights,
      lensFov: cfg.camera.fov,
      dofEnabled: dof.enabled,
      dofAutoFocus: dof.autoFocus,
      dofFocusDistance: dof.focusDistance,
      dofFocusRange: dof.focusRange,
      dofAperture: dof.aperture,
      dofMaxBlur: dof.maxBlur,
      postExposure: post.exposure,
      postToneMapping: post.toneMapping,
      bloomEnabled: post.bloomEnabled,
      bloomThreshold: post.bloomThreshold,
      bloomStrength: post.bloomStrength,
      bloomRadius: post.bloomRadius,
      aoEnabled: post.aoEnabled,
      aoIntensity: post.aoIntensity,
      aoRadius: post.aoRadius,
      quality: post.quality,
      atmoEnabled: post.atmoEnabled,
      atmoDensity: post.atmoDensity,
      atmoHeight: post.atmoHeight,
      atmoFalloff: post.atmoFalloff,
      atmoColor: post.atmoColor,
      atmoSunGlow: post.atmoSunGlow,
      atmoSunFocus: post.atmoSunFocus,
      atmoProbeTint: post.atmoProbeTint,
      atmoMaxDistance: post.atmoMaxDistance,
      atmoShafts: post.atmoShafts,
      haloEnabled: post.haloEnabled,
      haloDensity: post.haloDensity,
      haloRadius: post.haloRadius,
      tourEnterS: tour.durations.enterMs / 1000,
      tourBetweenS: tour.durations.betweenMs / 1000,
      tourExitS: tour.durations.exitMs / 1000,
      tourLoopSpeed: tour.loopSpeed,
      tourCutFadeStart: tour.cutFadeStart,
      tourResumeS: tour.resumeDelayMs / 1000,
      tourCubeResumeS: (tour.cubeResumeMs ?? 5000) / 1000,
      tourHotspotS: (tour.hotspotIntervalMs ?? 6000) / 1000,
      tourZoneDim: tour.zone?.dim ?? 0.5,
      tourZoneMargin: tour.zone?.margin ?? 2,
      tourZoneFade: tour.zone?.fade ?? 4,
      tourExtSpotDist: tour.extSpotDistance ?? 0,
      tourHub: tour.hub.position,
      tourViaHub: !!tour.viaHub,
      tourThroughWalls: !!tour.pointsThroughWalls,
      tourWorks: tour.works.map((w): TourWorkItem => {
        const { blocks = [], ...contentRest } = w.content ?? { blocks: [] };
        return {
          id: w.id,
          ...(w.externalId ? { externalId: w.externalId } : {}),
          infos: { title: w.title, author: w.author ?? '', thumbnail: w.thumbnail ?? '' },
          ...(w.marker ? { marker: w.marker } : {}),
          parcours: { focus: w.focus, cameraPoints: w.cameraPoints, bounds: w.bounds ?? null, ...(w.occluders ? { occluders: w.occluders } : {}), ...(w.zoomOutExit ? { zoomOutExit: true } : {}) },
          hotspots: w.hotspots ?? [],
          blocks,
          contentRest,
        };
      }),
      aboutHtml: ui.aboutHtml,
      minimapRotDesktop: String(ui.minimap.rotationDesktop),
      minimapRotMobile: String(ui.minimap.rotationMobile),
      mapTitle: ui.map.title,
      mapSubtitle: ui.map.subtitle,
      mapHint: ui.map.hint,
      mapBackground: ui.map.background,
      mapPlanRotDesktop: ui.map.planRotationDesktop,
      mapPlanRotMobile: ui.map.planRotationMobile,
      mapViews: ui.map.views,
      mapStrata: ui.map.strata,
      mapHud: ui.map.hud,
      mapCompass: ui.map.compass !== false,
      mapCoords: ui.map.coords !== false,
      flySpeed: flyPrefs.flySpeed ?? 3,
      observerCut: flyPrefs.observerCut ?? [],
      observerCutFly: flyPrefs.observerCutFly ?? [],
      showTourHelpers: true,
      cmpAtmo: true,
      cmpAtmoHeight: true,
      cmpAtmoSun: true,
      cmpAtmoProbes: true,
      cmpAtmoShafts: true,
      cmpHalos: true,
      cmpBloom: true,
      cmpAo: true,
    },
  },
  content: [],
  };
}

/** Back-office d'un projet (`project` : dossier projects/<project>/). */
export default function SceneEditor({ project }: { project: string }) {
  setActiveProject(project);
  const initialData = useMemo(() => initialDataFor(activeProject().cfg), [project]);
  useMemo(() => void trackVersion(project), [project]);
  const [save, setSave] = useState<SaveState>({ kind: 'idle' });

  async function publish(data: Data<{}, Record<string, unknown>>) {
    const p = pickSceneProps(data.root.props ?? {});
    setSave({ kind: 'saving' });
    // CONTENU (content.json) et, en administration complète, STRUCTURE de la scène
    // (scene.json : objets, matériaux, éclairage) si elle a changé. Les deux requêtes
    // partent ensemble : l'écriture de l'un recharge l'aperçu, l'autre est déjà envoyée.
    const structure = isFull && structureDirty() ? saveStructure() : Promise.resolve(true);
    const content = publishContent({
          focus: { offsetX: p.focusOffset[0], heightOffset: p.focusOffset[1], offsetZ: p.focusOffset[2] },
          cutaway: cutawayFromProps(p),
          mist: { startDistance: p.mistStart, endDistance: p.mistEnd, color: p.mistColor, lit: !!p.mistLit },
          clay: clayPatch(p),
          scanGrade: scanGradePatch(p),
          dof: dofPatch(p),
          lens: { fov: p.lensFov },
          post: postPatch(p),
          tour: tourFromProps(p),
          ui: uiFromProps(p),
          scenario: p.scenario,
          start: startFromProps(p),
          design: p.design,
    });
    const [result, structureOk] = await Promise.all([content, structure]);
    setSave(
      !result.ok
        ? { kind: 'error', message: `Erreur : ${result.error}` }
        : !structureOk
          ? { kind: 'error', message: 'Contenu publié, mais la structure n’a pas pu être enregistrée (voir Outils)' }
          : { kind: 'saved', message: result.pendingDeploy ? 'Publié · en ligne d’ici 1 à 2 min' : undefined },
    );
  }

  // Composition Puck : notre mise en page (en-tête, onglets à icônes, aperçu agrandi).
  return (
    <Puck config={config} data={initialData} onPublish={publish} iframe={{ enabled: false }}>
      <AdminLayout onPublish={(d) => publish(d as Data<{}, Record<string, unknown>>)} save={save} />
    </Puck>
  );
}
