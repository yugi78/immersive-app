/**
 * Design de l'interface publique (content.json → design), en trois niveaux :
 *
 *   STYLES      couleurs, arrondis et polices nommés (« Noir », « Bouton »…), partagés
 *   COMPOSANTS  modèles réutilisés (bouton sombre, bandeau, point…) : fond, texte/icône,
 *               arrondi, police → des styles ; changer un style change ses composants
 *   ÉLÉMENTS    chaque élément réel de l'interface (data-ui), rangé par ÉCRAN : son
 *               composant, son texte, son icône, son décalage (desktop / mobile)
 *
 * Rendu : des variables CSS (--pv-c-<couleur>, --pv-r-<arrondi>, --cmp-*) et des règles
 * injectées dans la page ; sans réglage, l'interface est identique à sa version d'origine.
 */

export interface DesignColor {
  id: string;
  name: string;
  /** #rrggbb */
  value: string;
}
export interface DesignRadius {
  id: string;
  name: string;
  /** px ; 999 : pilule (bords entièrement arrondis). */
  value: number;
}
export interface DesignFont {
  id: string;
  name: string;
  /** Famille CSS (nom de la police). */
  family: string;
  /** Fichier woff2 (adresse du site) ; '' : police fournie avec l'application. */
  src: string;
}
export type ComponentKind = 'button' | 'panel' | 'thumb' | 'text' | 'point';
export interface DesignComponent {
  name: string;
  kind: ComponentKind;
  /** Couleur de fond (id), ou '' : aucune. Point : couleur du point. */
  bg: string;
  /** Couleur du texte et des icônes (id). Point : couleur du point actif. */
  fg: string;
  /** Arrondi (id). */
  radius: string;
  /** Police (id) ; absente ou '' : celle de l'interface. */
  font?: string;
}
/** Décalage d'un élément depuis sa place d'origine, en px [x, y]. */
export type Offset = [number, number];
export interface DesignElement {
  /** Composant (id) ; absent : celui d'origine. */
  component?: string;
  /** Texte affiché ; absent : celui d'origine. */
  label?: string;
  /** Icône (balisage SVG) ; absente : celle d'origine. */
  icon?: string;
  /** Bouton « Au sol » : icône du bonhomme attrapé, titre et consigne de sa bulle d'aide. */
  grabIcon?: string;
  bubbleTitle?: string;
  bubbleHint?: string;
  /** false : bulle d'aide sans contour noir. */
  bubbleBorder?: boolean;
  /** Flèche du point de focus : taille et contour blanc, en px à l'écran. */
  arrowSize?: number;
  arrowOutline?: number;
  /** Décalage en écran large et en mobile. */
  offset?: { desktop?: Offset; mobile?: Offset };
  /** Forme d'un bouton de barre, en écran large et en mobile ; absente : celle d'origine. */
  shape?: { desktop?: ButtonShape; mobile?: ButtonShape };
  /** Bouton carte : forme propre à un écran (mini-carte possible) ; prime sur `shape`. */
  shapeBy?: Partial<Record<BarScreen, { desktop?: MapShape; mobile?: MapShape }>>;
  /** Bouton en placement libre : centre du bouton en % de l'écran [x, y], par appareil. */
  pos?: { desktop?: [number, number]; mobile?: [number, number] };
}
/** Forme d'un bouton : pilule (texte et icône), texte seul, ou rond (icône seule). */
export type ButtonShape = 'pill' | 'text' | 'round';
/** Formes du bouton carte : celles d'un bouton, ou la mini-carte elle-même. */
export type MapShape = ButtonShape | 'minimap';
export const BUTTON_SHAPES: { id: ButtonShape; name: string }[] = [
  { id: 'pill', name: 'Pilule : texte et icône' },
  { id: 'text', name: 'Texte seul' },
  { id: 'round', name: 'Rond : icône seule' },
];
/** Icône de la bibliothèque du PROJET (jamais partagée avec un autre projet). */
export interface DesignIcon {
  id: string;
  name: string;
  /** Balisage SVG. */
  svg: string;
}
/** Boutons d'une barre d'écran : actions disponibles. */
export type BarAction = 'tour' | 'motion' | 'map' | 'collection' | 'exit' | 'pause' | 'about' | 'share' | 'tourpause' | 'orbit' | 'back' | 'walk' | 'mapback';
export const BAR_ACTIONS: { id: BarAction; name: string; hint: string; screens?: BarScreen[] }[] = [
  { id: 'tour', name: 'Visite guidée', hint: 'Lance la visite guidée', screens: ['exterior', 'walk', 'motion', 'map', 'collection', 'about'] },
  { id: 'motion', name: 'Parcours animé', hint: 'Lance le parcours animé (s’il est activé)', screens: ['exterior', 'walk', 'tour', 'map', 'collection', 'about'] },
  { id: 'map', name: 'Carte', hint: 'Ouvre la carte interactive (la mini-carte, elle, se coche dans « Panneaux »)', screens: ['exterior', 'walk', 'motion', 'tour', 'collection', 'about'] },
  { id: 'collection', name: 'Collection', hint: 'Ouvre la collection', screens: ['exterior', 'walk', 'motion', 'tour', 'map', 'about'] },
  { id: 'about', name: 'À propos', hint: 'Ouvre les crédits', screens: ['exterior', 'walk', 'motion', 'tour', 'map', 'collection'] },
  { id: 'exit', name: 'Sortie (monument)', hint: 'Revient à la vue extérieure', screens: ['motion', 'tour', 'map', 'collection', 'about'] },
  { id: 'pause', name: 'Pause / lecture du parcours', hint: 'Met en pause le parcours animé, ou le relance', screens: ['motion'] },
  { id: 'tourpause', name: 'Pause / lecture de la visite', hint: 'Met en pause la visite guidée', screens: ['tour'] },
  { id: 'share', name: 'Partager', hint: 'Partage le lien de l’œuvre', screens: ['tour'] },
  { id: 'orbit', name: 'Observer', hint: 'Visite : tourner autour de l’œuvre ; parcours : regarder autour (le parcours s’arrête)', screens: ['tour', 'motion'] },
  { id: 'back', name: 'Retour au parcours', hint: 'Revient au parcours animé, là où on l’avait quitté pour l’œuvre', screens: ['tour'] },
  { id: 'mapback', name: 'Lancer / Retour à la visite', hint: 'Ferme la carte et lance la visite guidée, ou y revient', screens: ['map'] },
  { id: 'walk', name: 'Au sol / Vue aérienne', hint: 'Déplacement au sol dans les zones de marche (affiché s’il y en a) ; pendant la marche : retour à la vue aérienne', screens: ['exterior', 'walk', 'map', 'collection', 'about'] },
];
/** Groupes d'une barre (de gauche à droite), et placement libre (n'importe où à l'écran). */
export type BarGroup = 'left' | 'center' | 'right' | 'free';
export const BAR_GROUPS: BarGroup[] = ['left', 'center', 'right', 'free'];
/** Placement libre par défaut : centre de l'écran, un peu au-dessus. */
export const DEFAULT_FREE_POS: [number, number] = [50, 45];
/** Élément du design → bouton de barre correspondant (placement libre, réglages). */
const ELEMENT_ITEM: Record<string, BarAction> = {
  go: 'tour',
  motiongo: 'motion',
  motiongo2: 'motion',
  map: 'map',
  collection: 'collection',
  aboutgo: 'about',
  home: 'exit',
  mpause: 'pause',
  pause: 'tourpause',
  share: 'share',
  orbit: 'orbit',
  back: 'back',
  walk: 'walk',
  walkback: 'walk',
  mapback: 'mapback',
};
/**
 * Placement libre d'origine de certains boutons (centre en % [x, y]) : le monument en haut
 * à droite du parcours et de la visite.
 */
const DEFAULT_POS: Record<string, { desktop: [number, number]; mobile: [number, number] }> = {
  home: { desktop: [94.6, 7.6], mobile: [88.5, 6.8] },
};
/** Position libre d'un élément : la sienne, sinon celle d'origine, sinon le centre de l'écran. */
export const freePosOf = (d: Pick<DesignConfig, 'elements'>, elementId: string, device: 'desktop' | 'mobile'): [number, number] =>
  d.elements[elementId]?.pos?.[device] ?? DEFAULT_POS[elementId]?.[device] ?? DEFAULT_FREE_POS;
/** Écrans où la mini-carte peut s'afficher. */
export type MinimapScreen = 'tour' | 'motion' | 'exterior' | 'walk';
/** Panneaux de l'interface, par écran : mini-carte « Plans », bandeau des œuvres (réintroductible). */
export interface DesignPanels {
  minimap: MinimapScreen[];
  strip: 'tour'[];
}
/** Caméra de capture de la mini-carte (orthogonale) : point visé, orientation, largeur cadrée. */
export interface MinimapCamera {
  target: [number, number, number];
  /** Orientation autour de la verticale (degrés). */
  azimuth: number;
  /** Hauteur du regard (degrés) : 90 vue de dessus, ~35 isométrique. */
  elevation: number;
  /** Largeur cadrée (m). */
  width: number;
}
/** Mini-carte : titre, bouton d'agrandissement (ouvre la carte), points des œuvres, couleurs. */
export interface MinimapDesign {
  /** Texte au-dessus du plan ; vide : pas de titre. */
  title: string;
  /** Bouton d'agrandissement (ouvre la carte) ; son icône : élément « mapexpand ». */
  expand: boolean;
  /** Points des œuvres sur le plan (sinon la position de la caméra seule). */
  works: boolean;
  /** Plan en négatif (effet « rayon X ») ; sinon couleurs d'origine. */
  invert: boolean;
  /** Part de l'image montrée autour de la caméra (1 : toute l'image ; 0,25 : un quart de sa largeur). */
  zoom: number;
  /** Carte qui tourne avec la caméra, direction toujours vers le haut (absent : oui). */
  rotate?: boolean;
  /** Rond « N » au bord, vers le nord (absent : affiché). */
  north?: boolean;
  /** Coordonnées GPS de la caméra, en direct (absent : affichées) ; un clic les copie. */
  coords?: boolean;
  /** Couleur des coordonnées (#rrggbb ; absent : blanc atténué). */
  coordsColor?: string;
  /** Caméra de la capture (onglet Mini-carte). */
  camera?: MinimapCamera;
  /** Objets de l'outliner dans la capture (absent : tous) ; « ign » : la carte IGN. */
  objects?: string[];
  /** Image capturée et son calage (matrice vue × projection de la caméra de capture). */
  image?: string;
  matrix?: number[];
}
export const DEFAULT_MINIMAP: MinimapDesign = { title: 'Plans', expand: true, works: true, invert: true, zoom: 1 };
export const elementBarItem = (elementId: string): BarItem | null =>
  elementId.startsWith('btn-') ? (`btn:${elementId.slice(4)}` as BarItem) : (ELEMENT_ITEM[elementId] ?? null);
/** Bouton d'une barre : une action prédéfinie, ou un bouton créé dans le back-office (`btn:<id>`). */
export type BarItem = BarAction | `btn:${string}`;
/** Barre du bas d'un écran : groupe centré, et bouton d'angle (en bas à droite). */
export interface BarConfig {
  left: BarItem[];
  center: BarItem[];
  right: BarItem[];
  /** Placés librement (position de chacun : élément du design, `pos`). */
  free: BarItem[];
  corner: BarItem | null;
  /** En haut à droite (place de « à propos ») : le monument du parcours et de la visite. */
  top: BarItem | null;
  /**
   * Zone du bas en compartiments (onglet Interface › Disposition) : quand présente, elle
   * remplace gauche / centre / droite / angle (alors vides). Absente : compartiments déduits
   * de ces groupes (voir barCells).
   */
  cells?: BarCell[];
  /** Disposition propre au mobile (absente : la même que sur écran large). */
  cellsMobile?: BarCell[];
  /** Zone partielle : largeur (% de l'écran, marges ôtées) et position. Absente : toute la largeur. */
  zone?: { w: number; x: CellAlign };
}
/** Alignement d'un compartiment dans sa zone : à gauche, au centre, à droite. */
export type CellAlign = 'start' | 'center' | 'end';
/** Compartiment de la zone du bas : ses boutons, son alignement, sa position verticale. */
export interface BarCell {
  items: BarItem[];
  align: CellAlign;
  /** Dans la hauteur de la zone (absent : en bas). */
  v?: 'bottom' | 'middle' | 'top';
  /** Rangée : 2 = au-dessus de la rangée du bas, dans la même colonne (absent : 1). */
  row?: 2;
}
/** Compartiments de la zone du bas : ceux enregistrés, sinon déduits des anciens groupes. */
export function barCells(b: Partial<BarConfig>, mobile = false): BarCell[] {
  if (mobile && b.cellsMobile?.length) return b.cellsMobile;
  if (b.cells?.length) return b.cells;
  return [
    { items: [...(b.left ?? [])], align: 'start' },
    { items: [...(b.center ?? [])], align: 'center' },
    { items: [...(b.right ?? []), ...(b.corner ? [b.corner] : [])], align: 'end' },
  ];
}
/** Barre avec ses compartiments : les anciens groupes sont vidés (pas de doublon). */
export const withCells = (b: BarConfig, cells: BarCell[]): BarConfig => ({ ...b, cells, left: [], center: [], right: [], corner: null });
/** Destination d'un bouton créé dans le back-office. */
export type ButtonTargetKind = 'tour' | 'motion' | 'map' | 'collection' | 'exit' | 'about' | 'pause' | 'work' | 'sheet' | 'url';
export const BUTTON_TARGETS: { id: ButtonTargetKind; name: string }[] = [
  { id: 'tour', name: 'Lancer la visite guidée' },
  { id: 'work', name: 'Visiter une œuvre (visite guidée)' },
  { id: 'sheet', name: 'Ouvrir la fiche d’une œuvre (sans quitter l’écran)' },
  { id: 'motion', name: 'Lancer le parcours animé' },
  { id: 'pause', name: 'Pause / lecture du parcours animé' },
  { id: 'map', name: 'Ouvrir la carte' },
  { id: 'collection', name: 'Ouvrir la collection' },
  { id: 'about', name: 'Ouvrir « À propos »' },
  { id: 'exit', name: 'Revenir à la vue extérieure' },
  { id: 'url', name: 'Ouvrir une adresse (lien)' },
];
export interface ButtonTarget {
  kind: ButtonTargetKind;
  /** Œuvre (index) : visiter, ouvrir sa fiche. */
  work?: number;
  /** Adresse : https://…, mailto:…, tel:… */
  url?: string;
  /** Adresse ouverte dans un nouvel onglet. */
  newTab?: boolean;
}
/** Bouton créé dans le back-office : texte, forme, destination ; apparence : élément `btn-<id>`. */
export interface CustomButton {
  id: string;
  label: string;
  /** Forme par défaut (pilule ou rond) ; par appareil : élément `btn-<id>`. */
  shape: 'pill' | 'round';
  target: ButtonTarget;
}
/** Adresse autorisée pour un bouton (pas de javascript:). */
export const safeLink = (u: string | undefined) => (u && /^(https?:\/\/|mailto:|tel:|\/)[^\s"'<>]{0,500}$/i.test(u) ? u : '');
/** Écrans dont la barre se compose dans le back-office (tous ceux de l'expérience). */
export type BarScreen = 'exterior' | 'walk' | 'motion' | 'tour' | 'map' | 'collection' | 'about';
export const BAR_SCREENS: BarScreen[] = ['exterior', 'walk', 'motion', 'tour', 'map', 'collection', 'about'];
export const isBarScreen = (s: string): s is BarScreen => (BAR_SCREENS as string[]).includes(s);
/** Boutons d'une barre, tous groupes confondus (angle compris). */
export const barItems = (b: Partial<BarConfig>) => [
  ...(b.left ?? []),
  ...(b.center ?? []),
  ...(b.right ?? []),
  ...(b.free ?? []),
  ...(b.corner ? [b.corner] : []),
  ...(b.top ? [b.top] : []),
  ...(b.cells ?? []).flatMap((c) => c.items),
  ...(b.cellsMobile ?? []).flatMap((c) => c.items),
];
export interface DesignConfig {
  colors: DesignColor[];
  radii: DesignRadius[];
  fonts: DesignFont[];
  /** Police de l'interface (id). */
  font: string;
  components: Record<string, DesignComponent>;
  elements: Record<string, DesignElement>;
  /** Bibliothèque d'icônes du projet (imports, icônes propres au projet). */
  icons: DesignIcon[];
  /** Boutons de chaque écran. */
  bars: Record<BarScreen, BarConfig>;
  /** Boutons créés dans le back-office (placés dans les barres). */
  buttons: CustomButton[];
  /** Panneaux affichés (mini-carte, bandeau) selon l'écran. */
  panels: DesignPanels;
  /** Contenu de la mini-carte. */
  minimap: MinimapDesign;
  /** Boutons de la carte entrés dans ses compartiments (reprise faite une fois). */
  mapBar?: boolean;
}

/** Écrans de l'interface publique (onglets de l'onglet Interface). */
export type ScreenId = 'start' | 'exterior' | 'walk' | 'tour' | 'motion' | 'zones' | 'map' | 'collection' | 'about' | 'minimap';
export const SCREENS: { id: ScreenId; name: string; hint: string }[] = [
  { id: 'start', name: 'Démarrage', hint: 'Écran affiché avant l’expérience : titre, description, bouton' },
  { id: 'exterior', name: 'Vue extérieure', hint: 'Orbite autour du monument : barre de départ, points des œuvres' },
  { id: 'walk', name: 'Visite à pied', hint: 'Vue au sol : boutons et mini-carte (l’aperçu passe au sol)' },
  { id: 'tour', name: 'Visite guidée', hint: 'Œuvres, points d’intérêt, bandeau, commandes' },
  { id: 'motion', name: 'Parcours animé', hint: 'Plans de caméra enchaînés (réglés dans Expérience › Modes)' },
  { id: 'zones', name: 'Parcours de visite', hint: 'Menu des zones du parcours (au moins deux zones)' },
  { id: 'map', name: 'Carte', hint: 'Carte interactive, points de vue, mini-carte' },
  { id: 'collection', name: 'Collection', hint: 'Grille de toutes les œuvres' },
  { id: 'about', name: 'À propos', hint: 'Crédits' },
  { id: 'minimap', name: 'Mini-carte', hint: 'Image de la mini-carte, capturée par sa caméra (de dessus ou isométrique) : l’aperçu montre sa vue' },
];

/**
 * Lien d'un élément avec une œuvre : un clic dessus ouvre la fiche de cette œuvre.
 * 'current' : l'œuvre affichée ; 'index' : data-work de l'élément ; 'spot' : point
 * d'intérêt (data-spot) de l'œuvre affichée.
 */
export type WorkLink = 'current' | 'index' | 'spot';
export interface UiElementDef {
  id: string;
  name: string;
  kind: ComponentKind;
  component: string;
  screens: ScreenId[];
  label?: string;
  hint?: string;
  /** L'icône peut être changée. */
  icon?: boolean;
  /** Position calculée par l'application (points projetés) : pas de déplacement. */
  fixed?: boolean;
  work?: WorkLink;
  /** Section de la fiche d'œuvre à ouvrir (infos, points…). */
  workTab?: string;
  /** Sélecteur dans l'interface (éléments créés dans le back-office). */
  selector?: string;
  /** Bouton de barre : sa forme se choisit (écran large, mobile). */
  shape?: boolean;
}

/** Éléments réglables de l'interface publique (data-ui dans le DOM). */
export const UI_ELEMENTS: UiElementDef[] = [
  // Démarrage
  { id: 'splashtitle', name: 'Titre', kind: 'text', component: 'titre', screens: ['start'] },
  { id: 'splashdesc', name: 'Description', kind: 'text', component: 'legende', screens: ['start'] },
  { id: 'splashbtn', name: 'Bouton « Entrer »', kind: 'button', component: 'bouton-clair', screens: ['start'], hint: 'Son texte se règle plus haut' },
  // Vue extérieure
  { id: 'go', name: 'Bouton « Visite guidée »', kind: 'button', component: 'bouton-sombre', label: 'Visite guidée', screens: ['exterior', 'motion'], icon: true, shape: true },
  { id: 'map', name: 'Bouton carte / mini-carte', kind: 'button', component: 'bouton-sombre', screens: ['exterior', 'walk', 'tour', 'motion'], icon: true, shape: true, hint: 'Sa forme, par écran : un bouton, ou la mini-carte (onglet Mini-carte pour son image)' },
  { id: 'collection', name: 'Bouton collection', kind: 'button', component: 'bouton-sombre', label: 'Collection', screens: ['exterior', 'tour', 'motion', 'map', 'about'], icon: true, shape: true },
  { id: 'about', name: 'Lien « à propos »', kind: 'button', component: 'texte', label: 'à propos', screens: ['exterior'] },
  { id: 'motiongo', name: 'Bouton « Parcours animé »', kind: 'button', component: 'bouton-sombre', label: 'Parcours animé', screens: ['exterior', 'tour'], icon: true, shape: true, hint: 'Affiché si le parcours animé est activé ; avec plusieurs zones, ouvre le menu des zones. Sur une œuvre ouverte depuis la vue extérieure, il remplace « Retour à la visite »' },
  { id: 'timeline', name: 'Timeline du parcours (frise en visite)', kind: 'point', component: 'piste', screens: ['motion', 'tour'], hint: 'Panneau (fond), avancement et tirette (couleur du point)' },
  { id: 'tlmarker', name: 'Pastilles de la timeline', kind: 'point', component: 'point', screens: ['motion', 'tour'], fixed: true, hint: 'Leur place se règle dans la liste « Pastilles de la timeline », ou en les glissant dans l’aperçu' },
  { id: 'lookresume', name: 'Bouton reprendre le parcours', kind: 'button', component: 'bouton-clair', screens: ['motion'], icon: true, hint: 'Après un geste (regard libre) ; reprise auto au bout du délai' },
  { id: 'mpause', name: 'Bouton pause (barre)', kind: 'button', component: 'bouton-sombre', screens: ['motion'], label: 'Pause', shape: true, hint: 'Si vous l’ajoutez aux boutons de l’écran' },
  { id: 'aboutgo', name: 'Bouton « À propos » (barre)', kind: 'button', component: 'bouton-sombre', label: 'À propos', screens: ['exterior', 'motion', 'tour', 'map', 'collection', 'about'], icon: true, shape: true, hint: 'Si vous l’ajoutez aux boutons de l’écran' },
  { id: 'walk', name: 'Bouton « Au sol »', kind: 'button', component: 'bouton-sombre', label: 'Au sol', screens: ['exterior'], icon: true, shape: true, hint: 'Affiché s’il y a des zones de marche (onglet Scène) ; on peut aussi en glisser le bonhomme sur le sol' },
  { id: 'walkback', name: 'Bouton « Vue aérienne »', kind: 'button', component: 'bouton-sombre', label: 'Vue aérienne', screens: ['walk'], icon: true, shape: true, hint: 'Pendant la marche : remonte à la vue aérienne' },
  { id: 'motiongo2', name: 'Bouton « Parcours animé » (visite)', kind: 'button', component: 'bouton-sombre', label: 'Parcours animé', screens: ['tour'], icon: true, shape: true, hint: 'Si vous l’ajoutez aux boutons de l’écran' },
  { id: 'back', name: 'Bouton « Retour à la visite » (vers le parcours)', kind: 'button', component: 'bouton-clair', label: 'Retour à la visite', screens: ['tour'], icon: true, shape: true, hint: 'Revient au parcours animé, là où on l’avait quitté' },
  { id: 'zonesbtn', name: 'Bouton des zones (timeline)', kind: 'button', component: 'bouton-sombre', screens: ['motion', 'tour'], icon: true, hint: 'À gauche de la timeline : ouvre le menu « Parcours de visite » (au moins deux zones ; sur une œuvre, seulement si on vient du parcours)' },
  { id: 'tlpause', name: 'Bouton pause de la timeline', kind: 'button', component: 'bouton-clair', screens: ['motion', 'tour'], hint: 'Parcours : met le parcours en pause ; visite : l’animation de l’œuvre' },
  { id: 'focusarrow', name: 'Flèche du point de focus', kind: 'point', component: 'point', screens: ['exterior'], icon: true, fixed: true, hint: 'Posée à plat là où l’on clique sur la scène, le temps que la caméra arrive (Expérience › Vue extérieure pour l’activer)' },
  { id: 'extdot', name: 'Points des œuvres', kind: 'point', component: 'point', screens: ['exterior', 'motion'], fixed: true, work: 'index', workTab: 'infos', hint: 'Sur le monument, là où l’œuvre est visible ; pendant le parcours, son nom au survol (écran large) et sa fiche au clic' },
  // Visite guidée
  { id: 'title', name: 'Titre de l’œuvre', kind: 'text', component: 'titre', screens: ['tour'], work: 'current', workTab: 'infos' },
  { id: 'author', name: 'Auteur', kind: 'text', component: 'legende', screens: ['tour'], work: 'current', workTab: 'infos' },
  { id: 'more', name: 'Bouton « Découvrir »', kind: 'button', component: 'bouton-clair', label: 'Découvrir', screens: ['tour'], icon: true },
  { id: 'info', name: 'Fiche « Découvrir »', kind: 'text', component: 'legende', screens: ['tour'], work: 'current', workTab: 'contenu' },
  { id: 'spot', name: 'Points d’intérêt', kind: 'point', component: 'point', screens: ['tour'], fixed: true, work: 'spot', workTab: 'points' },
  { id: 'spottext', name: 'Texte des points d’intérêt', kind: 'text', component: 'legende', screens: ['tour'], fixed: true, work: 'current', workTab: 'points' },
  { id: 'arrows', name: 'Flèches œuvre précédente / suivante', kind: 'button', component: 'texte', screens: ['tour'] },
  { id: 'share', name: 'Bouton « Partager »', kind: 'button', component: 'bouton-sombre', label: 'Partager', screens: ['tour'], icon: true, shape: true },
  { id: 'pause', name: 'Bouton pause', kind: 'button', component: 'bouton-clair', screens: ['tour'], shape: true },
  { id: 'orbit', name: 'Bouton « Observer »', kind: 'button', component: 'bouton-sombre', label: 'Observer', screens: ['tour', 'motion'], icon: true, shape: true, hint: 'Visite : tourner autour de l’œuvre ; parcours : regarder autour' },
  { id: 'home', name: 'Bouton de sortie (monument)', kind: 'button', component: 'bouton-sombre', screens: ['tour', 'map', 'motion'], icon: true, shape: true, hint: 'Retour à la vue extérieure ; son icône se règle ici pour tous les écrans' },
  { id: 'resume', name: 'Bouton reprendre la visite', kind: 'button', component: 'bouton-clair', screens: ['tour'], icon: true },
  { id: 'strip', name: 'Bandeau des œuvres', kind: 'panel', component: 'bandeau', screens: ['tour'] },
  { id: 'thumb', name: 'Vignettes du bandeau', kind: 'thumb', component: 'vignette', screens: ['tour'], work: 'index', workTab: 'infos' },
  { id: 'minimap', name: 'Cadre de la mini-carte', kind: 'panel', component: 'bandeau', screens: ['minimap'], hint: 'Fond et arrondi de la mini-carte, sur tous les écrans (sur un écran, elle se sélectionne comme le bouton carte)' },
  { id: 'mapexpand', name: 'Bouton d’agrandissement de la mini-carte', kind: 'button', component: 'bouton-sombre', screens: ['minimap'], icon: true, hint: 'Ouvre la carte ; il s’affiche ou se retire plus haut' },
  { id: 'close', name: 'Boutons fermer', kind: 'button', component: 'bouton-clair', screens: ['tour', 'zones', 'collection', 'about'], icon: true },
  // Carte
  { id: 'maptitle', name: 'Titre et consigne', kind: 'text', component: 'legende', screens: ['map'] },
  { id: 'mapcard', name: 'Encart d’une œuvre', kind: 'panel', component: 'encart', screens: ['map'] },
  { id: 'mapgo', name: 'Bouton « Voir l’œuvre »', kind: 'button', component: 'bouton-clair', label: 'Voir l’œuvre', screens: ['map'], icon: true },
  { id: 'mapback', name: 'Bouton « Lancer / Retour à la visite »', kind: 'button', component: 'bouton-sombre', screens: ['map'], icon: true, shape: true, hint: 'Texte selon la visite : « Lancer la visite » ou « Retour à la visite »' },
  { id: 'mapdot', name: 'Points des œuvres', kind: 'point', component: 'point', screens: ['map'], fixed: true, work: 'index', workTab: 'infos' },
  // Collection
  { id: 'collpanel', name: 'Fenêtre Collection', kind: 'panel', component: 'menu', screens: ['collection'] },
  { id: 'card', name: 'Cartes des œuvres', kind: 'thumb', component: 'carte-menu', screens: ['collection'], work: 'index', workTab: 'infos' },
  // Parcours de visite (menu des zones)
  { id: 'zonepanel', name: 'Fenêtre « Parcours de visite »', kind: 'panel', component: 'menu', screens: ['zones'] },
  { id: 'zonetitle', name: 'Titre « Parcours de visite »', kind: 'text', component: 'legende', label: 'Parcours de visite', screens: ['zones'] },
  { id: 'zonecard', name: 'Cartes des zones', kind: 'thumb', component: 'carte-menu', screens: ['zones'], hint: 'Image et nom de chaque zone (Expérience › Modes › Parcours animé)' },
  // À propos
  { id: 'abouttext', name: 'Texte des crédits', kind: 'text', component: 'legende', screens: ['about'] },
];

export const DEFAULT_FONT: DesignFont = { id: 'mona-sans', name: 'Mona Sans', family: 'Mona Sans', src: '' };

export const DEFAULT_DESIGN: DesignConfig = {
  colors: [
    { id: 'noir', name: 'Noir', value: '#000000' },
    { id: 'blanc', name: 'Blanc', value: '#ffffff' },
  ],
  radii: [
    { id: 'bouton', name: 'Bouton', value: 999 },
    { id: 'carte', name: 'Carte', value: 14 },
    { id: 'bandeau', name: 'Bandeau', value: 12 },
    { id: 'petit', name: 'Petit', value: 9 },
    { id: 'menu', name: 'Menu', value: 28 },
    { id: 'carte-menu', name: 'Carte de menu', value: 20 },
  ],
  fonts: [DEFAULT_FONT],
  font: DEFAULT_FONT.id,
  components: {
    'bouton-sombre': { name: 'Bouton sombre', kind: 'button', bg: 'noir', fg: 'blanc', radius: 'bouton' },
    'bouton-clair': { name: 'Bouton clair', kind: 'button', bg: 'blanc', fg: 'noir', radius: 'bouton' },
    texte: { name: 'Lien texte', kind: 'button', bg: '', fg: 'blanc', radius: 'bouton' },
    bandeau: { name: 'Bandeau', kind: 'panel', bg: 'noir', fg: 'blanc', radius: 'bandeau' },
    encart: { name: 'Encart', kind: 'panel', bg: 'noir', fg: 'blanc', radius: 'carte' },
    vignette: { name: 'Vignette', kind: 'thumb', bg: '', fg: 'blanc', radius: 'petit' },
    'carte-oeuvre': { name: 'Carte d’œuvre', kind: 'thumb', bg: '', fg: 'blanc', radius: 'bandeau' },
    menu: { name: 'Menu (collection, zones)', kind: 'panel', bg: 'noir', fg: 'blanc', radius: 'menu' },
    'carte-menu': { name: 'Carte de menu', kind: 'thumb', bg: '', fg: 'blanc', radius: 'carte-menu' },
    titre: { name: 'Titre', kind: 'text', bg: '', fg: 'blanc', radius: 'bouton' },
    legende: { name: 'Texte courant', kind: 'text', bg: '', fg: 'blanc', radius: 'bouton' },
    point: { name: 'Point', kind: 'point', bg: 'noir', fg: 'blanc', radius: 'bouton' },
    piste: { name: 'Piste de timeline', kind: 'point', bg: 'noir', fg: 'blanc', radius: 'bouton' },
  },
  elements: {},
  icons: [],
  bars: {
    // La visite commence par le parcours ; les œuvres s'ouvrent depuis ses points et pastilles.
    // « Au sol » : seulement si le projet a des zones de marche.
    exterior: { left: [], center: ['map', 'motion', 'walk', 'collection'], right: [], free: [], corner: null, top: null },
    // Au sol : retour à la vue aérienne.
    walk: { left: [], center: ['walk'], right: [], free: [], corner: null, top: null },
    // Parcours et visite : boutons de part et d'autre de la timeline / frise, monument en haut
    // à droite (place de « à propos »). La carte : mini-carte (écran large), bouton (mobile).
    motion: { left: [], center: [], right: ['collection', 'orbit'], free: [], corner: null, top: 'exit' },
    tour: { left: ['back'], center: [], right: ['collection', 'orbit'], free: [], corner: null, top: 'exit' },
    // Carte : « Lancer / Retour à la visite » et le monument, en bas à droite.
    map: { left: [], center: [], right: ['mapback', 'exit'], free: [], corner: null, top: null },
    collection: { left: [], center: [], right: [], free: [], corner: null, top: null },
    about: { left: [], center: [], right: [], free: [], corner: null, top: null },
  },
  buttons: [],
  panels: { minimap: ['motion'], strip: [] },
  minimap: DEFAULT_MINIMAP,
};

/** Élément d'un bouton créé dans le back-office. */
export const buttonElementId = (id: string) => `btn-${id}`;
/** Éléments de l'interface : ceux de l'application, et les boutons créés dans le back-office. */
export function uiElements(d: Pick<DesignConfig, 'buttons' | 'bars'> | undefined): UiElementDef[] {
  const extra = (d?.buttons ?? []).map((b): UiElementDef => {
    const item: BarItem = `btn:${b.id}`;
    const screens = BAR_SCREENS.filter((sc) => d!.bars[sc] && barItems(d!.bars[sc]).includes(item));
    return {
      id: buttonElementId(b.id),
      name: `Bouton « ${b.label || 'sans texte'} »`,
      kind: 'button',
      component: 'bouton-sombre',
      screens: screens.length ? screens : ['exterior'],
      icon: true,
      shape: true,
      selector: `[data-btn="${b.id.replace(/[^\w-]/g, '')}"]`,
      hint: 'Bouton créé ici : son texte, sa forme et sa destination se règlent dans « Boutons de l’écran »',
    };
  });
  return [...UI_ELEMENTS, ...extra];
}

/** Design complet : celui du projet complété par les valeurs d'origine. */
export function normalizeDesign(raw: Partial<DesignConfig> | undefined): DesignConfig {
  const out = normalizeDesignBase(raw);
  const legacy = raw?.panels?.minimap ?? ['motion'];
  for (const sc of legacy) {
    if (!isBarScreen(sc)) continue;
    const map = { ...out.elements.map };
    if (map.shapeBy?.[sc]) continue;
    map.shapeBy = { ...map.shapeBy, [sc]: { desktop: 'minimap', mobile: 'round' } };
    out.elements = { ...out.elements, map };
    const b = out.bars[sc];
    if (!barItems(b).includes('map'))
      out.bars = { ...out.bars, [sc]: b.cells?.length ? { ...b, cells: b.cells.map((c, i) => (i === 0 ? { ...c, items: ['map', ...c.items] } : c)) } : { ...b, left: ['map', ...b.left] } };
  }
  // Carte : ses deux boutons (visite, monument) étaient posés à part ; ils entrent une fois dans
  // ses compartiments, en bas à droite (retirés ensuite, ils le restent).
  if (!raw?.mapBar) {
    const b = out.bars.map;
    const add = (['mapback', 'exit'] as BarItem[]).filter((x) => !barItems(b).includes(x));
    if (add.length)
      out.bars = {
        ...out.bars,
        map: b.cells?.length
          ? { ...b, cells: addEnd(b.cells, add), ...(b.cellsMobile?.length ? { cellsMobile: addEnd(b.cellsMobile, add) } : {}) }
          : { ...b, right: [...b.right, ...add] },
      };
  }
  out.mapBar = true;
  return out;
}
/** Ajoute des boutons au dernier compartiment aligné à droite (ou à un nouveau). */
function addEnd(cells: BarCell[], add: BarItem[]): BarCell[] {
  const i = cells.map((c) => c.align).lastIndexOf('end');
  if (i < 0) return [...cells, { items: add, align: 'end' }];
  return cells.map((c, j) => (j === i ? { ...c, items: [...c.items, ...add] } : c));
}
function normalizeDesignBase(raw: Partial<DesignConfig> | undefined): DesignConfig {
  const d = DEFAULT_DESIGN;
  const colors = raw?.colors?.length ? raw.colors : d.colors;
  const radii = raw?.radii?.length ? raw.radii : d.radii;
  const fonts = raw?.fonts?.length ? raw.fonts : d.fonts;
  const allFonts = [...fonts, ...d.fonts.filter((f) => !fonts.some((x) => x.id === f.id))];
  return {
    // Les styles d'origine sont toujours présents (les composants y pointent).
    colors: [...colors, ...d.colors.filter((c) => !colors.some((x) => x.id === c.id))],
    radii: [...radii, ...d.radii.filter((r) => !radii.some((x) => x.id === r.id))],
    fonts: allFonts,
    font: allFonts.some((f) => f.id === raw?.font) ? raw!.font! : d.font,
    components: { ...structuredClone(d.components), ...raw?.components },
    elements: { ...raw?.elements },
    icons: (raw?.icons ?? []).filter((x) => x && x.id && x.svg),
    bars: Object.fromEntries(
      BAR_SCREENS.map((sc) => {
        const r = raw?.bars?.[sc];
        const b = { ...d.bars[sc], ...r };
        // Barre enregistrée avant l'emplacement « en haut à droite » : il reste vide si son
        // bouton d'origine est déjà placé ailleurs (pas de doublon).
        if (r && r.top === undefined) b.top = d.bars[sc].top && barItems(r).includes(d.bars[sc].top!) ? null : d.bars[sc].top;
        // Le monument (sortie) n'est plus en bas à droite : il passe en haut à droite.
        if (b.corner === 'exit' && !b.top) {
          b.top = 'exit';
          b.corner = null;
        }
        return [sc, b];
      }),
    ) as Record<BarScreen, BarConfig>,
    // Mini-carte : c'est une forme du bouton carte (par écran). L'ancien réglage « Panneaux »
    // est repris une fois (écran large : mini-carte ; mobile : bouton rond), puis vidé.
    panels: { minimap: [], strip: raw?.panels?.strip ?? d.panels.strip },
    minimap: { ...DEFAULT_MINIMAP, ...raw?.minimap },
    buttons: (raw?.buttons ?? []).filter((x) => x && x.id).map((x) => ({ id: x.id, label: x.label ?? '', shape: x.shape === 'round' ? 'round' : 'pill', target: { ...x.target, kind: x.target?.kind ?? 'tour' } })),
  };
}

const safeId = (id: string) => id.replace(/[^\w-]/g, '');
const cssStr = (s: string) => `'${s.replace(/[\\'"\n\r<>]/g, '')}'`;
const safeUrl = (u: string) => (/^(\/|https:\/\/)[\w\-./%:]+$/.test(u) ? u : '');
const px = (n: unknown) => `${Math.round(Number(n) || 0)}px`;

/**
 * Feuille de style générée : polices, variables des styles, composants, décalages.
 * `base` : préfixe des adresses du site (sous-dossier de GitHub Pages).
 */
export function designCss(d: DesignConfig, base = '') {
  const scope = '.pv-ui, .pv-splash';
  const fontFaces = d.fonts
    .filter((f) => f.src && safeUrl(f.src))
    .map((f) => `@font-face { font-family: ${cssStr(f.family)}; src: url('${f.src.startsWith('/') ? base.replace(/\/$/, '') + f.src : f.src}') format('woff2'); font-weight: 100 900; font-display: swap; }`)
    .join('\n');
  const family = (id: string | undefined) => {
    const f = d.fonts.find((x) => x.id === id);
    return f ? `${cssStr(f.family)}, system-ui, sans-serif` : '';
  };
  const vars = [
    ...d.colors.map((c) => `--pv-c-${safeId(c.id)}: ${/^#[0-9a-f]{6}$/i.test(c.value) ? c.value : '#000000'};`),
    ...d.radii.map((r) => `--pv-r-${safeId(r.id)}: ${Math.max(0, Number(r.value) || 0)}px;`),
    family(d.font) ? `--pv-font: ${family(d.font)};` : '',
  ].join(' ');
  const col = (id: string) => (id ? `var(--pv-c-${safeId(id)})` : 'initial');
  const rad = (id: string) => (id ? `var(--pv-r-${safeId(id)})` : 'initial');
  const comps = Object.entries(d.components)
    .map(
      ([id, c]) =>
        `:is(.pv-ui, .pv-splash) [data-cmp="${safeId(id)}"] { --cmp-bg: ${c.bg ? col(c.bg) : 'transparent'}; --cmp-fg: ${col(c.fg)}; --cmp-r: ${rad(c.radius)}; --cmp-font: ${family(c.font) || 'inherit'}; }`,
    )
    .join('\n');
  // Décalages : écran large, puis mobile (largeur du conteneur, comme le reste de l'interface).
  const offs = (which: 'desktop' | 'mobile') =>
    Object.entries(d.elements)
      .map(([id, e]) => {
        const o = e.offset?.[which];
        return o && (o[0] || o[1]) ? `:is(.pv-ui, .pv-splash) [data-ui="${safeId(id)}"] { --ox: ${px(o[0])}; --oy: ${px(o[1])}; }` : '';
      })
      .filter(Boolean)
      .join('\n');
  const desk = offs('desktop');
  const mob = offs('mobile');
  return [
    fontFaces,
    `${scope} { ${vars} }`,
    comps,
    desk ? `@container pv (min-width: 720px) { ${desk} }\n@container pvsplash (min-width: 720px) { ${desk} }` : '',
    mob ? `@container pv (max-width: 719px) { ${mob} }\n@container pvsplash (max-width: 719px) { ${mob} }` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/** Composant d'un élément (choisi, sinon d'origine). */
export const componentOf = (d: DesignConfig, elementId: string) =>
  d.elements[elementId]?.component ?? uiElements(d).find((e) => e.id === elementId)?.component ?? '';

/** Où trouver chaque élément dans l'interface publique (sélecteurs CSS). */
export const UI_SELECTORS: Record<string, string> = {
  splashtitle: '.pv-splash__title',
  splashdesc: '.pv-splash__desc',
  splashbtn: '.pv-splash__btn',
  go: '[data-el="go"]',
  motiongo: '[data-el="motiongo"]',
  // La mini-carte posée à la place du bouton carte : c'est le bouton carte (même élément).
  map: '[data-el="map"], .pv-mapslot > .pv-minimap',
  mapexpand: '.pv-mmpreview .pv-minimap__expand',
  collection: '[data-el="collection"]',
  timeline: '.pv-tl',
  tlmarker: '.pv-tl__marker',
  lookresume: '.pv-look-resume',
  tlpause: '.pv-tl__pause',
  back: '[data-el="back"]',
  mpause: '[data-el="mpause"]',
  aboutgo: '[data-el="aboutgo"]',
  motiongo2: '[data-el="motiongo2"]',
  about: '.pv-about-btn',
  extdot: '.pv-ext-dot',
  title: '.pv-head .pv-title',
  author: '.pv-author',
  more: '.pv-more',
  info: '.pv-info',
  spot: '.pv-spot',
  spottext: '.pv-spot__text, .pv-spotcard',
  arrows: '.pv-arrow',
  share: '[data-el="share"], .pv-headshare',
  pause: '[data-el="pause"]',
  orbit: '[data-el="orbit"]',
  home: '[data-el="home"]',
  resume: '.pv-resume',
  strip: '.pv-strip',
  thumb: '.pv-thumb',
  minimap: '.pv-mmpreview > .pv-minimap',
  close: '.pv-info-close, .pv-info-close--bottom, .pv-overlay__close, .pv-zones__close',
  maptitle: '.pv-map__head',
  mapcard: '.pv-map__card',
  mapgo: '.pv-map__card-go',
  mapback: '[data-el="mapback"]',
  mapdot: '.pv-map__dots .pv-map__dot',
  collpanel: '.pv-collection__panel',
  card: '.pv-card',
  zonesbtn: '.pv-tl__zones',
  zonepanel: '.pv-zones__panel',
  zonetitle: '.pv-zones__title',
  zonecard: '.pv-zcard',
  abouttext: '.pv-about__text',
  walk: '[data-el="walk"]',
  walkback: '[data-el="walkback"]',
};

/** Icônes d'origine (remises quand l'icône choisie est retirée). */
const originalIcons = new WeakMap<Element, string>();

/** Balisage SVG sûr : un seul <svg>, sans script, gestionnaire d'évènement ni lien externe. */
export function cleanSvg(markup: string): string {
  const m = /<svg[\s\S]*<\/svg>/i.exec(markup ?? '');
  if (!m) return '';
  let s = m[0];
  if (/<script|<foreignObject|<iframe/i.test(s)) return '';
  s = s.replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '').replace(/(href|xlink:href)\s*=\s*("|')\s*(?!#)[^"']*\2/gi, '');
  return s.length <= 20000 ? s : '';
}

/**
 * Marque les éléments de l'interface (data-ui, data-cmp) et applique leurs textes et
 * icônes. À rappeler quand une partie de l'interface est (re)construite.
 */
export function tagUi(root: ParentNode, d: DesignConfig) {
  for (const def of uiElements(d)) {
    const sel = UI_SELECTORS[def.id] ?? def.selector;
    if (!sel) continue;
    const conf = d.elements[def.id];
    root.querySelectorAll<HTMLElement>(sel).forEach((el) => {
      el.dataset.ui = def.id;
      // Mini-carte (bouton carte en forme « Mini-carte ») : son cadre garde son propre composant.
      el.dataset.cmp = componentOf(d, el.classList.contains('pv-minimap') ? 'minimap' : def.id);
      if (def.icon) {
        // Pilule : icône dans <i> ; bouton rond : le <svg> lui-même.
        const holder = el.querySelector<HTMLElement>(':scope > i') ?? el;
        const svg = holder.querySelector(':scope > svg');
        if (svg) {
          if (!originalIcons.has(el)) originalIcons.set(el, svg.outerHTML);
          const want = (conf?.icon && cleanSvg(conf.icon)) || originalIcons.get(el)!;
          if (svg.outerHTML !== want) {
            const tpl = document.createElement('template');
            tpl.innerHTML = want;
            const next = tpl.content.firstElementChild;
            if (next) {
              next.setAttribute('aria-hidden', 'true');
              svg.replaceWith(next);
              // Une icône remise à l'origine garde la même référence pour la prochaine fois.
              if (!conf?.icon) originalIcons.set(el, next.outerHTML);
            }
          }
        }
      }
      if (def.label === undefined) return;
      const label = conf?.label ?? def.label;
      // Le texte est dans un <span> (bouton avec icône) ou directement dans le bouton.
      const target = el.querySelector('span') ?? (el.children.length === 0 ? el : null);
      if (target && target.textContent !== label) target.textContent = label;
    });
  }
}
