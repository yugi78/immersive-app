import {
  Color,
  EquirectangularReflectionMapping,
  Mesh,
  MeshStandardMaterial,
  PMREMGenerator,
  Scene,
  type Material,
  type Object3D,
  type Texture,
  type WebGLRenderer,
  type WebGLRenderTarget,
} from 'three';
import { HDRLoader } from 'three/examples/jsm/loaders/HDRLoader.js';
import { DEFAULT_ENVIRONMENT, type EnvironmentDef } from '../config/scene-model';

/**
 * Éclairage des matériaux éclairés (MeshStandardMaterial) : ENVIRONNEMENT (lumière ambiante
 * globale, sans ombre), couleur unie ou image HDR, avec intensité, rotation et teinte.
 *
 * Principe : la texture du scan contient déjà la lumière du jour photographiée. Le
 * spéculaire est éteint (rugosité 1, métal 0, reflets nuls) : seul l'éclairage diffus
 * reste, soit texture × lumière reçue. Avec un environnement blanc uniforme d'intensité 1,
 * un matériau éclairé rend donc exactement sa texture, comme sans ombrage. Les autres
 * lumières (soleil, lumières ponctuelles) s'y AJOUTENT.
 *
 * Coût : une lecture de la carte d'environnement préfiltrée (PMREM) par pixel ; la carte
 * n'est recalculée qu'au changement de couleur ou de fichier (pas à chaque image).
 * Les matériaux sans ombrage (MeshBasicMaterial) ne sont pas concernés.
 */
export function createLighting(renderer: WebGLRenderer, scene: Scene, initial: EnvironmentDef | undefined, withBase: (p: string) => string) {
  const env = { ...DEFAULT_ENVIRONMENT, ...initial };
  const pmrem = new PMREMGenerator(renderer);
  let target: WebGLRenderTarget | null = null;
  /** Fond de scène hors environnement (couleur de la brume), fixé par le viewer. */
  let fallbackBackground: Scene['background'] = scene.background;
  let showBackground = false;

  // Uniforms partagés par tous les matériaux éclairés.
  const uniforms = {
    uEnvTint: { value: new Color(env.tint) },
    uSpecular: { value: 0 },
    /** 1 : « sans éclairage » (carte) : la texture telle quelle, comme un matériau sans ombrage. */
    uNeutral: { value: 0 },
  };
  const pars = /* glsl */ `
    uniform vec3 uEnvTint;
    uniform float uSpecular;
    uniform float uNeutral;`;
  // Reflets spéculaires éteints (uSpecular = 0) : pur diffus, la texture reste la base.
  const physical = /* glsl */ `
    #include <lights_physical_fragment>
    material.specularColor *= uSpecular;
    material.specularColorBlended *= uSpecular;
    material.specularF90 *= uSpecular;`;
  // Teinte de l'environnement : sur la lumière diffuse et les reflets qu'il apporte.
  const maps = /* glsl */ `
    #include <lights_fragment_maps>
    iblIrradiance *= uEnvTint;
    radiance *= uEnvTint;`;

  // Auto-illumination : l'émission est multipliée par la texture (la texture « s'allume »).
  // Émission noire par défaut : sans effet.
  const emissive = /* glsl */ `
    #include <emissivemap_fragment>
    totalEmissiveRadiance *= diffuseColor.rgb;`;

  // Sans éclairage : la couleur de base (texture, réglages de couleur) remplace la lumière
  // calculée, faces avant seulement (les faces arrière gardent la couleur de coupe).
  const neutral = /* glsl */ `
    if (gl_FrontFacing) outgoingLight = mix(outgoingLight, diffuseColor.rgb, uNeutral);
    #include <opaque_fragment>`;

  const done = new WeakSet<Material>();
  /** Injecte teinte et spéculaire dans les matériaux éclairés de `root` (une fois chacun). */
  function apply(root: Object3D) {
    root.traverse((o) => {
      if (!(o instanceof Mesh)) return;
      for (const m of (Array.isArray(o.material) ? o.material : [o.material]) as Material[]) {
        if (!(m instanceof MeshStandardMaterial) || done.has(m)) continue;
        done.add(m);
        const prevCompile = m.onBeforeCompile.bind(m);
        const prevKey = m.customProgramCacheKey.bind(m);
        m.onBeforeCompile = (shader, r) => {
          prevCompile(shader, r);
          Object.assign(shader.uniforms, uniforms);
          shader.fragmentShader = shader.fragmentShader
            .replace('#include <common>', `#include <common>\n${pars}`)
            .replace('#include <lights_physical_fragment>', physical)
            .replace('#include <lights_fragment_maps>', maps)
            .replace('#include <emissivemap_fragment>', emissive)
            .replace('#include <opaque_fragment>', neutral);
        };
        m.customProgramCacheKey = () => `${prevKey()}|lighting`;
        m.needsUpdate = true;
      }
    });
  }

  /** Carte d'environnement d'une couleur unie (scène vide dont le fond est cette couleur). */
  function fromColor(color: string) {
    const s = new Scene();
    s.background = new Color(color);
    return pmrem.fromScene(s, 0, 0.1, 1, { size: 32 });
  }

  let hdrUrl = '';
  let hdr: Texture | null = null;
  async function loadHdr(file: string) {
    if (file === hdrUrl && hdr) return hdr;
    const tex = await new HDRLoader().loadAsync(withBase(file));
    tex.mapping = EquirectangularReflectionMapping;
    hdr?.dispose();
    hdr = tex;
    hdrUrl = file;
    return tex;
  }

  /** Recalcule la carte d'environnement (couleur ou HDR) : seulement si elle change. */
  let built = '';
  let pending: Promise<void> = Promise.resolve();
  async function rebuild() {
    const key = env.mode === 'hdr' && env.file ? `hdr:${env.file}` : `color:${env.color}`;
    if (key === built) return;
    let next: WebGLRenderTarget;
    if (env.mode === 'hdr' && env.file) {
      try {
        next = pmrem.fromEquirectangular(await loadHdr(env.file));
      } catch (err) {
        console.warn(`[viewer] environnement HDR introuvable (${env.file}) : couleur unie`, err);
        next = fromColor(env.color);
      }
    } else next = fromColor(env.color);
    target?.dispose();
    target = next;
    built = key;
    scene.environment = target.texture;
    syncBackground();
  }

  function syncBackground() {
    showBackground = env.background && !!target;
    if (showBackground) {
      // Arrière-plan : l'image HDR nette si elle existe, sinon la carte préfiltrée.
      scene.background = env.mode === 'hdr' && hdr ? hdr : target!.texture;
      scene.backgroundIntensity = env.intensity;
    } else {
      scene.background = fallbackBackground;
      scene.backgroundIntensity = 1;
    }
  }

  function sync() {
    scene.environmentIntensity = env.intensity;
    const rad = (env.rotation * Math.PI) / 180;
    scene.environmentRotation.set(0, rad, 0);
    scene.backgroundRotation.set(0, rad, 0);
    uniforms.uEnvTint.value.set(env.tint);
    if (showBackground) scene.backgroundIntensity = env.intensity;
  }

  sync();
  pending = rebuild();

  return {
    uniforms,
    apply,
    /** Prêt quand la carte d'environnement (et le HDR éventuel) est calculée. */
    ready: () => pending,
    get settings(): Readonly<typeof env> {
      return env;
    },
    /** Réglages à chaud (back-office) ; la carte n'est recalculée que si couleur ou fichier changent. */
    set(patch: EnvironmentDef) {
      Object.assign(env, patch);
      sync();
      pending = pending.then(rebuild).then(syncBackground);
      return pending;
    },
    /** Fond de scène hors environnement (couleur de la brume ou fond de debug). */
    setFallbackBackground(bg: Scene['background']) {
      fallbackBackground = bg;
      if (!showBackground) scene.background = bg;
    },
    dispose() {
      target?.dispose();
      hdr?.dispose();
      pmrem.dispose();
    },
  };
}
export type Lighting = ReturnType<typeof createLighting>;
