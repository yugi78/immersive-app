import { Color, Matrix4, SRGBColorSpace, Vector3, type Camera, type Material, type Object3D } from 'three';

/**
 * APPARITION PAR VAGUES D'UN NUAGE DE SPLATS (arrivée au sol).
 *
 * Retouche du shader de Spark, au même endroit que l'assombrissement des zones : pour les
 * splats des nuages visés (plages d'indices dans l'accumulateur de Spark), la distance du
 * centre du splat à l'épicentre, déformée par un bruit 3D, est comparée à deux fronts :
 * - au-delà du 1er front : splat retiré du dessin (rien à afficher, rien à payer) ;
 * - entre les deux fronts : splat réduit (petits points) ;
 * - derrière le 2d front : taille normale ; sur le front lui-même, une teinte (lisière).
 * Mode « caché » : tous les splats visés sont retirés (préchargement pendant la descente).
 */

/** Plages de splats visées au plus (nuages). */
const RANGES = 4;

const GLSL = /* glsl */ `
uniform float uRevealOn;
uniform mat4 uRevealCamWorld;
uniform vec3 uRevealCenter;
uniform float uRevealR1;
uniform float uRevealR2;
uniform float uRevealNoise;
uniform float uRevealNoiseScale;
uniform float uRevealSmall;
uniform float uRevealEdge;
uniform float uRevealColorOn;
uniform vec3 uRevealColor;
uniform int uRevealN;
uniform uvec2 uRevealRange[${RANGES}];
float revealK = 1.0;
float rvHash(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
float rvNoise(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(rvHash(i), rvHash(i + vec3(1.0, 0.0, 0.0)), f.x), mix(rvHash(i + vec3(0.0, 1.0, 0.0)), rvHash(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
    mix(mix(rvHash(i + vec3(0.0, 0.0, 1.0)), rvHash(i + vec3(1.0, 0.0, 1.0)), f.x), mix(rvHash(i + vec3(0.0, 1.0, 1.0)), rvHash(i + vec3(1.0, 1.0, 1.0)), f.x), f.y),
    f.z);
}
`;

const MAIN = /* glsl */ `
    revealK = 1.0;
    if (uRevealOn > 0.5) {
      bool rvIn = false;
      for (int k = 0; k < ${RANGES}; k++) {
        if (k >= uRevealN) break;
        if (splatIndex >= uRevealRange[k].x && splatIndex < uRevealRange[k].y) { rvIn = true; break; }
      }
      if (rvIn) {
        vec3 rvW = (uRevealCamWorld * vec4(viewCenter, 1.0)).xyz;
        float rvD = distance(rvW, uRevealCenter) + (rvNoise(rvW * uRevealNoiseScale) * 2.0 - 1.0) * uRevealNoise;
        if (rvD > uRevealR1) return;
        float rvT1 = clamp((uRevealR1 - rvD) / uRevealEdge, 0.0, 1.0);
        float rvT2 = clamp((uRevealR2 - rvD) / uRevealEdge, 0.0, 1.0);
        revealK = mix(uRevealSmall * rvT1, 1.0, rvT2 * rvT2 * (3.0 - 2.0 * rvT2));
        vRgba.rgb = mix(vRgba.rgb, uRevealColor, 4.0 * rvT2 * (1.0 - rvT2) * uRevealColorOn);
      }
    }
`;

export interface RevealSettings {
  durationMs: number;
  /** Portée des vagues (m) : rayon atteint en fin d'apparition. */
  range: number;
  /** Amplitude du bruit sur les fronts (m) et taille de ses motifs (m). */
  noise: number;
  noiseSize: number;
  /** Taille des splats dans la 1re vague (part de leur taille). */
  small: number;
  /** Retard de la 2de vague (part de la durée). */
  delay: number;
  /** Largeur des fronts (m). */
  edge: number;
  /** Teinte du front de la 2de vague (#rrggbb) ou null. */
  color: string | null;
}

type SparkLike = Object3D & { material: Material; display?: { mapping?: { node: object; base: number; count: number }[] } };

export function createSplatReveal() {
  const uniforms = {
    uRevealOn: { value: 0 },
    uRevealCamWorld: { value: new Matrix4() },
    uRevealCenter: { value: new Vector3() },
    uRevealR1: { value: -1 },
    uRevealR2: { value: -1 },
    uRevealNoise: { value: 3 },
    uRevealNoiseScale: { value: 1 / 6 },
    uRevealSmall: { value: 0.15 },
    uRevealEdge: { value: 2 },
    uRevealColorOn: { value: 0 },
    uRevealColor: { value: new Vector3(1, 1, 1) },
    uRevealN: { value: 0 },
    uRevealRange: { value: new Uint32Array(RANGES * 2) },
  };
  let spark: SparkLike | null = null;
  let targets: Set<object> = new Set();
  let run: { s: RevealSettings; t: number; paused?: boolean } | null = null;
  let installed = false;

  function applyToSpark(s: SparkLike) {
    const mat = s.material as unknown as { vertexShader: string; uniforms: Record<string, unknown>; needsUpdate: boolean };
    const vs = mat.vertexShader;
    const at = 'vRgba = rgba;\n';
    const px = 'vec2 pixelOffset = position.x * eigenVec1 * scale1 + position.y * eigenVec2 * scale2;';
    if (!vs.includes(at) || !vs.includes(px) || !/uint splatIndex = /.test(vs)) {
      console.warn('[apparition] shader Spark inattendu : apparition par vagues indisponible');
      return;
    }
    const head = vs.indexOf('void main');
    mat.vertexShader = `${vs.slice(0, head)}${GLSL}\n${vs.slice(head)}`
      .replace(at, `${at}${MAIN}`)
      // Taille à l'écran : réduite dans la 1re vague, au moins ≈ 1,5 px pour rester visible.
      .replace(px, 'vec2 pixelOffset = (position.x * eigenVec1 * scale1 + position.y * eigenVec2 * scale2) * max(revealK, min(1.0, 1.5 / max(scale1, 1e-3)));');
    Object.assign(mat.uniforms, uniforms);
    mat.needsUpdate = true;
    spark = s;
    installed = true;
    const prev = s.onBeforeRender.bind(s);
    s.onBeforeRender = (renderer, scene, camera: Camera, ...rest) => {
      if (uniforms.uRevealOn.value) {
        uniforms.uRevealCamWorld.value.copy(camera.matrixWorld);
        syncRanges();
      }
      prev(renderer, scene, camera, ...rest);
    };
  }

  /** Plages d'indices des nuages visés (l'accumulateur de Spark change avec la visibilité). */
  function syncRanges() {
    const mapping = spark?.display?.mapping;
    if (!Array.isArray(mapping)) {
      uniforms.uRevealN.value = 0;
      return;
    }
    const flat = uniforms.uRevealRange.value;
    let n = 0;
    for (const m of mapping) {
      if (n >= RANGES) break;
      if (!targets.has(m.node)) continue;
      flat[n * 2] = m.base;
      flat[n * 2 + 1] = m.base + m.count;
      n++;
    }
    uniforms.uRevealN.value = n;
  }

  /** Splats visés retirés du dessin (nuage visible mais caché : Spark le prépare). */
  function hide(t: Set<object>) {
    if (!installed || !t.size) return;
    targets = t;
    run = null;
    uniforms.uRevealOn.value = 1;
    uniforms.uRevealR1.value = -1e6;
    uniforms.uRevealR2.value = -1e6;
  }

  /** Lance les vagues depuis `center`. */
  function start(t: Set<object>, center: Vector3, s: RevealSettings) {
    if (!installed || !t.size) return off();
    targets = t;
    uniforms.uRevealCenter.value.copy(center);
    uniforms.uRevealNoise.value = s.noise;
    uniforms.uRevealNoiseScale.value = 1 / Math.max(s.noiseSize, 0.1);
    uniforms.uRevealSmall.value = s.small;
    uniforms.uRevealEdge.value = Math.max(s.edge, 0.05);
    uniforms.uRevealColorOn.value = s.color ? 1 : 0;
    if (s.color) {
      const c = new Color(s.color).getRGB(new Color(), SRGBColorSpace);
      uniforms.uRevealColor.value.set(c.r, c.g, c.b);
    }
    uniforms.uRevealOn.value = 1;
    run = { s, t: 0 };
    place(0);
  }

  /** Départ lent près de la caméra (on voit la vague partir), arrivée douce au loin. */
  const easeOut = (x: number) => x * x * (3 - 2 * x);
  function place(k: number) {
    if (!run) return;
    const { s } = run;
    // Les fronts partent un peu « avant » l'épicentre (bruit) et dépassent la portée en fin.
    const reach = s.range + s.noise + s.edge;
    const k2 = Math.max(0, (k - s.delay) / Math.max(1 - s.delay, 1e-3));
    uniforms.uRevealR1.value = -s.noise + (reach + s.noise) * easeOut(Math.min(k / Math.max(1 - s.delay, 0.05), 1));
    uniforms.uRevealR2.value = -s.noise - s.edge + (reach + s.noise + s.edge) * easeOut(k2);
  }

  /** Avance les vagues ; vrai tant qu'elles courent. */
  function update(delta: number) {
    if (!run) return false;
    if (run.paused) return true;
    run.t += delta * 1000;
    const k = Math.min(run.t / Math.max(run.s.durationMs, 1), 1);
    place(k);
    if (k >= 1) off();
    return true;
  }

  function off() {
    run = null;
    uniforms.uRevealOn.value = 0;
    uniforms.uRevealN.value = 0;
  }

  return {
    /** Essais (?debug) : vagues figées à une part de la durée (null : reprise). */
    seek(k: number | null) {
      if (!run) return;
      run.paused = k !== null;
      if (k !== null) {
        run.t = k * run.s.durationMs;
        place(k);
      }
    },
    applyToSpark,
    hide,
    start,
    update,
    off,
    get running() {
      return !!run;
    },
    get active() {
      return uniforms.uRevealOn.value === 1;
    },
  };
}
