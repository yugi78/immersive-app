import {
  Box3,
  Color,
  DataTexture,
  DoubleSide,
  FloatType,
  HalfFloatType,
  DataUtils,
  LinearFilter,
  Matrix4,
  Mesh,
  RGBAFormat,
  type Texture,
  NearestFilter,
  OrthographicCamera,
  RGFormat,
  ShaderMaterial,
  Vector4,
  WebGLRenderTarget,
  type Material,
  type Object3D,
  type WebGLRenderer,
} from 'three';

/**
 * RACCORD CARTE IGN ↔ SCAN : champ calculé une fois (au chargement du terrain, puis à chaque
 * changement du tracé ou du maillage choisi), dans une boîte autour du tracé de découpe :
 *  - R : distance (m) au tracé, négative à l'intérieur (zone où la carte est retirée) ;
 *  - G : altitude du maillage de référence vue de dessus (m, repère du monde). Hors du
 *    maillage, l'altitude de son bord le plus proche (prolongée à plat).
 * La carte s'y raccorde dans son shader : altitude du scan au ras du tracé, puis la sienne
 * au-delà de la largeur de la bande (voir ignMap, setBlend).
 *
 * Altitudes lues par la carte graphique en un seul rendu vu de dessus (caméra orthogonale,
 * altitude codée sur 24 bits dans une image RGBA 8 bits : lisible sur tous les appareils),
 * pas de rayons lancés sur le maillage.
 */
export interface BlendField {
  /** Texture RG flottante N × N (lue sans filtrage, interpolée dans le shader). */
  texture: DataTexture;
  /** Boîte couverte dans le plan XZ du monde : x0, z0, largeur, profondeur. */
  box: Vector4;
  size: number;
  /** Distances au tracé (m, négatives dedans), N × N, ligne j : z = z0 + (j + 0,5) / N × profondeur. */
  dist: Float32Array;
  /** Altitudes du maillage (m, monde), N × N. */
  height: Float32Array;
  /** Marge couverte autour du tracé (m). */
  margin: number;
  /** Couleur du maillage vue de dessus (sRGB 0–1, sans lumière), M × M × 3 ; −1 : vide. */
  color: Float32Array | null;
  colorSize: number;
  dispose(): void;
}

export type Ring = { outline: [number, number][]; holes?: [number, number][][] };

/** Marge couverte autour du tracé (m) : largeur maximale de la bande de raccord. */
export const BLEND_MAX_WIDTH = 60;
/** Rayon maximal de la teinture autour du tracé (m). */
export const TINT_MAX_RADIUS = 150;
/** Marge du champ autour du tracé (m) : couvre la teinture la plus large. */
const FIELD_MARGIN = TINT_MAX_RADIUS + 2;

const pack = new ShaderMaterial({
  uniforms: { uBase: { value: 0 }, uRange: { value: 1 } },
  vertexShader: /* glsl */ `
    varying float vY;
    void main() {
      vec4 w = modelMatrix * vec4(position, 1.0);
      vY = w.y;
      gl_Position = projectionMatrix * viewMatrix * w;
    }`,
  fragmentShader: /* glsl */ `
    uniform float uBase;
    uniform float uRange;
    varying float vY;
    void main() {
      float v = clamp((vY - uBase) / uRange, 0.0, 1.0) * 16777215.0;
      float r = floor(v / 65536.0);
      float g = floor((v - r * 65536.0) / 256.0);
      float b = v - r * 65536.0 - g * 256.0;
      gl_FragColor = vec4(r, g, b, 255.0) / 255.0;
    }`,
  side: DoubleSide,
});

/** Couleur propre du maillage (texture × couleur, sans lumière), en sRGB : vue de dessus. */
function colorMaterial(src: Material) {
  const m = src as Material & { map?: Texture | null; color?: Color };
  return new ShaderMaterial({
    uniforms: { map: { value: m.map ?? null }, color: { value: m.color?.clone() ?? new Color(1, 1, 1) }, hasMap: { value: m.map ? 1 : 0 } },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D map;
      uniform vec3 color;
      uniform float hasMap;
      varying vec2 vUv;
      void main() {
        vec3 c = color;
        if (hasMap > 0.5) c *= texture2D(map, vUv).rgb;
        gl_FragColor = vec4(pow(clamp(c, 0.0, 1.0), vec3(1.0 / 2.2)), 1.0);
      }`,
    side: DoubleSide,
  });
}
/** Côté de l'image de couleur (cases de 1 à 2 m environ). */
const COLOR_SIZE = 384;

/**
 * Calcule le champ de raccord. `roots` : maillage(s) de référence (repère du monde) ;
 * `rings` : tracés de découpe (XZ du monde). Null si rien d'exploitable.
 */
export function buildBlendField(renderer: WebGLRenderer, roots: Object3D[], rings: Ring[]): BlendField | null {
  const outlines = rings.filter((r) => r.outline.length >= 3);
  if (!outlines.length || !roots.length) return null;
  // Boîte : tracés + marge de la bande la plus large.
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const r of outlines)
    for (const [x, z] of r.outline) {
      x0 = Math.min(x0, x); z0 = Math.min(z0, z); x1 = Math.max(x1, x); z1 = Math.max(z1, z);
    }
  const m = FIELD_MARGIN;
  x0 -= m; z0 -= m; x1 += m; z1 += m;
  const w = x1 - x0, h = z1 - z0;
  const edges: [number, number, number, number][] = [];
  for (const r of outlines)
    for (const ring of [r.outline, ...(r.holes ?? [])])
      ring.forEach(([ax, az], i) => {
        const [bx, bz] = ring[(i + 1) % ring.length];
        edges.push([ax, az, bx, bz]);
      });
  // Résolution : 25 cm visés, 1024 au plus, bornée par le coût du calcul des distances.
  const N = Math.max(128, Math.min(1024, Math.ceil(Math.max(w, h) / 0.25), Math.floor(Math.sqrt(80e6 / Math.max(edges.length, 1)))));

  // ---- Altitudes : rendu vu de dessus ---------------------------------------------------------
  const bounds = new Box3();
  for (const r of roots) bounds.expandByObject(r);
  if (bounds.isEmpty()) return null;
  const base = bounds.min.y - 1;
  const range = Math.max(1, bounds.max.y - bounds.min.y + 2);
  const cam = new OrthographicCamera(-w / 2, w / 2, h / 2, -h / 2, 0.1, range + 20);
  cam.position.set(x0 + w / 2, bounds.max.y + 10, z0 + h / 2);
  cam.up.set(0, 0, -1); // haut de l'image vers −Z
  cam.lookAt(x0 + w / 2, bounds.min.y - 10, z0 + h / 2);
  cam.updateMatrixWorld();
  pack.uniforms.uBase.value = base;
  pack.uniforms.uRange.value = range;
  const target = new WebGLRenderTarget(N, N, { depthBuffer: true });
  const prevTarget = renderer.getRenderTarget();
  const prevClear = renderer.getClearColor(new Color());
  const prevAlpha = renderer.getClearAlpha();
  const prevAuto = renderer.autoClear;
  const swapped: [Mesh, Material | Material[]][] = [];
  const shown: [Object3D, boolean][] = [];
  const px = new Uint8Array(N * N * 4);
  const cpx = new Uint8Array(COLOR_SIZE * COLOR_SIZE * 4);
  let colorTarget: WebGLRenderTarget | null = null;
  try {
    for (const r of roots) {
      shown.push([r, r.visible]);
      r.visible = true;
      r.traverse((o) => {
        const mesh = o as Mesh;
        if (mesh.isMesh) {
          swapped.push([mesh, mesh.material]);
          mesh.material = pack;
        }
      });
    }
    renderer.setRenderTarget(target);
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
    renderer.autoClear = false;
    for (const r of roots) renderer.render(r, cam);
    renderer.readRenderTargetPixels(target, 0, 0, N, N, px);
    // Couleur, plus grossière (teinture de la carte autour du tracé).
    const colorMats: ShaderMaterial[] = [];
    for (const [mesh, mat] of swapped) {
      const c = colorMaterial(Array.isArray(mat) ? mat[0] : mat);
      colorMats.push(c);
      mesh.material = c;
    }
    colorTarget = new WebGLRenderTarget(COLOR_SIZE, COLOR_SIZE, { depthBuffer: true });
    renderer.setRenderTarget(colorTarget);
    renderer.clear();
    for (const r of roots) renderer.render(r, cam);
    renderer.readRenderTargetPixels(colorTarget, 0, 0, COLOR_SIZE, COLOR_SIZE, cpx);
    for (const c of colorMats) c.dispose();
  } finally {
    colorTarget?.dispose();
    for (const [mesh, mat] of swapped) mesh.material = mat;
    for (const [o, v] of shown) o.visible = v;
    renderer.autoClear = prevAuto;
    renderer.setRenderTarget(prevTarget);
    renderer.setClearColor(prevClear, prevAlpha);
    target.dispose();
  }

  // Ligne j de la texture : z = z0 + (j + 0,5) / N × h ; ligne r relue (bas de l'image) : z = z1 − …
  const height = new Float32Array(N * N);
  const known = new Uint8Array(N * N);
  let any = false;
  for (let r = 0; r < N; r++) {
    const j = N - 1 - r;
    for (let i = 0; i < N; i++) {
      const k = (r * N + i) * 4;
      if (px[k + 3] < 128) continue;
      const v = (px[k] * 65536 + px[k + 1] * 256 + px[k + 2]) / 16777215;
      height[j * N + i] = base + v * range;
      known[j * N + i] = 1;
      any = true;
    }
  }
  if (!any) return null;
  fillNearest(height, known, N);

  // ---- Distances au tracé (négatives dedans) -------------------------------------------------
  const out = new Float32Array(N * N * 2);
  const sx = w / N, sz = h / N;
  for (let j = 0; j < N; j++) {
    const z = z0 + (j + 0.5) * sz;
    for (let i = 0; i < N; i++) {
      const x = x0 + (i + 0.5) * sx;
      let d2 = Infinity;
      let inside = false;
      for (const [ax, az, bx, bz] of edges) {
        const ex = bx - ax, ez = bz - az;
        const t = Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / (ex * ex + ez * ez || 1)));
        const dx = x - ax - ex * t, dz = z - az - ez * t;
        d2 = Math.min(d2, dx * dx + dz * dz);
        if (az > z !== bz > z && x < ((bx - ax) * (z - az)) / (bz - az) + ax) inside = !inside;
      }
      const k = j * N + i;
      out[k * 2] = inside ? -Math.sqrt(d2) : Math.sqrt(d2);
      out[k * 2 + 1] = height[k];
    }
  }
  const texture = new DataTexture(out, N, N, RGFormat, FloatType);
  texture.minFilter = texture.magFilter = NearestFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  const dist = new Float32Array(N * N);
  for (let k = 0; k < N * N; k++) dist[k] = out[k * 2];
  // Couleur : même orientation que les altitudes (ligne du bas de l'image = z le plus grand).
  const M = COLOR_SIZE;
  const color = new Float32Array(M * M * 3).fill(-1);
  for (let r = 0; r < M; r++) {
    const j = M - 1 - r;
    for (let i = 0; i < M; i++) {
      const k = (r * M + i) * 4;
      if (cpx[k + 3] < 128) continue;
      const o = (j * M + i) * 3;
      color[o] = cpx[k] / 255;
      color[o + 1] = cpx[k + 1] / 255;
      color[o + 2] = cpx[k + 2] / 255;
    }
  }
  return { texture, box: new Vector4(x0, z0, w, h), size: N, dist, height, margin: m, color, colorSize: M, dispose: () => texture.dispose() };
}

/** Cases sans altitude : valeur de la case connue la plus proche (deux passes, 8 voisins). */
function fillNearest(v: Float32Array, known: Uint8Array, N: number) {
  const d = new Float32Array(N * N).fill(Infinity);
  for (let k = 0; k < N * N; k++) if (known[k]) d[k] = 0;
  const D = Math.SQRT2;
  const relax = (k: number, n: number, c: number) => {
    if (d[n] + c < d[k]) {
      d[k] = d[n] + c;
      v[k] = v[n];
    }
  };
  for (let j = 0; j < N; j++)
    for (let i = 0; i < N; i++) {
      const k = j * N + i;
      if (i > 0) relax(k, k - 1, 1);
      if (j > 0) {
        relax(k, k - N, 1);
        if (i > 0) relax(k, k - N - 1, D);
        if (i < N - 1) relax(k, k - N + 1, D);
      }
    }
  for (let j = N - 1; j >= 0; j--)
    for (let i = N - 1; i >= 0; i--) {
      const k = j * N + i;
      if (i < N - 1) relax(k, k + 1, 1);
      if (j < N - 1) {
        relax(k, k + N, 1);
        if (i < N - 1) relax(k, k + N + 1, D);
        if (i > 0) relax(k, k + N - 1, D);
      }
    }
}

/** Point de teinte : position (monde), couleur du scan prélevée et couleur retenue (sRGB 0–1). */
export interface TintPoint {
  x: number;
  y: number;
  z: number;
  sampled: [number, number, number];
  color: [number, number, number];
}

/**
 * POINTS DE TEINTE : un point tous les `spacing` m le long des tracés (monde). Chacun prend la
 * couleur moyenne du scan à son pied, dans la bande intérieure du tracé (`band` m) et un rayon
 * de la moitié de l'espacement.
 */
export function tintPoints(field: BlendField, rings: Ring[], spacing: number, band: number): TintPoint[] {
  const M = field.colorSize, N = field.size, b = field.box;
  const col = field.color;
  if (!col) return [];
  const pts: TintPoint[] = [];
  const cellM = b.z / M, cellN = b.z / N;
  const distAt = (i: number, j: number) => field.dist[Math.min(N - 1, Math.floor(((j + 0.5) / M) * N)) * N + Math.min(N - 1, Math.floor(((i + 0.5) / M) * N))];
  for (const r of rings)
    for (const ring of [r.outline, ...(r.holes ?? [])]) {
      // Points répartis régulièrement sur le périmètre.
      const len: number[] = [0];
      ring.forEach(([ax, az], i) => {
        const [bx, bz] = ring[(i + 1) % ring.length];
        len.push(len[i] + Math.hypot(bx - ax, bz - az));
      });
      const total = len[ring.length];
      const n = Math.max(3, Math.round(total / spacing));
      let seg = 0;
      for (let q = 0; q < n; q++) {
        const at = (q / n) * total;
        while (len[seg + 1] < at) seg++;
        const [ax, az] = ring[seg], [bx, bz] = ring[(seg + 1) % ring.length];
        const t = (at - len[seg]) / Math.max(len[seg + 1] - len[seg], 1e-6);
        const x = ax + (bx - ax) * t, z = az + (bz - az) * t;
        // Couleur : moyenne des cases prélevables autour du point.
        const rad = Math.max(spacing / 2, 3);
        const ci = (x - b.x) / cellM, cj = (z - b.y) / cellM, rc = Math.ceil(rad / cellM);
        let sr = 0, sg = 0, sb = 0, sn = 0;
        for (let j = Math.max(0, Math.floor(cj - rc)); j <= Math.min(M - 1, Math.ceil(cj + rc)); j++)
          for (let i = Math.max(0, Math.floor(ci - rc)); i <= Math.min(M - 1, Math.ceil(ci + rc)); i++) {
            const k = (j * M + i) * 3;
            if (col[k] < 0 || Math.hypot(i - ci, j - cj) > rc) continue;
            const d = distAt(i, j);
            if (d > 0.5 || d < -band) continue;
            sr += col[k]; sg += col[k + 1]; sb += col[k + 2]; sn++;
          }
        if (!sn) continue;
        const hj = Math.min(N - 1, Math.max(0, Math.floor((z - b.y) / cellN))), hi = Math.min(N - 1, Math.max(0, Math.floor((x - b.x) / cellN)));
        const c: [number, number, number] = [sr / sn, sg / sn, sb / sn];
        pts.push({ x, y: field.height[hj * N + hi], z, sampled: c, color: [...c] as [number, number, number] });
      }
    }
  return pts;
}

/**
 * TEINTURE DE LA CARTE : couleurs des points étalées sur la boîte du champ (moyenne pondérée
 * en cloche, écart `spacing` : des points voisins mélangent leurs teintes, loin du tracé le
 * plus proche l'emporte). Texture RGBA demi-flottante (filtrable partout) ; rayon et force de
 * l'effet sont réglés dans le shader de la carte.
 */
export function buildTint(field: BlendField, points: TintPoint[], spacing: number): DataTexture | null {
  if (!points.length) return null;
  const M = 192, b = field.box;
  const s2 = 2 * (spacing * 0.8) ** 2;
  const half = new Uint16Array(M * M * 4);
  const d2 = new Float32Array(points.length);
  for (let j = 0; j < M; j++) {
    const z = b.y + ((j + 0.5) / M) * b.w;
    for (let i = 0; i < M; i++) {
      const x = b.x + ((i + 0.5) / M) * b.z;
      let min = Infinity;
      points.forEach((p, k) => {
        d2[k] = (p.x - x) ** 2 + (p.z - z) ** 2;
        if (d2[k] < min) min = d2[k];
      });
      let r = 0, g = 0, bl = 0, w = 0;
      points.forEach((p, k) => {
        const f = Math.exp(-(d2[k] - min) / s2);
        r += p.color[0] * f; g += p.color[1] * f; bl += p.color[2] * f; w += f;
      });
      const o = (j * M + i) * 4;
      half[o] = DataUtils.toHalfFloat(r / w);
      half[o + 1] = DataUtils.toHalfFloat(g / w);
      half[o + 2] = DataUtils.toHalfFloat(bl / w);
      half[o + 3] = DataUtils.toHalfFloat(1);
    }
  }
  const tex = new DataTexture(half, M, M, RGBAFormat, HalfFloatType);
  tex.minFilter = tex.magFilter = LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/**
 * FONDU DU BORD DU SCAN : le maillage de référence s'efface au-delà du tracé de découpe, sur
 * `width` m, en trame (pixels retirés selon un bruit fixe à l'écran : ni tri ni transparence,
 * ombres et profondeur restent justes). Lit la distance au tracé du champ de raccord. Au-delà
 * de la boîte du champ (tracé + 62 m), le maillage est retiré.
 */
export function createScanFade() {
  const uniforms = {
    uScanFade: { value: null as DataTexture | null },
    uScanFadeBox: { value: new Vector4(0, 0, 1, 1) },
    uScanFadeN: { value: 1 },
    uScanFadeWidth: { value: 0 },
    uScanFadeHard: { value: 0 },
    /** Caméra du dessin des splats (leur centre est en repère vue dans le shader de Spark). */
    uScanFadeCamWorld: { value: new Matrix4() },
  };
  /** Largeur du fondu demandée (rétablie quand la coupe nette s'arrête). */
  let width = 0;
  /** Coupe nette (0–1) : 1 au tracé, sinon le fondu réglé se resserre vers le tracé. */
  let hard = 0;
  let ready = false;
  function applyWidth() {
    const on = ready && (width > 0 || hard > 0);
    const full = hard >= 0.999;
    uniforms.uScanFadeHard.value = on && full ? 1 : 0;
    uniforms.uScanFadeWidth.value = on ? (full ? 1 : Math.max(width * (1 - hard), 0.05)) : 0;
  }
  const done = new WeakSet<Material>();
  let root: Object3D | null = null;

  function inject(m: Material) {
    if (done.has(m)) return;
    done.add(m);
    const prev = m.onBeforeCompile.bind(m);
    const prevKey = m.customProgramCacheKey.bind(m);
    m.onBeforeCompile = (shader, renderer) => {
      prev(shader, renderer);
      Object.assign(shader.uniforms, uniforms);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vScanFadeXZ;')
        .replace('#include <project_vertex>', '#include <project_vertex>\nvScanFadeXZ = (modelMatrix * vec4(transformed, 1.0)).xz;');
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
varying vec2 vScanFadeXZ;
uniform sampler2D uScanFade;
uniform vec4 uScanFadeBox;
uniform float uScanFadeN;
uniform float uScanFadeWidth;
uniform float uScanFadeHard;`,
        )
        .replace(
          'void main() {',
          `void main() {
  if (uScanFadeWidth > 0.0) {
    vec2 fp = (vScanFadeXZ - uScanFadeBox.xy) / uScanFadeBox.zw * uScanFadeN - 0.5;
    if (any(lessThan(fp, vec2(0.0))) || any(greaterThanEqual(fp, vec2(uScanFadeN - 1.0)))) discard;
    ivec2 f0 = ivec2(floor(fp));
    vec2 ff = fp - floor(fp);
    float d = mix(mix(texelFetch(uScanFade, f0, 0).r, texelFetch(uScanFade, f0 + ivec2(1, 0), 0).r, ff.x),
                  mix(texelFetch(uScanFade, f0 + ivec2(0, 1), 0).r, texelFetch(uScanFade, f0 + ivec2(1, 1), 0).r, ff.x), ff.y);
    if (uScanFadeHard > 0.5) {
      // Coupe nette (carte, couches stratigraphiques) : rien au-delà du tracé.
      if (d > 0.0) discard;
    } else {
      float keep = 1.0 - smoothstep(0.0, uScanFadeWidth, d);
      // Bruit de gradient entrelacé (fixe à l'écran) : trame régulière, sans motif visible.
      float n = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
      if (keep <= n) discard;
    }
  }`,
        );
    };
    m.customProgramCacheKey = () => `${prevKey()}|scanfade`;
    m.needsUpdate = true;
  }

  /**
   * Splats (moteur Spark) : chaque splat dont le centre sort du tracé est retiré, comme le
   * maillage du raccord — net en coupe nette, tramé (par splat) sur la largeur du fondu sinon.
   */
  function applyToSpark(s: Object3D & { material: Material }) {
    const mat = s.material as unknown as { vertexShader: string; uniforms: Record<string, unknown>; needsUpdate: boolean };
    const vs = mat.vertexShader;
    const at = 'vRgba = rgba;\n';
    if (!vs.includes(at) || !/uint splatIndex = /.test(vs) || !vs.includes('viewCenter')) {
      console.warn('[raccord] shader Spark inattendu : splats non coupés par le tracé');
      return;
    }
    const head = vs.indexOf('void main');
    mat.vertexShader = `${vs.slice(0, head)}uniform sampler2D uScanFade;
uniform vec4 uScanFadeBox;
uniform float uScanFadeN;
uniform float uScanFadeWidth;
uniform float uScanFadeHard;
uniform mat4 uScanFadeCamWorld;
${vs.slice(head)}`.replace(
      at,
      `${at}    if (uScanFadeWidth > 0.0) {
      vec2 sfXZ = (uScanFadeCamWorld * vec4(viewCenter, 1.0)).xz;
      vec2 sfP = (sfXZ - uScanFadeBox.xy) / uScanFadeBox.zw * uScanFadeN - 0.5;
      if (any(lessThan(sfP, vec2(0.0))) || any(greaterThanEqual(sfP, vec2(uScanFadeN - 1.0)))) return;
      ivec2 sf0 = ivec2(floor(sfP));
      vec2 sff = sfP - floor(sfP);
      float sfD = mix(mix(texelFetch(uScanFade, sf0, 0).r, texelFetch(uScanFade, sf0 + ivec2(1, 0), 0).r, sff.x),
                      mix(texelFetch(uScanFade, sf0 + ivec2(0, 1), 0).r, texelFetch(uScanFade, sf0 + ivec2(1, 1), 0).r, sff.x), sff.y);
      if (uScanFadeHard > 0.5) {
        if (sfD > 0.0) return;
      } else {
        float sfKeep = 1.0 - smoothstep(0.0, uScanFadeWidth, sfD);
        float sfN = float((splatIndex * 2654435761u) >> 8u) / 16777216.0;
        if (sfKeep <= sfN) return;
      }
    }
`,
    );
    Object.assign(mat.uniforms, uniforms);
    mat.needsUpdate = true;
    const prev = s.onBeforeRender.bind(s);
    s.onBeforeRender = (renderer, scene, camera, ...rest) => {
      if (uniforms.uScanFadeWidth.value > 0) uniforms.uScanFadeCamWorld.value.copy(camera.matrixWorld);
      prev(renderer, scene, camera, ...rest);
    };
  }

  return {
    applyToSpark,
    /** Champ de raccord, largeur du fondu (0 : aucun) et maillage concerné. */
    set(field: BlendField | null, w: number, target: Object3D | null) {
      width = w;
      // Ancien maillage : fondu coupé (ses matériaux gardent l'injection, inactive).
      if (root && root !== target) uniforms.uScanFadeWidth.value = 0;
      root = target;
      ready = !!field && !!target;
      applyWidth();
      if (!ready) return;
      uniforms.uScanFade.value = field!.texture;
      uniforms.uScanFadeBox.value.copy(field!.box);
      uniforms.uScanFadeN.value = field!.size;
      target!.traverse((o) => {
        const mesh = o as Mesh;
        if (!mesh.isMesh) return;
        for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) inject(m);
      });
    },
    /**
     * Coupe nette au tracé (carte, vue avec couches stratigraphiques) : le maillage est retiré
     * dès qu'on sort du tracé, sans fondu. Désactivée : le fondu réglé revient.
     */
    setHard(on: boolean | number) {
      const k = typeof on === 'number' ? Math.min(Math.max(on, 0), 1) : on ? 1 : 0;
      if (k === hard) return;
      hard = k;
      applyWidth();
    },
    /** La coupe nette est-elle possible (champ de raccord et maillage prêts) ? */
    get ready() {
      return ready;
    },
  };
}
