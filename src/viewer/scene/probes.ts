import { Box3, Line, Material, Mesh, MeshStandardMaterial, Points, Sprite, Vector3, type Object3D, type Scene, type WebGLRenderer } from 'three';
import { LightProbeGridWebGL } from 'three/examples/jsm/lighting/LightProbeGridWebGL.js';
import { LightProbeGridHelperWebGL } from 'three/examples/jsm/helpers/LightProbeGridHelperWebGL.js';
import { MAX_CULL_VOLUMES } from '../config/scene-model';
import type { Lighting } from './lighting';
import type { Shadows } from './shadows';

/**
 * SONDES DE LUMIÈRE (prototype) : illumination globale approchée dans un volume.
 *
 * Une grille de sondes (LightProbeGridWebGL de three) : à la capture, chaque sonde
 * photographie à 360° ce qu'elle voit (scène éclairée par le soleil, ciel vu par les
 * ouvertures), puis en garde la moyenne par direction (harmoniques sphériques). Les passes
 * suivantes ajoutent les rebonds. Dans le volume, cette lumière REMPLACE la lumière
 * globale du ciel (voir lighting.ts) ; hors du volume, rien ne change.
 *
 * Pendant la capture (et seulement là) :
 * - les volumes de cull d'ombre deviennent des OUVERTURES : la géométrie y est jetée, les
 *   sondes voient le ciel à travers ;
 * - la découpe est coupée (pas de faux trou dans le bâtiment) ;
 * - la lumière globale du ciel est coupée ; le ciel vu par les ouvertures est la source
 *   de cette lumière (ciel cuit, ou couleur du dégradé), sans disque solaire ;
 * - les repères (lignes, sprites) sont masqués.
 */
export function createProbes(o: {
  renderer: WebGLRenderer;
  scene: Scene;
  lighting: Lighting;
  shadows: Shadows;
  cutUniforms: Record<string, { value: unknown }>;
}) {
  const { renderer, scene, lighting, shadows } = o;
  let grid: LightProbeGridWebGL | null = null;
  let helper: LightProbeGridHelperWebGL | null = null;

  // ---- Ouvertures (volumes de cull) pendant la capture ----------------------------------
  let capturing = false;
  const patched: Material[] = [];
  const done = new WeakSet<Material>();
  const vertexPars = /* glsl */ `
    #ifdef PROBE_CAPTURE
    varying vec3 vCapPos;
    #endif`;
  const vertexMain = /* glsl */ `
    #include <project_vertex>
    #ifdef PROBE_CAPTURE
    vCapPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
    #endif`;
  const fragmentPars = /* glsl */ `
    #ifdef PROBE_CAPTURE
    varying vec3 vCapPos;
    uniform mat4 uCullInv[${MAX_CULL_VOLUMES}];
    uniform float uCullShape[${MAX_CULL_VOLUMES}];
    uniform int uCullCount;
    #endif`;
  const fragmentMain = /* glsl */ `
    void main() {
    #ifdef PROBE_CAPTURE
      for (int i = 0; i < ${MAX_CULL_VOLUMES}; i++) {
        if (i >= uCullCount) break;
        vec3 q = (uCullInv[i] * vec4(vCapPos, 1.0)).xyz;
        bool inside = uCullShape[i] > 1.5 ? (dot(q.xz, q.xz) <= 0.25 && abs(q.y) <= 0.5)
          : uCullShape[i] > 0.5 ? dot(q, q) <= 0.25 : all(lessThanEqual(abs(q), vec3(0.5)));
        if (inside) discard;
      }
    #endif`;

  /** Prépare les matériaux éclairés de `root` (sans effet hors capture : rien n'est compilé en plus). */
  function apply(root: Object3D) {
    root.traverse((x) => {
      if (!(x instanceof Mesh)) return;
      for (const m of (Array.isArray(x.material) ? x.material : [x.material]) as Material[]) {
        if (!(m instanceof MeshStandardMaterial) || done.has(m)) continue;
        done.add(m);
        patched.push(m);
        const prevCompile = m.onBeforeCompile.bind(m);
        const prevKey = m.customProgramCacheKey.bind(m);
        m.onBeforeCompile = (shader, r) => {
          prevCompile(shader, r);
          if (!capturing) return;
          Object.assign(shader.uniforms, shadows.cullUniforms);
          shader.defines = { ...shader.defines, PROBE_CAPTURE: '' };
          shader.vertexShader = shader.vertexShader.replace('#include <common>', `#include <common>\n${vertexPars}`).replace('#include <project_vertex>', vertexMain);
          shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>\n${fragmentPars}`).replace('void main() {', fragmentMain);
        };
        m.customProgramCacheKey = () => `${prevKey()}|capture:${capturing ? 1 : 0}`;
      }
    });
  }

  function setCapturing(on: boolean) {
    capturing = on;
    for (const m of patched) m.needsUpdate = true;
  }

  /** État de la scène pendant la capture ; renvoie la remise en état. */
  function enterCapture(hide: Object3D[]) {
    const cut = o.cutUniforms;
    const cutKeys = ['uCutStrength', 'uTransitStrength', 'uObsCylS', 'uObsSphS'];
    const cutSaved = cutKeys.map((k) => cut[k]?.value);
    for (const k of cutKeys) if (cut[k]) cut[k].value = 0;
    const hidden: Object3D[] = [];
    scene.traverse((x) => {
      if (!x.visible) return;
      const helper = x instanceof Line || x instanceof Points || x instanceof Sprite || (x as Mesh).material && ((x as Mesh).material as Material).depthTest === false;
      if (helper) hidden.push(x);
    });
    for (const x of hide) if (x.visible) hidden.push(x);
    for (const x of hidden) x.visible = false;
    lighting.setCapture(true);
    setCapturing(true);
    // Rebonds au vrai niveau de lumière : le gain (adaptation de l'œil) ne vaut qu'à l'affichage.
    const gain = lighting.uniforms.uProbeGain.value;
    lighting.uniforms.uProbeGain.value = 1;
    return () => {
      lighting.uniforms.uProbeGain.value = gain;
      setCapturing(false);
      lighting.setCapture(false);
      for (const x of hidden) x.visible = true;
      cutKeys.forEach((k, i) => cut[k] && (cut[k].value = cutSaved[i]));
    };
  }

  const frame = () => new Promise((r) => requestAnimationFrame(r));

  /**
   * Capture une grille dans `box` (une sonde tous les `spacing` m environ), avec `bounces`
   * rebonds. Par tranches de `chunk` sondes, une image entre deux (page qui reste vivante).
   * `hide` : objets inutiles à l'intérieur (ville), masqués pendant la capture.
   */
  async function capture(box: Box3, opts: { spacing?: number; bounces?: number; cubemapSize?: number; chunk?: number; hide?: Object3D[]; onProgress?: (p: number) => void } = {}) {
    const { spacing = 6, bounces = 1, cubemapSize = 16, chunk = 64, hide = [], onProgress } = opts;
    const size = box.getSize(new Vector3());
    const res = size.clone().divideScalar(spacing).round().max(new Vector3(1, 1, 1));
    grid?.removeFromParent();
    grid?.dispose();
    grid = new LightProbeGridWebGL(size.x, size.y, size.z, res.x, res.y, res.z);
    grid.name = 'sondes';
    box.getCenter(grid.position);
    grid.updateMatrixWorld();
    grid.updateBoundingBox();
    // Dans la scène dès la capture : chaque passe éclaire la suivante (rebonds).
    scene.add(grid);
    const total = res.x * res.y * res.z;
    const far = size.length() * 2 + 200;
    const t0 = performance.now();
    const leave = enterCapture(hide);
    shadows.beforeRender();
    try {
      for (let pass = 0; pass <= bounces; pass++) {
        for (let start = 0; start < total; start += chunk) {
          grid.bake(renderer, scene, { cubemapSize, near: 0.05, far, start, count: Math.min(chunk, total - start), pass });
          onProgress?.((pass * total + start + chunk) / ((bounces + 1) * total));
          await frame();
        }
      }
    } finally {
      leave();
    }
    return { probes: total, resolution: res.toArray(), ms: Math.round(performance.now() - t0) };
  }

  return {
    apply,
    capture,
    get grid() {
      return grid;
    },
    /**
     * Aperçu de ce que voient les sondes (ouvertures, sans découpe ni lumière globale), dans
     * la vue normale. Renvoie la remise en état.
     */
    preview: (hide: Object3D[] = []) => enterCapture(hide),
    /** Sondes affichées en sphères (couleur = lumière reçue) : repérer celles prises dans les murs. */
    showHelper(on: boolean, size = 0.4) {
      helper?.removeFromParent();
      helper?.dispose();
      helper = null;
      if (on && grid) {
        helper = new LightProbeGridHelperWebGL(grid, size);
        helper.name = 'sondes-repère';
        scene.add(helper);
      }
    },
    /** Affiche ou coupe la lumière des sondes (comparaison). */
    setOn(on: boolean) {
      if (!grid) return;
      if (on && !grid.parent) scene.add(grid);
      if (!on) grid.removeFromParent();
    },
    clear() {
      grid?.removeFromParent();
      grid?.dispose();
      grid = null;
    },
    dispose() {
      grid?.dispose();
    },
  };
}
export type Probes = ReturnType<typeof createProbes>;
