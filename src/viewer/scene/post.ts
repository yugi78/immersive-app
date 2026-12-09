import {
  Color,
  DepthTexture,
  HalfFloatType,
  LinearFilter,
  Matrix4,
  ShaderMaterial,
  Vector2,
  Vector4,
  Matrix3,
  Vector3,
  WebGLRenderTarget,
  type Data3DTexture,
  type PerspectiveCamera,
  type Scene,
  type Texture,
  type WebGLRenderer,
} from 'three';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { lowQuality, NO_COMPARE, normalizePost, type PostCompare, type PostConfig } from '../config/post';
import type { createDof } from './dof';

/**
 * POST-TRAITEMENT : exposition, tone mapping, bloom, AO optionnelle.
 *
 * - Tous les effets neutres (exposition 1, sans tone mapping, sans bloom ni AO) : rendu
 *   DIRECT, exactement comme avant (le flou de profondeur garde son propre chemin).
 * - Sinon : la scène est rendue dans une cible HDR (demi-flottants, antialiasée), le flou de
 *   profondeur s'y applique, puis UNE passe finale ajoute le bloom, l'AO, l'exposition et le
 *   tone mapping, et convertit en sRGB. Le HDR est gardé jusqu'au bloom : les surfaces plus
 *   claires que le blanc (lampes, vitres auto-illuminées) brillent.
 *
 * Faces arrière noires des murs (couleur exactement nulle) : ni bloom, ni AO, ni exposition
 * ne les changent (0 reste 0 ; le halo n'est pas ajouté sur un pixel noir).
 *
 * Bloom : filtre « dual » (Kawase) sur une chaîne de mips en demi-résolution (5 niveaux ;
 * 3 en qualité basse, depuis le quart de la résolution). AO : estimation par la profondeur
 * en demi-résolution, 12 échantillons (désactivée en qualité basse).
 *
 * Atmosphère (air chargé) : dans la passe finale, d'après la profondeur. Pour chaque pixel,
 * l'épaisseur d'air traversée de la caméra à la surface (densité qui décroît avec l'altitude,
 * intégrée exactement) donne la part d'image voilée ; la couleur de ce voile est la lumière que
 * l'air renvoie vers l'œil : ambiance du ciel (ou de l'environnement), éclat du soleil (plus
 * fort en regardant vers lui), et dans la forme des sondes leur lumière (quelques points le
 * long du rayon), où le soleil n'entre pas (les rais viendront à l'étape suivante).
 */

/** Lumière de la scène pour l'atmosphère (fixée par le viewer à chaque image). */
export type AtmoLight = {
  /** Lumière moyenne du ciel ou de l'environnement (radiance, linéaire). */
  ambient: Color;
  /** Direction vers le soleil (ou la lune) et sa lumière (éclairement) ; noir s'il est coupé. */
  sunDir: Vector3;
  sunColor: Color;
  /** Sol du Panthéon (m) : origine de la hauteur de l'air. */
  groundY: number;
  /** Lumière des sondes (bande 0), si affichées. */
  field: { texture: Data3DTexture; min: Vector3; size: Vector3; rot: Matrix3; gain: number } | null;
  /** Ombre du soleil (rais) : carte, matrice monde → carte, biais, type PCF (sinon VSM). */
  shadow: { map: Texture; matrix: Matrix4; bias: number; pcf: boolean } | null;
  /** Lampes allumées (halos). */
  lamps: readonly { position: Vector3; color: Color; intensity: number; distance: number }[];
};

/** Lampes avec halo au plus (les plus proches de la caméra). */
const MAX_HALOS = 8;

type Dof = ReturnType<typeof createDof>;

const VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }`;

/** Atmosphère : uniforms et fonctions communes (passe finale, lumière de l'air en demi-résolution). */
const ATMO_GLSL = /* glsl */ `
  uniform sampler2D tDepth;
  uniform mat4 uProjInv;
  uniform mat4 uCamWorld;
  uniform vec3 uCamPos;
  // Densité au niveau de référence, altitude de ce niveau, décroissance, distance max.
  uniform vec4 uAtmo;
  uniform vec3 uAtmoAmb;
  uniform vec3 uSunDir;
  uniform vec3 uSunCol;
  uniform float uSunG;
  // Rayon de la caméra au pixel : direction et longueur (distance max pour le ciel).
  void atmoRay(vec2 uv, out vec3 dir, out float len) {
    float d = texture2D(tDepth, uv).x;
    vec4 v = uProjInv * vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
    vec3 ray = (uCamWorld * vec4(v.xyz / v.w, 1.0)).xyz - uCamPos;
    len = length(ray);
    dir = ray / max(len, 1e-4);
    len = d >= 1.0 ? uAtmo.w : min(len, uAtmo.w);
  }
  // Densité relative à l'altitude y (1 au niveau de référence).
  float atmoDensity(float y) {
    return exp(clamp(-uAtmo.z * (y - uAtmo.y), -60.0, 3.0));
  }
  // Part de l'image transmise : densité D exp(-F (y - h)) intégrée de la caméra à la surface.
  float atmoT(vec3 dir, float len) {
    float k = max(uAtmo.z * dir.y * len, -60.0);
    float along = abs(k) > 1e-3 ? (1.0 - exp(-k)) / k : 1.0 - 0.5 * k;
    return exp(-uAtmo.x * atmoDensity(uCamPos.y) * len * along);
  }
  // Diffusion vers l'avant (Henyey-Greenstein) : 1/4π si g = 0.
  float phaseHG(float c, float g) {
    float g2 = g * g;
    return (1.0 - g2) / (12.5663706 * pow(max(1.0 + g2 - 2.0 * g * c, 1e-4), 1.5));
  }
  // Lumière renvoyée par l'air dehors : ambiance + éclat du soleil.
  vec3 atmoOutside(vec3 dir) {
    return uAtmoAmb + uSunCol * phaseHG(dot(dir, uSunDir), uSunG);
  }
`;

/**
 * Lumière de l'air dans la boîte des sondes (demi-résolution) : lumière des sondes (quelques
 * points du rayon) et RAIS DE SOLEIL (marche dans la carte d'ombre du soleil : l'air n'est
 * éclairé par le soleil que là où le soleil arrive, par les fenêtres et l'oculus).
 * Sortie : la lumière L de l'air, telle que la passe finale l'utilise (c T + L (1 - T)).
 */
const ATMO_AIR_FRAG = /* glsl */ `
  varying vec2 vUv;
  ${ATMO_GLSL}
  uniform vec3 uFieldMin;
  uniform vec3 uFieldSize;
  uniform mat3 uFieldRot;
  #if PROBES
    uniform highp sampler3D tField;
    uniform vec3 uFieldScale;
    uniform float uFieldTint;
  #endif
  #if SHAFTS
    uniform mat4 uShadowMat;
    uniform float uShadowBias;
    uniform vec3 uShaftCol;
    #if SHAFT_PCF
      uniform highp sampler2DShadow tShadow;
    #else
      uniform sampler2D tShadow;
    #endif
    // Part du soleil reçue en p (1 hors de la carte d'ombre).
    float sunLit(vec3 p) {
      vec4 sc = uShadowMat * vec4(p, 1.0);
      sc.xyz /= sc.w;
      if (sc.x < 0.0 || sc.x > 1.0 || sc.y < 0.0 || sc.y > 1.0 || sc.z > 1.0) return 1.0;
      float z = sc.z + uShadowBias;
      #if SHAFT_PCF
        return texture(tShadow, vec3(sc.xy, z));
      #else
        // Carte VSM (moyenne, écart) : test de Tchebychev, bords doux.
        vec2 m = texture2D(tShadow, sc.xy).rg;
        if (z <= m.x) return 1.0;
        float v = max(m.y * m.y, 1e-7);
        float dz = z - m.x;
        return clamp((v / (v + dz * dz) - 0.3) / 0.7, 0.0, 1.0);
      #endif
    }
  #endif
  void main() {
    vec3 dir;
    float len;
    atmoRay(vUv, dir, len);
    vec3 outside = atmoOutside(dir);
    vec3 L = outside;
    // Portion du rayon dans la boîte des sondes (repère de la grille) : seuls ses points
    // lisent les sondes et l'ombre ; hors de la boîte, aucune lecture.
    vec3 o = uFieldRot * uCamPos - uFieldMin;
    vec3 rd = uFieldRot * dir;
    vec3 inv = sign(rd + 1e-12) / (abs(rd) + 1e-6);
    vec3 ta = -o * inv;
    vec3 tb = (uFieldSize - o) * inv;
    float t0 = max(max(max(min(ta.x, tb.x), min(ta.y, tb.y)), min(ta.z, tb.z)), 0.0);
    float t1 = min(min(min(max(ta.x, tb.x), max(ta.y, tb.y)), max(ta.z, tb.z)), len);
    if (t1 > t0) {
      // Dans la boîte, le soleil n'éclaire l'air que par les rais (s'ils sont calculés).
      #if SHAFTS
        vec3 inside = uAtmoAmb;
      #else
        vec3 inside = outside;
      #endif
      vec3 sum = vec3(0.0);
      float step = (t1 - t0) / float(ATMO_STEPS);
      float wIn = 0.0;
      for (int i = 0; i < ATMO_STEPS; i++) {
        float t = t0 + step * (float(i) + 0.5);
        float w = atmoDensity(uCamPos.y + dir.y * t);
        #if PROBES
          vec4 s = texture(tField, clamp((o + rd * t) / uFieldSize, 0.0, 1.0).xzy);
          sum += mix(inside, s.rgb / max(s.a, 1e-3) * uFieldScale, s.a * uFieldTint) * w;
        #else
          sum += inside * w;
        #endif
        wIn += w;
      }
      // Le reste du rayon (dehors) garde la lumière du dehors, pondéré par sa densité
      // (approchée au milieu de la portion).
      float yOut = uCamPos.y + dir.y * (t0 < 1e-3 ? (t1 + len) * 0.5 : t0 * 0.5);
      float wOut = (len - (t1 - t0)) * atmoDensity(yOut);
      L = (sum * step + outside * wOut) / max(wIn * step + wOut, 1e-6);
      #if SHAFTS
        // Rais : soleil diffusé vers l'œil aux points éclairés, atténué jusqu'à la caméra.
        // Départ décalé par pixel (bruit) : les marches se fondent en dégradé.
        float sh = (t1 - t0) / float(SHAFT_STEPS);
        float jit = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
        float acc = 0.0;
        for (int i = 0; i < SHAFT_STEPS; i++) {
          float t = t0 + sh * (float(i) + jit);
          vec3 p = uCamPos + dir * t;
          acc += sunLit(p) * atmoDensity(p.y) * atmoT(dir, t);
        }
        vec3 S = uShaftCol * phaseHG(dot(dir, uSunDir), uSunG) * (uAtmo.x * acc * sh);
        // Exprimé dans L : la passe finale multiplie par (1 - T).
        L += S / max(1.0 - atmoT(dir, len), 1e-3);
      #endif
    }
    gl_FragColor = vec4(L, 1.0);
  }
`;

const TONE: Record<PostConfig['toneMapping'], number> = { none: 0, aces: 1, agx: 2, neutral: 3, reinhard: 4 };

export function createPost(opts: { renderer: WebGLRenderer; dof: Dof; initial?: Partial<PostConfig>; mobile: boolean }) {
  const { renderer, dof, mobile } = opts;
  let cfg = normalizePost(opts.initial);
  let compare: PostCompare = { ...NO_COMPARE };
  // Effets coupés par le mode de rendu (splats : les effets qui lisent la profondeur), en plus
  // de la comparaison ; réglages gardés, rien n'est enregistré.
  let modeOff: PostCompare = { ...NO_COMPARE };
  let dofModeOff = false;
  const cut = (k: keyof PostCompare) => compare[k] || modeOff[k];
  const atmoLight: AtmoLight = { ambient: new Color(1, 1, 1), sunDir: new Vector3(0, 1, 0), sunColor: new Color(0, 0, 0), groundY: 0, field: null, shadow: null, lamps: [] };
  const size = new Vector2();
  const rt = (w: number, h: number, extra: ConstructorParameters<typeof WebGLRenderTarget>[2] = {}) =>
    new WebGLRenderTarget(w, h, { type: HalfFloatType, minFilter: LinearFilter, magFilter: LinearFilter, depthBuffer: false, ...extra });

  // ---- Cibles ----------------------------------------------------------------------
  let sceneRT: WebGLRenderTarget | null = null;
  let dofRT: WebGLRenderTarget | null = null;
  let aoRT: WebGLRenderTarget | null = null;
  let atmoRT: WebGLRenderTarget | null = null;
  let mips: WebGLRenderTarget[] = [];
  let ups: WebGLRenderTarget[] = [];
  let key = '';

  const low = () => lowQuality(cfg.quality, mobile);
  const bloomOn = () => cfg.bloomEnabled && cfg.bloomStrength > 0 && !cut('bloom');
  const aoOn = () => cfg.aoEnabled && cfg.aoIntensity > 0 && !low() && !cut('ao');
  const atmoOn = () => cfg.atmoEnabled && cfg.atmoDensity > 0 && !cut('atmo');
  const halosOn = () => cfg.haloEnabled && cfg.haloDensity > 0 && !cut('halos') && atmoLight.lamps.length > 0;
  const probesOn = () => atmoOn() && !cut('atmoProbes') && cfg.atmoProbeTint > 0 && !!atmoLight.field;
  /** Rais : atmosphère, sondes (leur boîte), soleil avec ombre. */
  const shaftsOn = () => atmoOn() && !cut('atmoShafts') && cfg.atmoShafts > 0 && !!atmoLight.field && !!atmoLight.shadow;
  /** Lumière de l'air en demi-résolution (sondes ou rais). */
  const airOn = () => probesOn() || shaftsOn();
  /** Au moins un effet actif : sinon rendu direct (identique à avant). */
  const active = () => cfg.exposure !== 1 || cfg.toneMapping !== 'none' || bloomOn() || aoOn() || atmoOn() || halosOn();

  function release() {
    for (const t of [sceneRT, dofRT, aoRT, atmoRT, ...mips, ...ups]) {
      t?.depthTexture?.dispose();
      t?.dispose();
    }
    sceneRT = dofRT = aoRT = atmoRT = null;
    mips = [];
    ups = [];
    key = '';
  }

  function ensure() {
    renderer.getDrawingBufferSize(size);
    const w = size.x;
    const h = size.y;
    const k = `${w}x${h}|${low()}|${bloomOn()}|${aoOn()}|${airOn()}|${dof.enabled}`;
    if (k === key) return;
    release();
    key = k;
    // MSAA comme le rendu direct (coupé dans les scènes à splats).
    sceneRT = rt(w, h, { depthBuffer: true, samples: renderer.getContextAttributes().antialias ? 4 : 0, depthTexture: new DepthTexture(w, h) });
    if (dof.enabled) dofRT = rt(w, h);
    if (aoOn()) aoRT = rt(Math.max(1, w >> 1), Math.max(1, h >> 1));
    if (airOn()) atmoRT = rt(Math.max(1, w >> 1), Math.max(1, h >> 1));
    if (bloomOn()) {
      const levels = low() ? 3 : 5;
      const start = low() ? 2 : 1;
      for (let i = 0; i < levels; i++) {
        const d = 2 ** (start + i);
        mips.push(rt(Math.max(1, Math.round(w / d)), Math.max(1, Math.round(h / d))));
      }
      for (let i = 0; i < levels - 1; i++) ups.push(rt(mips[i].width, mips[i].height));
    }
  }

  // ---- Bloom -----------------------------------------------------------------------
  // Seuil doux : les pixels juste sous le seuil contribuent un peu (pas de bord dur).
  const prefilter = new ShaderMaterial({
    uniforms: { tColor: { value: null }, uTexel: { value: new Vector2() }, uThreshold: { value: 1 } },
    vertexShader: VERT,
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      uniform sampler2D tColor;
      uniform vec2 uTexel;
      uniform float uThreshold;
      vec3 bright(vec3 c) {
        float br = max(c.r, max(c.g, c.b));
        float knee = uThreshold * 0.5 + 1e-4;
        float soft = clamp(br - uThreshold + knee, 0.0, 2.0 * knee);
        soft = soft * soft / (4.0 * knee);
        return c * max(soft, br - uThreshold) / max(br, 1e-4);
      }
      void main() {
        // 4 échantillons (moyenne) : moins de scintillement des petits points brillants.
        vec3 c = bright(texture2D(tColor, vUv + uTexel * vec2(-0.5, -0.5)).rgb)
               + bright(texture2D(tColor, vUv + uTexel * vec2(0.5, -0.5)).rgb)
               + bright(texture2D(tColor, vUv + uTexel * vec2(-0.5, 0.5)).rgb)
               + bright(texture2D(tColor, vUv + uTexel * vec2(0.5, 0.5)).rgb);
        gl_FragColor = vec4(min(c * 0.25, vec3(64.0)), 1.0);
      }`,
    depthTest: false,
    depthWrite: false,
  });
  const down = new ShaderMaterial({
    uniforms: { tSrc: { value: null }, uTexel: { value: new Vector2() } },
    vertexShader: VERT,
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      uniform sampler2D tSrc;
      uniform vec2 uTexel;
      void main() {
        vec2 o = uTexel * 0.5;
        vec3 c = texture2D(tSrc, vUv).rgb * 4.0
          + texture2D(tSrc, vUv + vec2(-o.x, -o.y)).rgb + texture2D(tSrc, vUv + vec2(o.x, -o.y)).rgb
          + texture2D(tSrc, vUv + vec2(-o.x, o.y)).rgb + texture2D(tSrc, vUv + vec2(o.x, o.y)).rgb;
        gl_FragColor = vec4(c / 8.0, 1.0);
      }`,
    depthTest: false,
    depthWrite: false,
  });
  const up = new ShaderMaterial({
    uniforms: { tSmall: { value: null }, tCur: { value: null }, uTexel: { value: new Vector2() }, uRadius: { value: 0.5 } },
    vertexShader: VERT,
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      uniform sampler2D tSmall;
      uniform sampler2D tCur;
      uniform vec2 uTexel;
      uniform float uRadius;
      void main() {
        vec2 o = uTexel;
        vec3 s = texture2D(tSmall, vUv + vec2(-2.0 * o.x, 0.0)).rgb + texture2D(tSmall, vUv + vec2(2.0 * o.x, 0.0)).rgb
          + texture2D(tSmall, vUv + vec2(0.0, -2.0 * o.y)).rgb + texture2D(tSmall, vUv + vec2(0.0, 2.0 * o.y)).rgb
          + (texture2D(tSmall, vUv + vec2(-o.x, -o.y)).rgb + texture2D(tSmall, vUv + vec2(o.x, -o.y)).rgb
          + texture2D(tSmall, vUv + vec2(-o.x, o.y)).rgb + texture2D(tSmall, vUv + vec2(o.x, o.y)).rgb) * 2.0;
        // Étendue : part des niveaux larges ajoutée au niveau courant.
        gl_FragColor = vec4(texture2D(tCur, vUv).rgb + s / 12.0 * uRadius * 2.0, 1.0);
      }`,
    depthTest: false,
    depthWrite: false,
  });

  // ---- AO --------------------------------------------------------------------------
  const aoMat = new ShaderMaterial({
    defines: { SAMPLES: 12 },
    uniforms: {
      tDepth: { value: null },
      uProjInv: { value: new Matrix4() },
      uProjScale: { value: 1 },
      uRadius: { value: 1.5 },
      uTexel: { value: new Vector2() },
    },
    vertexShader: VERT,
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      uniform sampler2D tDepth;
      uniform mat4 uProjInv;
      uniform float uProjScale;
      uniform float uRadius;
      uniform vec2 uTexel;
      vec3 viewPos(vec2 uv) {
        float d = texture2D(tDepth, uv).x;
        vec4 p = uProjInv * vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
        return p.xyz / p.w;
      }
      float hash(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
      void main() {
        float d = texture2D(tDepth, vUv).x;
        if (d >= 1.0) { gl_FragColor = vec4(1.0); return; }
        vec3 p = viewPos(vUv);
        vec3 n = normalize(cross(dFdx(p), dFdy(p)));
        // Rayon en pixels du disque de recherche (uRadius mètres à cette distance).
        float rPx = clamp(uRadius * uProjScale / -p.z, 2.0, 120.0);
        float a0 = hash(gl_FragCoord.xy) * 6.2831853;
        float occ = 0.0;
        for (int i = 0; i < SAMPLES; i++) {
          float fi = float(i) + 0.5;
          float a = a0 + fi * 2.39996323;
          vec2 uv = vUv + vec2(cos(a), sin(a)) * (rPx * sqrt(fi / float(SAMPLES))) * uTexel;
          vec3 v = viewPos(uv) - p;
          float dist2 = dot(v, v);
          float range = 1.0 - smoothstep(0.0, uRadius * uRadius, dist2);
          occ += max(dot(v, n) - 0.02 * -p.z, 0.0) / (dist2 + 0.05) * range;
        }
        gl_FragColor = vec4(vec3(clamp(1.0 - occ * 2.0 / float(SAMPLES), 0.0, 1.0)), 1.0);
      }`,
    depthTest: false,
    depthWrite: false,
  });

  // ---- Atmosphère -------------------------------------------------------------------
  // Uniforms partagés par la passe finale et la lumière de l'air (demi-résolution).
  const atmoU = {
    tDepth: { value: null },
    uProjInv: { value: new Matrix4() },
    uCamWorld: { value: new Matrix4() },
    uCamPos: { value: new Vector3() },
    uAtmo: { value: new Vector4() },
    uAtmoAmb: { value: new Color() },
    uSunDir: { value: new Vector3() },
    uSunCol: { value: new Color() },
    uSunG: { value: 0.7 },
    tField: { value: null },
    uFieldMin: { value: new Vector3() },
    uFieldSize: { value: new Vector3(1, 1, 1) },
    uFieldRot: { value: new Matrix3() },
    uFieldScale: { value: new Color() },
    uFieldTint: { value: 1 },
    tShadow: { value: null as Texture | null },
    uShadowMat: { value: new Matrix4() },
    uShadowBias: { value: 0 },
    uShaftCol: { value: new Color() },
  };
  const atmoMat = new ShaderMaterial({
    defines: { ATMO_STEPS: 4, PROBES: 0, SHAFTS: 0, SHAFT_PCF: 0, SHAFT_STEPS: 24 },
    uniforms: atmoU,
    vertexShader: VERT,
    fragmentShader: ATMO_AIR_FRAG,
    depthTest: false,
    depthWrite: false,
  });

  // ---- Passe finale ------------------------------------------------------------------
  const final = new ShaderMaterial({
    defines: { BLOOM: 0, AO: 0, TONE: 0, ATMO: 0, ATMO_PROBES: 0, HALOS: 0 },
    uniforms: {
      tColor: { value: null },
      ...atmoU,
      tAtmoL: { value: null },
      uAtmoTexel: { value: new Vector2() },
      uHaloN: { value: 0 },
      uHaloPos: { value: Array.from({ length: MAX_HALOS }, () => new Vector3()) },
      uHaloCol: { value: Array.from({ length: MAX_HALOS }, () => new Vector3()) },
      uHaloR: { value: new Array<number>(MAX_HALOS).fill(0) },
      uHaloScr: { value: Array.from({ length: MAX_HALOS }, () => new Vector3()) },
      tBloom: { value: null },
      tAo: { value: null },
      uAoTexel: { value: new Vector2() },
      uStrength: { value: 0 },
      uAoIntensity: { value: 0 },
      uExposure: { value: 1 },
      toneMappingExposure: { value: 1 },
    },
    vertexShader: VERT,
    fragmentShader: /* glsl */ `
      #include <common>
      #include <tonemapping_pars_fragment>
      varying vec2 vUv;
      uniform sampler2D tColor;
      uniform sampler2D tBloom;
      uniform sampler2D tAo;
      uniform vec2 uAoTexel;
      uniform float uStrength;
      uniform float uAoIntensity;
      uniform float uExposure;
      #if ATMO || HALOS
        ${ATMO_GLSL}
      #endif
      #if HALOS
        // Lampes : position, couleur (× intensité × densité / 4π), rayon du halo ; position à
        // l'écran (uv) et distance à la caméra (z) pour les effacer derrière un mur (x < 0 : hors champ).
        uniform int uHaloN;
        uniform vec3 uHaloPos[${MAX_HALOS}];
        uniform vec3 uHaloCol[${MAX_HALOS}];
        uniform float uHaloR[${MAX_HALOS}];
        uniform vec3 uHaloScr[${MAX_HALOS}];
        // Distance de la caméra à la surface vue en uv.
        float sceneDistAt(vec2 uv) {
          float d = texture2D(tDepth, uv).x;
          if (d >= 1.0) return 1e9;
          vec4 v = uProjInv * vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
          return length(v.xyz / v.w);
        }
        // Lumière d'une lampe diffusée par l'air le long du rayon (de 0 à len, dans sa sphère) :
        // intégrale exacte de 1 / r² (diffusion uniforme), plus douce vers le bord du halo.
        vec3 halos(vec3 dir, float len) {
          vec3 sum = vec3(0.0);
          for (int i = 0; i < ${MAX_HALOS}; i++) {
            if (i >= uHaloN) break;
            vec3 rel = uHaloPos[i] - uCamPos;
            float tc = dot(rel, dir);
            float h2 = max(dot(rel, rel) - tc * tc, 0.0225);
            float R = uHaloR[i];
            if (h2 >= R * R) continue;
            float h = sqrt(h2);
            float chord = sqrt(R * R - h2);
            float t0 = max(0.0, tc - chord);
            float t1 = min(len, tc + chord);
            if (t1 <= t0) continue;
            float I = (atan((t1 - tc) / h) - atan((t0 - tc) / h)) / h;
            float edge = 1.0 - h / R;
            // Lampe cachée par une surface bien devant elle (mur) : halo effacé.
            vec3 sc = uHaloScr[i];
            float vis = sc.x < 0.0 ? 1.0 : 1.0 - smoothstep(0.5, 3.0, sc.z - sceneDistAt(sc.xy));
            sum += uHaloCol[i] * (I * edge * edge * vis);
          }
          return sum;
        }
      #endif
      #if ATMO
        #if ATMO_PROBES
          uniform sampler2D tAtmoL;
          uniform vec2 uAtmoTexel;
        #endif
        vec3 atmosphere(vec3 c) {
          vec3 dir;
          float len;
          atmoRay(vUv, dir, len);
          float T = atmoT(dir, len);
          #if ATMO_PROBES
            // Lumière de l'air calculée en demi-résolution (sondes) : elle varie lentement.
            // 4 lectures filtrées (16 texels) : adoucit le bruit des rais.
            vec2 e = uAtmoTexel * 0.75;
            vec3 L = 0.25 * (texture2D(tAtmoL, vUv + vec2(-e.x, -e.y)).rgb + texture2D(tAtmoL, vUv + vec2(e.x, -e.y)).rgb
              + texture2D(tAtmoL, vUv + vec2(-e.x, e.y)).rgb + texture2D(tAtmoL, vUv + vec2(e.x, e.y)).rgb);
          #else
            vec3 L = atmoOutside(dir);
          #endif
          return c * T + L * (1.0 - T);
        }
      #endif
      void main() {
        vec3 c = texture2D(tColor, vUv).rgb;
        // Pixel exactement noir (faces arrière des murs) : inchangé.
        bool black = max(c.r, max(c.g, c.b)) <= 0.0;
        #if AO
          // Léger flou de l'AO (5 échantillons) pour masquer le bruit.
          float ao = texture2D(tAo, vUv).r * 0.4
            + (texture2D(tAo, vUv + vec2(uAoTexel.x, 0.0)).r + texture2D(tAo, vUv - vec2(uAoTexel.x, 0.0)).r
            + texture2D(tAo, vUv + vec2(0.0, uAoTexel.y)).r + texture2D(tAo, vUv - vec2(0.0, uAoTexel.y)).r) * 0.15;
          c *= mix(1.0, ao, uAoIntensity);
        #endif
        #if ATMO
          if (!black) c = atmosphere(c);
        #endif
        #if HALOS
          if (!black) {
            vec3 hdir;
            float hlen;
            atmoRay(vUv, hdir, hlen);
            c += halos(hdir, hlen);
          }
        #endif
        #if BLOOM
          c += texture2D(tBloom, vUv).rgb * uStrength;
        #endif
        c *= uExposure;
        #if TONE == 1
          c = ACESFilmicToneMapping(c);
        #elif TONE == 2
          c = AgXToneMapping(c);
        #elif TONE == 3
          c = NeutralToneMapping(c);
        #elif TONE == 4
          c = ReinhardToneMapping(c);
        #endif
        // Faces arrière : noir pur, même après le tone mapping (AgX relève légèrement le noir).
        if (black) c = vec3(0.0);
        gl_FragColor = vec4(c, 1.0);
        #include <colorspace_fragment>
      }`,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });

  const quad = new FullScreenQuad();
  const draw = (m: ShaderMaterial, out: WebGLRenderTarget | null) => {
    quad.material = m;
    renderer.setRenderTarget(out);
    quad.render(renderer);
  };

  function bloom(src: Texture) {
    prefilter.uniforms.tColor.value = src;
    prefilter.uniforms.uTexel.value.set(1 / size.x, 1 / size.y);
    prefilter.uniforms.uThreshold.value = cfg.bloomThreshold;
    draw(prefilter, mips[0]);
    for (let i = 1; i < mips.length; i++) {
      down.uniforms.tSrc.value = mips[i - 1].texture;
      down.uniforms.uTexel.value.set(1 / mips[i - 1].width, 1 / mips[i - 1].height);
      draw(down, mips[i]);
    }
    up.uniforms.uRadius.value = cfg.bloomRadius;
    let small = mips[mips.length - 1];
    for (let i = mips.length - 2; i >= 0; i--) {
      up.uniforms.tSmall.value = small.texture;
      up.uniforms.tCur.value = mips[i].texture;
      up.uniforms.uTexel.value.set(1 / small.width, 1 / small.height);
      draw(up, ups[i]);
      small = ups[i];
    }
    return ups[0].texture;
  }

  function syncDefines() {
    const d = final.defines as Record<string, number>;
    const next = { BLOOM: bloomOn() ? 1 : 0, AO: aoOn() ? 1 : 0, TONE: TONE[cfg.toneMapping], ATMO: atmoOn() ? 1 : 0, ATMO_PROBES: airOn() ? 1 : 0, HALOS: halosOn() ? 1 : 0 };
    if ((Object.keys(next) as (keyof typeof next)[]).some((k) => d[k] !== next[k])) {
      Object.assign(d, next);
      final.needsUpdate = true;
    }
  }

  /**
   * Rend l'image : directe si aucun effet, sinon HDR → flou → bloom / AO → exposition et
   * tone mapping. `dofAmount` : part du flou de profondeur (0 : coupé).
   */
  function render(scene: Scene, camera: PerspectiveCamera, focusDistance: number, dofAmount: number) {
    if (dofModeOff) dofAmount = 0;
    // Debug (back-office) : image brute, sans flou ni effets, couleurs exactes.
    if (bypass) {
      if (sceneRT) release();
      dof.release();
      renderer.render(scene, camera);
      return;
    }
    if (!active()) {
      if (sceneRT) release();
      dof.render(scene, camera, focusDistance, dofAmount);
      return;
    }
    dof.release();
    ensure();
    syncDefines();
    renderer.setRenderTarget(sceneRT);
    renderer.render(scene, camera);
    let color: Texture = sceneRT!.texture;
    if (dof.enabled && dofRT && dofAmount > 0.001) {
      dof.pass(color, sceneRT!.depthTexture!, camera, focusDistance, dofAmount, dofRT);
      color = dofRT.texture;
    }
    const u = final.uniforms;
    if (aoOn() && aoRT) {
      aoMat.uniforms.tDepth.value = sceneRT!.depthTexture;
      aoMat.uniforms.uProjInv.value.copy(camera.projectionMatrixInverse);
      // Pixels par mètre à 1 m de distance (cible de l'AO en demi-résolution).
      aoMat.uniforms.uProjScale.value = aoRT.height / (2 * Math.tan((camera.fov * Math.PI) / 360));
      aoMat.uniforms.uRadius.value = cfg.aoRadius;
      aoMat.uniforms.uTexel.value.set(1 / aoRT.width, 1 / aoRT.height);
      draw(aoMat, aoRT);
      u.tAo.value = aoRT.texture;
      u.uAoTexel.value.set(1 / aoRT.width, 1 / aoRT.height);
      u.uAoIntensity.value = cfg.aoIntensity;
    }
    if (bloomOn() && mips.length) {
      u.tBloom.value = bloom(color);
      u.uStrength.value = cfg.bloomStrength;
    }
    if (atmoOn() || halosOn()) airCamera(camera);
    if (atmoOn()) atmo();
    if (halosOn()) lamps(camera);
    u.tColor.value = color;
    u.uExposure.value = cfg.exposure;
    draw(final, null);
  }

  const tmp = new Color();
  /** Rayons de la caméra (atmosphère et halos) : profondeur, matrices, distance max. */
  function airCamera(camera: PerspectiveCamera) {
    const u = final.uniforms;
    u.tDepth.value = sceneRT!.depthTexture;
    u.uProjInv.value.copy(camera.projectionMatrixInverse);
    u.uCamWorld.value.copy(camera.matrixWorld);
    u.uCamPos.value.setFromMatrixPosition(camera.matrixWorld);
    u.uAtmo.value.w = Math.max(1, cfg.atmoMaxDistance);
  }
  const scr = new Vector3();
  /** Halos : lampes les plus proches de la caméra (au plus MAX_HALOS). */
  function lamps(camera: PerspectiveCamera) {
    const u = final.uniforms;
    const cam = u.uCamPos.value as Vector3;
    const list = [...atmoLight.lamps].sort((a, b) => a.position.distanceToSquared(cam) - b.position.distanceToSquared(cam)).slice(0, MAX_HALOS);
    u.uHaloN.value = list.length;
    list.forEach((l, i) => {
      u.uHaloPos.value[i].copy(l.position);
      // Intensité (éclairement à 1 m) × densité / 4π : radiance diffusée par l'air (× 1/r² intégré).
      const k = (l.intensity * cfg.haloDensity) / (4 * Math.PI);
      u.uHaloCol.value[i].set(l.color.r * k, l.color.g * k, l.color.b * k);
      u.uHaloR.value[i] = Math.max(0.5, l.distance > 0 ? Math.min(l.distance, cfg.haloRadius) : cfg.haloRadius);
      scr.copy(l.position).project(camera);
      const inside = scr.z < 1 && Math.abs(scr.x) <= 1 && Math.abs(scr.y) <= 1;
      u.uHaloScr.value[i].set(inside ? scr.x * 0.5 + 0.5 : -1, scr.y * 0.5 + 0.5, l.position.distanceTo(cam));
    });
  }
  function atmo() {
    const u = final.uniforms;
    const L = atmoLight;
    // Hauteur coupée (comparaison) : densité uniforme, celle du niveau de référence.
    const falloff = cut('atmoHeight') ? 0 : Math.max(0, cfg.atmoFalloff);
    u.uAtmo.value.set(Math.max(0, cfg.atmoDensity), L.groundY + cfg.atmoHeight, falloff, Math.max(1, cfg.atmoMaxDistance));
    const albedo = tmp.set(cfg.atmoColor);
    u.uAtmoAmb.value.copy(L.ambient).multiply(albedo);
    u.uSunDir.value.copy(L.sunDir);
    u.uSunCol.value.copy(L.sunColor).multiply(albedo).multiplyScalar(cut('atmoSun') ? 0 : Math.max(0, cfg.atmoSunGlow));
    u.uSunG.value = Math.min(0.95, Math.max(0, cfg.atmoSunFocus));
    const f = L.field;
    if (!f || !airOn() || !atmoRT) return;
    u.uFieldMin.value.copy(f.min);
    u.uFieldSize.value.copy(f.size);
    u.uFieldRot.value.copy(f.rot);
    if (probesOn()) {
      u.tField.value = f.texture;
      // Bande 0 → lumière moyenne (radiance) : × Y00 ; gain d'adaptation de l'œil des sondes.
      u.uFieldScale.value.copy(albedo).multiplyScalar(0.282095 * f.gain);
      u.uFieldTint.value = Math.min(1, cfg.atmoProbeTint);
    }
    const sh = L.shadow;
    if (shaftsOn() && sh) {
      u.tShadow.value = sh.map;
      u.uShadowMat.value.copy(sh.matrix);
      u.uShadowBias.value = sh.bias;
      u.uShaftCol.value.copy(L.sunColor).multiply(albedo).multiplyScalar(cfg.atmoShafts);
    }
    const next = { ATMO_STEPS: low() ? 2 : 4, PROBES: probesOn() ? 1 : 0, SHAFTS: shaftsOn() ? 1 : 0, SHAFT_PCF: sh?.pcf ? 1 : 0, SHAFT_STEPS: low() ? 12 : 24 };
    const d = atmoMat.defines as Record<string, number>;
    if ((Object.keys(next) as (keyof typeof next)[]).some((k) => d[k] !== next[k])) {
      Object.assign(d, next);
      atmoMat.needsUpdate = true;
    }
    draw(atmoMat, atmoRT);
    u.tAtmoL.value = atmoRT.texture;
    u.uAtmoTexel.value.set(1 / atmoRT.width, 1 / atmoRT.height);
  }

  let bypass = false;
  return {
    render,
    /** Debug : rendu direct, sans aucun effet (jusqu'à l'appel inverse). */
    setBypass(on: boolean) {
      bypass = on;
    },
    get settings(): Readonly<PostConfig> {
      return cfg;
    },
    /** Réglages à chaud (onglet Rendu, timelines). */
    set(patch: Partial<PostConfig>) {
      cfg = normalizePost({ ...cfg, ...patch });
    },
    /** Comparaison (back-office, jamais enregistrée) : effets coupés. */
    setCompare(patch: Partial<PostCompare>) {
      compare = { ...compare, ...patch };
    },
    /** Mode de rendu : effets coupés (en plus de la comparaison) et flou de profondeur. */
    setModeOff(patch: Partial<PostCompare>, dofOff: boolean) {
      modeOff = { ...NO_COMPARE, ...patch };
      dofModeOff = dofOff;
    },
    get compare(): Readonly<PostCompare> {
      return compare;
    },
    /** Lumière de la scène pour l'atmosphère (chaque image, objets réutilisés). */
    atmoLight,
    /** Effets réellement actifs (qualité comprise). */
    stats: () => ({ active: active(), bloom: bloomOn(), ao: aoOn(), atmo: atmoOn(), atmoProbes: probesOn(), shafts: shaftsOn(), halos: halosOn(), low: low(), bloomLevels: mips.length }),
    dispose() {
      release();
      quad.dispose();
      for (const m of [prefilter, down, up, aoMat, atmoMat, final]) m.dispose();
    },
  };
}
export type Post = ReturnType<typeof createPost>;
