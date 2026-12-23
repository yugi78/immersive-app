import { gsap } from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { SplitText } from 'gsap/SplitText';
import { Euler, Vector3, type PerspectiveCamera } from 'three';
import type { TourHotspot, TourWork, UiConfig } from '../config/types';
import type { Tour, TourStatus } from '../tour/tour';
import { cleanHtml } from '../config/safeHtml';
import { mini, original, withBase } from '../url';
import { ICONS } from './icons';
import { applyMarker } from './pointMarker';
import type { MinimapImage } from './minimap';
import type { MapViewer } from '../map/mapView';
import { createMapUi, type MapTimeControls, type MapUi } from './mapUi';
import { BAR_SCREENS, DOCK_SCREENS, LOOSE_PIECES, MAX_ROWS, PIECES, TIMELINE_ITEM, barItems, isNode, layoutItems, layoutOf, mapPlanTree, type MapPlan, nodeLabel, pieceOf, savedLayout, topCellsOf, type LNode, type LSize, type BarCell, type PieceId, buttonElementId, cleanSvg, freePosOf, safeLink, tagUi, type BarItem, type BarScreen, type ButtonShape, type ButtonTarget, type DesignConfig, type ScreenId } from '../config/design';
import './tourUi.css';

gsap.registerPlugin(ScrollTrigger, SplitText);

export interface TourUiOptions {
  container: HTMLElement;
  /** Heure de la scène réglable depuis la carte (option « carte » de Jour / nuit). */
  time?: MapTimeControls;
  tour: Tour;
  camera: PerspectiveCamera;
  /** Caméra qui rend l'aperçu, si ce n'est pas celle de l'expérience (vue de contrôle du back-office). */
  viewCamera?: () => PerspectiveCamera;
  /** Découpe courante (cylindre caméra → cible) : points d'œuvre visibles de l'extérieur. */
  cut: {
    uCutCam: { value: Vector3 };
    uCutTarget: { value: Vector3 };
    uCutRadius: { value: number };
    uCutFeather: { value: number };
    uCutStrength: { value: number };
  } | null;
  works: () => TourWork[];
  /** Durée d'affichage d'un point d'intérêt (ms). */
  hotspotIntervalMs: () => number;
  /** Sortie d'une œuvre sur place (anneau du dézoom) ; absente : sortie animée. */
  leaveHere?: () => void;
  /** Point de la scène → coordonnées GPS (WGS84) ; null sans géoréférencement. */
  geoAt?: (p: Vector3) => { lat: number; lon: number; alt: number } | null;
  /** Direction du nord dans la scène (horizontale) ; null sans géoréférencement. */
  northDir?: () => Vector3 | null;
  /** Données du lieu en 3D dans la carte (voir mapHud3d). */
  hud3d?: (s: import('../map/mapHud3d').Hud3dState) => void;
  /** Calques vectoriels du projet (légende de la carte). */
  vectorLayers?: () => { id: string; name: string; color: string; hidden?: true }[];
  /** Vue extérieure : distance (m) sous laquelle les points d'intérêt des œuvres s'affichent ; 0 : jamais. */
  extSpotDistance?: () => number;
  /** Point d'intérêt actif (ou null) : zone éclairée des points « zone ». Appelé à chaque image. */
  setZone?: (h: TourHotspot | null) => void;
  ui: () => UiConfig;
  minimap: MinimapImage | null;
  /** Carte interactive (rendu orthogonal en direct), ou null. */
  map: MapViewer | null;
  /** Hash d'URL par œuvre (#slug). */
  hash: boolean;
  /** Design de l'interface (onglet Design UI) : composants et textes des éléments. */
  design?: () => DesignConfig;
  /** Parcours animé (mode du scénario) : disponible, en cours, lancer, quitter, timeline, regard libre. */
  motion?: {
    available(): boolean;
    active(): boolean;
    /** Lance le parcours (zone donnée, sinon la zone courante). */
    start(zone?: string): void;
    stop(): void;
    /** Zones jouables : nom, image, œuvres (pastilles de la zone). */
    zones(): { id: string; name: string; image: string; works: number[] }[];
    /** Zone en cours (ou choisie en dernier). */
    zone(): string | null;
    /** La visite guidée vient du parcours : « Retour à la visite » le reprend là où on l'a quitté. */
    canResume(): boolean;
    /** Timeline : affichée ?, durée totale et instant courant (s), pastilles (place 0–1). */
    timeline(): { show: boolean; total: number; time: number; markers: { id: string; t: number; work: number }[]; captionMs?: number };
    /** Aller à l'instant `time` (s) ; `hold` : la tirette reste tenue. */
    seek(time: number, hold: boolean): void;
    release(): void;
    looking(): boolean;
    resume(): void;
    /** Pause du parcours (bouton pause, fiche d'une œuvre). */
    paused(): boolean;
    setPaused(v: boolean): void;
    /** Visite guidée → parcours, là où on l'avait quitté. */
    back(): void;
    /** Regard libre du parcours (bouton « Observer »). */
    observe(): void;
  };
  /** Ligne de vue libre entre deux points (points d'œuvre du parcours animé). */
  /** `occluders` : objets qui peuvent masquer ce point (absent : les maillages, liste vide : aucun). */
  lineOfSight?: (camera: PerspectiveCamera, to: Vector3, occluders?: readonly string[]) => boolean;
  /** Déplacement au sol (zones de marche) : disponible, en cours, entrer / sortir. */
  walk?: {
    available(): boolean;
    active(): boolean;
    toggle(): void;
    leave(): void;
    /** Bonhomme à déposer : voile et zones (show), anneau sous le pointeur (hover), descente (at). */
    drop?: { show(on: boolean): void; hover(x: number, y: number): boolean; at(x: number, y: number): boolean };
  };
}

type Screen = 'exterior' | 'auto' | 'info';

const REDUCED = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const D = (s: number) => (REDUCED ? 0 : s);
/** Largeur sous laquelle l'interface passe en version mobile (px, largeur du conteneur). */
const MOBILE_MAX = 719;

/**
 * « Requête » mobile sur la largeur du CONTENEUR (et non de la fenêtre) : identique
 * en plein écran, et juste dans un aperçu réduit (back-office, cadre téléphone).
 * Même forme qu'un MediaQueryList : matches, change.
 */
function containerQuery(el: HTMLElement) {
  const listeners = new Set<() => void>();
  let matches = el.clientWidth <= MOBILE_MAX;
  const ro = new ResizeObserver(() => {
    const m = el.clientWidth <= MOBILE_MAX;
    if (m === matches) return;
    matches = m;
    listeners.forEach((l) => l());
  });
  ro.observe(el);
  return {
    get matches() {
      return matches;
    },
    addEventListener: (_: 'change', l: () => void) => void listeners.add(l),
    removeEventListener: (_: 'change', l: () => void) => void listeners.delete(l),
    dispose: () => ro.disconnect(),
  };
}
const pad2 = (n: number) => String(n).padStart(2, '0');
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

let fontLoaded = false;
/** Police Mona Sans (variable : graisse, largeur, italique), chemin selon la base du site. */
function loadFont() {
  if (fontLoaded) return;
  fontLoaded = true;
  const style = document.createElement('style');
  style.textContent = `@font-face{font-family:'Mona Sans';src:url('${withBase('/fonts/mona-sans/mona-sans-vf.woff2')}') format('woff2');font-weight:200 900;font-stretch:75% 125%;font-style:oblique 0deg 10deg;font-display:swap}`;
  document.head.appendChild(style);
}

/**
 * Interface publique de la visite guidée (maquettes « visite auto », « info œuvre »,
 * « collection ») : titre et auteur, panneau « En savoir plus », points d'intérêt
 * projetés sur l'œuvre, commandes, bandeau de vignettes, collection, mini-carte,
 * partage, « À propos ». Transitions GSAP.
 */
export function createTourUi(o: TourUiOptions) {
  loadFont();
  const { tour } = o;
  /** Caméra de projection des points (celle de l'expérience, ou de la vue de contrôle du back-office). */
  const cam = () => o.viewCamera?.() ?? o.camera;
  const MOBILE = containerQuery(o.container);
  const root = document.createElement('div');
  // Petite copie absente (image à peine envoyée, site pas encore reconstruit) : l'originale.
  root.addEventListener(
    'error',
    (e) => {
      const img = e.target as HTMLImageElement;
      if (img.tagName === 'IMG' && original(img.src) !== img.src) img.src = original(img.src);
    },
    true,
  );
  root.className = 'pv-ui';
  root.innerHTML = `
    <div class="pv-veil"></div>
    <div class="pv-ext-dots"></div>
    <div class="pv-veil pv-veil--info"></div>
    <div class="pv-hotspots"></div>
    <header class="pv-head" data-tour>
      <div class="pv-head__row">
        <h1 class="pv-title"></h1>
        <button type="button" class="pv-round pv-info-close" data-act="info-close" aria-label="Fermer la fiche">${ICONS.close}</button>
      </div>
      <p class="pv-author"></p>
      <div class="pv-head__actions">
        <button type="button" class="pv-pill pv-more" data-act="info-open"><span>Découvrir</span><i>${ICONS.arrowDown}</i></button>
        <button type="button" class="pv-pill pv-pill--dark pv-share pv-headshare" data-act="share" aria-label="Partager le lien de l'œuvre"><span>Partager</span><i>${ICONS.share}</i></button>
      </div>
      <div class="pv-pieces" hidden></div>
    </header>
    <section class="pv-info" aria-label="Fiche de l'œuvre">
      <div class="pv-info__track"><div class="pv-info__thumb"></div></div>
      <div class="pv-info__scroll"></div>
    </section>
    <button type="button" class="pv-arrow pv-arrow--prev" data-act="prev" aria-label="Œuvre précédente">${ICONS.chevronLeft}</button>
    <button type="button" class="pv-arrow pv-arrow--next" data-act="next" aria-label="Œuvre suivante">${ICONS.chevronRight}</button>
    <button type="button" class="pv-about-btn" data-act="about">à propos</button>
    <div class="pv-bottom" data-tour>
      <div class="pv-strip">
        <div class="pv-strip__scroll"></div>
        <div class="pv-strip__bar"><i></i></div>
      </div>
    </div>
    <div class="pv-minimap" data-act="map" title="Ouvrir la carte">
      <div class="pv-minimap__head"><span>Plans</span><button type="button" class="pv-minimap__expand" data-act="map" aria-label="Ouvrir la carte">${ICONS.expand}</button></div>
      <div class="pv-minimap__area"><div class="pv-minimap__plan" aria-label="Plan du Panthéon"><canvas></canvas><div class="pv-minimap__dots"></div><i class="pv-minimap__me" aria-hidden="true"></i></div><i class="pv-minimap__north" aria-hidden="true">N</i></div>
      <button type="button" class="pv-minimap__coords" title="Copier les coordonnées"></button>
    </div>
    <div class="pv-spotcard" role="status" aria-live="polite">
      <p class="pv-spotcard__text"></p>
      <button type="button" class="pv-spotcard__close" data-act="spot-close" aria-label="Fermer">${ICONS.close}</button>
    </div>
    <div class="pv-map__card pv-spotbubble" role="dialog" aria-label="Point d'intérêt">
      <div class="pv-map__card-img"></div>
      <div class="pv-map__card-body">
        <h3 class="pv-map__card-title"></h3>
        <p class="pv-map__card-author"></p>
        <button type="button" class="pv-pill pv-pill--dark pv-map__card-go" data-act="zone-go"><i>${ICONS.play}</i><span></span></button>
      </div>
      <button type="button" class="pv-map__card-close" data-act="zone-card-close" aria-label="Fermer">${ICONS.close}</button>
    </div>
    <div class="pv-zpanel" role="dialog" aria-modal="true">
      <div class="pv-zpanel__bg"></div>
      <div class="pv-zpanel__inner">
        <header class="pv-zpanel__head"><h2 class="pv-zpanel__title"></h2><button type="button" class="pv-round pv-zpanel__close" data-act="zone-panel-close" aria-label="Fermer">${ICONS.close}</button></header>
        <div class="pv-zpanel__body"><div class="pv-zpanel__video"></div><div class="pv-zpanel__text"></div></div>
      </div>
    </div>
    <button type="button" class="pv-round pv-info-close--bottom" data-act="info-close" aria-label="Fermer la fiche">${ICONS.close}</button>
    <div class="pv-hand" aria-hidden="true"><div class="pv-hand__icon">${ICONS.hand}</div><p class="pv-hand__text">Déplacez-vous librement</p></div>
    <button type="button" class="pv-round pv-resume" data-act="resume" aria-label="Reprendre la visite">${ICONS.back}</button>
    <button type="button" class="pv-round pv-round--dark pv-exitring" data-act="stop-here" aria-label="Revenir à la vue extérieure" tabindex="-1"><svg class="pv-exitring__ring" viewBox="0 0 60 60" aria-hidden="true"><circle cx="30" cy="30" r="28"/></svg><span class="pv-exitring__icon">${ICONS.monument}</span></button>

    <div class="pv-bar pv-start" data-bar="exterior"><div class="pv-zone"><div class="pv-zone__side pv-zone__side--l"><div class="pv-bar__left"></div></div><div class="pv-zone__mid"><div class="pv-bar__center"></div></div><div class="pv-zone__side pv-zone__side--r"><div class="pv-bar__right"></div><div class="pv-bar__corner"></div></div></div><div class="pv-bar__free"></div><div class="pv-bar__top"></div></div>
    <div class="pv-bar pv-bar--dock pv-mbar" data-bar="motion"><div class="pv-dock"><div class="pv-dock__side pv-dock__side--l"><div class="pv-dock__map"></div><div class="pv-bar__left"></div></div><div class="pv-dock__tl"></div><div class="pv-dock__side pv-dock__side--r"><div class="pv-bar__right"></div></div></div><div class="pv-bar__center"></div><div class="pv-bar__corner"></div><div class="pv-bar__free"></div><div class="pv-bar__top"></div></div>
    <div class="pv-bar pv-bar--dock pv-tbar" data-bar="tour"><div class="pv-dock"><div class="pv-dock__side pv-dock__side--l"><div class="pv-dock__map"></div><div class="pv-bar__left"></div></div><div class="pv-dock__tl"></div><div class="pv-dock__side pv-dock__side--r"><div class="pv-bar__right"></div></div></div><div class="pv-bar__center"></div><div class="pv-bar__corner"></div><div class="pv-bar__free"></div><div class="pv-bar__top"></div></div>
    <div class="pv-tl" aria-label="Timeline">
      <button type="button" class="pv-tl__zones" data-act="zones" aria-label="Parcours de visite" title="Parcours de visite">${ICONS.zones}</button>
      <i class="pv-tl__fill"></i>
      <button type="button" class="pv-tl__pause" data-act="tl-pause" aria-label="Pause">${ICONS.pause}</button>
      <div class="pv-tl__track">
        <i class="pv-tl__line"></i>
        <div class="pv-tl__markers"></div>
        <button type="button" class="pv-tl__handle" aria-label="Position"></button>
      </div>
    </div>
    <button type="button" class="pv-round pv-look-resume" data-act="look-resume" aria-label="Reprendre le parcours">${ICONS.back}</button>
    <div class="pv-overlay pv-collection" role="dialog" aria-modal="true" aria-label="Collection">
      <div class="pv-collection__panel">
        <div class="pv-collection__head">
          <h2>Collection</h2>
          <div class="pv-filters"><div class="pv-filters__scroll" role="radiogroup" aria-label="Filtrer par zone"></div></div>
          <span class="pv-collection__count"></span>
        </div>
        <div class="pv-collection__body">
          <div class="pv-info__track"><div class="pv-info__thumb"></div></div>
          <div class="pv-collection__grid"></div>
        </div>
      </div>
      <button type="button" class="pv-round pv-overlay__close" data-act="collection-close" aria-label="Fermer la collection">${ICONS.close}</button>
    </div>
    <div class="pv-overlay pv-zones" role="dialog" aria-modal="true" aria-label="Parcours de visite">
      <div class="pv-zones__panel">
        <div class="pv-zones__head">
          <h2 class="pv-zones__title">Parcours de visite</h2>
          <button type="button" class="pv-round pv-round--dark pv-zones__coll" data-act="zones-collection" aria-label="Collection" title="Collection">${ICONS.grid}</button>
          <button type="button" class="pv-round pv-zones__close" data-act="zones-close" aria-label="Fermer">${ICONS.close}</button>
        </div>
        <div class="pv-zones__grid"></div>
      </div>
    </div>
    <div class="pv-overlay pv-lightbox" role="dialog" aria-modal="true" aria-label="Image en grand">
      <div class="pv-lightbox__stage"><img class="pv-lightbox__img" alt="" draggable="false"></div>
      <button type="button" class="pv-round pv-overlay__close" data-act="lightbox-close" aria-label="Fermer l'image">${ICONS.close}</button>
    </div>
    <div class="pv-overlay pv-about" role="dialog" aria-modal="true" aria-label="À propos">
      <div class="pv-about__text"></div>
      <button type="button" class="pv-round pv-overlay__close" data-act="about-close" aria-label="Fermer">${ICONS.close}</button>
    </div>
    <div class="pv-toast" role="status" aria-live="polite"></div>
    <div class="pv-walkhint" role="status" aria-live="polite">
      <p class="pv-walkhint__row"><span class="pv-walkhint__icon">${ICONS.tapGround}</span><span class="pv-walkhint__tap"></span></p>
      <p class="pv-walkhint__row"><span class="pv-walkhint__icon">${ICONS.dragLook}</span><span class="pv-walkhint__look"></span></p>
    </div>`;
  o.container.appendChild(root);

  const $ = <T extends HTMLElement = HTMLElement>(sel: string) => root.querySelector<T>(sel)!;
  const el = {
    veil: $('.pv-veil'),
    veilInfo: $('.pv-veil--info'),
    head: $('.pv-head'),
    title: $('.pv-head .pv-title'),
    author: $('.pv-author'),
    more: $('.pv-more'),
    headRow: $('.pv-head__row'),
    headShare: $('.pv-headshare'),
    infoClose: $('.pv-info-close'),
    infoCloseBottom: $('.pv-info-close--bottom'),
    spotcard: $('.pv-spotcard'),
    hand: $('.pv-hand'),
    handIcon: $('.pv-hand__icon'),
    handText: $('.pv-hand__text'),
    resume: $('.pv-resume'),
    spotcardText: $('.pv-spotcard__text'),
    zcard: $('.pv-spotbubble'),
    zpanel: $('.pv-zpanel'),
    info: $('.pv-info'),
    infoScroll: $('.pv-info__scroll'),
    infoThumb: $('.pv-info .pv-info__thumb'),
    hotspots: $('.pv-hotspots'),
    bottom: $('.pv-bottom'),
    headActions: $('.pv-head__actions'),
    minimapMe: $('.pv-minimap__me'),
    tlPause: $('.pv-tl__pause'),
    tbar: $('.pv-tbar'),
    arrows: root.querySelectorAll<HTMLElement>('.pv-arrow'),
    strip: $('.pv-strip__scroll'),
    stripBar: $('.pv-strip__bar i'),
    minimap: $('.pv-minimap'),
    minimapArea: $('.pv-minimap__area'),
    minimapPlan: $('.pv-minimap__plan'),
    minimapCanvas: $<HTMLCanvasElement>('.pv-minimap canvas'),
    minimapDots: $('.pv-minimap__dots'),
    minimapNorth: $('.pv-minimap__north'),
    minimapCoords: $('.pv-minimap__coords'),
    start: $('.pv-start'),
    mbar: $('.pv-mbar'),
    tl: $('.pv-tl'),
    tlTrack: $('.pv-tl__track'),
    tlFill: $('.pv-tl__fill'),
    tlHandle: $('.pv-tl__handle'),
    tlMarkers: $('.pv-tl__markers'),
    lookResume: $('.pv-look-resume'),
    collection: $('.pv-collection'),
    collectionGrid: $('.pv-collection__grid'),
    collectionCount: $('.pv-collection__count'),
    collectionThumb: $('.pv-collection .pv-info__thumb'),
    collectionTitle: $('.pv-collection__head h2'),
    filters: $('.pv-filters'),
    filtersScroll: $('.pv-filters__scroll'),
    tlZones: $('.pv-tl__zones'),
    zones: $('.pv-zones'),
    lightbox: $('.pv-lightbox'),
    lightStage: $('.pv-lightbox__stage'),
    lightImg: $<HTMLImageElement>('.pv-lightbox__img'),
    zonesGrid: $('.pv-zones__grid'),
    about: $('.pv-about'),
    aboutBtn: $('.pv-about-btn'),
    pieces: $('.pv-pieces'),
    extDots: $('.pv-ext-dots'),
    aboutText: $('.pv-about__text'),
    toast: $('.pv-toast'),
    walkHint: $('.pv-walkhint'),
  };
  const mmNorth = el.minimapNorth;
  const mmCoords = el.minimapCoords;

  let screen: Screen = 'exterior';
  let status: TourStatus = tour.status();
  let workIndex = -1;
  let collectionOpen = false;
  /** Menu « Parcours de visite » (zones) ouvert. */
  let zonesOpen = false;
  let aboutOpen = false;
  let mapOpen = false;
  let mapUi: MapUi | null = null;
  let hidden = false; // interface masquée pendant la prise en main
  let tbarShown = false; // barre de la visite affichée (ses boutons logés dans l'en-tête aussi)

  // ---- Affichage animé des blocs ---------------------------------------------------
  const fade = (target: gsap.TweenTarget, on: boolean, extra: gsap.TweenVars = {}) =>
    gsap.to(target, { autoAlpha: on ? 1 : 0, duration: D(on ? 0.5 : 0.3), ease: on ? 'power2.out' : 'power2.in', overwrite: 'auto', ...extra });
  gsap.set([el.head, el.bottom, el.tbar, el.tl, el.minimap, el.info, el.veil, el.veilInfo, el.hotspots, el.collection, el.about, el.infoClose, el.infoCloseBottom, el.spotcard, el.zcard, el.zpanel, el.arrows, el.hand, el.resume, el.zones, el.lightbox], { autoAlpha: 0 });

  // ---- Main « Déplacez-vous librement » ---------------------------------------------
  let handTl: gsap.core.Timeline | null = null;
  let handActive = false;
  /**
   * Main qui secoue (geste de glisser), avec ou sans texte, pendant `seconds`.
   * Pendant ce temps l'interface de la visite reste masquée.
   */
  function showHand(withText: boolean, seconds: number) {
    handTl?.kill();
    handActive = true;
    el.handText.style.display = withText ? '' : 'none';
    // Glissement sur toute la durée ; la main s'affirme (50 → 100 %) sur la première
    // moitié, puis s'efface en pleine course sur la seconde.
    const half = seconds / 2;
    handTl = gsap
      .timeline({ onComplete: endHand })
      .fromTo(el.hand, { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.2, ease: 'power2.out' }, 0)
      // Un seul glissement lent de gauche à droite ; la main s'affirme (50 → 100 %).
      .fromTo(
        el.handIcon,
        { x: REDUCED ? 0 : -26, opacity: 0.5 },
        { x: REDUCED ? 0 : 26, duration: seconds, ease: 'sine.inOut' },
        0,
      )
      .to(el.handIcon, { opacity: 1, duration: half, ease: 'power1.out' }, 0)
      .to(el.hand, { autoAlpha: 0, duration: half, ease: 'power1.in' }, half);
    applyScreen();
  }
  function endHand() {
    handTl?.kill();
    handTl = null;
    gsap.set(el.handIcon, { x: 0, opacity: 1 });
    if (!handActive) return;
    handActive = false;
    applyScreen();
  }
  function hideHand() {
    if (!handActive) return;
    gsap.to(el.hand, { autoAlpha: 0, duration: 0.2, overwrite: true });
    endHand();
  }
  /** Main d'arrivée : une fois par entrée depuis l'extérieur. */
  let arrivalHand = false;

  let shown = false;
  /** Parcours animé, regard libre au dernier affichage (l'interface suit leurs changements). */
  let motionShown = false;
  let lookShown = false;
  /**
   * Boutons du parcours animé : masqués sans parcours. Œuvre ouverte depuis le parcours :
   * « Retour à la visite » (reprise là où on l'a quitté) ; depuis la vue extérieure :
   * « Visite guidée » à la place (menu des zones). Après chaque reconstruction des barres aussi.
   */
  function syncMotionButtons() {
    const avail = !!o.motion?.available();
    const resumable = avail && !!o.motion?.canResume();
    root.querySelectorAll<HTMLElement>('[data-act="motion"]').forEach((b) => (b.style.display = avail ? '' : 'none'));
    root.querySelectorAll<HTMLElement>('[data-act="back-motion"]').forEach((b) => (b.style.display = resumable ? '' : 'none'));
    root.querySelectorAll<HTMLElement>('[data-alt="back"]').forEach((b) => (b.style.display = avail && !resumable ? '' : 'none'));
  }
  /** Écran « Mini-carte » du back-office : la mini-carte seule, en bas à gauche. */
  let minimapScreen = false;
  const mmPreview = document.createElement('div');
  mmPreview.className = 'pv-mmpreview';
  root.appendChild(mmPreview);
  function applyScreen() {
    const inTour = screen !== 'exterior';
    // Entrée et sortie (passage extérieur ↔ intérieur) : aucune interface, la
    // transition se suffit à elle-même.
    const transition = status.state === 'enter' || status.state === 'exit';
    const show = inTour && !hidden && !transition && !handActive && !mapOpen;
    fade(el.resume, inTour && hidden && !transition && !mapOpen);
    if (show && !shown) animateTitle();
    shown = show;
    const inMotion = !!o.motion?.active();
    const looking = inMotion && !!o.motion?.looking();
    motionShown = inMotion;
    lookShown = looking;
    // Fiche d'une œuvre hors visite (point d'œuvre du parcours, bouton « fiche ») : par-dessus l'écran.
    if (sheet !== null && (status.state !== 'idle' || collectionOpen || mapOpen)) sheet = null;
    const sheetOn = sheet !== null;
    root.classList.toggle('is-motion', inMotion);
    root.classList.toggle('is-msheet', sheetOn);
    const free = status.state === 'idle' && !collectionOpen && !mapOpen && !sheetOn && !minimapScreen;
    // Au sol : la barre de l'écran « Visite à pied » remplace celle de la vue extérieure.
    const walkOn = free && !inMotion && !!o.walk?.active();
    fade(el.start, free && !inMotion && !walkOn);
    if (xbars.walk) fade(xbars.walk, walkOn);
    const motionUi = free && inMotion && !looking;
    fade(el.mbar, motionUi);
    fade(el.lookResume, free && looking);
    syncMotionButtons();
    // Barres des fenêtres (carte, collection, « À propos ») : la plus haute ouverte.
    const top: BarScreen | null = aboutOpen ? 'about' : collectionOpen ? 'collection' : mapOpen ? 'map' : null;
    for (const sc of ['map', 'collection', 'about'] as BarScreen[]) if (xbars[sc]) fade(xbars[sc]!, top === sc);
    if (top && xbars[top] && root.lastElementChild !== xbars[top]) root.appendChild(xbars[top]!);
    const mobile = MOBILE.matches;
    const info = (show && screen === 'info') || sheetOn;
    // Parcours : titre et auteur de l'œuvre dont on approche la pastille (sans boutons).
    const captionOn = motionUi && caption !== null;
    root.classList.toggle('is-caption', captionOn && !show && !sheetOn);
    fade([el.head, el.veil], show || sheetOn || captionOn);
    // Fiche sur mobile : plus aucune commande autour, une croix en bas au centre.
    const bottom = show && !(mobile && screen === 'info');
    // Panneaux réglables (design) : mini-carte (visite, parcours), bandeau des œuvres (visite).
    const panels = o.design?.().panels;
    const stripOn = !!panels?.strip.includes('tour');
    root.classList.toggle('has-strip', stripOn && bottom);
    fade(el.bottom, bottom && stripOn, { y: bottom ? 0 : 16 });
    fade(el.tbar, bottom);
    if (tbarShown !== bottom) fade(el.head.querySelectorAll('[data-item]:not([data-piece])'), bottom);
    tbarShown = bottom;
    // Ligne du bas (boutons, timeline) : celle de la visite ou du parcours.
    const dock = (tour.active ? el.tbar : el.mbar).querySelector<HTMLElement>('.pv-dock')!;
    // Disposition en arbre : la frise va à sa place dans l'arbre (si elle y est).
    const tlSlot = dock.querySelector<HTMLElement>('.pv-tlslot') ?? dock.querySelector<HTMLElement>('.pv-dock__tl')!;
    if (el.tl.parentElement !== tlSlot) tlSlot.appendChild(el.tl);
    // Mini-carte : c'est le bouton carte en forme « Mini-carte » de la barre affichée ; elle
    // prend sa place.
    const barOn: BarScreen | null = top === 'collection' || top === 'about' ? top : top ? null : walkOn ? 'walk' : free && !inMotion ? 'exterior' : motionUi ? 'motion' : bottom ? 'tour' : null;
    const barHost = barOn === 'exterior' ? el.start : barOn === 'motion' ? el.mbar : barOn === 'tour' ? el.tbar : barOn ? (xbars[barOn] ?? null) : null;
    const mapSlot = minimapScreen ? mmPreview : (barHost?.querySelector<HTMLElement>('.pv-mapslot') ?? null);
    const mm = !!mapSlot;
    if (mapSlot && el.minimap.parentElement !== mapSlot) {
      mapSlot.appendChild(el.minimap);
      // Nouvelle place : l'élément d'interface change (bouton carte, ou cadre sur l'écran Mini-carte).
      el.minimap.querySelectorAll<HTMLElement>('[data-ui]').forEach((x) => delete x.dataset.ui);
      delete el.minimap.dataset.ui;
      if (o.design) tagUi(root, o.design());
    }
    fade(el.minimap, mm && !!o.minimap);
    // Masquée : elle ne garde pas sa place dans la ligne du bas.
    el.minimap.classList.toggle('is-off', !(mm && !!o.minimap));
    minimapShown = mm;
    // Timeline (parcours) / frise (visite) : affichée si le parcours a des pastilles.
    const tlInfo = o.motion?.timeline();
    const hasTl = !!tlInfo && tlInfo.total > 0;
    const tlOn = (motionUi && hasTl && tlInfo!.show) || (bottom && hasTl && tlInfo!.markers.length > 0);
    fade(el.tl, tlOn);
    // Sans frise (pas de parcours) : sa place disparaît, et le groupe centré vient à sa place
    // dans la ligne des boutons (au lieu de flotter au-dessus d'une frise vide).
    for (const bar of [el.tbar, el.mbar]) {
      const d = bar.querySelector<HTMLElement>('.pv-dock')!;
      const noTl = !(tlOn && d === dock);
      d.classList.toggle('is-notl', noTl);
      const center = bar.querySelector<HTMLElement>('.pv-bar__center')!;
      const sideR = d.querySelector<HTMLElement>('.pv-dock__side--r')!;
      if (noTl && center.parentElement !== d) d.insertBefore(center, sideR);
      else if (!noTl && center.parentElement === d) bar.insertBefore(center, d.nextSibling);
    }
    fade([el.headActions, el.more, el.headShare], show && screen === 'auto');
    // Fiche ouverte : « Découvrir » et « Partager » laissent leur place (la fiche monte sous l'auteur).
    root.classList.toggle('is-info', info);
    fade(el.infoClose, info && !mobile);
    fade(el.infoCloseBottom, info && mobile);
    if (info) placeInfo();
    else el.info.style.top = '';
    fade(el.info, info, { x: info ? 0 : -24 });
    fade(el.veilInfo, info);
    // Flèches du carrousel : écran de visite seulement (la fiche occupe le bord gauche).
    fade(el.arrows, show && screen === 'auto');
    // « À propos » : vue extérieure seulement.
    fade(el.aboutBtn, free && !inMotion);
    // Sur une œuvre (parcours ou orbite libre) : ses points d'intérêt et, en noir, les points
    // des autres œuvres. Vue extérieure et parcours animé : points d'œuvre.
    const onWork = inTour && screen === 'auto' && status.state === 'loop' && !transition && !mapOpen && (show || status.userControl);
    extOnWork = onWork;
    el.extDots.classList.toggle('is-onwork', onWork);
    el.hotspots.classList.toggle('is-orbit', status.userControl);
    const ext = free || onWork;
    extShown = ext;
    fade(el.extDots, ext);
    // Vue extérieure : points d'intérêt des œuvres, de près (réglage de la visite guidée).
    extSpotsOn = free && !inMotion && !walkOn && (o.extSpotDistance?.() ?? 0) > 0;
    if (extSpotsOn && spotMode !== 'ext') buildExtSpots();
    else if (!extSpotsOn && spotMode === 'ext' && status.state === 'idle') clearExtSpots();
    fade(el.hotspots, onWork || extSpotsOn);
    if (screen === 'info' && show) {
      revealInfo();
      requestAnimationFrame(() => updateScrollThumb(el.infoScroll, el.infoThumb));
    }
  }

  // ---- Fiche d'une œuvre hors visite (parcours animé, bouton) -------------------------
  /** Œuvre dont la fiche est ouverte hors visite, ou null. */
  let sheet: number | null = null;
  /** Le parcours était déjà en pause à l'ouverture de la fiche (il le reste à la fermeture). */
  let sheetWasPaused = false;
  function openSheet(i: number) {
    if (!o.works()[i] || tour.active) return;
    if (sheet === null) {
      sheetWasPaused = !!o.motion?.paused();
      if (o.motion?.active()) o.motion.setPaused(true);
    }
    sheet = i;
    setWork(i);
    applyScreen();
    animateTitle();
    revealInfo();
    requestAnimationFrame(() => updateScrollThumb(el.infoScroll, el.infoThumb));
  }
  function closeSheet() {
    if (sheet === null) return;
    sheet = null;
    if (o.motion?.active() && !sheetWasPaused) o.motion.setPaused(false);
    applyScreen();
  }

  // ---- Parcours : titre de l'œuvre autour de sa pastille ---------------------------------
  /** Œuvre dont le titre est affiché pendant le parcours (près de sa pastille), ou null. */
  let caption: number | null = null;
  function updateCaption() {
    const tl = o.motion?.timeline();
    let near: number | null = null;
    if (tl && tl.total > 0 && (tl.captionMs ?? 3000) > 0) {
      const win = (tl.captionMs ?? 3000) / 1000;
      let best = Infinity;
      for (const m of tl.markers) {
        const d = Math.abs(m.t * tl.total - tl.time);
        if (d <= win && d < best && o.works()[m.work]) {
          best = d;
          near = m.work;
        }
      }
    }
    if (near === caption) return;
    caption = near;
    if (near !== null) {
      const w = o.works()[near];
      titleSplit?.revert();
      titleSplit = null;
      setTitle(w.title);
      el.author.textContent = w.author;
    }
    applyScreen();
    if (near !== null) animateTitle();
  }

  // ---- Titre, auteur, fiche ------------------------------------------------------
  let titleSplit: SplitText | null = null;
  function setWork(i: number) {
    const w = o.works()[i];
    workIndex = i;
    if (!w) return;
    titleSplit?.revert();
    titleSplit = null;
    setTitle(w.title);
    el.author.textContent = w.author;
    alignClose();
    if (shown) animateTitle();
    renderInfo(w);
    buildHotspots(w);
    markStrip();
    markMinimap();
  }

  // ---- Sortie par le dézoom (orbite libre) : bouton de la vue extérieure et anneau ----------
  const exitRing = root.querySelector<HTMLElement>('.pv-exitring')!;
  const exitArc = exitRing.querySelector<SVGCircleElement>('circle')!;
  const EXIT_C = 2 * Math.PI * 28;
  exitArc.style.strokeDasharray = `${EXIT_C}`;
  let exiting = false;
  function updateExitRing() {
    const p = status.userControl && !mapOpen ? tour.exitProgress : 0;
    const on = p > 0.01;
    if (on !== exiting) {
      exiting = on;
      // Même icône que le bouton de la vue extérieure (design compris).
      const icon = root.querySelector('.pv-home svg');
      if (on && icon) exitRing.querySelector('.pv-exitring__icon')!.innerHTML = icon.outerHTML;
      root.classList.toggle('is-exiting', on);
      exitRing.tabIndex = on ? 0 : -1;
    }
    exitArc.style.strokeDashoffset = `${EXIT_C * (1 - p)}`;
  }

  // ---- Vue extérieure : points d'œuvre ------------------------------------------------
  let extShown = false;
  /** Points d'œuvre affichés sur une œuvre : celui de l'œuvre en cours est masqué. */
  let extOnWork = false;
  interface ExtDot {
    btn: HTMLButtonElement;
    pos: Vector3;
    occluders?: readonly string[];
    a: number;
  }
  let extDots: ExtDot[] = [];
  function buildExtDots() {
    el.extDots.innerHTML = '';
    extDots = o.works().map((w, i) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pv-ext-dot';
      btn.dataset.work = String(i);
      btn.setAttribute('aria-label', `Visiter : ${w.title}`);
      btn.innerHTML = `<i class="pv-map__dot"></i><span>${esc(w.title)}</span>`;
      markExtDot(btn, w);
      el.extDots.appendChild(btn);
      return { btn, pos: new Vector3(...w.focus), occluders: w.occluders, a: 0 };
    });
  }
  /** Couleur et icône du point d'une œuvre (vue extérieure). */
  function markExtDot(btn: HTMLElement, w: TourWork) {
    applyMarker(btn.querySelector<HTMLElement>('.pv-map__dot')!, w.marker, o.design?.());
    btn.classList.toggle('is-icon', !!w.marker?.icon);
  }
  el.extDots.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-work]');
    if (!b) return;
    tour.start(Number(b.dataset.work));
  });
  const cutAxis = new Vector3();
  const cutRel = new Vector3();
  /**
   * Point d'œuvre et découpe active (cylindre de la caméra vers la cible) :
   * - « beyond » : dans le cylindre et AU-DELÀ de sa fin, vu par l'ouverture : montré ;
   * - « cut » : dans le cylindre côté caméra, effacé avec son mur (son point flotterait
   *   dans le vide) : caché ;
   * - null : hors de la découpe (ou pas de découpe) : la ligne de vue décide.
   */
  function cutState(p: Vector3): 'beyond' | 'cut' | null {
    const c = o.cut;
    if (!c || c.uCutStrength.value < 0.6) return null;
    cutAxis.subVectors(c.uCutTarget.value, c.uCutCam.value);
    const len = Math.max(cutAxis.length(), 1e-3);
    cutRel.subVectors(p, c.uCutCam.value);
    const t = cutRel.dot(cutAxis) / (len * len);
    const d = cutRel.addScaledVector(cutAxis, -t).length();
    if (t <= 0 || d >= c.uCutRadius.value - c.uCutFeather.value) return null;
    return t > 1 ? 'beyond' : 'cut';
  }
  /**
   * Vue extérieure et parcours animé : œuvre en vue (ligne de vue libre, objets choisis par
   * œuvre), vérifiée une œuvre par image.
   */
  const sight = new Map<number, boolean>();
  let sightNext = 0;
  let sightAt = 0;
  function updateExtDots(dt: number) {
    if (!extShown) return;
    const W = o.container.clientWidth;
    const H = o.container.clientHeight;
    const k = 1 - Math.exp(-8 * dt);
    // Une œuvre par passage, au plus toutes les 100 ms (le résultat suit la caméra en fondu).
    const now = performance.now();
    if (extDots.length && now - sightAt >= 100) {
      sightAt = now;
      const i = sightNext++ % extDots.length;
      const c = cam();
      sight.set(i, o.lineOfSight ? o.lineOfSight(c, extDots[i].pos, extDots[i].occluders) : true);
    }
    for (const [j, d] of extDots.entries()) {
      ndc.copy(d.pos).project(cam());
      const onScreen = ndc.z < 1 && Math.abs(ndc.x) < 0.95 && Math.abs(ndc.y) < 0.95;
      const cs = cutState(d.pos);
      const seen = cs === 'beyond' || (cs === null && (sight.get(j) ?? true));
      const own = extOnWork && j === workIndex;
      // Vue extérieure : ses points d'intérêt affichés de près, le point d'œuvre s'efface.
      const near = spotMode === 'ext' && extSpotsOn ? (extNear.get(j) ?? 0) : 0;
      d.a += ((onScreen && seen && !own ? 1 - near : 0) - d.a) * k;
      d.btn.style.opacity = d.a.toFixed(3);
      d.btn.style.visibility = d.a < 0.02 ? 'hidden' : '';
      d.btn.style.transform = `translate(${((ndc.x + 1) / 2) * W}px, ${((1 - ndc.y) / 2) * H}px)`;
    }
  }

  /**
   * Titre de l'œuvre : si un mot est plus large que la place disponible (titre long sur
   * mobile), la taille du titre diminue jusqu'à ce qu'il tienne, sans couper de mot.
   */
  function setTitle(text: string) {
    el.title.textContent = text;
    fitTitle();
  }
  function fitTitle() {
    const t = el.title;
    t.style.fontSize = '';
    const max = t.clientWidth;
    const node = t.firstChild;
    if (!max || !node || node.nodeType !== Node.TEXT_NODE) return;
    // Largeur réelle de chaque mot (police chargée, largeur variable comprise).
    const range = document.createRange();
    let widest = 0;
    for (const m of (node.textContent ?? '').matchAll(/S+/g)) {
      range.setStart(node, m.index!);
      range.setEnd(node, m.index! + m[0].length);
      widest = Math.max(widest, range.getBoundingClientRect().width);
    }
    if (widest <= max) return;
    const size = parseFloat(getComputedStyle(t).fontSize);
    t.style.fontSize = `${Math.max(22, Math.floor((size * max) / widest) - 1)}px`;
  }
  window.addEventListener('resize', () => {
    if (!titleSplit) fitTitle();
  });
  document.fonts?.ready.then(() => {
    if (!titleSplit) fitTitle();
  });

  /** Apparition du titre lettre par lettre, puis de l'auteur. */
  function animateTitle() {
    if (REDUCED || !el.title.textContent) return;
    titleSplit?.revert();
    // Lettres groupées par mot : un mot ne se coupe jamais entre deux lignes.
    titleSplit = new SplitText(el.title, { type: 'words,chars', wordsClass: 'pv-word', charsClass: 'pv-char' });
    gsap.from(titleSplit.chars, { yPercent: 60, autoAlpha: 0, duration: 0.6, ease: 'power3.out', stagger: 0.025 });
    gsap.from(el.author, { autoAlpha: 0, y: 6, duration: 0.5, delay: 0.15 });
  }

  /**
   * Centre la croix de la fiche sur la hauteur des capitales du titre (et non sur
   * sa boîte de ligne, qui inclut l'espace des jambages).
   */
  const metrics = document.createElement('canvas').getContext('2d')!;
  function alignClose() {
    const cs = getComputedStyle(el.title);
    const size = parseFloat(cs.fontSize);
    // (La largeur « 125% » n'est pas acceptée par le raccourci font du canvas ; sans effet sur les hauteurs.)
    metrics.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    const m = metrics.measureText('L');
    const ascent = m.fontBoundingBoxAscent ?? size * 0.95;
    const descent = m.fontBoundingBoxDescent ?? size * 0.25;
    const cap = m.actualBoundingBoxAscent || size * 0.72;
    const lineH = parseFloat(cs.lineHeight) || size;
    // Haut de la boîte de ligne → ligne de base, puis milieu des capitales.
    const baseline = (lineH - (ascent + descent)) / 2 + ascent;
    const capMid = baseline - cap / 2;
    el.infoClose.style.marginTop = `${Math.round(capMid - el.infoClose.offsetHeight / 2 || 0)}px`;
  }
  window.addEventListener('resize', alignClose);
  // Aperçu du back-office : passage écran large ↔ mobile sans redimensionner la fenêtre.
  MOBILE.addEventListener('change', () => requestAnimationFrame(alignClose));
  document.fonts?.ready.then(alignClose);

  function renderInfo(w: TourWork) {
    const blocks = w.content?.blocks ?? [];
    el.infoScroll.innerHTML = blocks.length
      ? blocks
          .map((b) =>
            b.type === 'image'
              ? b.src
                ? `<figure class="pv-block pv-block--image"><img src="${esc(withBase(mini(b.src, 'fiche')))}" alt="${esc(b.alt)}" loading="lazy" data-zoom><button type="button" class="pv-block__zoom" data-zoom aria-label="Agrandir l'image">${ICONS.expand}</button></figure>`
                : ''
              : `<div class="pv-block pv-block--text">${cleanHtml(b.html)}</div>`,
          )
          .join('')
      : `<div class="pv-block pv-block--text"><p>${esc(w.title)}${w.author ? ` — ${esc(w.author)}` : ''}</p></div>`;
    el.infoScroll.scrollTop = 0;
    updateScrollThumb(el.infoScroll, el.infoThumb);
  }
  /**
   * La fiche commence juste sous l'auteur (« Découvrir » n'y est plus) : un titre sur deux
   * lignes la repousse d'autant. Écran large : jamais plus haut que sa place d'origine.
   */
  /** Pixels à l'écran → pixels de la vue (aperçu du back-office réduit pour tenir dans la fenêtre). */
  function viewScale(rr = root.getBoundingClientRect()) {
    return rr.width > 0 && root.clientWidth > 0 ? root.clientWidth / rr.width : 1;
  }
  function placeInfo() {
    const mobile = MOBILE.matches;
    const rr = root.getBoundingClientRect();
    const f = viewScale(rr);
    if (el.info.closest('.pv-cell, .pv-node')) {
      // Dans un compartiment : à sa place, 28 px (mobile 22) sous ce qui la précède ; écran
      // large : jamais plus haut que 170 px. Sa hauteur s'arrête avant les commandes du bas.
      el.info.style.top = '';
      el.info.style.marginTop = '0px';
      el.info.style.height = '';
      const t0 = (el.info.getBoundingClientRect().top - rr.top) * f;
      let base = t0;
      // Auteur vide (masqué) juste avant : on garde l'écart d'origine, qui comptait sa marge.
      let prev = [...el.info.parentElement!.children].slice(0, [...el.info.parentElement!.children].indexOf(el.info)).filter((e) => (e as HTMLElement).offsetHeight > 0 || e === el.author).pop();
      // (Arbre : l'auteur peut être le dernier élément du conteneur qui précède.)
      while (prev?.classList.contains('pv-node') && prev.lastElementChild) prev = prev.lastElementChild;
      if (prev === el.author && !el.author.textContent?.trim()) base += parseFloat(getComputedStyle(el.author).marginTop) || 0;
      const want = mobile ? base + 22 : Math.max(base + 28, 170);
      el.info.style.marginTop = `${Math.round(want - t0)}px`;
      const H = root.clientHeight;
      // Bas d'origine (écran large : 300 px du bas ; mobile : au-dessus de la croix), ou plus
      // haut si des commandes affichées (moitié basse) commencent avant.
      let limit = mobile ? H - (parseFloat(getComputedStyle(el.info).getPropertyValue('--pv-info-bottom')) || 136) : H - 300;
      for (const e of root.querySelectorAll<HTMLElement>('.pv-dock, .pv-zone:not(.pv-zone--top), .pv-tl, .pv-bottom')) {
        const b = e.getBoundingClientRect();
        if (b.height <= 0 || b.top - rr.top < rr.height / 2) continue;
        if (e.checkVisibility && !e.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
        limit = Math.min(limit, (b.top - rr.top) * f - 12);
      }
      el.info.style.height = `${Math.max(Math.round(limit - Math.round(want)), 120)}px`;
      return;
    }
    el.info.style.marginTop = el.info.style.height = '';
    const top = (el.author.getBoundingClientRect().bottom - rr.top) * f + (mobile ? 22 : 28);
    el.info.style.top = `${Math.round(mobile ? top : Math.max(top, 170))}px`;
  }
  function revealInfo() {
    gsap.fromTo(
      el.infoScroll.querySelectorAll('.pv-block'),
      { autoAlpha: 0, y: 18 },
      { autoAlpha: 1, y: 0, duration: D(0.55), ease: 'power2.out', stagger: D(0.08), delay: D(0.15), overwrite: true },
    );
  }
  /** Indicateur de défilement vertical (barre blanche sur piste grise). */
  function updateScrollThumb(scroller: HTMLElement, thumb: HTMLElement) {
    const ratio = scroller.clientHeight / Math.max(scroller.scrollHeight, 1);
    const pos = scroller.scrollTop / Math.max(scroller.scrollHeight - scroller.clientHeight, 1);
    thumb.style.height = `${Math.min(ratio, 1) * 100}%`;
    thumb.style.transform = `translateY(${pos * (1 / Math.min(ratio, 1) - 1) * 100}%)`;
  }
  el.infoScroll.addEventListener('scroll', () => updateScrollThumb(el.infoScroll, el.infoThumb), { passive: true });

  // ---- Points d'intérêt -----------------------------------------------------------
  interface HotspotView {
    pos: Vector3;
    /** Échelle affichée (orbite libre : points réduits), lissée. */
    sk?: number;
    /** Durée propre au point (ms), sinon durée générale. */
    durationMs?: number;
    def: TourHotspot;
    dot: HTMLButtonElement;
    text: HTMLDivElement;
    x: number;
    y: number;
    init: boolean;
    /** Point « zone » : points de l'enveloppe de la zone (cadre à l'écran, texte placé hors du cadre). */
    hull: Vector3[] | null;
    /** Trait du point au texte (point « zone »). */
    link: HTMLDivElement | null;
    tx: number;
    ty: number;
    tinit: boolean;
    /** Vue extérieure : opacité lissée et œuvre du point. */
    a?: number;
    work?: number;
  }
  let spots: HotspotView[] = [];
  /** Points de l'œuvre en cours, ou ceux de toutes les œuvres en vue extérieure (de près). */
  let spotMode: 'work' | 'ext' = 'work';
  /** Vue extérieure : points d'intérêt affichés (réglage et écran). */
  let extSpotsOn = false;
  /** Œuvre à points « zone » : défilement automatique aussi sur mobile, encart sans fermeture auto. */
  let zoneWork = false;

  /** Enveloppe d'une zone : coins des formes, sommets des tracés en bas et en haut (64 points au plus). */
  function zoneHull(h: TourHotspot): Vector3[] | null {
    if (h.kind !== 'zone') return null;
    const pts: Vector3[] = [];
    const e = new Euler();
    for (const f of h.shapes ?? []) {
      e.set(...(f.rotation.map((d) => (d * Math.PI) / 180) as [number, number, number]));
      for (let k = 0; k < 8; k++) {
        const c = new Vector3(k & 1 ? 0.5 : -0.5, k & 2 ? 0.5 : -0.5, k & 4 ? 0.5 : -0.5).multiply(new Vector3(...f.scale)).applyEuler(e);
        pts.push(c.add(new Vector3(...f.position)));
      }
    }
    for (const t of h.traces ?? []) {
      const top = Math.max(...t.points.map((p) => p[1])) + t.height;
      const step = Math.max(1, Math.ceil(t.points.length / 16));
      for (let k = 0; k < t.points.length; k += step) {
        const p = t.points[k];
        pts.push(new Vector3(...p), new Vector3(p[0], top, p[2]));
      }
    }
    return pts.length ? pts : null;
  }
  let active = 0;
  let cycle = 0;
  let textSplit: SplitText | null = null;

  /** Vue extérieure : les points d'intérêt de toutes les œuvres, sans défilement. */
  function buildExtSpots() {
    buildHotspots(null);
  }
  /** Vue extérieure : proximité (0–1) de chaque œuvre dont les points d'intérêt s'affichent. */
  const extNear = new Map<number, number>();
  function clearExtSpots() {
    if (spotMode !== 'ext') return;
    extNear.clear();
    el.hotspots.classList.remove('is-ext');
    closeZoneCard();
    el.hotspots.innerHTML = '';
    spots = [];
    active = -1;
    spotMode = 'work';
    o.setZone?.(null);
  }
  function buildHotspots(w: TourWork | null) {
    el.hotspots.innerHTML = '';
    spotMode = w ? 'work' : 'ext';
    const list = w ? (w.hotspots ?? []).map((h) => ({ h, wi: -1 })) : o.works().flatMap((x, wi) => (x.hotspots ?? []).map((h) => ({ h, wi })));
    el.hotspots.classList.toggle('is-ext', !w);
    spots = list.map(({ h, wi }, k) => {
      const dot = document.createElement('button');
      dot.type = 'button';
      dot.className = 'pv-spot';
      dot.dataset.spot = String(k);
      dot.setAttribute('aria-label', `Point d'intérêt ${k + 1}`);
      // Point « zone » déjà actif : 2e clic sur la miniature → bulle.
      dot.addEventListener('click', () => {
        // Vue extérieure : même comportement, sans visite guidée ; un point texte retouché se ferme.
        if (spotMode === 'ext') {
          if (k === active && h.kind !== 'zone') return deactivate();
          return h.kind === 'zone' && k === active ? openZoneCard(k) : activate(k);
        }
        // Orbite libre : le point touché s'affiche (point « zone » : bulle et zone tout de suite).
        if (status.userControl) return pickInOrbit(k);
        return h.kind === 'zone' && k === active ? openZoneCard(k) : activate(k);
      });
      const text = document.createElement('div');
      text.className = 'pv-spot__text';
      text.textContent = h.text;
      const zone = h.kind === 'zone';
      let link: HTMLDivElement | null = null;
      if (zone) {
        // Point « zone » : noir au repos ; actif, plus grand, bord blanc et miniature (ou blanc).
        dot.classList.add('pv-spot--zone');
        if (h.thumbnail) {
          const img = document.createElement('img');
          img.className = 'pv-spot__img';
          img.src = withBase(mini(h.thumbnail, 'pastille'));
          img.alt = '';
          img.loading = 'lazy';
          dot.append(img);
        }
        if (h.card?.title) dot.setAttribute('aria-label', h.card.title);
        text.classList.add('pv-spot__text--zone');
        link = document.createElement('div');
        link.className = 'pv-spot__link';
        el.hotspots.append(link);
      }
      applyMarker(dot, h.marker, o.design?.());
      el.hotspots.append(dot, text);
      return { pos: new Vector3(...h.position), durationMs: h.durationMs, def: h, dot, text, x: 0, y: 0, init: false, hull: zoneHull(h), link, tx: 0, ty: 0, tinit: false, a: 0, work: wi };
    });
    if (!w) {
      // Vue extérieure : aucun point actif d'emblée, ni défilement.
      zoneWork = true;
      closeZoneCard();
      active = -1;
      cycle = 0;
      markSpots();
      applyDesign();
      return;
    }
    zoneWork = spots.some((s) => s.hull);
    closeZoneCard();
    active = -1;
    cycle = 0;
    closeSpotCard();
    applyDesign();
    // Desktop (et œuvre à zones) : premier point affiché d'emblée, puis cycle. Mobile : rien avant un tap.
    if (!MOBILE.matches || zoneWork) activate(0, false);
  }
  /**
   * Point d'intérêt actif. Desktop : son texte flotte à côté du point. Mobile : le
   * texte s'affiche par-dessus le bandeau pendant 5 s (croix pour fermer).
   */
  function activate(k: number, animate = true) {
    if (!spots.length) return;
    closeZoneCard();
    active = ((k % spots.length) + spots.length) % spots.length;
    cycle = 0;
    markSpots();
    // Mobile : le texte passe dans l'encart, sauf pour les points « zone » (à côté de la zone,
    // comme sur écran large).
    if (MOBILE.matches && !zoneWork && spotMode === 'work') return openSpotCard(spots[active].text.textContent ?? '');
    textSplit?.revert();
    const t = spots[active].text;
    if (animate && !REDUCED && t.textContent) {
      textSplit = new SplitText(t, { type: 'words' });
      gsap.from(textSplit.words, { autoAlpha: 0, y: 8, duration: 0.45, ease: 'power2.out', stagger: 0.02 });
    }
  }
  /**
   * Orbite libre autour de l'œuvre : points noirs et plus petits, sans défilement ; seul le
   * point touché s'affiche (-1 : aucun).
   */
  let picked = -1;
  const current = () => (status.userControl && spotMode === 'work' ? picked : active);
  /** Vue extérieure : plus de point actif (texte, zone et bulle refermés). */
  function deactivate() {
    closeZoneCard();
    textSplit?.revert();
    textSplit = null;
    active = -1;
    markSpots();
  }
  function pickInOrbit(k: number) {
    const h = spots[k]?.def;
    if (!h) return;
    picked = k;
    if (h.kind === 'zone') {
      // Le parcours reprendra sur ce point.
      active = k;
      cycle = 0;
      markSpots();
      openZoneCard(k);
    } else activate(k);
  }
  function markSpots() {
    const cur = current();
    spots.forEach((s, j) => {
      s.dot.classList.toggle('is-active', j === cur);
      s.text.classList.toggle('is-active', j === cur);
      s.link?.classList.toggle('is-active', j === cur);
      // Point redevenu actif : il repart de sa vraie place (pas d'une ancienne position lissée).
      if (j !== cur) s.tinit = s.init = false;
    });
  }

  // Encart mobile par-dessus le bandeau : 5 s (décompte figé en pause ou en prise en main).
  const SPOTCARD_MS = 5000;
  let cardMs = -1;
  let cardSplit: SplitText | null = null;
  function openSpotCard(text: string) {
    // Annuler l'animation précédente AVANT d'écrire : revert() restaure le contenu
    // d'origine du découpage, sinon le texte du point précédent reviendrait.
    cardSplit?.revert();
    cardSplit = null;
    el.spotcardText.textContent = text;
    cardMs = 0;
    fade(el.spotcard, true);
    if (!REDUCED && text) {
      cardSplit = new SplitText(el.spotcardText, { type: 'words' });
      gsap.from(cardSplit.words, { autoAlpha: 0, y: 8, duration: 0.45, ease: 'power2.out', stagger: 0.02 });
    }
  }
  function closeSpotCard() {
    if (cardMs < 0) return;
    cardMs = -1;
    fade(el.spotcard, false);
    // Œuvre à zones : le point reste actif (sa zone aussi), seul le texte se ferme.
    if (MOBILE.matches && !zoneWork) {
      active = -1;
      markSpots();
    }
  }
  function onMobileChange() {
    layoutMinimap();
    // Formes des boutons propres à l'écran large ou au mobile.
    applyDesign();
    if (workIndex >= 0) {
      const w = o.works()[workIndex];
      if (w) buildHotspots(w);
    } else if (spotMode === 'ext') buildExtSpots();
    applyScreen();
  }

  const DEBUG_UI = new URLSearchParams(location.search).has('debug');
  const ndc = new Vector3();
  const camSpace = new Vector3();
  let safe = { left: 16, top: 120, right: 0, bottom: 0 };
  /** Zone libre pour le texte : entre le titre (haut) et les commandes (bas). */
  function measureSafe() {
    const r = o.container.getBoundingClientRect();
    // Bas de l'en-tête : ses éléments affichés (hauteur > 0) dans la moitié haute, fiche
    // exceptée. Jamais l'en-tête lui-même : rangé en compartiments, il couvre tout l'écran.
    let headBottom = -Infinity;
    for (const e of el.head.querySelectorAll<HTMLElement>('.pv-zone--top [data-item]:not([data-piece="info"])')) {
      const b = e.getBoundingClientRect();
      if (b.height > 0 && b.top < r.top + r.height / 2) headBottom = Math.max(headBottom, b.bottom);
    }
    const head = { bottom: Number.isFinite(headBottom) ? headBottom : r.top };
    // Commandes du bas : le haut de la frise, du dock ou de la barre affichés (les plus hauts),
    // dans la moitié basse de la vue. Jamais un conteneur plein écran (.pv-tbar) : une frise
    // masquée (display: none) ne doit pas faire mesurer la zone libre depuis le haut de l'écran.
    let ctrlTop = Infinity;
    for (const e of [el.tl, ...root.querySelectorAll<HTMLElement>('.pv-dock, .pv-zone, .pv-bar__left, .pv-bar__center, .pv-bar__right')]) {
      const b = e.getBoundingClientRect();
      if (b.height > 0 && b.width > 0 && b.top > r.top + r.height / 2 && b.top < r.bottom) ctrlTop = Math.min(ctrlTop, b.top);
    }
    // Vue réduite (aperçu du back-office « ajusté à la fenêtre ») : les mesures à l'écran
    // sont réduites, les positions des points non ; tout est ramené en pixels de la vue.
    const W = o.container.clientWidth;
    const H = o.container.clientHeight;
    const f = r.width > 0 && W > 0 ? W / r.width : 1;
    safe = {
      left: 16,
      right: W - 16,
      top: Math.max((head.bottom - r.top) * f + 12, 80),
      bottom: Number.isFinite(ctrlTop) ? Math.min((ctrlTop - r.top) * f - 12, H - 80) : H - 80,
    };
    // Garde-fou : une zone libre vide ou inversée enverrait tous les points au bord de l'écran.
    if (safe.bottom - safe.top < 80) {
      if (DEBUG_UI) console.warn('[points] zone libre invalide, repli sur la vue entière', safe);
      safe = { left: 16, right: W - 16, top: Math.min(safe.top, H * 0.3), bottom: H - 80 };
    }
  }

  /**
   * Chaque image : position écran des points. Le point actif (et son texte) reste
   * toujours à l'écran : hors champ ou derrière la caméra, il glisse vers le bord de
   * la zone libre, dans la direction du point (comme un indicateur de cible).
   */
  function updateHotspots(dt: number) {
    if (spotMode === 'ext') return updateExtSpots(dt);
    // Zone éclairée : celle du point actif, sur l'œuvre, écran du parcours seulement.
    // Orbite libre autour de l'œuvre (prise en main) : la zone s'efface, et revient avec le parcours.
    // En orbite libre, seulement celle du point dont la bulle est ouverte.
    const zoneOf = status.userControl ? (zcard >= 0 ? spots[zcard]?.def : null) : spots[active]?.def;
    o.setZone?.(spots.length && screen === 'auto' && status.state === 'loop' ? (zoneOf ?? null) : null);
    if (!spots.length || screen !== 'auto' || status.state !== 'loop') {
      if (zcard >= 0) closeZoneCard();
      return;
    }
    const W = o.container.clientWidth;
    const H = o.container.clientHeight;
    const cx = (safe.left + safe.right) / 2;
    const cy = (safe.top + safe.bottom) / 2;
    const k = 1 - Math.exp(-12 * dt);
    const cur = current();
    // Orbite libre : points inactifs réduits. Échelle placée APRÈS la position dans la
    // transformation (une propriété CSS « scale » réduirait aussi la position).
    const kScale = 1 - Math.exp(-10 * dt);
    spots.forEach((s, j) => {
      s.sk = (s.sk ?? 1) + ((status.userControl && j !== cur ? 0.75 : 1) - (s.sk ?? 1)) * kScale;
      const sc = Math.abs(s.sk - 1) > 1e-3 ? ` scale(${s.sk.toFixed(3)})` : '';
      camSpace.copy(s.pos).applyMatrix4(cam().matrixWorldInverse);
      const behind = camSpace.z > 0;
      ndc.copy(s.pos).project(cam());
      let x = ((ndc.x + 1) / 2) * W;
      let y = ((1 - ndc.y) / 2) * H;
      if (behind) {
        // Derrière la caméra : direction inversée, poussée loin vers le bord.
        x = cx - (x - cx) * 1e3;
        y = cy - (y - cy) * 1e3;
      }
      const inside = !behind && x >= safe.left && x <= safe.right && y >= safe.top && y <= safe.bottom;
      if (j !== cur) {
        s.dot.style.visibility = inside ? '' : 'hidden';
        s.dot.style.transform = `translate(${x}px, ${y}px)${sc}`;
        return;
      }
      if (!inside) {
        // Magnétisme : intersection de la droite centre → point avec le bord de la zone.
        const dx = x - cx;
        const dy = y - cy;
        const t = Math.min(Math.abs((safe.right - cx) / (dx || 1e-6)), Math.abs((safe.bottom - cy) / (dy || 1e-6)));
        x = cx + dx * Math.min(t, 1);
        y = cy + dy * Math.min(t, 1);
      }
      if (!s.init) {
        s.x = x;
        s.y = y;
        s.init = true;
      }
      s.x += (x - s.x) * k;
      s.y += (y - s.y) * k;
      s.dot.style.visibility = '';
      s.dot.classList.toggle('is-edge', !inside);
      s.dot.style.transform = `translate(${s.x}px, ${s.y}px)${sc}`;
      if (s.hull && placeZoneText(s, k)) return;
      if (s.link) s.link.style.visibility = 'hidden';
      // Texte à droite et au-dessus du point, retourné près des bords.
      const tw = s.text.offsetWidth;
      const th = s.text.offsetHeight;
      const flipX = s.x + 14 + tw > safe.right;
      const flipY = s.y - 10 - th < safe.top;
      const tx = flipX ? s.x - 14 - tw : s.x + 14;
      const ty = flipY ? s.y + 12 : s.y - 10 - th;
      s.text.style.transform = `translate(${Math.max(safe.left, tx)}px, ${ty}px)`;
    });
    placeZoneCard();
    // Pause, prise en main ou bulle ouverte : cycle et décompte de l'encart figés, texte maintenu.
    if (tour.manualPaused || status.userControl || zcard >= 0) return;
    if (MOBILE.matches && !zoneWork) {
      if (cardMs >= 0 && (cardMs += dt * 1000) >= SPOTCARD_MS) closeSpotCard();
    } else if (spots.length > 1) {
      cycle += dt * 1000;
      if (cycle >= (spots[active]?.durationMs ?? o.hotspotIntervalMs())) activate(active + 1);
    }
  }

  /**
   * Vue extérieure : les points d'intérêt proches de la caméra (moins que la distance
   * réglée) s'affichent en fondu. Comme sur l'œuvre, ils restent visibles à travers les
   * objets (posés au ras des surfaces, le terrain les recouvre souvent de quelques
   * centimètres). Un clic les active comme sur l'œuvre, sans entrer dans la visite.
   */
  function updateExtSpots(dt: number) {
    const cur = active >= 0 ? spots[active] : undefined;
    o.setZone?.(extSpotsOn && cur?.def.kind === 'zone' && (cur.a ?? 0) > 0.5 ? cur.def : null);
    if (!extSpotsOn || !spots.length) {
      if (zcard >= 0) closeZoneCard();
      return;
    }
    const W = o.container.clientWidth;
    const H = o.container.clientHeight;
    const k = 1 - Math.exp(-12 * dt);
    const kA = 1 - Math.exp(-8 * dt);
    const c = cam();
    const dist = o.extSpotDistance?.() ?? 0;
    // Fondu sur les derniers 15 % de la distance. Par œuvre : le point le plus proche
    // fait apparaître tous ceux de l'œuvre (et cache son point d'œuvre).
    const ramp = Math.max(dist * 0.15, 1);
    extNear.clear();
    for (const s of spots) {
      const n = Math.min(1, Math.max(0, (dist - c.position.distanceTo(s.pos)) / ramp));
      extNear.set(s.work ?? -1, Math.max(extNear.get(s.work ?? -1) ?? 0, n));
    }
    spots.forEach((s, j) => {
      camSpace.copy(s.pos).applyMatrix4(c.matrixWorldInverse);
      ndc.copy(s.pos).project(c);
      const x = ((ndc.x + 1) / 2) * W;
      const y = ((1 - ndc.y) / 2) * H;
      const onScreen = camSpace.z < 0 && x >= 0 && x <= W && y >= 0 && y <= H;
      const near = extNear.get(s.work ?? -1) ?? 0;
      s.a = (s.a ?? 0) + ((onScreen ? near : 0) - (s.a ?? 0)) * kA;
      // Trop loin ou hors champ : le point actif se ferme.
      if (j === active && (near <= 0 || !onScreen)) deactivate();
      s.dot.style.opacity = s.a.toFixed(3);
      s.dot.style.visibility = s.a < 0.02 ? 'hidden' : '';
      if (!s.init) {
        s.x = x;
        s.y = y;
        s.init = true;
      }
      s.x = x;
      s.y = y;
      s.dot.style.transform = `translate(${x}px, ${y}px)`;
      if (j !== active) return;
      s.dot.classList.remove('is-edge');
      if (s.hull && placeZoneText(s, k)) return;
      if (s.link) s.link.style.visibility = 'hidden';
      const tw = s.text.offsetWidth;
      const th = s.text.offsetHeight;
      const flipX = x + 14 + tw > W - 16;
      const flipY = y - 10 - th < 16;
      const tx = flipX ? x - 14 - tw : x + 14;
      const ty = flipY ? y + 12 : y - 10 - th;
      s.text.style.transform = `translate(${Math.max(16, tx)}px, ${ty}px)`;
    });
    placeZoneCard();
  }

  /**
   * Texte d'un point « zone » (écran large) : à côté du cadre de la zone à l'écran, du côté
   * où il y a le plus de place, pour ne pas cacher la zone éclairée ; un trait le relie au
   * point. false : zone hors champ (placement ordinaire).
   */
  const hullNdc = new Vector3();
  function placeZoneText(s: HotspotView, k: number): boolean {
    if (!s.hull) return false;
    const W = o.container.clientWidth;
    const H = o.container.clientHeight;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of s.hull) {
      camSpace.copy(p).applyMatrix4(cam().matrixWorldInverse);
      if (camSpace.z > -0.1) continue;
      hullNdc.copy(p).project(cam());
      const x = ((hullNdc.x + 1) / 2) * W;
      const y = ((1 - hullNdc.y) / 2) * H;
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
    if (!(x1 > x0)) return false;
    x0 = Math.max(x0, safe.left);
    y0 = Math.max(y0, safe.top);
    x1 = Math.min(x1, safe.right);
    y1 = Math.min(y1, safe.bottom);
    const tw = s.text.offsetWidth;
    const th = s.text.offsetHeight;
    const gap = 18;
    const clampX = (x: number) => Math.min(Math.max(x, safe.left), Math.max(safe.left, safe.right - tw));
    const clampY = (y: number) => Math.min(Math.max(y, safe.top), Math.max(safe.top, safe.bottom - th));
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    // Place libre de chaque côté du cadre (négative : le texte déborde sur la zone).
    const sides = [
      { room: safe.right - x1 - gap - tw, x: x1 + gap, y: clampY(cy - th / 2) },
      { room: x0 - gap - tw - safe.left, x: x0 - gap - tw, y: clampY(cy - th / 2) },
      { room: ((y0 - gap - th - safe.top) * tw) / Math.max(th, 1), x: clampX(cx - tw / 2), y: y0 - gap - th },
      { room: ((safe.bottom - y1 - gap - th) * tw) / Math.max(th, 1), x: clampX(cx - tw / 2), y: y1 + gap },
    ];
    const best = sides.reduce((a, b) => (b.room > a.room ? b : a));
    const tx = clampX(best.x);
    const ty = clampY(best.y);
    if (!s.tinit) {
      s.tx = tx;
      s.ty = ty;
      s.tinit = true;
    }
    s.tx += (tx - s.tx) * k;
    s.ty += (ty - s.ty) * k;
    s.text.style.transform = `translate(${s.tx}px, ${s.ty}px)`;
    // Trait : du point au bord le plus proche du texte.
    if (s.link) {
      const ex = Math.min(Math.max(s.x, s.tx), s.tx + tw);
      const ey = Math.min(Math.max(s.y, s.ty), s.ty + th);
      const dx = ex - s.x;
      const dy = ey - s.y;
      const len = Math.hypot(dx, dy);
      s.link.style.visibility = len > 44 ? '' : 'hidden';
      s.link.style.width = `${Math.max(0, len - 34)}px`;
      s.link.style.transform = `translate(${s.x}px, ${s.y}px) rotate(${Math.atan2(dy, dx)}rad) translateX(32px)`;
    }
    return true;
  }

  // ---- Bulle d'un point « zone » (2e clic) et volet --------------------------------
  let zcard = -1;
  const zc = {
    img: el.zcard.querySelector<HTMLElement>('.pv-map__card-img')!,
    title: el.zcard.querySelector<HTMLElement>('.pv-map__card-title')!,
    sub: el.zcard.querySelector<HTMLElement>('.pv-map__card-author')!,
    go: el.zcard.querySelector<HTMLElement>('.pv-map__card-go')!,
    goText: el.zcard.querySelector<HTMLElement>('.pv-map__card-go span')!,
    panelBg: el.zpanel.querySelector<HTMLElement>('.pv-zpanel__bg')!,
    panelInner: el.zpanel.querySelector<HTMLElement>('.pv-zpanel__inner')!,
    panelTitle: el.zpanel.querySelector<HTMLElement>('.pv-zpanel__title')!,
    panelVideo: el.zpanel.querySelector<HTMLElement>('.pv-zpanel__video')!,
    panelText: el.zpanel.querySelector<HTMLElement>('.pv-zpanel__text')!,
  };
  /** Bulle : comme celle de la carte. Le texte du point s'efface et le minuteur s'arrête. */
  function openZoneCard(k: number) {
    const h = spots[k]?.def;
    if (!h || h.kind !== 'zone') return;
    zcard = k;
    const c = h.card ?? { title: '' };
    // Diaporama (2 images au moins), sinon l'image de la bulle, sinon la miniature.
    const slides = (c.images ?? []).filter(Boolean);
    const img = slides.length >= 2 ? slides[0] : slides[0] || c.image || h.thumbnail || '';
    stopSlides();
    if (slides.length >= 2) {
      zc.img.innerHTML = `<div class="pv-slides">${slides.map((src, j) => `<img src="${esc(withBase(mini(src, 'carte')))}" alt=""${j ? ' loading="lazy" class="is-hidden"' : ''}>`).join('')}</div>`;
      startSlides(c.slideMs ?? 2000);
    } else zc.img.innerHTML = img ? `<img src="${esc(withBase(mini(img, 'carte')))}" alt="">` : '';
    zc.img.style.display = img ? '' : 'none';
    zc.title.textContent = c.title || h.text;
    zc.sub.textContent = c.subtitle ?? '';
    zc.sub.style.display = c.subtitle ? '' : 'none';
    zc.goText.textContent = c.button || 'Découvrir l’intérieur';
    zc.go.style.display = c.video || c.html ? '' : 'none';
    el.hotspots.classList.add('has-card');
    // Orbite libre : on y reste tant que la bulle est ouverte.
    tour.holdReturn(true);
    placeZoneCard();
    gsap.fromTo(el.zcard, { autoAlpha: 0, y: 8 }, { autoAlpha: 1, y: 0, duration: D(0.35), ease: 'power2.out', overwrite: true });
  }
  /** Ferme la bulle : le texte du point revient. */
  function closeZoneCard() {
    if (zcard < 0) return;
    zcard = -1;
    stopSlides();
    el.hotspots.classList.remove('has-card');
    tour.holdReturn(false);
    if (status.userControl && picked >= 0) {
      picked = -1;
      markSpots();
    }
    gsap.to(el.zcard, { autoAlpha: 0, duration: D(0.2), overwrite: true });
  }
  /** Diaporama de la bulle : une image après l'autre, en fondu. */
  let slideTimer = 0;
  function startSlides(ms: number) {
    let j = 0;
    slideTimer = window.setInterval(() => {
      const imgs = zc.img.querySelectorAll('.pv-slides img');
      if (!imgs.length) return stopSlides();
      imgs[j].classList.add('is-hidden');
      j = (j + 1) % imgs.length;
      imgs[j].classList.remove('is-hidden');
    }, Math.max(500, ms));
  }
  function stopSlides() {
    if (slideTimer) window.clearInterval(slideTimer);
    slideTimer = 0;
  }
  /** Écran large : la bulle suit le point, à sa droite (à sa gauche près du bord). Mobile : en bas (CSS). */
  function placeZoneCard() {
    if (zcard < 0) return;
    if (MOBILE.matches) {
      el.zcard.style.left = el.zcard.style.top = '';
      return;
    }
    const s = spots[zcard];
    const cw = el.zcard.offsetWidth;
    const ch = el.zcard.offsetHeight;
    let x = s.x + 44;
    if (x + cw > safe.right) x = s.x - 44 - cw;
    const y = Math.min(Math.max(s.y - ch / 2, safe.top), Math.max(safe.top, safe.bottom - ch));
    el.zcard.style.left = `${Math.max(safe.left, x)}px`;
    el.zcard.style.top = `${y}px`;
  }

  /** Lecteur de la vidéo : YouTube, Vimeo, sinon fichier vidéo. */
  function videoHtml(url: string): string {
    const yt = /(?:youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/)|youtu\.be\/)([\w-]{6,})/.exec(url);
    if (yt) return `<iframe src="https://www.youtube-nocookie.com/embed/${yt[1]}?rel=0&playsinline=1" title="Vidéo" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen></iframe>`;
    const vm = /vimeo\.com\/(?:video\/)?(\d+)/.exec(url);
    if (vm) return `<iframe src="https://player.vimeo.com/video/${vm[1]}" title="Vidéo" allow="autoplay; fullscreen; picture-in-picture" allowfullscreen></iframe>`;
    return `<video src="${esc(url.startsWith('/') ? withBase(url) : url)}" controls playsinline preload="metadata"></video>`;
  }
  let panelOpen = false;
  let pausedByPanel = false;
  let panelTl: gsap.core.Timeline | null = null;
  /** Volet : s'ouvre comme la carte (fond qui glisse, puis le contenu) ; le parcours est en pause. */
  function openZonePanel() {
    const h = spots[zcard]?.def;
    if (!h || panelOpen) return;
    const c = h.card ?? { title: '' };
    panelOpen = true;
    zc.panelTitle.textContent = c.title || h.text;
    zc.panelVideo.innerHTML = c.video ? videoHtml(c.video) : '';
    zc.panelVideo.style.display = c.video ? '' : 'none';
    // Texte riche saisi dans le back-office (comme « À propos »).
    zc.panelText.innerHTML = cleanHtml(c.html ?? '');
    zc.panelText.style.display = c.html ? '' : 'none';
    el.zpanel.classList.toggle('is-full', !c.html || !c.video);
    pausedByPanel = false;
    if (tour.active && !tour.manualPaused) {
      tour.togglePause();
      pausedByPanel = true;
    }
    panelTl?.kill();
    gsap.set(el.zpanel, { autoAlpha: 1 });
    gsap.set(zc.panelInner, { autoAlpha: 0 });
    panelTl = gsap
      .timeline()
      .fromTo(zc.panelBg, { xPercent: -100 }, { xPercent: 0, duration: D(0.6), ease: 'power3.inOut' })
      .fromTo(zc.panelInner, { autoAlpha: 0, y: 12 }, { autoAlpha: 1, y: 0, duration: D(0.45), ease: 'power2.out', clearProps: 'transform' });
  }
  function closeZonePanel() {
    if (!panelOpen) return;
    panelOpen = false;
    if (pausedByPanel && tour.active && tour.manualPaused) tour.togglePause();
    pausedByPanel = false;
    panelTl?.kill();
    panelTl = gsap
      .timeline()
      .to(zc.panelInner, { autoAlpha: 0, duration: D(0.2), ease: 'power2.in' })
      .to(zc.panelBg, { xPercent: 100, duration: D(0.6), ease: 'power3.inOut' })
      .set(el.zpanel, { autoAlpha: 0 })
      // Lecture arrêtée : le lecteur est retiré.
      .add(() => {
        zc.panelVideo.innerHTML = '';
      });
  }

  // ---- Bandeau de vignettes -------------------------------------------------------
  const thumbHtml = (w: TourWork, cls: string) =>
    w.thumbnail
      ? `<img class="${cls}" src="${esc(withBase(mini(w.thumbnail, 'carte')))}" alt="" loading="lazy">`
      : `<span class="${cls} pv-noimg">${esc(w.title)}</span>`;
  function buildStrip() {
    el.strip.innerHTML = o
      .works()
      // Titre toujours affiché, par-dessus la vignette (ou sur fond sombre sans image).
      .map(
        (w, i) =>
          `<button type="button" class="pv-thumb" data-work="${i}">${
            w.thumbnail ? `<img class="pv-thumb__img" src="${esc(withBase(mini(w.thumbnail, 'carte')))}" alt="" loading="lazy">` : ''
          }<span class="pv-thumb__title">${esc(w.title)}</span></button>`,
      )
      .join('');
    markStrip();
    applyDesign();
  }
  function markStrip() {
    el.strip.querySelectorAll<HTMLElement>('.pv-thumb').forEach((b) => {
      const on = Number(b.dataset.work) === workIndex;
      b.classList.toggle('is-current', on);
      if (on) b.setAttribute('aria-current', 'true');
      else b.removeAttribute('aria-current');
      if (on) el.strip.scrollTo({ left: b.offsetLeft - (el.strip.clientWidth - b.offsetWidth) / 2, behavior: REDUCED ? 'auto' : 'smooth' });
    });
  }
  const updateStripBar = () => {
    const s = el.strip;
    const ratio = s.clientWidth / Math.max(s.scrollWidth, 1);
    el.stripBar.style.width = `${Math.min(ratio, 1) * 100}%`;
    el.stripBar.style.transform = `translateX(${(s.scrollLeft / Math.max(s.scrollWidth - s.clientWidth, 1)) * (1 / Math.min(ratio, 1) - 1) * 100}%)`;
  };
  el.strip.addEventListener('scroll', updateStripBar, { passive: true });
  // Glisser à la souris (main) pour faire défiler le bandeau ; au doigt, le navigateur
  // s'en charge. Un glisser ne compte pas comme un clic sur une vignette.
  let drag: { id: number; x: number; left: number; moved: boolean } | null = null;
  let suppressClick = false;
  el.strip.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    drag = { id: e.pointerId, x: e.clientX, left: el.strip.scrollLeft, moved: false };
  });
  el.strip.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x;
    if (!drag.moved && Math.abs(dx) < 5) return;
    if (!drag.moved) {
      drag.moved = true;
      el.strip.setPointerCapture(e.pointerId);
      el.strip.classList.add('is-dragging');
    }
    el.strip.scrollLeft = drag.left - dx;
  });
  const endDrag = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.id) return;
    if (drag.moved) {
      suppressClick = true;
      el.strip.classList.remove('is-dragging');
      // Le magnétisme reprend après le glisser : la vignette la plus proche se recentre.
      el.strip.scrollBy({ left: 0 });
    }
    drag = null;
  };
  el.strip.addEventListener('pointerup', endDrag);
  el.strip.addEventListener('pointercancel', endDrag);
  el.strip.addEventListener('dragstart', (e) => e.preventDefault());
  el.strip.addEventListener('click', (e) => {
    if (suppressClick) {
      suppressClick = false;
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-work]');
    if (b) goToWork(Number(b.dataset.work));
  });
  // Molette verticale → défilement horizontal du bandeau.
  el.strip.addEventListener(
    'wheel',
    (e) => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        el.strip.scrollLeft += e.deltaY;
        e.preventDefault();
      }
    },
    { passive: false },
  );

  // ---- Collection -----------------------------------------------------------------
  let batch: ScrollTrigger[] = [];
  function buildCollection() {
    const works = o.works();
    el.collectionGrid.innerHTML = works
      .map(
        (w, i) => `<article class="pv-card" data-work="${i}">
          ${thumbHtml(w, 'pv-card__img')}
          <button type="button" class="pv-card__open" data-work="${i}" aria-label="Voir ${esc(w.title)}"></button>
          <div class="pv-card__text"><span>${esc(w.author)}</span><h3>${esc(w.title)}</h3></div>
          <button type="button" class="pv-card__share" data-share="${i}" aria-label="Partager ${esc(w.title)}">${ICONS.share}</button>
        </article>`,
      )
      .join('');
    buildFilters();
  }

  // ---- Collection : filtres par zone ---------------------------------------------------
  /** Zone filtrée (null : toutes les œuvres). */
  let filter: string | null = null;
  /** Zones proposées en filtres (au moins deux, chacune avec des œuvres), ou []. */
  function filterZones() {
    const zs = (o.motion?.zones() ?? []).filter((z) => z.works.length > 0);
    return zs.length >= 2 ? zs : [];
  }
  /** Titre du menu Collection : le texte du bouton Collection (propre au projet), sinon « Collection ». */
  function collectionName() {
    return o.design?.().elements.collection?.label?.trim() || 'Collection';
  }
  function setCollectionTitle(filters = filterZones().length > 0) {
    const name = collectionName();
    el.collectionTitle.textContent = filters ? `${name} :` : name;
    el.collection.setAttribute('aria-label', name);
  }
  function buildFilters() {
    const zs = filterZones();
    if (filter && !zs.some((z) => z.id === filter)) filter = null;
    el.collection.classList.toggle('has-filters', zs.length > 0);
    setCollectionTitle(zs.length > 0);
    const chip = (id: string, name: string) => `<button type="button" class="pv-filter" role="radio" data-filter="${esc(id)}" aria-checked="false">${esc(name)}</button>`;
    el.filtersScroll.innerHTML = zs.length ? [chip('', 'Tous'), ...zs.map((z) => chip(z.id, z.name))].join('') : '';
    applyFilter();
    requestAnimationFrame(updateFilterFade);
  }
  /** Cartes de la zone filtrée seulement ; compteur des œuvres affichées. */
  function applyFilter() {
    const z = filterZones().find((x) => x.id === filter);
    const keep = z ? new Set(z.works) : null;
    let n = 0;
    el.collectionGrid.querySelectorAll<HTMLElement>('.pv-card').forEach((c) => {
      const on = !keep || keep.has(Number(c.dataset.work));
      c.hidden = !on;
      if (on) n++;
    });
    el.collectionCount.textContent = pad2(n);
    el.filtersScroll.querySelectorAll<HTMLElement>('.pv-filter').forEach((b) => {
      const on = (b.dataset.filter ?? '') === (filter ?? '');
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-checked', String(on));
    });
  }
  /** Dégradé aux bords des filtres : seulement du côté où il en reste à faire défiler. */
  function updateFilterFade() {
    const sc = el.filtersScroll;
    const max = sc.scrollWidth - sc.clientWidth;
    el.filters.classList.toggle('is-more-left', sc.scrollLeft > 2);
    el.filters.classList.toggle('is-more-right', sc.scrollLeft < max - 2);
  }
  el.filtersScroll.addEventListener('scroll', updateFilterFade, { passive: true });
  // Molette verticale : défilement horizontal des filtres.
  el.filtersScroll.addEventListener(
    'wheel',
    (e) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      el.filtersScroll.scrollLeft += e.deltaY;
      e.preventDefault();
    },
    { passive: false },
  );
  // Glisser à la souris (le doigt fait défiler nativement) ; un glisser n'est pas un clic.
  let filterDrag: { id: number; x: number; left: number; moved: boolean } | null = null;
  let filterDragged = false;
  el.filtersScroll.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    filterDrag = { id: e.pointerId, x: e.clientX, left: el.filtersScroll.scrollLeft, moved: false };
    filterDragged = false;
  });
  el.filtersScroll.addEventListener('pointermove', (e) => {
    if (!filterDrag || e.pointerId !== filterDrag.id) return;
    const dx = e.clientX - filterDrag.x;
    if (!filterDrag.moved && Math.abs(dx) > 4) {
      filterDrag.moved = true;
      capture(el.filtersScroll, e.pointerId);
      el.filters.classList.add('is-dragging');
    }
    if (filterDrag.moved) el.filtersScroll.scrollLeft = filterDrag.left - dx;
  });
  const filterUp = (e: PointerEvent) => {
    if (!filterDrag || e.pointerId !== filterDrag.id) return;
    filterDragged = filterDrag.moved;
    filterDrag = null;
    el.filters.classList.remove('is-dragging');
  };
  el.filtersScroll.addEventListener('pointerup', filterUp);
  el.filtersScroll.addEventListener('pointercancel', filterUp);
  el.filtersScroll.addEventListener('click', (e) => {
    if (filterDragged) {
      filterDragged = false;
      return;
    }
    const b = (e.target as HTMLElement).closest<HTMLElement>('.pv-filter');
    if (!b) return;
    const next = b.dataset.filter || null;
    if (next === filter) return;
    filter = next;
    applyFilter();
    b.scrollIntoView({ inline: 'nearest', block: 'nearest', behavior: REDUCED ? 'auto' : 'smooth' });
    revealCards();
  });

  function openCollection(on: boolean) {
    if (on && zonesOpen) openZones(false);
    collectionOpen = on;
    batch.forEach((t) => t.kill());
    batch = [];
    fade(el.collection, on);
    applyScreen();
    if (!on) return;
    // À chaque ouverture : toutes les œuvres, filtres des zones actuelles.
    filter = null;
    buildFilters();
    el.filtersScroll.scrollLeft = 0;
    revealCards();
  }
  /** Apparition des cartes affichées, en cascade au fil du défilement. */
  function revealCards() {
    batch.forEach((t) => t.kill());
    batch = [];
    const scroller = el.collectionGrid;
    scroller.scrollTop = 0;
    const cards = scroller.querySelectorAll('.pv-card:not([hidden])');
    gsap.set(cards, { autoAlpha: 0, y: 40 });
    // Apparition en cascade au fil du défilement (ScrollTrigger.batch).
    requestAnimationFrame(() => {
      batch = ScrollTrigger.batch(cards, {
        scroller,
        start: 'top 98%',
        onEnter: (els) => gsap.to(els, { autoAlpha: 1, y: 0, duration: D(0.6), ease: 'power3.out', stagger: D(0.09), overwrite: true }),
      });
      ScrollTrigger.refresh();
      updateScrollThumb(scroller, el.collectionThumb);
    });
  }
  el.collectionGrid.addEventListener('scroll', () => updateScrollThumb(el.collectionGrid, el.collectionThumb), { passive: true });
  el.collectionGrid.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    const share = t.closest<HTMLElement>('[data-share]');
    if (share) return void shareWork(o.works()[Number(share.dataset.share)]);
    const card = t.closest<HTMLElement>('[data-work]');
    if (!card) return;
    openCollection(false);
    goToWork(Number(card.dataset.work));
  });

  // ---- Parcours de visite : menu des zones ---------------------------------------------
  let zonesKey = '';
  /**
   * Cartes des zones en mosaïque, par groupes de trois : une grande (deux rangées) et deux
   * petites, la grande changeant de côté d'un groupe à l'autre ; un groupe incomplet
   * remplit la largeur.
   */
  function zoneArea(i: number, n: number) {
    const g = Math.floor(i / 3);
    const r = i % 3;
    const row = g * 2 + 1;
    const count = Math.min(3, n - g * 3);
    if (count === 1) return `${row} / 1 / ${row + 1} / 3`;
    if (count === 2) return `${row} / ${r + 1} / ${row + 1} / ${r + 2}`;
    const tall = g % 2 === 0 ? 1 : 2;
    const other = 3 - tall;
    if (r === 0) return `${row} / ${tall} / ${row + 2} / ${tall + 1}`;
    return `${row + r - 1} / ${other} / ${row + r} / ${other + 1}`;
  }
  function buildZones() {
    const zs = o.motion?.zones() ?? [];
    const works = o.works();
    const key = JSON.stringify([zs, works.map((w) => w.thumbnail)]);
    if (key === zonesKey) return;
    zonesKey = key;
    el.zonesGrid.innerHTML = zs
      .map((z, i) => {
        // Image de la zone, sinon la vignette de sa première œuvre.
        const src = z.image || works[z.works[0]]?.thumbnail || '';
        const img = src ? `<img src="${esc(withBase(mini(src, 'carte')))}" alt="" loading="lazy" draggable="false">` : '';
        return `<button type="button" class="pv-zcard" data-zone="${esc(z.id)}" style="grid-area:${zoneArea(i, zs.length)}">${img}<span>${esc(z.name)}</span></button>`;
      })
      .join('');
    applyDesign();
  }
  function markZones() {
    // Zone en cours : dans le parcours, ou sur une œuvre ouverte depuis lui.
    const cur = o.motion?.active() || (tour.active && o.motion?.canResume()) ? o.motion?.zone() : null;
    el.zonesGrid.querySelectorAll<HTMLElement>('.pv-zcard').forEach((c) => c.classList.toggle('is-current', c.dataset.zone === cur));
  }
  function updateZonesFade() {
    const g = el.zonesGrid;
    el.zones.classList.toggle('is-more', g.scrollTop < g.scrollHeight - g.clientHeight - 2);
  }
  el.zonesGrid.addEventListener('scroll', updateZonesFade, { passive: true });
  function openZones(on: boolean) {
    if (on === zonesOpen) return;
    zonesOpen = on;
    if (on) {
      if (collectionOpen) openCollection(false);
      if (aboutOpen) openAbout(false);
      if (mapOpen) mapUi?.close();
      closeSheet();
      buildZones();
      markZones();
      el.zonesGrid.scrollTop = 0;
      requestAnimationFrame(updateZonesFade);
      gsap.fromTo(
        el.zonesGrid.querySelectorAll('.pv-zcard'),
        { autoAlpha: 0, y: 24 },
        { autoAlpha: 1, y: 0, duration: D(0.5), ease: 'power3.out', stagger: D(0.06), delay: D(0.08), overwrite: true },
      );
    }
    fade(el.zones, on);
    applyScreen();
  }
  /** Zone choisie : son parcours depuis le début (ou reprise si c'est celle qu'on a quittée). */
  function chooseZone(id: string) {
    openZones(false);
    const m = o.motion;
    if (!m) return;
    if (m.active() && m.zone() === id) return;
    if (tour.active && m.canResume() && m.zone() === id) return m.back();
    m.start(id);
  }
  el.zonesGrid.addEventListener('click', (e) => {
    const c = (e.target as HTMLElement).closest<HTMLElement>('[data-zone]');
    if (c) chooseZone(c.dataset.zone!);
  });

  // ---- Mini-carte ----------------------------------------------------------------
  let mapRot = 0;
  function layoutMinimap() {
    const m = o.minimap;
    if (!m) return void (el.minimap.style.display = 'none');
    // Image arrivée après une première mise en page sans elle : la mini-carte réapparaît.
    el.minimap.style.display = '';
    const ui = o.ui();
    mapRot = (((MOBILE.matches ? ui.minimap.rotationMobile : ui.minimap.rotationDesktop) % 360) + 360) % 360;
    const swap = mapRot === 90 || mapRot === 270;
    const w = swap ? m.canvas.height : m.canvas.width;
    const h = swap ? m.canvas.width : m.canvas.height;
    const c = el.minimapCanvas;
    c.width = w;
    c.height = h;
    const g = c.getContext('2d')!;
    g.save();
    g.translate(w / 2, h / 2);
    g.rotate((mapRot * Math.PI) / 180);
    // Image capturée : négatif au choix (l'ancien plan l'est déjà, à son rendu).
    if (m.canvas instanceof HTMLImageElement && o.design?.().minimap.invert) g.filter = 'grayscale(1) invert(1) brightness(0.7) contrast(2.2)';
    g.drawImage(m.canvas, -m.canvas.width / 2, -m.canvas.height / 2);
    g.filter = 'none';
    g.restore();
    planAspect = w / h;
    fitMinimap();
    // Titre, bouton d'agrandissement, points des œuvres : onglet Interface › Mini-carte.
    const md = o.design?.().minimap;
    const title = md?.title ?? 'Plans';
    const head = el.minimap.querySelector<HTMLElement>('.pv-minimap__head')!;
    head.querySelector('span')!.textContent = title;
    const expand = head.querySelector<HTMLElement>('.pv-minimap__expand')!;
    expand.style.display = md?.expand === false ? 'none' : '';
    head.style.display = !title && md?.expand === false ? 'none' : '';
    // Sans titre : pas de bandeau (le bouton d'agrandissement passe sur le plan), boîte plus basse.
    el.minimap.classList.toggle('is-notitle', !title);
    el.minimap.classList.toggle('has-coords', md?.coords !== false && !!o.geoAt);
    mmCoords.style.color = md?.coordsColor ?? '';
    mmNorth.style.display = md?.north === false ? 'none' : '';
    el.minimapDots.style.display = md?.works === false ? 'none' : '';
    el.minimapDots.innerHTML = o
      .works()
      .map((wk, i) => {
        const [u, v] = mapUv(wk.focus[0], wk.focus[1], wk.focus[2]);
        return `<button type="button" class="pv-minimap__dot" data-work="${i}" style="left:${u * 100}%;top:${v * 100}%" aria-label="${esc(wk.title)}"></button>`;
      })
      .join('');
    markMinimap();
  }
  let planAspect = 1;
  /**
   * Plan inscrit dans la zone sous « Plans », proportions conservées (les points suivent).
   * Zoom < 1 : le plan est agrandi et seule la partie autour de la caméra se voit.
   */
  let planW = 0;
  let planH = 0;
  function fitMinimap() {
    const aw = el.minimapArea.clientWidth;
    const ah = el.minimapArea.clientHeight;
    if (!aw || !ah) return;
    const zoom = Math.min(Math.max(o.design?.().minimap.zoom ?? 1, 0.05), 1);
    planW = Math.min(aw, ah * planAspect) / zoom;
    planH = planW / planAspect;
    el.minimapPlan.style.width = `${planW}px`;
    el.minimapPlan.style.height = `${planH}px`;
    // Zoom ou carte tournante : plan placé à la main (centré sur la caméra) ; sinon centré par la grille.
    const manual = zoom < 1 || mmRotates();
    el.minimapPlan.style.position = manual ? 'absolute' : '';
    if (!manual) {
      el.minimapPlan.style.left = el.minimapPlan.style.top = '';
      el.minimapPlan.style.transform = el.minimapPlan.style.transformOrigin = '';
    }
  }
  const minimapObserver = new ResizeObserver(fitMinimap);
  minimapObserver.observe(el.minimapArea);
  /** Position monde → coordonnées (0–1) dans la mini-carte tournée. */
  function mapUv(x: number, y: number, z: number): [number, number] {
    const [u, v] = o.minimap!.uv(x, y, z);
    if (mapRot === 90) return [1 - v, u];
    if (mapRot === 180) return [1 - u, 1 - v];
    if (mapRot === 270) return [v, 1 - u];
    return [u, v];
  }
  /** Mini-carte affichée (visite ou parcours, selon le design). */
  let minimapShown = false;
  const fwd = new Vector3();
  /** Point de suivi : position de la caméra sur le plan, et sa direction. */
  function updateMinimapMe() {
    if (!minimapShown || !o.minimap) return;
    const c = o.camera;
    // Au sol : la caméra est à hauteur d'yeux ; en l'air, sa position projetée sur l'image.
    const [u, v] = mapUv(c.position.x, c.position.y, c.position.z);
    c.getWorldDirection(fwd);
    fwd.y = 0;
    // Vue de dessus (regard vertical) : la direction est le haut de l'image.
    if (fwd.lengthSq() < 1e-6) fwd.set(0, 1, 0).applyQuaternion(c.quaternion).setY(0);
    fwd.normalize();
    const [u2, v2] = mapUv(c.position.x + fwd.x, c.position.y, c.position.z + fwd.z);
    const a = Math.atan2(v2 - v, (u2 - u) * planAspect);
    // Carte tournante (style GPS) : la caméra au centre, sa direction toujours vers le haut ;
    // c'est le plan qui tourne autour d'elle (le repère reste fixe, pointe en haut).
    mmTurn = 0;
    // Réglage changé en direct : le plan reprend sa place (grille ou placement à la main).
    const rotating = mmRotates();
    if (rotating !== (el.minimapPlan.style.position === 'absolute' && !!el.minimapPlan.style.transform) && (rotating || el.minimapPlan.style.transform)) {
      el.minimapPlan.style.transform = rotating ? 'rotate(0rad)' : '';
      fitMinimap();
    }
    if (rotating && planW) {
      mmTurn = -Math.PI / 2 - a;
      const cu = Math.min(Math.max(u, 0), 1) * planW;
      const cv = Math.min(Math.max(v, 0), 1) * planH;
      el.minimapPlan.style.left = `${el.minimapArea.clientWidth / 2 - cu}px`;
      el.minimapPlan.style.top = `${el.minimapArea.clientHeight / 2 - cv}px`;
      el.minimapPlan.style.transformOrigin = `${cu}px ${cv}px`;
      el.minimapPlan.style.transform = `rotate(${mmTurn}rad)`;
    } else if ((o.design?.().minimap.zoom ?? 1) < 1 && planW) {
      // Zoom : le plan glisse pour garder la caméra au centre (sans montrer au-delà de l'image).
      const aw = el.minimapArea.clientWidth;
      const ah = el.minimapArea.clientHeight;
      // Coin du plan : la caméra au centre de la zone, sans laisser de vide au bord.
      const fit = (c: number, size: number, box: number) => (size <= box ? (box - size) / 2 : Math.min(0, Math.max(box - size, box / 2 - c * size)));
      el.minimapPlan.style.left = `${fit(Math.min(Math.max(u, 0), 1), planW, aw)}px`;
      el.minimapPlan.style.top = `${fit(Math.min(Math.max(v, 0), 1), planH, ah)}px`;
    }
    const inside = u >= -0.05 && u <= 1.05 && v >= -0.05 && v <= 1.05;
    el.minimapMe.style.visibility = inside ? '' : 'hidden';
    el.minimapMe.style.left = `${Math.min(Math.max(u, 0), 1) * 100}%`;
    el.minimapMe.style.top = `${Math.min(Math.max(v, 0), 1) * 100}%`;
    el.minimapMe.style.setProperty('--a', `${a + Math.PI / 2}rad`);
    placeNorth(u, v);
    updateCoords();
  }
  function markMinimap() {
    el.minimapDots.querySelectorAll<HTMLElement>('[data-work]').forEach((d) => d.classList.toggle('is-current', Number(d.dataset.work) === workIndex));
  }
  el.minimapDots.addEventListener('click', (e) => {
    const d = (e.target as HTMLElement).closest<HTMLElement>('[data-work]');
    if (!d) return;
    // Point d'œuvre : l'œuvre, pas la carte (toute la boîte ouvre la carte).
    e.stopPropagation();
    goToWork(Number(d.dataset.work));
  });
  // Coordonnées : un clic copie la position complète (la carte ne s'ouvre pas).
  let fullCoords = '';
  let coordsAt = 0;
  let copiedUntil = 0;
  mmCoords.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!fullCoords) return;
    navigator.clipboard?.writeText(fullCoords).then(
      () => {
        copiedUntil = performance.now() + 1200;
        mmCoords.textContent = 'Copié';
      },
      () => {},
    );
  });
  /** Rond « N » au bord de la mini-carte, dans la direction du nord. */
  /** Mini-carte tournante (style GPS) : réglage « Carte qui tourne avec la caméra » (absent : oui). */
  const mmRotates = () => o.design?.().minimap.rotate !== false;
  /** Rotation actuelle du plan (rad), pour placer le nord sur le bord. */
  let mmTurn = 0;
  function placeNorth(u: number, v: number) {
    const n = o.northDir?.();
    if (!n || o.design?.().minimap.north === false || !planW) {
      mmNorth.style.visibility = 'hidden';
      return;
    }
    const [u2, v2] = mapUv(o.camera.position.x + n.x * 10, o.camera.position.y, o.camera.position.z + n.z * 10);
    const dx = (u2 - u) * planW;
    const dy = (v2 - v) * planH;
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) return;
    const aw = el.minimapArea.clientWidth;
    const ah = el.minimapArea.clientHeight;
    const m = 8;
    const ang = Math.atan2(dy, dx) + mmTurn;
    const cx = Math.cos(ang);
    const cy = Math.sin(ang);
    const t = Math.min((aw / 2 - m) / Math.max(Math.abs(cx), 1e-6), (ah / 2 - m) / Math.max(Math.abs(cy), 1e-6));
    mmNorth.style.visibility = 'visible';
    mmNorth.style.left = `${aw / 2 + cx * t}px`;
    mmNorth.style.top = `${ah / 2 + cy * t}px`;
  }
  /** Coordonnées GPS de la caméra : courtes à l'écran (4 décimales), complètes à la copie. */
  function updateCoords() {
    if (!el.minimap.classList.contains('has-coords')) return;
    const now = performance.now();
    if (now - coordsAt < 200 || now < copiedUntil) return;
    coordsAt = now;
    const g = o.geoAt?.(o.camera.position);
    if (!g) {
      mmCoords.textContent = '';
      fullCoords = '';
      return;
    }
    const ns = g.lat >= 0 ? 'N' : 'S';
    const ew = g.lon >= 0 ? 'E' : 'O';
    mmCoords.textContent = `${Math.abs(g.lat).toFixed(4)}${ns} ${Math.abs(g.lon).toFixed(4)}${ew}`;
    fullCoords = `${g.lat.toFixed(7)}, ${g.lon.toFixed(7)}`;
  }
  MOBILE.addEventListener('change', onMobileChange);

  // ---- Image en grand (images de la fiche) ---------------------------------------------
  /**
   * L'image s'affiche en grand sur le fond sombre des fenêtres, la croix dessous. Si elle
   * est plus grande que l'écran, un clic zoome à l'endroit cliqué (jusqu'à sa taille réelle,
   * au plus ×3) ; zoomée, on la déplace en glissant, un clic revient à la vue entière.
   */
  let lightOpen = false;
  const lz = { k: 1, max: 1, x: 0, y: 0 };
  let lightDrag: { id: number; x0: number; y0: number; sx: number; sy: number; moved: boolean } | null = null;
  function lightLimits() {
    const r = el.lightStage.getBoundingClientRect();
    const w = el.lightImg.offsetWidth * lz.k;
    const h = el.lightImg.offsetHeight * lz.k;
    return { mx: Math.max(0, (w - r.width) / 2), my: Math.max(0, (h - r.height) / 2) };
  }
  function lightApply(animate: boolean) {
    const { mx, my } = lightLimits();
    lz.x = Math.min(Math.max(lz.x, -mx), mx);
    lz.y = Math.min(Math.max(lz.y, -my), my);
    gsap.to(el.lightImg, { x: lz.x, y: lz.y, scale: lz.k, duration: animate ? D(0.35) : 0, ease: 'power2.out', overwrite: true });
    el.lightbox.classList.toggle('is-zoomed', lz.k > 1);
    el.lightbox.classList.toggle('can-zoom', lz.max > 1.15);
  }
  /** Zoom possible : taille réelle de l'image / taille affichée (au plus ×3). */
  function lightMeasure() {
    const shown = el.lightImg.offsetWidth;
    lz.max = shown && el.lightImg.naturalWidth ? Math.min(3, el.lightImg.naturalWidth / shown) : 1;
    if (lz.k > lz.max) lz.k = Math.max(1, lz.max);
    lightApply(false);
  }
  function openLightbox(src: string, alt: string) {
    lightOpen = true;
    lz.k = 1;
    lz.x = lz.y = 0;
    gsap.set(el.lightImg, { x: 0, y: 0, scale: 1 });
    el.lightImg.alt = alt;
    el.lightImg.onload = lightMeasure;
    el.lightImg.src = src;
    if (el.lightImg.complete) requestAnimationFrame(lightMeasure);
    // Toujours au-dessus (fiche, fenêtres, barres).
    if (root.lastElementChild !== el.lightbox) root.appendChild(el.lightbox);
    root.classList.add('is-lightbox');
    fade(el.lightbox, true);
    // Fondu sur le cadre (le zoom anime l'image elle-même).
    gsap.fromTo(el.lightStage, { autoAlpha: 0, scale: 0.97 }, { autoAlpha: 1, scale: 1, duration: D(0.4), delay: D(0.05), ease: 'power2.out' });
  }
  function closeLightbox() {
    if (!lightOpen) return;
    lightOpen = false;
    lightDrag = null;
    root.classList.remove('is-lightbox');
    fade(el.lightbox, false);
  }
  const lightObserver = new ResizeObserver(() => lightOpen && lightMeasure());
  lightObserver.observe(el.lightStage);
  // Images de la fiche : l'image ou son bouton « agrandir ».
  el.infoScroll.addEventListener('click', (e) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>('[data-zoom]');
    const img = t?.closest('figure')?.querySelector('img');
    if (img) openLightbox(original(img.currentSrc || img.src), img.alt);
  });
  /** Appui commencé sur l'image (le « click » qui suit arrive sur la scène, qui capture le pointeur). */
  let pressOnImg = false;
  el.lightStage.addEventListener('pointerdown', (e) => {
    pressOnImg = e.target === el.lightImg;
    if (!pressOnImg) return;
    e.preventDefault();
    lightDrag = { id: e.pointerId, x0: e.clientX, y0: e.clientY, sx: lz.x, sy: lz.y, moved: false };
    capture(el.lightStage, e.pointerId);
  });
  el.lightStage.addEventListener('pointermove', (e) => {
    if (!lightDrag || e.pointerId !== lightDrag.id) return;
    const dx = e.clientX - lightDrag.x0;
    const dy = e.clientY - lightDrag.y0;
    if (!lightDrag.moved && Math.hypot(dx, dy) > 5) lightDrag.moved = true;
    if (!lightDrag.moved || lz.k <= 1) return;
    lz.x = lightDrag.sx + dx;
    lz.y = lightDrag.sy + dy;
    lightApply(false);
    el.lightbox.classList.add('is-panning');
  });
  const lightUp = (e: PointerEvent) => {
    if (!lightDrag || e.pointerId !== lightDrag.id) return;
    const { moved } = lightDrag;
    lightDrag = null;
    el.lightbox.classList.remove('is-panning');
    if (moved) return;
    // Clic : zoom à l'endroit cliqué, ou retour à la vue entière.
    if (lz.k > 1) {
      lz.k = 1;
      lz.x = lz.y = 0;
    } else if (lz.max > 1.15) {
      const r = el.lightImg.getBoundingClientRect();
      const px = e.clientX - (r.left + r.width / 2);
      const py = e.clientY - (r.top + r.height / 2);
      lz.k = lz.max;
      lz.x = -px * (lz.k - 1);
      lz.y = -py * (lz.k - 1);
    }
    lightApply(true);
  };
  el.lightStage.addEventListener('pointerup', lightUp);
  el.lightStage.addEventListener('pointercancel', lightUp);
  // Clic sur le fond (hors image) : fermeture.
  el.lightStage.addEventListener('click', (e) => {
    const onImg = pressOnImg;
    pressOnImg = false;
    if (!onImg && e.target === el.lightStage) closeLightbox();
  });

  // ---- Partage, à propos, toast -----------------------------------------------------
  let toastTween: gsap.core.Timeline | null = null;
  function toast(msg: string) {
    el.toast.textContent = msg;
    toastTween?.kill();
    toastTween = gsap
      .timeline()
      .fromTo(el.toast, { autoAlpha: 0, y: 10 }, { autoAlpha: 1, y: 0, duration: D(0.3) })
      .to(el.toast, { autoAlpha: 0, duration: D(0.4), delay: 1.8 });
  }
  /** Feuille de partage du système si disponible (mobile, Safari…), sinon copie du lien. */
  async function shareWork(w: TourWork | undefined) {
    if (!w) return;
    const url = `${location.origin}${location.pathname}${location.search}#${w.slug}`;
    if (navigator.share) {
      try {
        await navigator.share({ title: w.title, text: w.author ? `${w.title} — ${w.author}` : w.title, url });
        return;
      } catch (err) {
        if ((err as DOMException)?.name === 'AbortError') return;
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      toast('Lien copié');
    } catch {
      toast(url);
    }
  }
  function openAbout(on: boolean) {
    aboutOpen = on;
    if (on) {
      el.aboutText.innerHTML = cleanHtml(o.ui().aboutHtml);
      gsap.fromTo(el.aboutText.children, { autoAlpha: 0, y: 12 }, { autoAlpha: 1, y: 0, duration: D(0.5), stagger: D(0.06), delay: D(0.1) });
    }
    fade(el.about, on);
    applyScreen();
  }

  // ---- Barres de boutons (composées dans le back-office, par écran) --------------------
  let barsKey = '';
  // AIDE DE LA VUE AU SOL : à l'arrivée au sol, deux gestes expliqués (toucher le sol pour y
  // aller, glisser pour regarder) ; s'efface au premier geste dans la vue ou après 7 s.
  // Bulle non cliquable : les gestes passent au travers.
  const COARSE = window.matchMedia('(pointer: coarse)');
  let walkHintTween: gsap.core.Tween | null = null;
  let walkHintTimer = 0;
  function walkHint(on: boolean) {
    window.clearTimeout(walkHintTimer);
    walkHintTween?.kill();
    if (on) {
      const touch = COARSE.matches;
      el.walkHint.querySelector('.pv-walkhint__tap')!.textContent = touch ? 'Touchez le sol pour y aller' : 'Cliquez sur le sol pour y aller';
      el.walkHint.querySelector('.pv-walkhint__look')!.textContent = 'Glissez pour regarder autour de vous';
      walkHintTween = gsap.fromTo(el.walkHint, { autoAlpha: 0, y: -12 }, { autoAlpha: 1, y: 0, duration: D(0.45), ease: 'power2.out' });
      walkHintTimer = window.setTimeout(() => walkHint(false), 7000);
    } else if (el.walkHint.style.visibility !== 'hidden') {
      walkHintTween = gsap.to(el.walkHint, { autoAlpha: 0, y: -8, duration: D(0.35), ease: 'power2.in' });
    }
  }
  // Premier geste dans la vue : l'aide a servi (petit délai, le temps de la voir réagir).
  o.container.addEventListener(
    'pointerdown',
    (e) => {
      if (walkShown === 2 && !(e.target as Element).closest?.('button, a, .pv-overlay')) window.setTimeout(() => walkHint(false), 600);
    },
    { capture: true, passive: true },
  );

  // ---- Bonhomme à déposer (vue extérieure) -------------------------------------------
  // On l'attrape dans le bouton « Au sol » et on le lâche sur une zone de marche (en bleu) :
  // la caméra descend à cet endroit. Un simple clic sur le bouton montre les zones et une
  // bulle « Posez le bonhomme sur le sol » ; toucher une zone y descend aussi.
  const peg = document.createElement('div');
  peg.className = 'pv-peg';
  peg.setAttribute('aria-hidden', 'true');
  peg.innerHTML = ICONS.walkGrab;
  const pegBubble = document.createElement('div');
  pegBubble.className = 'pv-pegbubble';
  pegBubble.setAttribute('role', 'status');
  pegBubble.innerHTML = '<b>Posez le bonhomme sur le sol</b><small></small>';
  root.append(peg, pegBubble);
  gsap.set([peg, pegBubble], { autoAlpha: 0 });
  let pegHelp = false;
  let pegNoClick = false;
  let pegDrag: { id: number; x0: number; y0: number; btn: HTMLElement; on: boolean } | null = null;
  const onCanvas = (e: Event) => (e.target as Element | null)?.tagName === 'CANVAS';
  /**
   * Le bonhomme peut être posé : vue extérieure (pas déjà au sol), ou carte (même au sol :
   * il change d'endroit), avec des zones de marche.
   */
  const canDrop = () =>
    !!o.walk?.drop &&
    o.walk.available() &&
    !collectionOpen &&
    !aboutOpen &&
    !zonesOpen &&
    (mapOpen || (!o.walk.active() && status.state === 'idle' && !o.motion?.active()));
  const walkBtn = () => [...(mapOpen && xbars.map ? xbars.map : root).querySelectorAll<HTMLElement>(mapOpen ? '[data-act="walk"]' : '.pv-start [data-act="walk"]')].find((b) => b.offsetParent) ?? null;
  /** Dépose au point visé (carte : elle se ferme d'abord, la descente apparaît derrière). */
  function dropAt(x: number, y: number) {
    if (!o.walk?.drop?.hover(x, y)) return false;
    if (mapOpen) mapUi?.close();
    return o.walk.drop.at(x, y);
  }
  /** Sur la carte : la surface où l'on vise (le canevas est dessous). */
  const onMap = (e: Event) => mapOpen && !!(e.target as Element | null)?.closest?.('.pv-map__surface');
  function pegHelpOn(on: boolean) {
    pegHelp = on;
    o.walk?.drop?.show(on || !!pegDrag?.on);
    root.classList.toggle('is-peghelp', on);
    if (on) {
      const wb = o.design?.().elements.walk;
      pegBubble.querySelector('b')!.textContent = wb?.bubbleTitle || 'Posez le bonhomme sur le sol';
      pegBubble.classList.toggle('is-plain', wb?.bubbleBorder === false);
      pegBubble.querySelector('small')!.textContent = wb?.bubbleHint || (COARSE.matches ? 'Glissez-le sur une zone bleue, ou touchez la zone' : 'Glissez-le sur une zone bleue, ou cliquez la zone');
      placePegBubble();
    }
    gsap.to(pegBubble, { autoAlpha: on ? 1 : 0, y: on ? 0 : 6, duration: D(on ? 0.3 : 0.2), ease: on ? 'back.out(2)' : 'power2.in' });
  }
  /** Bulle au-dessus du bouton, sa pointe vers le bonhomme. */
  function placePegBubble() {
    const b = walkBtn();
    if (!b) return;
    const r = b.getBoundingClientRect();
    const rr = root.getBoundingClientRect();
    const f = viewScale(rr);
    const w = pegBubble.offsetWidth;
    const cx = (r.left + r.width / 2 - rr.left) * f;
    const x = Math.min(Math.max(cx - w / 2, 10), root.clientWidth - w - 10);
    pegBubble.style.left = `${x}px`;
    pegBubble.style.top = `${(r.top - rr.top) * f - pegBubble.offsetHeight - 14}px`;
    pegBubble.style.setProperty('--tip', `${cx - x}px`);
  }
  function movePeg(x: number, y: number) {
    const rr = root.getBoundingClientRect();
    const f = viewScale(rr);
    peg.style.left = `${(x - rr.left) * f}px`;
    peg.style.top = `${(y - rr.top) * f}px`;
    peg.classList.toggle('is-ok', !!o.walk?.drop?.hover(x, y));
  }
  root.addEventListener('pointerdown', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-act="walk"]');
    if (!b || pegDrag || !canDrop() || (e.pointerType === 'mouse' && e.button !== 0)) return;
    pegDrag = { id: e.pointerId, x0: e.clientX, y0: e.clientY, btn: b, on: false };
  });
  window.addEventListener('pointermove', (e) => {
    if (pegDrag && e.pointerId === pegDrag.id) {
      if (!pegDrag.on && Math.hypot(e.clientX - pegDrag.x0, e.clientY - pegDrag.y0) > 6) {
        // Attrapé : le bonhomme quitte le bouton et suit le pointeur, les zones s'affichent.
        pegDrag.on = true;
        // Icône du bonhomme attrapé : celle choisie dans le bouton « Au sol », sinon d'origine.
        const g = o.design?.().elements.walk?.grabIcon;
        const want = (g && cleanSvg(g)) || ICONS.walkGrab;
        if (peg.innerHTML !== want) peg.innerHTML = want;
        pegDrag.btn.classList.add('is-grabbed');
        root.classList.add('is-pegging');
        if (pegHelp) gsap.to(pegBubble, { autoAlpha: 0, duration: D(0.15) });
        o.walk?.drop?.show(true);
        gsap.killTweensOf(peg);
        gsap.fromTo(peg, { autoAlpha: 0, scale: 0.6 }, { autoAlpha: 1, scale: 1, duration: D(0.18), ease: 'back.out(2)' });
      }
      if (pegDrag.on) {
        e.preventDefault();
        movePeg(e.clientX, e.clientY);
      }
    } else if (pegHelp && (onCanvas(e) || onMap(e))) o.walk?.drop?.hover(e.clientX, e.clientY);
  });
  const pegUp = (e: PointerEvent) => {
    if (!pegDrag || e.pointerId !== pegDrag.id) return;
    const d = pegDrag;
    pegDrag = null;
    if (!d.on) return;
    pegNoClick = true;
    window.setTimeout(() => (pegNoClick = false), 400);
    d.btn.classList.remove('is-grabbed');
    root.classList.remove('is-pegging');
    gsap.to(peg, { autoAlpha: 0, scale: 0.6, duration: D(0.2) });
    // Lâché sur une zone : descente ; ailleurs, l'aide reste (ou apparaît) pour recommencer.
    if (e.type === 'pointerup' && dropAt(e.clientX, e.clientY)) return pegHelpOn(false);
    pegHelpOn(true);
  };
  window.addEventListener('pointerup', pegUp);
  window.addEventListener('pointercancel', pegUp);
  // Aide affichée : toucher une zone y descend ; toucher ailleurs (sans glisser) ferme l'aide.
  let pegTap: { id: number; x: number; y: number } | null = null;
  o.container.addEventListener('pointerdown', (e) => {
    if (pegHelp && (onCanvas(e) || onMap(e))) pegTap = { id: e.pointerId, x: e.clientX, y: e.clientY };
  });
  o.container.addEventListener('pointerup', (e) => {
    const t = pegTap;
    pegTap = null;
    if (!pegHelp || !t || t.id !== e.pointerId || Math.hypot(e.clientX - t.x, e.clientY - t.y) > 8) return;
    dropAt(e.clientX, e.clientY);
    pegHelpOn(false);
  });

  /** État du déplacement au sol (bouton « Au sol » / « Vue aérienne »). */
  const walkState = () => (o.walk?.available() ? (o.walk.active() ? 2 : 1) : 0);
  let walkShown = walkState();
  /**
   * Boutons des barres : action → élément du design, texte, icône d'origine, forme par
   * défaut (dans les barres du bas, et dans la rangée de la visite guidée). La forme
   * peut être changée par élément, pour l'écran large et pour le mobile (design).
   */
  type Shape = ButtonShape;
  interface ButtonSpec {
    act: string;
    el: string;
    label: string;
    icon: string;
    /** Forme d'origine : la même partout, ou [écran large, mobile]. */
    shape: Shape | [Shape, Shape];
    cls?: string;
    /** Bouton clair (pause de la visite, retour au parcours). */
    light?: boolean;
    attrs?: string;
  }
  function spec(a: BarItem, screen: BarScreen): ButtonSpec | null {
    if (a.startsWith('btn:')) {
      const b = o.design?.().buttons.find((x) => x.id === a.slice(4));
      if (!b) return null;
      return { act: 'custom', el: buttonElementId(b.id), label: b.label, icon: b.shape === 'round' ? ICONS.link : ICONS.arrowRight, shape: b.shape, attrs: `data-btn="${esc(b.id)}"` };
    }
    const docked = screen === 'tour' || screen === 'motion';
    switch (a) {
      case 'tour':
        return screen === 'tour' ? null : { act: 'start', el: 'go', label: 'Visite guidée', icon: ICONS.arrowRight, shape: 'text' };
      case 'motion':
        return screen === 'motion' ? null : { act: 'motion', el: screen === 'tour' ? 'motiongo2' : 'motiongo', label: 'Parcours animé', icon: ICONS.play, shape: screen === 'tour' ? 'pill' : 'text' };
      case 'back':
        return screen === 'tour' ? { act: 'back-motion', el: 'back', label: 'Retour à la visite', icon: ICONS.arrowLeft, shape: 'pill', light: true } : null;
      case 'map':
        return { act: 'map', el: 'map', label: 'Carte', icon: ICONS.map, shape: 'round' };
      case 'mapback':
        // Carte : ferme la carte et lance la visite, ou y revient.
        return screen === 'map' ? { act: 'map-back', el: 'mapback', label: tour.active ? 'Retour à la visite' : 'Lancer la visite', icon: ICONS.play, shape: 'pill' } : null;
      case 'collection':
        // Parcours et visite : icône seule sur écran large, pilule sur mobile.
        return { act: 'collection', el: 'collection', label: 'Collection', icon: ICONS.grid, shape: docked ? ['round', 'pill'] : 'round', cls: 'pv-coll' };
      case 'about':
        return { act: 'about', el: 'aboutgo', label: 'À propos', icon: ICONS.arrowRight, shape: 'text' };
      case 'exit':
        if (screen === 'exterior') return null;
        return { act: screen === 'tour' ? 'stop' : screen === 'motion' ? 'motion-stop' : 'exit-any', el: 'home', label: 'Revenir à la vue extérieure', icon: ICONS.monument, shape: 'round', cls: 'pv-home' };
      case 'pause':
        return screen === 'motion' ? { act: 'motion-pause', el: 'mpause', label: 'Pause', icon: ICONS.pause, shape: 'round' } : null;
      case 'tourpause':
        return screen === 'tour' ? { act: 'pause', el: 'pause', label: 'Pause', icon: ICONS.pause, shape: 'round', cls: 'pv-pause', light: true } : null;
      case 'share':
        return screen === 'tour' ? { act: 'share', el: 'share', label: 'Partager', icon: ICONS.share, shape: ['pill', 'round'], cls: 'pv-share' } : null;
      case 'walk':
        if (!o.walk?.available() || screen === 'tour' || screen === 'motion') return null;
        // Carte : toujours « Au sol » (poser le bonhomme, ailleurs s'il y est déjà).
        return o.walk.active() && screen !== 'map'
          ? { act: 'walk', el: 'walkback', label: 'Vue aérienne', icon: ICONS.monument, shape: screen === 'exterior' || screen === 'walk' ? 'text' : 'pill' }
          : { act: 'walk', el: 'walk', label: 'Au sol', icon: ICONS.walk, shape: screen === 'exterior' || screen === 'walk' ? 'text' : 'pill' };
      case 'orbit':
        // Visite : tourner autour de l'œuvre ; parcours : regarder autour (regard libre).
        if (screen === 'tour') return { act: 'orbit', el: 'orbit', label: 'Observer', icon: ICONS.cube, shape: 'pill', cls: 'pv-orbit' };
        return screen === 'motion' ? { act: 'motion-observe', el: 'orbit', label: 'Observer', icon: ICONS.cube, shape: 'pill', cls: 'pv-orbit' } : null;
    }
    return null;
  }
  /** Forme d'un bouton sur l'appareil courant : choisie dans le design, sinon d'origine. */
  function shapeOf(s: ButtonSpec, screen?: BarScreen) {
    const dev = MOBILE.matches ? 'mobile' : 'desktop';
    const e = o.design?.().elements[s.el];
    // Bouton carte : forme propre à l'écran (mini-carte comprise), sinon celle de tous les écrans.
    const chosen = (screen && e?.shapeBy?.[screen]?.[dev]) || e?.shape?.[dev];
    const base = Array.isArray(s.shape) ? s.shape[dev === 'mobile' ? 1 : 0] : s.shape;
    return { shape: chosen ?? base, chosen: !!chosen };
  }
  /**
   * Remplit un groupe de boutons ; chacun porte son identifiant de barre (data-item) pour
   * le glisser-déposer du back-office (mode Disposition).
   */
  function fillItems(el: HTMLElement, items: BarItem[], screen: BarScreen) {
    el.innerHTML = '';
    for (const a of items) appendItem(el, a, screen);
  }
  function appendItem(el: HTMLElement, a: BarItem, screen: BarScreen) {
    // Frise : sa place (elle y est logée par applyScreen) ; seulement là où il y en a une.
    if (a === TIMELINE_ITEM) {
      if (DOCK_SCREENS.includes(screen)) el.insertAdjacentHTML('beforeend', '<div class="pv-tlslot" data-item="tl"></div>');
      return;
    }
    // Pièce (titre, fiche…) : l'élément lui-même vient se ranger ici (sur son écran seulement).
    const pc = pieceOf(a);
    if (pc) {
      const node = pieceNode(pc);
      if (node && PIECES.find((x) => x.id === pc)!.screens.includes(screen)) {
        node.dataset.item = a;
        node.dataset.piece = pc;
        el.appendChild(node);
      }
      return;
    }
    const before = el.children.length;
    el.insertAdjacentHTML('beforeend', makeButton(a, screen));
    for (let i = before; i < el.children.length; i++) (el.children[i] as HTMLElement).dataset.item = a;
  }
  /**
   * DISPOSITION EN CONTENEURS : un conteneur range ses enfants en ligne ou empilés ; en ligne,
   * chaque enfant a sa largeur (auto, %, parts, px). Repères du back-office : data-node est le
   * chemin du conteneur dans l'arbre de sa zone (« 0.1.2 »).
   */
  const JUSTIFY = { start: 'flex-start', center: 'center', end: 'flex-end', between: 'space-between' } as const;
  const ALIGN_ITEMS = { start: 'flex-start', center: 'center', end: 'flex-end', stretch: 'stretch' } as const;
  function flexOf(size?: LSize) {
    const m = /^(\d+(?:\.\d+)?)(%|fr|px)$/.exec(size ?? '');
    if (!m) return '0 0 auto';
    return m[2] === 'fr' ? `${m[1]} 1 0%` : `0 1 ${m[1]}${m[2]}`;
  }
  /** Élément masqué (gardé dans la disposition) : une pièce part dans la réserve, cachée. */
  function hideItem(a: BarItem, screen: BarScreen) {
    const pc = pieceOf(a);
    const node = pc ? pieceNode(pc) : null;
    if (!node || !PIECES.find((x) => x.id === pc)!.screens.includes(screen)) return;
    delete node.dataset.item;
    delete node.dataset.piece;
    el.pieces.appendChild(node);
  }
  function renderNode(n: LNode, screen: BarScreen, zone: 'top' | 'bottom', path: string, parentDir?: 'row' | 'column', hide: BarItem[] = []): HTMLElement {
    const d = document.createElement('div');
    d.className = `pv-node pv-node--${n.dir === 'column' ? 'column' : 'row'}`;
    d.dataset.node = path;
    d.dataset.zone = zone;
    // Repère du back-office (mode Disposition) : « H1.2 », « B3 »…
    d.dataset.label = nodeLabel(zone, path.split('.').slice(1).map(Number)) + (n.name ? ` · ${n.name}` : '');
    d.style.justifyContent = JUSTIFY[n.justify ?? 'start'];
    if (n.align) d.style.alignItems = ALIGN_ITEMS[n.align];
    if (n.gap != null) d.style.gap = `${n.gap}px`;
    if (parentDir === 'row') d.style.flex = flexOf(n.size);
    if (n.over) d.classList.add('pv-node--over');
    n.items.forEach((x, i) => {
      if (!isNode(x)) return hide.includes(x) ? hideItem(x, screen) : appendItem(d, x, screen);
      // Conteneur masqué : rien d'affiché, ses pièces dans la réserve.
      if (x.off) return layoutItems(x).forEach((a) => hideItem(a, screen));
      const c = d.appendChild(renderNode(x, screen, zone, `${path}.${i}`, n.dir, hide));
      // Par-dessus : contre la fin du parent s'il vient après tous les autres, sinon contre le début.
      if (x.over) c.classList.add(n.items.slice(i + 1).every((y) => isNode(y) && y.over) ? 'is-over-end' : 'is-over-start', n.dir === 'column' ? 'is-over-v' : 'is-over-h');
    });
    // Visite : la ligne de « Découvrir » / « Partager » garde son style (écart sous l'auteur).
    const kids = [...d.children] as HTMLElement[];
    if (screen === 'tour' && n.dir === 'row' && kids.some((k) => k.dataset.piece === 'more' || k.dataset.piece === 'share') && !kids.some((k) => k.classList.contains('pv-node') || PIECES.find((p) => p.id === k.dataset.piece)?.block)) d.classList.add('pv-head__actions');
    return d;
  }
  /** Zone (haut, bas ou dock) rangée selon un arbre : ses anciens groupes cachés, l'arbre à la place. */
  function renderTree(host: HTMLElement, n: LNode, screen: BarScreen, zone: 'top' | 'bottom') {
    host.querySelector(':scope > .pv-node')?.remove();
    host.classList.add(host.classList.contains('pv-dock') ? 'pv-dock--tree' : 'pv-zone--tree');
    host.appendChild(renderNode(n, screen, zone, '0', undefined, n.hide ?? []));
  }
  /** Contrôle (développement) : l'ancien rendu (compartiments), pour comparer avec l'arbre. */
  const oldBars = () => import.meta.env.DEV && (window as { __pvOldBars?: boolean }).__pvOldBars === true;
  if (import.meta.env.DEV) (window as { __pvRebuild?: () => void }).__pvRebuild = () => {
    barsKey = '';
    applyDesign();
    applyScreen();
  };
  function clearTree(host: HTMLElement | null) {
    if (!host) return;
    host.querySelector(':scope > .pv-node')?.remove();
    host.classList.remove('pv-dock--tree', 'pv-zone--tree');
  }
  function makeButton(a: BarItem, screen: BarScreen, extra = '', free = false): string {
    const s = spec(a, screen);
    if (!s) return '';
    // Visite : « Retour à la visite » (œuvre ouverte depuis le parcours) ou, à sa place,
    // « Visite guidée » (œuvre ouverte depuis la vue extérieure). L'un des deux est masqué.
    if (a === 'back' && screen === 'tour') {
      const alt: ButtonSpec = { act: 'motion', el: 'motiongo', label: 'Visite guidée', icon: ICONS.zones, shape: 'pill', attrs: 'data-alt="back"' };
      return makeFromSpec(s, extra, free) + makeFromSpec(alt, extra, free);
    }
    return makeFromSpec(s, extra, free, screen);
  }
  function makeFromSpec(s: ButtonSpec, extra = '', free = false, screen?: BarScreen): string {
    const got = shapeOf(s, screen);
    const chosen = got.chosen;
    let shape = got.shape;
    // Bouton carte en forme « Mini-carte » : la mini-carte vient se loger ici (sans image : un rond).
    if (shape === 'minimap') {
      if (o.minimap) return '<div class="pv-mapslot"></div>';
      shape = 'round';
    }
    const def = o.design?.().elements[s.el]?.label;
    const label = esc(s.act === 'custom' ? s.label : (def ?? s.label));
    const tone = s.light ? '' : shape === 'round' ? ' pv-round--dark' : ' pv-pill--dark';
    const cls = [s.cls, extra, chosen ? 'pv-shape' : '', shape === 'round' ? 'pv-start__icon' : 'pv-start__go'].filter(Boolean).join(' ');
    // Placement libre : centre du bouton en % de l'écran (selon l'appareil).
    const d = o.design?.();
    const at = free && d ? freePosOf(d, s.el, MOBILE.matches ? 'mobile' : 'desktop') : null;
    const attrs = `data-act="${s.act}" data-el="${esc(s.el)}" ${s.attrs ?? ''}${at ? ` style="left:${at[0]}%;top:${at[1]}%"` : ''}`;
    if (shape === 'round') return `<button type="button" class="pv-round${tone} ${cls}" ${attrs} aria-label="${label}" title="${label}">${s.icon}</button>`;
    // Nom accessible gardé même quand le manque de place ne laisse que l'icône.
    return `<button type="button" class="pv-pill${tone} ${cls}" ${attrs} aria-label="${label}"><span>${label}</span>${shape === 'pill' ? `<i>${s.icon}</i>` : ''}</button>`;
  }
  /** Barres de la carte, de la collection, d'« À propos » : par-dessus leur fenêtre. */
  const xbars: Partial<Record<BarScreen, HTMLElement>> = {};
  function xbar(screen: BarScreen) {
    if (!xbars[screen]) {
      const h = document.createElement('div');
      h.className = 'pv-bar pv-xbar';
      h.dataset.bar = screen;
      // Ligne du bas en une seule grille (zone) : [gauche] [centre] [droite + coin], sans chevauchement.
      h.innerHTML = '<div class="pv-zone"><div class="pv-zone__side pv-zone__side--l"><div class="pv-bar__left"></div></div><div class="pv-zone__mid"><div class="pv-bar__center"></div></div><div class="pv-zone__side pv-zone__side--r"><div class="pv-bar__right"></div><div class="pv-bar__corner"></div></div></div><div class="pv-bar__free"></div><div class="pv-bar__top"></div>';
      gsap.set(h, { autoAlpha: 0 });
      xbars[screen] = h;
    }
    // Toujours en dernier : au-dessus des fenêtres et de la carte.
    if (root.lastElementChild !== xbars[screen]) root.appendChild(xbars[screen]!);
    return xbars[screen]!;
  }
  /**
   * Compartiments d'une zone (bas ou haut), chacun dans la colonne de son alignement, dans
   * l'ordre. Plusieurs rangées dans une colonne : une ligne par rangée (en bas, la 2 au-dessus
   * de la 1 ; en haut, en dessous). Numéros des repères : `top` les préfixe de « H ».
   */
  function fillCells(zone: HTMLElement, cells: BarCell[], screen: BarScreen, top: boolean) {
    const col = { start: zone.querySelector('.pv-zone__side--l')!, center: zone.querySelector('.pv-zone__mid')!, end: zone.querySelector('.pv-zone__side--r')! };
    const rowOf = (c: BarCell) => Math.min(Math.max(Math.round(c.row ?? 1), 1), MAX_ROWS);
    const lines = new Map<Element, Map<number, HTMLElement>>();
    for (const a of ['start', 'center', 'end'] as const) {
      const rows = [...new Set(cells.filter((c) => c.align === a).map(rowOf))].sort((x, y) => (top ? x - y : y - x));
      if (rows.length < 2 && !(rows[0] > 1)) continue;
      const m = new Map<number, HTMLElement>();
      col[a].classList.add('pv-zone__col--rows');
      for (const r of rows) {
        const x = document.createElement('div');
        x.className = `pv-line pv-line--${r}`;
        col[a].appendChild(x);
        m.set(r, x);
      }
      lines.set(col[a], m);
    }
    cells.forEach((c, i) => {
      const d = document.createElement('div');
      d.className = `pv-cell pv-cell--${c.v ?? (top ? 'top' : 'bottom')}${c.dir === 'column' ? ' pv-cell--col' : ''}`;
      d.dataset.cell = String(i + 1);
      d.dataset.align = c.align;
      if (top) d.dataset.zone = 'top';
      fillItems(d, c.items, screen);
      if (c.dir !== 'column') flowCell(d, screen);
      (lines.get(col[c.align])?.get(rowOf(c)) ?? col[c.align]).appendChild(d);
    });
  }
  /** Éléments des pièces (créés une fois, déplacés d'un compartiment à l'autre). */
  function pieceNode(id: PieceId): HTMLElement | null {
    return { title: el.headRow, author: el.author, more: el.more, share: el.headShare, info: el.info, about: el.aboutBtn }[id as string] ?? mapUi?.pieces[id] ?? null;
  }
  /** Place d'origine des pièces libres (carte) : un repère posé là avant leur premier départ. */
  const homes = new Map<HTMLElement, Comment>();
  function sendHome(n: HTMLElement) {
    let h = homes.get(n);
    if (!h) {
      h = document.createComment('place d’origine');
      n.before(h);
      homes.set(n, h);
    } else if (h.nextSibling !== n) h.after(n);
    delete n.dataset.item;
    delete n.dataset.piece;
  }
  /**
   * Compartiment avec un titre, un auteur ou la fiche : ces pièces prennent chacune sa ligne,
   * les autres (boutons) se suivent sur une ligne entre elles (comme « Découvrir » et
   * « Partager » sous l'auteur). Une fiche placée après descend si l'on ajoute un bouton avant.
   */
  function flowCell(d: HTMLElement, screen: BarScreen) {
    const kids = [...d.children] as HTMLElement[];
    if (!kids.some((k) => k.dataset.piece && PIECES.find((p) => p.id === k.dataset.piece)?.block)) return;
    d.classList.add('pv-cell--flow');
    // Visite : la colonne du titre garde la largeur d'origine ; ailleurs, la taille du contenu.
    const tour = screen === 'tour';
    d.classList.toggle('pv-cell--wide', tour);
    let line: HTMLElement | null = null;
    for (const k of kids) {
      const block = !!k.dataset.piece && !!PIECES.find((p) => p.id === k.dataset.piece)?.block;
      if (block) {
        line = null;
        d.appendChild(k);
        continue;
      }
      if (!line) {
        line = document.createElement('div');
        line.className = tour ? 'pv-head__actions pv-hline' : 'pv-hline';
        d.appendChild(line);
      }
      line.appendChild(k);
    }
  }
  /** Vue de la carte affichée (ou la dernière) : ce qu'elle apporte à la disposition de la carte. */
  function mapPlanOf(): MapPlan | undefined {
    const v = o.ui().map.views[mapUi?.view ?? 0];
    return v ? { layout: v.layout, hud: v.hud, compass: v.compass, coords: v.coords } : undefined;
  }
  function buildBars() {
    const bars = o.design?.().bars;
    if (!bars) return;
    // Formes par appareil : reconstruites au passage écran large ↔ mobile.
    // Carte : la vue affichée choisit sa disposition (la sienne, sinon celle de la carte).
    const plan = mapPlanOf();
    const key = JSON.stringify([bars, o.design?.().buttons, o.design?.().elements, o.design?.().panels, MOBILE.matches, walkState(), tour.active, plan]);
    if (key === barsKey) return;
    barsKey = key;
    // Pièces rendues à leur réserve avant de vider les compartiments (sinon elles partiraient avec).
    for (const p of PIECES) {
      const n = pieceNode(p.id);
      if (!n) continue;
      if (LOOSE_PIECES.includes(p.id)) sendHome(n);
      else if (n.parentElement !== el.pieces) el.pieces.appendChild(n);
    }
    for (const screen of BAR_SCREENS) {
      const b = bars[screen];
      if (!b) continue;

      const host = screen === 'exterior' || screen === 'motion' || screen === 'tour' ? root.querySelector<HTMLElement>(`.pv-bar[data-bar="${screen}"]`)! : xbar(screen);
      const zone = host.querySelector<HTMLElement>(':scope > .pv-zone:not(.pv-zone--top)');
      zone?.querySelectorAll('.pv-cell, .pv-line').forEach((c) => c.remove());
      // Disposition du mobile si elle existe, sinon celle de l'écran large.
      const cellsNow = MOBILE.matches && b.cellsMobile?.length ? b.cellsMobile : b.cells;
      // Disposition en arbre enregistrée : elle remplace compartiments et groupes de la zone.
      // Toujours en conteneurs (arbre enregistré, sinon déduit des anciens réglages : même rendu).
      const treeB = screen === 'map' && !oldBars() ? mapPlanTree(b, plan, 'bottom', MOBILE.matches) : (savedLayout(b, 'bottom', MOBILE.matches) ?? (oldBars() ? undefined : layoutOf(b, 'bottom', MOBILE.matches, screen)));
      const dockEl = host.querySelector<HTMLElement>(':scope > .pv-dock');
      clearTree(zone);
      clearTree(dockEl);
      if (treeB && (zone || dockEl)) {
        for (const g of ['left', 'center', 'right', 'corner'] as const) {
          const gel = host.querySelector<HTMLElement>(`.pv-bar__${g}`)!;
          gel.innerHTML = '';
          delete gel.dataset.cell;
          delete gel.dataset.align;
        }
        if (zone) zone.classList.remove('pv-zone--part');
        renderTree((dockEl ?? zone)!, treeB, screen, 'bottom');
      } else if (zone) {
        // Zone partielle : largeur et position (sinon toute la largeur).
        zone.classList.toggle('pv-zone--part', !!b.zone && b.zone.w < 100);
        zone.dataset.zx = b.zone?.x ?? '';
        if (b.zone && b.zone.w < 100) zone.style.setProperty('--zw', String(b.zone.w));
        else zone.style.removeProperty('--zw');
        zone.querySelectorAll('.pv-zone__side, .pv-zone__mid').forEach((c) => c.classList.remove('pv-zone__col--rows'));
      }
      if (treeB && (zone || dockEl)) {
        // (déjà rangée ci-dessus)
      } else if (cellsNow?.length && zone) {
        // Compartiments : chacun dans la colonne de son alignement, dans l'ordre.
        for (const g of ['left', 'center', 'right', 'corner'] as const) {
          const el = host.querySelector<HTMLElement>(`.pv-bar__${g}`)!;
          el.innerHTML = '';
          delete el.dataset.cell;
          delete el.dataset.align;
        }
        fillCells(zone, cellsNow, screen, false);
      } else {
        // Anciens groupes (ou dock du parcours et de la visite : compartiments rangés par alignement).
        const cells = cellsNow?.length ? cellsNow : null;
        const ALIGN = { left: 'start', center: 'center', right: 'end' } as const;
        const num = { left: '1', center: '2', right: '3' } as const;
        for (const g of ['left', 'center', 'right'] as const) {
          const el = host.querySelector<HTMLElement>(`.pv-bar__${g}`)!;
          if (cells) {
            // Dock : un vrai compartiment par entrée, dans le groupe de son alignement.
            el.innerHTML = '';
            delete el.dataset.cell;
            delete el.dataset.align;
            cells.forEach((c, i) => {
              if (c.align !== ALIGN[g]) return;
              const d = document.createElement('div');
              // « Empilés » vaut aussi autour de la frise (oublié jusqu'ici dans le dock).
              d.className = `pv-cell${c.dir === 'column' ? ' pv-cell--col' : ''}`;
              d.dataset.cell = String(i + 1);
              d.dataset.align = c.align;
              fillItems(d, c.items, screen);
              el.appendChild(d);
            });
          } else {
            // Anciens groupes : chacun compte pour un compartiment (repères, glisser-déposer).
            fillItems(el, b[g], screen);
            el.dataset.cell = num[g];
            el.dataset.align = ALIGN[g];
          }
        }
        const corner = host.querySelector<HTMLElement>('.pv-bar__corner')!;
        fillItems(corner, !cells && b.corner ? [b.corner] : [], screen);
        if (cells) {
          delete corner.dataset.cell;
          delete corner.dataset.align;
        } else {
          corner.dataset.cell = '3';
          corner.dataset.align = 'end';
        }
      }
      // Zone du haut : ses compartiments (l'ancien emplacement « en haut à droite » en est un).
      // Visite : la zone du haut est dans l'en-tête (titre, fiche : visibles aussi hors de la
      // barre, fiche d'une œuvre ouverte depuis le parcours, légende du parcours).
      const topHost = screen === 'tour' ? el.head : host;
      let tz = topHost.querySelector<HTMLElement>(':scope > .pv-zone--top');
      if (!tz) {
        tz = document.createElement('div');
        tz.className = 'pv-zone pv-zone--top';
        tz.dataset.screen = screen;
        tz.innerHTML = '<div class="pv-zone__side pv-zone__side--l"></div><div class="pv-zone__mid"></div><div class="pv-zone__side pv-zone__side--r"></div>';
        topHost.appendChild(tz);
      }
      tz.querySelectorAll('.pv-cell, .pv-line').forEach((c) => c.remove());
      tz.querySelectorAll('.pv-zone__side, .pv-zone__mid').forEach((c) => c.classList.remove('pv-zone__col--rows'));
      const treeT = screen === 'map' && !oldBars() ? mapPlanTree(b, plan, 'top', MOBILE.matches) : (savedLayout(b, 'top', MOBILE.matches) ?? (oldBars() ? undefined : layoutOf(b, 'top', MOBILE.matches, screen)));
      clearTree(tz);
      if (treeT) renderTree(tz, treeT, screen, 'top');
      else fillCells(tz, topCellsOf(b, MOBILE.matches, screen), screen, true);
      // Carte : vignettes des plans à leur place d'origine (dans aucun conteneur) : la zone du
      // bas reste à leur droite (écran large) ou au-dessus (mobile).
      if (screen === 'map') host.classList.toggle('is-views-home', !!mapUi && !!mapUi.pieces.views?.closest('.pv-map'));
      host.querySelector('.pv-bar__top')!.innerHTML = '';
      host.querySelector('.pv-bar__free')!.innerHTML = (b.free ?? []).map((a) => makeButton(a, screen, '', true)).join('');
    }
    el.head.classList.add('pv-head--zoned');
    // Boutons de la visite logés dans l'en-tête : cachés jusqu'à l'affichage de la barre.
    gsap.set(el.head.querySelectorAll('[data-item]:not([data-piece])'), { autoAlpha: tbarShown ? 1 : 0 });
    pausedShown = null;
    syncTourPause();
    requestAnimationFrame(fitZones);
  }
  /**
   * MANQUE DE PLACE, zone par zone (ligne du bas, dock) : seulement si son contenu déborde.
   * Paliers, dans l'ordre : 1) les boutons à icône ne gardent que l'icône ; 2) les boutons
   * rétrécissent ; 3) (lignes simples) le centre passe sur sa propre ligne, au-dessus.
   */
  const FIT_STEPS = ['is-fit-icons', 'is-fit-small', 'is-fit-wrap'] as const;
  // Seulement quand la largeur change (passer sur deux lignes change la hauteur : pas de boucle).
  const fitWidths = new WeakMap<Element, number>();
  const fitObserver = new ResizeObserver((entries) => {
    if (entries.some((e) => fitWidths.get(e.target) !== Math.round(e.contentRect.width))) fitZones();
  });
  const fitWatched = new WeakSet<Element>();
  function fitZones() {
    root.querySelectorAll<HTMLElement>('.pv-zone, .pv-dock').forEach((z) => {
      if (!fitWatched.has(z)) {
        fitWatched.add(z);
        fitObserver.observe(z);
      }
      z.classList.remove(...FIT_STEPS);
      fitWidths.set(z, z.clientWidth);
      // Zone du haut : pas de paliers (le titre peut passer sous le monument, comme avant).
      if (z.classList.contains('pv-zone--top')) return;
      if (!z.clientWidth) return;
      const over = () => z.scrollWidth > z.clientWidth + 1 || [...z.children].some((c) => (c as HTMLElement).scrollWidth > (c as HTMLElement).clientWidth + 1);
      for (const step of FIT_STEPS) {
        if (!over()) break;
        if (step === 'is-fit-wrap' && (!z.classList.contains('pv-zone') || z.classList.contains('pv-zone--top'))) break;
        z.classList.add(step);
      }
      // Sur deux lignes, la taille normale suffit souvent : on ne rétrécit que si besoin.
      if (z.classList.contains('is-fit-wrap')) {
        z.classList.remove('is-fit-small');
        if (over()) z.classList.add('is-fit-small');
      }
    });
  }
  /** Change l'icône d'un bouton (rond : son contenu ; pilule : son <i> ; texte seul : rien). */
  function setIcon(b: HTMLElement, svg: string) {
    const holder = b.querySelector<HTMLElement>(':scope > i');
    if (holder) holder.innerHTML = svg;
    else if (!b.querySelector(':scope > span')) b.innerHTML = svg;
  }
  /** Icône des boutons pause de la visite guidée. */
  function syncTourPause() {
    root.querySelectorAll<HTMLElement>('[data-act="pause"]').forEach((b) => {
      setIcon(b, tour.manualPaused ? ICONS.play : ICONS.pause);
      b.setAttribute('aria-label', tour.manualPaused ? 'Reprendre' : 'Pause');
    });
  }
  /** Icône des boutons pause / lecture du parcours (état affiché). */
  let pausedShown: boolean | null = null;
  function syncPause() {
    const p = !!o.motion?.paused();
    if (p === pausedShown) return;
    pausedShown = p;
    root.querySelectorAll<HTMLElement>('[data-act="motion-pause"]').forEach((b) => {
      setIcon(b, p ? ICONS.play : ICONS.pause);
      b.setAttribute('aria-label', p ? 'Reprendre le parcours' : 'Mettre le parcours en pause');
    });
  }
  /** Ferme carte, collection, « À propos » et fiche libre. */
  function closeOverlays() {
    closeLightbox();
    if (zonesOpen) openZones(false);
    if (aboutOpen) openAbout(false);
    if (collectionOpen) openCollection(false);
    if (mapOpen) mapUi?.close();
    closeSheet();
  }
  /** Destination d'un bouton créé dans le back-office. */
  function runTarget(t: ButtonTarget) {
    const inMotion = !!o.motion?.active();
    switch (t.kind) {
      case 'tour':
        closeOverlays();
        return tour.active ? undefined : tour.start(0);
      case 'work':
        closeOverlays();
        return goToWork(Math.max(0, Math.min(t.work ?? 0, o.works().length - 1)));
      case 'sheet':
        return openSheet(Math.max(0, Math.min(t.work ?? 0, o.works().length - 1)));
      case 'motion':
        if (inMotion && (o.motion?.zones().length ?? 0) < 2) return;
        return actions.motion();
      case 'pause':
        return actions['motion-pause']();
      case 'map':
        if (aboutOpen) openAbout(false);
        if (collectionOpen) openCollection(false);
        return actions.map();
      case 'collection':
        if (aboutOpen) openAbout(false);
        if (mapOpen) mapUi?.close();
        return openCollection(true);
      case 'about':
        if (collectionOpen) openCollection(false);
        if (mapOpen) mapUi?.close();
        return openAbout(true);
      case 'exit':
        return actions['exit-any']();
      case 'url': {
        const url = safeLink(t.url);
        if (!url) return;
        // Back-office (pas d'adresse d'œuvre) : l'aperçu ne quitte pas la page.
        if (!o.hash) return toast(`Lien : ${url}`);
        if (t.newTab) window.open(url, '_blank', 'noopener');
        else window.location.assign(url);
      }
    }
  }

  // ---- Timeline (parcours animé) et frise (visite guidée) ---------------------------------
  /**
   * Un même panneau en bas de l'écran :
   * - PARCOURS : pause du parcours, piste avec l'avancement, pastilles des œuvres (vignettes,
   *   agrandies au survol ou quand la tirette passe dessus) ; un clic sur une pastille mène
   *   à l'œuvre (visite guidée) ; glisser la tirette avance ou recule ; mobile : appui long = zoom.
   * - VISITE (frise) : pause de la boucle de l'œuvre ; le grand rond blanc est sur l'œuvre en
   *   cours. Tenu, il rétrécit et suit le doigt ; près d'une pastille il s'y aimante (elle
   *   grandit) ; relâché sur une pastille : cette œuvre ; ailleurs : il revient à sa place.
   */
  /** Capture du pointeur (sans effet si le pointeur n'est plus actif). */
  const capture = (t: HTMLElement, id: number) => {
    try {
      t.setPointerCapture(id);
    } catch {
      // Pointeur déjà relâché : rien à capturer.
    }
  };
  /** Zoom (mobile, parcours) : facteur courant et voulu, centre (0–1), fin du maintien après relâché. */
  const zoom = { k: 1, want: 1, center: 0.5, until: 0 };
  let tlKey = '';
  let tlDrag: { id: number; moved: boolean; x0: number; press: number } | null = null;
  /** Frise : rond blanc tenu (place suivie, pastille aimantée). */
  let grab: { id: number; f: number; snap: HTMLElement | null } | null = null;
  /** Back-office : glisser une pastille la déplace (au lieu d'y aller). */
  let tlEdit: ((id: string, t: number) => void) | null = null;
  let markerDrag: { id: string; el: HTMLElement } | null = null;
  let tlPaused: boolean | null = null;
  const SNAP_PX = 26;
  const win = () => {
    const w = 1 / zoom.k;
    const lo = Math.min(Math.max(zoom.center - w / 2, 0), 1 - w);
    return { lo, w };
  };
  const toX = (f: number) => {
    const { lo, w } = win();
    return (f - lo) / w;
  };
  const fromClient = (x: number) => {
    const r = el.tlTrack.getBoundingClientRect();
    const u = Math.min(Math.max((x - r.left) / Math.max(r.width, 1), 0), 1);
    const { lo, w } = win();
    return lo + u * w;
  };
  function buildMarkers() {
    const tl = o.motion?.timeline();
    const works = o.works();
    const key = JSON.stringify([tl?.markers, works.map((w) => [w.title, w.thumbnail])]);
    if (key === tlKey) return;
    tlKey = key;
    el.tlMarkers.innerHTML = (tl?.markers ?? [])
      .map((m) => {
        const w = works[m.work];
        const img = w?.thumbnail ? `<img src="${esc(withBase(mini(w.thumbnail, 'pastille')))}" alt="" loading="lazy" draggable="false">` : '';
        return `<button type="button" class="pv-tl__marker" data-marker="${esc(m.id)}" data-t="${m.t}" data-work="${m.work}" aria-label="${esc(w?.title ?? '')}" title="${esc(w?.title ?? '')}">${img}</button>`;
      })
      .join('');
    applyDesign();
  }
  /** Mode du panneau : frise en visite guidée, timeline pendant le parcours. */
  const friezeOn = () => tour.active;
  function updateTimeline(dt: number) {
    const tl = o.motion?.timeline();
    if (!tl || !tl.total) return;
    buildMarkers();
    const frieze = friezeOn();
    el.tl.classList.toggle('is-frieze', frieze);
    // Zoom (parcours, mobile) : maintenu 2 s après le relâché, puis retour.
    if (frieze) zoom.want = 1;
    if (zoom.want > 1 && !tlDrag && performance.now() > zoom.until) zoom.want = 1;
    zoom.k += (zoom.want - zoom.k) * (1 - Math.exp(-10 * dt));
    if (Math.abs(zoom.k - zoom.want) < 0.002) zoom.k = zoom.want;
    el.tl.classList.toggle('is-zoomed', zoom.k > 1.05);
    // Place de la tirette : instant du parcours, ou pastille de l'œuvre en cours (frise).
    let f = tl.time / tl.total;
    if (frieze) {
      const cur = tl.markers.find((m) => m.work === workIndex);
      f = grab ? grab.f : cur ? cur.t : -1;
    }
    const x = Math.min(Math.max(toX(f), 0), 1);
    el.tlHandle.style.visibility = f < 0 ? 'hidden' : '';
    el.tlHandle.style.left = `${x * 100}%`;
    el.tl.classList.toggle('is-grab', !!grab);
    // Avancement (parcours) : bloc clair du bord du panneau jusqu'à la tirette.
    const trackW = el.tlTrack.clientWidth;
    // Bouton des zones : au moins deux zones ; sur une œuvre, seulement si on vient du parcours.
    const zonesBtn = (o.motion?.zones().length ?? 0) >= 2 && (!frieze || !!o.motion?.canResume());
    el.tl.classList.toggle('has-zones', zonesBtn);
    el.tlFill.style.width = frieze ? '0px' : `${Math.max(0, Math.round(el.tlTrack.offsetLeft + x * trackW + 16 - el.tlFill.offsetLeft))}px`;
    const hx = x * trackW;
    el.tlMarkers.querySelectorAll<HTMLElement>('.pv-tl__marker').forEach((m) => {
      if (markerDrag?.el === m) return;
      const t = Number(m.dataset.t);
      const mx = toX(t);
      m.style.left = `${mx * 100}%`;
      m.style.visibility = mx < -0.01 || mx > 1.01 ? 'hidden' : '';
      // Tirette (parcours) sur la pastille : elle s'agrandit, sa vignette se voit.
      m.classList.toggle('is-near', !frieze && Math.abs(mx * trackW - hx) < 14);
      m.classList.toggle('is-snap', !!grab && grab.snap === m);
      m.classList.toggle('is-current', frieze && Number(m.dataset.work) === workIndex && !grab);
    });
    // Icône pause : parcours (pause du parcours) ou visite (boucle de l'œuvre).
    const p = frieze ? tour.manualPaused : !!o.motion?.paused();
    if (p !== tlPaused) {
      tlPaused = p;
      setIcon(el.tlPause, p ? ICONS.play : ICONS.pause);
      el.tlPause.setAttribute('aria-label', frieze ? (p ? 'Relancer l’animation de l’œuvre' : 'Arrêter l’animation de l’œuvre') : p ? 'Reprendre le parcours' : 'Mettre le parcours en pause');
    }
  }
  // Pastille la plus proche d'une position de la piste (px), dans la distance d'aimantation.
  function nearestMarker(clientX: number) {
    let best: { m: HTMLElement; d: number } | null = null;
    el.tlMarkers.querySelectorAll<HTMLElement>('.pv-tl__marker').forEach((m) => {
      const r = m.getBoundingClientRect();
      const d = Math.abs(r.left + r.width / 2 - clientX);
      if (d < SNAP_PX && (!best || d < best.d)) best = { m, d };
    });
    return (best as { m: HTMLElement; d: number } | null)?.m ?? null;
  }
  // Tirette et piste : aller / glisser (parcours) ; rond blanc à aimanter (frise).
  el.tlTrack.addEventListener('pointerdown', (e) => {
    const tl = o.motion?.timeline();
    if (!tl || !tl.total) return;
    const onHandle = !!(e.target as HTMLElement).closest('.pv-tl__handle');
    if ((e.target as HTMLElement).closest('.pv-tl__marker')) return;
    if (friezeOn()) {
      if (!onHandle) return;
      e.preventDefault();
      capture(el.tlTrack, e.pointerId);
      const cur = tl.markers.find((m) => m.work === workIndex);
      grab = { id: e.pointerId, f: cur?.t ?? fromClient(e.clientX), snap: null };
      return;
    }
    e.preventDefault();
    capture(el.tlTrack, e.pointerId);
    tlDrag = { id: e.pointerId, moved: false, x0: e.clientX, press: performance.now() };
    if (!onHandle) o.motion!.seek(fromClient(e.clientX) * tl.total, true);
    else o.motion!.seek(tl.time, true);
    if (e.pointerType === 'touch' || MOBILE.matches) {
      const start = tlDrag;
      window.setTimeout(() => {
        if (tlDrag === start && !start.moved) {
          zoom.center = tl.time / tl.total;
          zoom.want = 4;
        }
      }, 450);
    }
  });
  el.tlTrack.addEventListener('pointermove', (e) => {
    if (grab && e.pointerId === grab.id) {
      const snap = nearestMarker(e.clientX);
      grab.snap = snap;
      grab.f = snap ? Number(snap.dataset.t) : fromClient(e.clientX);
      return;
    }
    if (!tlDrag || e.pointerId !== tlDrag.id) return;
    if (Math.abs(e.clientX - tlDrag.x0) > 6) tlDrag.moved = true;
    if (!tlDrag.moved) return;
    const tl = o.motion?.timeline();
    if (tl) o.motion!.seek(fromClient(e.clientX) * tl.total, true);
  });
  const tlUp = (e: PointerEvent) => {
    if (grab && e.pointerId === grab.id) {
      const snap = grab.snap;
      grab = null;
      // Relâché sur une pastille : son œuvre ; sinon le rond revient sur l'œuvre en cours.
      const w = snap ? Number(snap.dataset.work) : -1;
      if (w >= 0 && w !== workIndex) goToWork(w);
      return;
    }
    if (!tlDrag || e.pointerId !== tlDrag.id) return;
    tlDrag = null;
    o.motion?.release();
    if (zoom.want > 1) zoom.until = performance.now() + 2000;
  };
  el.tlTrack.addEventListener('pointerup', tlUp);
  el.tlTrack.addEventListener('pointercancel', tlUp);
  // Pastilles : aller à l'œuvre (ou, dans le back-office, glisser pour la placer).
  el.tlMarkers.addEventListener('pointerdown', (e) => {
    const m = (e.target as HTMLElement).closest<HTMLElement>('.pv-tl__marker');
    if (!m || !tlEdit || friezeOn()) return;
    e.preventDefault();
    e.stopPropagation();
    capture(m, e.pointerId);
    markerDrag = { id: m.dataset.marker ?? '', el: m };
  });
  el.tlMarkers.addEventListener('pointermove', (e) => {
    if (!markerDrag) return;
    const t = fromClient(e.clientX);
    markerDrag.el.dataset.t = String(t);
    markerDrag.el.style.left = `${toX(t) * 100}%`;
  });
  el.tlMarkers.addEventListener('pointerup', () => {
    if (!markerDrag) return;
    const { id, el: m } = markerDrag;
    markerDrag = null;
    tlEdit?.(id, Math.round(Number(m.dataset.t) * 1000) / 1000);
  });
  el.tlMarkers.addEventListener('click', (e) => {
    const m = (e.target as HTMLElement).closest<HTMLElement>('.pv-tl__marker');
    if (!m || (tlEdit && !friezeOn())) return;
    const w = Number(m.dataset.work);
    if (w >= 0 && w !== workIndex) goToWork(w);
  });

  // ---- Actions -----------------------------------------------------------------------
  function goToWork(i: number) {
    if (tour.active) tour.goTo(i);
    else tour.start(i);
  }
  function setScreen(s: Screen) {
    screen = s;
    applyScreen();
  }
  /**
   * Back-office : affiche un écran de l'interface (onglet Interface) ; ferme les
   * fenêtres des autres écrans, lance ou quitte la visite selon le cas.
   */
  function showScreen(s: ScreenId, work = 0) {
    if (s !== 'zones' && zonesOpen) openZones(false);
    if (s !== 'collection' && collectionOpen) openCollection(false);
    if (s !== 'about' && aboutOpen) openAbout(false);
    if (s !== 'map' && mapOpen) mapUi?.close();
    if (s !== 'motion' && o.motion?.active()) o.motion.stop();
    // Visite à pied : l'aperçu descend au sol ; autre écran : il en remonte.
    if (s !== 'walk' && o.walk?.active()) o.walk.leave();
    // Mini-carte : la vue est celle de la caméra de capture (pilotée par le back-office) ;
    // la mini-carte s'affiche seule, en bas à gauche.
    if (minimapScreen !== (s === 'minimap')) {
      minimapScreen = s === 'minimap';
      applyScreen();
    }
    if (s === 'walk' || s === 'minimap') {
      if (tour.active) tour.stop();
      if (s === 'walk' && o.walk?.available() && !o.walk.active()) o.walk.toggle();
      return;
    }
    if (s === 'motion') {
      if (tour.active) tour.cancel();
      if (!o.motion?.active()) o.motion?.start();
    } else if (s === 'exterior' || s === 'start') {
      if (tour.active) tour.stop();
    } else if (s === 'tour') {
      if (!tour.active) tour.start(Math.max(0, Math.min(work, o.works().length - 1)));
      else if (status.index !== work && work >= 0) tour.goTo(work);
    } else if (s === 'map') {
      if (!mapOpen) mapUi?.open(0);
    } else if (s === 'zones') {
      openZones(true);
    } else if (s === 'collection') {
      if (!collectionOpen) openCollection(true);
    } else if (s === 'about') {
      if (!aboutOpen) openAbout(true);
    }
  }
  const actions: Record<string, () => void> = {
    start: () => tour.start(0),
    prev: () => tour.prev(),
    next: () => tour.next(),
    pause: () => tour.togglePause(),
    stop: () => tour.stop(),
    // Anneau du dézoom : vue extérieure sur place (le bouton du monument recadre, lui).
    'stop-here': () => (o.leaveHere ? o.leaveHere() : tour.stop()),
    share: () => shareWork(o.works()[workIndex]),
    collection: () => openCollection(true),
    'collection-close': () => openCollection(false),
    about: () => openAbout(true),
    'about-close': () => openAbout(false),
    'lightbox-close': () => closeLightbox(),
    'info-open': () => setScreen('info'),
    'info-close': () => (sheet !== null ? closeSheet() : setScreen('auto')),
    // Sortie depuis n'importe quel écran : fenêtres fermées, puis retour à la vue extérieure.
    'exit-any': () => {
      closeOverlays();
      if (o.motion?.active()) o.motion.stop();
      else if (tour.active) tour.stop();
      else if (o.walk?.active()) o.walk.leave();
    },
    // Au sol ↔ vue aérienne.
    walk: () => {
      // Juste après un glisser-déposer : le clic qui suit ne compte pas.
      if (pegNoClick) return void (pegNoClick = false);
      // Vue extérieure, carte : un clic montre où poser le bonhomme (voile, zones en bleu, bulle).
      if (canDrop()) return pegHelpOn(!pegHelp);
      closeOverlays();
      o.walk?.toggle();
    },
    // Parcours : regarder autour (le parcours s'arrête ; reprise avec le bouton).
    'motion-observe': () => {
      o.motion?.observe();
      applyScreen();
    },
    // Retour de la visite guidée au parcours, là où on l'avait quitté.
    'back-motion': () => {
      closeOverlays();
      o.motion?.back();
    },
    // Pause du panneau : parcours (timeline) ou boucle de l'œuvre (frise).
    'tl-pause': () => (friezeOn() ? actions.pause() : actions['motion-pause']()),
    'motion-pause': () => {
      if (!o.motion?.active()) return;
      o.motion.setPaused(!o.motion.paused());
      syncPause();
    },
    'spot-close': () => closeSpotCard(),
    'zone-card-close': () => closeZoneCard(),
    'zone-go': () => openZonePanel(),
    'zone-panel-close': () => closeZonePanel(),
    // « Visite guidée » : plusieurs zones → menu « Parcours de visite » ; une seule → son parcours
    // (depuis une œuvre ouverte depuis lui : reprise là où on l'avait quitté).
    motion: () => {
      closeOverlays();
      if ((o.motion?.zones().length ?? 0) >= 2) return openZones(true);
      if (tour.active) return o.motion?.back();
      o.motion?.start();
    },
    zones: () => openZones(true),
    'zones-close': () => openZones(false),
    'zones-collection': () => {
      openZones(false);
      openCollection(true);
    },
    'motion-stop': () => o.motion?.stop(),
    'look-resume': () => o.motion?.resume(),
    // Provisoire : carte interactive (étape « Carte ») et orbite libre (étape « Cube »).
    map: () => mapUi?.open(0),
    'map-back': () => mapUi?.back(),
    // Cube : orbite libre, main qui secoue 1 s (sans texte), à chaque fois.
    orbit: () => {
      tour.orbit();
      if (tour.status().userControl) showHand(false, 1);
    },
    resume: () => {
      hideHand();
      tour.resume();
    },
  };
  if (o.map) {
    mapUi = createMapUi({
      root,
      map: o.map,
      tour,
      works: o.works,
      design: o.design,
      ui: o.ui,
      mobile: () => MOBILE.matches,
      showHand,
      hideHand,
      // Haut des boutons affichés de la barre de la carte, dans la moitié basse (px de la vue :
      // l'aperçu du back-office est réduit).
      barTop: () => {
        const bar = xbars.map;
        if (!bar) return null;
        const rr = root.getBoundingClientRect();
        if (rr.height <= 0) return null;
        const k = root.clientHeight / rr.height;
        let top = Infinity;
        bar.querySelectorAll<HTMLElement>('.pv-zone button, .pv-zone .pv-mapslot, .pv-zone [data-piece]').forEach((b) => {
          // Éléments de la carte rangés dans la barre (vignettes, légende, météo, boussole…) :
          // ils restent posés sur la carte, comme à leur place d'origine (l'heure compte).
          if (b.closest('.pv-map__views, .pv-map__legend, .pv-map__hud, .pv-mhud, .pv-map__geo, .pv-map__compass, .pv-map__coords, .pv-map__head')) return;
          const r = b.getBoundingClientRect();
          if (r.height > 0 && r.top - rr.top > rr.height / 2) top = Math.min(top, r.top);
        });
        return top === Infinity ? null : (top - rr.top) * k;
      },
      hideBar: (hide) => xbars.map?.classList.toggle('is-undercard', hide),
      // Aide du bonhomme affichée : un clic sur la carte le pose (pas de glissement de la vue).
      dropping: () => pegHelp,
      // Autre vue : sa disposition (si elle en a une propre, ou masque d'autres éléments).
      onView: () => {
        const was = barsKey;
        buildBars();
        // Barre reconstruite : apparence du design (icônes, composants) reposée, comme partout.
        if (barsKey !== was) {
          applyDesign();
          applyScreen();
        }
      },
      goToWork,
      time: o.time,
      geoAt: o.geoAt,
      northDir: o.northDir,
      hud3d: o.hud3d,
      vectorLayers: o.vectorLayers,
      onToggle: (on) => {
        mapOpen = on;
        applyDesign();
        if (on) {
          openCollection(false);
          if (screen === 'info') screen = 'auto';
        }
        applyScreen();
      },
    });
    // Pièces de la carte disponibles : les barres seront reconstruites avec elles.
    barsKey = '';
  }

  root.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-act]');
    const act = btn?.dataset.act;
    if (act === 'custom') {
      const b = o.design?.().buttons.find((x) => x.id === btn!.dataset.btn);
      if (b) runTarget(b.target);
    } else if (act) actions[act]?.();
  });

  const onKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented) return;
    if (mapUi?.onKey(e)) return void e.preventDefault();
    if (mapOpen) return;
    const t = e.target as HTMLElement | null;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    if (e.key === 'Escape') {
      if (pegHelp) pegHelpOn(false);
      else if (panelOpen) closeZonePanel();
      else if (zcard >= 0) closeZoneCard();
      else if (lightOpen) closeLightbox();
      else if (sheet !== null) closeSheet();
      else if (zonesOpen) openZones(false);
      else if (aboutOpen) openAbout(false);
      else if (status.userControl) actions.resume();
      else if (collectionOpen) openCollection(false);
      else if (screen === 'info') setScreen('auto');
      else if (tour.active) tour.stop();
      else return;
      e.preventDefault();
      return;
    }
    if (!tour.active || aboutOpen || collectionOpen || zonesOpen) return;
    const act = { ArrowLeft: 'prev', ArrowRight: 'next', ' ': 'pause' }[e.key];
    if (!act) return;
    e.preventDefault();
    actions[act]();
  };
  window.addEventListener('keydown', onKey);

  // ---- Hash d'URL --------------------------------------------------------------------
  const indexOfSlug = (slug: string) => o.works().findIndex((w) => w.slug === slug);
  const workFromHash = () => {
    const slug = decodeURIComponent(location.hash.slice(1));
    return slug ? indexOfSlug(slug) : -1;
  };
  const setHash = (slug: string | null) => {
    if (!o.hash) return;
    const want = slug ? `#${slug}` : '';
    if (location.hash !== want) history.replaceState(null, '', want || location.pathname + location.search);
  };
  const onHash = () => {
    const i = workFromHash();
    if (i < 0) return;
    if (tour.active) {
      if (tour.status().index !== i) tour.goTo(i);
    } else tour.start(i);
  };
  if (o.hash) window.addEventListener('hashchange', onHash);

  // ---- État de la visite ---------------------------------------------------------------
  function onStatus(s: TourStatus) {
    const prev = status;
    status = s;
    const inTour = s.state !== 'idle' && s.state !== 'exit';
    if (inTour && screen === 'exterior') screen = 'auto';
    if (!inTour) screen = 'exterior';
    if (!inTour) closeLightbox();
    // Entrée dans la visite : l'en-tête reprend l'œuvre (le parcours a pu y afficher une autre).
    if (s.index >= 0 && (s.index !== workIndex || prev.state === 'idle')) setWork(s.index);
    hidden = s.userControl;
    // Entrée ou sortie de l'orbite libre : plus de point touché, bulle refermée.
    if (s.userControl !== prev.userControl) {
      picked = -1;
      if (zcard >= 0) closeZoneCard();
      markSpots();
    }
    // Nouvelle entrée depuis l'extérieur : la main d'arrivée pourra s'afficher.
    if (s.state === 'enter' && prev.state !== 'enter') arrivalHand = false;
    // Glisser pendant la main : elle disparaît (le geste est compris).
    if (s.orbitMode === 'drag') hideHand();
    // Fin de l'orbite : plus de main.
    if (!s.userControl && prev.userControl) hideHand();
    syncTourPause();
    if (inTour && s.work) setHash(s.work.slug);
    else if (!inTour && prev.state !== 'idle') setHash(null);
    if (!inTour) workIndex = -1;
    applyScreen();
  }
  const off = tour.onChange(onStatus);

  /** Marque les éléments (composant, texte) selon le design ; après chaque reconstruction. */
  function applyDesign() {
    if (!o.design) return;
    buildBars();
    // Couleurs des points : celles du design (une couleur ajoutée ou retirée).
    const ws = o.works();
    extDots.forEach((d, i) => ws[i] && markExtDot(d.btn, ws[i]));
    for (const s of spots) applyMarker(s.dot, s.def.marker, o.design());
    // Barres reconstruites (sortie d'une œuvre, passage au sol…) : la mini-carte logée dans
    // l'ancien emplacement est partie avec ; elle reprend sa place dans la barre affichée.
    if (!el.minimap.isConnected) queueMicrotask(applyScreen);
    setCollectionTitle();
    syncMotionButtons();
    tagUi(root, o.design());
  }

  let measureT = 0;
  function refresh() {
    mapUi?.refresh();
    buildExtDots();
    buildStrip();
    buildCollection();
    zonesKey = '';
    if (zonesOpen) {
      buildZones();
      markZones();
    }
    layoutMinimap();
    updateStripBar();
    applyDesign();
    if (workIndex >= 0) {
      const w = o.works()[workIndex];
      if (w) {
        setTitle(w.title);
        el.author.textContent = w.author;
        renderInfo(w);
        buildHotspots(w);
      }
    } else if (spotMode === 'ext') buildExtSpots();
    applyScreen();
  }
  refresh();
  onStatus(tour.status());
  measureSafe();

  return {
    /** Chaque image, après la mise à jour de la caméra. */
    update(dt: number) {
      // Marche commencée ou finie, zones ajoutées : le bouton « Au sol » change.
      // Aide du bonhomme : suit le bouton ; fermée si l'écran change.
      if (pegHelp) {
        if (!canDrop()) pegHelpOn(false);
        else placePegBubble();
      }
      if (walkState() !== walkShown) {
        const was = walkShown;
        walkShown = walkState();
        applyDesign();
        applyScreen();
        // Arrivée au sol : aide aux gestes ; départ : effacée.
        if (walkShown === 2 && was !== 2) walkHint(true);
        else if (walkShown !== 2) walkHint(false);
      }
      const inMotion = !!o.motion?.active();
      if (inMotion !== motionShown || (inMotion && !!o.motion?.looking() !== lookShown)) applyScreen();
      if (inMotion || tour.active) updateTimeline(dt);
      if (inMotion) updateCaption();
      else if (caption !== null) caption = null;
      if (inMotion) syncPause();
      updateMinimapMe();
      measureT += dt;
      if (measureT > 0.5) {
        measureT = 0;
        measureSafe();
        if ((shown && screen === 'info') || sheet !== null) placeInfo();
      }
      // Main d'arrivée : de 1 s avant l'arrivée sur l'œuvre à 1 s après, puis l'interface.
      if (!arrivalHand && status.state === 'enter' && tour.phaseRemaining <= 1) {
        arrivalHand = true;
        if (!tour.hasDragged) showHand(true, 2);
      }
      updateHotspots(dt);
      updateExtDots(dt);
      updateExitRing();
      mapUi?.update(dt);
    },
    /** Œuvres ou réglages d'interface modifiés (back-office). */
    refresh,
    /** Design modifié (back-office) : composants et textes des éléments. */
    applyDesign,
    /** Œuvre demandée par le hash au chargement, ou -1. */
    /** Carte interactive (back-office : aperçu d'une vue). */
    openMap: (view = 0) => mapUi?.open(view),
    showScreen,
    /** Back-office : glisser les pastilles de la timeline les place (null : désactivé). */
    setTimelineEdit(cb: ((id: string, t: number) => void) | null) {
      tlEdit = cb;
      el.tl.classList.toggle('is-edit', !!cb);
    },
    /** Écran affiché (back-office). */
    currentScreen: (): ScreenId =>
      zonesOpen ? 'zones' : collectionOpen ? 'collection' : aboutOpen ? 'about' : mapOpen ? 'map' : tour.active ? 'tour' : o.motion?.active() ? 'motion' : o.walk?.active() ? 'walk' : 'exterior',
    /** Mini-carte redessinée (objets, couleurs) ou réglages changés : reprise. */
    minimapChanged() {
      layoutMinimap();
      applyScreen();
    },
    closeMap: () => mapUi?.close(),
    initialIndex: () => (o.hash ? workFromHash() : -1),
    dispose() {
      off();
      mapUi?.dispose();
      batch.forEach((t) => t.kill());
      titleSplit?.revert();
      textSplit?.revert();
      cardSplit?.revert();
      handTl?.kill();
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', alignClose);
      window.removeEventListener('hashchange', onHash);
      MOBILE.removeEventListener('change', onMobileChange);
      MOBILE.dispose();
      minimapObserver.disconnect();
      lightObserver.disconnect();
      gsap.killTweensOf(root.querySelectorAll('*'));
      root.remove();
    },
  };
}

export type TourUi = ReturnType<typeof createTourUi>;
