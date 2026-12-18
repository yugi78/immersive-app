/**
 * DONNÉES DU LIEU (carte) : météo, vent, soleil et qualité de l'air en direct, depuis
 * Open-Meteo (gratuit, sans clé ; données sous licence CC BY 4.0). C'est le navigateur du
 * visiteur qui interroge le service, avec les coordonnées du lieu — jamais les siennes.
 * Réponses gardées 15 minutes en mémoire ; en cas d'échec, le HUD reste vide, sans erreur.
 */

export interface SiteWeather {
  /** Décalage de l'heure locale du lieu (s). */
  utcOffset: number;
  temp: number;
  humidity: number;
  code: number;
  isDay: boolean;
  wind: number;
  windDir: number;
  radiation: number;
  /** Températures heure par heure du jour (24 valeurs) et heure courante (0–23). */
  hours: number[];
  hour: number;
  sunrise: string;
  sunset: string;
  /** Qualité de l'air (indice européen 0–100+, particules, ozone), ou null. */
  aqi: number | null;
  pm25: number | null;
  pm10: number | null;
  ozone: number | null;
}

const TTL = 15 * 60 * 1000;
let cache: { key: string; at: number; data: Promise<SiteWeather | null> } | null = null;

const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Météo et air au point (lat, lon), arrondi à 0,01° (≈ 1 km) : rien de plus précis n'est envoyé. */
export function siteWeather(lat: number, lon: number): Promise<SiteWeather | null> {
  const la = Math.round(lat * 100) / 100;
  const lo = Math.round(lon * 100) / 100;
  const key = `${la},${lo}`;
  if (cache && cache.key === key && Date.now() - cache.at < TTL) return cache.data;
  const q = `latitude=${la}&longitude=${lo}&timezone=auto`;
  const data = (async () => {
    try {
      const [w, a] = await Promise.all([
        fetch(
          `https://api.open-meteo.com/v1/forecast?${q}&forecast_days=1&current=temperature_2m,relative_humidity_2m,weather_code,is_day,wind_speed_10m,wind_direction_10m,shortwave_radiation&hourly=temperature_2m&daily=sunrise,sunset`,
        ).then((r) => (r.ok ? r.json() : null)),
        fetch(`https://air-quality-api.open-meteo.com/v1/air-quality?${q}&forecast_days=1&hourly=european_aqi,pm2_5,pm10,ozone`)
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null),
      ]);
      const c = w?.current;
      if (!c) return null;
      const hour = Number(String(c.time).slice(11, 13)) || 0;
      // Air : valeur de l'heure courante (la valeur « actuelle » du service est parfois vide).
      const ah = a?.hourly;
      const at = (k: string) => n(ah?.[k]?.[hour]);
      // Toutes les valeurs à zéro : mesures absentes (de vraies particules ne valent jamais 0).
      const airVoid = !at('european_aqi') && !at('pm2_5') && !at('pm10') && !at('ozone');
      return {
        utcOffset: n(w.utc_offset_seconds) ?? 0,
        temp: n(c.temperature_2m) ?? 0,
        humidity: n(c.relative_humidity_2m) ?? 0,
        code: n(c.weather_code) ?? 0,
        isDay: c.is_day === 1,
        wind: n(c.wind_speed_10m) ?? 0,
        windDir: n(c.wind_direction_10m) ?? 0,
        radiation: n(c.shortwave_radiation) ?? 0,
        hours: (w.hourly?.temperature_2m ?? []).map((x: unknown) => n(x) ?? 0).slice(0, 24),
        hour,
        sunrise: String(w.daily?.sunrise?.[0] ?? '').slice(11, 16),
        sunset: String(w.daily?.sunset?.[0] ?? '').slice(11, 16),
        aqi: airVoid ? null : at('european_aqi'),
        pm25: airVoid ? null : at('pm2_5'),
        pm10: airVoid ? null : at('pm10'),
        ozone: airVoid ? null : at('ozone'),
      } satisfies SiteWeather;
    } catch {
      return null;
    }
  })();
  cache = { key, at: Date.now(), data };
  // Échec : réessai possible à la prochaine ouverture.
  void data.then((d) => {
    if (!d && cache?.data === data) cache = null;
  });
  return data;
}

/** Qualité de l'air d'un jour (indice européen, moyenne de la journée). */
export interface AirDay {
  date: string;
  aqi: number;
}
let airCache: { key: string; at: number; data: Promise<AirDay[] | null> } | null = null;
/** Qualité de l'air des 92 derniers jours (l'historique d'Open-Meteo), au point arrondi à 0,01°. */
export function siteAirHistory(lat: number, lon: number): Promise<AirDay[] | null> {
  const key = `${Math.round(lat * 100) / 100},${Math.round(lon * 100) / 100}`;
  if (airCache && airCache.key === key && Date.now() - airCache.at < 60 * 60 * 1000) return airCache.data;
  const [la, lo] = key.split(',');
  const data = fetch(`https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${la}&longitude=${lo}&timezone=auto&past_days=92&forecast_days=1&hourly=european_aqi`)
    .then((r) => (r.ok ? r.json() : null))
    .then((j) => {
      const t: string[] = j?.hourly?.time ?? [];
      const a: unknown[] = j?.hourly?.european_aqi ?? [];
      const days = new Map<string, number[]>();
      t.forEach((s, i) => {
        const v = n(a[i]);
        if (v === null) return;
        const d = s.slice(0, 10);
        (days.get(d) ?? days.set(d, []).get(d)!).push(v);
      });
      const out = [...days].map(([date, v]) => ({ date, aqi: v.reduce((x, y) => x + y, 0) / v.length }));
      return out.length > 1 ? out : null;
    })
    .catch(() => null);
  airCache = { key, at: Date.now(), data };
  void data.then((d) => {
    if (!d && airCache?.data === data) airCache = null;
  });
  return data;
}

/** Ciel d'après le code météo de l'OMM. */
export function skyLabel(code: number, day: boolean) {
  if (code === 0) return day ? 'Ensoleillé' : 'Nuit claire';
  if (code <= 2) return 'Peu nuageux';
  if (code === 3) return 'Couvert';
  if (code <= 48) return 'Brouillard';
  if (code <= 57) return 'Bruine';
  if (code <= 67) return 'Pluie';
  if (code <= 77) return 'Neige';
  if (code <= 82) return 'Averses';
  if (code <= 86) return 'Averses de neige';
  return 'Orage';
}

/** Indice européen de qualité de l'air : libellé et couleur. */
export function aqiLevel(v: number) {
  if (v <= 20) return { label: 'Bonne', color: '#50c878' };
  if (v <= 40) return { label: 'Correcte', color: '#9acd32' };
  if (v <= 60) return { label: 'Moyenne', color: '#f0c419' };
  if (v <= 80) return { label: 'Médiocre', color: '#f08a24' };
  if (v <= 100) return { label: 'Mauvaise', color: '#e8452c' };
  return { label: 'Très mauvaise', color: '#9b2fae' };
}

const DIRS = ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'];
export const windFrom = (deg: number) => DIRS[Math.round((((deg % 360) + 360) % 360) / 45) % 8];

/** Réglages des blocs du HUD (faux : bloc retiré) et nom du lieu (vide : la commune). */
export interface HudBlocks {
  weather?: false;
  chart?: false;
  wind?: false;
  sun?: false;
  air?: false;
  place?: string;
}

const fmt = (v: number, d = 0) => v.toLocaleString('fr-FR', { maximumFractionDigits: d, minimumFractionDigits: d });
const hm = (mins: number) => `${String(Math.floor(mins / 60) % 24).padStart(2, '0')}:${String(Math.floor(mins % 60)).padStart(2, '0')}`;
const toMin = (s: string) => {
  const [h, m] = s.split(':').map(Number);
  return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : NaN;
};
const escH = (t: string) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

let placeCache: { key: string; data: Promise<string> } | null = null;
/**
 * Commune du lieu (API Découpage administratif de l'État, France seulement), au point arrondi à 0,01° ;
 * vide si le service ne répond pas.
 */
export function sitePlace(lat: number, lon: number): Promise<string> {
  const key = `${Math.round(lat * 100) / 100},${Math.round(lon * 100) / 100}`;
  if (placeCache?.key === key) return placeCache.data;
  const [la, lo] = key.split(',');
  const data = fetch(`https://geo.api.gouv.fr/communes?lat=${la}&lon=${lo}&fields=nom&format=json`)
    .then((r) => (r.ok ? r.json() : null))
    .then((j) => String(j?.[0]?.nom ?? ''))
    .catch(() => '');
  placeCache = { key, data };
  return data;
}

/** Petites icônes du HUD (traits blancs). */
const ICO = {
  drop: '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M8 1.8C8 1.8 3.4 7.2 3.4 10.1a4.6 4.6 0 0 0 9.2 0C12.6 7.2 8 1.8 8 1.8Z" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>',
  pin: '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M8 14.5s4.6-4.3 4.6-7.8a4.6 4.6 0 0 0-9.2 0C3.4 10.2 8 14.5 8 14.5Z" fill="none" stroke="currentColor" stroke-width="1.4"/><circle cx="8" cy="6.7" r="1.7" fill="currentColor"/></svg>',
  cloud: '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M4.6 12.5h7a2.9 2.9 0 0 0 .3-5.8A4 4 0 0 0 4.3 7.4a2.6 2.6 0 0 0 .3 5.1Z" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>',
  sun: '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><circle cx="8" cy="8" r="3" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M8 1.5v1.8M8 12.7v1.8M1.5 8h1.8M12.7 8h1.8M3.4 3.4l1.3 1.3M11.3 11.3l1.3 1.3M3.4 12.6l1.3-1.3M11.3 4.7l1.3-1.3" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>',
  moon: '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M11.8 10.4A5.2 5.2 0 0 1 5.6 4.2a5.2 5.2 0 1 0 6.2 6.2Z" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>',
};

/** Nom du lieu, précédé d'un repère. */
export const placeHtml = (place: string) => (place ? `${ICO.pin}<span>${escH(place)}</span>` : '');

/** Contenu HTML de chaque élément des données du lieu (vide : rien à montrer). */
export interface HudParts {
  wx: string;
  humid: string;
  place: string;
  tchart: string;
  sun: string;
  wind: string;
  air: string;
}

/** Données du lieu, un élément à la fois (SVG, sans bibliothèque), en surimpression blanche. */
export function hudParts(d: SiteWeather, b: HudBlocks, place: string): HudParts {
  // Heure locale du lieu (décalage du service), quelle que soit l'heure du visiteur.
  const local = new Date(Date.now() + d.utcOffset * 1000);
  const now = local.getUTCHours() * 60 + local.getUTCMinutes();
  const out: HudParts = { wx: '', humid: '', place: '', tchart: '', sun: '', wind: '', air: '' };
  if (b.weather !== false) {
    const sky = skyLabel(d.code, d.isDay);
    const ico = d.code === 0 ? (d.isDay ? ICO.sun : ICO.moon) : ICO.cloud;
    out.wx = `<strong class="pv-mhud__temp">${fmt(d.temp)}<small>°C</small></strong><span class="pv-mhud__sky">${ico}${sky}</span>`;
    out.humid = `${ICO.drop}<span><b>${fmt(d.humidity)} %</b> · ${hm(now)}</span>`;
  }
  out.place = placeHtml(place);
  if (b.chart !== false && d.hours.length > 1) {
    const W = 240, H = 46, P = 4, T = 12;
    const lo = Math.min(...d.hours), hi = Math.max(...d.hours);
    const span = Math.max(hi - lo, 1);
    const n = d.hours.length - 1;
    const x = (i: number) => P + (i / n) * (W - 2 * P);
    const y = (t: number) => T + (H - T - P) - ((t - lo) / span) * (H - T - P - 2);
    const pts = d.hours.map((t, i) => `${x(i).toFixed(1)},${y(t).toFixed(1)}`).join(' ');
    const ci = Math.min(d.hour + (now % 60) / 60, n);
    const cy = y(d.hours[Math.floor(ci)] + (d.hours[Math.min(Math.ceil(ci), n)] - d.hours[Math.floor(ci)]) * (ci % 1));
    const ticks = [0, 6, 12, 18].map((h) => `<text x="${x(h).toFixed(1)}" y="8" text-anchor="middle">${h}<tspan font-size="6.5" dx="0.5">h</tspan></text><line x1="${x(h).toFixed(1)}" x2="${x(h).toFixed(1)}" y1="${T - 2}" y2="${H - P}" stroke="currentColor" opacity=".18"/>`).join('');
    out.tchart = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" aria-hidden="true">${ticks}<text x="${(W - P).toFixed(1)}" y="8" text-anchor="end">24<tspan font-size="6.5" dx="0.5">h</tspan></text>
      <polyline points="${pts}" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" stroke-linecap="round"/>
      <circle cx="${x(ci).toFixed(1)}" cy="${cy.toFixed(1)}" r="3.4" fill="#ffb347"/></svg><small>${fmt(lo)}° → ${fmt(hi)}°</small>`;
  }
  if (b.sun !== false) {
    const r = toMin(d.sunrise), s = toMin(d.sunset);
    if (Number.isFinite(r) && Number.isFinite(s) && s > r) {
      const day = now >= r && now <= s;
      // Jour : du lever au coucher ; nuit : la lune, du coucher au lever suivant.
      const a0 = day ? r : s, a1 = day ? s : r + 24 * 60;
      const t = day ? now : now < r ? now + 24 * 60 : now;
      const k = Math.min(Math.max((t - a0) / (a1 - a0), 0), 1);
      const ang = Math.PI * (1 - k);
      const cx = 60 + 46 * Math.cos(ang), cy = 52 - 46 * Math.sin(ang);
      out.sun = `<svg viewBox="0 0 120 58" width="120" height="58" aria-hidden="true">
        <path d="M14,52 A46,46 0 0 1 106,52" fill="none" stroke="currentColor" stroke-width="1.2" opacity=".8"/>
        <path d="M14,52 A46,46 0 0 1 ${cx.toFixed(1)},${cy.toFixed(1)}" fill="none" stroke="currentColor" stroke-width="2.2"/>
        <line x1="4" x2="116" y1="52" y2="52" stroke="currentColor" opacity=".45"/>
        ${day ? `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="5" fill="#ffc94a"/>` : `<g transform="translate(${cx.toFixed(1)},${cy.toFixed(1)})"><circle r="5" fill="#e8ecf5"/><circle cx="2.6" cy="-1.8" r="4.4" fill="rgba(20,22,28,.9)"/></g>`}
      </svg><span class="pv-mhud__ends"><small>${day ? `↑ ${d.sunrise}` : `↓ ${d.sunset}`}</small><small>${day ? `↓ ${d.sunset}` : `↑ ${d.sunrise}`}</small></span>`;
    }
  }
  if (b.wind !== false) {
    // La flèche indique où va le vent (il vient de `windDir`).
    out.wind = `<svg viewBox="-12 -12 24 24" width="22" height="22" aria-hidden="true"><g transform="rotate(${(d.windDir + 180) % 360})"><path d="M0,-9 L5,6 L0,3 L-5,6 Z" fill="#7cc6ff"/></g></svg><span><b>${fmt(d.wind)}</b> km/h · vent de ${windFrom(d.windDir)}</span>`;
  }
  if (b.air !== false && d.aqi !== null) {
    const lv = aqiLevel(d.aqi);
    const seg = ['#50c878', '#9acd32', '#f0c419', '#f08a24', '#e8452c', '#9b2fae'];
    out.air = `<span>Air <b style="color:${lv.color}">${lv.label}</b> <small>${fmt(d.aqi)}</small></span>
      <svg viewBox="0 0 120 6" width="120" height="6" preserveAspectRatio="none" aria-hidden="true">
        ${seg.map((c, i) => `<rect x="${i * 20}" y="1" width="19.4" height="4" rx="1.5" fill="${c}"/>`).join('')}
        <rect x="${(Math.min(d.aqi, 119) - 0.8).toFixed(1)}" y="0" width="1.6" height="6" fill="#fff"/>
      </svg>`;
  }
  return out;
}
