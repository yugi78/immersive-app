/**
 * Modèle de scène : une liste d'OBJETS (fichiers 3D) et une bibliothèque de
 * MATÉRIAUX (comment chaque objet est rendu). Aucun nom d'objet ni « rôle » n'est
 * connu du code : tout est décrit dans scene.json, ce qui rend le viewer
 * réutilisable pour d'autres bâtiments.
 *
 * L'ancien format (assets.items avec des rôles + scan + scanTransform) est converti
 * automatiquement par `normalizeScene` : un ancien projet s'ouvre sans modification.
 */

/** Options de rendu d'un matériau (toutes facultatives). */
export interface MaterialDef {
  /**
   * Sans ombrage : la texture (éclairage déjà « cuit ») est affichée telle quelle. Par défaut :
   * oui. Faux : matériau éclairé (environnement, soleil, lumières), la texture servant de base.
   */
  unlit?: boolean;
  /** Faces visibles des deux côtés. */
  doubleSided?: boolean;
  /**
   * Découpe « voir à travers les murs » (cylindre caméra → cible, sphère autour de la
   * caméra) ; les faces arrière ainsi révélées sont remplies de la couleur de coupe.
   */
  cutaway?: boolean;
  /**
   * Formes de découpe auxquelles le matériau réagit (ids de la bibliothèque, onglet
   * Rendu) ; absent : toutes. Ex. la ville réagit à la sphère mais pas au cylindre.
   */
  cuts?: string[];
  /** Remplace la texture par la couleur de coupe unie (tranche de coupe). */
  fill?: 'coupe';
  /** Réglage colorimétrique appliqué (réglé par le client dans content.json). */
  grade?: 'clay' | 'scan' | null;
  /** Fondu dans la brume d'arrière-plan selon la distance au bâtiment. Par défaut : oui. */
  mist?: boolean;
  /** Exposition : multiplie la texture (1 : inchangée). Matériaux éclairés et sans ombrage. */
  exposure?: number;
  /**
   * Auto-illumination (matériau éclairé) : la texture émet sa propre lumière, teintée par
   * cette couleur, indépendamment des lumières (vitraux, lanternes…). Absent : aucune.
   */
  emissive?: string;
  /** Intensité de l'auto-illumination (1 : la texture telle quelle, même dans le noir). */
  emissiveIntensity?: number;
}

/** Présence de l'objet dans la carte interactive et la mini-carte. */
export interface MapFlags {
  /** Plan de la mini-carte et calque « plan ». */
  plan?: boolean;
  /** Vues de la carte (plan coupé, vues de face, plafonds). */
  views?: boolean;
  /** Image de la mini-carte de la visite. */
  minimap?: boolean;
}

/** Placement d'un objet (en plus de celui du fichier) : mètres, degrés (ordre XYZ), échelle. */
export interface ObjectTransform {
  position: [number, number, number];
  rotation: [number, number, number];
  scale: [number, number, number];
}

export const IDENTITY: ObjectTransform = { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] };

interface ObjectBase {
  id: string;
  name?: string;
  /** Masqué (false) : chargé mais pas affiché. Par défaut : visible. */
  visible?: boolean;
  /** Clé dans `materials`. */
  material: string;
  /** Objet de référence : sa boîte englobante donne le centre, le sol et le focus. */
  reference?: boolean;
  map?: MapFlags;
  /**
   * Ancien réglage « Pointage » (plus utilisé : tout objet affiché est visé ; le cacher dans
   * l'outliner suffit). Gardé pour relire les anciens fichiers, retiré à l'enregistrement.
   */
  pick?: boolean;
  /** Réglage colorimétrique propre à l'objet, après celui de son matériau. Absent : neutre. */
  color?: ObjectColor;
  /** Ombres du soleil (absent : selon le matériau, voir ObjectShadow). */
  shadow?: ObjectShadow;
  /** Recalage par cibles (back-office) : paires gardées pour reprendre le réglage. */
  align?: AlignDef;
  /**
   * Distance d'affichage (m) : masqué quand la caméra est plus loin que cela de sa boîte
   * englobante (un nuage masqué libère ensuite sa mémoire). Absent : toujours affiché.
   */
  maxDistance?: number;
}

/**
 * Recalage par cibles : points posés sur l'objet (dans son repère, avant placement), puis
 * sur la référence (coordonnées de la scène), dans le même ordre ; une paire peut attendre
 * son second point. Le placement (transform) est calculé sur les paires complètes :
 * position, rotation, échelle uniforme.
 */
export interface AlignDef {
  pairs: {
    /** Point sur l'objet (dans son repère). */
    source?: [number, number, number];
    /** Cible sur un autre objet (repère de la scène). */
    target?: [number, number, number];
    /** Ou cible sur la carte IGN : Lambert 93 [E, N, altitude NGF-IGN69], convertie par la géo-origine. */
    lambert?: [number, number, number];
    /** Altitude de la cible de carte : sursol (toits) au lieu du sol. */
    surface?: 'mns';
  }[];
}

/**
 * Ombres du soleil pour un objet. Par défaut : un objet éclairé projette et reçoit les
 * ombres et est percé par les volumes de cull ; un objet sans ombrage ne projette rien.
 */
export interface ObjectShadow {
  /** Projette une ombre. */
  cast?: boolean;
  /** Reçoit les ombres (matériau éclairé uniquement). */
  receive?: boolean;
  /** Reçoit les volumes de cull d'ombre : ses parties dans un volume ne projettent plus d'ombre. */
  cull?: boolean;
}

/** Réglage colorimétrique d'un objet (toutes les valeurs facultatives). */
export interface ObjectColor {
  /** Rotation de teinte, en degrés (−180 à 180). */
  hue?: number;
  saturation?: number;
  contrast?: number;
  /** Décalage de luminosité (−0.5 à 0.5). */
  brightness?: number;
  gamma?: number;
  /** Déboucher (+) ou assombrir (−) les tons sombres (−1 à 1). */
  shadows?: number;
  /** Éclaircir (+) ou baisser (−) les tons clairs (−1 à 1). */
  highlights?: number;
}

export const NEUTRAL_COLOR: Required<ObjectColor> = { hue: 0, saturation: 1, contrast: 1, brightness: 0, gamma: 1, shadows: 0, highlights: 0 };

/** Fichier GLB unique. */
export interface GlbObject extends ObjectBase {
  type?: 'glb';
  /** Chemin depuis la racine du site (public/). */
  file: string;
  /** Fusionne les maillages par matériau au chargement (moins d'appels de rendu). */
  merge?: boolean;
  /** Absent du serveur → ignoré sans erreur. */
  optional?: boolean;
  /** Placement dans la scène (outliner). Absent : tel que dans le fichier. */
  transform?: ObjectTransform;
}

/** Ensemble tuilé à niveaux de texture (relevé photogrammétrique). */
export interface TiledObject extends ObjectBase {
  type: 'tiled';
  /** manifest.json produit par les scripts de tuilage. */
  manifest: string;
  /** Matrice 4×4 (ordre colonnes, comme three.js) qui place les tuiles dans la scène. */
  transform: number[];
  lod: {
    maxLevel: number;
    budgetMB: { mobile: number; desktop: number };
    lodBias: number;
    downgradeDelayMs: number;
  } & Partial<ScanLimits>;
}

/**
 * Limites des tuiles en définition maximale (ensemble tuilé), pour ménager la mémoire des
 * appareils modestes. 0 : sans limite.
 */
export interface ScanLimits {
  /** Distance (m, depuis la surface de la tuile) au-delà de laquelle une tuile ne passe pas en définition maximale. */
  hdDistance: number;
  /** Nombre maximal de tuiles en définition maximale (seules les tuiles visibles en ont alors). */
  hdMax: number;
  /** Tuiles plus proches que cette distance (m) servies d'abord ; ensuite, les plus proches du centre de l'écran. */
  nearDistance: number;
  /** Ajuste le nombre de tuiles en définition maximale selon les images par seconde mesurées. */
  autoFps: boolean;
  /** Images par seconde visées par l'ajustement automatique. */
  fpsTarget: number;
  /** Ajustement automatique : jamais moins de tuiles que ce nombre. */
  hdMin: number;
}
export const DEFAULT_SCAN_LIMITS: ScanLimits = { hdDistance: 0, hdMax: 0, nearDistance: 3, autoFps: false, fpsTarget: 30, hdMin: 2 };

/**
 * Nuage de splats gaussiens (Spark) : fichier .spz / .ply / .splat chargé en entier, ou
 * .rad à niveaux de détail, chargé par morceaux selon la vue (« paged »).
 */
export interface SplatObject extends ObjectBase {
  type: 'splat';
  /** Chemin depuis la racine du site (public/). */
  file: string;
  /** Placement dans la scène (outliner). Absent : tel que dans le fichier. */
  transform?: ObjectTransform;
  /** Chargement par morceaux (.rad à niveaux de détail). Absent : vrai pour un .rad. */
  paged?: boolean;
  /** Priorité de détail face aux autres nuages (1 : normale ; 2 : splats deux fois plus fins à l'écran). */
  lodDetail?: number;
}

export type SceneObject = GlbObject | TiledObject | SplatObject;

/**
 * Mode de rendu du projet : « mesh » (maillages seuls, tous les effets) ou « splat »
 * (splats + maillages ; les effets qui lisent la profondeur, faux sur les splats, sont
 * coupés sans être perdus). Absent : « splat » s'il y a des nuages, sinon « mesh ».
 */
export type RenderMode = 'mesh' | 'splat';

/**
 * Environnement (lumière ambiante globale, sans ombre) des matériaux éclairés : une couleur
 * unie, ou une image HDR (public/projects/<projet>/env/). Blanc d'intensité 1 : un matériau
 * éclairé rend exactement sa texture, comme sans ombrage.
 */
/**
 * Ciel procédural (shader de ciel de three, exemple « webgl_shaders_sky ») : mêmes réglages
 * que l'exemple ; le soleil (hauteur, azimut) est celui de la scène. Étoiles et lune en plus.
 */
export interface SkyShaderDef {
  turbidity: number;
  rayleigh: number;
  mieCoefficient: number;
  mieDirectionalG: number;
  /** Exposition du ciel (tone mapping ACES de l'exemple). */
  exposure: number;
  showSunDisc: boolean;
  cloudCoverage: number;
  cloudDensity: number;
  cloudElevation: number;
  /** Détail des nuages : couches de bruit (1 à 4 ; 4 : comme l'exemple). Moins = plus léger. */
  cloudDetail: number;
  /** Nuages qui avancent (faux : figés, ciel recalculé moins souvent). */
  cloudMotion: boolean;
  /** Intensité des étoiles la nuit (0 : aucune). */
  stars: number;
  /** Taille de la lune (1 : taille réelle environ). */
  moonSize: number;
  /** Taille du disque du soleil (1 : celle de l'exemple). */
  sunSize: number;
  /** Éclat du coucher (et du lever) : ciel et nuages embrasés près de l'horizon (0 : comme l'exemple). */
  sunset: number;
  /** La lumière du soleil prend la couleur que lui donne l'atmosphère (orangée au coucher). */
  sunColor: boolean;
  /** Intensité de la voie lactée (0 : aucune). */
  milkyWay: number;
  /**
   * Contraste de la lumière du ciel sur la scène, entre le dessus et les côtés (1 : tel que le
   * ciel l'envoie, côtés éclairés par l'horizon et dessus par le zénith ; 0 : même lumière partout).
   */
  lightContrast: number;
  /** Couleur des nuages la nuit. */
  nightCloud: string;
  /**
   * Dégradé du ciel de nuit, de l'horizon (0) au zénith (1) : étapes [position, couleur],
   * comme une « color ramp ».
   */
  nightRamp: [number, string][];
}
export const DEFAULT_SKY_SHADER: SkyShaderDef = {
  turbidity: 10,
  rayleigh: 3,
  mieCoefficient: 0.005,
  mieDirectionalG: 0.7,
  exposure: 0.05,
  showSunDisc: true,
  cloudCoverage: 0.4,
  cloudDensity: 0.4,
  cloudElevation: 0.5,
  cloudDetail: 4,
  cloudMotion: true,
  stars: 1,
  moonSize: 1,
  sunSize: 1,
  sunset: 3,
  sunColor: true,
  milkyWay: 1,
  lightContrast: 1,
  nightCloud: '#2b3448',
  nightRamp: [
    [0, '#1a2238'],
    [0.3, '#0a1022'],
    [1, '#020409'],
  ],
};

export interface EnvironmentDef {
  /** Couleur unie, image HDR, ou ciel procédural (« sky »). */
  mode?: 'color' | 'hdr' | 'sky';
  /** Couleur unie (mode « color »). */
  color?: string;
  /** Image HDR équirectangulaire, chemin depuis la racine du site (mode « hdr ») : celle du jour. */
  file?: string;
  /** Image HDR de la nuit (facultative) : mélangée à celle du jour selon l'heure. */
  nightFile?: string;
  /**
   * L'image HDR éclaire la scène (vrai par défaut). Faux : elle n'est qu'un fond (ciel),
   * la lumière ambiante vient de la couleur unie.
   */
  hdrLight?: boolean;
  /** Fondu du matin, nuit → jour : [début, fin] en heures. */
  dawn?: [number, number];
  /** Fondu du soir, jour → nuit : [début, fin] en heures. */
  dusk?: [number, number];
  /** Réglages du ciel procédural (mode « sky »). */
  sky?: Partial<SkyShaderDef>;
  /** Le ciel procédural éclaire la scène (vrai par défaut) ; sinon : couleur unie. */
  skyLight?: boolean;
  /**
   * Lumière du ciel sur la scène : « bake » = cuite depuis le ciel affiché (dessus bleu,
   * côtés plus clairs) ; « ramp » = couleur unie, la même dans toutes les directions,
   * prise dans un dégradé selon la hauteur du soleil (le ciel affiché ne change pas).
   */
  skyLightMode?: 'bake' | 'ramp';
  /** Dégradé de la lumière unie (mode « ramp »). */
  skyLightRamp?: Partial<SkyLightRampDef>;
  /** Intensité (1 : neutre). */
  intensity?: number;
  /** Rotation autour de la verticale (degrés). */
  rotation?: number;
  /** Teinte multipliée à la lumière de l'environnement. */
  tint?: string;
  /** Afficher l'environnement en arrière-plan (sinon : la couleur de la brume). */
  background?: boolean;
}
/**
 * Dégradé de la lumière du ciel selon la hauteur du soleil (mode « ramp ») : une couleur
 * par étape de la journée, placée par la hauteur du soleil, pas par l'heure. Les étapes
 * suivent donc le cycle (lever, coucher, décalage d'heure) sans être déplacées à la main.
 * Couleurs = lumière reçue (× intensité de l'environnement) : blanc pur = environnement
 * blanc. Entre deux étapes, courbe douce sans dépassement ; à l'horizon, lever le matin, coucher le soir.
 */
export interface SkyLightRampDef {
  /** Nuit (soleil sous nightElevation). */
  night: string;
  /** Lever du soleil (soleil à l'horizon, montant). */
  sunrise: string;
  /** Lumière dorée (soleil à goldenElevation, matin et soir) : entre l'orangé et le jour. */
  golden: string;
  /** Plein jour (soleil au-dessus de dayElevation). */
  day: string;
  /** Coucher du soleil (soleil à l'horizon, descendant). */
  sunset: string;
  /** Hauteur du soleil (°) où commence la nuit (sous l'horizon). */
  nightElevation: number;
  /** Hauteur du soleil (°) de la lumière dorée. */
  goldenElevation: number;
  /** Hauteur du soleil (°) où commence le plein jour. */
  dayElevation: number;
}
/** Valeurs proches de la lumière cuite du ciel par défaut, sans son bleu (mesurées). */
export const DEFAULT_SKY_LIGHT_RAMP: SkyLightRampDef = {
  night: '#2a2f42',
  sunrise: '#815030',
  golden: '#b89a5c',
  day: '#dbd7cf',
  sunset: '#815030',
  nightElevation: -10,
  goldenElevation: 8,
  dayElevation: 30,
};
/**
 * Soleil : lumière directionnelle unique, avec ombre portée. La lumière qu'il apporte
 * s'AJOUTE à celle de l'environnement (la texture contient déjà le jour photographié).
 */
export interface SunDef {
  enabled?: boolean;
  /** Direction d'où vient la lumière : azimut en degrés (0 : +Z, 90 : +X). */
  azimuth?: number;
  /**
   * Hauteur au-dessus de l'horizon, en degrés (−90 à 90). Sous l'horizon, le soleil
   * n'éclaire plus : la lune (en miroir) prend le relais.
   */
  elevation?: number;
  color?: string;
  /** 1 : un mur face au soleil reçoit en plus l'équivalent de sa texture. */
  intensity?: number;
  /** Ombre portée (sinon : lumière seule, sans ombre). */
  shadows?: boolean;
  /** Flou du bord des ombres (rayon, en texels de la carte d'ombre). */
  softness?: number;
  /** Décalage de profondeur (acné d'ombre). */
  bias?: number;
  /** Décalage le long de la normale (acné sur les surfaces rasantes), en mètres. */
  normalBias?: number;
  /** Résolution de la carte d'ombre (côté, en pixels). */
  resolution?: 1024 | 2048 | 4096;
  /** Marge autour de l'objet de référence couverte par l'ombre, en mètres. */
  margin?: number;
  /**
   * Crépuscule (degrés) : le soleil s'éteint en fondu entre cette hauteur et l'horizon, la
   * lune s'allume en fondu de l'horizon à cette hauteur. À l'horizon : aucune lumière directe.
   */
  twilight?: number;
  /**
   * Lune : la même lumière (et la même ombre), en miroir du soleil (azimut + 180°, hauteur
   * opposée), quand le soleil est sous l'horizon.
   */
  moon?: boolean;
  moonColor?: string;
  moonIntensity?: number;
}
export const DEFAULT_SUN: Required<SunDef> = {
  enabled: false,
  azimuth: 135,
  elevation: 45,
  color: '#fff4e0',
  intensity: 0.6,
  shadows: true,
  softness: 4,
  bias: -0.0005,
  normalBias: 0.05,
  resolution: 2048,
  margin: 5,
  twilight: 6,
  moon: true,
  moonColor: '#a9c1ff',
  moonIntensity: 0.15,
};

/**
 * Volume de cull d'ombre : boîte ou sphère (unité : côté / diamètre 1, mis à l'échelle)
 * qui PERCE les ombres sans rien changer à l'affichage. Les parties des objets situées
 * dedans ne projettent plus d'ombre : la lumière du soleil passe (fenêtres, oculus…).
 */
export interface CullVolumeDef {
  id: string;
  name?: string;
  /** Groupe dans l'outliner (texte libre). */
  group?: string;
  shape: 'box' | 'sphere' | 'cylinder';
  position: [number, number, number];
  /** Degrés, ordre XYZ. */
  rotation: [number, number, number];
  scale: [number, number, number];
  /** Désactivé (false) : sans effet. Par défaut : actif. */
  enabled?: boolean;
  /** Objets percés (identifiants) ; absent : tous ceux qui reçoivent les volumes. */
  targets?: string[];
}
/**
 * Lumière ponctuelle : rayonne dans toutes les directions depuis un point, SANS ombre
 * (impossible avec l'ombre VSM du soleil, et coûteux). S'ajoute aux autres lumières sur
 * les matériaux éclairés.
 */
export interface PointLightDef {
  id: string;
  name?: string;
  group?: string;
  position: [number, number, number];
  color?: string;
  /** 1 : à 1 m, une surface face à la lumière reçoit l'équivalent de sa texture. */
  intensity?: number;
  /** Portée (m) : au-delà, plus aucune lumière. 0 : sans limite. */
  range?: number;
  /** Atténuation avec la distance (2 : physique ; 0 : aucune). */
  decay?: number;
  enabled?: boolean;
}
export const DEFAULT_POINT_LIGHT = { color: '#ffd8a8', intensity: 20, range: 15, decay: 2 };
/** Lumières ponctuelles actives au plus (coût par pixel de chaque matériau éclairé). */
export const MAX_POINT_LIGHTS = { desktop: 8, mobile: 4 };

/** Nombre maximal de volumes actifs (tableau d'uniforms du shader d'ombre). */
export const MAX_CULL_VOLUMES = 16;

/**
 * Élément piloté par une timeline : 'environment', 'sun', 'pl:<id>' (lumière ponctuelle),
 * 'mat:<clé>' (matériau). Chaque élément suit au plus une timeline.
 */
export type TimelineTarget = string;

/** Valeurs d'un élément enregistrées dans un état (nombres ou couleurs #rrggbb). */
export type TimelineValues = Record<string, number | string>;

/** État nommé d'une timeline, à une heure de la journée, avec les valeurs de ses éléments. */
export interface TimelineKey {
  id: string;
  name: string;
  /** Heure (0–24, décimale : 18.5 = 18 h 30). */
  hour: number;
  /** Valeurs par élément piloté ; un élément absent d'un état est interpolé entre les autres. */
  values: Record<TimelineTarget, TimelineValues>;
}

/**
 * Timeline jour / nuit : des états nommés sur 24 h (cycle : après le dernier état vient le
 * premier du lendemain). À une heure donnée, chaque élément piloté prend la valeur
 * interpolée entre les deux états qui l'encadrent (couleurs en espace linéaire, soleil par
 * orientation, nombres avec un adoucissement).
 */
export interface TimelineDef {
  id: string;
  name: string;
  keys: TimelineKey[];
  /** Éléments pilotés par cette timeline. */
  targets: TimelineTarget[];
}

/**
 * CYCLE DU SOLEIL : trajectoire toujours logique sur 24 h (lever, midi au plus haut,
 * coucher, sous l'horizon la nuit où la lune prend le relais), orientée dans la scène.
 * Ce n'est pas une position par état : on oriente la trajectoire entière, et l'heure place
 * le soleil dessus. Chaque mode, œuvre ou zone peut avoir son propre cycle ; le passage de
 * l'un à l'autre est interpolé.
 */
export interface SunCycleDef {
  /**
   * Orientation de la trajectoire (°, ordre Y puis X puis Z) : Y = côté du lever et du
   * coucher, X = hauteur de la course, Z = bascule entre matin et soir.
   */
  rotation: [number, number, number];
  /** Durée du jour : −1 (courte, soleil bas) … 1 (longue, soleil haut). */
  season: number;
  /** Décalage d'heure (h) : avance ou retarde le lever et le coucher. */
  offset: number;
}
export const DEFAULT_SUN_CYCLE: SunCycleDef = { rotation: [-40, 180, 0], season: 0.5, offset: 0 };

/** Moment de l'expérience : heure et, au besoin, cycle propre. */
export interface TimeMoment {
  hour?: number;
  cycle?: SunCycleDef;
}

/** Heure qui avance seule : figée à l'arrivée (holdMs), puis défile (speed, heures par minute). */
export interface TimeFlowDef {
  speed: number;
  holdMs: number;
}
export const DEFAULT_TIME_FLOW: TimeFlowDef = { speed: 0, holdMs: 4000 };

/**
 * Heure de la scène dans l'expérience (réglages locaux) : heure et cycle du soleil au
 * démarrage, de chaque mode, des œuvres et des zones du parcours ; transitions en douceur ;
 * heure qui avance seule.
 */
export interface TimeDef {
  /**
   * Jour / nuit actif (absent : actif). Faux : timelines et cycle du soleil ignorés, l'heure
   * ne change plus rien ; chaque élément garde son réglage fixe.
   */
  enabled?: boolean;
  /** Soleil sur son cycle (absent ou faux : position fixe réglée à la main). */
  cycleOn?: boolean;
  /** Cycle par défaut (démarrage, vue extérieure, et partout sans cycle propre). */
  cycle?: SunCycleDef;
  /** Heure au démarrage et de la vue extérieure (défaut : midi). */
  startHour?: number;
  /** Heure de la visite guidée hors œuvre réglée (absent : inchangée). */
  tourHour?: number;
  /** Cycle de la visite guidée hors œuvre réglée (absent : cycle par défaut). */
  tourCycle?: SunCycleDef;
  /** Heure du parcours animé hors zone réglée (absent : inchangée). */
  motionHour?: number;
  motionCycle?: SunCycleDef;
  /** Heure de certaines œuvres (identifiant d'œuvre → heure). */
  works?: Record<string, number>;
  /** Cycle propre de certaines œuvres. */
  workCycles?: Record<string, SunCycleDef>;
  /** Heure de certaines zones du parcours animé (identifiant de zone → heure). */
  zones?: Record<string, number>;
  zoneCycles?: Record<string, SunCycleDef>;
  /** Durée d'un changement d'heure dans l'expérience (ms). */
  transitionMs?: number;
  /** Heure qui avance seule (absent : figée). */
  flow?: TimeFlowDef;
  /** Carte interactive : tirette de l'heure et bouton « sans éclairage » pour le visiteur. */
  mapControls?: boolean;
}
export const DEFAULT_TIME = { startHour: 12, transitionMs: 4000, mapControls: false };

/**
 * Forme de remplissage des sondes de lumière : primitive qui AJOUTE des sondes (par défaut)
 * ou en RETIRE (mode « remove »). La grille de sondes ne garde que les points dans la réunion
 * des formes ajoutées, hors des formes retirées.
 */
export interface ProbeShapeDef {
  id: string;
  name?: string;
  /** Groupe dans l'outliner (texte libre). */
  group?: string;
  shape: 'box' | 'sphere' | 'cylinder';
  /** Ajoute des sondes (défaut) ou en retire. */
  mode?: 'add' | 'remove';
  position: [number, number, number];
  /** Degrés, ordre XYZ. */
  rotation: [number, number, number];
  /** Dimensions (boîte), diamètres (sphère), diamètres et hauteur (cylindre), en m. */
  scale: [number, number, number];
  /** Désactivée (false) : ignorée. Par défaut : active. */
  enabled?: boolean;
}
/**
 * Sondes de lumière : illumination globale approchée (lumière qui entre par les ouvertures
 * et rebondit) dans la forme définie par les primitives. Hors de la forme : lumière globale.
 */
export interface ProbesDef {
  shapes?: ProbeShapeDef[];
  /** Espacement entre sondes (m) : règle leur nombre. */
  spacing?: number;
  /**
   * Orientation de la grille autour de la verticale (°), pour l'aligner sur les murs d'un
   * édifice tourné (géoréférencé) : pas d'effet d'escalier le long des murs.
   */
  yaw?: number;
  /** Gain de leur lumière (adaptation de l'œil à l'intérieur). */
  gain?: number;
  /** Rebonds de lumière calculés à la capture. */
  bounces?: number;
  /** Lumière des sondes utilisée (vrai par défaut). */
  enabled?: boolean;
  /** Objets masqués pendant la capture (ex. la ville, vue seulement par les ouvertures). */
  ignore?: string[];
  /**
   * Moments de la journée capturés (nuit, coucher, jour…) : la lumière des sondes passe de
   * l'un à l'autre selon la hauteur du soleil, comme le dégradé de la lumière du ciel.
   */
  moments?: ProbeMomentDef[];
}
/** Un moment de la journée et sa capture. */
export interface ProbeMomentDef {
  id: string;
  name?: string;
  /** Heure de la capture (le soleil y est à la hauteur voulue). */
  hour: number;
  /**
   * Point de passage vers le moment suivant (heure) : la lumière y est moitié celle-ci, moitié
   * celle du suivant (fondu de l'un à l'autre de part et d'autre). Absent : au milieu.
   */
  fade?: number;
  /**
   * Durée du fondu vers le suivant : part de l'intervalle (0,05 à 1) gardée autour du point de
   * passage, en même proportion avant et après. Absent : tout l'intervalle.
   */
  fadeSpan?: number;
  /** Capture enregistrée (fichier chargé par le site) ; absente : pas encore capturé. */
  capture?: ProbeCaptureDef;
}
export const MAX_PROBE_MOMENTS = 8;
/** Capture de sondes enregistrée (public/projects/<projet>/probes/). */
export interface ProbeCaptureDef {
  /** Fichier depuis la racine du site (« /projects/<projet>/probes/<nom>.bin »). */
  file: string;
  /** Version (horodatage) : le fichier est rechargé, pas repris du cache. */
  v: number;
  /** Forme, espacement et orientation au moment de la capture : capture à refaire s'ils changent. */
  key: string;
  /** Hauteur du soleil à la capture (°) et sens de sa course (vrai : il montait). */
  elevation: number;
  rising: boolean;
}
export const DEFAULT_PROBES: Required<Omit<ProbesDef, 'shapes' | 'ignore' | 'moments'>> = { spacing: 3, yaw: 0, gain: 6, bounces: 2, enabled: true };
export const MAX_PROBE_SHAPES = 32;

export interface LightingDef {
  environment?: EnvironmentDef;
  sun?: SunDef;
  cullVolumes?: CullVolumeDef[];
  /** Sondes de lumière (formes de remplissage et réglages). */
  probes?: ProbesDef;
  pointLights?: PointLightDef[];
  timelines?: TimelineDef[];
  time?: TimeDef;
}
export const DEFAULT_ENVIRONMENT: Required<EnvironmentDef> = {
  mode: 'color',
  color: '#ffffff',
  file: '',
  nightFile: '',
  hdrLight: true,
  dawn: [5.5, 7.5],
  dusk: [19.5, 21.5],
  sky: {},
  skyLight: true,
  skyLightMode: 'bake',
  skyLightRamp: {},
  intensity: 1,
  rotation: 0,
  tint: '#ffffff',
  background: false,
};

/**
 * ZONE DE MARCHE dessinée à la main dans le back-office (pointage sur le sol : maillages ou
 * splats) : contour fermé et trous (obstacles), en coordonnées de la scène. Plusieurs zones
 * se raccordent par leurs sommets communs (aimantés au dessin).
 */
export interface NavZone {
  id: string;
  name?: string;
  outline: [number, number, number][];
  holes?: [number, number, number][][];
  /**
   * Arêtes tracées à la main (lignes ouvertes). Une arête qui relie deux bords (contour ou
   * trous, extrémités sur leurs sommets) découpe la zone en faces triangulées à part : aucun
   * triangle ne la traverse, ses points donnent la pente. Une arête libre n'est qu'une mesure.
   */
  edges?: [number, number, number][][];
}
/** Déplacement au sol : zones de marche (le chemin est calculé dans leur maillage). */
export interface NavigationDef {
  zones: NavZone[];
}

/**
 * Géoréférencement de la scène (tronc commun) : où est le (0, 0, 0) de la scène dans le
 * monde réel, sans toucher aux coordonnées de la scène. Un point p de la scène (en mètres)
 * est en Lambert 93 : origin + k × scale × Ry(rotation) × p, avec X → Est, Y → altitude
 * (NGF-IGN69), −Z → Nord, et k le facteur d'échelle de la projection au lieu.
 */
export interface GeoDef {
  crs: 'EPSG:2154';
  /** [E, N, altitude] du (0, 0, 0) de la scène (m). */
  origin: [number, number, number];
  /** Rotation autour de la verticale (degrés, sens de three.js) de la scène sur la carte. */
  rotation: number;
  /** Échelle de la scène (1 : ses mètres sont de vrais mètres). */
  scale: number;
  /**
   * Calage par points : point de la scène (coordonnées de la scène) → point du terrain
   * [E, N, altitude] en Lambert 93 ; une paire peut attendre son second point. `surface` :
   * altitude prise au sol (MNT, par défaut) ou au sursol, toits compris (MNS) du LiDAR HD.
   */
  pairs?: { source?: [number, number, number]; target?: [number, number, number]; surface?: 'mns' }[];
  /** Échelle gardée au calage (seules position et rotation sont calculées). */
  lockScale?: boolean;
  /** Carte IGN autour de la scène pour les visiteurs (absente : pas de carte). */
  map?: GeoMapDef;
}

/**
 * Carte IGN (photographies aériennes sur relief) posée sous la scène pour les visiteurs. Elle
 * suit la géo-origine, se fond dans la brume et n'entre ni dans les ombres ni dans les sondes.
 */
export interface GeoMapDef {
  /** Rayon couvert autour de la scène (m). */
  radius: number;
  /** Détail le plus fin : 20 (photos à 20 cm), 19 (40 cm), 18 (80 cm)… */
  maxLevel: number;
  /** Décalage vertical de la carte (m) : négatif pour la faire passer sous le sol de la scène. */
  offset?: number;
  /** Luminosité de la photo (1 : telle quelle). */
  brightness?: number;
  /** Fondu dans la brume de la scène (par défaut oui). */
  mist?: boolean;
  /** Zones où la carte est retirée (sous la scène), en coordonnées de la scène. */
  cut?: { id: string; outline: [number, number, number][]; holes?: [number, number, number][][] }[];
  /**
   * Raccord avec le scan : autour des zones de découpe, la carte épouse le relief d'un maillage
   * de la scène (au ras du tracé) puis retrouve le sien à `width` m (absent : pas de raccord).
   */
  blend?: MapBlendDef;
  /** Couleur de la photo : teinte (°), saturation, contraste, gamma, température (absents : neutres). */
  grade?: { hue?: number; saturation?: number; contrast?: number; gamma?: number; temperature?: number };
}
export interface MapBlendDef {
  /** Objet maillage (GLB ou scan tuilé) dont le relief sert de référence. */
  object: string;
  /** Largeur de la bande (m) : la carte retrouve son propre relief au-delà. */
  width: number;
  /** Décalage sous le maillage (m) : évite le scintillement (z-fighting) carte / scan. */
  offset: number;
  /** Courbe du fondu dans la bande : linéaire, lissée (smoothstep) ou très lissée. */
  curve?: 'linear' | 'smooth' | 'smoother';
  /** Fondu du bord du maillage au-delà du tracé (m, 0 ou absent : aucun). */
  fade?: number;
  /**
   * Teinture de la carte autour du tracé : couleurs du maillage prélevées sur `band` m au bord
   * intérieur du tracé, étalées sur `radius` m vers l'extérieur ; `strength` 0–1.
   */
  tint?: {
    radius: number;
    strength: number;
    band: number;
    /** Espacement des points de teinte le long du tracé (m, 10 par défaut). */
    spacing?: number;
    /** Teintes retouchées : position (x, z de la scène) et couleur (#rrggbb). */
    colors?: { p: [number, number]; c: string }[];
  };
}

export interface SceneModel {
  objects: SceneObject[];
  materials: Record<string, MaterialDef>;
  decoders: { basisTranscoderPath: string };
  /** Éclairage des matériaux éclairés (absent : environnement blanc neutre). */
  lighting?: LightingDef;
  /** Mode de rendu (voir RenderMode). */
  renderMode?: RenderMode;
  /** Zones de marche (déplacement au sol). */
  navigation?: NavigationDef;
  /** Géoréférencement (absent : scène non placée sur la carte). */
  geo?: GeoDef;
  /** Niveaux de détail des nuages de splats, par appareil (absent : valeurs par défaut). */
  splatLod?: SplatLodDef;
  /** Calques vectoriels (mesures, emprises) : affichés sur la carte. */
  vectors?: VectorsDef;
}

/** Calque vectoriel : nom, couleur, et visibilité générale. */
export interface VectorLayer {
  id: string;
  name: string;
  /** #rrggbb */
  color: string;
  /** Masqué partout (absent : affiché dans les vues de la carte qui le demandent). */
  hidden?: true;
  /** Surface (m²) écrite au milieu de chaque forme, sur la carte. */
  area?: true;
  /** Longueur de chaque côté et de chaque arête, sur la carte. */
  lengths?: true;
  /** Zoom de la carte à partir duquel ces mesures s'affichent (absent : 1, toujours). */
  labelZoom?: number;
}
/** Forme d'un calque : un îlot (contour, trous, arêtes), comme une zone de marche. */
export interface VectorShape extends NavZone {
  layer: string;
}
export interface VectorsDef {
  layers: VectorLayer[];
  shapes: VectorShape[];
}

/**
 * NIVEAU DE BUDGET des splats (Spark) : la liste va du plus riche au plus léger. Chaque
 * appareil démarre à son niveau de départ, puis descend d'un niveau quand il n'arrive plus
 * à tenir le nombre d'images par seconde demandé (budget adaptatif).
 */
export interface SplatTier {
  /** Identifiant stable (niveaux de départ). */
  id: string;
  /** Nom affiché dans le back-office. */
  name: string;
  /** Splats affichés par image, en millions (budget de toute la scène). */
  budget: number;
  /** Taille minimale d'un splat à l'écran (px) : au-dessus de 1, moins de détail fin et moins de téléchargement. */
  minPixels: number;
  /** Résolution du rendu (part de la densité de pixels de départ) ; absente : 1. */
  resolution?: number;
  /** Étendue dessinée d'un splat, en écarts-types (Spark maxStdDev, √8 ≈ 2,83 par défaut) : moins, moins de pixels remplis. */
  spread: number;
  /** Intervalle minimal entre deux tris des splats (ms ; 0 : à chaque image). */
  sortIntervalMs: number;
  /** Cône de détail plein (°, largeur totale). */
  coneFull: number;
  /** Cône au bord duquel le détail vaut `edgeDetail` (°, largeur totale). */
  coneEdge: number;
  /** Détail au bord du cône (1 : plein). */
  edgeDetail: number;
  /** Détail derrière la caméra (1 : plein). */
  behindDetail: number;
  /** Délai (s) après lequel un nuage masqué ou hors de portée libère sa mémoire. */
  releaseSeconds: number;
}
/** Réglages d'un niveau hors budget (valeurs de Spark et d'avant les niveaux). */
export const TIER_DRAW_DEFAULTS = {
  spread: Math.sqrt(8),
  sortIntervalMs: 0,
  coneFull: 30,
  coneEdge: 75,
  edgeDetail: 0.4,
  behindDetail: 0.03,
  releaseSeconds: 3,
};
type TierDraw = typeof TIER_DRAW_DEFAULTS;
/** Ancien format (un réglage par type d'appareil), lu et converti. */
export interface SplatDeviceLod {
  budget: number;
  minPixels: number;
  memory: number;
  resolution?: number;
}
/**
 * LOD des splats : niveaux de budget, niveau de départ par type d'appareil, bascule
 * automatique, mémoire, puis détail selon la direction du regard et dessin des splats.
 */
export interface SplatLodDef {
  /** Niveaux, du plus riche au plus léger (au moins un). */
  tiers: SplatTier[];
  /** Niveau de départ d'un ordinateur / d'un mobile (identifiant ; absent ou inconnu : premier / dernier niveau). */
  startDesktop: string;
  startMobile: string;
  /** Splats gardés en mémoire pour les nuages .rad, en millions (ordinateur / mobile) ; appliqué au chargement. */
  memoryDesktop: number;
  memoryMobile: number;
  /** Budget adaptatif : descendre d'un niveau sous `minFps` tenu `downSeconds` secondes. */
  adaptive: boolean;
  minFps: number;
  downSeconds: number;
  /** Remonter d'un niveau au-dessus de `upFps` tenu `upSeconds` secondes (0 : jamais). */
  upFps: number;
  upSeconds: number;
}
export const DEFAULT_SPLAT_TIERS: SplatTier[] = [
  { id: 'eleve', name: 'Élevé', budget: 2.5, minPixels: 1, ...TIER_DRAW_DEFAULTS },
  { id: 'moyen', name: 'Moyen', budget: 1.6, minPixels: 1.5, ...TIER_DRAW_DEFAULTS },
  { id: 'leger', name: 'Léger', budget: 1, minPixels: 2, ...TIER_DRAW_DEFAULTS },
  { id: 'minimal', name: 'Minimal', budget: 0.5, minPixels: 3, resolution: 0.75, ...TIER_DRAW_DEFAULTS },
];
export const DEFAULT_SPLAT_LOD: SplatLodDef = {
  tiers: DEFAULT_SPLAT_TIERS,
  startDesktop: 'eleve',
  startMobile: 'leger',
  memoryDesktop: 16.8,
  memoryMobile: 6.3,
  adaptive: true,
  minFps: 20,
  downSeconds: 3,
  upFps: 0,
  upSeconds: 10,
};
type LegacyLod = Partial<Omit<SplatLodDef, 'tiers'>> &
  Partial<TierDraw> & { tiers?: Partial<SplatTier>[]; desktop?: Partial<SplatDeviceLod>; mobile?: Partial<SplatDeviceLod> };
/**
 * Réglages complets (valeurs par défaut pour ce qui manque). Anciens formats convertis :
 * ordinateur / mobile → deux niveaux ; cônes et dessin communs → recopiés dans chaque niveau.
 */
export function splatLodOf(d: LegacyLod | undefined): SplatLodDef {
  const { desktop, mobile, tiers, spread, sortIntervalMs, coneFull, coneEdge, edgeDetail, behindDetail, releaseSeconds, ...rest } = d ?? {};
  // Anciens réglages communs : base des niveaux qui ne les ont pas.
  const base: TierDraw = { ...TIER_DRAW_DEFAULTS };
  for (const [k, v] of Object.entries({ spread, sortIntervalMs, coneFull, coneEdge, edgeDetail, behindDetail, releaseSeconds })) if (typeof v === 'number') base[k as keyof TierDraw] = v;
  const out: SplatLodDef = { ...DEFAULT_SPLAT_LOD, ...rest, tiers: DEFAULT_SPLAT_TIERS.map((t) => ({ ...t, ...base })) };
  if (tiers?.length) {
    out.tiers = tiers.map((t, i) => ({ id: `niveau-${i + 1}`, name: `Niveau ${i + 1}`, budget: 1, minPixels: 1, ...base, ...t }) as SplatTier);
  } else if (desktop || mobile) {
    const dk = { budget: 2.5, minPixels: 1, memory: 16.8, ...desktop };
    const mb = { budget: 1.2, minPixels: 2, memory: 6.3, ...mobile };
    out.tiers = [
      { id: 'ordinateur', name: 'Ordinateur', budget: dk.budget, minPixels: dk.minPixels, ...(dk.resolution ? { resolution: dk.resolution } : {}), ...base },
      { id: 'mobile', name: 'Mobile', budget: mb.budget, minPixels: mb.minPixels, ...(mb.resolution ? { resolution: mb.resolution } : {}), ...base },
    ];
    out.startDesktop = 'ordinateur';
    out.startMobile = 'mobile';
    out.memoryDesktop = dk.memory;
    out.memoryMobile = mb.memory;
  }
  return out;
}
/** Position du niveau de départ (inconnu : premier niveau sur ordinateur, dernier sur mobile). */
export function startTierIndex(def: SplatLodDef, mobile: boolean): number {
  const i = def.tiers.findIndex((t) => t.id === (mobile ? def.startMobile : def.startDesktop));
  return i >= 0 ? i : mobile ? def.tiers.length - 1 : 0;
}

export const isTiled = (o: SceneObject): o is TiledObject => o.type === 'tiled';
export const isSplat = (o: SceneObject): o is SplatObject => o.type === 'splat';
export const isGlb = (o: SceneObject): o is GlbObject => !isTiled(o) && !isSplat(o);

// ---- Ancien format (rôles) -----------------------------------------------------------

type LegacyRole = 'context' | 'clay' | 'clay-cut' | 'cut-fill' | 'scan';
interface LegacyScene {
  assets?: { reference?: { id: string }; items?: { id: string; url: string; role: LegacyRole; optional?: boolean }[]; decoders?: { basisTranscoderPath: string } };
  scan?: { manifest: string; maxLevel: number; budgetMB: { mobile: number; desktop: number }; lodBias: number; downgradeDelayMs: number };
  scanTransform?: { matrix: number[] };
}

/** Matériaux équivalents aux anciens rôles (rendu identique). */
export const LEGACY_MATERIALS: Record<string, MaterialDef> = {
  clay: { unlit: true, grade: 'clay', mist: true },
  'clay-coupe': { unlit: true, grade: 'clay', mist: true, cutaway: true, doubleSided: true },
  remplissage: { unlit: true, fill: 'coupe', mist: true },
  scan: { unlit: true, grade: 'scan', mist: false, cutaway: true },
};

const ROLE_MATERIAL: Record<Exclude<LegacyRole, 'scan'>, string> = {
  context: 'clay',
  clay: 'clay',
  'clay-cut': 'clay-coupe',
  'cut-fill': 'remplissage',
};

/** Convertit l'ancien format en objets + matériaux (le rendu ne change pas). */
export function fromLegacy(raw: LegacyScene): SceneModel {
  const items = raw.assets?.items ?? [];
  const refId = raw.assets?.reference?.id;
  const objects: SceneObject[] = items
    .filter((it) => it.role !== 'scan')
    .map((it) => {
      const role = it.role as Exclude<LegacyRole, 'scan'>;
      // Anciennes règles : le sol est au plan, aux vues et à la mini-carte ; la tranche
      // au plan et à la mini-carte ; la maquette découpée aux vues de la carte.
      const map: MapFlags = {};
      if (it.id === 'sol' || role === 'cut-fill') Object.assign(map, { plan: true, minimap: true });
      if (it.id === 'sol' || role === 'clay-cut') map.views = true;
      return {
        id: it.id,
        name: it.id,
        file: it.url,
        material: ROLE_MATERIAL[role] ?? 'clay',
        merge: role !== 'context',
        ...(it.optional ? { optional: true } : {}),
        ...(it.id === refId ? { reference: true } : {}),
        ...(Object.keys(map).length ? { map } : {}),
      };
    });
  if (raw.scan && raw.scanTransform) {
    const { manifest, maxLevel, budgetMB, lodBias, downgradeDelayMs } = raw.scan;
    objects.push({
      id: 'scan',
      name: 'scan',
      type: 'tiled',
      manifest,
      transform: raw.scanTransform.matrix,
      lod: { maxLevel, budgetMB, lodBias, downgradeDelayMs },
      material: 'scan',
      map: { views: true },
    });
  }
  return { objects, materials: { ...LEGACY_MATERIALS }, decoders: raw.assets?.decoders ?? { basisTranscoderPath: '/libs/basis/' } };
}

/** Modèle de scène, quel que soit le format de scene.json (nouveau ou ancien). */
export function normalizeScene(raw: Partial<SceneModel> & LegacyScene): SceneModel {
  if (Array.isArray(raw.objects)) {
    return { objects: raw.objects, materials: raw.materials ?? {}, decoders: raw.decoders ?? { basisTranscoderPath: '/libs/basis/' }, lighting: raw.lighting, renderMode: raw.renderMode, navigation: raw.navigation, geo: raw.geo, splatLod: raw.splatLod, vectors: raw.vectors };
  }
  return fromLegacy(raw);
}
