import { Mesh, type Material, type Object3D, type WebGLProgramParametersWithUniforms, type WebGLRenderer } from 'three';
import { NEUTRAL_COLOR, type ObjectColor } from '../config/scene-model';

/**
 * Réglage colorimétrique PROPRE À CHAQUE OBJET (outliner) : teinte, saturation,
 * contraste, luminosité, gamma, ombres, hautes lumières. S'ajoute au réglage de son
 * matériau (clay ou scan, commun à tous les objets de la famille) et s'applique après lui.
 *
 * Chaque objet a ses propres uniforms : un réglage à chaud ne touche que lui, sans
 * recompiler les shaders. Injecté juste après la lecture de la texture (<map_fragment>),
 * avant la couleur de coupe des faces arrière. Calculs en sRGB approché (gamma 2.2).
 *
 * À appliquer APRÈS la découpe et AVANT le réglage du matériau : chaque effet insère
 * son code juste après <map_fragment>, le dernier appliqué passe donc en premier.
 */
type Uniforms = Record<'uObjHue' | 'uObjSaturation' | 'uObjContrast' | 'uObjBrightness' | 'uObjGamma' | 'uObjShadows' | 'uObjHighlights', { value: number }>;

const PARS = /* glsl */ `
  uniform float uObjHue;
  uniform float uObjSaturation;
  uniform float uObjContrast;
  uniform float uObjBrightness;
  uniform float uObjGamma;
  uniform float uObjShadows;
  uniform float uObjHighlights;`;
const GRADE = /* glsl */ `
  #include <map_fragment>
  {
    vec3 g = pow(max(diffuseColor.rgb, 0.0), vec3(1.0 / 2.2));
    const vec3 k = vec3(0.57735);
    float ca = cos(uObjHue), sa = sin(uObjHue);
    g = g * ca + cross(k, g) * sa + k * dot(k, g) * (1.0 - ca);
    float luma = dot(g, vec3(0.2126, 0.7152, 0.0722));
    g = mix(vec3(luma), g, uObjSaturation);
    g = (g - 0.5) * uObjContrast + 0.5;
    float wS = 1.0 - smoothstep(0.0, 0.55, luma);
    float wH = smoothstep(0.45, 1.0, luma);
    g += uObjShadows * 0.35 * wS + uObjHighlights * 0.35 * wH;
    g += uObjBrightness;
    g = pow(clamp(g, 0.0, 1.0), vec3(1.0 / uObjGamma));
    diffuseColor.rgb = pow(g, vec3(2.2));
  }`;

export function createObjectGrade() {
  const byObject = new Map<string, Uniforms>();
  const done = new WeakSet<Material>();

  function uniformsOf(id: string) {
    let u = byObject.get(id);
    if (!u) {
      u = {
        uObjHue: { value: 0 },
        uObjSaturation: { value: 1 },
        uObjContrast: { value: 1 },
        uObjBrightness: { value: 0 },
        uObjGamma: { value: 1 },
        uObjShadows: { value: 0 },
        uObjHighlights: { value: 0 },
      };
      byObject.set(id, u);
    }
    return u;
  }

  /** Règle les uniforms d'un objet (valeurs absentes : neutres). */
  function set(id: string, color: ObjectColor | undefined) {
    const c = { ...NEUTRAL_COLOR, ...color };
    const u = uniformsOf(id);
    u.uObjHue.value = (c.hue * Math.PI) / 180;
    u.uObjSaturation.value = c.saturation;
    u.uObjContrast.value = c.contrast;
    u.uObjBrightness.value = c.brightness;
    u.uObjGamma.value = Math.max(c.gamma, 0.01);
    u.uObjShadows.value = c.shadows;
    u.uObjHighlights.value = c.highlights;
  }

  /** Injecte le réglage dans les matériaux de l'objet (une fois par matériau). */
  function apply(root: Object3D, id: string, color: ObjectColor | undefined) {
    const u = uniformsOf(id);
    set(id, color);
    root.traverse((o) => {
      if (!(o instanceof Mesh)) return;
      for (const m of (Array.isArray(o.material) ? o.material : [o.material]) as Material[]) {
        if (done.has(m)) continue;
        done.add(m);
        const prevCompile = m.onBeforeCompile.bind(m);
        const prevKey = m.customProgramCacheKey.bind(m);
        m.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms, renderer: WebGLRenderer) => {
          prevCompile(shader, renderer);
          Object.assign(shader.uniforms, u);
          shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>\n${PARS}`).replace('#include <map_fragment>', GRADE);
        };
        m.customProgramCacheKey = () => `${prevKey()}|objGrade`;
        m.needsUpdate = true;
      }
    });
  }

  return { apply, set };
}
