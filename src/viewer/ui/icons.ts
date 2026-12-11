/** Icônes SVG de l'interface (trait = currentColor). */
const svg = (body: string, extra = '') => `<svg viewBox="0 0 24 24" aria-hidden="true" ${extra}>${body}</svg>`;

export const ICONS = {
  /** Vue au sol : toucher un point du sol (repère au sol, doigt). */
  tapGround: svg('<ellipse cx="12" cy="18.5" rx="6" ry="2"/><path d="M12 15.5V4.5"/><path d="M9 7.5l3-3 3 3"/>'),
  /** Vue au sol : glisser pour tourner le regard. */
  dragLook: svg('<path d="M4 12h16"/><path d="M7 9l-3 3 3 3"/><path d="M17 9l3 3-3 3"/><circle cx="12" cy="12" r="2.2"/>'),
  prev: svg('<path d="M14.5 5.5 8 12l6.5 6.5"/>'),
  next: svg('<path d="m9.5 5.5 6.5 6.5-6.5 6.5"/>'),
  pause: svg('<path d="M9 5.5v13M15 5.5v13" stroke-width="2.6"/>'),
  play: svg('<path class="fill" d="M8 5.2v13.6L19 12z"/>'),
  /** Zones du parcours (menu « Parcours de visite ») : carré aux bords arrondis. */
  zones: svg('<rect x="5" y="5" width="14" height="14" rx="4"/>'),
  /** Déplacement au sol : silhouette qui marche. */
  walk: svg('<circle cx="13" cy="4.6" r="1.8"/><path d="M9.5 21l2.2-6.2 2.6 2.4V21"/><path d="M11.7 14.8 12.6 9l-3.4 1.6-1.4 3.2"/><path d="M12.6 9l2 3 3.2 1.2"/>'),
  /** Bonhomme attrapé (bras levés, jambes pendantes) : pendant qu'on le glisse. */
  walkGrab: svg('<circle cx="12" cy="4.6" r="1.8"/><path d="M12 7.4v6.4"/><path d="M12 9.2 8.4 5.6M12 9.2l3.6-3.6"/><path d="M12 13.8l-2.2 5.4M12 13.8l2.2 5.4"/>'),
  close: svg('<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>'),
  grid: svg(
    '<rect x="4" y="4" width="6.5" height="6.5" rx="2"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="2"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="2"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="2"/>',
  ),
  share: svg('<path d="M12 3.5v11M8 7.5l4-4 4 4"/><path d="M8.5 10.5H7A2.5 2.5 0 0 0 4.5 13v4A2.5 2.5 0 0 0 7 19.5h10a2.5 2.5 0 0 0 2.5-2.5v-4a2.5 2.5 0 0 0-2.5-2.5h-1.5"/>'),
  arrowDownLeft: svg('<path d="M16.5 7.5l-9 9M7.5 9.5v7h7"/>'),
  arrowLeft: svg('<path d="M18.5 12h-12M11.5 6.5 6 12l5.5 5.5"/>'),
  arrowRight: svg('<path d="M5.5 12h12M12.5 6.5 18 12l-5.5 5.5"/>'),
  link: svg('<path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1"/><path d="M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1"/>'),
  arrowDown: svg('<path d="M12 5.5v12M6.5 12.5l5.5 5.5 5.5-5.5"/>'),
  /** Grandes flèches fines des côtés de l'écran (carrousel des œuvres). */
  chevronLeft: '<svg viewBox="0 0 20 36" aria-hidden="true"><path d="M17 2 3 18l14 16"/></svg>',
  chevronRight: '<svg viewBox="0 0 20 36" aria-hidden="true"><path d="m3 2 14 16L3 34"/></svg>',
  /** Mode orbite libre autour de l'œuvre. */
  cube: svg('<path d="M12 3.2 19.6 7.6v8.8L12 20.8l-7.6-4.4V7.6z"/><path d="M4.4 7.6 12 12l7.6-4.4M12 12v8.8"/>'),
  /** Retour au parcours (fin de l'orbite libre). */
  back: svg('<path d="M9.5 5.5 5 10l4.5 4.5"/><path d="M5 10h8.5a5.25 5.25 0 0 1 0 10.5H9.5"/>'),
  /** Main « Déplacez-vous librement » (dessin fourni : deplacement_libre.svg, sans l'ombre). */
  hand: '<svg viewBox="0 0 57 57" aria-hidden="true"><path stroke-width="2" d="M10.1427 27.0839C7.34157 36.0731 9.56365 37.5137 12.549 42.2024C15.5344 46.8911 21.6036 46.6642 24.8988 47.4024C28.1939 48.1406 36.3108 48.7019 42.9426 45.0402C55.9173 36.5433 51.5685 24.2298 47.6512 18.2482L37.6184 2.92814C37.0842 2.11241 34.802 -0.296332 31.4442 1.90262C28.758 3.66178 29.4708 6.57423 30.163 7.81056M10.1427 27.0839L5.92561 20.6444C4.36519 18.2617 4.80564 15.7211 7.0051 14.2807C9.20455 12.8403 11.7068 12.9821 13.5934 15.6229M10.1427 27.0839L15.1102 34.6692M13.5934 15.6229C15.1027 17.7356 15.7588 18.8494 15.8982 19.1422L13.5934 15.6229ZM13.5934 15.6229L12.3275 13.6899C11.3144 12.2391 10.0393 8.84551 13.0442 6.87764C16.8004 4.41779 18.8405 7.20191 19.8593 8.7575L20.9401 10.408M23.5242 14.3538L20.9401 10.408M20.9401 10.408C20.2863 9.09227 19.6654 6.01118 22.4124 4.21226C25.846 1.96362 28.0484 4.58157 28.7703 5.68386L30.163 7.81056M30.163 7.81056L31.1693 9.34717"/></svg>',
  expand: svg('<path d="M14 4.5h5.5V10M10 19.5H4.5V14M19.5 4.5l-6 6M4.5 19.5l6-6"/>'),
  /** Carte + loupe (carte pliée en trois volets, loupe en bas à droite). */
  map: svg('<path d="M11 18l-2-1-6 3V7l6-3 6 3 6-3v7.5"/><path d="M9 4v13M15 7v5"/><circle cx="16.5" cy="17.5" r="2.5"/><path d="m18.5 19.5 2.5 2.5"/>'),
  /**
   * Monument générique (bouton de sortie vers la vue extérieure). L'icône propre à un
   * projet (ex. le Panthéon) est dans la bibliothèque d'icônes DU PROJET (content.json).
   */
  monument: svg('<path d="M3.5 9.2 12 4.5l8.5 4.7"/><path d="M4.5 9.5h15"/><path d="M6.5 10v7.5M10 10v7.5M14 10v7.5M17.5 10v7.5"/><path d="M3.5 19.5h17"/>'),
};
