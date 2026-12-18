import type { MaterialDef, SceneObject } from './scene-model';
import type { Map3dItem } from './map3d';
import type { BarLayout, DesignConfig } from './design';

/**
 * PROJETS : chaque dossier `projects/<slug>/` contient un projet (un bâtiment, un
 * site), décrit par deux fichiers, par propriétaire :
 * - scene.json   : la STRUCTURE (objets 3D, matériaux, rendu, objectif de la caméra),
 *   gérée par le développeur en local ;
 * - content.json : le CONTENU (scénario, visite, œuvres, carte, interface, découpe, brume,
 *   couleurs, flou), modifié par le client dans le back-office en ligne.
 * Chacun n'écrit que son fichier : pas de conflit, rien de perdu à la mise à jour.
 * Les deux sont fusionnés ici ; le reste du code voit une seule configuration.
 * Les fichiers 3D et images du projet sont dans `public/projects/<slug>/`.
 */
// Forme de référence des fichiers (types) : celle du projet Panthéon.
type SceneJson = typeof import('../../../projects/pantheon/scene.json');
type ContentJson = typeof import('../../../projects/pantheon/content.json');

/** Configuration fusionnée (structure + contenu, sans le numéro de version du contenu). */
type Raw = SceneJson & Omit<ContentJson, 'version'>;
/** Fichier à télécharger (chargeur GLB). */
export interface AssetItem {
  id: string;
  url: string;
  optional?: boolean;
}

/** Point en mètres, repère monde de la scène. */
export type Vec3 = [number, number, number];

/** Boîte orientée : centre, dimensions (m) et rotation autour de la verticale (degrés). */
export interface TourBounds {
  center: Vec3;
  size: Vec3;
  rotationY: number;
}

/** Point d'intérêt posé sur l'œuvre (raycast sur le scan), avec un court texte. */
/**
 * Forme d'éclairage d'un point « zone » : boîte, sphère ou cylindre (comme les formes des
 * sondes de lumière). Ce qui est dedans garde sa couleur, le reste s'assombrit.
 */
export interface TourZoneShape {
  id: string;
  shape: 'box' | 'sphere' | 'cylinder';
  position: Vec3;
  /** Degrés, ordre XYZ. */
  rotation: Vec3;
  /** Dimensions (boîte), diamètres (sphère), diamètres et hauteur (cylindre), en m. */
  scale: Vec3;
}

/**
 * Tracé d'éclairage d'un point « zone », dessiné sur la surface. Fermé : sa surface est
 * éclairée (sans ses trous), plus la marge générale ; ouvert : une bande autour de la ligne.
 * L'éclairage monte à la verticale sur `height` m au-dessus du tracé.
 */
export interface TourZoneTrace {
  id: string;
  points: Vec3[];
  closed: boolean;
  holes?: Vec3[][];
  /** Hauteur éclairée au-dessus du point le plus haut du tracé (m). */
  height: number;
}

/**
 * Apparence d'un point (œuvre, point d'intérêt). Couleur : id d'une couleur du design
 * (Interface › Styles) ; changer cette couleur change tous les points qui l'utilisent.
 * Icône (SVG) : le point devient un rond plus grand portant l'icône. Absent : rond simple,
 * couleurs du composant « Point ».
 */
export interface PointMarker {
  color?: string;
  icon?: string;
}

/**
 * Point d'intérêt. « Texte » (défaut) : un texte accroché au point. « Zone » : une partie de
 * la scène éclairée (formes, tracés), une miniature sur le point actif, une bulle (2e clic)
 * et un volet (vidéo, texte).
 */
export interface TourHotspot {
  id: string;
  position: Vec3;
  text: string;
  kind?: 'text' | 'zone';
  /** Durée d'affichage de ce point (ms). Absente : durée générale du parcours. */
  durationMs?: number;
  /** Couleur et icône du point. */
  marker?: PointMarker;
  /** Point « zone » : miniature sur le point actif, image de la bulle par défaut. */
  thumbnail?: string;
  shapes?: TourZoneShape[];
  traces?: TourZoneTrace[];
  /** Bulle (2e clic sur la miniature) et volet. */
  card?: TourHotspotCard;
}

export interface TourHotspotCard {
  /** Titre de la bulle et du volet. */
  title: string;
  /** Ligne sous le titre, dans la bulle. */
  subtitle?: string;
  /** Image de la bulle (absente : la miniature). */
  image?: string;
  /** Diaporama de la bulle (2 images au moins) : remplace l'image. */
  images?: string[];
  /** Durée de chaque image du diaporama (ms). Absente : 2 s. */
  slideMs?: number;
  /** Texte du bouton qui ouvre le volet. Absent : « Découvrir l'intérieur ». */
  button?: string;
  /** Vidéo du volet : lien YouTube, Vimeo ou fichier vidéo. */
  video?: string;
  /** Paragraphe du volet (HTML, texte riche). */
  html?: string;
}

/** Réglages généraux des points « zone » (onglet Visite guidée). */
export interface TourZoneConfig {
  /** Assombrissement hors des zones (0–1). */
  dim: number;
  /** Marge éclairée autour des tracés (m). */
  margin: number;
  /** Largeur du dégradé entre zone éclairée et assombrie (m). */
  fade: number;
}

/** Bloc du contenu « En savoir plus » : texte riche (HTML) ou image. */
export type ContentBlock = { type: 'text'; html: string } | { type: 'image'; src: string; alt: string };

/** Œuvre de la visite guidée. */
export interface TourWork {
  /** Identifiant stable, généré à la création, jamais modifié. */
  id: string;
  /**
   * Identifiant de l'œuvre dans la source externe (CSV, tableur, API) : la synchronisation
   * retrouve l'œuvre par lui. Attribué une fois, jamais modifié.
   */
  externalId?: string;
  title: string;
  /** Auteur (sous le titre). */
  author: string;
  /** Vignette (bandeau, collection) : chemin depuis la racine du site, ou vide. */
  thumbnail: string;
  /** Dérivé du titre, unique : hash d'URL (#slug). */
  slug: string;
  /** Point regardé par la caméra. */
  focus: Vec3;
  /** Couleur et icône du point de l'œuvre (vue extérieure, carte, mini-carte). */
  marker?: PointMarker;
  /**
   * Objets de la scène qui peuvent masquer le point de l'œuvre (parcours animé, ligne de vue).
   * Absent : tous ; liste vide : aucun (le point reste toujours affiché).
   */
  occluders?: string[];
  /** Parcours de la caméra sur l'œuvre, joué en boucle (1→2→…→n→1). */
  cameraPoints: Vec3[];
  /**
   * Zone permise à la caméra quand l'utilisateur prend la main sur l'œuvre
   * (orbite autour du focus) : évite de traverser les murs. Absente : pas de limite.
   */
  bounds?: TourBounds;
  /**
   * Orbite libre : continuer de dézoomer contre la limite de la boîte ramène à la vue
   * extérieure (un anneau autour du bouton montre l'avancement).
   */
  zoomOutExit?: boolean;
  /** Points d'intérêt, parcourus dans l'ordre (cycle automatique ou clic). */
  hotspots: TourHotspot[];
  /** Contenu descriptif (« En savoir plus »). */
  content: { blocks: ContentBlock[] };
}

export interface TourConfig {
  durations: {
    /** Vue orbitale → premier point de la première œuvre. */
    enterMs: number;
    /** D'une œuvre à l'autre (via le point central). */
    betweenMs: number;
    /** Retour à la vue orbitale. */
    exitMs: number;
  };
  /** Vitesse de la caméra sur la boucle d'une œuvre (m/s). */
  loopSpeed: number;
  /** Fraction du trajet d'entrée (0–1) à partir de laquelle la découpe s'éteint. */
  cutFadeStart: number;
  /** Durée d'affichage d'un point d'intérêt avant le suivant (ms). */
  hotspotIntervalMs: number;
  /** Vue extérieure : distance (m) sous laquelle les points d'intérêt des œuvres s'affichent ; 0 ou absent : jamais. */
  extSpotDistance?: number;
  /**
   * Points d'œuvre visibles à travers les murs : aucun test de visibilité (rien à calculer,
   * aucune saccade). Absent ou faux : cachés derrière les objets (réglage « Masqué par »).
   */
  pointsThroughWalls?: boolean;
  /** Points d'intérêt « zone » : assombrissement, marge, dégradé. Absent : valeurs par défaut. */
  zone?: TourZoneConfig;
  /** Reprise du parcours après une prise en main de la caméra (orbite sur l'œuvre). */
  resumeDelayMs: number;
  /** Reprise après le bouton cube (orbite libre) sans interaction : plus long qu'après un glisser. */
  cubeResumeMs: number;
  /** Entre deux œuvres : passer par le point central (sinon trajet direct, avec la sphère de découpe). */
  viaHub?: boolean;
  /** Point de passage central entre deux œuvres (option `viaHub`). */
  hub: { position: Vec3 };
  works: TourWork[];
}

/** Interface publique : « À propos », mini-carte. */
/**
 * Vue de la carte (caméra orthogonale) : un point et un regard. Le plan de coupe passe
 * par le point, perpendiculaire au regard ; tout ce qui est devant est coupé. La
 * carte passe d'une vue à l'autre par une transition animée.
 */
export interface MapView {
  name: string;
  /** plan : regard vers le bas ; wall : vue de face (horizontale) ; ceiling : plafonds, regard vers le haut. */
  kind: 'plan' | 'wall' | 'ceiling';
  /** Point de la vue : le plan de coupe y passe (plan / plafonds : sa hauteur = hauteur de coupe). */
  center: Vec3;
  /** Direction du regard (degrés autour de la verticale, comme la caméra : 0 = vers -z). Murs seulement. */
  yaw: number;
  /** Cadre (m) avant zoom. Murs seulement (plan et plafonds : emprise du Panthéon). */
  width: number;
  height: number;
  /**
   * Orientation libre (réglages : Expérience › Mode carte) : la caméra tourne autour du
   * point de la vue (rotation automatique, inclinaison). Absent : figée (plan, murs, plafonds
   * comme avant). Jamais pour les plafonds.
   */
  free?: boolean;
  /** Orientation prise sur la carte (degrés) : remplace celle du type de vue. Le plan de coupe reste celui du type. */
  orient?: { az: number; el: number };
  /** Zoom de départ (absent : 1, la vue entière). */
  zoom?: number;
  /** Rotation automatique coupée pour cette vue (orientation libre). */
  spin?: false;
  /** Points des œuvres masqués dans cette vue. */
  dots?: false;
  /** Ancienne coupe (plan passant par le point de la vue) ; faux : aucune. Remplacée par `cuts`. */
  cut?: false;
  /**
   * Découpes de Rendu (formes « cylindre ») appliquées dans cette vue, visées sur le point de
   * focus comme en vue extérieure : tout ce qui est entre la caméra et le point est retiré.
   */
  cuts?: string[];
  /** Carte IGN affichée dans cette vue (absent : non). */
  ign?: true;
  /** Objets affichés (true) ou masqués (false) dans cette vue ; absent : réglage « Carte » de l'objet. */
  objects?: Record<string, boolean>;
  /**
   * Couches stratigraphiques sous le tracé de découpe (carte IGN masquée) : le maillage du
   * raccord est coupé net au tracé, et ses bords descendent en couches (Interface › Carte).
   */
  strata?: true;
  /** Calques vectoriels affichés dans cette vue (identifiants ; absent : aucun). */
  layers?: string[];
  /** Légende : nom de chaque calque affiché, dans sa couleur, en bas à droite de la carte. */
  legend?: true;
  /**
   * Image de la vignette (prise avec « Prendre la vue de la carte ») ; absente : vignette
   * rendue en direct (la scène est rendue une fois de plus par vue).
   */
  thumb?: string;
  /** Masqués dans cette vue (absent : selon les réglages de la carte). */
  hud?: false;
  compass?: false;
  coords?: false;
  /**
   * Disposition propre à cette vue (zones du haut et du bas de la carte, écran large et
   * mobile) ; absente : celle de la carte (Interface › Carte), où ses masqués ci-dessus sont
   * des éléments masqués.
   */
  /** Objets 3D de la vue (outliner du back-office) ; absent : ceux d'origine (voir map3d.ts). */
  objects3d?: Map3dItem[];
  layout?: BarLayout;
}

/** Couches stratigraphiques de la carte : profondeur et couleurs le long de la profondeur. */
export interface StrataDef {
  /**
   * Socle (m) sous le point le plus bas du tracé : le bloc va du point le plus haut du sol à
   * celui le plus bas, plus ce socle.
   */
  depth: number;
  /** Couleurs selon l'altitude : 0 au point le plus haut, 1 au bas du socle, #rrggbb. */
  stops: { at: number; color: string }[];
  /** Couches nettes (sinon dégradé entre les couleurs). */
  hard?: boolean;
}

export const DEFAULT_STRATA: StrataDef = {
  depth: 1,
  stops: [
    { at: 0, color: '#4a3a2a' },
    { at: 0.12, color: '#6b4f33' },
    { at: 0.35, color: '#9a7449' },
    { at: 0.65, color: '#b39b78' },
    { at: 1, color: '#77736c' },
  ],
};

/** Mode carte (Expérience) : caméra orthogonale des vues à orientation libre. */
export interface MapMode {
  /** Rotation automatique autour du point de la vue après une inactivité. */
  autoRotate: { enabled: boolean; afterMs: number; /** degrés par seconde */ speed: number };
  /** Zoom (1 : la vue entière) : minimum et maximum. */
  zoomMin: number;
  zoomMax: number;
  /** Inclinaison la plus basse (degrés au-dessus de l'horizon) : jamais sous le sol. */
  minElevationDeg: number;
  /** Clic sur la carte : la vue glisse pour centrer l'endroit cliqué. */
  clickMove: boolean;
}

export const DEFAULT_MAP_MODE: MapMode = { autoRotate: { enabled: true, afterMs: 6000, speed: 4 }, zoomMin: 1, zoomMax: 14, minElevationDeg: 25, clickMove: true };

export interface MapConfig {
  title: string;
  subtitle: string;
  hint: string;
  /** Fond de la carte (#rrggbb), par défaut la couleur du sol. */
  background: string;
  /** Rotation du plan (degrés) : écran large / écran étroit. */
  planRotationDesktop: number;
  planRotationMobile: number;
  /** Vues dans l'ordre des vignettes : plan, vues de face, plafonds. */
  views: MapView[];
  /** Couches stratigraphiques (vues qui les affichent). Absent : réglages par défaut. */
  strata?: StrataDef;
  /**
   * Données du lieu en direct (Open-Meteo) dans la carte ; absent : masquées. Chaque bloc
   * s'affiche sauf s'il vaut faux.
   */
  hud?: MapHud;
  /** Boussole (géoréférencement requis) ; faux : masquée. */
  compass?: false;
  /** Coordonnées GPS du point de focus (géoréférencement requis) ; faux : masquées. */
  coords?: false;
}

export interface MapHud {
  /** Température, ciel, humidité, heure locale. */
  weather?: false;
  /** Courbe des températures du jour. */
  chart?: false;
  /** Rose du vent (direction, vitesse). */
  wind?: false;
  /** Lever et coucher du soleil, position du soleil. */
  sun?: false;
  /** Qualité de l'air (indice européen, particules, ozone). */
  air?: false;
  /** Nom du lieu affiché ; absent : la commune (geo.api.gouv.fr). */
  place?: string;
}

export interface UiConfig {
  /** Crédits (HTML, texte riche). */
  aboutHtml: string;
  minimap: {
    /** Rotation du plan (degrés, multiple de 90) : écran large / écran étroit. */
    rotationDesktop: number;
    rotationMobile: number;
  };
  map: MapConfig;
}

/** Point d'un trajet de caméra (intro, boucle d'attente) : position, point regardé. */
export interface ScenarioPoint {
  position: Vec3;
  target: Vec3;
  /** Durée pour rejoindre ce point depuis le précédent (ms). Boucle : celle du 1er point ferme la boucle. */
  durationMs: number;
}

/** Point d'un plan animé : position de la caméra et point regardé. */
export interface ShotPoint {
  position: Vec3;
  target: Vec3;
}

/**
 * Plan animé : chemin de caméra parcouru du premier au dernier point en `durationMs`,
 * selon une courbe de vitesse (cubic-bezier [x1, y1, x2, y2], comme en CSS).
 */
export interface Shot {
  id: string;
  name: string;
  points: ShotPoint[];
  durationMs: number;
  ease: [number, number, number, number];
  /** Arrivée sur ce plan depuis le précédent : coupe franche, ou raccord doux (durée des raccords). */
  enter: 'cut' | 'blend';
  /** Chemin fermé : revient au premier point sans à-coup (boucle d'un seul plan). */
  closed: boolean;
  /** Découpe propre à ce plan (`ownCut`), sinon celle de son mode (boucle, parcours). */
  cut: string[];
  ownCut: boolean;
}

/**
 * Zone de visite : une partie du parcours animé (un espace, un étage, un thème), avec ses
 * plans et ses pastilles. Le visiteur choisit la zone dans le menu « Parcours de visite » ;
 * la collection se filtre par zone (œuvres qui ont une pastille dans la zone).
 */
export interface MotionZone {
  id: string;
  name: string;
  /** Image de la carte du menu (chemin depuis la racine du site), ou vide. */
  image: string;
  shots: Shot[];
  /** Pastilles de la timeline : œuvre, et place sur le parcours de la zone (0–1 de sa durée). */
  markers: MotionMarker[];
}

/** Parcours animé (mode) : une ou plusieurs zones, chacune une suite de plans, rejouée ou non. */
export interface MotionMode {
  enabled: boolean;
  /** Zones du parcours (au moins une quand le parcours existe). */
  zones: MotionZone[];
  /** Rejoue la suite à la fin ; sinon retour à la vue extérieure. */
  repeat: boolean;
  /** Découpe du parcours : celle de chaque plan qui n'a pas la sienne. */
  cut: string[];
  /** Un geste du visiteur permet de regarder autour (le parcours s'arrête puis reprend). */
  interruptible: boolean;
  /** Transitions vers le parcours et depuis lui (vue extérieure) : durée. Découpes et regard : `ScenarioConfig.transitions`. */
  transition: { durationMs: number };
  /** Regard libre (geste) : reprise automatique du parcours après ce délai sans geste (ms). */
  resumeMs: number;
  /** Timeline du parcours (barre au-dessus des boutons), avec ses pastilles. */
  timeline: boolean;
  /** Titre et auteur d'une œuvre affichés autour de sa pastille : ce temps avant et après (ms ; 0 : jamais). */
  captionMs: number;
  /** Flou de profondeur pendant le parcours (sinon image nette). */
  dof: boolean;
}

export interface MotionMarker {
  id: string;
  /** Œuvre (index dans la visite) : son nom s'affiche avec la pastille. */
  work: number;
  /** Place sur le parcours, de 0 (début) à 1 (fin). */
  t: number;
}

/**
 * Scénario de l'expérience :
 *
 *   ACCUEIL (une fois)  écran de démarrage → intro → boucle d'attente → premier mode
 *   MODES               où se trouve le visiteur : vue extérieure (orbite), visite guidée
 *                       (visite à pied plus tard) ; il en change avec les boutons
 *   PASSAGES            comment la caméra va d'un mode à l'autre : direct (mouvement
 *                       standard) ou trajet point par point
 *
 * Chaque élément porte sa découpe (formes de la bibliothèque, onglet Rendu).
 */
export type ModeId = 'orbit' | 'tour' | 'motion';

/**
 * Déplacement au sol (zones de marche de scene.json) : hauteur des yeux, vitesse de marche,
 * et point de départ (absent : le point des zones le plus proche de ce que regarde la caméra).
 */
export interface WalkMode {
  enabled: boolean;
  /** Hauteur des yeux au-dessus du sol (m). */
  eyeHeight: number;
  /** Vitesse moyenne de chaque déplacement (m/s) : durée = longueur du trajet / vitesse. */
  speed: number;
  /** Courbe de vitesse de chaque déplacement (cubic-bezier, comme les plans du parcours). */
  ease?: [number, number, number, number];
  /** Vitesse du regard au glisser (1 : le paysage suit le doigt ; 2 : deux fois plus vite). Absente : 1. */
  lookSpeed?: number;
  /** Vitesse du virage automatique vers la direction de marche (1/s). Absente : 2,6. */
  turnSpeed?: number;
  start?: { position: Vec3; look?: Vec3 } | null;
  /** Objets de l'outliner affichés au sol (les autres y sont masqués). Absent : tous. */
  groundShow?: string[];
  /** Objets de l'outliner masqués en vue aérienne. */
  aerialHide?: string[];
  /** Apparition par vagues des nuages affichés seulement au sol (absente : réglages par défaut). */
  reveal?: Partial<WalkReveal>;
  /** Transition vue extérieure → au sol (Expérience › Transitions). Absente : raccord commun. */
  enter?: WalkTransition;
  /** Transition au sol → vue extérieure. Absente : raccord commun, vers la vue de départ. */
  exit?: WalkTransition & { arrival?: 'home' | 'here' };
}
/** Apparition par vagues à l'arrivée au sol. */
export interface WalkReveal {
  enabled: boolean;
  durationMs: number;
  /** Portée des vagues (m). */
  range: number;
  /** Épicentre : distance devant la caméra (m). */
  ahead: number;
  /** Bruit des fronts : amplitude et taille des motifs (m). */
  noise: number;
  noiseSize: number;
  /** Taille des splats dans la 1re vague (0 à 1). */
  small: number;
  /** Retard de la 2de vague (part de la durée). */
  delay: number;
  /** Largeur des fronts (m). */
  edge: number;
  /** Teinte du front de la 2de vague, ou null. */
  color: string | null;
  /**
   * Nuages qui apparaissent par vagues (4 au plus). Absent : automatique, les nuages
   * affichés seulement au sol (masqués en vue aérienne ou par leur distance d'affichage).
   */
  clouds?: string[];
}
export const DEFAULT_REVEAL: WalkReveal = { enabled: true, durationMs: 3000, range: 80, ahead: 4, noise: 3, noiseSize: 6, small: 0.15, delay: 0.35, edge: 2.5, color: '#ffffff' };
/** Descente au sol ou remontée : durée, courbe de vitesse, plage où la caméra tourne. */
export interface WalkTransition {
  durationMs: number;
  ease?: 'inOut' | 'out' | 'in' | 'linear';
  turn?: [number, number];
}
/** Départ et arrivée lissés. */
export const DEFAULT_WALK_EASE: [number, number, number, number] = [0.42, 0, 0.58, 1];
export const DEFAULT_WALK: WalkMode = { enabled: true, eyeHeight: 1.6, speed: 1.4, start: null };
export type PassageId = 'orbit>tour' | 'tour>orbit';

/** Trajet de caméra : arrivée du ciel (paramétrique) ou points de passage, sur une durée totale. */
export interface PathSpec {
  style: 'sky' | 'points';
  /** Durée totale (ajouter des points ne l'allonge pas). */
  durationMs: number;
  startHeightAboveGround: number;
  startDistance: number;
  sweepDeg: number;
  waypoints: Vec3[];
  /** Point regardé (points) ; null : le point de focus. */
  look: Vec3 | null;
  /** Découpe pendant le trajet. */
  cut: string[];
}

export interface IntroConfig extends PathSpec {
  enabled: boolean;
  /** Le visiteur peut l'interrompre (il arrive alors dans le premier mode, sur place). */
  interruptible: boolean;
  /** Points : le trajet se termine sur le départ de la suite (pas de raccord). */
  endAtNext: boolean;
}

/** Vue extérieure : orbite autour du point de focus. */
export interface OrbitMode {
  /** Vue de départ autour du point de focus. */
  start: { distance: number; azimuthDeg: number; elevationDeg: number };
  minDistance: number;
  maxDistance: number;
  dampingFactor: number;
  groundMargin: number;
  autoRotateSpeed: number;
  /** Inactivité : rien, rotation automatique, ou retour à la boucle d'attente. */
  idle: { action: 'none' | 'rotate' | 'loop'; afterMs: number };
  cut: string[];
  /** Clic sur la scène : le point de focus y glisse (à sa hauteur), la caméra avec lui. Absent : activé, 1,2 s, accéléré puis ralenti. */
  clickMove?: { enabled: boolean; durationMs: number; ease: 'linear' | 'in' | 'out' | 'inOut'; /** Flèche à plat au point visé (absent : affichée). */ arrow?: boolean };
}

/** Passage d'un mode à l'autre. */
export interface Passage {
  /** direct : mouvement standard ; path : trajet point par point vers le départ du mode suivant. */
  kind: 'direct' | 'path';
  durationMs: number;
  waypoints: Vec3[];
  look: Vec3 | null;
  cut: string[];
  /** Fondu de chaque forme (id → part du trajet, 0–0.5) : apparition au départ, disparition à l'arrivée. */
  cutFade: Record<string, number>;
}

/** Visite guidée : œuvre de départ et découpes. */
export interface TourMode {
  /** Œuvre de départ quand on y arrive par l'accueil. */
  startWork: number;
  /** Découpe sur une œuvre. */
  workCut: string[];
  /** Découpe entre deux œuvres, et fondu de chaque forme (part du trajet). */
  transitCut: string[];
  transitFade: Record<string, number>;
}

/** Transition d'un mode à un autre (origine>arrivée). */
export type TransitionId = 'orbit>tour' | 'tour>orbit' | 'orbit>motion' | 'motion>orbit' | 'motion>tour' | 'tour>motion';
/**
 * Réglage d'une transition, en part du trajet (0 : départ, 1 : arrivée) :
 * - chaque découpe du mode d'origine s'efface sur sa plage (`outRange`) ;
 * - chaque découpe du mode d'arrivée apparaît sur la sienne (`inRange`) ;
 * - l'orientation de la caméra passe de celle du départ à celle de l'arrivée sur `turn`
 *   (avant : elle garde son orientation de départ ; après : elle vise l'arrivée).
 * Les découpes possibles dépendent des deux modes (celles de l'origine et de l'arrivée).
 */
export interface ModeTransition {
  /** Durée propre à cette transition (ms) ; absente : la durée commune (parcours, entrée / sortie de visite). */
  durationMs?: number;
  outRange: Record<string, [number, number]>;
  inRange: Record<string, [number, number]>;
  turn: [number, number];
}

export interface ScenarioConfig {
  intro: IntroConfig;
  /** Boucle d'attente : à l'accueil (avant le premier geste) et sur inactivité en vue extérieure. */
  loop: { enabled: boolean; shots: Shot[]; cut: string[] };
  /** Mode où arrive le visiteur après l'accueil (map : la carte, ouverte sur la vue extérieure). */
  firstMode: ModeId | 'map';
  orbit: OrbitMode;
  tour: TourMode;
  motion: MotionMode;
  passages: Record<PassageId, Passage>;
  /** Transitions entre modes : découpes (selon l'origine et l'arrivée) et orientation. */
  transitions: Record<TransitionId, ModeTransition>;
  /** Raccords de l'accueil (intro → boucle → premier mode), et fondu de chaque forme. */
  blend: { durationMs: number; cut: string[]; cutFade: Record<string, number> };
  /** Déplacement au sol (absent : réglages par défaut). */
  walk?: WalkMode;
  /** Mode carte (absent : réglages par défaut). */
  map?: MapMode;
}

/** Écran de démarrage : titre, description, image de fond, bouton (« Entrer »). */
export interface StartConfig {
  enabled: boolean;
  title: string;
  /** Texte riche (HTML). */
  description: string;
  /** Image de fond (chemin depuis la racine du site), ou vide : la scène en fond. */
  image: string;
  button: string;
}

/**
 * Découpe (voir à travers les murs) : une forme réglable, nommée, attribuée à un ou
 * plusieurs moments de l'expérience.
 * - cylinder : de la caméra vers le point regardé, rayon et dégradé ; s'estompe quand
 *   la caméra s'éloigne (fadeStart → fadeEnd) ; petite sphère autour de la caméra.
 * - sphere : autour de la caméra, rayon et dégradé.
 */
export interface CutPreset {
  id: string;
  name: string;
  kind: 'cylinder' | 'sphere';
  radius: number;
  feather: number;
  /** Cylindre : distance caméra–cible où la découpe commence à apparaître, et où elle est pleine. */
  fadeStartDistance: number;
  fadeEndDistance: number;
  /** Cylindre : sphère autour de la caméra (0 : aucune). */
  cameraRadius: number;
}

/** Moments de la visite guidée auxquels on attribue une découpe (les étapes du scénario portent la leur). */
export type CutMoment = 'work' | 'transit';

export interface CutawayConfig {
  /** Couleur de l'épaisseur des murs coupés. */
  cutColor: string;
  presets: CutPreset[];
  /** Visite guidée : découpe sur une œuvre et entre deux œuvres (id, ou '' : aucune). */
  use: Record<CutMoment, string>;
  /** Transitions : part du trajet (début et fin) sur laquelle la découpe apparaît / disparaît. */
  transitFade: number;
}

export type SceneConfig = Omit<Raw, 'tour' | 'ui' | 'objects' | 'materials' | 'scenario' | 'start' | 'cutaway' | 'design'> & {
  /** Design de l'interface publique (voir config/design.ts). */
  design: DesignConfig;
  cutaway: CutawayConfig;
  start: StartConfig;
  objects: SceneObject[];
  materials: Record<string, MaterialDef>;
  tour: TourConfig;
  ui: UiConfig;
  scenario: ScenarioConfig;
};
