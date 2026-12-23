import { Box3, Box3Helper, BoxGeometry, Color, GridHelper, Group, DoubleSide, MathUtils, Matrix3, Matrix4, Mesh, MeshBasicMaterial, PerspectiveCamera, Quaternion, Ray, Raycaster, SphereGeometry, Timer, Vector2, Vector3, VSMShadowMap, type Camera, type Object3D, type Texture } from 'three';
import { DEFAULT_REVEAL, DEFAULT_WALK, type SceneConfig, type TourConfig, type UiConfig, type Vec3, type ScenarioConfig, type StartConfig, type CutPreset, type PassageId, type TransitionId } from './config/types';
import { buildNavMesh, type P3 } from './nav/navmesh';
import { createNavDrop } from './nav/navDrop';
import { createWalk } from './nav/walk';
import type { GeoDef, NavigationDef, SplatLodDef, VectorsDef } from './config/scene-model';
import { isGlb, isSplat, isTiled, normalizeScene, type RenderMode, DEFAULT_POINT_LIGHT, DEFAULT_TIME, DEFAULT_TIME_FLOW, type SunCycleDef, type CullVolumeDef, type ProbesDef, type EnvironmentDef, type PointLightDef, type TimeDef, type TimelineDef, type TimelineTarget, type TimelineValues, type GlbObject, type MaterialDef, type MapFlags, type ObjectColor, type ObjectShadow, type ObjectTransform, type SceneObject, type SunDef, type ScanLimits } from './config/scene-model';
import { loadAssets } from './loaders/assets';
import { MOBILE_TEXTURES } from './loaders/textureBudget';
import { createCutaway } from './cutaway/cutaway';
import { createMist } from './scene/mist';
import { createZoneShade } from './scene/zoneShade';
import { createSplatReveal } from './scene/splatReveal';
import { createSky, createSkyUniforms } from './scene/sky';
import { createProceduralSky } from './scene/proceduralSky';
import { cycleStarFrame } from './scene/sunCycle';
import { risingWeight, sunSlope } from './scene/skyLightRamp';
import { createProbes } from './scene/probes';
import { equivalentHours } from './scene/probeMoments';
let probePreview: (() => void) | null = null;
import { createClayGrade } from './scene/clayGrade';
import { createScanGrade } from './scene/scanGrade';
import { createObjectGrade } from './scene/objectGrade';
import { createDof } from './scene/dof';
import { createPost } from './scene/post';
import { createPerfPanel } from './ui/perfPanel';
import { lowQuality, normalizePost, type PostCompare, type PostConfig } from './config/post';
import { createLighting } from './scene/lighting';
import { createShadows } from './scene/shadows';
import { createPointLights } from './scene/pointLights';
import { createMaterialLook } from './scene/materialLook';
import { createTimeOfDay, patchPointLight, type TimeOfDay } from './scene/timeOfDay';
import { createCycleHelper, fullCycle, sameCycle } from './scene/sunCycle';
import { withBase } from './url';
import { createScanLod } from './loaders/scanLod';
import { createSplats, type TierState } from './scene/splats';
import { isMobile } from './scene/renderer';
import { createScenario, homePose, type CutMix } from './scene/scenario';
import { playableZones, zoneOf, zoneWorks } from './config/motion';
import { DEFAULT_FADE, defaultRanges } from './config/scenario';
import { easeInOut } from './tour/path';
import { cleanSvg, designCss, normalizeDesign, tagUi, type DesignConfig, type MinimapCamera, type ScreenId } from './config/design';
import { createCamera, createOrbit } from './scene/orbit';
import { createFocusArrow } from './ui/focusArrow';
import { computeReference, type SceneReference } from './scene/reference';
import { prepareAsset } from './scene/prepare';
import { createRenderer } from './scene/renderer';
import { createProgress } from './ui/progress';
import { showLost, watchContext } from './ui/contextLost';
import { createStartScreen } from './ui/startScreen';
import { createTour, type Tour } from './tour/tour';
import { createTourUi, type TourUi } from './ui/tourUi';
import { capturedMinimap, renderMinimap, type MinimapImage } from './ui/minimap';
import { createMinimapCapture } from './ui/minimapCapture';
import { buildStrata, disposeStrata } from './map/strata';
import { buildVectors, disposeVectors } from './map/vectors';
import { DEFAULT_STRATA, type MapView } from './config/types';
import { createMapHud3d } from './map/mapHud3d';
import { createMapView, enableLayer, LAYER_ARROW, LAYER_FOCUS, LAYER_IGN, LAYER_PLAN, LAYER_WALLS } from './map/mapView';
import type { EditorTools, ScenarioHelpers } from './editor/editor';
import './ui/viewer.css';
import { newFrame } from './frameBudget';
import { createIgnMap, type IgnMap } from './geo/ignMap';
import { createRayGrid } from './scene/rayGrid';
import { buildBlendField, buildTint, createScanFade, tintPoints, type BlendField, type Ring, type TintPoint } from './geo/mapBlend';
import { fromLambert93, lambert93Scale } from './geo/lambert93';
import { sceneToLambert } from './geo/geoAlign';

/** Fond de repérage des fuites (mode debug). */
const LEAK_BACKGROUND = new Color('#ff00ff');

export interface ViewerOptions {
  config?: SceneConfig;
  /** Affiche la bounding box de référence (aussi activable via ?debug dans l'URL). */
  debug?: boolean;
  /** Démarre directement en prise en main, sans intro ni boucle d'attente (back-office). */
  skipIntro?: boolean;
  /** Hash d'URL par œuvre (#slug) : lu au chargement et mis à jour en visite. Faux dans le back-office. */
  urlHash?: boolean;
  /** Outils d'édition de la visite (back-office) : vol libre, repères, gizmo, pointage, aperçus. */
  editor?: boolean;
}

export type CutawaySettings = SceneConfig['cutaway'];
export type MistSettings = SceneConfig['mist'] & { lit?: boolean };
export type ClaySettings = SceneConfig['clay'];
export type ScanGradeSettings = SceneConfig['scanGrade'];
export type DofSettings = SceneConfig['dof'];

export interface Viewer {
  reference: SceneReference;
  /** Décale le point de focus (cible d'orbite) depuis le centre de la bbox : [x, hauteur, z] en mètres. */
  setFocusOffset(offset: Vec3): void;
  /** Remplace les réglages de découpe à chaud (formes et attribution par moment). */
  setCutaway(next: CutawaySettings): void;
  /** Modifie la brume d'arrière-plan à chaud. */
  setMist(patch: Partial<MistSettings>): void;
  /** Modifie le réglage colorimétrique commun aux maquettes clay, à chaud. */
  setClay(patch: Partial<ClaySettings>): void;
  /** Modifie le réglage colorimétrique des textures du scan, à chaud. */
  setScanGrade(patch: Partial<ScanGradeSettings>): void;
  /** Modifie le flou de profondeur de champ à chaud (dont l'activation). */
  setDof(patch: Partial<DofSettings>): void;
  /** Post-traitement (exposition, tone mapping, bloom, AO, qualité), à chaud. */
  setPost(patch: Partial<PostConfig>): void;
  /** Comparaison (back-office, jamais enregistrée) : coupe des effets du rendu. */
  setPostCompare(patch: Partial<PostCompare>): void;
  /** Mode de rendu (maillages seuls / splats + maillages), à chaud, sans rien perdre. */
  setRenderMode(mode: RenderMode): void;
  readonly renderMode: RenderMode;
  /** Zones de marche (back-office : essai sans enregistrer). */
  setNavigation(def: NavigationDef | undefined): void;
  /** Calques vectoriels de la carte (back-office : essai sans enregistrer). */
  setVectors(def: VectorsDef | undefined): void;
  /** Déplacement au sol. */
  readonly walk: { readonly available: boolean; readonly active: boolean; enter(): void; leave(): void };
  /** Effets de post-traitement réellement actifs (qualité comprise). */
  readonly postStats: { active: boolean; bloom: boolean; ao: boolean; low: boolean; bloomLevels: number };
  /** Champ de vision vertical (degrés) des caméras en perspective, à chaud. */
  setLens(fov: number): void;
  /** Remplace le design de l'interface à chaud (back-office). */
  setDesign(design: DesignConfig): void;
  /** Back-office (onglet Mini-carte) : aperçu par la caméra de capture, et capture de l'image. */
  minimapCapture: {
    /** Cadrage de départ : vue de dessus de toute la scène. */
    defaultCamera(): MinimapCamera;
    start(c: MinimapCamera, objects: string[] | undefined, onChange: (c: MinimapCamera) => void): void;
    set(c: MinimapCamera, objects: string[] | undefined): void;
    stop(): void;
    capture(px?: number): Promise<{ blob: Blob; matrix: number[]; width: number; height: number }>;
  };
  /** Remplace les réglages de l'écran de démarrage à chaud (back-office). */
  setStart(start: StartConfig): void;
  /** Affiche l'écran de démarrage (aperçu du back-office) ; au clic, le scénario est rejoué. */
  previewStart(): void;
  /** Back-office : affiche un écran de l'interface ; œuvre affichée en visite (-1 sinon). */
  ui: {
    show(screen: ScreenId, work?: number): void;
    readonly workIndex: number;
    readonly screen: ScreenId;
    /** Back-office : glisser les pastilles de la timeline les place (null : désactivé). */
    setTimelineEdit(cb: ((id: string, t: number) => void) | null): void;
  };
  /** Remplace le scénario d'ouverture à chaud (back-office). */
  setScenario(scenario: ScenarioConfig): void;
  /** Scénario : rejouer depuis le début, jouer une étape (aperçu), revenir à la vue de départ. */
  scenario: {
    replay(): void;
    playLoop(from?: number): void;
    playMotion(from?: number): void;
    /** Parcours animé : aller à la fraction `f` (0–1) de sa durée. */
    seek(f: number): void;
    /** Zone du parcours jouée par l'aperçu (celle qu'on édite). */
    setZone(id: string | null): void;
    playPassage(id: PassageId): void;
    /** Aperçu d'une transition entre modes. */
    playTransition(id: TransitionId): void;
    goHome(): void;
    readonly state: string;
    readonly part: string;
    /** Plan en cours (boucle, parcours animé) et son avancement. */
    readonly shot: { kind: 'loop' | 'motion'; index: number; id: string; progress: number } | null;
  };
  /** Caméra (back-office) : pose courante, placement, vue de départ depuis la caméra. */
  view: {
    pose(): { position: Vec3; target: Vec3 };
    setPose(position: Vec3, target: Vec3): void;
    /** Distance, azimut et élévation de la caméra autour du point de focus (vue de départ). */
    orbitStart(): { distance: number; azimuthDeg: number; elevationDeg: number };
  };
  /** Remplace les données de la visite guidée à chaud (back-office). */
  setTour(tour: TourConfig): void;
  /** Remplace les réglages de l'interface publique à chaud (back-office). */
  setUi(ui: UiConfig): void;
  /** Visite guidée : démarrer, naviguer, quitter. */
  tour: Pick<Tour, 'start' | 'goTo' | 'next' | 'prev' | 'stop' | 'togglePause' | 'status' | 'onChange' | 'cancel'>;
  /** Carte interactive : ouvrir une vue (0 : plan, 1–4 : murs), fermer, cadrer une vue depuis la caméra. */
  map: {
    open(view?: number): void;
    close(): void;
    frameFromCamera(): { center: Vec3; yaw: number };
    /** Vue de la carte telle qu'affichée (null : carte fermée ou en transition). */
    capture(): { view: number; center: Vec3; orient: { az: number; el: number }; zoom: number } | null;
    /** Image de la carte telle qu'affichée, w × h (null : carte fermée ou en transition). */
    snapshot(w: number, h: number): HTMLCanvasElement | null;
    /** Point de focus de la vue affichée (null : carte fermée ou en transition). */
    readonly focus: Vec3 | null;
    /** Vue affichée (-1 : carte fermée). */
    readonly view: number;
    /** Gizmo sur un objet 3D de la vue (outliner) ; null : aucun. onChange : position ou taille. */
    edit3d(id: string | null, mode?: 'translate' | 'rotate' | 'scale', onChange?: (p: { pos?: Vec3; rot?: Vec3; size?: number }) => void): void;
    /** Position et taille effectives d'un objet 3D de la vue affichée (null : non affiché). */
    anchor3d(id: string): { pos: Vec3; rot: Vec3; size: number } | null;
  };
  /** Sphère de découpe autour de la caméra en vol libre (back-office). */
  /** Découpe de la vue de contrôle du back-office (formes de la bibliothèque), en orbite et en vol libre. */
  setObserverCut(cut: { orbit: string[]; fly: string[] }): void;
  /** Objets de la scène (outliner) : racines 3D, visibilité, placement. */
  /** Nuages de splats : niveaux de budget (back-office local) et état du chargement. */
  splats: {
    /** Applique des réglages de LOD (niveau courant gardé s'il existe encore). */
    setLod(def: Partial<SplatLodDef> | undefined): void;
    /** Niveau de budget en cours (null : aucun nuage). */
    tier(): TierState | null;
    /** Aperçu d'un niveau (id) ; null : niveau de départ et bascule automatique. */
    forceTier(id: string | null): void;
    /** État (null : aucun nuage). */
    stats(): { active: number; budget: number; pages: number; maxPages: number; pageSplats: number; chunks: number; downloadedMB: number } | null;
    /** Appareil de la page (mobile : écran tactile). */
    readonly mobile: boolean;
    /** Temps moyen entre deux images (ms) et taille du rendu en pixels réels. */
    frame(): { ms: number; width: number; height: number; pixelRatio: number };
    /** Derniers temps entre images (ms, 180 au plus, du plus ancien au plus récent). */
    frameTimes(): number[];
  };
  /** Ensemble tuilé (scan) : debug des niveaux et limites de la définition maximale (back-office). */
  tiles: {
    /** Debug : chaque tuile en noir (plus petit niveau) → blanc (niveau maximal), avec son niveau écrit ; effets du rendu suspendus. */
    setDebug(on: boolean): void;
    setLimits(patch: Partial<ScanLimits>): void;
    /** État : tuiles par niveau, mémoire, FPS mesurées, plafond effectif, tuiles en définition maximale. */
    stats(): { perLevel: Record<number, number>; textureMB: number; loading: number; fps: number; cap: number | null; top: { level: number; granted: number; wanted: number } } | null;
  };
  /** Carte IGN (photos aériennes sur relief) autour d'une géo-origine Lambert 93 (back-office local). */
  geo: {
    /** Affiche la carte autour de [E, N, altitude] (Lambert 93, NGF-IGN69) ; null : la retire. */
    setMap(origin: [number, number, number] | null): void;
    /** Carte en cours (conversions scène ↔ Lambert, état des tuiles), ou null. */
    readonly map: IgnMap | null;
    /**
     * Scène posée sur la carte (onglet de géoréférencement) : toutes les racines d'objets passent
     * sous un groupe commun (le « tronc commun »), renvoyé pour être placé ou manipulé au gizmo ;
     * false : chaque racine retrouve sa place. Les coordonnées propres des objets ne changent pas.
     */
    placeScene(on: boolean): Group | null;
    /** Groupe de la scène posée sur la carte (onglet Éditeur), ou null : repère vue ↔ scène. */
    readonly trunk: Group | null;
    /** Carte des visiteurs (geo.map), mise à jour à chaud ; undefined : retirée. */
    setVisitor(geo: GeoDef | undefined): void;
    /**
     * Pastilles des points de teinte par-dessus la vue (false : retirées). Rappel à chaque
     * couleur choisie (null : retour à la couleur du scan), position en coordonnées de la scène (x, z).
     */
    showTintPoints(on: boolean, onChange?: (p: [number, number], hex: string | null) => void): void;
  };
  objects: {
    root(id: string): Object3D | null;
    setVisible(id: string, visible: boolean): void;
    setTransform(id: string, t: ObjectTransform): void;
    /** Réglage colorimétrique propre à l'objet, à chaud. */
    setColor(id: string, color: ObjectColor | undefined): void;
    /** Présence de l'objet dans la carte (plan, vues), à chaud ; la mini-carte suit au rechargement. */
    setMap(id: string, flags: MapFlags | undefined): void;
    /** Distance d'affichage (m ; undefined : toujours affiché), à chaud. */
    setMaxDistance(id: string, d: number | undefined): void;
    /**
     * Éditeur : objet affiché quoi qu'il arrive (nuage réservé à la vue au sol, hors de sa
     * distance d'affichage), pour le placer ou le géoréférencer. Sa visibilité propre compte.
     */
    setEditorShow(id: string, on: boolean, by?: string): void;
    /** Priorité de détail d'un nuage de splats (1 : normale), à chaud. */
    setLodDetail(id: string, v: number | undefined): void;
    /** Distance de la caméra à la boîte de l'objet (m), ou null (boîte pas encore connue). */
    distance(id: string): number | null;
    /** Hors de portée (masqué par sa distance d'affichage). */
    outOfRange(id: string): boolean;
  };
  /** Éclairage des matériaux éclairés : environnement (couleur unie ou HDR), à chaud. */
  lighting: {
    readonly environment: Readonly<EnvironmentDef>;
    setEnvironment(patch: EnvironmentDef): Promise<void>;
    /** Soleil (lumière directionnelle, ombre portée), à chaud. */
    readonly sun: Readonly<Required<SunDef>>;
    setSun(patch: SunDef): void;
    /** Azimut / hauteur correspondant à la poignée du soleil (après un déplacement au gizmo). */
    sunFromHandle(): { azimuth: number; elevation: number };
    /** Poignée du soleil (cible du gizmo). */
    sunHandle: Object3D;
    /** Volumes de cull d'ombre, à chaud. */
    readonly volumes: readonly CullVolumeDef[];
    setVolumes(list: CullVolumeDef[]): void;
    /** Repère 3D d'un volume (cible du gizmo). */
    volumeObject(id: string): Object3D | null;
    /** Ombres d'un objet (projette, reçoit, percé par les volumes), à chaud. */
    setObjectShadow(id: string, flags: ObjectShadow | undefined): void;
    /** Réglages effectifs d'un objet (valeurs par défaut comprises) ; lit : matériau éclairé. */
    objectShadow(id: string): { cast: boolean; receive: boolean; cull: boolean; lit: boolean } | null;
    /** Repères du soleil, des volumes et des lumières dans la vue (back-office). */
    showHelpers(on: boolean): void;
    /**
     * Élément sélectionné (« vol:<id> », « pl:<id> », « ps:<id> »). Volume ou forme de sondes :
     * ceux de son genre s'affichent, lui net, les autres plus transparents (aucun : masqués) ;
     * lumière : seule sa portée est dessinée.
     */
    focusHelper(sel: string | null): void;
    /** Lumières ponctuelles (sans ombre), à chaud ; au plus `maxPointLights` actives. */
    readonly pointLights: readonly PointLightDef[];
    readonly maxPointLights: number;
    setPointLights(list: PointLightDef[]): void;
    /** Repère 3D d'une lumière ponctuelle (cible du gizmo). */
    pointLightObject(id: string): Object3D | null;
    /** Sondes de lumière (back-office, usage local) : formes, réglages, capture. */
    probes: {
      readonly def: Readonly<ProbesDef>;
      /** Formes et réglages, à chaud (la capture n'est pas refaite). */
      set(def: ProbesDef): void;
      /** Repère 3D d'une forme (cible du gizmo). */
      shapeObject(id: string): Object3D | null;
      /** Sondes de la forme (nombre, grille) ; null : aucune forme active. */
      layout(): { count: number; total: number; resolution: [number, number, number]; tooBig: boolean; key: string } | null;
      /**
       * Capture d'un moment : l'heure passe à `hour` (figée pendant la capture), objets ignorés
       * masqués. Renvoie aussi le soleil de la capture (hauteur, sens).
       */
      capture(id: string, hour: number, onProgress?: (p: number) => void): Promise<{ key: string; hour: number; ms: number; count: number; walls: number; elevation: number; rising: boolean } | null>;
      /** Dernière capture (ou capture enregistrée chargée) ; `key` : forme à ce moment ; null : aucune. */
      readonly captured: { key: string; hour: number; ms: number; count: number; walls: number } | null;
      /** Capture d'un moment en fichier compact, à enregistrer (null : pas capturé). */
      file(id: string): ArrayBuffer | null;
      /** Moment capturé ou chargé : forme de sa capture, sondes dans les murs, poids dans le mélange actuel. */
      moment(id: string): { key: string; count: number; walls: number; weight: number } | null;
      /** Formes ou espacement changés depuis la capture. */
      stale(): boolean;
      /** Sondes affichées en sphères. */
      showProbes(on: boolean): void;
      /** Aperçu de ce que voient les sondes (ouvertures, sans découpe ni lumière globale). */
      preview(on: boolean): void;
    };
    /** Coût de l'ombre : volumes actifs, mémoire, recalculs. */
    stats(): { activeVolumes: number; max: number; mapMB: number; mapSize: number; updates: number; type: string };
  };
  /** Heure de la scène et timelines jour / nuit (back-office : réglages à chaud). */
  time: {
    readonly hour: number;
    /** Change l'heure : immédiatement ou en douceur (ms). */
    setHour(h: number, ms?: number): void;
    /** L'heure suit l'expérience (mode, œuvre, zone) ; faux : heure manuelle (curseur). */
    readonly auto: boolean;
    setAuto(on: boolean): void;
    /**
     * Réglage en cours (back-office) : l'heure de l'expérience se fige pendant `ms`
     * (5 s par défaut, relancé à chaque appel), puis l'aperçu animé reprend.
     */
    hold(ms?: number): void;
    /** Temps restant de la pause de réglage (ms ; 0 : aperçu animé). */
    readonly holdLeft: number;
    /** « Sans éclairage » : textures telles quelles (bouton de la carte). */
    readonly neutral: boolean;
    setNeutral(on: boolean): void;
    readonly timelines: readonly TimelineDef[];
    setTimelines(list: TimelineDef[]): void;
    readonly config: typeof DEFAULT_TIME & TimeDef;
    setConfig(def: TimeDef): void;
    /** Cycle du soleil actuel (null : position fixe). */
    readonly cycle: Readonly<SunCycleDef> | null;
    /** Cycle du soleil, immédiatement ou en douceur (ms) ; null : position fixe. */
    setCycle(c: SunCycleDef | null, ms?: number): void;
    /** Trajectoire dessinée dans l'aperçu (cible du gizmo de rotation). */
    cycleObject: Object3D;
    /** Orientation de la trajectoire après un geste au gizmo (° X, Y, Z). */
    cycleFromObject(): [number, number, number];
    /** Valeurs actuelles d'un élément (environment, sun, pl:<id>, mat:<clé>), à enregistrer dans un état. */
    capture(target: TimelineTarget): TimelineValues | null;
    /** Timeline qui pilote un élément, ou null. */
    driverOf(target: TimelineTarget): string | null;
    /** Réapplique les timelines (après un changement de réglage). */
    invalidate(target?: TimelineTarget): void;
    onChange(l: (hour: number) => void): () => void;
  };
  /** Aspect des matériaux (exposition, auto-illumination), à chaud. */
  materials: { setLook(key: string, look: Pick<MaterialDef, 'exposure' | 'emissive' | 'emissiveIntensity'>): void };
  /** Outils d'édition (option `editor`), sinon null. */
  editor: EditorTools | null;
  /** Objets internes pour l'inspection (mode debug uniquement). */
  debug?: unknown;
  dispose(): void;
}

export async function createViewer(container: HTMLElement, opts: ViewerOptions = {}): Promise<Viewer> {
  // Configuration du projet à afficher (fournie par la page ou le back-office).
  if (!opts.config) throw new Error('createViewer : configuration du projet manquante (option config)');
  const cfg = opts.config;
  const debug = opts.debug ?? new URLSearchParams(location.search).has('debug');

  // Scène décrite par des OBJETS et des MATÉRIAUX (scene.json) ; l'ancien format à
  // rôles est converti à la volée. Le code ne connaît aucun nom d'objet.
  const model = normalizeScene(cfg as unknown as Parameters<typeof normalizeScene>[0]);
  const matOf = (o: SceneObject): MaterialDef => model.materials[o.material] ?? {};
  const glbObjects = model.objects.filter((o): o is GlbObject => isGlb(o));
  // Site public : un nuage masqué dans la scène (visible: false) n'est jamais affiché (la vue au
  // sol ne montre que des objets visibles) : il n'est pas chargé. Le back-office les charge tous
  // (case de visibilité de l'outliner).
  const splatObjects = model.objects.filter(isSplat).filter((o) => opts.editor || o.visible !== false);
  // Antialiasing matériel coupé dès que la scène a des splats : chaque splat transparent
  // serait mélangé 4 fois par pixel (≈ 37 → 61 i/s au sol, 2,5 M splats, 1600 × 900).
  const { renderer, scene } = (() => {
    try {
      return createRenderer(container, cfg.renderer, { antialias: !splatObjects.length });
    } catch (err) {
      // Navigateur sans WebGL, ou plus de mémoire pour l'ouvrir : le dire, au lieu d'une page vide.
      showLost(container, 'L’affichage 3D n’a pas pu démarrer sur cet appareil. Fermez d’autres onglets, puis réessayez.', 'Réessayer');
      throw err;
    }
  })();
  /** Densité de pixels de départ (écran, plafonnée par la config) ; la résolution des splats s'y applique. */
  const basePixelRatio = renderer.getPixelRatio();
  renderer.domElement.style.visibility = 'hidden';
  // Fond affiché pendant le chargement = couleur du ciel (brume).
  container.style.background = cfg.mist.color;
  // Écran de démarrage (sauf ?direct, lien vers une œuvre #slug, back-office) : il
  // tient lieu de barre de chargement ; le scénario attend le clic sur « Entrer ».
  // Design de l'interface : variables CSS des styles et composants, injectées dans la page.
  let designCfg: DesignConfig = normalizeDesign(cfg.design);
  const designStyle = document.createElement('style');
  designStyle.dataset.pvDesign = '';
  designStyle.textContent = designCss(designCfg, withBase('/'));
  container.appendChild(designStyle);
  let startCfg: StartConfig = structuredClone(cfg.start);
  const direct = new URLSearchParams(location.search).has('direct') || location.hash.length > 1;
  const start = startCfg?.enabled && !direct && !opts.skipIntro ? createStartScreen(container, startCfg) : null;
  const progress = start ?? createProgress(container);
  /** Vrai tant que l'écran de démarrage attend : le scénario est figé sur sa première image. */
  let gated = !!start;
  if (start) tagUi(container, designCfg);
  start?.entered.then(() => (gated = false));

  // Un seul ensemble tuilé pour l'instant (le scan).
  const tiled = model.objects.find(isTiled) ?? null;
  const basisPath = withBase(model.decoders.basisTranscoderPath);

  // Fichiers GLB et ensemble tuilé téléchargés EN PARALLÈLE : les tuiles ne dépendent
  // que de leur propre matrice, pas de la maquette.
  // Progression : 75 % pour les GLB, 25 % pour les tuiles.
  let assetsRatio = 0;
  let scanRatio = tiled ? 0 : 1;
  let splatRatio = 1;
  const report = () => {
    const meshes = assetsRatio * 0.75 + scanRatio * 0.25;
    progress.set(splatObjects.length ? meshes * 0.5 + splatRatio * 0.5 : meshes);
  };

  // Nuages de splats (Spark) : chargés en parallèle ; un .rad continue ensuite à charger
  // ses morceaux selon la vue.
  if (splatObjects.length) splatRatio = 0;
  // Points d'intérêt « zone » : assombrissement hors de la zone du point actif.
  const zoneShade = createZoneShade(cfg.tour.zone);
  // Apparition par vagues des nuages affichés seulement au sol.
  const reveal = createSplatReveal();
  // Raccord avec la carte : maillage et splats retirés hors du tracé de découpe (fondu ou net).
  const scanFade = createScanFade();
  const splats = createSplats({
    onSpark: (s) => {
      // Moteur des splats visible aussi par la caméra de la carte (chaque nuage, lui, n'y est
      // que s'il est coché « Carte »).
      s.layers.enable(LAYER_WALLS);
      zoneShade.applyToSpark(s as never);
      reveal.applyToSpark(s as never);
      scanFade.applyToSpark(s as never);
    },
    renderer,
    scene,
    objects: splatObjects,
    mobile: isMobile(),
    url: withBase,
    lod: model.splatLod,
    onProgress: (r) => {
      splatRatio = r;
      report();
    },
    // Résolution du rendu (Rendu › Splats) : part de la densité de pixels de départ.
    onResolution: (k) => {
      const r = basePixelRatio * k;
      if (Math.abs(renderer.getPixelRatio() - r) > 1e-3) renderer.setPixelRatio(r);
    },
  });

  // Ensemble tuilé : tuiles à LOD de texture (256 px d'emblée, 2048 ensuite en
  // arrière-plan), placées par leur matrice.
  const scanPromise = tiled
    ? createScanLod({
        manifestUrl: withBase(tiled.manifest),
        basisTranscoderPath: basisPath,
        transform: tiled.transform,
        maxLevel: tiled.lod.maxLevel,
        budgetMB: isMobile() ? tiled.lod.budgetMB.mobile : tiled.lod.budgetMB.desktop,
        lodBias: tiled.lod.lodBias,
        downgradeDelayMs: tiled.lod.downgradeDelayMs,
        limits: tiled.lod,
        shaded: matOf(tiled).unlit === false,
        renderer,
        onProgress: (r) => {
          scanRatio = r;
          report();
        },
      })
    : Promise.resolve(null);
  // Évite une « unhandled rejection » si la maquette échoue avant qu'on attende le scan.
  scanPromise.catch(() => {});

  let assets;
  try {
    // URL de scene.json écrites depuis la racine : préfixées par la base du site.
    const items = glbObjects.map((o) => ({ id: o.id, url: withBase(o.file), optional: o.optional }));
    assets = await loadAssets(items, renderer, basisPath, {
      // iPhone : l'essentiel de la mémoire est là ; l'ordinateur garde la taille d'origine.
      textures: isMobile() ? MOBILE_TEXTURES : undefined,
      onProgress: (r) => {
        assetsRatio = r;
        report();
      },
    });
  } catch (err) {
    console.error('[viewer] échec du chargement', err);
    progress.error('Impossible de charger la maquette.');
    showLost(container, 'Impossible de charger la maquette. Vérifiez votre connexion, puis réessayez.', 'Réessayer');
    throw err;
  }

  /** Place la racine d'un objet (en plus du placement du fichier, déjà dans ses nœuds). */
  function applyTransform(r: Object3D, t: ObjectTransform) {
    r.position.fromArray(t.position);
    r.rotation.set(...(t.rotation.map((d) => MathUtils.degToRad(d)) as [number, number, number]), 'XYZ');
    r.scale.fromArray(t.scale);
    r.updateMatrixWorld(true);
  }
  // Objet de la scène correspondant à chaque fichier chargé.
  const objOf = (a: { item: { id: string } }) => glbObjects.find((o) => o.id === a.item.id)!;
  for (const a of assets) {
    const o = objOf(a);
    const m = matOf(o);
    a.root = prepareAsset(a.root, { unlit: m.unlit !== false, doubleSided: !!m.doubleSided, merge: !!o.merge });
    a.root.name = o.id;
    if (o.transform) applyTransform(a.root, o.transform);
    if (o.visible === false) a.root.visible = false;
    scene.add(a.root);
  }

  // 1. Référence : bbox du Panthéon → cible d'orbite, centre de découpe, hauteur du sol.
  const refAsset = assets.find((a) => objOf(a).reference) ?? assets[0];
  const focusCfg = { x: cfg.focus?.offsetX ?? 0, y: cfg.focus?.heightOffset ?? 0, z: cfg.focus?.offsetZ ?? 0 };
  // Projet sans modèle 3D (tout juste créé) : sol quadrillé et volume de référence de
  // 40 × 20 × 40 m, pour que caméra, orbite et découpe aient un repère.
  let refRoot = refAsset?.root;
  if (!refRoot) {
    console.info('[viewer] aucun modèle 3D : repère par défaut (ajoutez des objets dans scene.json)');
    const grid = new GridHelper(120, 24, 0x8a8a8a, 0x4a4a4a);
    grid.name = 'placeholder-grid';
    scene.add(grid);
    const ref = new Mesh(new BoxGeometry(40, 20, 40), new MeshBasicMaterial({ visible: false }));
    ref.position.set(0, 10, 0);
    ref.name = 'placeholder-reference';
    scene.add(ref);
    refRoot = ref;
  }
  const reference = computeReference(refRoot, focusCfg);
  // Repères bbox + focus (le back-office a les siens, déplaçables au gizmo).
  if (debug && !opts.editor) {
    scene.add(new Box3Helper(reference.box, new Color('#e8590c')));
    // Repère du point de focus (partage le Vector3 : suit les réglages à chaud).
    const marker = new Mesh(new SphereGeometry(1.5, 16, 12), new MeshBasicMaterial({ color: '#e8590c', depthTest: false }));
    marker.renderOrder = 999;
    marker.position.copy(reference.focus);
    marker.onBeforeRender = () => marker.position.copy(reference.focus);
    scene.add(marker);
    console.info('[viewer] référence', {
      center: reference.center.toArray(),
      groundY: reference.groundY,
      size: reference.size.toArray(),
    });
  }

  // Effets de matériau, toujours dans le même ordre (ils se chaînent) :
  // découpe → remplissage de coupe → réglage colorimétrique → brume.
  // Découpe + faces arrière en couleur de coupe (matériaux « cutaway »).
  const cutaway = createCutaway(cfg.cutaway);
  for (const a of assets) {
    if (matOf(objOf(a)).cutaway) cutaway.apply(a.root, matOf(objOf(a)).cuts ?? null);
  }

  // Remplissage de coupe : matériau uni qui partage l'objet Color de la coupe,
  // donc suit « Couleur de coupe » en direct. Jamais découpé.
  const cutFill = new MeshBasicMaterial({ name: 'cut-fill', side: DoubleSide });
  cutFill.color = cutaway.uniforms.uCutColor.value;
  for (const a of assets) {
    if (matOf(objOf(a)).fill !== 'coupe') continue;
    a.root.traverse((o) => {
      if (!(o instanceof Mesh)) return;
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) m.dispose();
      o.material = cutFill;
    });
  }

  // Réglages colorimétriques (uniforms partagés par famille, réglés par le client) :
  // « clay » pour les maquettes, « scan » pour les textures photogrammétriques.
  const clayGrade = createClayGrade(cfg.clay);
  const scanGrade = createScanGrade(cfg.scanGrade);
  const applyGrade = (root: Object3D, m: MaterialDef) => {
    if (m.grade === 'clay') clayGrade.apply(root);
    else if (m.grade === 'scan') scanGrade.apply(root);
  };
  // Réglage propre à chaque objet (outliner) : appliqué avant celui du matériau, il
  // passe après lui dans le shader. Pas sur le remplissage de coupe (matériau partagé, sans texture).
  const objectGrade = createObjectGrade();
  for (const a of assets) if (matOf(objOf(a)).fill !== 'coupe') objectGrade.apply(a.root, objOf(a).id, objOf(a).color);
  for (const a of assets) applyGrade(a.root, matOf(objOf(a)));

  // Brume d'arrière-plan centrée sur la référence (distance horizontale au centre
  // de sa bbox). Appliquée en dernier : elle se chaîne aux effets précédents.
  // Ciel HDR (arrière-plan jour / nuit) : ses uniforms sont partagés avec la brume.
  const skyUniforms = createSkyUniforms();
  const mist = createMist(cfg.mist, reference.center, skyUniforms);
  for (const a of assets) if (matOf(objOf(a)).mist !== false) mist.apply(a.root);
  for (const a of assets) zoneShade.apply(a.root);

  // Présence dans la carte : calque « plan » (mini-carte) et calque des vues.
  const applyMapLayers = (root: Object3D, o: SceneObject) => {
    if (o.map?.plan) enableLayer(root, LAYER_PLAN);
    if (o.map?.views) enableLayer(root, LAYER_WALLS);
  };

  // Debug : fond de scène en couleur vive pour repérer les fuites (jours entre la
  // maquette et le scan). Aussi activable d'emblée avec ?debug&leaks.
  // Le ciel (fond de scène) prend toujours la couleur de la brume : la ville
  // lointaine s'y fond sans silhouette. Même objet Color, mis à jour par setMist.
  const background = new Color(cfg.mist.color);
  scene.background = background;
  // Brume éclairée par l'environnement (réglage) : sa couleur suit la lumière ambiante
  // (couleur × teinte × intensité), le fond aussi. Vérifié à chaque image, sans coût si inchangé.
  const envLight = new Color();
  const envTint = new Color();
  const skySunDir = new Vector3();
  const starFrame = new Matrix3();
  const skySunTint = new Color();
  /** Panneau de diagnostic (`?perf`) : créé plus bas, lu à chaque image. */
  let perf: ReturnType<typeof createPerfPanel> | null = null;
  function syncMistLight() {
    lighting.setHour(timeOfDay.hour);
    // Ciel procédural : soleil, lune et étoiles de la scène (trajectoire, heure, gizmo).
    if (lighting.settings.mode === 'sky') {
      const s = shadows.sun;
      const az = MathUtils.degToRad(s.azimuth);
      const el = MathUtils.degToRad(MathUtils.clamp(s.elevation, -89.9, 89.9));
      skySunDir.set(Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az));
      proceduralSky.setSun(skySunDir, s.enabled && s.moon, cycleStarFrame(timeOfDay.cycle, timeOfDay.hour, starFrame));
      // Tone mapping une seule fois : celui du Rendu s'il y en a un, sinon celui du ciel.
      proceduralSky.setPostTone(post.settings.toneMapping, post.settings.exposure);
      // La lumière du soleil prend la couleur de l'atmosphère (orangée au coucher).
      shadows.setSunTint(proceduralSky.sunTint(skySunTint));
      // Lumière en dégradé : hauteur du soleil et sens de sa course (lever ou coucher).
      const rising = risingWeight(sunSlope(timeOfDay.cycle, timeOfDay.hour));
      lighting.setSun(s.elevation, rising);
      // Sondes : moments mélangés à l'heure. Soleil sur un autre cycle que celui des captures :
      // heure du cycle de référence où il est à la même hauteur (en montant, en descendant).
      const t = timeOf();
      const ref = t.cycleOn ? fullCycle(t.cycle) : null;
      if (ref && timeOfDay.cycle && !sameCycle(ref, timeOfDay.cycle)) {
        const e = equivalentHours(ref, s.elevation);
        probes.setSun(e.up, e.down, rising);
      } else probes.setSun(timeOfDay.hour, timeOfDay.hour, 1);
      if (!perf?.skyFrozen) lighting.update(performance.now());
    } else shadows.setSunTint(null);
    const e = lighting.settings;
    // Lumière HDR ou ciel : blanche (sa couleur est dans l'image) ; fond seul ou couleur unie : la couleur.
    envLight.set((e.mode === 'hdr' && e.file && e.hdrLight !== false) || (e.mode === 'sky' && e.skyLight !== false) ? '#ffffff' : e.color).multiply(envTint.set(e.tint)).multiplyScalar(e.intensity);
    if (mist.setLight(envLight)) background.copy(mist.color);
  }

  // Éclairage des matériaux éclairés (unlit: false) : environnement couleur unie ou HDR. Sans
  // effet sur les matériaux sans ombrage. L'arrière-plan reste la brume, sauf si
  // l'environnement est affiché en fond.
  // Qualité (onglet Rendu) : basse = ombre PCF 1024 px et 4 lumières au plus (auto : sur mobile).
  const postInit = normalizePost((cfg as { post?: Partial<PostConfig> }).post);
  const lowGfx = lowQuality(postInit.quality, isMobile());
  const proceduralSky = createProceduralSky(scene, renderer, isMobile());
  const lighting = createLighting(renderer, scene, model.lighting?.environment, withBase, createSky(scene, skyUniforms), proceduralSky);
  for (const a of assets) lighting.apply(a.root);
  await lighting.ready();
  // Soleil (ombre portée) et volumes de cull d'ombre. Soleil éteint : rendu inchangé.
  const shadows = createShadows({
    renderer,
    scene,
    box: reference.box,
    sun: model.lighting?.sun,
    volumes: model.lighting?.cullVolumes,
    mobile: lowGfx,
  });
  for (const a of assets) shadows.addObject(objOf(a).id, a.root, objOf(a).shadow);
  // Sondes de lumière : illumination globale approchée dans la forme définie au back-office.
  const probes = createProbes({ renderer, scene, lighting, shadows, cutUniforms: cutaway.uniforms as unknown as Record<string, { value: unknown }>, initial: model.lighting?.probes });
  for (const a of assets) probes.apply(a.root);
  // Objets ignorés à la capture (la ville) : sans le code des sondes (hors de la forme, coûteux en vue extérieure).
  const syncProbeFree = () => {
    const ignore = probes.def.ignore ?? [];
    const off = (a: (typeof assets)[number]) => ignore.includes(objOf(a).id);
    lighting.setProbeFree(
      assets.filter(off).map((a) => a.root),
      assets.filter((a) => !off(a)).map((a) => a.root),
    );
  };
  syncProbeFree();
  // Moments capturés : chargés tels quels, l'un après l'autre (le site ne capture jamais).
  void (async () => {
    for (const m of model.lighting?.probes?.moments ?? []) {
      if (!m.capture) continue;
      await probes.load(`${withBase(m.capture.file)}?v=${m.capture.v}`, m.id, m.capture).catch((e) => console.warn(`[viewer] sondes (${m.name ?? m.id}) :`, e));
    }
  })();
  // Lumières ponctuelles (sans ombre, nombre limité) et aspect des matériaux (exposition, auto-illumination).
  const pointLights = createPointLights(scene, model.lighting?.pointLights, lowGfx);
  const materialLook = createMaterialLook();
  for (const a of assets) materialLook.register(objOf(a).material, a.root, matOf(objOf(a)));
  // Heure de la scène : timelines jour / nuit (environnement, soleil, lumières, matériaux).
  let timeCfg: TimeDef = { ...model.lighting?.time };
  const timeOf = () => ({ ...DEFAULT_TIME, ...timeCfg });
  const timeOfDay: TimeOfDay = createTimeOfDay(
    {
      read(target: TimelineTarget): TimelineValues | null {
        if (target === 'environment') return { ...lighting.settings } as unknown as TimelineValues;
        if (target === 'sun') return { ...shadows.sun } as unknown as TimelineValues;
        if (target.startsWith('pl:')) {
          const l = pointLights.list.find((x) => x.id === target.slice(3));
          return l ? ({ ...DEFAULT_POINT_LIGHT, ...l } as unknown as TimelineValues) : null;
        }
        if (target.startsWith('mat:')) return materialLook.get(target.slice(4)) as TimelineValues | null;
        if (target === 'render') {
          const p = post.settings;
          const m = mist.settings;
          return { exposure: p.exposure, bloomStrength: p.bloomStrength, bloomThreshold: p.bloomThreshold, mistColor: m.color, mistStart: m.startDistance, mistEnd: m.endDistance };
        }
        return null;
      },
      write(target: TimelineTarget, v: TimelineValues) {
        if (target === 'environment') lighting.set(v as EnvironmentDef);
        else if (target === 'sun') shadows.setSun(v as SunDef);
        else if (target.startsWith('pl:')) pointLights.set(patchPointLight(pointLights.list, target.slice(3), v));
        else if (target.startsWith('mat:')) {
          const key = target.slice(4);
          const cur = materialLook.get(key);
          if (cur) materialLook.set(key, { ...cur, ...v });
        } else if (target === 'render') {
          const pick = <T,>(k: string) => (v[k] as T | undefined);
          post.set(Object.fromEntries(Object.entries({ exposure: pick<number>('exposure'), bloomStrength: pick<number>('bloomStrength'), bloomThreshold: pick<number>('bloomThreshold') }).filter(([, x]) => x !== undefined)));
          const mp = Object.fromEntries(Object.entries({ color: pick<string>('mistColor'), startDistance: pick<number>('mistStart'), endDistance: pick<number>('mistEnd') }).filter(([, x]) => x !== undefined));
          if (Object.keys(mp).length) {
            mist.set(mp);
            background.copy(mist.color);
          }
        }
      },
    },
    { timelines: model.lighting?.timelines, hour: timeOf().startHour, enabled: timeOf().enabled },
  );
  /**
   * Moment voulu par l'expérience : clé (mode, œuvre, zone), heure (null : inchangée) et
   * cycle du soleil (null : position fixe). Chaque moment sans réglage propre reprend
   * celui de son mode, puis celui par défaut.
   */
  function wantedMoment(): { key: string; hour: number | null; cycle: SunCycleDef | null } {
    const t = timeOf();
    const pick = (c?: SunCycleDef) => (t.cycleOn ? fullCycle(c ?? t.cycle) : null);
    if (tour.active) {
      const id = tour.status().work?.id;
      return { key: `tour:${id ?? ''}`, hour: (id ? t.works?.[id] : undefined) ?? t.tourHour ?? null, cycle: pick((id ? t.workCycles?.[id] : undefined) ?? t.tourCycle) };
    }
    if (scenario.inMotion) {
      const z = scenario.zone ? String(scenario.zone) : '';
      return { key: `motion:${z}`, hour: (z ? t.zones?.[z] : undefined) ?? t.motionHour ?? null, cycle: pick((z ? t.zoneCycles?.[z] : undefined) ?? t.motionCycle) };
    }
    return { key: 'start', hour: t.startHour, cycle: pick() };
  }
  /** Moment appliqué (null : pas encore ; '' : à réappliquer en douceur). */
  let momentKey: string | null = null;
  /** Heure qui avance : figée jusqu'à cet instant (arrivée sur un moment). */
  let holdUntil = 0;
  let autoHour = true;
  /** Pause de réglage (back-office) : l'expérience ne change pas l'heure avant cet instant. */
  let editHoldUntil = 0;
  // Trajectoire du soleil dessinée dans l'aperçu (back-office), cible du gizmo de rotation.
  const cycleHelper = createCycleHelper(scene, shadows.center, shadows.handleDistance);
  let helpersOn = false;
  let drawnCycle: SunCycleDef | null = null;

  const setLeakBackground = (on: boolean) => {
    lighting.setFallbackBackground(on ? LEAK_BACKGROUND : background);
  };
  if (debug && new URLSearchParams(location.search).has('leaks')) setLeakBackground(true);

  // Caméra posée à la vue de départ (le scénario la place ensuite au début de sa
  // première étape).
  let scenarioCfg: ScenarioConfig = structuredClone(cfg.scenario);
  const camera = createCamera(cfg.camera, container.clientWidth / container.clientHeight);
  {
    const h = homePose(scenarioCfg.orbit, reference.focus);
    camera.position.copy(h.position);
    camera.lookAt(h.target);
  }
  /** Géoréférencement en cours (mini-carte : nord et coordonnées GPS). */
  let geoNow: GeoDef | undefined = model.geo;
  /** Point de la scène → WGS84 (via Lambert 93) ; null sans calage. */
  const geoAt = (p: Vector3) => {
    const g = geoNow;
    if (!g?.origin) return null;
    const k = lambert93Scale(fromLambert93(g.origin[0], g.origin[1])[1]);
    const l = sceneToLambert(g, k, [p.x, p.y, p.z]);
    const [lon, lat] = fromLambert93(l[0], l[1]);
    return Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon, alt: l[2] } : null;
  };
  /** Nord de la carte (Lambert 93) dans la scène, à plat. */
  const northDir = () => {
    const g = geoNow;
    if (!g?.origin) return null;
    const t = MathUtils.degToRad(g.rotation);
    return new Vector3(Math.sin(t), 0, -Math.cos(t));
  };
  const orbit = createOrbit(camera, renderer.domElement, scenarioCfg.orbit, reference);
  const focusArrow = createFocusArrow(scene);
  /**
   * Vue extérieure : un clic (sans glisser) sur la scène y amène le point de focus, à sa
   * hauteur (comme le déplacement au clic droit), et la caméra le suit ; durée et courbe
   * réglables (Expérience › Vue extérieure).
   */
  let focusMove: { from: Vector3; to: Vector3; cam: Vector3; t: number; dur: number; ease: (x: number) => number } | null = null;
  const EASES: Record<string, (x: number) => number> = {
    linear: (x) => x,
    in: (x) => x * x * x,
    out: (x) => 1 - (1 - x) ** 3,
    inOut: (x) => (x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2),
  };
  let clickDown: { id: number; x: number; y: number; t: number } | null = null;
  renderer.domElement.addEventListener('pointerdown', (e) => {
    // Geste pris par un outil du back-office (pointage, dessin) : arrêté avant nous.
    clickDown = !e.cancelBubble && e.isPrimary && (e.pointerType !== 'mouse' || e.button === 0) ? { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now() } : null;
    // Nouveau geste : le glissement en cours s'arrête là où il est.
    focusMove = null;
  });
  renderer.domElement.addEventListener('pointerup', (e) => {
    const d = clickDown;
    clickDown = null;
    if (!d || e.pointerId !== d.id || e.defaultPrevented || e.cancelBubble) return;
    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 6 || performance.now() - d.t > 400) return;
    const cm = scenarioCfg.orbit.clickMove;
    if (cm && !cm.enabled) return;
    // Tracé vectoriel ouvert (back-office) : le clic pose des points, la vue ne bouge pas.
    if (editorTools?.nav.active) return;
    if (!orbit.controls.enabled || tour.active || walk.active || scenario.driving || scenario.state !== 'control') return;
    // Aide du bonhomme ouverte : le clic sert à descendre au sol.
    if (container.querySelector('.is-peghelp, .is-pegging')) return;
    const r = renderer.domElement.getBoundingClientRect();
    const ndc = new Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    const hit = pickSurface(camera, ndc);
    if (!hit) return;
    const from = orbit.controls.target.clone();
    const to = new Vector3(hit.x, from.y, hit.z);
    if (to.distanceTo(from) < 0.05) return;
    focusMove = { from, to, cam: camera.position.clone(), t: 0, dur: Math.max(0.1, (cm?.durationMs ?? 1200) / 1000), ease: EASES[cm?.ease ?? 'inOut'] ?? EASES.inOut };
    // Flèche à plat au point visé, dans le sens du déplacement (réglages : Interface › Vue extérieure).
    if (cm?.arrow !== false) {
      const fa = designCfg.elements.focusarrow;
      focusArrow.show(new Vector3(hit.x, hit.y + 0.05, hit.z), { x: to.x - from.x, z: to.z - from.z }, focusMove.dur, {
        svg: fa?.icon ? cleanSvg(fa.icon) : undefined,
        sizePx: fa?.arrowSize ?? 44,
        outlinePx: fa?.arrowOutline ?? 3,
      });
    }
  });

  let scan: Awaited<typeof scanPromise>;
  try {
    scan = await scanPromise;
  } catch (err) {
    console.error('[viewer] échec du chargement du scan', err);
    progress.error('Impossible de charger le scan.');
    throw err;
  }
  for (const a of assets) applyMapLayers(a.root, objOf(a));
  if (scan && tiled) {
    // Mêmes effets que les GLB, dans le même ordre.
    const m = matOf(tiled);
    if (m.cutaway) cutaway.apply(scan.root, m.cuts ?? null);
    applyMapLayers(scan.root, tiled);
    objectGrade.apply(scan.root, tiled.id, tiled.color);
    applyGrade(scan.root, m);
    if (m.mist !== false) mist.apply(scan.root);
    zoneShade.apply(scan.root);
    lighting.apply(scan.root);
    probes.apply(scan.root);
    shadows.addObject(tiled.id, scan.root, tiled.shadow);
    materialLook.register(tiled.material, scan.root, m);
    if (tiled.visible === false) scan.root.visible = false;
    scene.add(scan.root);
  }
  /** Vol libre : sphère de découpe autour de la caméra (traverser murs et piliers). */
  /** Vue de contrôle du back-office : formes de découpe autour de sa caméra. */
  let observerCut: { orbit: string[]; fly: string[] } = { orbit: [], fly: [] };
  /** Sphère de découpe affichée (intensité, rayon, dégradé), lissée d'une image à l'autre. */
  const sphere: { s: number; r: number; f: number; id: string | null } = { s: 0, r: 4, f: 2, id: null };
  /** Point visé par le cylindre de découpe (dans l'axe du regard). */
  const cylAim = new Vector3();
  /** Racine 3D de chaque objet, par identifiant (outliner). */
  const objectRoots = new Map<string, Object3D>(assets.map((a) => [objOf(a).id, a.root]));
  if (scan && tiled) objectRoots.set(tiled.id, scan.root);
  for (const [id, r] of splats.roots) objectRoots.set(id, r);
  // Caméra de capture de la mini-carte (back-office, onglet Interface › Mini-carte).
  const mmCapture = createMinimapCapture({
    renderer,
    scene,
    dom: renderer.domElement,
    roots: () => objectRoots,
    ign: () => (visitorMap?.group.parent ? visitorMap.group : geoMap?.group.parent ? geoMap.group : null),
  });
  let mmOrbitWas: boolean | null = null;
  /** Racine 3D de chaque objet (pour le pointage, la mini-carte…). */
  const rootsWhere = (pred: (o: SceneObject) => boolean) => [
    ...assets.filter((a) => pred(objOf(a))).map((a) => a.root),
    ...(scan && tiled && pred(tiled) ? [scan.root] : []),
    ...splatObjects.filter(pred).map((o) => splats.roots.get(o.id)!),
  ];

  const shown = (o: Object3D | null) => {
    for (let p = o; p; p = p.parent) if (!p.visible) return false;
    return true;
  };
  /**
   * Pointage, masquage des points, clic de marche : tout maillage affiché (un objet caché
   * dans l'outliner n'est plus visé). Les nuages de splats passent par la profondeur.
   */
  const meshRoots = () => [...objectRoots].filter(([id]) => !splats.roots.has(id)).map(([, r]) => r);
  /** Autres surfaces visées (carte du géoréférencement pendant le dessin des découpes). */
  const pickExtra: Object3D[] = [];
  // Une grille rapide par objet (le rayon de three.js parcourait tous les triangles : jusqu'à
  // 0,8 s par clic) ; rangée pendant l'écran de chargement.
  const rayGrids = new Map<Object3D, ReturnType<typeof createRayGrid>>();
  const gridOf = (r: Object3D) => {
    let g = rayGrids.get(r);
    if (!g) rayGrids.set(r, (g = createRayGrid(() => [r])));
    return g;
  };
  // Une grille par moment creux (la ville du Panthéon : ≈ 0,4 s à elle seule).
  {
    const queue = meshRoots();
    const idle = (f: () => void) => ('requestIdleCallback' in window ? requestIdleCallback(f, { timeout: 2000 }) : setTimeout(f, 50));
    const next = () => {
      const r = queue.shift();
      if (!r) return;
      const t = performance.now();
      gridOf(r).prepare();
      if (debug) console.info('[grille]', r.name || r.uuid.slice(0, 6), Math.round(performance.now() - t), 'ms');
      idle(next);
    };
    idle(next);
  }

  /**
   * Surface visible sous un point de l'écran : maillages (tous les objets affichés, ou
   * `targets`) et nuages de splats (profondeur relue sur la carte graphique) ; la plus proche.
   */
  const surfaceRay = new Raycaster();
  /**
   * Visée dans la carte (caméra orthogonale) : maillages affichés dans la vue, à partir du plan
   * de coupe (ce qui est devant est retiré de l'image).
   */
  /** Carte (créée plus bas) : la visée et l'outil de tracé s'en servent quand elle est ouverte. */
  let mapViewRef: ReturnType<typeof createMapView> | null = null;
  function mapPick(ray: Ray): Vector3 | null {
    const m = mapViewRef;
    if (!m) return null;
    const clip = m.clip;
    if (clip && clip.distanceToPoint(ray.origin) < 0) {
      const t = ray.distanceToPlane(clip);
      if (t !== null) ray.origin.addScaledVector(ray.direction, t);
    }
    let best: number | null = null;
    for (const r of meshRoots()) {
      if (!shown(r) || !r.layers.test(m.camera.layers)) continue;
      const d = gridOf(r).nearest(ray.origin, ray.direction, 1e5);
      if (d !== null && (best === null || d < best)) best = d;
    }
    return best === null ? null : ray.at(best, new Vector3());
  }
  function pickSurface(cam: Camera, ndc: Vector2, targets?: Object3D[], withSplats = true): Vector3 | null {
    // Carte ouverte (tracé des calques) : visée avec sa caméra, coupe comprise.
    if (mapViewRef?.active && cam === mapViewRef.camera && !targets) {
      const ray = new Ray();
      ray.origin.set(ndc.x, ndc.y, -1).unproject(cam);
      cam.getWorldDirection(ray.direction);
      return mapPick(ray);
    }
    surfaceRay.setFromCamera(ndc, cam);
    const far = (cam as PerspectiveCamera).far ?? 1e4;
    let best: number | null = null;
    const ray = surfaceRay.ray;
    const roots = targets ?? meshRoots();
    const rayOnly: Object3D[] = targets ? [] : [...pickExtra];
    for (const r of roots) {
      if (![...objectRoots.values()].includes(r)) {
        rayOnly.push(r);
        continue;
      }
      if (!shown(r)) continue;
      const d = gridOf(r).nearest(ray.origin, ray.direction, far);
      if (d !== null && (best === null || d < best)) best = d;
    }
    if (rayOnly.length) {
      const h = surfaceRay.intersectObjects(rayOnly, true).find((x) => shown(x.object));
      if (h && (best === null || h.distance < best)) best = h.distance;
    }
    const d = withSplats ? splats.pickDistance(cam, ndc) : null;
    if (d !== null && (best === null || d < best)) best = d;
    return best === null ? null : ray.at(best, new Vector3());
  }

  // Debug : compteur des niveaux de texture chargés.
  if (debug && scan) {
    const hud = document.createElement('div');
    hud.className = 'pv-hud';
    container.appendChild(hud);
    setInterval(() => {
      const s = scan!.stats();
      hud.textContent = `scan · ${Object.entries(s.perLevel).map(([l, n]) => `${l}px×${n}`).join(' · ')} · ${s.textureMB} Mo · ${s.loading} en cours`;
    }, 500);
  }

  // Visite guidée. Sortie de visite : le départ de l'étape de sortie du scénario
  // (bouton du monument), par défaut la vue de départ de la prise en main.
  const focusOffset = new Vector3(focusCfg.x, focusCfg.y, focusCfg.z);
  let tourCfg: TourConfig = structuredClone(cfg.tour);
  const home = () => scenario.exitPose();
  const tour = createTour({
    camera,
    dom: renderer.domElement,
    config: () => tourCfg,
    home,
    orbitTarget: () => orbit.controls.target,
    // Orientation à l'entrée (selon le mode d'où l'on vient) et à la sortie de la visite.
    turnRange: (kind) => scenarioCfg.transitions[kind === 'enter' ? scenario.tourEntry.id : 'tour>orbit']?.turn,
    exitHere: () => leaveWorkHere(),
  });
  /**
   * Sortie d'une œuvre sur place (dézoom, anneau de sortie) : la caméra reste où elle est,
   * la vue extérieure reprend autour du point regardé (ramené dans les distances de
   * l'orbite, le long du regard : pas de saut). Le bouton du monument, lui, revient à la
   * vue de départ.
   */
  function leaveWorkHere() {
    if (!tour.active) return;
    const o = scenarioCfg.orbit;
    const d = MathUtils.clamp(camera.position.distanceTo(tour.lookTarget), o.minDistance, o.maxDistance);
    const target = camera.position.clone().addScaledVector(camera.getWorldDirection(new Vector3()), d);
    tour.cancel();
    scenario.resumeHere(target);
  }
  // En visite, le scénario s'efface et l'orbite est coupée (la visite pilote la caméra).
  tour.onChange((s) => {
    if (s.state !== 'idle') {
      scenario.pause();
      orbit.controls.enabled = false;
      orbit.controls.autoRotate = false;
    }
  });
  // Back-office : outils d'édition, chargés à la demande (absents du site public).
  const editorTools = opts.editor
    ? (await import('./editor/editor')).createEditorTools({
        scene,
        camera,
        renderer,
        controls: orbit.controls,
        tour,
        reference,
        pickTargets: meshRoots,
        pickSurface,
        mapCamera: () => (mapViewRef?.active ? mapViewRef.camera : null),
        mapSurface: () => (mapViewRef?.active ? container.querySelector<HTMLElement>('.pv-map__surface') : null),
        // Zones de marche : tout maillage affiché sert de sol (les nuages passent par la profondeur).
        // Vue de contrôle : l'expérience continue sans recevoir les gestes (la souris
        // pilote l'autre caméra) ; de retour sur l'expérience, ses commandes reviennent.
        onViewMode: (m) => {
          const observing = m !== 'experience';
          tour.setInput(!observing);
          orbit.controls.enabled = !observing && scenario.state === 'control' && !tour.active;
        },
      })
    : null;
  let uiCfg: UiConfig = structuredClone(cfg.ui);
  let tourUi: TourUi | null = null;
  // Mini-carte : vue de dessus du sol et de la tranche, rendue une fois.
  let minimap: MinimapImage | null = null;
  let minimapInvert = true;
  /** Cases « Mini-carte » changées à chaud (back-office), par objet. */
  const minimapFlags = new Map<string, boolean>();
  /** Image capturée chargée (adresse), pour ne la recharger qu'au changement. */
  let minimapSrc = '';
  /**
   * Mini-carte : l'image capturée (onglet Interface › Mini-carte) et son calage ; sans
   * capture, l'ancien plan dessiné au chargement depuis les maillages cochés « Mini-carte ».
   */
  function drawMinimap() {
    const md = designCfg.minimap;
    if (md.image && md.matrix?.length === 16) {
      const src = md.image;
      const matrix = md.matrix;
      if (src === minimapSrc && minimap) return;
      minimapSrc = src;
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => {
        if (minimapSrc !== src) return;
        minimap = capturedMinimap(img, matrix);
        tourUi?.minimapChanged();
      };
      img.onerror = () => console.warn('[viewer] image de la mini-carte introuvable', src);
      img.src = withBase(src);
      return;
    }
    minimapSrc = '';
    minimap = null;
    try {
      const roots = rootsWhere((o) => minimapFlags.get(o.id) ?? !!o.map?.minimap);
      if (roots.length) minimap = renderMinimap(renderer, roots, reference.box, 768, 3, minimapInvert);
    } catch (err) {
      console.warn('[viewer] mini-carte indisponible', err);
    }
  }
  minimapInvert = designCfg.minimap.invert;
  drawMinimap();
  /** Mini-carte redessinée (objets ou couleurs changés) : l'interface la reprend. */
  let minimapT = 0;
  function redrawMinimap() {
    window.clearTimeout(minimapT);
    minimapT = window.setTimeout(() => {
      drawMinimap();
      tourUi?.minimapChanged();
    }, 150);
  }
  // Carte interactive : rendu orthogonal en direct de la scène (plan, vues de face).
  // Version mobile selon la largeur du conteneur (même seuil que l'interface).
  const mapView = createMapView({ renderer, scene, box: reference.box, config: () => uiCfg.map, mobile: () => container.clientWidth <= 719, mode: () => scenarioCfg.map, focusMarker: !!opts.editor,
    markerHidden: () => mapHud3d.compassShown,
    hold: () => mapHud3d.editing,
    // Clic sur la carte : surface visée parmi les maillages affichés dans la vue.
    pick: (ray) => mapPick(ray),
    // Outil de tracé ouvert : le clic pose des points, la vue ne glisse pas.
    clickBlocked: () => !!editorTools?.nav.active,
    // Découpes de la vue : formes « cylindre » de Rendu, visées sur le point de focus.
    cut: (ids, cam, target, scale) => {
      const p = ids?.length ? cutaway.settings.presets.find((x) => x.kind === 'cylinder' && ids.includes(x.id)) : undefined;
      cutaway.update(cam, target, p ?? null, scale, true);
    },
    onFocusClick: ({ hit, from, to, surface, flat }) => {
      const cm = scenarioCfg.orbit.clickMove;
      // Vue figée (image 2D) : pas de flèche à plat, elle serait vue par la tranche.
      if (!flat || cm?.arrow === false || to.distanceTo(from) < 0.05) return;
      const fa = designCfg.elements.focusarrow;
      // Hors de toute surface, le point est sur le plan de coupe : un peu dessous, sinon coupé.
      mapArrow.show(new Vector3(hit.x, hit.y + (surface ? 0.05 : -0.3), hit.z), { x: to.x - from.x, z: to.z - from.z }, Math.max(1.2, (cm?.durationMs ?? 1200) / 1000), {
        svg: fa?.icon ? cleanSvg(fa.icon) : undefined,
        sizePx: fa?.arrowSize ?? 44,
        outlinePx: fa?.arrowOutline ?? 3,
      });
    },
    onView: (v) => {
    if (!v) {
      mapArrow.hide();
      setIgnFade(1);
    }
    // Carte ouverte depuis la vue au sol : elle montre la vue aérienne (carte IGN, terrain,
    // arbres ; pas le nuage du sol), puis rend la vue au sol à la fermeture.
    if (v && groundView && !groundHeld) {
      groundHeld = true;
      setGroundView(false);
    } else if (!v && groundHeld) {
      groundHeld = false;
      setGroundView(true);
    }
    // Carte : tous les objets à portée (la distance de chacun vaut pour la caméra du visiteur,
    // au sol notamment, pas pour la carte qui embrasse tout le site).
    if (!!v !== inMap) {
      inMap = !!v;
      applyObjectViews();
    }
    editorTools?.nav.syncSurface();
    zoneShade.suspend(!!v);
    applyMapObjects(v?.objects);
    applyStrata(v);
    showVectors(v);
  } });
  mapViewRef = mapView;
  /** Flèche du clic sur la carte (calque propre : invisible de la caméra principale). */
  const mapArrow = createFocusArrow(scene, LAYER_ARROW);
  /** Calques vectoriels : un groupe par calque, affiché dans les vues qui le demandent. */
  let vectorsDef: VectorsDef | undefined = model.vectors;
  let vectorsGroup: Group | null = null;
  let vectorsView: MapView | null = null;
  function showVectors(v: MapView | null) {
    vectorsView = v;
    const want = v?.layers ?? [];
    if (want.length && !vectorsGroup) {
      vectorsGroup = buildVectors(vectorsDef, () => mapView.zoom);
      scene.add(vectorsGroup);
    }
    if (!vectorsGroup) return;
    const hidden = new Set((vectorsDef?.layers ?? []).filter((l) => l.hidden).map((l) => l.id));
    for (const g of vectorsGroup.children) g.visible = want.includes(g.userData.layer) && !hidden.has(g.userData.layer);
  }
  /**
   * Couches stratigraphiques (vue de la carte qui les demande, carte IGN masquée) : volume tiré
   * du tracé de découpe, et maillage du raccord coupé net au tracé. Ailleurs (autres vues, carte
   * fermée), le fondu réglé revient.
   */
  let strataMesh: Mesh | null = null;
  let strataKey = '';
  function applyStrata(v: MapView | null) {
    // La coupe nette suit `mapView.strataCut` à chaque image (fondu d'une vue à l'autre).
    const on = !!v?.strata && v.ign !== true;
    if (!v) {
      scanFade.setHard(0);
      placeAltitudes();
    }
    if (!on) return;
    const cut = visitorGeo?.map?.cut;
    const def = uiCfg.map.strata ?? DEFAULT_STRATA;
    const parent = blendWanted()?.parent ?? new Matrix4();
    const key = cut?.length ? JSON.stringify([cut, def, parent.elements]) : '';
    if (key === strataKey) return;
    disposeStrata(strataMesh);
    strataMesh = null;
    strataKey = key;
    if (!key) return;
    strataMesh = buildStrata(cut!.flatMap((z) => [z.outline, ...(z.holes ?? [])]), parent, def);
    if (strataMesh) scene.add(strataMesh);
  }
  /**
   * Objets propres à une vue de la carte : affichés ou masqués dans son calque, puis rendus à
   * leur réglage « Carte » (onglet Scène) à la vue suivante ou à la fermeture.
   */
  const mapViewsFlag = new Map<string, boolean>();
  let mapOverride: string[] = [];
  const setWallsLayer = (id: string, on: boolean) =>
    objectRoots.get(id)?.traverse((x) => (on ? x.layers.enable(LAYER_WALLS) : x.layers.disable(LAYER_WALLS)));
  const mapFlagOf = (id: string) => mapViewsFlag.get(id) ?? !!model.objects.find((o) => o.id === id)?.map?.views;
  function applyMapObjects(objects: Record<string, boolean> | undefined) {
    // Nuages de splats : leur contenu arrive après le chargement, le calque est donc reposé à
    // chaque vue (quelques nœuds seulement).
    for (const o of splatObjects) if (!(o.id in (objects ?? {}))) setWallsLayer(o.id, mapFlagOf(o.id));
    for (const id of mapOverride) setWallsLayer(id, mapFlagOf(id));
    mapOverride = [];
    for (const [id, on] of Object.entries(objects ?? {})) {
      if (!objectRoots.has(id)) continue;
      setWallsLayer(id, on);
      mapOverride.push(id);
    }
  }
  // Scénario d'ouverture : intro → boucle d'attente → prise en main (voir scene/scenario.ts).
  const scenario = createScenario({
    openMap: () => tourUi?.openMap(0),
    camera,
    dom: renderer.domElement,
    controls: orbit.controls,
    reference,
    config: () => scenarioCfg,
    busy: () => tour.active || mapView.active,
    skip: opts.skipIntro,
    flying: () => !!editorTools?.observing,
    tour: {
      start: (i, from, ms) => tour.start(i, from, ms),
      stop: (ms) => tour.stop(ms),
      cancel: () => tour.cancel(),
      jump: (i) => tour.jumpTo(i),
      get active() {
        return tour.active;
      },
    },
    applyOrbit: (o) => orbit.set(o),
    onReady,
  });
  // Interface créée à la fin de l'intro (pas de visite pendant l'ouverture).
  // L'interface publique lance et quitte la visite par le scénario (passages : trajet
  // éventuel entre la vue extérieure et la visite) ; le reste passe à la visite.
  // Points d'œuvre du parcours animé : rien entre la caméra et l'œuvre (scan, maquettes,
  // nuages de splats). Les splats se testent sur la carte graphique, lecture différée (une
  // mesure à la fois, au plus 4 par seconde) : la réponse arrive une ou deux images après.
  /** Point d'œuvre : taille de la zone testée (px CSS) et part dégagée suffisante pour l'afficher. */
  const SIGHT_BOX_PX = 20;
  const SIGHT_CLEAR = 0.2;
  const lineOfSight = (() => {
    const ray = new Raycaster();
    const dir = new Vector3();
    const ndc = new Vector3();
    const splatSight = new Map<string, boolean>();
    let busy = false;
    let last = 0;
    const shownTargets: Object3D[] = [];
    return (cam: Camera, to: Vector3, occluders?: readonly string[]) => {
      if (occluders && !occluders.length) return true;
      const from = cam.getWorldPosition(new Vector3());
      dir.subVectors(to, from);
      const d = dir.length();
      if (d < 0.5) return true;
      ray.set(from, dir.normalize());
      ray.near = 0.1;
      ray.far = d - 0.6;
      // Objets retenus pour cette œuvre (Parcours › « Masqué par ») ; absents : les
      // maillages seulement (les splats du sol cachaient les points sans raison).
      let tested: Object3D[];
      if (!occluders) {
        // Par défaut : tout objet affiché (maillages ; les splats du sol cachaient sans raison).
        shownTargets.length = 0;
        for (const r of meshRoots()) if (shown(r)) shownTargets.push(r);
        tested = shownTargets;
      } else {
        // N'importe quel maillage de la scène (pas seulement ceux visés par le pointage) ;
        // les nuages de splats sont testés à part (profondeur relue plus bas).
        shownTargets.length = 0;
        for (const id of occluders) {
          const r = objectRoots.get(id);
          if (r && !splats.roots.has(id) && shown(r)) shownTargets.push(r);
        }
        tested = shownTargets;
      }
      // Grille par objet (le rayon de three.js parcourait les 570 000 triangles du scan :
      // ≈ 80 ms à chaque image).
      for (const r of tested) if (gridOf(r).blocked(from, dir, ray.near, ray.far)) return false;
      // Aucun nuage de splats choisi : pas de relecture de profondeur (rien à rendre en plus).
      if (!occluders || !occluders.some((id) => splats.roots.has(id))) return true;
      const key = `${to.x},${to.y},${to.z}|${occluders.join(',')}`;
      const now = performance.now();
      ndc.copy(to).project(cam);
      if (!busy && now - last > 250 && ndc.z < 1 && Math.abs(ndc.x) <= 1 && Math.abs(ndc.y) <= 1) {
        busy = true;
        last = now;
        // Splats devant l'œuvre, sur toute la surface du point affiché (une branche isolée ne
        // le cache plus) ; marge : l'œuvre posée dans le nuage ne se cache pas elle-même.
        const margin = Math.max(3, d * 0.06);
        const box = Math.round(Math.min(48, Math.max(8, SIGHT_BOX_PX * renderer.getPixelRatio())));
        splats
          .clearAsync(cam, new Vector2(ndc.x, ndc.y), d - margin, box, undefined, occluders)
          .then((clear) => splatSight.set(key, clear >= SIGHT_CLEAR))
          .catch(() => splatSight.delete(key))
          .finally(() => (busy = false));
      }
      return splatSight.get(key) ?? true;
    };
  })();

  // Déplacement au sol : maillage des zones de marche (scene.json), caméra à hauteur d'yeux.
  let navMesh = buildNavMesh(model.navigation);
  const walkCfg = () => scenarioCfg.walk ?? DEFAULT_WALK;
  const walk = createWalk({
    camera,
    dom: renderer.domElement,
    scene,
    nav: () => (navMesh.triangles ? navMesh : null),
    settings: walkCfg,
    // Objets visés par le pointage (rapide), sinon les zones de marche elles-mêmes : au
    // Panthéon, seul le scan des plafonds est visé, un clic dans la rue ne touchait rien.
    // (Viser tous les maillages coûtait jusqu'à 0,8 s au premier clic au Grand Charme.)
    pickSurface: (ndc) => {
      const hit = pickSurface(camera, ndc);
      if (hit) return hit;
      const z = navDrop.pickNdc(ndc);
      return z ? new Vector3(...z) : null;
    },
  });
  const walkAvailable = () => walkCfg().enabled && navMesh.triangles > 0;
  // Bonhomme à déposer : voile, zones en bleu, visée sur les zones.
  // Carte ouverte : visée avec sa caméra (le bonhomme se pose aussi depuis la carte).
  const navDrop = createNavDrop({ scene, camera: () => (mapView.active ? mapView.camera : camera), dom: renderer.domElement, nav: () => (navMesh.triangles ? navMesh : null), mapLayer: LAYER_ARROW });
  function enterWalk(at?: P3) {
    if (walk.active || !walkAvailable()) return;
    const pose = at ? walk.entryPoseAt(at) : walk.entryPose();
    if (!pose) return;
    if (tour.active) tour.cancel();
    const ids = groundOnlyIds();
    const r = { ...DEFAULT_REVEAL, ...walkCfg().reveal };
    // Nuages révélés : choisis dans Expérience › passage « Au sol », sinon ceux du sol.
    const shown = (id: string) => (baseVisible.get(id) ?? true) && (!walkCfg().groundShow || walkCfg().groundShow!.includes(id));
    const revealIds = r.clouds ? new Set(r.clouds.filter((id) => splats.meshes.has(id) && shown(id))) : ids;
    prewarmFrames = 0;
    const pre = new Set([...ids, ...(r.enabled ? revealIds : [])]);
    if (pre.size) preShowOn(pre);
    scenario.enterWalk(pose, () => {
      walk.start(pose.ground);
      if (revealIds.size && r.enabled) {
        // Épicentre : quelques mètres devant la caméra, au sol.
        const ahead = new Vector3().subVectors(pose.target, pose.position).setY(0);
        if (ahead.lengthSq() < 1e-6) ahead.set(0, 0, -1);
        const center = new Vector3(...pose.ground).addScaledVector(ahead.normalize(), r.ahead);
        revealOffIn = 0;
        reveal.start(meshesOf(revealIds), center, r);
      } else revealOffIn = 30;
      preShow.clear();
      applyObjectViews();
    });
  }
  function leaveWalk() {
    if (!walk.active) return;
    // Point au sol quitté (remontée « au-dessus de l'endroit quitté »).
    const ground = camera.position.clone();
    ground.y -= walkCfg().eyeHeight;
    reveal.off();
    preShowOff();
    walk.stop();
    scenario.leaveWalk(ground);
  }

  const uiTour = Object.assign(Object.create(tour) as typeof tour, {
    start: (i: number) => {
      // Depuis la marche : la visite part de là où on est.
      walk.stop();
      return tour.active ? tour.start(i) : scenario.enterTour(i);
    },
    stop: () => (tour.active ? scenario.leaveTour() : undefined),
  });
  function onReady() {
    tourUi = createTourUi({
      container,
      time: {
        enabled: () => timeOf().mapControls && timeOf().enabled !== false,
        hour: () => timeOfDay.hour,
        setHour: (h) => timeOfDay.setHour(h),
        neutral: () => lighting.uniforms.uNeutral.value === 1,
        setNeutral: (on) => (lighting.uniforms.uNeutral.value = on ? 1 : 0),
      },
      tour: uiTour,
      camera,
      works: () => tourCfg.works,
      hotspotIntervalMs: () => tourCfg.hotspotIntervalMs ?? 6000,
      extSpotDistance: () => tourCfg.extSpotDistance ?? 0,
      leaveHere: () => leaveWorkHere(),
      geoAt,
      northDir,
      hud3d: (st) => mapHud3d.set(st),
      vectorLayers: () => vectorsDef?.layers ?? [],
      setZone: (h) => zoneShade.setActive(h),
      ui: () => uiCfg,
      get minimap() {
        return minimap;
      },
      map: mapView,
      cut: cutaway.uniforms,
      hash: opts.urlHash ?? true,
      viewCamera: () => editorTools?.viewCamera ?? camera,
      design: () => designCfg,
      motion: {
        available: () => scenarioCfg.motion.enabled && playableZones(scenarioCfg.motion).length > 0,
        active: () => scenario.inMotion,
        start: (zone) => {
          walk.stop();
          scenario.enterMotion(0, undefined, zone);
        },
        zones: () =>
          scenarioCfg.motion.enabled
            ? playableZones(scenarioCfg.motion).map((z) => ({ id: z.id, name: z.name, image: z.image, works: zoneWorks(z) }))
            : [],
        zone: () => scenario.zone,
        canResume: () => scenario.canResumeMotion,
        stop: () => scenario.leaveMotion(),
        timeline: () => {
          const m = scenarioCfg.motion;
          const t = scenario.motionTimeline();
          return { show: m.timeline, total: t.total, time: t.time, markers: zoneOf(m, scenario.zone)?.markers ?? [], captionMs: m.captionMs ?? 3000 };
        },
        seek: (time, hold) => scenario.seekMotion(time, hold),
        release: () => scenario.release(),
        looking: () => scenario.looking,
        resume: () => scenario.resumeLook(),
        paused: () => scenario.motionPaused,
        back: () => scenario.backToMotion(),
        observe: () => scenario.observe(),
        setPaused: (v) => scenario.setMotionPaused(v),
      },
      // Points visibles à travers les murs (réglage du projet) : aucun test, rien à calculer.
      lineOfSight: (c: PerspectiveCamera, to: Vector3, occ?: readonly string[]) => (tourCfg.pointsThroughWalls ? true : lineOfSight(c, to, occ)),
      walk: {
        available: walkAvailable,
        active: () => walk.active,
        toggle: () => (walk.active ? leaveWalk() : enterWalk()),
        leave: leaveWalk,
        drop: {
          // Depuis la carte, aussi déjà au sol (le bonhomme change d'endroit).
          show: (on: boolean) => navDrop.show(on && walkAvailable() && (!walk.active || mapView.active)),
          hover: (x: number, y: number) => navDrop.hover(x, y),
          /** Dépose : descente au sol au point visé ; false si aucune zone sous le pointeur. */
          at(x: number, y: number) {
            const p = navDrop.pick(x, y);
            navDrop.show(false);
            if (!p) return false;
            // Déjà au sol (posé depuis la carte) : il repart de là vers le nouvel endroit.
            if (walk.active) {
              reveal.off();
              preShowOff();
              walk.stop();
            }
            enterWalk(p);
            return true;
          },
        },
      },
    });
    const i = tourUi!.initialIndex();
    if (i >= 0) tour.start(i);
  }

  // Flou de profondeur de champ (désactivable) ; moins d'échantillons sur mobile.
  /** Intensité du flou de profondeur (0–1), lissée. */
  let dofAmount = 1;
  const dof = createDof(renderer, cfg.dof, isMobile() ? 16 : 32);
  // Post-traitement (exposition, tone mapping, bloom, AO) : neutre par défaut = rendu direct.
  const post = createPost({ renderer, dof, initial: postInit, mobile: isMobile() });

  // Mode de rendu. « splat » : nuages affichés ; occlusion ambiante, atmosphère, halos et
  // flou de profondeur coupés (ils lisent la profondeur, que les splats n'écrivent pas) ;
  // leurs réglages sont gardés. « mesh » : nuages masqués, tous les effets.
  let renderMode: RenderMode = model.renderMode ?? (splatObjects.length ? 'splat' : 'mesh');
  function applyRenderMode(mode: RenderMode) {
    renderMode = mode;
    const on = mode === 'splat';
    splats.setEnabled(on);
    post.setModeOff(on ? { ao: true, atmo: true, halos: true } : {}, on);
  }
  applyRenderMode(renderMode);
  /** Lumière de la scène pour l'atmosphère : ciel (ou environnement), soleil, sondes. */
  function syncAtmoLight() {
    const a = post.atmoLight;
    a.lamps = post.settings.haloEnabled ? pointLights.lit() : [];
    if (!post.settings.atmoEnabled) return;
    if (!lighting.skyAmbient(a.ambient)) a.ambient.copy(envLight);
    const sun = shadows.light;
    if (sun.parent) {
      a.sunDir.subVectors(sun.position, sun.target.position).normalize();
      a.sunColor.copy(sun.color).multiplyScalar(sun.intensity);
    } else a.sunColor.setRGB(0, 0, 0);
    a.groundY = reference.groundY;
    a.field = probes.field();
    // Rais : carte d'ombre du soleil (recalculée seulement quand le soleil ou un objet change).
    const map = sun.castShadow ? sun.shadow.map : null;
    if (map && sun.parent) {
      const pcf = renderer.shadowMap.type !== VSMShadowMap;
      a.shadow = { map: pcf ? map.depthTexture! : map.texture, matrix: sun.shadow.matrix, bias: sun.shadow.bias, pcf };
    } else a.shadow = null;
  }

  /** Champ de vision vertical de référence (Rendu › Caméra), modifiable à chaud. */
  let baseFov = cfg.camera.fov;
  function resize() {
    const w = container.clientWidth;
    const h = container.clientHeight;
    camera.aspect = w / h;
    // En portrait, on conserve le champ horizontal de `fov` pour garder le Panthéon cadré.
    camera.fov =
      camera.aspect < 1
        ? MathUtils.radToDeg(2 * Math.atan(Math.tan(MathUtils.degToRad(baseFov) / 2) / camera.aspect))
        : baseFov;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
  }
  resize();

  // Compile les shaders avant d'afficher pour éviter un à-coup à la première image.
  await renderer.compileAsync(scene, camera);

  const ro = new ResizeObserver(resize);
  ro.observe(container);

  /** Repères 3D du scénario dans le back-office (onglet Expérience). */
  function scenarioHelpers() {
    if (!editorTools) return;
    const r = (v: Vector3) => v.toArray() as Vec3;
    const c = scenarioCfg;
    const focus = r(reference.focus);
    const poses = scenario.poses();
    const paths: ScenarioHelpers['paths'] = [];
    if (c.intro.enabled && c.intro.style === 'points') {
      paths.push({ id: 'intro', waypoints: c.intro.waypoints, look: c.intro.look ?? focus, end: c.intro.endAtNext && poses.afterIntro ? r(poses.afterIntro.position) : null });
    }
    for (const id of ['orbit>tour', 'tour>orbit'] as const) {
      const ps = c.passages[id];
      if (ps.kind === 'path') paths.push({ id, waypoints: ps.waypoints, look: ps.look ?? focus, end: id === 'tour>orbit' ? r(poses.orbit.position) : null });
    }
    editorTools.setScenarioHelpers({
      paths,
      // Plans de la boucle d'attente et du parcours animé (repères scn:<loop|motion>.<plan>:<n>).
      loops: [
        ...(c.loop.enabled ? c.loop.shots.map((x) => ({ id: `loop.${x.id}`, points: x.points.map((p) => p.position), closed: x.closed })) : []),
        ...(c.motion.enabled ? (zoneOf(c.motion, scenario.zone)?.shots ?? []).map((x) => ({ id: `motion.${x.id}`, points: x.points.map((p) => p.position), closed: x.closed })) : []),
      ],
      homes: [{ id: 'orbit', position: r(poses.orbit.position) }],
    });
  }
  scenarioHelpers();

  /** Écran de démarrage affiché pour l'aperçu (back-office). */
  let previewSplash: ReturnType<typeof createStartScreen> | null = null;
  function previewStart() {
    tour.cancel();
    previewSplash?.dispose();
    const screen = createStartScreen(container, startCfg);
    previewSplash = screen;
    tagUi(container, designCfg);
    screen.hide();
    gated = true;
    scenario.replay();
    screen.entered.then(() => {
      gated = false;
      if (previewSplash === screen) previewSplash = null;
    });
  }

  scenario.begin();
  const stopContextWatch = watchContext(container, renderer.domElement);
  // PAGE QUITTÉE OU RECHARGÉE : Safari garde sinon l'ancienne scène (≈ 1 Go) pendant que la
  // nouvelle se charge. Tout est rendu tout de suite ; retour arrière sur la page : rechargée.
  const freesOnLeave = isMobile() && !opts.editor;
  const onLeave = () => {
    renderer.setAnimationLoop(null);
    stopContextWatch();
    splats.release();
    renderer.forceContextLoss();
  };
  const onReturn = (e: PageTransitionEvent) => {
    if (e.persisted) location.reload();
  };
  if (freesOnLeave) {
    window.addEventListener('pagehide', onLeave);
    window.addEventListener('pageshow', onReturn);
  }
  const timer = new Timer();
  timer.connect(document);
  /** Temps entre images (ms, moyenne glissante) pour le compteur du back-office. */
  let frameMs = 0;
  let lastT = 0;
  /** Derniers temps entre images (ms), du plus ancien au plus récent (compteur du mode Live). */
  const frameTimes: number[] = [];
  renderer.setAnimationLoop((t) => {
    if (lastT) {
      const dt = t - lastT;
      splats.tick(dt);
      // Onglet en pause (> 1 s) : la moyenne repart de zéro au lieu de garder ce trou.
      frameMs = frameMs && dt < 1000 ? frameMs * 0.95 + dt * 0.05 : Math.min(dt, 100);
      frameTimes.push(dt);
      if (frameTimes.length > 180) frameTimes.shift();
    }
    lastT = t;
    timer.update(t);
    // Délai plafonné : évite un saut de l'intro après un onglet mis en pause.
    const d = Math.min(timer.getDelta(), 0.1);
    zoneShade.update(d);
    frame(d);
    perf?.done();
  });

  /** Transition (0–1 du trajet) : la découpe apparaît au début et disparaît à la fin. */
  function transitCurve(p: number, fadePart: number) {
    const fade = Math.max(fadePart ?? 0.2, 1e-3);
    return Math.min(MathUtils.smoothstep(p, 0, fade), 1 - MathUtils.smoothstep(p, 1 - fade, 1));
  }

  // Carte IGN du géoréférencement (créée à la première demande, retirée hors de l'onglet).
  let geoMap: IgnMap | null = null;
  const GEO_FAR = 60_000;
  let geoFar: { cam: PerspectiveCamera; far: number } | null = null;
  let geoTrunk: Group | null = null;
  function placeScene(on: boolean): Group | null {
    if (!on) {
      if (geoTrunk) {
        for (const r of [...geoTrunk.children]) scene.add(r);
        geoTrunk.removeFromParent();
        geoTrunk = null;
        shadows.invalidate();
      }
      return null;
    }
    if (!geoTrunk) {
      geoTrunk = new Group();
      geoTrunk.name = 'scene-georeferencee';
      scene.add(geoTrunk);
      for (const r of objectRoots.values()) if (r.parent === scene) geoTrunk.add(r);
      shadows.invalidate();
    }
    return geoTrunk;
  }
  function setGeoMap(origin: [number, number, number] | null) {
    geoPickable(false);
    if (!origin) {
      if (visitorMap && visitorShown() && !visitorMap.group.parent) scene.add(visitorMap.group);
      geoMap?.setOrigin(null);
      geoMap?.group.removeFromParent();
      if (geoFar) {
        geoFar.cam.far = geoFar.far;
        geoFar.cam.updateProjectionMatrix();
        geoFar = null;
      }
      return;
    }
    if (!geoMap) {
      geoMap = createIgnMap();
      applyBlend();
      geoMap.setGrade(visitorGeo?.map?.grade ?? null);
      geoMap.setBrightness(visitorGeo?.map?.brightness ?? 1);
    }
    geoMap.setOrigin(origin);
    if (!geoMap.group.parent) scene.add(geoMap.group);
    visitorMap?.group.removeFromParent();
    geoPickable(true);
  }
  // Pointage (dessin des zones de découpe) possible sur la carte du géoréférencement.
  function geoPickable(on: boolean) {
    const g = geoMap?.group;
    if (!g) return;
    const k = pickExtra.indexOf(g);
    if (on && k < 0) pickExtra.push(g);
    if (!on && k >= 0) pickExtra.splice(k, 1);
  }

  // ---- Carte IGN pour les visiteurs (scene.json « geo.map ») : posée SOUS la scène ------------
  // La scène garde ses coordonnées ; la carte reçoit l'inverse de la géo-origine. Elle se fond
  // dans la brume, n'a ni ombre ni lumière, et n'entre pas dans les sondes. Masquée pendant
  // l'onglet de géoréférencement (qui a sa propre carte).
  let visitorMap: IgnMap | null = null;
  /**
   * Fondu de la carte IGN entre deux vues de la carte : transparence tramée (alphaHash),
   * sans tri ni ordre de rendu à gérer ; 1 = opaque (aucun fragment retiré).
   */
  let ignFade = 1;
  const fadeTile = (o: Object3D, a: number) =>
    o.traverse((m) => {
      const mat = (m as Mesh).material as MeshBasicMaterial | undefined;
      if (!mat || !('opacity' in mat)) return;
      if (!mat.alphaHash) {
        mat.alphaHash = true;
        mat.needsUpdate = true;
      }
      mat.opacity = a;
    });
  function setIgnFade(a: number) {
    // Petits écarts ignorés, sauf aux bornes (0 et 1 exacts : aucun point tramé qui reste).
    if (a === ignFade || (Math.abs(a - ignFade) < 0.002 && a !== 0 && a !== 1)) return;
    ignFade = a;
    if (visitorMap) fadeTile(visitorMap.group, a);
  }
  /** Raccord carte ↔ scan (champ partagé entre les cartes successives) et sa clé (tracé, maillage). */
  let blendField: BlendField | null = null;
  let blendKey = '';
  let tintTex: Texture | null = null;
  let tintKey = '';
  let tintPts: TintPoint[] = [];
  let tintPtsKey = '';
  let blendRings: Ring[] = [];
  const blendParent = new Matrix4();
  /**
   * Pastilles des points de teinte (back-office) : par-dessus la vue, à leur place sur le tracé ;
   * clic : sélecteur de couleur ; clic droit : couleur du scan. Position rendue en coordonnées
   * de la scène (indépendantes du calage) au rappel.
   */
  const tintDots = (() => {
    let layer: HTMLDivElement | null = null;
    let onChange: ((p: [number, number], hex: string | null) => void) | null = null;
    const els: HTMLLabelElement[] = [];
    const hex = (c: [number, number, number]) => '#' + new Color().fromArray(c).getHexString();
    function rebuild() {
      if (!layer) return;
      layer.replaceChildren();
      els.length = 0;
      for (const q of tintPts as (TintPoint & { scene?: [number, number]; manual?: boolean })[]) {
        const el = document.createElement('label');
        el.className = 'pv-tintdot' + (q.manual ? ' is-manual' : '');
        el.style.background = hex(q.color);
        el.title = q.manual ? 'Teinte modifiée · clic : changer · clic droit : couleur du scan' : 'Teinte prélevée sur le scan · clic : changer';
        const input = document.createElement('input');
        input.type = 'color';
        input.value = hex(q.color);
        input.addEventListener('input', () => (el.style.background = input.value));
        input.addEventListener('change', () => q.scene && onChange?.(q.scene, input.value));
        el.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          if (q.manual && q.scene) onChange?.(q.scene, null);
        });
        el.addEventListener('pointerdown', (e) => e.stopPropagation());
        el.appendChild(input);
        layer.appendChild(el);
        els.push(el);
      }
    }
    const pv = new Vector3();
    return {
      rebuild,
      show(on: boolean, cb?: (p: [number, number], hex: string | null) => void) {
        onChange = cb ?? null;
        if (on && !layer) {
          layer = document.createElement('div');
          layer.className = 'pv-tintdots';
          container.appendChild(layer);
          rebuild();
        } else if (!on && layer) {
          layer.remove();
          layer = null;
          els.length = 0;
        }
      },
      update(cam: Camera) {
        if (!layer) return;
        const w = container.clientWidth, h = container.clientHeight;
        tintPts.forEach((q, i) => {
          const el = els[i];
          if (!el) return;
          pv.set(q.x, q.y + 0.3, q.z).project(cam);
          const ok = pv.z < 1 && Math.abs(pv.x) < 1.05 && Math.abs(pv.y) < 1.05;
          el.style.display = ok ? '' : 'none';
          if (ok) el.style.transform = `translate(${((pv.x + 1) / 2) * w}px, ${((1 - pv.y) / 2) * h}px)`;
        });
      },
    };
  })();
  let frameCount = 0;
  let visitorKey = '';

  // ---- Vue aérienne / au sol (content.json scenario.walk) ---------------------------------------
  // Au sol (marche active) : seuls les objets « affichés au sol » restent, la carte IGN est
  // retirée (tuiles libérées). En vue aérienne : les objets « masqués en vue aérienne » sont
  // retirés, sauf dans le back-office pendant le dessin des zones de marche (outil ouvert).
  const baseVisible = new Map(model.objects.map((o) => [o.id, o.visible !== false]));
  // Distance d'affichage (objects[].maxDistance, en mètres) : masqué quand la caméra est plus
  // loin que cela de sa boîte englobante (5 % de marge au retour) ; un nuage masqué libère
  // ensuite sa mémoire (splatLod.releaseSeconds).
  const maxDist = new Map(model.objects.flatMap((o) => (o.maxDistance ? [[o.id, o.maxDistance] as const] : [])));
  const outOfRange = new Set<string>();
  const localBoxes = new Map<string, Box3>();
  const rangeBox = new Box3();
  function rangeBoxOf(id: string): Box3 | null {
    if (splats.roots.has(id)) return splats.worldBounds(id, rangeBox);
    const r = objectRoots.get(id);
    if (!r) return null;
    let local = localBoxes.get(id);
    if (!local) {
      r.updateWorldMatrix(true, true);
      const world = new Box3().setFromObject(r);
      if (world.isEmpty()) return null;
      local = world.applyMatrix4(r.matrixWorld.clone().invert());
      localBoxes.set(id, local);
    }
    return rangeBox.copy(local).applyMatrix4(r.matrixWorld);
  }
  function updateRanges(eye: Vector3) {
    let changed = false;
    for (const [id, d] of maxDist) {
      const b = rangeBoxOf(id);
      const was = outOfRange.has(id);
      const out = !!b && b.distanceToPoint(eye) > (was ? d * 0.95 : d);
      if (out === was) continue;
      if (out) outOfRange.add(id);
      else outOfRange.delete(id);
      applyObjectView(id);
      changed = true;
    }
    if (changed) shadows.invalidate();
  }
  let groundView = false;
  /** Carte ouverte : la portée des objets (distance à la caméra) n'y compte pas. */
  let inMap = false;
  /** Vue au sol suspendue le temps de la carte (rétablie à sa fermeture). */
  let groundHeld = false;
  let navDrawing = false;
  /**
   * Nuages affichés seulement au sol, rendus visibles mais cachés (splats retirés du dessin)
   * avant d'y être : au chargement quelques images (programme compilé, données envoyées à la
   * carte graphique), puis pendant la descente (Spark trie et charge leurs morceaux).
   */
  const preShow = new Set<string>();
  /** Objets affichés de force dans l'éditeur (objet choisi, géoréférencement). */
  const editorShow = new Map<string, Set<string>>();
  let prewarmFrames = 0;
  function groundOnlyIds() {
    const w = walkCfg();
    const out = new Set<string>();
    if (!w.enabled) return out;
    for (const id of splats.meshes.keys()) {
      if (!(baseVisible.get(id) ?? true)) continue;
      const ground = !w.groundShow || w.groundShow.includes(id);
      // Masqué en vue aérienne : par réglage, ou par sa distance d'affichage (nuage au sol).
      const aerial = !w.aerialHide?.includes(id) && !maxDist.has(id);
      if (ground && !aerial) out.add(id);
    }
    return out;
  }
  const meshesOf = (ids: Set<string>) => new Set<object>([...ids].map((id) => splats.meshes.get(id)).filter((m): m is NonNullable<typeof m> => !!m));
  /**
   * Spark dessine sa dernière liste de splats triée, en retard d'une image ou plus sur la
   * visibilité : un nuage qu'on vient de masquer peut encore être dessiné. Les splats visés
   * restent donc retirés du dessin quelques images après le masquage (sinon : le sol
   * apparaît pendant une image au démarrage).
   */
  let revealOffIn = 0;
  function preShowOn(ids: Set<string>) {
    revealOffIn = 0;
    preShow.clear();
    for (const id of ids) preShow.add(id);
    reveal.hide(meshesOf(ids));
    applyObjectViews();
  }
  function preShowOff() {
    if (!preShow.size) return;
    preShow.clear();
    applyObjectViews();
    if (!reveal.running) revealOffIn = 30;
  }
  void splats.ready.then(() => {
    const ids = groundOnlyIds();
    if (!ids.size || walk.active) return;
    preShowOn(ids);
    prewarmFrames = 120;
    if (debug) console.info('[sol] préchargement', [...ids]);
  });
  function applyObjectView(id: string) {
    const r = objectRoots.get(id);
    if (!r) return;
    const w = walkCfg();
    const shown = groundView ? !w.groundShow || w.groundShow.includes(id) : !w.aerialHide?.includes(id) || navDrawing;
    r.visible = (baseVisible.get(id) ?? true) && ((shown && (inMap || !outOfRange.has(id))) || preShow.has(id) || editorShow.has(id));
  }
  const applyObjectViews = () => {
    for (const id of objectRoots.keys()) applyObjectView(id);
    shadows.invalidate();
  };
  applyObjectViews();
  const visitorShown = () => !geoMap?.origin && !groundView;
  function setGroundView(on: boolean) {
    if (on === groundView) return;
    groundView = on;
    applyObjectViews();
    if (!visitorMap) return;
    if (on) {
      visitorMap.group.removeFromParent();
      visitorMap.release();
      attribution.style.display = 'none';
    } else {
      if (visitorShown() && !visitorMap.group.parent) scene.add(visitorMap.group);
      attribution.style.display = '';
    }
  }
  const attribution = document.createElement('div');
  attribution.textContent = 'Carte © IGN';
  attribution.title = 'Photographies aériennes et relief : IGN – Géoplateforme, Licence Ouverte Etalab 2.0';
  Object.assign(attribution.style, {
    position: 'absolute',
    right: '6px',
    bottom: '4px',
    font: '10px/1.2 system-ui, sans-serif',
    color: 'rgba(255,255,255,0.8)',
    textShadow: '0 0 3px rgba(0,0,0,0.7)',
    pointerEvents: 'none',
    zIndex: '2',
    display: 'none',
  });
  container.appendChild(attribution);
  /**
   * Raccord avec le scan : champ (distances au tracé, relief du maillage) calculé dans le repère
   * du monde, recalculé seulement si le tracé, le maillage ou leur placement change (onglet de
   * géoréférencement compris : la scène y est posée sur la carte de calage, qui reçoit aussi le
   * raccord, en direct). Largeur, décalage, courbe et fondu appliqués à chaud.
   */
  let visitorGeo: GeoDef | undefined;
  let blendSeen = '';
  let blendSeenAt = 0;
  function blendWanted() {
    const m = visitorGeo?.map;
    const b = m?.blend;
    const root = b ? objectRoots.get(b.object) : undefined;
    if (!m || !b || !root || !m.cut?.length) return null;
    root.updateWorldMatrix(true, false);
    const parent = root.parent?.matrixWorld ?? new Matrix4();
    const sig = (x: Matrix4) => x.elements.map((e) => Math.round(e * 1000)).join(',');
    return { m, b, root, parent, key: `${b.object}|${sig(root.matrixWorld)}|${sig(parent)}|${JSON.stringify(m.cut)}` };
  }
  function refreshBlend(params: boolean) {
    const w = blendWanted();
    const key = w?.key ?? '';
    if (key !== blendKey) {
      const old = blendField;
      blendField = null;
      blendKey = key;
      if (w) {
        const t0 = performance.now();
        // Tracés : coordonnées de la scène → monde (parent du maillage : scène ou scène posée).
        const v = new Vector3();
        const toWorld = (p: [number, number, number]) => {
          v.set(p[0], p[1], p[2]).applyMatrix4(w.parent);
          return [v.x, v.z] as [number, number];
        };
        blendRings = w.m.cut!.map((z) => ({ outline: z.outline.map(toWorld), holes: z.holes?.map((h) => h.map(toWorld)) }));
        blendParent.copy(w.parent);
        blendField = buildBlendField(renderer, [w.root], blendRings);
        if (debug) console.info(`[carte] raccord calculé en ${Math.round(performance.now() - t0)} ms (${blendField?.size ?? 0} px)`);
      }
      applyBlend();
      old?.dispose();
    } else if (params) applyBlend();
  }
  function applyBlend() {
    const b = visitorGeo?.map?.blend;
    const p = b ? { width: b.width, offset: b.offset, curve: b.curve ?? 'smooth' } : undefined;
    visitorMap?.setBlend(blendField, p);
    geoMap?.setBlend(blendField, p);
    // Teinture : points le long du tracé (refaits si le champ, la bande ou l'espacement
    // change), couleurs retouchées appliquées, puis texture (refaite si un point change).
    const t = b?.tint;
    const spacing = t?.spacing ?? 10;
    const pk = t && blendField ? `${blendKey}|${t.band}|${spacing}` : '';
    if (pk !== tintPtsKey) {
      tintPts = pk ? tintPoints(blendField!, blendRings, spacing, t!.band) : [];
      tintPtsKey = pk;
    }
    const inv = new Matrix4().copy(blendParent).invert();
    const v = new Vector3();
    for (const q of tintPts) {
      v.set(q.x, q.y, q.z).applyMatrix4(inv);
      const o = t?.colors?.find((c) => Math.hypot(c.p[0] - v.x, c.p[1] - v.z) < spacing / 2);
      q.color = o ? (new Color(o.c).toArray() as [number, number, number]) : [...q.sampled];
      (q as TintPoint & { scene?: [number, number]; manual?: boolean }).scene = [v.x, v.z];
      (q as TintPoint & { manual?: boolean }).manual = !!o;
    }
    const tk = pk ? `${pk}|${JSON.stringify(t!.colors ?? [])}` : '';
    if (tk !== tintKey) {
      tintTex?.dispose();
      tintTex = tk ? buildTint(blendField!, tintPts, spacing) : null;
      tintKey = tk;
      tintDots.rebuild();
    }
    const tp = t ? { radius: t.radius, strength: t.strength } : undefined;
    visitorMap?.setTint(tintTex, tp);
    geoMap?.setTint(tintTex, tp);
    const root = b ? objectRoots.get(b.object) : undefined;
    scanFade.set(blendField, b?.fade ?? 0, root ?? null);
  }
  /** Placement changé (scène posée, objet déplacé) : recalcul une fois le mouvement fini. */
  function watchBlend(now: number) {
    if (!visitorGeo?.map?.blend) return;
    const key = blendWanted()?.key ?? '';
    if (key === blendKey) return;
    if (key !== blendSeen) {
      blendSeen = key;
      blendSeenAt = now;
    } else if (now - blendSeenAt > 300) refreshBlend(true);
  }
  function setVisitorMap(g: GeoDef | undefined) {
    geoNow = g;
    const m = g?.map;
    const key = m ? `${m.maxLevel}|${m.radius}|${m.mist !== false}` : '';
    if (key !== visitorKey) {
      visitorMap?.dispose();
      visitorMap = null;
      visitorKey = key;
    }
    if (!g || !m) {
      attribution.style.display = 'none';
      return;
    }
    const withMist = m.mist !== false;
    visitorMap ??= createIgnMap({ maxLevel: m.maxLevel, radius: m.radius, toneMapped: true, onTile: (t) => {
      // Carte interactive : la carte IGN n'est rendue que dans les vues qui la demandent.
      t.layers.enable(LAYER_IGN);
      fadeTile(t, ignFade);
      if (withMist) mist.apply(t);
      zoneShade.apply(t);
    } });
    visitorMap.setOrigin(g.origin);
    // Carte → scène : inverse de « scène → Lambert » (rotation, k × échelle), puis décalage.
    const k = lambert93Scale(fromLambert93(g.origin[0], g.origin[1])[1]);
    const c = k * g.scale;
    visitorMap.group.matrix.compose(
      new Vector3(0, m.offset ?? 0, 0),
      new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), -MathUtils.degToRad(g.rotation)),
      new Vector3(1 / c, 1 / c, 1 / c),
    );
    visitorMap.group.matrixWorldNeedsUpdate = true;
    visitorMap.setCut(m.cut?.length ? { rings: m.cut.map((z) => ({ outline: z.outline.map((p) => [p[0], p[2]] as [number, number]), holes: z.holes?.map((h) => h.map((p) => [p[0], p[2]] as [number, number])) })) } : null);
    visitorMap.setBrightness(m.brightness ?? 1);
    visitorMap.setGrade(m.grade ?? null);
    // Carte de calage (onglet de géoréférencement) : même couleur, pour la régler en direct.
    geoMap?.setGrade(m.grade ?? null);
    geoMap?.setBrightness(m.brightness ?? 1);
    visitorGeo = g;
    refreshBlend(true);
    if (visitorShown() && !visitorMap.group.parent) scene.add(visitorMap.group);
    attribution.style.display = groundView ? 'none' : '';
  }
  setVisitorMap(model.geo);

  // Repères d'altitude des couches (points le plus haut et le plus bas du tracé) dans la carte.
  const altTags = (['high', 'low'] as const).map((k) => {
    const d = document.createElement('div');
    d.className = 'pv-map-alt';
    d.dataset.alt = k;
    Object.assign(d.style, {
      position: 'absolute',
      left: '0',
      top: '0',
      pointerEvents: 'none',
      padding: '2px 7px',
      borderRadius: '8px',
      background: 'rgba(0,0,0,.72)',
      color: '#fff',
      font: '600 11px/1.3 system-ui, sans-serif',
      whiteSpace: 'nowrap',
      display: 'none',
      zIndex: '3',
    });
    container.appendChild(d);
    return { k, d };
  });
  const altP = new Vector3();
  // Données du lieu en 3D (repère et boussole, vent, air), sur le calque toujours rendu par la carte.
  const mapHud3d = createMapHud3d({
    scene,
    box: reference.box,
    layer: LAYER_ARROW,
    container,
    active: () => mapView.active,
    camera: () => mapView.camera,
    focus: () => {
      const f = mapView.focus;
      return f ? new Vector3(...f) : null;
    },
    north: northDir,
    high: () => (strataMesh && mapView.strataCut > 0.5 ? ((strataMesh.userData.high as Vector3 | undefined) ?? null) : null),
    color: (id) => {
      const v = id ? designCfg.colors.find((x) => x.id === id)?.value : undefined;
      return v && /^#[0-9a-f]{6}$/i.test(v) ? v : null;
    },
  });
  function placeAltitudes() {
    const m = strataMesh;
    const on = !!m && mapView.active && mapView.strataCut > 0.5 && !!m.userData.high;
    for (const { k, d } of altTags) {
      if (!on) {
        d.style.display = 'none';
        continue;
      }
      const p = m!.userData[k] as Vector3;
      altP.copy(p).project(mapView.camera);
      const x = ((altP.x + 1) / 2) * container.clientWidth;
      const y = ((1 - altP.y) / 2) * container.clientHeight;
      // Altitude réelle (NGF) si la scène est géoréférencée ; sinon hauteur dans la scène.
      const l = visitorMap?.toLambert(p);
      const h = l ? l[2] : p.y;
      d.textContent = `${k === 'high' ? '▲' : '▼'} ${h.toLocaleString('fr-FR', { maximumFractionDigits: 1, minimumFractionDigits: 1 })} m`;
      d.style.display = '';
      d.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px) translate(-50%, ${k === 'high' ? '-130%' : '30%'})`;
    }
  }
  const tileCam = new PerspectiveCamera(50, 1, 0.5, 1e5);
  tileCam.up.set(0, 0, -1);
  const tileAim = new Vector3();
  function frame(delta: number) {
    // Nouvelle image : la place du calcul lourd de l'image est libre (voir frameBudget).
    newFrame();
    if (frameCount++ % 15 === 0) watchBlend(performance.now());
    perf?.tick();
    // Carte ouverte : la visite est en pause, seule la vue orthogonale est rendue.
    if (mapView.active) {
      mapView.update(delta);
      mapArrow.updateOrtho(delta, mapView.camera, container.clientWidth);
      setIgnFade(mapView.ignOpacity);
      scanFade.setHard(mapView.strataCut);
      // Carte IGN dans la vue : tuiles choisies pour la zone affichée (une caméra virtuelle
      // au-dessus du centre de la vue, qui embrasse sa largeur).
      if (visitorMap?.group.parent && mapView.ignOpacity > 0) {
        const mc = mapView.camera;
        const span = (mc.right - mc.left) / mc.zoom;
        mc.getWorldDirection(tileAim);
        tileAim.multiplyScalar(1500).add(mc.position);
        tileCam.aspect = container.clientWidth / Math.max(container.clientHeight, 1);
        tileCam.position.set(tileAim.x, tileAim.y + span / (2 * Math.tan(MathUtils.degToRad(tileCam.fov / 2))), tileAim.z);
        tileCam.lookAt(tileAim);
        tileCam.updateProjectionMatrix();
        visitorMap.update(tileCam);
      }
      placeAltitudes();
      mapHud3d.update(delta);
      // Bonhomme à poser depuis la carte : voile et zones de marche.
      navDrop.update(delta);
      // Tracé vectoriel ouvert : ses repères se voient aussi dans la carte (calque du back-office).
      if (editorTools?.nav.active) editorTools.nav.helpers.traverse((o) => o.layers.enable(LAYER_FOCUS));
      tourUi?.update(delta);
      scan?.update(mapView.camera, null, undefined, mapView.clip);
      // Heure réglée depuis la carte (tirette) : lumières et ombre suivent.
      timeOfDay.update(delta);
      syncMistLight();
      shadows.beforeRender();
      mapView.render();
      return;
    }
    // Carte fermée : carte IGN pleinement visible, quel que soit le chemin de sortie.
    setIgnFade(1);
    // Ses étiquettes 3D (force du vent) se retirent elles-mêmes, une fois la carte inactive.
    mapHud3d.update(delta);
    navDrop.update(delta);
    if (scenario.driving) {
      // Intro, boucle d'attente ou raccord : le scénario pilote la caméra (figé derrière
      // l'écran de démarrage tant qu'on n'est pas entré).
      if (!gated) scenario.update(delta);
    } else if (tour.active) {
      // Fin de la sortie : la caméra est à la vue de départ, prise en main.
      if (tour.update(delta)) scenario.resume();
    } else if (walk.active) {
      // Au sol : la marche pilote la caméra.
      walk.update(delta);
    } else {
      // Vue extérieure (l'expérience continue aussi en vue de contrôle du back-office).
      scenario.update(delta);
      if (focusMove) {
        // Point de focus et caméra glissent ensemble (même décalage).
        const m = focusMove;
        m.t = Math.min(m.t + delta, m.dur);
        const k = m.ease(m.t / m.dur);
        orbit.controls.target.lerpVectors(m.from, m.to, k);
        camera.position.copy(m.cam).add(orbit.controls.target).sub(m.from);
        if (m.t >= m.dur) focusMove = null;
      }
      orbit.update(delta);
    }
    editorTools?.update(delta);
    // Interface : points d'intérêt projetés avec la caméra de cette image. Ses matrices
    // (matrixWorldInverse) ne sont recalculées qu'au rendu : sans cette mise à jour, les
    // points suivraient la caméra de l'image précédente (retard visible en mouvement).
    camera.updateMatrixWorld();
    tourUi?.update(delta);
    focusArrow.update(delta, camera, container.clientHeight);
    // Découpe du moment : celle de l'étape du scénario en cours (pendant l'étape, ou
    // pendant le raccord qui y mène), ou celle de la visite (sur l'œuvre, entre deux
    // œuvres). Un cylindre (vers le point regardé) et une sphère (autour de la caméra)
    // au plus ; la sphère est lissée d'une image à l'autre, sans saut.
    const cc = cutaway.settings;
    /**
     * Formes actives (un cylindre, une sphère) et intensité de chacune : `scaleOf` donne
     * l'intensité d'une forme (fondu propre à chaque forme sur un trajet).
     */
    const pick = (ids: string[] | undefined, target: Vector3, scaleOf: (p: CutPreset) => number) => {
      const list = (ids ?? []).map((id) => cc.presets.find((p) => p.id === id)).filter((p): p is CutPreset => !!p);
      const cyl = list.find((p) => p.kind === 'cylinder') ?? null;
      const sph = list.find((p) => p.kind === 'sphere') ?? null;
      return { cyl, sph, target, cylScale: cyl ? scaleOf(cyl) : 0, sphScale: sph ? scaleOf(sph) : 0 };
    };
    const tm = scenarioCfg.tour;
    /**
     * Transition entre deux modes : les découpes du mode d'origine s'effacent, celles du
     * mode d'arrivée apparaissent, chacune sur sa plage (réglages de la transition). Par
     * type de forme, la sortante garde la place tant qu'elle est visible ; une forme
     * présente des deux côtés reste.
     */
    const mixMoment = (m: CutMix, target: Vector3): ReturnType<typeof pick> => {
      const t = scenarioCfg.transitions[m.id];
      const def = defaultRanges(m.id);
      const both = (id: string) => m.out.includes(id) && m.in.includes(id);
      const ss = (a: number, b: number) => MathUtils.smoothstep(m.along, a, Math.max(b, a + 1e-3));
      const outs = pick(m.out, target, (x) => {
        if (both(x.id)) return 1;
        const [a, b] = t?.outRange[x.id] ?? def.out;
        return 1 - ss(a, b);
      });
      const ins = pick(m.in, target, (x) => {
        if (both(x.id)) return 1;
        const [a, b] = t?.inRange[x.id] ?? def.in;
        return ss(a, b);
      });
      const cylOut = !!outs.cyl && outs.cylScale > 0.001;
      const sphOut = !!outs.sph && outs.sphScale > 0.001;
      // Sphère plus grande à l'arrivée (ex. œuvre → « clip ville ») : elle prend le relais dès
      // qu'elle commence, intensités cumulées (elle couvre
      // déjà la zone de la petite : aucun trou pendant le relais).
      const sphBigger = !!ins.sph && ins.sphScale > 0.001 && (!outs.sph || ins.sph.radius >= outs.sph.radius);
      const sph = sphBigger ? ins.sph : sphOut ? outs.sph : ins.sph;
      const sphScale = sphBigger ? 1 - (1 - ins.sphScale) * (1 - (outs.sph ? outs.sphScale : 0)) : sphOut ? outs.sphScale : ins.sphScale;
      return { target, cyl: cylOut ? outs.cyl : ins.cyl, cylScale: cylOut ? outs.cylScale : ins.cylScale, sph, sphScale };
    };
    let moment: ReturnType<typeof pick>;
    if (tour.active) {
      if (tour.state === 'transit') {
        // Entre deux œuvres : chaque forme apparaît au départ et disparaît à l'arrivée, sur sa part du trajet.
        const p = tour.phaseProgress;
        moment = pick(tm.transitCut, tour.lookTarget, (x) => transitCurve(p, tm.transitFade[x.id] ?? DEFAULT_FADE));
      } else if (tour.state === 'loop') {
        moment = pick(tm.workCut, tour.lookTarget, () => 1);
      } else {
        // Entrée (depuis la vue extérieure ou le parcours animé), sortie (vers la vue extérieure).
        // Plages en part de la DURÉE de la transition (0 % : son tout début).
        const along = tour.phaseProgress;
        const m: CutMix = tour.state === 'enter' ? { ...scenario.tourEntry, along } : { id: 'tour>orbit', out: tm.workCut, in: scenarioCfg.orbit.cut, along };
        moment = mixMoment(m, tour.cutTarget);
      }
    } else {
      // Partie du scénario en cours ; raccords et passages : fondu propre à chaque forme.
      const c = scenario.cutNow();
      const target = scenario.driving ? scenario.lookTarget : orbit.controls.target;
      if (c.mix) moment = mixMoment(c.mix, target);
      else moment = pick(c.ids, target, (x) => (c.progress === null ? 1 : transitCurve(c.progress, c.fades?.[x.id] ?? DEFAULT_FADE)));
    }
    // Cylindre : toujours dans l'axe du regard réel de la caméra (longueur : distance au
    // point visé). Son extrémité côté caméra est un plan net ; dans l'axe, il est parallèle
    // à l'écran donc invisible. Vers un point visé décalé (raccords, transitions : le point
    // glisse en ligne droite pendant que l'orientation tourne, jusqu'à 77° d'écart), ce plan
    // traversait l'écran en coupant le scan d'un trait.
    cylAim.set(0, 0, -1).applyQuaternion(camera.quaternion).multiplyScalar(camera.position.distanceTo(moment.target)).add(camera.position);
    cutaway.update(camera.position, cylAim, moment.cyl, moment.cylScale);
    // Sphère : une seule à la fois dans le shader. Quand une sphère PLUS PETITE prend le
    // relais (ex. fin de l'entrée → sphère de l'œuvre), l'actuelle finit d'abord de
    // s'effacer (même rayon, mêmes matériaux), puis la nouvelle apparaît directement à sa
    // taille : jamais de grande sphère qui réapparaît en rétrécissant. Une sphère PLUS
    // GRANDE (sortie de la visite → « clip ville ») prend le relais tout de suite : même
    // intensité, son rayon grandit depuis celui de l'actuelle (pas de trou). Pour une même
    // sphère, l'intensité suit de près son réglage (fondu, plage du trajet), sans à-coup.
    const want = moment.sph;
    const kFade = 1 - Math.exp(-12 * delta);
    const kFollow = 1 - Math.exp(-25 * delta);
    if (want && want.id !== sphere.id && sphere.s > 0.01 && want.radius >= sphere.r) {
      sphere.id = want.id;
      sphere.s += (moment.sphScale - sphere.s) * kFollow;
      sphere.r += (want.radius - sphere.r) * kFollow;
      sphere.f += (want.feather - sphere.f) * kFollow;
    } else if (want && want.id !== sphere.id && sphere.s > 0.01) {
      sphere.s += (0 - sphere.s) * kFade;
    } else if (want) {
      if (want.id !== sphere.id) {
        sphere.id = want.id;
        sphere.r = want.radius;
        sphere.f = want.feather;
        sphere.s = 0;
      }
      sphere.s += (moment.sphScale - sphere.s) * kFollow;
      sphere.r += (want.radius - sphere.r) * kFollow;
      sphere.f += (want.feather - sphere.f) * kFollow;
    } else {
      sphere.s += (0 - sphere.s) * kFade;
    }
    // La forme qui s'éteint garde ses matériaux abonnés jusqu'à la fin de son fondu.
    cutaway.setTransit(sphere.s < 0.002 ? 0 : sphere.s, sphere.r, sphere.f, sphere.id);
    camera.updateMatrixWorld();
    // Point regardé par l'expérience (mise au point, ligne de visée en vue de contrôle).
    const lookPoint = tour.active ? tour.lookTarget : scenario.driving ? scenario.lookTarget : orbit.controls.target;
    // Vue de contrôle du back-office : rendu par sa caméra, avec sa propre découpe ; la
    // caméra de l'expérience est dessinée en filaire.
    const observing = !!editorTools?.observing;
    const viewCam = mmCapture.active ? mmCapture.camera : (editorTools?.viewCamera ?? camera);
    if (observing) {
      const ids = editorTools!.viewMode === 'fly' ? observerCut.fly : observerCut.orbit;
      const list = ids.map((id) => cc.presets.find((x) => x.id === id)).filter((x): x is CutPreset => !!x);
      const obsTarget = editorTools!.observerTarget();
      cutaway.setObserver(viewCam.position, obsTarget, list.find((x) => x.kind === 'cylinder') ?? null, list.find((x) => x.kind === 'sphere') ?? null);
      editorTools!.setExperienceLook(lookPoint);
    } else cutaway.setObserver(null, null, null, null);
    viewCam.updateMatrixWorld();
    // Carte IGN (géoréférencement) : tuiles choisies selon la caméra qui rend ; la caméra de
    // contrôle voit loin tant que la carte est affichée.
    if (geoMap?.origin) {
      if (observing && viewCam !== camera && viewCam instanceof PerspectiveCamera && viewCam.far < GEO_FAR) {
        geoFar ??= { cam: viewCam, far: viewCam.far };
        viewCam.far = GEO_FAR;
        viewCam.updateProjectionMatrix();
      }
      geoMap.update(viewCam);
    }
    // Au sol dès l'arrivée de la descente, aérien dès la sortie de la marche.
    setGroundView(walk.active);
    // Préchargement des nuages du sol (quelques images au chargement) puis vagues d'apparition.
    if (prewarmFrames > 0 && --prewarmFrames === 0 && !walk.active && scenario.part !== 'blend') preShowOff();
    reveal.update(delta);
    if (revealOffIn > 0 && --revealOffIn === 0 && !reveal.running && !preShow.size) reveal.off();
    if (maxDist.size) updateRanges(viewCam.position);
    if (!!editorTools?.nav.active !== navDrawing) {
      navDrawing = !navDrawing;
      applyObjectViews();
    }
    if (visitorMap?.group.parent) visitorMap.update(viewCam);
    tintDots.update(viewCam);
    // En transition, la destination est préchargée en haute définition.
    scan?.update(viewCam, tour.active && !observing ? tour.lookahead() : null);
    // Heure de la scène : celle de l'œuvre, de la zone du parcours ou du mode, en douceur.
    // Puis l'heure avance seule (si réglé), après un temps figé à l'arrivée.
    if (autoHour && performance.now() >= editHoldUntil) {
      const t = timeOf();
      const m = wantedMoment();
      if (m.key !== momentKey) {
        const ms = momentKey === null ? 0 : t.transitionMs;
        if (m.hour !== null) timeOfDay.setHour(m.hour, ms);
        timeOfDay.setCycle(m.cycle, ms);
        momentKey = m.key;
        holdUntil = performance.now() + ms + (t.flow ?? DEFAULT_TIME_FLOW).holdMs;
      } else {
        const flow = t.flow ?? DEFAULT_TIME_FLOW;
        if (flow.speed > 0 && performance.now() >= holdUntil && !timeOfDay.animating) timeOfDay.setHour(timeOfDay.hour + (flow.speed * delta) / 60);
      }
    }
    timeOfDay.update(delta);
    syncMistLight();
    const cyc = timeOfDay.cycle;
    cycleHelper.object.visible = helpersOn && !!cyc;
    if (cyc && cycleHelper.object.visible && !sameCycle(cyc, drawnCycle)) {
      cycleHelper.set(cyc);
      drawnCycle = structuredClone(cyc);
    }
    // Carte d'ombre recalculée seulement si le soleil, un volume ou un objet a changé
    // (espacée pendant un trajet de la visite, sur mobile).
    shadows.setMoving(tour.active || scenario.driving || walk.moving);
    shadows.beforeRender();
    // Caméra de la mini-carte (onglet Mini-carte) : sa vue, objets cochés seulement.
    if (mmCapture.active) mmCapture.render();
    // Vue de contrôle : rendu net (pas de flou de profondeur, inutile pour régler).
    else if (observing) renderer.render(scene, viewCam);
    // Mise au point automatique : sur le point regardé.
    else {
      // Parcours animé : flou de profondeur selon son réglage, qui s'éteint / revient en douceur.
      const wantDof = scenario.inMotion && !scenarioCfg.motion.dof ? 0 : 1;
      dofAmount += (wantDof - dofAmount) * (1 - Math.exp(-4 * delta));
      if (Math.abs(dofAmount - wantDof) < 0.002) dofAmount = wantDof;
      syncAtmoLight();
      const postCam = editorTools?.viewCamera ?? camera;
      post.render(scene, postCam, postCam.position.distanceTo(lookPoint), dofAmount);
    }
  }

  renderer.domElement.style.visibility = '';
  progress.hide();

  const debugHandle = { post, scene, camera, renderer, controls: orbit.controls, reference, cutaway, lighting, shadows, pointLights, timeOfDay, setLeakBackground, scenario, frame, scan, dof, tour, editor: editorTools, mapView, lineOfSight, splats, probes, zoneShade,
    // Essais (?debug) : parcours remplacé en mémoire, rien n'est enregistré.
    tourConfig: () => tourCfg,
    walk: { enter: () => enterWalk(), leave: () => leaveWalk(), active: () => walk.active, available: () => walkAvailable() },
    reveal,
    setTourDebug: (t: TourConfig) => {
      tourCfg = structuredClone(t);
      zoneShade.set(tourCfg.zone);
      tourUi?.refresh();
    },
    objectRoot: (id: string) => assets.find((a) => objOf(a).id === id)?.root ?? null };
  if (debug) Object.assign(window, { __viewer: debugHandle, __visitorMap: () => visitorMap });

  // Diagnostic des performances (`?perf`, en ligne aussi ; rien n'est enregistré).
  if (!opts.editor && new URLSearchParams(location.search).has('perf')) {
    let probesSaved: ProbesDef | null = null;
    let shadowsSaved: boolean | null = null;
    let dofSaved: boolean | null = null;
    perf = createPerfPanel(container, {
      renderer,
      scene,
      objects: model.objects.map((o) => ({ id: o.id, name: o.name ?? o.id, root: () => objectRoots.get(o.id) ?? null })),
      post,
      sky: { mesh: proceduralSky.mesh },
      splats: splatObjects.length ? splats : undefined,
      probes: {
        off(on) {
          if (on) {
            probesSaved = structuredClone(probes.def) as ProbesDef;
            probes.set({ ...probesSaved, enabled: false });
          } else if (probesSaved) {
            probes.set(probesSaved);
            probesSaved = null;
          }
        },
      },
      shadows: {
        off(on) {
          if (on) {
            shadowsSaved = shadows.sun.shadows;
            shadows.setSun({ ...shadows.sun, shadows: false });
          } else if (shadowsSaved !== null) {
            shadows.setSun({ ...shadows.sun, shadows: shadowsSaved });
            shadowsSaved = null;
          }
        },
      },
      dof: {
        off(on) {
          if (on) {
            dofSaved = dof.enabled;
            dof.set({ enabled: false });
          } else if (dofSaved !== null) {
            dof.set({ enabled: dofSaved });
            dofSaved = null;
          }
        },
      },
      setPixelRatio(r) {
        renderer.setPixelRatio(r);
        resize();
      },
    });
  }

  return {
    reference,
    setFocusOffset([x, y, z]) {
      const d = new Vector3(x, y, z).sub(focusOffset);
      if (d.lengthSq() === 0) return;
      focusOffset.set(x, y, z);
      // On translate cible et caméra ensemble : le cadrage suit, sans saut de distance.
      reference.focus.add(d);
      if (!tour.active) {
        orbit.controls.target.add(d);
        camera.position.add(d);
      }
      scenarioHelpers();
    },
    setCutaway(next) {
      cutaway.set(next);
    },
    setMist(patch) {
      mist.set(patch);
      background.copy(mist.color);
    },
    setLens(fov) {
      // Caméras en perspective seulement (la carte, orthographique, n'a pas de focale).
      const next = MathUtils.clamp(Number(fov) || baseFov, 5, 120);
      if (next === baseFov) return;
      baseFov = next;
      resize();
    },
    setDof(patch) {
      dof.set(patch);
    },
    setPost(patch) {
      post.set(patch);
    },
    setRenderMode(mode) {
      applyRenderMode(mode);
    },
    setNavigation(def) {
      navMesh = buildNavMesh(def);
      if (walk.active && !navMesh.triangles) leaveWalk();
    },
    setVectors(def) {
      if (JSON.stringify(def) === JSON.stringify(vectorsDef)) return;
      vectorsDef = structuredClone(def);
      disposeVectors(vectorsGroup);
      vectorsGroup = null;
      showVectors(vectorsView);
    },
    walk: {
      get available() {
        return walkAvailable();
      },
      get active() {
        return walk.active;
      },
      enter: enterWalk,
      leave: leaveWalk,
    },
    get renderMode() {
      return renderMode;
    },
    setPostCompare(patch) {
      post.setCompare(patch);
    },
    get postStats() {
      return post.stats();
    },
    setClay(patch) {
      clayGrade.set(patch);
    },
    setScanGrade(patch) {
      scanGrade.set(patch);
    },
    minimapCapture: {
      defaultCamera() {
        const b = reference.box;
        const c = b.getCenter(new Vector3());
        const sz = b.getSize(new Vector3());
        return { target: [c.x, b.min.y, c.z], azimuth: 0, elevation: 90, width: Math.round(Math.max(sz.x, sz.z) * 1.1) };
      },
      start(c, objects, onChange) {
        // L'orbite de l'expérience ne répond plus : les gestes pilotent la caméra de capture.
        mmOrbitWas ??= orbit.controls.enabled;
        orbit.controls.enabled = false;
        mmCapture.start(c, objects, onChange);
      },
      set: (c, objects) => mmCapture.set(c, objects),
      stop() {
        mmCapture.stop();
        if (mmOrbitWas !== null) orbit.controls.enabled = mmOrbitWas;
        mmOrbitWas = null;
      },
      capture: (px) => mmCapture.capture(px),
    },
    setDesign(next) {
      const d = normalizeDesign(next);
      if (JSON.stringify(d) === JSON.stringify(designCfg)) return;
      const prevMap = designCfg.minimap;
      designCfg = d;
      designStyle.textContent = designCss(designCfg, withBase('/'));
      if (d.minimap.invert !== minimapInvert || d.minimap.image !== prevMap.image || JSON.stringify(d.minimap.matrix) !== JSON.stringify(prevMap.matrix)) {
        minimapInvert = d.minimap.invert;
        redrawMinimap();
      }
      tourUi?.applyDesign();
      tourUi?.minimapChanged();
      tagUi(container, designCfg);
    },
    setStart(next) {
      startCfg = structuredClone(next);
      start?.update(startCfg);
      previewSplash?.update(startCfg);
      if (previewSplash) tagUi(container, designCfg);
    },
    previewStart,
    ui: {
      show(screen, work = 0) {
        if (screen === 'start') {
          tourUi?.showScreen('exterior');
          if (!previewSplash) previewStart();
          return;
        }
        if (previewSplash) {
          previewSplash.dispose();
          previewSplash = null;
          gated = false;
        }
        tourUi?.showScreen(screen, work);
      },
      get workIndex() {
        return tour.active ? tour.status().index : -1;
      },
      setTimelineEdit(cb) {
        tourUi?.setTimelineEdit(cb);
      },
      get screen(): ScreenId {
        return previewSplash ? 'start' : (tourUi?.currentScreen() ?? 'exterior');
      },
    },
    setScenario(next) {
      if (JSON.stringify(next) === JSON.stringify(scenarioCfg)) return;
      const views = (c: ScenarioConfig) => JSON.stringify([c.walk?.groundShow, c.walk?.aerialHide]);
      const before = views(scenarioCfg);
      scenarioCfg = structuredClone(next);
      if (views(scenarioCfg) !== before) applyObjectViews();
      if (scenario.part === 'orbit') orbit.set(scenarioCfg.orbit);
      scenarioHelpers();
    },
    view: {
      pose() {
        // Caméra de la vue : celle de l'expérience, ou la caméra de contrôle.
        const observing = !!editorTools?.observing;
        const p = observing ? editorTools!.viewCamera.position : camera.position;
        let t: Vector3;
        if (observing) t = editorTools!.observerTarget();
        else if (tour.active) t = tour.lookTarget;
        else if (scenario.driving) t = scenario.lookTarget;
        else t = orbit.controls.target;
        const r = (v: Vector3) => v.toArray().map((x) => Math.round(x * 100) / 100) as Vec3;
        return { position: r(p), target: r(t) };
      },
      setPose(position, target) {
        const t = new Vector3(...target);
        // Vue de contrôle : c'est elle qui va au point (l'expérience continue).
        if (editorTools?.observing) return editorTools.placeObserver(new Vector3(...position), t);
        tour.cancel();
        camera.position.set(...position);
        camera.lookAt(t);
        scenario.placeAt(t);
      },
      orbitStart() {
        const d = (editorTools?.viewCamera ?? camera).position.clone().sub(reference.focus);
        const distance = d.length() || 1;
        const r1 = (x: number) => Math.round(x * 10) / 10;
        return {
          distance: r1(distance),
          azimuthDeg: r1(MathUtils.radToDeg(Math.atan2(d.x, d.z))),
          elevationDeg: r1(MathUtils.radToDeg(Math.asin(MathUtils.clamp(d.y / distance, -1, 1)))),
        };
      },
    },
    scenario: {
      replay: () => {
        tour.cancel();
        scenario.replay();
      },
      playLoop: (from) => scenario.playLoop(from),
      playMotion: (from) => scenario.playMotion(from),
      setZone: (id) => {
        if (id === scenario.zone) return;
        // Une autre zone se joue depuis son début (le parcours en cours est quitté).
        const wasIn = scenario.inMotion;
        scenario.setZone(id);
        if (wasIn) scenario.playMotion(0);
        scenarioHelpers();
      },
      seek: (f) => {
        if (!scenario.inMotion) scenario.enterMotion();
        scenario.seekMotion(f * scenario.motionTimeline().total);
      },
      get shot() {
        return scenario.shot;
      },
      playPassage: (id) => scenario.playPassage(id),
      playTransition: (id) => scenario.playTransition(id),
      goHome: () => {
        tour.cancel();
        scenario.goHome();
      },
      get state() {
        return scenario.state;
      },
      get part() {
        return scenario.part;
      },
    },
    // Réglages identiques (le back-office renvoie tout à chaque interaction) : rien à
    // faire. Sinon l'interface serait reconstruite et l'encart ou la carte ouverts fermés.
    setTour(next) {
      if (JSON.stringify(next) === JSON.stringify(tourCfg)) return;
      tourCfg = structuredClone(next);
      zoneShade.set(tourCfg.zone);
      tourUi?.refresh();
    },
    setUi(next) {
      if (JSON.stringify(next) === JSON.stringify(uiCfg)) return;
      uiCfg = structuredClone(next);
      mapView.refresh();
      tourUi?.refresh();
    },
    tour,
    map: {
      open: (view = 0) => tourUi?.openMap(view),
      close: () => tourUi?.closeMap(),
      frameFromCamera: () => mapView.frameFromCamera(camera),
      capture: () => mapView.capture(),
      snapshot: (w, h) => mapView.snapshot(w, h),
      get focus() {
        return mapView.focus;
      },
      get view() {
        return mapView.active ? mapView.view : -1;
      },
      edit3d: (id, mode, onChange) => mapHud3d.edit(id, mode, onChange),
      anchor3d: (id) => mapHud3d.anchor(id),
    },
    setObserverCut(cut) {
      observerCut = { orbit: [...cut.orbit], fly: [...cut.fly] };
    },
    splats: {
      setLod(def) {
        splats.setLod(def);
      },
      tier: () => (splatObjects.length ? splats.tier() : null),
      forceTier(id) {
        splats.forceTier(id);
      },
      stats: () => (splatObjects.length ? splats.stats() : null),
      mobile: isMobile(),
      frame: () => ({ ms: frameMs, width: renderer.domElement.width, height: renderer.domElement.height, pixelRatio: renderer.getPixelRatio() }),
      frameTimes: () => frameTimes.slice(),
    },
    tiles: {
      setDebug(on) {
        scan?.setDebug(on);
        post.setBypass(on && !!scan);
      },
      setLimits: (patch) => scan?.setLimits(patch),
      stats: () => scan?.stats() ?? null,
    },
    geo: {
      setMap: setGeoMap,
      placeScene,
      setVisitor: setVisitorMap,
      showTintPoints: (on, cb) => tintDots.show(on, cb),
      get trunk() {
        return geoTrunk;
      },
      get map() {
        return geoMap?.origin ? geoMap : null;
      },
    },
    objects: {
      root: (id) => objectRoots.get(id) ?? null,
      setVisible(id, visible) {
        baseVisible.set(id, visible);
        applyObjectView(id);
        shadows.invalidate();
      },
      setMaxDistance(id, d) {
        if (d) maxDist.set(id, d);
        else maxDist.delete(id);
        if (!d && outOfRange.delete(id)) {
          applyObjectView(id);
          shadows.invalidate();
        }
      },
      setLodDetail(id, v) {
        splats.setLodDetail(id, v ?? 1);
      },
      setEditorShow(id, on, by = 'select') {
        // Plusieurs demandeurs (objet choisi, géoréférencement) : affiché tant que l'un le veut.
        const set = editorShow.get(id) ?? new Set<string>();
        const before = set.size > 0;
        if (on) set.add(by);
        else set.delete(by);
        if (set.size) editorShow.set(id, set);
        else editorShow.delete(id);
        if (before === set.size > 0) return;
        applyObjectView(id);
        shadows.invalidate();
      },
      distance(id) {
        const b = rangeBoxOf(id);
        return b ? b.distanceToPoint((editorTools?.viewCamera ?? camera).position) : null;
      },
      outOfRange: (id) => outOfRange.has(id),
      setTransform(id, t) {
        const r = objectRoots.get(id);
        // Ensemble tuilé : placé par sa propre matrice (pas de déplacement depuis l'outliner).
        if (r && !(tiled && id === tiled.id)) applyTransform(r, t);
        shadows.invalidate();
      },
      setMap(id, flags) {
        const r = objectRoots.get(id);
        if (!r) return;
        // Mini-carte : redessinée avec ses nouveaux objets.
        if (minimapFlags.get(id) !== !!flags?.minimap) {
          minimapFlags.set(id, !!flags?.minimap);
          redrawMinimap();
        }
        // Calques de la carte (plan, vues) : pris en compte dès le prochain rendu de la carte.
        r.traverse((x) => {
          if (flags?.plan) x.layers.enable(LAYER_PLAN);
          else x.layers.disable(LAYER_PLAN);
          if (flags?.views) x.layers.enable(LAYER_WALLS);
          else x.layers.disable(LAYER_WALLS);
        });
        mapViewsFlag.set(id, !!flags?.views);
      },
      setColor(id, color) {
        objectGrade.set(id, color);
      },
    },
    lighting: {
      get environment() {
        return lighting.settings;
      },
      setEnvironment: (patch) => lighting.set(patch),
      get sun() {
        return shadows.sun;
      },
      setSun: (patch) => shadows.setSun(patch),
      sunFromHandle: () => shadows.sunFromHandle(),
      sunHandle: shadows.sunHandle,
      get volumes() {
        return shadows.volumes;
      },
      setVolumes: (list) => shadows.setVolumes(list),
      volumeObject: (id) => shadows.volumeObject(id),
      setObjectShadow: (id, flags) => shadows.setObjectShadow(id, flags),
      objectShadow: (id) => shadows.objectShadow(id),
      showHelpers: (on) => {
        helpersOn = on;
        shadows.showHelpers(on);
        probes.showHelpers(on);
        pointLights.showHelpers(on);
      },
      focusHelper: (sel) => {
        shadows.focusVolume(sel?.startsWith('vol:') ? sel.slice(4) : null);
        probes.focusShape(sel?.startsWith('ps:') ? sel.slice(3) : null);
        pointLights.focus(sel?.startsWith('pl:') ? sel.slice(3) : null);
      },
      get pointLights() {
        return pointLights.list;
      },
      maxPointLights: pointLights.max,
      setPointLights: (list) => pointLights.set(list),
      pointLightObject: (id) => pointLights.object(id),
      probes: {
        get def() {
          return probes.def;
        },
        set: (def) => {
          probes.set(def);
          syncProbeFree();
        },
        shapeObject: (id) => probes.shapeObject(id),
        layout() {
          const L = probes.layout();
          return L && { count: L.count, total: L.total, resolution: L.res.toArray() as [number, number, number], tooBig: !!L.tooBig, key: L.key };
        },
        async capture(id, hour, onProgress) {
          // Heure du moment, figée pendant la capture ; ciel et lumière laissés se poser.
          editHoldUntil = Infinity;
          try {
            timeOfDay.setHour(hour, 0);
            for (let i = 0; i < 45; i++) await new Promise((r) => requestAnimationFrame(r));
            const elevation = shadows.sun.elevation;
            const rising = sunSlope(timeOfDay.cycle, timeOfDay.hour) >= 0;
            // Objets ignorés à la capture (la ville, vue seulement par les ouvertures) : plus rapide.
            const ignore = probes.def.ignore ?? [];
            const hide = assets.filter((a) => ignore.includes(objOf(a).id)).map((a) => a.root);
            const r = await probes.capture({ moment: { id }, hour: timeOfDay.hour, onProgress, hide });
            return r && { ...r, elevation, rising };
          } finally {
            editHoldUntil = performance.now() + 5000;
          }
        },
        get captured() {
          return probes.captured;
        },
        file: (id) => probes.save(id),
        moment: (id) => probes.momentInfo(id),
        stale: () => probes.stale(),
        showProbes: (on) => probes.showProbes(on),
        preview: (on) => {
          probePreview?.();
          probePreview = on ? probes.preview() : null;
        },
      },
      stats: () => shadows.stats(),
    },
    time: {
      get hour() {
        return timeOfDay.hour;
      },
      setHour(h, ms = 0) {
        timeOfDay.setHour(h, ms);
      },
      get auto() {
        return autoHour;
      },
      setAuto(on) {
        autoHour = on;
        // Reprise : le moment voulu par l'expérience est réappliqué en douceur.
        if (on) momentKey = '';
      },
      hold(ms = 5000) {
        const until = performance.now() + ms;
        // Reprise : le temps figé à l'arrivée ne se rejoue pas, l'heure repart d'ici.
        editHoldUntil = Math.max(editHoldUntil, until);
        holdUntil = Math.min(holdUntil, until);
      },
      get holdLeft() {
        return Math.max(0, editHoldUntil - performance.now());
      },
      get neutral() {
        return lighting.uniforms.uNeutral.value === 1;
      },
      setNeutral(on) {
        lighting.uniforms.uNeutral.value = on ? 1 : 0;
      },
      get timelines() {
        return timeOfDay.timelines;
      },
      setTimelines(list) {
        timeOfDay.setTimelines(list);
      },
      get config() {
        return timeOf();
      },
      setConfig(def) {
        timeCfg = { ...def };
        timeOfDay.setEnabled(def.enabled !== false);
        if (autoHour) momentKey = '';
      },
      get cycle() {
        return timeOfDay.cycle;
      },
      setCycle: (c, ms = 0) => timeOfDay.setCycle(c, ms),
      cycleObject: cycleHelper.object,
      cycleFromObject: () => cycleHelper.rotation(),
      capture: (target) => timeOfDay.capture(target),
      driverOf: (target) => timeOfDay.driverOf(target)?.id ?? null,
      invalidate: (target) => timeOfDay.invalidate(target),
      onChange: (l) => timeOfDay.onChange(l),
    },
    materials: { setLook: (key, look) => materialLook.set(key, look) },
    editor: editorTools,
    debug: debug ? debugHandle : undefined,
    dispose() {
      lighting.dispose();
      geoMap?.dispose();
      visitorMap?.dispose();
      blendField?.dispose();
      attribution.remove();
      shadows.dispose();
      pointLights.dispose();
      const w = window as unknown as { __viewer?: unknown };
      if (w.__viewer === debugHandle) delete w.__viewer;
      editorTools?.dispose();
      tour.dispose();
      tourUi?.dispose();
      renderer.setAnimationLoop(null);
      perf?.dispose();
      ro.disconnect();
      timer.dispose();
      window.removeEventListener('pagehide', onLeave);
      window.removeEventListener('pageshow', onReturn);
      stopContextWatch();
      scenario.dispose();
      orbit.dispose();
      scan?.dispose();
      cycleHelper.dispose();
      walk.dispose();
      post.dispose();
      dof.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
}
