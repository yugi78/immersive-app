import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  DoubleSide,
  Group,
  Line,
  LineBasicMaterial,
  Mesh,
  MeshBasicMaterial,
  NormalBlending,
  Object3D,
  PlaneGeometry,
  SRGBColorSpace,
  ShaderMaterial,
  Sprite,
  SpriteMaterial,
  Vector3,
  type Box3,
  type OrthographicCamera,
  type Scene,
} from 'three';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { MAP3D_SIZE, type Map3dItem } from '../config/map3d';
import type { Vec3 } from '../config/types';
import { aqiLevel, windFrom, type AirDay, type SiteWeather } from '../ui/siteData';

/** Objets 3D de la vue affichée (déjà filtrés : appareil, données) et données du lieu. */
export interface Hud3dState {
  items: Map3dItem[];
  wx: SiteWeather | null;
  airDays: AirDay[] | null;
  /** Azimut de départ de la vue (degrés) : orientation d'origine de la courbe de l'air. */
  az: number;
}
/** Gizmo du back-office : déplacer, tourner ou redimensionner un objet. */
export type Gizmo3dMode = 'translate' | 'rotate' | 'scale';
export interface Gizmo3dPatch {
  pos?: Vec3;
  rot?: Vec3;
  size?: number;
}

const OFF: Hud3dState = { items: [], wx: null, airDays: null, az: 0 };
const MONTHS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
/** Hauteur de la courbe de l'air, pour une largeur de 1. */
const AIR_H = 0.24;
const r2 = (v: number) => Math.round(v * 100) / 100;

/** Boussole minimaliste vue de dessus : anneau fin, aiguille à pointe nord rouge. */
function compassTexture() {
  const S = 128;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d')!;
  const m = S / 2;
  g.fillStyle = 'rgba(10,11,14,0.55)';
  g.beginPath();
  g.arc(m, m, m - 3, 0, Math.PI * 2);
  g.fill();
  g.strokeStyle = 'rgba(255,255,255,0.9)';
  g.lineWidth = 3;
  g.beginPath();
  g.arc(m, m, m - 4, 0, Math.PI * 2);
  g.stroke();
  g.fillStyle = '#ff3b2f';
  g.beginPath();
  g.moveTo(m, 14);
  g.lineTo(m + 9, m);
  g.lineTo(m - 9, m);
  g.closePath();
  g.fill();
  g.fillStyle = '#ffffff';
  g.beginPath();
  g.moveTo(m, S - 14);
  g.lineTo(m + 9, m);
  g.lineTo(m - 9, m);
  g.closePath();
  g.fill();
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

const STREAKS = 110;
const windVert = /* glsl */ `
attribute vec2 aCorner;
attribute vec3 aSeed;
uniform float uTime, uSpeed, uR, uLen, uWidth, uLift;
uniform vec2 uDir;
uniform vec3 uCenter;
varying float vAlong;
varying float vEdge;
void main() {
  vec2 d = uDir;
  vec2 n = vec2(-d.y, d.x);
  float span = 2.0 * uR;
  float L = uLen * (0.55 + 0.9 * aSeed.z);
  float u = mod(aSeed.y * span + uTime * uSpeed * (0.75 + 0.5 * aSeed.z), span) - uR;
  float v = (aSeed.x * 2.0 - 1.0) * uR;
  float along = u - L * (1.0 - aCorner.x);
  vec2 xz = uCenter.xz + d * along + n * (v + aCorner.y * uWidth);
  vec3 p = vec3(xz.x, uCenter.y + (aSeed.z - 0.5) * uLift, xz.y);
  vAlong = aCorner.x;
  vEdge = 1.0 - smoothstep(0.7, 1.0, length(vec2(u, v)) / uR);
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}`;
const windFrag = /* glsl */ `
uniform vec3 uColor;
uniform float uOpacity;
varying float vAlong;
varying float vEdge;
void main() {
  gl_FragColor = vec4(uColor, uOpacity * vAlong * vAlong * vEdge);
}`;

/** Texte (morceaux de couleur) → plan de hauteur 1, de la largeur du texte, lisible des deux côtés. */
function textPlane(parts: { t: string; color: string; bold?: boolean }[]) {
  const H = 64;
  const c = document.createElement('canvas');
  const g = c.getContext('2d')!;
  const font = (b?: boolean) => `${b ? 700 : 500} 44px system-ui, sans-serif`;
  const w = parts.map((p) => {
    g.font = font(p.bold);
    return g.measureText(p.t).width;
  });
  c.width = Math.ceil(w.reduce((a, b) => a + b, 0)) + 16;
  c.height = H;
  g.textBaseline = 'middle';
  g.shadowColor = 'rgba(0,0,0,0.7)';
  g.shadowBlur = 6;
  let x = 8;
  parts.forEach((p, i) => {
    g.font = font(p.bold);
    g.fillStyle = p.color;
    g.fillText(p.t, x, H / 2 + 2);
    x += w[i];
  });
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  t.anisotropy = 4;
  const m = new Mesh(new PlaneGeometry(c.width / H, 1), new MeshBasicMaterial({ map: t, transparent: true, depthWrite: false, toneMapped: false }));
  m.renderOrder = 19;
  return m;
}

/** Icône SVG → texture (couleur appliquée à currentColor), chargée de façon asynchrone. */
function iconTexture(svg: string, color: string) {
  const S = 128;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  t.anisotropy = 4;
  let src = svg.replace(/currentColor/g, color);
  // Dessinée nette à la taille de la texture (largeur et hauteur d'origine remplacées).
  const end = src.indexOf('>');
  const head = src.slice(0, end).replace(/\s(width|height)="[^"]*"/g, '');
  src = `${head.replace('<svg', `<svg width="${S}" height="${S}"`)}${src.slice(end)}`;
  const img = new Image();
  img.onload = () => {
    const g = c.getContext('2d')!;
    g.clearRect(0, 0, S, S);
    // Léger halo sombre : lisible sur le site comme sur le fond.
    g.shadowColor = 'rgba(0,0,0,0.55)';
    g.shadowBlur = 8;
    g.drawImage(img, 10, 10, S - 20, S - 20);
    t.needsUpdate = true;
  };
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(src)}`;
  return t;
}

/**
 * Objets 3D de la carte (outliner, par vue) : repère du point de focus coiffé d'une boussole à
 * plat, traits du vent fixes au-dessus du site, flèche du vent, courbe de la qualité de l'air
 * des derniers mois, icônes (face à la vue ou à plat, toujours lisibles). Repère, flèche et
 * icônes gardent leur taille à l'écran ; vent et courbe ont une taille dans la scène.
 */
export function createMapHud3d(o: {
  scene: Scene;
  box: Box3;
  layer: number;
  container: HTMLElement;
  active: () => boolean;
  camera: () => OrthographicCamera;
  focus: () => Vector3 | null;
  north: () => Vector3 | null;
  /** Point le plus haut du site (repère d'altitude), sinon null. */
  high: () => Vector3 | null;
  /** Couleur d'un style (identifiant) en #rrggbb, sinon null. */
  color: (id: string | undefined) => string | null;
}) {
  const g = new Group();
  g.name = 'objets-3d-carte';
  // ---- Repère et boussole
  const stemGeo = new BufferGeometry();
  stemGeo.setAttribute('position', new BufferAttribute(new Float32Array(6), 3));
  const stem = new Line(stemGeo, new LineBasicMaterial({ color: '#ffffff', depthTest: false, transparent: true, opacity: 0.85, toneMapped: false }));
  stem.renderOrder = 19;
  const compass = new Mesh(
    new PlaneGeometry(1, 1),
    new MeshBasicMaterial({ map: compassTexture(), transparent: true, depthTest: false, depthWrite: false, side: DoubleSide, toneMapped: false }),
  );
  compass.renderOrder = 20;
  compass.rotation.order = 'YXZ';
  // ---- Vent
  const wGeo = new BufferGeometry();
  {
    const corner = new Float32Array(STREAKS * 12);
    const seed = new Float32Array(STREAKS * 18);
    const quad = [
      [0, -1], [1, -1], [1, 1],
      [0, -1], [1, 1], [0, 1],
    ];
    for (let i = 0; i < STREAKS; i++) {
      const s = [Math.random(), Math.random(), Math.random()];
      quad.forEach((q, j) => {
        corner.set(q, (i * 6 + j) * 2);
        seed.set(s, (i * 6 + j) * 3);
      });
    }
    wGeo.setAttribute('position', new BufferAttribute(new Float32Array(STREAKS * 18), 3));
    wGeo.setAttribute('aCorner', new BufferAttribute(corner, 2));
    wGeo.setAttribute('aSeed', new BufferAttribute(seed, 3));
  }
  const wMat = new ShaderMaterial({
    vertexShader: windVert,
    fragmentShader: windFrag,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    // Vus de dessus comme de dessous selon l'orientation du vent : les deux faces.
    side: DoubleSide,
    blending: AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uSpeed: { value: 1 },
      uR: { value: 1 },
      uLen: { value: 1 },
      uWidth: { value: 0.05 },
      uLift: { value: 0 },
      uDir: { value: { x: 1, y: 0 } },
      uCenter: { value: new Vector3() },
      uColor: { value: new Color('#9fd3ff') },
      uOpacity: { value: 0.75 },
    },
  });
  const wind = new Mesh(wGeo, wMat);
  wind.renderOrder = 15;
  // ---- Flèche du vent : plate (le long de -Z local), pointe en avant.
  const arrowGeo = new BufferGeometry();
  arrowGeo.setAttribute('position', new BufferAttribute(new Float32Array([0, 0, -0.6, 0.35, 0, 0.4, 0, 0, 0.15, 0, 0, -0.6, 0, 0, 0.15, -0.35, 0, 0.4]), 3));
  const arrow = new Mesh(arrowGeo, new MeshBasicMaterial({ color: '#3d8bff', depthTest: false, transparent: true, side: DoubleSide, toneMapped: false }));
  arrow.renderOrder = 21;
  // ---- Courbe de l'air : un panneau posé dans la scène (largeur 1, échelle = sa largeur).
  const airG = new Group();
  airG.rotation.order = 'YXZ';
  const airGeo = new BufferGeometry();
  const air = new Line(airGeo, new LineBasicMaterial({ vertexColors: true, depthWrite: false, transparent: true, toneMapped: false }));
  air.renderOrder = 18;
  const guideGeo = new BufferGeometry();
  guideGeo.setAttribute('position', new BufferAttribute(new Float32Array([-0.5, 0, 0, 0.5, 0, 0, 0.5, AIR_H, 0]), 3));
  const guide = new Line(guideGeo, new LineBasicMaterial({ color: '#ffffff', depthWrite: false, transparent: true, opacity: 0.3, toneMapped: false }));
  guide.renderOrder = 17;
  const fillGeo = new BufferGeometry();
  const fill = new Mesh(fillGeo, new MeshBasicMaterial({ color: '#0b0c10', depthWrite: false, transparent: true, opacity: 0.6, side: DoubleSide, blending: NormalBlending, toneMapped: false }));
  fill.renderOrder = 16;
  /** Textes du panneau (mois, valeur du jour) : dans son plan, ils tournent avec lui. */
  const airTexts: Mesh<PlaneGeometry, MeshBasicMaterial>[] = [];
  airG.add(air, guide, fill);

  g.add(stem, compass, wind, arrow, airG);
  const onLayer = (x: Object3D) =>
    x.traverse((y) => {
      y.layers.set(o.layer);
      y.frustumCulled = false;
    });
  onLayer(g);
  g.visible = false;
  o.scene.add(g);

  // ---- Icônes (une par objet « icon ») : face à la vue (sprite) ou à plat (plan).
  type Icon = { key: string; obj: Sprite | Mesh; tex: CanvasTexture };
  const icons = new Map<string, Icon>();
  function iconOf(it: Map3dItem, color: string): Icon | null {
    if (!it.svg) return null;
    const key = `${it.svg}|${color}|${it.flat ? 1 : 0}`;
    const had = icons.get(it.id);
    if (had?.key === key) return had;
    if (had) {
      g.remove(had.obj);
      had.tex.dispose();
      (had.obj.material as MeshBasicMaterial).dispose();
    }
    const tex = iconTexture(it.svg, color);
    const obj = it.flat
      ? new Mesh(new PlaneGeometry(1, 1), new MeshBasicMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false, side: DoubleSide, toneMapped: false }))
      : new Sprite(new SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false, toneMapped: false }));
    obj.rotation.order = 'YXZ';
    obj.renderOrder = 22;
    onLayer(obj);
    g.add(obj);
    const ic = { key, obj, tex };
    icons.set(it.id, ic);
    return ic;
  }

  // ---- Étiquettes (vitesse du vent, mois et valeur de l'air) : HTML posé sur la vue.
  const tags = document.createElement('div');
  tags.className = 'pv-m3d-tags';
  o.container.appendChild(tags);
  const pool: HTMLElement[] = [];
  let used = 0;
  const tag = (html: string, x: number, y: number, cls: string) => {
    let d = pool[used];
    if (!d) {
      d = document.createElement('div');
      tags.appendChild(d);
      pool.push(d);
    }
    used++;
    if (d.className !== `pv-m3d-tag ${cls}`) d.className = `pv-m3d-tag ${cls}`;
    if (d.dataset.h !== html) {
      d.innerHTML = html;
      d.dataset.h = html;
    }
    d.style.display = '';
    d.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  };

  let st: Hud3dState = OFF;
  let airKey = '';
  /** Position et taille effectives de chaque objet à la dernière image (gizmo). */
  const anchors = new Map<string, { pos: Vector3; size: number; rot?: Vec3 }>();
  const c = new Vector3();
  const fwd = new Vector3();
  const back = new Vector3();
  const camUp = new Vector3();
  const east = new Vector3();
  const sz = new Vector3();
  const wdir = new Vector3();
  const tmp = new Vector3();
  const v3 = (p: Vec3 | undefined, fallback: Vector3) => (p ? new Vector3(...p) : fallback);
  /** Point de la scène → pixels de la vue. */
  const px = (p: Vector3, cam: OrthographicCamera) => {
    const q = p.clone().project(cam);
    return { x: ((q.x + 1) / 2) * o.container.clientWidth, y: ((1 - q.y) / 2) * o.container.clientHeight };
  };
  /** Direction où va le vent (il vient de `deg`, compté depuis le nord, sens horaire). */
  const windTo = (deg: number, north: Vector3, out: Vector3) => {
    east.set(-north.z, 0, north.x);
    const b = ((deg + 180) * Math.PI) / 180;
    return out.copy(north).multiplyScalar(Math.cos(b)).addScaledVector(east, Math.sin(b)).normalize();
  };

  /** Géométrie et textes du panneau de l'air (largeur 1), refaits quand les données changent. */
  function buildAir(days: AirDay[], now: number) {
    const n = days.length;
    const hi = Math.max(60, ...days.map((d) => d.aqi));
    const x = (i: number) => -0.5 + i / (n - 1);
    const y = (i: number) => (days[i].aqi / hi) * AIR_H;
    const line = new Float32Array(n * 3);
    const area = new Float32Array(n * 6);
    const col = new Float32Array(n * 3);
    const idx: number[] = [];
    const k = new Color();
    days.forEach((d, i) => {
      k.set(aqiLevel(d.aqi).color).convertSRGBToLinear();
      col.set([k.r, k.g, k.b], i * 3);
      line.set([x(i), y(i), 0], i * 3);
      area.set([x(i), 0, 0, x(i), y(i), 0], i * 6);
      if (i) idx.push((i - 1) * 2, i * 2, i * 2 + 1, (i - 1) * 2, i * 2 + 1, (i - 1) * 2 + 1);
    });
    airGeo.setAttribute('position', new BufferAttribute(line, 3));
    airGeo.setAttribute('color', new BufferAttribute(col, 3));
    fillGeo.setAttribute('position', new BufferAttribute(area, 3));
    fillGeo.setIndex(idx);
    for (const m of airTexts.splice(0)) {
      airG.remove(m);
      m.material.map?.dispose();
      m.material.dispose();
      m.geometry.dispose();
    }
    const put = (m: (typeof airTexts)[number], h: number, px: number, py: number, left: boolean) => {
      m.scale.setScalar(h);
      m.position.set(px + (left ? (m.geometry.parameters.width * h) / 2 : 0), py, 0);
      onLayer(m);
      airG.add(m);
      airTexts.push(m);
    };
    // Mois en haut de la courbe (la carte ne les cache pas), au premier jour de chacun.
    days.forEach((d, i) => {
      if (i && d.date.slice(8, 10) !== '01') return;
      put(textPlane([{ t: MONTHS[Number(d.date.slice(5, 7)) - 1] ?? '', color: '#ffffff' }]), 0.034, x(i), AIR_H + 0.03, false);
    });
    const lv = aqiLevel(now);
    put(
      textPlane([
        { t: '● ', color: lv.color },
        { t: 'Air ', color: '#ffffff' },
        { t: `${Math.round(now)} `, color: '#ffffff', bold: true },
        { t: lv.label, color: lv.color },
      ]),
      0.04,
      0.515,
      y(n - 1),
      true,
    );
  }

  function update(delta: number) {
    used = 0;
    anchors.clear();
    const on = o.active() && st.items.length > 0;
    g.visible = on;
    if (!on) {
      gizmoTick(false);
      for (const d of pool) d.style.display = 'none';
      return;
    }
    const cam = o.camera();
    const wpx = o.container.clientWidth || 1;
    const k = (cam.right - cam.left) / cam.zoom / wpx; // unités de scène par pixel
    cam.getWorldDirection(fwd);
    const flat = Math.min(1, Math.abs(fwd.y) * 3); // vue de face : ce qui est à plat s'efface
    // Vers le fond de la vue, à plat (lisibilité : le haut d'une icône à plat pointe par là).
    back.set(fwd.x, 0, fwd.z);
    if (back.lengthSq() < 1e-6) back.set(0, 0, -1);
    back.normalize();
    const readYaw = Math.atan2(-back.x, -back.z);
    const north = o.north();
    o.box.getCenter(c);
    const size = o.box.getSize(sz);
    const span = Math.max(size.x, size.z);
    const high = o.high();
    const highY = Math.max(o.box.max.y, high?.y ?? -Infinity);
    const wx = st.wx;
    const by = new Map(st.items.map((it) => [it.kind === 'icon' ? it.id : it.kind, it]));

    // Repère du point de focus et boussole à plat.
    const ic = by.get('compass');
    const f = ic ? o.focus() : null;
    stem.visible = compass.visible = !!f;
    if (f && ic) {
      const a = stemGeo.attributes.position as BufferAttribute;
      a.setXYZ(0, f.x, f.y, f.z);
      a.setXYZ(1, f.x, o.box.min.y, f.z);
      a.needsUpdate = true;
      const s = ic.size ?? MAP3D_SIZE.compass!;
      compass.position.copy(f);
      compass.scale.setScalar(s * k);
      compass.rotation.set(-Math.PI / 2, north ? Math.atan2(-north.x, -north.z) : readYaw, 0);
      (compass.material as MeshBasicMaterial).opacity = 0.15 + 0.85 * flat;
      anchors.set('compass', { pos: f.clone(), size: s });
    }

    // Traits du vent : zone fixe dans la scène (centre et rayon), au-dessus du point le plus haut.
    const iw = by.get('wind');
    wind.visible = !!(iw && wx && north && wx.wind > 0.5);
    if (iw) {
      const R = iw.size ?? r2(span * 0.25);
      const at = v3(iw.pos, new Vector3(c.x, highY + span * 0.01, c.z));
      anchors.set('wind', { pos: at, size: R });
      if (wind.visible) {
        const u = wMat.uniforms;
        const d = windTo(wx!.windDir, north!, wdir);
        u.uDir.value = { x: d.x, y: d.z };
        u.uCenter.value.copy(at);
        u.uR.value = R;
        u.uLen.value = R * 0.14;
        u.uWidth.value = 1.1 * k;
        u.uLift.value = R * 0.05;
        // Lentement : un peu plus vite par vent fort.
        u.uSpeed.value = R * 0.03 * (0.6 + Math.min(wx!.wind, 60) / 25);
        u.uTime.value += delta;
        u.uOpacity.value = 0.55 + 0.35 * flat;
        (u.uColor.value as Color).set(o.color(iw.color) ?? '#9fd3ff');
      }
    }

    // Flèche du vent (sans mât) : au-dessus du point le plus haut, sinon où on l'a posée.
    const ia = by.get('arrow');
    arrow.visible = !!(ia && wx && north);
    if (ia) {
      const at = v3(ia.pos, high ? high.clone().add(new Vector3(0, span * 0.05, 0)) : new Vector3(c.x, highY + span * 0.05, c.z));
      const s = ia.size ?? MAP3D_SIZE.arrow!;
      anchors.set('arrow', { pos: at, size: s });
      if (arrow.visible) {
        const d = windTo(wx!.windDir, north!, wdir);
        arrow.position.copy(at);
        arrow.scale.setScalar(s * k);
        arrow.rotation.set(0, Math.atan2(-d.x, -d.z), 0);
        const m = arrow.material as MeshBasicMaterial;
        m.color.set(o.color(ia.color) ?? '#3d8bff');
        m.opacity = 0.25 + 0.75 * flat;
        const p = px(at, cam);
        tag(`<b>${Math.round(wx!.wind)}</b> km/h<small>vent de ${windFrom(wx!.windDir)}</small>`, p.x + s * 0.6, p.y - 10, 'pv-m3d-tag--wind');
      }
    }

    // Courbe de l'air : fixe dans la scène. D'origine : derrière le site, face à la vue de
    // départ du plan ; elle ne suit pas la caméra quand on tourne.
    const iq = by.get('air');
    const days = iq ? st.airDays : null;
    airG.visible = !!days && days.length > 1;
    if (iq) {
      const W = iq.size ?? r2(span * 0.25);
      const az = (st.az * Math.PI) / 180;
      const base = v3(iq.pos, new Vector3(c.x - Math.sin(az) * span * 0.3, highY, c.z - Math.cos(az) * span * 0.3));
      const rot: Vec3 = iq.rot ?? [0, r2(st.az), 0];
      anchors.set('air', { pos: base, size: W, rot });
      if (days && airG.visible) {
        const now = st.wx?.aqi ?? days[days.length - 1].aqi;
        const key = `${now}|${days.map((d) => d.aqi).join(',')}`;
        if (key !== airKey) {
          airKey = key;
          buildAir(days, now);
        }
        airG.position.copy(base);
        airG.rotation.set(...(rot.map((a) => (a * Math.PI) / 180) as Vec3));
        airG.scale.setScalar(W);
        // Vu de dos ou tête en bas : les textes se retournent sur place pour rester lisibles.
        const behind = tmp.set(0, 0, 1).applyEuler(airG.rotation).dot(fwd) > 0;
        const upside = tmp.set(0, 1, 0).applyEuler(airG.rotation).dot(camUp.set(0, 1, 0).applyQuaternion(cam.quaternion)) < 0;
        for (const m of airTexts) m.rotation.set(0, behind ? Math.PI : 0, upside ? Math.PI : 0);
      }
    }

    // Icônes : taille constante à l'écran ; à plat, le haut tourné vers le fond de la vue.
    const seen = new Set<string>();
    for (const it of st.items) {
      if (it.kind !== 'icon') continue;
      const at = v3(it.pos, c.clone().setY(highY));
      const s = it.size ?? MAP3D_SIZE.icon!;
      anchors.set(it.id, { pos: at, size: s });
      const icn = iconOf(it, o.color(it.color) ?? '#ffffff');
      if (!icn) continue;
      seen.add(it.id);
      icn.obj.visible = true;
      icn.obj.position.copy(at);
      icn.obj.scale.set(s * k, s * k, 1);
      if (it.flat) icn.obj.rotation.set(-Math.PI / 2, readYaw, 0);
    }
    for (const [id, icn] of icons) if (!seen.has(id)) icn.obj.visible = false;
    for (let i = used; i < pool.length; i++) pool[i].style.display = 'none';
    gizmoTick(true);
  }

  // ---- Gizmo (back-office) : déplacer ou redimensionner l'objet choisi dans l'outliner.
  let tc: TransformControls | null = null;
  const proxy = new Object3D();
  proxy.rotation.order = 'YXZ';
  o.scene.add(proxy);
  let editId: string | null = null;
  let editMode: Gizmo3dMode = 'translate';
  let onEdit: ((p: Gizmo3dPatch) => void) | null = null;
  let startSize = 1;
  let attached = false;
  const surfaceEl = () => o.container.querySelector<HTMLElement>('.pv-map__surface');
  function controls() {
    if (tc) return tc;
    const surface = surfaceEl();
    if (!surface) return null;
    tc = new TransformControls(o.camera(), surface);
    tc.setSize(0.8);
    const helper = tc.getHelper();
    helper.traverse((y) => y.layers.enable(o.layer));
    o.scene.add(helper);
    tc.addEventListener('dragging-changed', (e) => {
      // Tout de suite (au toucher, rien n'a été survolé avant) : la carte lâche ce geste.
      if (e.value) surface.dataset.gizmo = 'drag';
      if (e.value) startSize = anchors.get(editId ?? '')?.size ?? startSize;
      else proxy.scale.set(1, 1, 1);
    });
    tc.addEventListener('objectChange', () => {
      if (!onEdit) return;
      if (editMode === 'scale') {
        // Poignée d'un axe ou centrale : le facteur qui s'écarte le plus de 1.
        const s = [proxy.scale.x, proxy.scale.y, proxy.scale.z].reduce((a, b) => (Math.abs(b - 1) > Math.abs(a - 1) ? b : a), 1);
        onEdit({ size: Math.max(1, Math.round(startSize * Math.abs(s) * 10) / 10) });
      } else if (editMode === 'rotate') {
        onEdit({ rot: [proxy.rotation.x, proxy.rotation.y, proxy.rotation.z].map((a) => Math.round((a * 1800) / Math.PI) / 10) as Vec3 });
      } else onEdit({ pos: proxy.position.toArray().map(r2) as Vec3 });
    });
    return tc;
  }
  /** À chaque image : le gizmo suit son objet ; la carte ignore le geste qui le saisit. */
  function gizmoTick(on: boolean) {
    const surface = surfaceEl();
    if (!tc || !editId) {
      if (surface?.dataset.gizmo) delete surface.dataset.gizmo;
      return;
    }
    const a = anchors.get(editId);
    const show = on && !!a;
    if (show && !tc.dragging) {
      proxy.position.copy(a!.pos);
      proxy.rotation.set(...((a!.rot ?? [0, 0, 0]).map((x) => (x * Math.PI) / 180) as Vec3));
      proxy.updateMatrixWorld();
      if (!attached) {
        attached = true;
        tc.attach(proxy);
      }
    }
    tc.getHelper().visible = show;
    tc.enabled = show;
    if (surface) {
      const busy = show && (tc.axis !== null || tc.dragging);
      if (busy) surface.dataset.gizmo = tc.dragging ? 'drag' : '1';
      else delete surface.dataset.gizmo;
    }
  }

  return {
    set(s: Hud3dState | null) {
      st = s ?? OFF;
    },
    /** Un gizmo est affiché sur un objet. */
    get editing() {
      return !!editId && !!tc?.enabled;
    },
    /** Repère dessiné ici (le rond du back-office s'efface). */
    get compassShown() {
      return g.visible && compass.visible;
    },
    /**
     * Back-office : gizmo sur un objet (id) ; null : aucun. Le repère ne se déplace pas (il
     * suit le point de focus) : seulement sa taille.
     */
    edit(id: string | null, mode: Gizmo3dMode = 'translate', onChange?: (p: Gizmo3dPatch) => void) {
      const t = id ? controls() : tc;
      editId = id;
      editMode = id === 'compass' ? 'scale' : mode;
      onEdit = onChange ?? null;
      attached = false;
      if (!t) return;
      t.detach();
      t.setMode(editMode);
      t.setSpace(editMode === 'rotate' ? 'local' : 'world');
    },
    /** Position et taille effectives d'un objet (place d'origine comprise), null s'il n'est pas affiché. */
    anchor(id: string) {
      const a = anchors.get(id);
      return a ? { pos: a.pos.toArray().map(r2) as Vec3, rot: a.rot ?? ([0, 0, 0] as Vec3), size: r2(a.size) } : null;
    },
    update,
  };
}
