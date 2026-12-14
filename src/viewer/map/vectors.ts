import { BufferAttribute, BufferGeometry, CanvasTexture, DoubleSide, Group, Line, LineBasicMaterial, LineLoop, Mesh, MeshBasicMaterial, Sprite, SpriteMaterial, SRGBColorSpace, Vector3, Vector4, type Object3D, type OrthographicCamera } from 'three';
import type { VectorsDef } from '../config/scene-model';
import { buildNavMesh } from '../nav/navmesh';

/** Calque de rendu des calques vectoriels : seules les vues de la carte qui en affichent le voient. */
export const LAYER_VECTORS = 5;

type P3 = [number, number, number];

const lineGeo = (pts: P3[]) => {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pts.flatMap((p) => [p[0], p[1] + 0.05, p[2]])), 3));
  return g;
};

const fmt = (v: number, d = 1) => v.toLocaleString('fr-FR', { maximumFractionDigits: d });
/** Surface vue du dessus (m²). */
const areaXZ = (r: P3[]) => {
  let a = 0;
  for (let i = 0; i < r.length; i++) {
    const p = r[i];
    const q = r[(i + 1) % r.length];
    a += p[0] * q[2] - q[0] * p[2];
  }
  return Math.abs(a) / 2;
};
const dist = (p: P3, q: P3) => Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]);
/** Centre de gravité vu du dessus (hauteur moyenne des points). */
function centroid(r: P3[]): P3 {
  let a = 0;
  let x = 0;
  let z = 0;
  for (let i = 0; i < r.length; i++) {
    const p = r[i];
    const q = r[(i + 1) % r.length];
    const c = p[0] * q[2] - q[0] * p[2];
    a += c;
    x += (p[0] + q[0]) * c;
    z += (p[2] + q[2]) * c;
  }
  const y = r.reduce((t, p) => t + p[1], 0) / r.length;
  if (Math.abs(a) < 1e-9) return [r.reduce((t, p) => t + p[0], 0) / r.length, y, r.reduce((t, p) => t + p[2], 0) / r.length];
  return [x / (3 * a), y, z / (3 * a)];
}
/**
 * Côtés d'une ligne : les segments presque alignés (vus du dessus, moins de 4°) sont réunis,
 * pour qu'un côté posé sur le relief (beaucoup de points) n'ait qu'une seule mesure.
 */
function sides(pts: P3[], closed: boolean): { len: number; mid: P3; a: P3; b: P3 }[] {
  const segs: [P3, P3][] = [];
  const n = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < n; i++) segs.push([pts[i], pts[(i + 1) % pts.length]]);
  const dir = ([p, q]: [P3, P3]) => Math.atan2(q[2] - p[2], q[0] - p[0]);
  const runs: [P3, P3][][] = [];
  for (const sg of segs) {
    const last = runs.at(-1);
    if (last) {
      let d = Math.abs(dir(last.at(-1)!) - dir(sg));
      if (d > Math.PI) d = 2 * Math.PI - d;
      if (d < (4 * Math.PI) / 180) {
        last.push(sg);
        continue;
      }
    }
    runs.push([sg]);
  }
  // Ligne fermée : le dernier côté continue peut-être le premier.
  if (closed && runs.length > 1) {
    let d = Math.abs(dir(runs.at(-1)!.at(-1)!) - dir(runs[0][0]));
    if (d > Math.PI) d = 2 * Math.PI - d;
    if (d < (4 * Math.PI) / 180) runs[0].unshift(...runs.pop()!);
  }
  return runs.map((run) => {
    const len = run.reduce((t, [p, q]) => t + dist(p, q), 0);
    const a = run[0][0];
    const b = run.at(-1)![1];
    // Milieu : le point à mi-longueur du côté.
    let left = len / 2;
    for (const [p, q] of run) {
      const l = dist(p, q);
      if (left <= l) {
        const t = l ? left / l : 0;
        return { len, a, b, mid: [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t] as P3 };
      }
      left -= l;
    }
    return { len, a, b, mid: run[0][0] };
  });
}

const vp = new Vector4();
const va = new Vector3();
const vb = new Vector3();
const right = new Vector3();
const up = new Vector3();
/**
 * Étiquette (texte sur fond sombre) toujours lisible : taille fixe à l'écran quel que soit le
 * zoom, masquée sous le zoom de carte demandé. Rendue par-dessus le reste. Mesure d'un côté
 * (`along`) : tournée dans le sens de la ligne (jamais à l'envers), posée juste à côté d'elle,
 * et masquée quand le côté est plus court qu'elle à l'écran.
 */
function label(text: string, color: string, at: P3, minZoom: number, zoomNow: () => number, strong: boolean, along?: [P3, P3]) {
  const px = strong ? 11 : 9;
  const dpr = 2;
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d')!;
  const font = `${strong ? 700 : 600} ${px * dpr}px system-ui, sans-serif`;
  ctx.font = font;
  const w = Math.ceil(ctx.measureText(text).width + 12 * dpr);
  const h = Math.ceil((px + 8) * dpr);
  c.width = w;
  c.height = h;
  ctx.font = font;
  ctx.fillStyle = 'rgba(16,18,22,0.82)';
  ctx.beginPath();
  ctx.roundRect(0, 0, w, h, h / 2);
  ctx.fill();
  ctx.strokeStyle = color;
  ctx.lineWidth = 2 * dpr;
  ctx.beginPath();
  ctx.roundRect(dpr, dpr, w - 2 * dpr, h - 2 * dpr, h / 2);
  ctx.stroke();
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, w / 2, h / 2 + dpr);
  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  const mat = new SpriteMaterial({ map: tex, depthTest: false, depthWrite: false, transparent: true, toneMapped: false });
  const sp = new Sprite(mat);
  sp.position.set(at[0], at[1] + 0.1, at[2]);
  sp.renderOrder = strong ? 13 : 12;
  const cw = w / dpr;
  const ch = h / dpr;
  sp.onBeforeRender = (renderer, _scene, camera) => {
    const cam = camera as OrthographicCamera;
    let shown = cam.isOrthographicCamera && zoomNow() >= minZoom;
    renderer.getCurrentViewport(vp);
    const wpx = vp.z / (renderer.getRenderTarget() ? 1 : renderer.getPixelRatio());
    const k = shown && wpx > 0 ? (cam.right - cam.left) / cam.zoom / wpx : 0;
    sp.position.set(at[0], at[1] + 0.1, at[2]);
    if (along && k > 0) {
      // Sens de la ligne à l'écran (axes de la caméra), en pixels.
      right.setFromMatrixColumn(cam.matrixWorld, 0);
      up.setFromMatrixColumn(cam.matrixWorld, 1);
      va.fromArray(along[1]).sub(vb.fromArray(along[0]));
      let dx = va.dot(right) / k;
      let dy = va.dot(up) / k;
      const lenPx = Math.hypot(dx, dy);
      if (lenPx < cw + 6) shown = false;
      else {
        // Jamais à l'envers : le texte se lit de gauche à droite.
        if (dx < 0) {
          dx = -dx;
          dy = -dy;
        }
        mat.rotation = Math.atan2(dy, dx);
        // Posée à côté de la ligne (du côté « haut » du texte), sans la cacher.
        const off = (ch / 2 + 2) * k;
        const nx = -dy / lenPx;
        const ny = dx / lenPx;
        sp.position.addScaledVector(right, nx * off).addScaledVector(up, ny * off);
      }
    }
    const s = shown ? k : 0;
    sp.scale.set(cw * s, ch * s, 1);
    sp.updateMatrixWorld();
  };
  return sp;
}

/**
 * Calques vectoriels sur la carte : pour chaque calque, ses formes remplies (couleur du calque,
 * transparente) et leurs contours, trous et arêtes. Dessinés par-dessus la scène (annotations),
 * un groupe par calque (`userData.layer`) pour les afficher vue par vue.
 */
export function buildVectors(def: VectorsDef | undefined, zoomNow: () => number = () => 1): Group {
  const root = new Group();
  root.name = 'calques-vectoriels';
  for (const layer of def?.layers ?? []) {
    const g = new Group();
    g.userData.layer = layer.id;
    const fill = new MeshBasicMaterial({ color: layer.color, transparent: true, opacity: 0.32, depthTest: false, depthWrite: false, side: DoubleSide, toneMapped: false });
    const line = new LineBasicMaterial({ color: layer.color, depthTest: false, transparent: true, toneMapped: false });
    for (const s of def!.shapes.filter((x) => x.layer === layer.id)) {
      const { verts, tris } = buildNavMesh({ zones: [s] }).geometry();
      if (tris.length) {
        const geo = new BufferGeometry();
        geo.setAttribute('position', new BufferAttribute(new Float32Array(verts.flatMap((p) => [p[0], p[1] + 0.03, p[2]])), 3));
        geo.setIndex(tris.flat());
        const m = new Mesh(geo, fill);
        m.renderOrder = 10;
        g.add(m);
      }
      for (const r of [s.outline, ...(s.holes ?? [])]) {
        const l = new LineLoop(lineGeo(r), line);
        l.renderOrder = 11;
        g.add(l);
      }
      for (const e of s.edges ?? []) {
        const l = new Line(lineGeo(e), line);
        l.renderOrder = 11;
        g.add(l);
      }
      // Mesures (calque) : surface au milieu de la forme, longueur de chaque côté et arête.
      const minZoom = layer.labelZoom ?? 1;
      if (layer.area) {
        const a = areaXZ(s.outline) - (s.holes ?? []).reduce((t, h) => t + areaXZ(h), 0);
        g.add(label(`${fmt(a)} m²`, layer.color, centroid(s.outline), minZoom, zoomNow, true));
      }
      if (layer.lengths) {
        const lines: [P3[], boolean][] = [[s.outline, true], ...(s.holes ?? []).map((h): [P3[], boolean] => [h, true]), ...(s.edges ?? []).map((e): [P3[], boolean] => [e, false])];
        for (const [pts, closed] of lines)
          for (const sd of sides(pts, closed)) if (sd.len >= 0.05) g.add(label(`${fmt(sd.len, sd.len < 10 ? 2 : 1)} m`, layer.color, sd.mid, minZoom, zoomNow, false, [sd.a, sd.b]));
      }
    }
    root.add(g);
  }
  root.traverse((o) => {
    o.layers.set(LAYER_VECTORS);
    o.frustumCulled = false;
  });
  return root;
}

export function disposeVectors(root: Object3D | null) {
  if (!root) return;
  root.removeFromParent();
  const mats = new Set<{ dispose(): void }>();
  root.traverse((o) => {
    const m = o as Mesh;
    // Les étiquettes partagent la géométrie commune des sprites : ne pas la libérer.
    if (!(o as Sprite).isSprite) m.geometry?.dispose();
    if (m.material) mats.add(m.material as unknown as { dispose(): void });
  });
  for (const m of mats) {
    (m as unknown as SpriteMaterial).map?.dispose();
    m.dispose();
  }
}
