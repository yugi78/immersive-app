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
/**
 * Pièce de l'interface rangée dans un compartiment comme un bouton : titre de l'œuvre,
 * auteur, « Découvrir », « Partager », fiche « Découvrir », lien « à propos ».
 */
export type PieceId =
  | 'title' | 'author' | 'more' | 'share' | 'info' | 'about' | 'maptitle' | 'legend' | 'hud' | 'geo' | 'compass' | 'coords' | 'views' | 'time'
  | 'wx' | 'humid' | 'place' | 'tchart' | 'sun' | 'wind' | 'air';
export const PIECES: { id: PieceId; name: string; screens: BarScreen[]; block?: boolean; hint?: string }[] = [
  { id: 'title', name: 'Titre de l’œuvre (et sa croix de fermeture de la fiche)', screens: ['tour'], block: true },
  { id: 'author', name: 'Auteur de l’œuvre', screens: ['tour'], block: true },
  { id: 'more', name: 'Bouton « Découvrir » (ouvre la fiche)', screens: ['tour'] },
  { id: 'share', name: 'Bouton « Partager » (sous le titre)', screens: ['tour'] },
  { id: 'info', name: 'Fiche « Découvrir »', screens: ['tour'], block: true, hint: 'S’ouvre à sa place ; sa hauteur s’arrête avant les commandes du bas' },
  { id: 'about', name: 'Lien « à propos »', screens: ['exterior'] },
  // Carte : à leur place d'origine tant qu'elles ne sont dans aucun compartiment.
  { id: 'maptitle', name: 'Titre, sous-titre et consigne de la carte', screens: ['map'], block: true },
  // Données du lieu (Open-Meteo), chacune à part, en surimpression (sans bulle).
  { id: 'wx', name: 'Température et ciel', screens: ['map'] },
  { id: 'humid', name: 'Humidité et heure locale', screens: ['map'] },
  { id: 'place', name: 'Nom du lieu', screens: ['map'] },
  { id: 'tchart', name: 'Courbe des températures du jour', screens: ['map'] },
  { id: 'sun', name: 'Course du soleil ou de la lune (lever, coucher)', screens: ['map'] },
  { id: 'wind', name: 'Vent (direction, vitesse)', screens: ['map'] },
  { id: 'air', name: 'Qualité de l’air', screens: ['map'] },
  { id: 'compass', name: 'Boussole', screens: ['map'] },
  { id: 'coords', name: 'Coordonnées GPS du point de focus (un clic les copie)', screens: ['map'] },
  { id: 'legend', name: 'Légende des calques vectoriels', screens: ['map'] },
  { id: 'views', name: 'Vignettes des plans (changer de vue)', screens: ['map'], block: true },
  { id: 'time', name: 'Heure de la journée (curseur et « sans éclairage »)', screens: ['map'] },
];
/** Pièces qui gardent leur place d'origine tant qu'aucun compartiment ne les contient. */
export const LOOSE_PIECES: PieceId[] = ['maptitle', 'wx', 'humid', 'place', 'tchart', 'sun', 'wind', 'air', 'compass', 'coords', 'legend', 'views', 'time'];
/** Données du lieu : ce que l'ancien panneau « Météo et données du lieu » (p:hud) regroupait. */
export const HUD_PIECES: BarItem[] = ['p:wx', 'p:humid', 'p:place', 'p:tchart', 'p:sun', 'p:wind', 'p:air'];
/**
 * Disposition enregistrée avec l'ancien panneau météo (p:hud) : il devient ses éléments, à
 * sa place (température, humidité, vent, air) ; le lieu et le soleil vont en haut à droite
 * (écran large) ou à droite de la température (mobile, où soleil et vent sont masqués).
 */
export function expandHud(root: LNode, mobile: boolean): LNode {
  if (!layoutItems(root).includes('p:hud')) return root;
  const wide = !mobile && root.dir === 'row';
  const rep = (n: LNode): LNode => {
    const has = n.items.includes('p:hud');
    return {
      ...n,
      ...(has && !wide ? { align: 'stretch' as const } : {}),
      items: n.items.map((x): BarItem | LNode =>
        isNode(x)
          ? rep(x)
          : x !== 'p:hud'
            ? x
            : wide
              ? { dir: 'column', align: 'start', gap: 6, items: ['p:wx', 'p:humid', 'p:wind', 'p:air'] }
              : { dir: 'row', justify: 'between', align: 'start', gap: 12, items: [{ dir: 'column', align: 'start', gap: 6, items: ['p:wx', 'p:humid', 'p:air'] }, { dir: 'column', align: 'end', gap: 6, items: ['p:place', 'p:sun', 'p:wind'] }] },
      ),
    };
  };
  const out = rep(root);
  if (wide) out.items = [...out.items, { dir: 'column', align: 'end', gap: 6, items: ['p:place', 'p:sun'] }];
  const was = root.hide ?? [];
  // La boussole est posée sur le repère du point de focus (objets 3D) : pas de seconde boussole.
  const hide = [...was.filter((a) => a !== 'p:hud'), 'p:compass' as BarItem, ...(was.includes('p:hud') ? HUD_PIECES : mobile ? (['p:sun', 'p:wind'] as BarItem[]) : [])];
  return { ...out, ...(hide.length ? { hide: [...new Set(hide)] } : { hide: undefined }) };
}
/**
 * Courbe des températures absente d'une disposition enregistrée : rangée dans un conteneur de
 * la zone du haut. Écran large : au centre (dans la colonne du milieu si tout y est masqué,
 * sinon avant la dernière) ; mobile : sur sa propre ligne, masquée. Si toutes les autres
 * données du lieu sont masquées, elle l'est aussi.
 */
function placeChart(root: LNode, mobile: boolean): LNode {
  const all = layoutItems(root);
  const others = all.filter((a) => HUD_PIECES.includes(a));
  if (all.includes('p:tchart') || !others.length) return root;
  const hide = root.hide ?? [];
  const off = mobile || others.every((a) => hide.includes(a));
  const out: LNode = { ...root, items: [...root.items], ...(off ? { hide: [...hide, 'p:tchart' as BarItem] } : {}) };
  if (root.dir !== 'row') {
    out.items.push({ dir: 'row', justify: 'center', items: ['p:tchart'] });
    return out;
  }
  const last = out.items.length - 1;
  const free = out.items.findIndex((x, i) => i > 0 && i < last && isNode(x) && layoutItems(x).every((a) => hide.includes(a)));
  if (free > 0) {
    const n = out.items[free] as LNode;
    out.items[free] = { ...n, dir: 'column', align: 'center', gap: 8, items: [...n.items, 'p:tchart'] };
  } else out.items.splice(Math.max(last, 1), 0, { dir: 'column', align: 'center', items: ['p:tchart'] });
  return out;
}
export const pieceOf = (a: string): PieceId | null => (a.startsWith('p:') && PIECES.some((p) => p.id === a.slice(2)) ? (a.slice(2) as PieceId) : null);
/** Pièces d'origine d'un écran : un compartiment (titre, auteur, boutons, fiche ; « à propos »). */
const DEFAULT_PIECE_CELL: Partial<Record<BarScreen, BarCell>> = {
  tour: { items: ['p:title', 'p:author', 'p:more', 'p:share', 'p:info'], align: 'start' },
  exterior: { items: ['p:about'], align: 'end' },
};
/** Bouton d'une barre : une action prédéfinie, un bouton créé dans le back-office (`btn:<id>`), une pièce (`p:<id>`). */
export type BarItem = BarAction | `btn:${string}` | `p:${PieceId}` | 'tl';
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
  /**
   * Disposition en conteneurs imbriqués (zones du haut et du bas, écran large et mobile).
   * Absente (ou une de ses zones) : déduite des réglages ci-dessus (voir layoutOf).
   */
  layout?: BarLayout;
  /** Zone partielle : largeur (% de l'écran, marges ôtées) et position. Absente : toute la largeur. */
  zone?: { w: number; x: CellAlign };
  /**
   * Zone du haut en compartiments : quand présente (même vide), elle remplace `top` (alors
   * vide). Absente : un compartiment à droite avec le bouton `top` (voir topCellsOf).
   */
  topCells?: BarCell[];
  /** Zone du haut propre au mobile (absente : la même que sur écran large). */
  topCellsMobile?: BarCell[];
  /** Zone du haut enregistrée avec ses pièces (titre, fiche…) ; absent : elles y sont ajoutées. */
  pieces?: true;
}
/** Alignement d'un compartiment dans sa zone : à gauche, au centre, à droite. */
export type CellAlign = 'start' | 'center' | 'end';
/** Compartiment de la zone du bas : ses boutons, son alignement, sa position verticale. */
export interface BarCell {
  items: BarItem[];
  align: CellAlign;
  /** Dans la hauteur de la zone (absent : en bas). */
  v?: 'bottom' | 'middle' | 'top';
  /**
   * Rangée dans sa colonne (absent : 1). En bas, la 2 est au-dessus de la 1 ; en haut, elle
   * est en dessous. Jusqu'à 4 rangées.
   */
  row?: number;
  /** Éléments empilés (les uns sous les autres) ; absent : côte à côte. */
  dir?: 'column';
}
/** Nombre de rangées d'une colonne. */
export const MAX_ROWS = 4;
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
/** Compartiments de la zone du haut : ceux enregistrés, sinon le bouton « en haut à droite ». */
export function topCellsOf(b: Partial<BarConfig>, mobile = false, screen?: BarScreen): BarCell[] {
  const pc = screen ? DEFAULT_PIECE_CELL[screen] : undefined;
  // Enregistrée avant les pièces : celles d'origine sont ajoutées devant (aucune n'y est encore).
  const withPieces = (cells: BarCell[]) => (pc && !b.pieces && !cells.some((c) => c.items.some((x) => pieceOf(x))) ? [structuredClone(pc), ...cells] : cells);
  if (mobile && b.topCellsMobile?.length) return withPieces(b.topCellsMobile);
  if (b.topCells) return withPieces(b.topCells);
  return [...(pc ? [structuredClone(pc)] : []), ...(b.top ? [{ items: [b.top], align: 'end' as CellAlign }] : [])];
}
/** Barre avec ses compartiments du haut : l'emplacement « en haut à droite » est vidé. */
export const withTopCells = (b: BarConfig, cells: BarCell[]): BarConfig => ({ ...b, topCells: cells, top: null, pieces: true });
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
  ...(b.topCells ?? []).flatMap((c) => c.items),
  ...(b.topCellsMobile ?? []).flatMap((c) => c.items),
  ...Object.values(b.layout ?? {}).flatMap((n) => layoutItems(n)),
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
        if (b.corner === 'exit' && !b.top && !b.topCells) {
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

/* =====================================================================================
   DISPOSITION EN CONTENEURS IMBRIQUÉS
   Une zone (haut ou bas) est un conteneur ; un conteneur range ses enfants en ligne ou
   empilés ; un enfant est un élément (bouton, titre, frise…) ou un autre conteneur.
   En ligne, chaque enfant a une largeur : automatique, en %, en parts (fr) ou en px.
   Empilés : chacun prend toute la largeur (sauf alignement contraire).
   ===================================================================================== */
/** Largeur d'un enfant dans un conteneur en ligne : 'auto', '40%', '1fr', '728px'. */
export type LSize = 'auto' | `${number}%` | `${number}fr` | `${number}px`;
export type LJustify = 'start' | 'center' | 'end' | 'between';
export type LAlign = 'start' | 'center' | 'end' | 'stretch';
export interface LNode {
  /** En ligne (côte à côte) ou empilés (les uns sous les autres). */
  dir: 'row' | 'column';
  /** Enfants, dans l'ordre : éléments ou conteneurs. */
  items: (BarItem | LNode)[];
  /** Largeur dans un parent en ligne (absente : automatique). */
  size?: LSize;
  /** Répartition dans le sens du rangement (absente : au début). */
  justify?: LJustify;
  /** Alignement en travers (absent : selon la zone). */
  align?: LAlign;
  /** Écart entre enfants, px (absent : celui du style). */
  gap?: number;
  /** Nom donné dans le back-office (repère). */
  name?: string;
  /**
   * Par-dessus : ne réserve pas sa place ; posé contre le bord de son parent (après les
   * autres : à droite, ou en bas si empilés ; sinon à gauche, ou en haut).
   */
  over?: boolean;
  /** Masqué : gardé dans la disposition (à réafficher plus tard), mais pas affiché. */
  off?: true;
  /**
   * Racine d'une zone seulement : éléments masqués de la zone, où qu'ils soient rangés
   * (gardés à leur place dans l'arbre, pas affichés).
   */
  hide?: BarItem[];
}
export type LZone = 'top' | 'bottom' | 'topMobile' | 'bottomMobile';
export type BarLayout = Partial<Record<LZone, LNode>>;
/** La frise (parcours, visite) : un élément comme les autres de la zone du bas. */
export const TIMELINE_ITEM = 'tl' as const;
/** Écrans dont la zone du bas est rangée autour de la frise. */
export const DOCK_SCREENS: BarScreen[] = ['tour', 'motion'];
export const isNode = (x: BarItem | LNode): x is LNode => typeof x === 'object' && x !== null;
/** Tous les éléments d'un arbre, dans l'ordre. */
export const layoutItems = (n: LNode | undefined): BarItem[] => (n ? n.items.flatMap((x) => (isNode(x) ? layoutItems(x) : [x])) : []);

/** Compartiment avec titre, auteur ou fiche : titre et auteur empilés, boutons en ligne, fiche seule. */
function flowNode(items: BarItem[], align: CellAlign): LNode {
  const out: (BarItem | LNode)[] = [];
  let heads: BarItem[] = [];
  let line: BarItem[] = [];
  const flush = () => {
    if (heads.length) out.push(heads.length > 1 ? { dir: 'column', gap: 0, align: 'stretch', items: heads } : heads[0]);
    if (line.length) out.push({ dir: 'row', items: line, justify: align });
    heads = [];
    line = [];
  };
  for (const a of items) {
    const pc = pieceOf(a);
    const block = pc ? PIECES.find((p) => p.id === pc)?.block : false;
    if (block && pc !== 'info' && !line.length) heads.push(a);
    else if (block) {
      flush();
      if (pc === 'info') out.push(a);
      else heads.push(a);
    } else {
      if (heads.length) {
        out.push(heads.length > 1 ? { dir: 'column', gap: 0, align: 'stretch', items: heads } : heads[0]);
        heads = [];
      }
      line.push(a);
    }
  }
  flush();
  return { dir: 'column', gap: 0, items: out, align: align === 'center' ? 'center' : align === 'end' ? 'end' : 'stretch' };
}
/** Compartiment (ancien modèle) → conteneur ; une seule entrée : ses éléments directement. */
function cellNode(c: BarCell): LNode {
  const hasBlock = c.items.some((a) => {
    const pc = pieceOf(a);
    return !!pc && !!PIECES.find((p) => p.id === pc)?.block;
  });
  if (hasBlock && c.dir !== 'column') return flowNode(c.items, c.align);
  return { dir: c.dir === 'column' ? 'column' : 'row', gap: 10, items: [...c.items], ...(c.dir === 'column' ? { align: c.align === 'center' ? 'center' : c.align } : {}) };
}
/**
 * Ancienne zone (compartiments gauche / centre / droite) → arbre : une ligne de trois colonnes
 * (gauche et droite à parts égales, centre à sa taille), chacune avec ses compartiments.
 */
function cellsToLayout(cells: BarCell[], top: boolean, mobile = false, screen?: BarScreen): LNode {
  const by = (a: CellAlign) => cells.filter((c) => c.align === a && c.items.length);
  const col = (a: CellAlign): LNode => {
    const cs = by(a);
    const justify: LJustify = a;
    // Plusieurs rangées (ancien réglage) : empilées, la 2 au-dessus de la 1 en bas.
    const rows = [...new Set(cs.map((c) => c.row ?? 1))].sort((x, y) => (top ? x - y : y - x));
    const line = (r: number): LNode => {
      const rc = cs.filter((c) => (c.row ?? 1) === r);
      return rc.length === 1 ? { ...cellNode(rc[0]), justify } : { dir: 'row', justify, items: rc.map(cellNode) };
    };
    const body: LNode = rows.length > 1 ? { dir: 'column', align: a === 'center' ? 'center' : a, items: rows.map(line) } : rows.length ? line(rows[0]) : { dir: 'row', justify, items: [] };
    // En haut sans centre : la colonne de droite à sa taille, celle de gauche prend le reste
    // (le titre garde sa largeur au lieu de s'arrêter à la moitié de l'écran).
    // Mobile : la colonne de droite (sortie) passe par-dessus ; le titre garde toute la largeur.
    // Visite, écran large : la colonne de la sortie réserve 126 px (le titre s'arrête à 160 px
    // du bord droit, comme avant).
    const right = top && !centered && a === 'end';
    return { ...body, size: right && screen === 'tour' && !mobile ? '126px' : a === 'center' || right ? 'auto' : '1fr', ...(right && mobile ? { over: true } : {}) };
  };
  const centered = by('center').length > 0;
  // Sans centre : deux colonnes (la droite reste contre le bord droit).
  const items = centered ? [col('start'), col('center'), col('end')] : [col('start'), col('end')];
  return { dir: 'row', justify: 'between', align: top ? 'start' : 'end', items };
}
/** Zone du bas des écrans à frise : [gauche] [ce qui est au centre, au-dessus de la frise] [droite]. */
function dockLayout(cells: BarCell[], mobile: boolean, fromCells: boolean): LNode {
  const of = (a: CellAlign) => cells.filter((c) => c.align === a && c.items.length).map(cellNode);
  // Compartiments enregistrés : posés en bas de la ligne, 10 px entre boutons ; anciens
  // groupes : centrés sur la hauteur de la frise, écart du style.
  const side = (a: CellAlign): LNode => {
    const ns = of(a);
    const one = ns.length === 1 && ns[0].dir === 'row' ? ns[0] : null;
    return { dir: 'row', size: '1fr', justify: a === 'end' ? 'end' : 'start', ...(fromCells ? { align: 'end' as LAlign } : {}), ...(one && fromCells ? { gap: 10 } : {}), items: one ? one.items : ns };
  };
  const center = of('center');
  const mid: LNode = { dir: 'column', size: '728px', align: 'stretch', items: [...(center.length ? [{ dir: 'row', justify: 'center', items: center.length === 1 ? center[0].items : center } as LNode] : []), TIMELINE_ITEM] };
  // Mobile : les boutons sur une rangée, la frise en dessous sur toute la largeur.
  if (mobile) {
    const ms = (a: CellAlign): LNode => {
      const { align: _a, ...n } = side(a);
      return { ...n, size: 'auto' };
    };
    return { dir: 'column', align: 'stretch', items: [...(center.length ? [mid.items[0]] : []), { dir: 'row', justify: 'between', align: 'center', items: [ms('start'), ms('end')] }, TIMELINE_ITEM] };
  }
  return { dir: 'row', align: 'end', items: [side('start'), mid, side('end')] };
}
/**
 * Arbre d'une zone : celui enregistré, sinon déduit des compartiments (ou des anciens groupes).
 * Mobile : l'arbre mobile s'il existe, sinon celui de l'écran large.
 */
/** Arbre enregistré d'une zone (mobile : le sien, sinon celui de l'écran large), ou rien. */
export function savedLayout(b: Partial<BarConfig>, zone: 'top' | 'bottom', mobile: boolean): LNode | undefined {
  return (mobile ? b.layout?.[`${zone}Mobile` as LZone] : undefined) ?? b.layout?.[zone];
}
export function layoutOf(b: Partial<BarConfig>, zone: 'top' | 'bottom', mobile: boolean, screen: BarScreen): LNode {
  const saved = savedLayout(b, zone, mobile);
  if (saved && screen === 'map') {
    const t = expandHud(saved, mobile);
    const below = savedLayout(b, 'bottom', mobile);
    const elsewhere = (b.free ?? []).includes('p:tchart') || (!!below && layoutItems(below).includes('p:tchart'));
    return zone === 'top' && !elsewhere ? placeChart(t, mobile) : t;
  }
  if (saved) return saved;
  const tree = zone === 'top' ? cellsToLayout(topCellsOf(b, mobile, screen), true, mobile, screen) : DOCK_SCREENS.includes(screen) ? dockLayout(barCells(b, mobile), mobile, !!(mobile && b.cellsMobile?.length) || !!b.cells?.length) : cellsToLayout(barCells(b, mobile), false);
  // Carte : ses éléments rangés en conteneurs, à leurs places d'origine (sauf si d'anciens
  // compartiments en contiennent déjà : ceux-là restent comme enregistrés).
  const old = [...(b.cells ?? []), ...(b.cellsMobile ?? []), ...(b.topCells ?? []), ...(b.topCellsMobile ?? [])].flatMap((c) => c.items);
  if (screen === 'map' && !old.some((a) => LOOSE_PIECES.includes(pieceOf(a)!))) return mapLayout(tree, zone, mobile);
  return tree;
}
/**
 * Carte, disposition d'origine en conteneurs. En haut : le titre à gauche ; à droite, la
 * météo puis la boussole et les coordonnées. En bas, écran large : les vignettes des plans à
 * gauche, l'heure au centre, la légende au-dessus des boutons à droite ; mobile : légende,
 * boutons, heure puis vignettes, les uns sous les autres.
 */
function mapLayout(tree: LNode, zone: 'top' | 'bottom', mobile: boolean): LNode {
  const cols = tree.items.filter(isNode);
  const first = cols[0]?.items ?? [];
  const last = cols.length > 1 ? cols[cols.length - 1].items : [];
  const mid = cols.length > 2 ? cols[1].items : [];
  const row = (items: (BarItem | LNode)[], extra: Partial<LNode> = {}): LNode => ({ dir: 'row', items, ...extra });
  if (zone === 'top') {
    // Titre puis température et humidité à gauche ; courbe du jour au centre ; lieu, soleil,
    // vent, air, boussole et coordonnées à droite. Mobile : soleil, vent et courbe masqués.
    const left: LNode = { dir: 'column', align: 'start', gap: 8, items: ['p:maptitle', ...first, 'p:wx', 'p:humid'] };
    const right: LNode = { dir: 'column', align: 'end', gap: 8, items: ['p:place', 'p:sun', 'p:wind', 'p:air', row(['p:coords'], { gap: 8, align: 'center', justify: 'end' }), ...last] };
    if (mobile)
      return {
        dir: 'column',
        align: 'stretch',
        gap: 8,
        hide: ['p:tchart', 'p:sun', 'p:wind'],
        items: [row(['p:maptitle', ...first]), ...(mid.length ? [row(mid, { justify: 'center' })] : []), { dir: 'row', justify: 'between', align: 'start', gap: 12, items: [{ dir: 'column', align: 'start', gap: 6, items: ['p:wx', 'p:humid', 'p:tchart'] }, right] }],
      };
    return { dir: 'row', justify: 'between', align: 'start', items: [{ ...left, size: '1fr' }, { dir: 'column', align: 'center', gap: 8, items: ['p:tchart', ...mid] }, { ...right, size: '1fr' }] };
  }
  const buttons = row(last, { gap: 10, justify: 'end' });
  if (mobile) {
    // Légende et boutons à 10 px les uns des autres, 16 px au-dessus de l'heure et des vignettes.
    const above: LNode = { dir: 'column', align: 'stretch', gap: 10, items: [row(['p:legend'], { justify: 'end' }), ...(first.length ? [row(first, { gap: 10 })] : []), ...(mid.length ? [row(mid, { gap: 10, justify: 'center' })] : []), buttons] };
    return { dir: 'column', align: 'center', gap: 16, items: [above, 'p:time', 'p:views'] };
  }
  return {
    dir: 'row',
    justify: 'between',
    align: 'end',
    items: [
      row(['p:views', ...first], { size: '1fr', align: 'end', gap: 10 }),
      { dir: 'column', align: 'center', gap: 10, items: [...(mid.length ? [row(mid, { gap: 10 })] : []), 'p:time'] },
      { dir: 'column', size: '1fr', align: 'end', gap: 10, items: ['p:legend', buttons] },
    ],
  };
}
/** Ce qu'une vue de la carte apporte à sa disposition (voir MapView). */
export interface MapPlan {
  layout?: BarLayout;
  hud?: false;
  compass?: false;
  coords?: false;
}
/** Disposition propre d'une vue de la carte pour une zone (mobile : la sienne, sinon la large). */
export const planOwnLayout = (plan: MapPlan | undefined, zone: 'top' | 'bottom', mobile: boolean): LNode | undefined =>
  (mobile ? plan?.layout?.[`${zone}Mobile` as LZone] : undefined) ?? plan?.layout?.[zone];
/**
 * Zone de la carte pour une vue : sa disposition propre, sinon celle de la carte, avec les
 * éléments que la vue masque (météo, boussole, coordonnées) en éléments masqués.
 */
export function mapPlanTree(b: Partial<BarConfig>, plan: MapPlan | undefined, zone: 'top' | 'bottom', mobile: boolean): LNode {
  const own = planOwnLayout(plan, zone, mobile);
  if (own) {
    const t = expandHud(own, mobile);
    const below = planOwnLayout(plan, 'bottom', mobile);
    const elsewhere = (b.free ?? []).includes('p:tchart') || (!!below && layoutItems(below).includes('p:tchart'));
    return zone === 'top' && !elsewhere ? placeChart(t, mobile) : t;
  }
  const t = layoutOf(b, zone, mobile, 'map');
  const has = layoutItems(t);
  const off = ([...(plan?.hud === false ? HUD_PIECES : []), plan?.compass === false && 'p:compass', plan?.coords === false && 'p:coords'].filter(Boolean) as BarItem[]).filter((a) => has.includes(a));
  return off.length ? { ...t, hide: [...new Set([...(t.hide ?? []), ...off])] } : t;
}
/** Élément masqué dans sa zone (gardé dans la disposition). */
export const isHiddenItem = (root: LNode | undefined, a: BarItem) => !!root?.hide?.includes(a);
/** Éléments non affichés d'une zone : masqués, ou dans un conteneur masqué. */
export function hiddenItems(root: LNode): BarItem[] {
  const off = (n: LNode): BarItem[] => n.items.flatMap((x) => (isNode(x) ? (x.off ? layoutItems(x) : off(x)) : []));
  return [...new Set([...(root.hide ?? []), ...off(root)])];
}
/** Arbre lisible (contrôle, journal) : une ligne par conteneur et par élément. */
export function layoutOutline(n: LNode, depth = 0): string {
  const pad = '  '.repeat(depth);
  const opts = [n.dir === 'row' ? 'en ligne' : 'empilés', n.off ? 'masqué' : '', n.over ? 'par-dessus' : '', n.gap != null ? `écart ${n.gap}` : '', n.size && n.size !== 'auto' ? `largeur ${n.size}` : '', n.justify ? `répartition ${n.justify}` : '', n.align ? `alignement ${n.align}` : ''].filter(Boolean).join(', ');
  return [`${pad}▣ ${n.name ?? 'Conteneur'} (${opts})`, ...n.items.map((x) => (isNode(x) ? layoutOutline(x, depth + 1) : `${pad}  • ${x}${n.hide?.includes(x) ? ' (masqué)' : ''}`)), ...(depth === 0 && n.hide?.length ? [`${pad}  (masqués : ${n.hide.join(', ')})`] : [])].join('\n');
}
/** Repère d'un conteneur : H (haut) ou B (bas), puis son rang à chaque niveau (« H1.2 »). */
export function nodeLabel(zone: 'top' | 'bottom', path: number[]): string {
  return (zone === 'top' ? 'H' : 'B') + path.map((i) => i + 1).join('.');
}
/** Arbre sans un élément (partout où il est). */
export function stripItem(n: LNode, item: BarItem): LNode {
  const out: LNode = { ...n, items: n.items.filter((x) => x !== item).map((x) => (isNode(x) ? stripItem(x, item) : x)) };
  if (n.hide) out.hide = n.hide.filter((x) => x !== item);
  return out;
}
