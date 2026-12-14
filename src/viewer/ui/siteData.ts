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

/** Réglages des blocs du HUD (faux : bloc retiré). */
export interface HudBlocks {
  weather?: false;
  chart?: false;
  wind?: false;
  sun?: false;
  air?: false;
}

const fmt = (v: number, d = 0) => v.toLocaleString('fr-FR', { maximumFractionDigits: d, minimumFractionDigits: d });
const hm = (mins: number) => `${String(Math.floor(mins / 60) % 24).padStart(2, '0')}:${String(Math.floor(mins % 60)).padStart(2, '0')}`;
const toMin = (s: string) => {
  const [h, m] = s.split(':').map(Number);
  return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : NaN;
};

/** HUD des données du lieu (HTML) : graphiques en SVG, sans bibliothèque. */
export function hudHtml(d: SiteWeather, b: HudBlocks): string {
  // Heure locale du lieu (décalage du service), quelle que soit l'heure du visiteur.
  const local = new Date(Date.now() + d.utcOffset * 1000);
  const now = local.getUTCHours() * 60 + local.getUTCMinutes();
  const parts: string[] = [];
  if (b.weather !== false) {
    parts.push(`<section class="pv-hud__wx">
      <strong class="pv-hud__temp">${fmt(d.temp)}<small>°C</small></strong>
      <span class="pv-hud__sky">${skyLabel(d.code, d.isDay)}<br><small>Humidité ${fmt(d.humidity)} % · ${hm(now)}</small></span>
    </section>`);
  }
  if (b.chart !== false && d.hours.length > 1) {
    const W = 196, H = 40, P = 3;
    const lo = Math.min(...d.hours), hi = Math.max(...d.hours);
    const span = Math.max(hi - lo, 1);
    const x = (i: number) => P + (i / (d.hours.length - 1)) * (W - 2 * P);
    const y = (t: number) => H - P - ((t - lo) / span) * (H - 2 * P);
    const pts = d.hours.map((t, i) => `${x(i).toFixed(1)},${y(t).toFixed(1)}`).join(' ');
    const ci = Math.min(d.hour, d.hours.length - 1);
    parts.push(`<section class="pv-hud__chart">
      <span class="pv-hud__lbl">Températures du jour <small>${fmt(lo)}° → ${fmt(hi)}°</small></span>
      <svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" aria-hidden="true">
        <polygon points="${P},${H - P} ${pts} ${W - P},${H - P}" fill="currentColor" opacity=".14"/>
        <polyline points="${pts}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>
        <line x1="${x(ci).toFixed(1)}" x2="${x(ci).toFixed(1)}" y1="${P}" y2="${H - P}" stroke="currentColor" stroke-dasharray="2 2" opacity=".5"/>
        <circle cx="${x(ci).toFixed(1)}" cy="${y(d.hours[ci]).toFixed(1)}" r="3" fill="#ffb347"/>
      </svg>
    </section>`);
  }
  const row: string[] = [];
  if (b.wind !== false) {
    // La flèche indique où va le vent (il vient de `windDir`).
    row.push(`<section class="pv-hud__wind">
      <svg viewBox="-30 -30 60 60" width="56" height="56" aria-hidden="true">
        <circle r="26" fill="none" stroke="currentColor" opacity=".35"/>
        <text y="-17" text-anchor="middle" font-size="9" font-weight="700" fill="currentColor">N</text>
        <g transform="rotate(${(d.windDir + 180) % 360})"><path d="M0,-15 L6,6 L0,2 L-6,6 Z" fill="#7cc6ff"/></g>
      </svg>
      <span><b>${fmt(d.wind)}</b> km/h<br><small>vent de ${windFrom(d.windDir)}</small></span>
    </section>`);
  }
  if (b.sun !== false) {
    const r = toMin(d.sunrise), s = toMin(d.sunset);
    if (Number.isFinite(r) && Number.isFinite(s) && s > r) {
      const k = Math.min(Math.max((now - r) / (s - r), 0), 1);
      const a = Math.PI * (1 - k);
      const up = now >= r && now <= s;
      row.push(`<section class="pv-hud__sun">
        <svg viewBox="0 0 80 40" width="80" height="40" aria-hidden="true">
          <path d="M6,36 A34,34 0 0 1 74,36" fill="none" stroke="currentColor" stroke-dasharray="2 3" opacity=".45"/>
          <line x1="2" x2="78" y1="36" y2="36" stroke="currentColor" opacity=".3"/>
          <circle cx="${(40 + 34 * Math.cos(a)).toFixed(1)}" cy="${(36 - 34 * Math.sin(a)).toFixed(1)}" r="4.5" fill="${up ? '#ffc94a' : '#8a93a6'}"/>
        </svg>
        <small>↑ ${d.sunrise} · ↓ ${d.sunset}</small>
      </section>`);
    }
  }
  if (row.length) parts.push(`<div class="pv-hud__row">${row.join('')}</div>`);
  if (b.air !== false && d.aqi !== null) {
    const lv = aqiLevel(d.aqi);
    const seg = ['#50c878', '#9acd32', '#f0c419', '#f08a24', '#e8452c', '#9b2fae'];
    const extra = [d.pm25 !== null ? `PM2,5 ${fmt(d.pm25)}` : '', d.pm10 !== null ? `PM10 ${fmt(d.pm10)}` : '', d.ozone !== null ? `O₃ ${fmt(d.ozone)}` : '']
      .filter(Boolean)
      .join(' · ');
    parts.push(`<section class="pv-hud__air">
      <span class="pv-hud__lbl">Qualité de l'air <b style="color:${lv.color}">${lv.label}</b> <small>${fmt(d.aqi)}</small></span>
      <svg viewBox="0 0 120 8" width="100%" height="8" preserveAspectRatio="none" aria-hidden="true">
        ${seg.map((c, i) => `<rect x="${i * 20}" y="1" width="19.4" height="6" rx="1.5" fill="${c}"/>`).join('')}
        <rect x="${(Math.min(d.aqi, 119) - 0.8).toFixed(1)}" y="0" width="1.6" height="8" fill="#fff"/>
      </svg>
      ${extra ? `<small>${extra} µg/m³</small>` : ''}
    </section>`);
  }
  if (!parts.length) return '';
  parts.push(`<a class="pv-hud__src" href="https://open-meteo.com/" target="_blank" rel="noopener">Données : Open-Meteo (CC BY 4.0)</a>`);
  return parts.join('');
}
