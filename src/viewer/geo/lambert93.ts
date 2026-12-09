/**
 * LAMBERT 93 (EPSG:2154, RGF93 / ellipsoïde GRS80) ↔ longitude / latitude (degrés).
 * Formules de l'IGN (notes ALG0001 à ALG0004). Le RGF93 et le WGS84 se confondent au
 * mètre près : les coordonnées GPS et celles des services de l'IGN s'utilisent telles quelles.
 */

const E = 0.0818191910428158; // excentricité GRS80
const A = 6378137; // demi-grand axe
const N = 0.725607765053267; // exposant de la projection
const C = 11754255.426096; // constante de la projection
const XS = 700000;
const YS = 12655612.049876;
const LON0 = (3 * Math.PI) / 180;

const isoLat = (phi: number) => {
  const s = E * Math.sin(phi);
  return Math.log(Math.tan(Math.PI / 4 + phi / 2) * ((1 - s) / (1 + s)) ** (E / 2));
};

/** Longitude, latitude (degrés) → Lambert 93 [X (Est), Y (Nord)] en mètres. */
export function toLambert93(lon: number, lat: number): [number, number] {
  const phi = (lat * Math.PI) / 180;
  const r = C * Math.exp(-N * isoLat(phi));
  const g = N * ((lon * Math.PI) / 180 - LON0);
  return [XS + r * Math.sin(g), YS - r * Math.cos(g)];
}

/** Lambert 93 [X, Y] → [longitude, latitude] en degrés. */
export function fromLambert93(x: number, y: number): [number, number] {
  const dx = x - XS;
  const dy = y - YS;
  const r = Math.hypot(dx, dy);
  const g = Math.atan(dx / -dy);
  const lon = LON0 + g / N;
  const li = -Math.log(Math.abs(r / C)) / N;
  let phi = 2 * Math.atan(Math.exp(li)) - Math.PI / 2;
  for (let i = 0; i < 20; i++) {
    const s = E * Math.sin(phi);
    const next = 2 * Math.atan(((1 + s) / (1 - s)) ** (E / 2) * Math.exp(li)) - Math.PI / 2;
    if (Math.abs(next - phi) < 1e-12) {
      phi = next;
      break;
    }
    phi = next;
  }
  return [(lon * 180) / Math.PI, (phi * 180) / Math.PI];
}

/**
 * Facteur d'échelle de la projection à une latitude : une longueur de 1 m sur le terrain
 * (sur l'ellipsoïde) mesure `k` mètres en coordonnées Lambert 93 (de −1 à +3 mm/m en France).
 */
export function lambert93Scale(lat: number): number {
  const phi = (lat * Math.PI) / 180;
  const s = Math.sin(phi);
  const nu = A / Math.sqrt(1 - E * E * s * s);
  const r = C * Math.exp(-N * isoLat(phi));
  return (N * r) / (nu * Math.cos(phi));
}
