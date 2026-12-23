import { hudParts, placeHtml, siteAirHistory, sitePlace, siteWeather, type AirDay, type HudParts, type SiteWeather } from './siteData';
import type { Hud3dState } from '../map/mapHud3d';
import { map3dOf } from '../config/map3d';
import { gsap } from 'gsap';
import { Vector3 } from 'three';
import type { TourWork, UiConfig } from '../config/types';
import type { MapViewer } from '../map/mapView';
import type { Tour } from '../tour/tour';
import { mini, withBase } from '../url';
import { ICONS } from './icons';
import { applyMarker } from './pointMarker';
import type { DesignConfig } from '../config/design';

/** Heure de la scène réglable par le visiteur dans la carte (tirette, bouton « sans éclairage »). */
export interface MapTimeControls {
  enabled(): boolean;
  hour(): number;
  setHour(h: number): void;
  neutral(): boolean;
  setNeutral(on: boolean): void;
}

export interface MapUiOptions {
  time?: MapTimeControls;
  root: HTMLElement;
  map: MapViewer;
  tour: Tour;
  works: () => TourWork[];
  /** Design : couleurs des points. */
  design?: () => DesignConfig;
  ui: () => UiConfig;
  mobile: () => boolean;
  /** Main « Déplacez-vous librement » (avec texte, durée en s). */
  showHand: (withText: boolean, seconds: number) => void;
  hideHand: () => void;
  /**
   * Haut des boutons de la barre de la carte (px de la vue, depuis le haut de la carte), ou
   * null : la zone libre s'arrête au-dessus.
   */
  barTop?: () => number | null;
  /** Mobile : l'encart d'une œuvre prend la place de la barre. */
  hideBar?: (hide: boolean) => void;
  /** Bonhomme à poser (aide affichée) : un clic sur la carte est pour lui. */
  dropping?: () => boolean;
  /** Vue choisie (vignette, back-office) : la barre prend la disposition de cette vue. */
  onView?: (view: number) => void;
  goToWork: (i: number) => void;
  /** Ouverture / fermeture : l'interface de la visite se masque ou revient. */
  onToggle: (open: boolean) => void;
  /** Point de la scène → coordonnées GPS (données du lieu) ; absent : pas de HUD. */
  geoAt?: (p: Vector3) => { lat: number; lon: number; alt: number } | null;
  /** Calques vectoriels du projet (légende des vues). */
  vectorLayers?: () => { id: string; name: string; color: string; hidden?: true }[];
  /** Nord de la scène, à plat (boussole) ; null sans géoréférencement. */
  northDir?: () => Vector3 | null;
  /** Données du lieu en 3D (carte ouverte, à chaque image). */
  hud3d?: (s: Hud3dState) => void;
}

const REDUCED = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const D = (s: number) => (REDUCED ? 0 : s);
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/**
 * Écran « Carte interactive » (maquettes desktop_carte / mobile_carte) : plan et
 * vues de face rendus en direct, zoom et déplacement, 5 vignettes (plan + 4 murs),
 * points des œuvres avec encart « Voir l'œuvre », retour à la visite.
 */
const HUD_KEYS: (keyof HudParts)[] = ['wx', 'humid', 'place', 'tchart', 'sun', 'wind', 'air'];
export function createMapUi(o: MapUiOptions) {
  const { map, tour } = o;
  const el = document.createElement('div');
  el.className = 'pv-map';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-label', 'Carte interactive');
  el.innerHTML = `
    <div class="pv-map__surface"></div>
    <div class="pv-map__bg"></div>
    <header class="pv-map__head">
      <h2 class="pv-map__title"></h2>
      <p class="pv-map__sub"></p>
      <p class="pv-map__hint"></p>
    </header>
    <ul class="pv-map__legend" aria-label="Calques affichés" hidden></ul>
    ${HUD_KEYS.map((k) => `<div class="pv-mhud pv-mhud--${k}" data-hud="${k}" hidden></div>`).join('')}
    <a class="pv-map__credit" href="https://open-meteo.com/" target="_blank" rel="noopener" hidden>Météo : Open-Meteo (CC BY 4.0)</a>
    <div class="pv-map__geo" hidden>
      <div class="pv-map__compass" role="img" aria-label="Boussole"><svg viewBox="-20 -20 40 40" aria-hidden="true"><circle r="19"/><g class="pv-map__needle"><path d="M0,-14 L4,0 L-4,0 Z" class="n"/><path d="M0,14 L4,0 L-4,0 Z" class="s"/></g></svg></div>
      <button type="button" class="pv-map__coords" title="Copier les coordonnées du point de focus"></button>
    </div>
    <div class="pv-map__dots"></div>
    <div class="pv-map__card" role="group">
      <div class="pv-map__card-img"></div>
      <div class="pv-map__card-body">
        <h3 class="pv-map__card-title"></h3>
        <p class="pv-map__card-author"></p>
        <button type="button" class="pv-pill pv-pill--dark pv-map__card-go" data-map="go"><i>${ICONS.play}</i><span>Voir l'œuvre</span></button>
      </div>
      <button type="button" class="pv-map__card-close" data-map="card-close" aria-label="Fermer">${ICONS.close}</button>
    </div>
    <div class="pv-map__views" role="tablist" aria-label="Vues">
    </div>
    <div class="pv-map__time" hidden>
      <label class="pv-map__time-label"><span>Heure</span><output class="pv-map__time-out"></output></label>
      <input class="pv-map__time-range" type="range" min="0" max="24" step="0.25" aria-label="Heure de la journée">
      <button type="button" class="pv-pill pv-pill--dark pv-map__time-neutral" data-map="neutral" aria-pressed="false"><span>Sans éclairage</span></button>
    </div>`;
  o.root.appendChild(el);

  const $ = <T extends HTMLElement = HTMLElement>(s: string) => el.querySelector<T>(s)!;
  const e = {
    surface: $('.pv-map__surface'),
    head: $('.pv-map__head'),
    title: $('.pv-map__title'),
    sub: $('.pv-map__sub'),
    hint: $('.pv-map__hint'),
    dots: $('.pv-map__dots'),
    card: $('.pv-map__card'),
    cardImg: $('.pv-map__card-img'),
    cardTitle: $('.pv-map__card-title'),
    cardAuthor: $('.pv-map__card-author'),
    views: $('.pv-map__views'),
    bg: $('.pv-map__bg'),
    credit: $('.pv-map__credit'),
    geo: $('.pv-map__geo'),
    legend: $('.pv-map__legend'),
    compass: $('.pv-map__compass'),
    needle: $('.pv-map__needle'),
    coords: $<HTMLButtonElement>('.pv-map__coords'),
  };
  /** Données du lieu : un élément par donnée, rangeable à part. */
  const hud = Object.fromEntries(HUD_KEYS.map((k) => [k, $(`[data-hud="${k}"]`)])) as Record<keyof HudParts, HTMLElement>;
  const hudEls = () => Object.values(hud);
  let wxNow: SiteWeather | null = null;
  let airDays: AirDay[] | null = null;
  let airAsked = '';
  // Une vignette par vue de la configuration (plan, vues de face, plafonds).
  let viewBtns: HTMLButtonElement[] = [];
  let canvases: (HTMLCanvasElement | null)[] = [];
  function buildViews() {
    const views = o.ui().map.views;
    e.views.innerHTML = views
      .map((v, i) => {
        // 3D : orientation libre (on tourne autour) ; 2D : orientation figée (image à plat).
        const d3 = !!v.free && v.kind !== 'ceiling';
        const tip = d3 ? 'Vue 3D : on peut tourner autour' : 'Vue 2D : orientation fixe';
        // Image prise avec la vue : rien à rendre ; sinon vignette rendue en direct.
        const pic = v.thumb ? `<img src="${esc(withBase(mini(v.thumb, 'carte')))}" alt="" width="240" height="200" decoding="async">` : `<canvas width="240" height="200"></canvas>`;
        return `<button type="button" class="pv-map__view" role="tab" data-view="${i}" aria-label="${esc(v.name || `Vue ${i + 1}`)} (${tip})" title="${tip}">${pic}<span class="pv-map__dim" aria-hidden="true">${esc(v.name || `Vue ${i + 1}`)}</span></button>`;
      })
      .join('');
    viewBtns = [...e.views.querySelectorAll<HTMLButtonElement>('.pv-map__view')];
    canvases = viewBtns.map((b) => b.querySelector('canvas'));
  }
  gsap.set([el, e.card], { autoAlpha: 0 });
  /** Éléments de l'écran qui apparaissent après le glissement du fond. */
  // Heure (option) : tirette et bouton « sans éclairage ».
  const time = {
    box: $('.pv-map__time'),
    range: $<HTMLInputElement>('.pv-map__time-range'),
    out: $('.pv-map__time-out'),
    neutral: $('.pv-map__time-neutral'),
  };
  const fmtHour = (h: number) => {
    const m = Math.round(h * 60) % 1440;
    return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`;
  };
  function syncTime() {
    const t = o.time;
    time.box.hidden = !t?.enabled();
    if (!t || time.box.hidden) return;
    time.range.value = String(t.hour());
    time.out.textContent = fmtHour(t.hour());
    time.neutral.setAttribute('aria-pressed', String(t.neutral()));
  }
  time.range.addEventListener('input', () => {
    o.time?.setHour(Number(time.range.value));
    time.out.textContent = fmtHour(Number(time.range.value));
  });
  /** Boussole et coordonnées sorties de leur boîte d'origine (rangées dans un conteneur). */
  const geoOut = () => [e.compass, e.coords].filter((n) => !e.geo.contains(n));
  const chrome = () => [e.head, ...hudEls(), e.credit, e.geo, ...geoOut(), e.legend, e.dots, e.views, time.box];
  // Boussole et coordonnées du point de focus, mises à jour à chaque image carte ouverte.
  const geoA = new Vector3();
  const geoB = new Vector3();
  let fullCoords = '';
  let copiedUntil = 0;
  let geoLoop = 0;
  const deg = (v: number, pos: string, neg: string) => `${Math.abs(v).toLocaleString('fr-FR', { minimumFractionDigits: 4, maximumFractionDigits: 4 })}° ${v >= 0 ? pos : neg}`;
  function geoTick() {
    geoLoop = 0;
    if (!open) return;
    geoLoop = requestAnimationFrame(geoTick);
    const m = o.ui().map;
    const f = o.map.focus;
    const vw = m.views[o.map.view];
    const north = m.compass !== false && vw?.compass !== false ? o.northDir?.() : null;
    const g = m.coords !== false && vw?.coords !== false && f ? o.geoAt?.(geoA.set(...f)) : null;
    // Données du lieu masquées dans cette vue : le panneau reste prêt, seulement caché.
    const hudOff = vw?.hud === false ? 'none' : '';
    for (const n of [...hudEls(), e.credit]) if (n.style.display !== hudOff) n.style.display = hudOff;
    e.compass.hidden = !north;
    e.coords.hidden = !g;
    // Boussole et coordonnées rangées chacune dans un conteneur : leur boîte d'origine se vide.
    e.geo.hidden = !((north && e.geo.contains(e.compass)) || (g && e.geo.contains(e.coords)));
    renderLegend(m);
    placeLegend();
    // Objets 3D de la vue (outliner) : selon l'appareil ; vent et air avec les données du lieu.
    if (o.hud3d) {
      const mobile = o.mobile();
      const wxOn = !!m.hud && vw?.hud !== false;
      const items = map3dOf(vw).filter((it) => {
        if (mobile ? it.hideMobile : it.hideDesktop) return false;
        if (it.kind === 'compass') return m.compass !== false && vw?.compass !== false;
        if (it.kind === 'wind' || it.kind === 'arrow') return wxOn && m.hud?.wind !== false;
        if (it.kind === 'air') return wxOn && m.hud?.air !== false;
        return true;
      });
      if (items.some((it) => it.kind === 'air') && m.views[0] && o.geoAt) {
        const g0 = o.geoAt(geoB.set(...m.views[0].center));
        const key = g0 ? `${g0.lat.toFixed(2)},${g0.lon.toFixed(2)}` : '';
        if (g0 && key !== airAsked) {
          airAsked = key;
          void siteAirHistory(g0.lat, g0.lon).then((d) => (airDays = d));
        }
      }
      o.hud3d({ items, wx: wxNow, airDays, az: vw?.orient?.az ?? vw?.yaw ?? 0 });
    }
    if (north && f) {
      const cam = o.map.camera;
      geoA.set(...f).project(cam);
      geoB.set(...f).addScaledVector(north, 10).project(cam);
      const dx = geoB.x - geoA.x;
      const dy = (geoB.y - geoA.y) * (cam.top - cam.bottom) / Math.max(cam.right - cam.left, 1e-6);
      // Vue de face : le nord fuit vers l'écran, l'aiguille s'estompe.
      const len = Math.hypot(dx, dy);
      e.needle.style.transform = `rotate(${Math.atan2(dx, dy)}rad)`;
      e.needle.style.opacity = String(Math.min(1, len * 40 + 0.25));
    }
    if (g && performance.now() > copiedUntil) {
      fullCoords = `${g.lat.toFixed(6)}, ${g.lon.toFixed(6)}`;
      const t = `${deg(g.lat, 'N', 'S')} · ${deg(g.lon, 'E', 'O')} · ${Math.round(g.alt)} m`;
      if (e.coords.textContent !== t) e.coords.textContent = t;
    }
  }
  /** Légende de la vue affichée (ou de celle d'arrivée pendant un passage). */
  let legendKey = '';
  function renderLegend(m: UiConfig['map']) {
    const v = m.views[o.map.view];
    const all = o.vectorLayers?.() ?? [];
    const shown = v?.legend ? (v.layers ?? []).map((id) => all.find((l) => l.id === id && !l.hidden)).filter((l) => !!l) : [];
    const key = shown.map((l) => `${l.id}|${l.name}|${l.color}`).join(';');
    if (key === legendKey) return;
    legendKey = key;
    e.legend.innerHTML = shown.map((l) => `<li><i style="background:${esc(l.color)}"></i><span style="color:${esc(l.color)}">${esc(l.name)}</span></li>`).join('');
    e.legend.hidden = !shown.length;
  }
  /** Légende au-dessus des boutons affichés de la barre (sinon le bas de la carte), à droite. */
  function placeLegend() {
    if (e.legend.hidden || !el.contains(e.legend)) return;
    const barTop = o.barTop?.() ?? el.clientHeight - 24;
    const b = `${Math.max(Math.round(el.clientHeight - barTop + 10), 16)}px`;
    if (e.legend.style.bottom !== b) e.legend.style.bottom = b;
  }
  e.coords.addEventListener('click', (ev) => {
    ev.stopPropagation();
    if (!fullCoords) return;
    navigator.clipboard?.writeText(fullCoords).then(
      () => {
        copiedUntil = performance.now() + 1200;
        e.coords.textContent = 'Coordonnées copiées';
      },
      () => {},
    );
  });
  /** Données du lieu (Open-Meteo) : demandées à l'ouverture, au plus tous les quarts d'heure. */
  let hudReq = 0;
  function renderHud() {
    const m = o.ui().map;
    const v0 = m.views[0];
    const g = m.hud && v0 && o.geoAt ? o.geoAt(new Vector3(...v0.center)) : null;
    const req = ++hudReq;
    const fill = (p: HudParts | null) => {
      for (const k of HUD_KEYS) {
        const html = p?.[k] ?? '';
        if (hud[k].innerHTML !== html) hud[k].innerHTML = html;
        hud[k].hidden = !html;
      }
      e.credit.hidden = !p || !HUD_KEYS.some((k) => k !== 'place' && p[k]);
      // Réglage activé carte ouverte (ou réponse après l'apparition) : les éléments se montrent.
      if (p && open && !tl?.isActive()) gsap.to([...hudEls(), e.credit], { autoAlpha: 1, duration: D(0.3) });
    };
    if (!m.hud || !g) {
      wxNow = null;
      return fill(null);
    }
    const blocks = m.hud;
    const name = blocks.place?.trim();
    void Promise.all([siteWeather(g.lat, g.lon), name ? Promise.resolve(name) : sitePlace(g.lat, g.lon)]).then(([d, place]) => {
      if (req !== hudReq) return;
      wxNow = d;
      fill(d ? hudParts(d, blocks, place) : place ? { wx: '', humid: '', place: placeHtml(place), tchart: '', sun: '', wind: '', air: '' } : null);
    });
  }


  let open = false;
  /** Visite mise en pause par l'ouverture de la carte (reprise à la fermeture). */
  let pausedByMap = false;
  let card = -1;

  // ---- Textes, points des œuvres -------------------------------------------------
  function renderTexts() {
    const m = o.ui().map;
    e.title.textContent = m.title;
    e.sub.textContent = m.subtitle;
    e.hint.textContent = m.hint;
  }
  let dots: { el: HTMLButtonElement; pos: Vector3 }[] = [];
  function buildDots() {
    e.dots.innerHTML = '';
    dots = o.works().map((w, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'pv-map__dot';
      b.dataset.work = String(i);
      b.setAttribute('aria-label', w.title);
      applyMarker(b, w.marker, o.design?.());
      e.dots.appendChild(b);
      return { el: b, pos: new Vector3(...w.focus) };
    });
    markDots();
  }
  function markDots() {
    dots.forEach((d, i) => d.el.classList.toggle('is-current', i === card));
  }

  // ---- Encart d'une œuvre ---------------------------------------------------------
  function openCard(i: number) {
    const w = o.works()[i];
    if (!w) return;
    card = i;
    e.cardImg.innerHTML = w.thumbnail ? `<img src="${esc(withBase(mini(w.thumbnail, 'carte')))}" alt="">` : '';
    e.cardImg.style.display = w.thumbnail ? '' : 'none';
    e.cardTitle.textContent = w.title;
    e.cardAuthor.textContent = w.author;
    markDots();
    map.focusOn(dots[i].pos, Math.max(map.zoom, 2.2));
    gsap.fromTo(e.card, { autoAlpha: 0, y: 8 }, { autoAlpha: 1, y: 0, duration: D(0.35), ease: 'power2.out', overwrite: true });
    fadeButtons();
  }
  function closeCard() {
    if (card < 0) return;
    card = -1;
    markDots();
    gsap.to(e.card, { autoAlpha: 0, duration: D(0.2), overwrite: true });
    fadeButtons();
  }
  /** Mobile : l'encart prend la place des boutons du bas. */
  function fadeButtons() {
    const hide = card >= 0 && o.mobile();
    o.hideBar?.(hide);
  }

  // ---- Vues -------------------------------------------------------------------------
  /** Vue choisie : la caméra glisse et pivote jusqu'au point de la vue (transition animée). */
  function selectView(i: number, animate = false) {
    closeCard();
    if (i === map.view && animate) return;
    map.setView(i, animate && map.active && !REDUCED);
    viewBtns.forEach((b, j) => {
      b.classList.toggle('is-current', j === i);
      b.setAttribute('aria-selected', String(j === i));
    });
    o.onView?.(i);
  }

  /** Zone libre de l'écran pour cadrer la vue (hors titres, vignettes et boutons). */
  /**
   * Boîte dans la vue, en positions de mise en page (offset*, sans les glissements GSAP),
   * même rangée dans un compartiment hors de la carte ; null si masquée (display: none).
   */
  const box = (n: HTMLElement) => {
    if (!n.offsetParent || n.offsetHeight <= 0) return null;
    let left = 0;
    let top = 0;
    for (let p: HTMLElement | null = n; p && p !== o.root && o.root.contains(p); p = p.offsetParent as HTMLElement | null) {
      left += p.offsetLeft;
      top += p.offsetTop;
    }
    return { left, top, right: left + n.offsetWidth, bottom: top + n.offsetHeight };
  };
  function measureSafe() {
    // Positions de mise en page (offset*) : indépendantes des glissements animés (GSAP),
    // sinon le cadrage suit l'animation d'entrée et le plan saute de quelques pixels.
    const r = { left: 0, top: 0, width: el.clientWidth, height: el.clientHeight };
    // Titre : seulement dans la moitié haute ; vignettes : à gauche (écran large) ou en bas (mobile).
    const H = r.height;
    const h0 = box(e.head);
    const head = h0 && h0.top < H / 2 ? h0 : { bottom: 0 };
    const v0 = box(e.views);
    // Haut des boutons de la barre (compartiments de la carte), sinon le bas de l'écran.
    const barTop = o.barTop?.() ?? r.height - 24;
    if (o.mobile()) {
      const top = head.bottom - r.top + 12;
      const views = v0 && v0.top > H / 2 ? v0 : { top: Infinity };
      const bottom = Math.min(views.top, barTop) - r.top - 12;
      map.setSafeRect({ left: 16, top, width: r.width - 32, height: Math.max(bottom - top, 50) });
    } else {
      const views = v0 && v0.left + v0.right < r.width ? v0 : { right: 0 };
      const left = views.right - r.left + 40;
      const top = Math.max(head.bottom - r.top + 4, 24);
      const bottom = barTop - r.top - 16;
      map.setSafeRect({ left, top, width: Math.max(r.width - left - 40, 50), height: Math.max(bottom - top, 50) });
    }
  }

  // ---- Zoom et déplacement : souris, molette, pincement -------------------------------
  const pointers = new Map<number, { x: number; y: number }>();
  let moved = 0;
  let pinch = 0;
  let twist = 0;
  /**
   * Glisser qui fait tourner (vue libre), comme la vue extérieure : bouton gauche ou un doigt ;
   * bouton droit (ou Maj / Ctrl + glisser) : déplacement.
   */
  let rotating = false;
  const pos = (ev: PointerEvent) => {
    const r = o.root.getBoundingClientRect();
    return { x: ev.clientX - r.left, y: ev.clientY - r.top };
  };
  /** Gestes pris par le gizmo du back-office (objets 3D) : la carte ne bouge pas. */
  const gizmoPtrs = new Set<number>();
  e.surface.addEventListener('pointerdown', (ev) => {
    if (e.surface.dataset.gizmo) {
      gizmoPtrs.add(ev.pointerId);
      return;
    }
    e.surface.setPointerCapture(ev.pointerId);
    pointers.set(ev.pointerId, pos(ev));
    if (pointers.size === 1) {
      moved = 0;
      rotating = map.free && ev.button === 0 && !ev.ctrlKey && !ev.shiftKey;
    }
    if (pointers.size === 2) {
      pinch = spread();
      twist = angle();
      rotating = false;
    }
    o.hideHand();
  });
  e.surface.addEventListener('contextmenu', (ev) => ev.preventDefault());
  const angle = () => {
    const [a, b] = [...pointers.values()];
    return Math.atan2(b.y - a.y, b.x - a.x);
  };
  const spread = () => {
    const [a, b] = [...pointers.values()];
    return Math.hypot(a.x - b.x, a.y - b.y);
  };
  const mid = () => {
    const [a, b] = [...pointers.values()];
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  };
  e.surface.addEventListener('pointermove', (ev) => {
    const prev = pointers.get(ev.pointerId);
    if (!prev) return;
    if (e.surface.dataset.gizmo === 'drag') {
      pointers.delete(ev.pointerId);
      gizmoPtrs.add(ev.pointerId);
      rotating = false;
      return;
    }
    const p = pos(ev);
    if (pointers.size === 1) {
      if (rotating) map.rotateBy(p.x - prev.x, p.y - prev.y);
      else map.panBy(p.x - prev.x, p.y - prev.y, true);
      moved += Math.hypot(p.x - prev.x, p.y - prev.y);
      pointers.set(ev.pointerId, p);
      return;
    }
    const m0 = mid();
    pointers.set(ev.pointerId, p);
    const m1 = mid();
    const s = spread();
    if (pinch > 0) map.zoomAt(m1.x, m1.y, s / pinch);
    map.panBy(m1.x - m0.x, m1.y - m0.y, true);
    pinch = s;
    // Deux doigts qui tournent : la carte tourne (vue libre).
    const a = angle();
    let da = a - twist;
    if (da > Math.PI) da -= Math.PI * 2;
    if (da < -Math.PI) da += Math.PI * 2;
    if (map.free) map.rotateBy((da * 180) / Math.PI / 0.3, 0);
    twist = a;
    moved += 10;
  });
  const up = (ev: PointerEvent) => {
    if (gizmoPtrs.delete(ev.pointerId)) return;
    pointers.delete(ev.pointerId);
    if (pointers.size < 2) pinch = 0;
    // Simple clic sur la carte : ferme l'encart, sinon la vue glisse vers l'endroit cliqué.
    if (pointers.size === 0 && moved < 5 && !o.dropping?.()) {
      if (card >= 0) closeCard();
      else {
        const p = pos(ev);
        map.focusAt(p.x, p.y);
      }
    }
    if (pointers.size === 0) rotating = false;
  };
  e.surface.addEventListener('pointerup', up);
  e.surface.addEventListener('pointercancel', up);
  e.surface.addEventListener(
    'wheel',
    (ev) => {
      ev.preventDefault();
      const p = { x: ev.clientX - o.root.getBoundingClientRect().left, y: ev.clientY - o.root.getBoundingClientRect().top };
      map.zoomAt(p.x, p.y, Math.exp(-ev.deltaY * (ev.ctrlKey ? 0.01 : 0.0015)));
      o.hideHand();
    },
    { passive: false },
  );
  e.surface.addEventListener('dblclick', (ev) => {
    if (map.clickBlocked) return;
    const p = pos(ev as unknown as PointerEvent);
    // Le premier clic a déjà centré l'endroit visé : on zoome sur le centre de la vue.
    const r = map.safeCenter();
    if (r) map.zoomAt(r.x, r.y, 2);
    else map.zoomAt(p.x, p.y, 2);
  });

  function onClick(ev: MouseEvent) {
    const t = ev.target as HTMLElement;
    const dot = t.closest<HTMLElement>('.pv-map__dot');
    if (dot) return openCard(Number(dot.dataset.work));
    const v = t.closest<HTMLElement>('[data-view]');
    if (v) return selectView(Number(v.dataset.view), true);
    const act = t.closest<HTMLElement>('[data-map]')?.dataset.map;
    if (act === 'neutral' && o.time) {
      o.time.setNeutral(!o.time.neutral());
      syncTime();
    } else if (act === 'card-close') closeCard();
    else if (act === 'go' && card >= 0) {
      const i = card;
      // La pause posée par la carte est levée : la caméra part vers l'œuvre.
      close();
      o.goToWork(i);
    }
  }
  el.addEventListener('click', onClick);
  // Vignettes et heure rangées dans un compartiment (hors de la carte) : mêmes actions.
  for (const n of [e.views, time.box]) n.addEventListener('click', (ev) => !el.contains(n) && onClick(ev));
  // ---- Ouverture / fermeture -------------------------------------------------------
  let tl: gsap.core.Timeline | null = null;
  function openMap(view = 0) {
    if (open) return selectView(view, true);
    open = true;
    renderTexts();
    renderHud();
    if (!geoLoop) geoLoop = requestAnimationFrame(geoTick);
    buildDots();
    buildViews();
    // Visite : on rend la main au parcours puis on met en pause le temps de la carte.
    pausedByMap = false;
    if (tour.active) {
      if (tour.status().userControl) tour.resume();
      if (!tour.manualPaused) {
        tour.togglePause();
        pausedByMap = true;
      }
    }
    syncTime();
    e.bg.style.background = o.ui().map.background;
    o.onToggle(true);
    tl?.kill();
    gsap.set(el, { autoAlpha: 1 });
    gsap.set(chrome(), { autoAlpha: 0 });
    // 1. Le fond gris glisse sur la vue 3D ; 2. la carte 3D apparaît en fondu dessous.
    tl = gsap
      .timeline()
      .fromTo(e.bg, { xPercent: -100, autoAlpha: 1 }, { xPercent: 0, duration: D(0.6), ease: 'power3.inOut' })
      .add(() => {
        map.open(view);
        selectView(view);
        measureSafe();
        map.update(1);
        lastMobile = o.mobile();
        // Vignettes rendues après une image (programmes de rendu prêts).
        requestAnimationFrame(renderThumbs);
        o.showHand(true, 2);
      })
      .to(e.bg, { autoAlpha: 0, duration: D(0.55), ease: 'power1.inOut' })
      .fromTo(
        [e.head, ...hudEls(), e.credit, e.geo, ...geoOut(), e.legend, e.views, e.dots],
        { autoAlpha: 0, y: 12 },
        { autoAlpha: 1, y: 0, duration: D(0.5), ease: 'power2.out', stagger: D(0.05), clearProps: 'transform' },
        '<0.1',
      )
      .add(fadeButtons);
  }
  function renderThumbs() {
    try {
      map.thumbnails(canvases);
    } catch (err) {
      console.warn('[carte] vignettes indisponibles', err);
    }
  }
  /** `resume` : relance la visite mise en pause par la carte. */
  function close(resume = true) {
    if (!open) return;
    open = false;
    closeCard();
    o.hideHand();
    if (resume && pausedByMap && tour.active && tour.manualPaused) tour.togglePause();
    pausedByMap = false;
    tl?.kill();
    // 1. La carte 3D s'efface dans le fond gris ; 2. le fond glisse et découvre la visite.
    tl = gsap
      .timeline()
      .to(chrome(), { autoAlpha: 0, duration: D(0.2), ease: 'power2.in' })
      .fromTo(e.bg, { xPercent: 0, autoAlpha: 0 }, { autoAlpha: 1, duration: D(0.4), ease: 'power1.inOut' }, '<')
      .add(() => {
        map.close();
        o.onToggle(false);
      })
      .to(e.bg, { xPercent: 100, duration: D(0.6), ease: 'power3.inOut' })
      .set(el, { autoAlpha: 0 });
  }

  // ---- Chaque image -------------------------------------------------------------------
  let measureT = 0;
  let lastMobile = false;
  const tmp = new Vector3();
  function update(dt: number) {
    if (!open || !map.active) return;
    if (o.mobile() !== lastMobile) {
      lastMobile = o.mobile();
      map.refresh();
      map.setView(map.view);
      measureSafe();
      requestAnimationFrame(renderThumbs);
      fadeButtons();
    }
    measureT += dt;
    if (measureT > 0.5) {
      measureT = 0;
      measureSafe();
    }
    // Points des œuvres et encart suivent la vue (zoom, déplacement).
    let cardPos: { x: number; y: number } | null = null;
    dots.forEach((d, i) => {
      const p = map.dotsShown ? map.project(d.pos, tmp) : null;
      d.el.style.visibility = p ? '' : 'hidden';
      if (p) d.el.style.transform = `translate(${p.x}px, ${p.y}px)`;
      if (i === card) cardPos = p;
    });
    if (card >= 0 && !o.mobile()) placeCard(cardPos);
  }
  function placeCard(p: { x: number; y: number } | null) {
    if (!p) return;
    const W = o.root.clientWidth;
    const H = o.root.clientHeight;
    const cw = e.card.offsetWidth;
    const ch = e.card.offsetHeight;
    const right = p.x + 24 + cw < W - 16;
    const x = right ? p.x + 24 : p.x - 24 - cw;
    const y = Math.min(Math.max(p.y - ch / 2, 16), H - ch - 16);
    e.card.style.left = `${x}px`;
    e.card.style.top = `${y}px`;
  }

  /** « Lancer / Retour à la visite » (barre de la carte) : ferme la carte, lance la visite. */
  function back() {
    const was = tour.active;
    close();
    if (!was) tour.start(0);
  }
  return {
    /** Éléments rangeables dans les compartiments de la barre de la carte. */
    pieces: { maptitle: e.head, ...hud, compass: e.compass, coords: e.coords, legend: e.legend, views: e.views, time: time.box } as Record<string, HTMLElement>,
    open: openMap,
    back,
    close,
    get isOpen() {
      return open;
    },
    /** Vue affichée (ou la dernière). */
    get view() {
      return map.view;
    },
    update,
    /** Réglages ou œuvres modifiés (back-office). */
    refresh() {
      if (!open) return;
      renderTexts();
      renderHud();
      buildDots();
      const current = map.view;
      buildViews();
      viewBtns.forEach((b, j) => b.classList.toggle('is-current', j === current));
      map.refresh();
      requestAnimationFrame(renderThumbs);
    },
    onKey(ev: KeyboardEvent) {
      if (!open) return false;
      if (ev.key === 'Escape') {
        if (card >= 0) closeCard();
        else close();
        return true;
      }
      if (ev.key === '+' || ev.key === '=') map.zoomAt(o.root.clientWidth / 2, o.root.clientHeight / 2, 1.4);
      else if (ev.key === '-') map.zoomAt(o.root.clientWidth / 2, o.root.clientHeight / 2, 1 / 1.4);
      else return false;
      return true;
    },
    dispose() {
      gsap.killTweensOf(el.querySelectorAll('*'));
      el.remove();
    },
  };
}

export type MapUi = ReturnType<typeof createMapUi>;
