import {
  DepthTexture,
  HalfFloatType,
  LinearFilter,
  Matrix4,
  ShaderMaterial,
  Vector2,
  WebGLRenderTarget,
  type PerspectiveCamera,
  type Scene,
  type Texture,
  type WebGLRenderer,
} from 'three';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { lowQuality, normalizePost, type PostConfig } from '../config/post';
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
 */

type Dof = ReturnType<typeof createDof>;

const VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }`;

const TONE: Record<PostConfig['toneMapping'], number> = { none: 0, aces: 1, agx: 2, neutral: 3, reinhard: 4 };

export function createPost(opts: { renderer: WebGLRenderer; dof: Dof; initial?: Partial<PostConfig>; mobile: boolean }) {
  const { renderer, dof, mobile } = opts;
  let cfg = normalizePost(opts.initial);
  const size = new Vector2();
  const rt = (w: number, h: number, extra: ConstructorParameters<typeof WebGLRenderTarget>[2] = {}) =>
    new WebGLRenderTarget(w, h, { type: HalfFloatType, minFilter: LinearFilter, magFilter: LinearFilter, depthBuffer: false, ...extra });

  // ---- Cibles ----------------------------------------------------------------------
  let sceneRT: WebGLRenderTarget | null = null;
  let dofRT: WebGLRenderTarget | null = null;
  let aoRT: WebGLRenderTarget | null = null;
  let mips: WebGLRenderTarget[] = [];
  let ups: WebGLRenderTarget[] = [];
  let key = '';

  const low = () => lowQuality(cfg.quality, mobile);
  const bloomOn = () => cfg.bloomEnabled && cfg.bloomStrength > 0;
  const aoOn = () => cfg.aoEnabled && cfg.aoIntensity > 0 && !low();
  /** Au moins un effet actif : sinon rendu direct (identique à avant). */
  const active = () => cfg.exposure !== 1 || cfg.toneMapping !== 'none' || bloomOn() || aoOn();

  function release() {
    for (const t of [sceneRT, dofRT, aoRT, ...mips, ...ups]) {
      t?.depthTexture?.dispose();
      t?.dispose();
    }
    sceneRT = dofRT = aoRT = null;
    mips = [];
    ups = [];
    key = '';
  }

  function ensure() {
    renderer.getDrawingBufferSize(size);
    const w = size.x;
    const h = size.y;
    const k = `${w}x${h}|${low()}|${bloomOn()}|${aoOn()}|${dof.enabled}`;
    if (k === key) return;
    release();
    key = k;
    sceneRT = rt(w, h, { depthBuffer: true, samples: 4, depthTexture: new DepthTexture(w, h) });
    if (dof.enabled) dofRT = rt(w, h);
    if (aoOn()) aoRT = rt(Math.max(1, w >> 1), Math.max(1, h >> 1));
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

  // ---- Passe finale ------------------------------------------------------------------
  const final = new ShaderMaterial({
    defines: { BLOOM: 0, AO: 0, TONE: 0 },
    uniforms: {
      tColor: { value: null },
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
    const next = { BLOOM: bloomOn() ? 1 : 0, AO: aoOn() ? 1 : 0, TONE: TONE[cfg.toneMapping] };
    if (d.BLOOM !== next.BLOOM || d.AO !== next.AO || d.TONE !== next.TONE) {
      Object.assign(d, next);
      final.needsUpdate = true;
    }
  }

  /**
   * Rend l'image : directe si aucun effet, sinon HDR → flou → bloom / AO → exposition et
   * tone mapping. `dofAmount` : part du flou de profondeur (0 : coupé).
   */
  function render(scene: Scene, camera: PerspectiveCamera, focusDistance: number, dofAmount: number) {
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
    u.tColor.value = color;
    u.uExposure.value = cfg.exposure;
    draw(final, null);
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
    /** Effets réellement actifs (qualité comprise). */
    stats: () => ({ active: active(), bloom: bloomOn(), ao: aoOn(), low: low(), bloomLevels: mips.length }),
    dispose() {
      release();
      quad.dispose();
      for (const m of [prefilter, down, up, aoMat, final]) m.dispose();
    },
  };
}
export type Post = ReturnType<typeof createPost>;
