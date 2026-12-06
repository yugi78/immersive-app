import {
  Color,
  EquirectangularReflectionMapping,
  HalfFloatType,
  LightProbe,
  Matrix3,
  ShaderChunk,
  ShaderMaterial,
  SphericalHarmonics3,
  Vector3,
  WebGLRenderTarget,
  Mesh,
  MeshStandardMaterial,
  PMREMGenerator,
  Scene,
  type Material,
  type Object3D,
  type Texture,
  type WebGLRenderer,
} from 'three';
import { HDRLoader } from 'three/examples/jsm/loaders/HDRLoader.js';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { DEFAULT_ENVIRONMENT, DEFAULT_SKY_SHADER, type EnvironmentDef } from '../config/scene-model';
import type { ProceduralSky } from './proceduralSky';
import { nightMix, type Sky } from './sky';
import { fullRamp, rampColor } from './skyLightRamp';
import { perfCount } from '../perfCount';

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
 * n'est recalculée qu'au changement de couleur ou de fichier (pas à chaque image). Ciel
 * procédural : une sonde en harmoniques sphériques à la place (voir proceduralSky.ts).
 * Les matériaux sans ombrage (MeshBasicMaterial) ne sont pas concernés.
 */
export function createLighting(renderer: WebGLRenderer, scene: Scene, initial: EnvironmentDef | undefined, withBase: (p: string) => string, sky: Sky, proc: ProceduralSky) {
  const env = { ...DEFAULT_ENVIRONMENT, ...initial };
  const pmrem = new PMREMGenerator(renderer);
  /** Fond de scène hors environnement (couleur de la brume), fixé par le viewer. */
  let fallbackBackground: Scene['background'] = scene.background;
  let showBackground = false;

  // Uniforms partagés par tous les matériaux éclairés.
  const uniforms = {
    uEnvTint: { value: new Color(env.tint) },
    uSpecular: { value: 0 },
    /** 1 : « sans éclairage » (carte) : la texture telle quelle, comme un matériau sans ombrage. */
    uNeutral: { value: 0 },
    /** Gain de la lumière des sondes (dans leur volume). */
    uProbeGain: { value: 1 },
    /** Bas de la grille de sondes (m) : la tranche du bas seule s'étend sous sa première rangée. */
    uProbeFloor: { value: -1e9 },
    /** Monde → repère de la grille (rotation autour de la verticale : grille orientée). */
    uProbeRot: { value: new Matrix3() },
    /** Espacement entre sondes (m) : décalage le long de la normale, dans le repère de la grille. */
    uProbeSpacing: { value: 0 },
  };
  const pars = /* glsl */ `
    uniform vec3 uEnvTint;
    uniform float uSpecular;
    uniform float uNeutral;
    uniform float uProbeGain;
    uniform float uProbeFloor;
    uniform mat3 uProbeRot;
    uniform float uProbeSpacing;`;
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
  // Sondes de lumière : dans leur volume, elles REMPLACENT la lumière globale du ciel
  // (three les ajoute) ; hors volume, rien ne change.
  // Sondes de lumière : dans leur forme, elles REMPLACENT la lumière globale du ciel (three
  // les ajoute). Poids « dans la forme » (4e composante du dernier sous-volume, interpolé) :
  // au bord, fondu entre les deux. Gain (uProbeGain) : l'œil qui s'adapte à l'intérieur.
  const probeWeight = /* glsl */ `
    #include <lights_pars_begin>
    #if NUM_LIGHT_PROBE_GRIDS > 0
    float getLightProbeGridWeight( highp sampler3D probesSH, vec3 probesMin, vec3 probesMax, vec3 probesResolution, vec3 worldPos, vec3 worldNormal ) {
      vec3 res = probesResolution;
      vec3 gridRange = probesMax - probesMin;
      vec3 samplePos = worldPos + worldNormal * ( gridRange / res ) * 0.5;
      vec3 uvw = clamp( ( samplePos - probesMin ) / gridRange, 0.5 / res, 1.0 - 0.5 / res );
      float paddedSlices = res.z + 2.0;
      return texture( probesSH, vec3( uvw.xy, ( uvw.z * res.z + 1.0 + 6.0 * paddedSlices ) / ( 7.0 * paddedSlices ) ) ).w;
    }
    // Grille en tranches horizontales qui partagent une rangée (limite de taille de la capture) :
    // une tranche n'est retenue qu'au-dessus de sa première rangée (dessous, la tranche
    // inférieure interpole) ; la tranche du bas garde tout son volume. Raccord sans saut.
    bool isInsideProbeSlab( vec3 worldPos, vec3 worldNormal, vec3 probesMin, vec3 probesMax, vec3 probesResolution ) {
      if ( ! isInsideLightProbeGrid( worldPos, worldNormal, probesMin, probesMax, probesResolution ) ) return false;
      vec3 spacing = ( probesMax - probesMin ) / probesResolution;
      if ( probesMin.y <= uProbeFloor + spacing.y * 0.01 ) return true;
      return worldPos.y + worldNormal.y * spacing.y * 0.5 >= probesMin.y + spacing.y * 0.49;
    }
    #endif`;
  const gridLine = 'if ( probeGrid == UNROLLED_LOOP_INDEX ) irradiance += getLightProbeGridIrradiance( probesSH[ i ], probesMin[ i ], probesMax[ i ], probesResolution[ i ], probeWorldPos, probeWorldNormal );';
  const probeGrid =
    ShaderChunk.lights_fragment_begin
      .replace(
        'int probeGrid = - 1;',
        // Grille orientée : position dans son repère. three décale le point d'une demi-maille le
        // long de la normale (monde) : le décalage est fait ici dans le bon repère, puis retiré.
        'int probeGrid = - 1;\n\t\tfloat probeW = 0.0;\n\t\tvec3 probeShift = probeWorldNormal * uProbeSpacing * 0.5;\n\t\tvec3 probeGridPos = uProbeRot * ( probeWorldPos + probeShift ) - probeShift;',
      )
      .replace('if ( isInsideLightProbeGrid( probeWorldPos,', 'if ( isInsideProbeSlab( probeGridPos,')
      .replace(
        gridLine,
        'if ( probeGrid == UNROLLED_LOOP_INDEX ) { probeW = getLightProbeGridWeight( probesSH[ i ], probesMin[ i ], probesMax[ i ], probesResolution[ i ], probeGridPos, probeWorldNormal ); if ( probeW > 0.001 ) irradiance += uProbeGain * probeW * getLightProbeGridIrradiance( probesSH[ i ], probesMin[ i ], probesMax[ i ], probesResolution[ i ], probeGridPos, probeWorldNormal ); }',
      ) +
    /* glsl */ `
    #if defined( RE_IndirectDiffuse ) && defined( USE_LIGHT_PROBES ) && NUM_LIGHT_PROBE_GRIDS > 0
      irradiance -= probeW * getLightProbeIrradiance( lightProbe, geometryNormal );
    #endif`;
  if (!ShaderChunk.lights_fragment_begin.includes(gridLine) || !ShaderChunk.lights_fragment_begin.includes('if ( isInsideLightProbeGrid( probeWorldPos,')) console.warn('[viewer] sondes : chunk de three inattendu (lights_fragment_begin)');

  const neutral = /* glsl */ `
    if (gl_FrontFacing) outgoingLight = mix(outgoingLight, diffuseColor.rgb, uNeutral);
    #include <opaque_fragment>`;

  const done = new WeakSet<Material>();
  /**
   * Matériaux sans sondes (objets lointains, ignorés à la capture : la ville) : la lumière des
   * sondes ne les touche jamais (hors de la forme), mais son code coûte à chacun de leurs
   * pixels, nombreux en vue extérieure. Il est retiré de leur shader : image identique.
   */
  const probeFree = new Set<Material>();
  const probeGridOff = probeGrid.replace(/NUM_LIGHT_PROBE_GRIDS/g, '0');
  /** Matériaux sans sondes : ceux des `off` qu'aucun objet de `on` n'emploie. */
  function setProbeFree(off: Object3D[], on: Object3D[]) {
    const used = new Set<Material>();
    const collect = (root: Object3D, into: Set<Material>) =>
      root.traverse((o) => {
        if (o instanceof Mesh) for (const m of (Array.isArray(o.material) ? o.material : [o.material]) as Material[]) into.add(m);
      });
    for (const r of on) collect(r, used);
    const next = new Set<Material>();
    for (const r of off) collect(r, next);
    for (const m of used) next.delete(m);
    for (const m of new Set([...probeFree, ...next]))
      if (probeFree.has(m) !== next.has(m)) {
        if (next.has(m)) probeFree.add(m);
        else probeFree.delete(m);
        m.needsUpdate = true;
      }
  }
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
            .replace('#include <lights_fragment_begin>', probeFree.has(m) ? probeGridOff : probeGrid)
            .replace('#include <lights_pars_begin>', probeWeight)
            .replace('#include <opaque_fragment>', neutral);
        };
        m.customProgramCacheKey = () => `${prevKey()}|lighting${probeFree.has(m) ? '|nop' : ''}`;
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

  // Images HDR chargées (jour, nuit), par fichier.
  const hdrs = new Map<string, Texture>();
  async function loadHdr(file: string) {
    const cached = hdrs.get(file);
    if (cached) return cached;
    const tex = await new HDRLoader().loadAsync(withBase(file));
    tex.mapping = EquirectangularReflectionMapping;
    hdrs.set(file, tex);
    return tex;
  }
  async function tryHdr(file: string) {
    if (!file) return null;
    try {
      return await loadHdr(file);
    } catch (err) {
      console.warn(`[viewer] environnement HDR introuvable (${file})`, err);
      return null;
    }
  }

  // Cartes préfiltrées : lumière fixe (couleur ou HDR du jour), de la nuit, et mélange
  // pendant un fondu (recalculé seulement quand le mélange a assez changé).
  let dayEnv: WebGLRenderTarget | null = null;
  let nightEnv: WebGLRenderTarget | null = null;
  let mixEnv: WebGLRenderTarget | null = null;
  let mixBuilt = -1;
  let day: Texture | null = null;
  let night: Texture | null = null;
  let blendRT: WebGLRenderTarget | null = null;
  const blendMat = new ShaderMaterial({
    uniforms: { tA: { value: null }, tB: { value: null }, uMix: { value: 0 } },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader:
      'uniform sampler2D tA; uniform sampler2D tB; uniform float uMix; varying vec2 vUv; void main() { gl_FragColor = vec4(mix(texture2D(tA, vUv).rgb, texture2D(tB, vUv).rgb, uMix), 1.0); }',
    depthTest: false,
    depthWrite: false,
  });
  const blendQuad = new FullScreenQuad(blendMat);
  let hour = 12;
  /** Part de la nuit actuelle (0 : jour). */
  let mix = 0;

  /** L'image HDR éclaire la scène (sinon : couleur unie). */
  const hdrLit = () => env.mode === 'hdr' && !!day && env.hdrLight !== false;
  /** Ciel procédural, et s'il éclaire la scène. */
  const skyMode = () => env.mode === 'sky';
  const skyLit = () => skyMode() && env.skyLight !== false;
  /** Lumière du ciel procédural (recalculée à chaque cuisson), si les harmoniques sont indisponibles. */
  let skyEnv: WebGLRenderTarget | null = null;
  /**
   * Lumière du ciel procédural : sonde en harmoniques sphériques (dégradé du ciel selon la
   * direction), mise à jour à chaque cuisson, sans carte préfiltrée. Intensité et teinte de
   * l'environnement appliquées ici (comme sur la carte d'environnement).
   */
  const skyProbe = new LightProbe();
  skyProbe.name = 'lumière-du-ciel';
  const skySH = new SphericalHarmonics3();
  /** Lumière visée (teinte et contraste appliqués) ; la sonde la rejoint en douceur. */
  const skyTarget = new SphericalHarmonics3();
  const tintVec = new Vector3();
  /** Lumière unie en dégradé selon la hauteur du soleil (sans lecture du ciel cuit). */
  const rampLit = () => skyLit() && env.skyLightMode === 'ramp';
  const useProbe = () => skyLit() && (rampLit() || proc.probeReady);
  /** Soleil de la scène (fixé par le viewer à chaque image) : hauteur (°) et part du lever. */
  let sunElevation = 45;
  let sunRising = 0.5;
  const rampLinear = new Color();
  const captureColor = new Color();
  const tintColor = new Color();
  /** Harmoniques d'une lumière uniforme : seule la bande 0 (radiance L → L × 2√π). */
  function rampSH() {
    rampColor(fullRamp(env.skyLightRamp), sunElevation, sunRising, rampLinear);
    skySH.zero();
    skySH.coefficients[0].set(rampLinear.r, rampLinear.g, rampLinear.b).multiplyScalar(2 * Math.sqrt(Math.PI));
    // Calculée (pas lue avec retard comme la lumière cuite) : appliquée telle quelle, la
    // courbe du dégradé est déjà douce (mesuré : un lissage n'apporte rien).
    snapProbe = true;
    applyProbe();
  }
  /** Prochaine lumière reçue appliquée telle quelle (premier calcul, changement de mode). */
  let snapProbe = true;
  let probeMoving = false;
  let lastNow = 0;
  function applyProbe() {
    skyTarget.copy(skySH);
    const t = uniforms.uEnvTint.value;
    tintVec.set(t.r, t.g, t.b);
    // Contraste haut / côtés : 1 = la lumière du ciel telle quelle (côtés éclairés par
    // l'horizon, dessus par le zénith) ; 0 = même lumière dans toutes les directions.
    const k = env.sky?.lightContrast ?? DEFAULT_SKY_SHADER.lightContrast;
    skyTarget.coefficients.forEach((c, i) => {
      c.multiply(tintVec);
      if (i > 0) c.multiplyScalar(k);
    });
    skyProbe.intensity = env.intensity;
    if (snapProbe) {
      skyProbe.sh.copy(skyTarget);
      snapProbe = false;
      probeMoving = false;
    } else probeMoving = true;
  }
  proc.onLight((sh) => {
    // Lecture encore en vol au passage au dégradé : ignorée.
    if (rampLit()) return;
    skySH.copy(sh);
    applyProbe();
  });
  /**
   * La sonde rejoint la lumière visée en quelques images (constante de temps 40 ms) : la
   * lecture du ciel arrive une à deux images après la cuisson, parfois deux d'un coup ;
   * sans ce lissage, un léger à-coup se verrait sur toute l'image pendant une transition.
   */
  function smoothProbe(now: number) {
    const dt = lastNow ? Math.min((now - lastNow) / 1000, 0.1) : 0;
    lastNow = now;
    if (!probeMoving || dt <= 0) return;
    const a = 1 - Math.exp(-dt / 0.04);
    let left = 0;
    skyProbe.sh.coefficients.forEach((c, i) => {
      const t = skyTarget.coefficients[i];
      c.lerp(t, a);
      left = Math.max(left, Math.abs(c.x - t.x), Math.abs(c.y - t.y), Math.abs(c.z - t.z));
    });
    if (left < 1e-5) {
      skyProbe.sh.copy(skyTarget);
      probeMoving = false;
    }
  }
  /** Sonde dans la scène seulement quand elle éclaire (sinon aucun coût). */
  function syncProbe() {
    const on = useProbe() && built.indexOf('sky:') === 0;
    proc.setLightWanted(on && !rampLit());
    if (on && !skyProbe.parent) {
      scene.add(skyProbe);
      snapProbe = true;
    }
    if (!on && skyProbe.parent) skyProbe.removeFromParent();
  }

  /** Recalcule les cartes (couleur ou HDR) : seulement si couleur, fichiers ou rôle changent. */
  let built = '';
  let pending: Promise<void> = Promise.resolve();
  async function rebuild() {
    const hdrMode = env.mode === 'hdr' && !!env.file;
    const key = skyMode()
      ? `sky:${env.skyLight !== false ? `lit:${env.skyLightMode}` : `color:${env.color}`}`
      : hdrMode
        ? `hdr:${env.file}|${env.nightFile}|${env.hdrLight !== false ? 'lit' : `color:${env.color}`}`
        : `color:${env.color}`;
    if (key === built) return;
    day = hdrMode ? await tryHdr(env.file) : null;
    night = hdrMode && day ? await tryHdr(env.nightFile) : null;
    for (const t of [dayEnv, nightEnv, mixEnv]) t?.dispose();
    nightEnv = mixEnv = null;
    mixBuilt = -1;
    if (hdrLit()) {
      dayEnv = pmrem.fromEquirectangular(day!);
      if (night) nightEnv = pmrem.fromEquirectangular(night);
    } else if (skyLit()) dayEnv = null;
    else dayEnv = fromColor(env.color);
    if (!skyLit() || useProbe()) {
      skyEnv?.dispose();
      skyEnv = null;
    }
    // Fichiers devenus inutiles : libérés.
    for (const [f, t] of hdrs) {
      if (f !== env.file && f !== env.nightFile) {
        t.dispose();
        hdrs.delete(f);
      }
    }
    built = key;
    syncProbe();
    if (skyMode()) {
      // Brume : l'image cuite du ciel procédural.
      sky.uniforms.tSkyDay.value = sky.uniforms.tSkyNight.value = proc.texture;
      proc.bake(performance.now(), true);
      if (rampLit()) rampSH();
      else if (useProbe()) await proc.lightSettled();
      else if (skyLit()) skyEnv = pmrem.fromEquirectangular(proc.texture, skyEnv as never);
    } else {
      sky.uniforms.tSkyDay.value = day;
      sky.uniforms.tSkyNight.value = night ?? day;
    }
    sync();
    syncProbe();
    applyMix(true);
    syncBackground();
  }

  /** Mélange jour / nuit à l'heure actuelle : ciel, et lumière si l'image éclaire. */
  function applyMix(force = false) {
    const m = night ? nightMix(hour, env.dawn ?? DEFAULT_ENVIRONMENT.dawn, env.dusk ?? DEFAULT_ENVIRONMENT.dusk) : 0;
    if (!force && Math.abs(m - mix) < 1e-4) return;
    mix = m;
    sky.uniforms.uSkyMix.value = m;
    let target = skyLit() ? skyEnv : dayEnv;
    if (hdrLit() && nightEnv && day && night) {
      if (m >= 0.999) target = nightEnv;
      else if (m > 0.001) {
        // Fondu : image mélangée puis préfiltrée, quand le mélange a changé d'au moins 2 %.
        if (!mixEnv || Math.abs(m - mixBuilt) >= 0.02) {
          const img = day.image as { width: number; height: number };
          blendRT ??= new WebGLRenderTarget(img.width, img.height, { type: HalfFloatType, depthBuffer: false });
          blendRT.texture.mapping = EquirectangularReflectionMapping;
          blendMat.uniforms.tA.value = day;
          blendMat.uniforms.tB.value = night;
          blendMat.uniforms.uMix.value = m;
          const prev = renderer.getRenderTarget();
          renderer.setRenderTarget(blendRT);
          blendQuad.render(renderer);
          renderer.setRenderTarget(prev);
          // Même cible réutilisée d'un recalcul à l'autre (types de three : cible cube).
          perfCount('Lumière du ciel préfiltrée (PMREM)');
          mixEnv = pmrem.fromEquirectangular(blendRT.texture, mixEnv as unknown as Parameters<typeof pmrem.fromEquirectangular>[1]);
          mixBuilt = m;
        }
        target = mixEnv;
      }
    }
    // Ciel éclairant en harmoniques : pas de carte d'environnement (la sonde éclaire).
    if (built.indexOf('sky:') === 0 && useProbe()) scene.environment = null;
    else if (target) scene.environment = target.texture;
  }

  function syncBackground() {
    const hdrSky = env.background && env.mode === 'hdr' && !!day;
    const procSky = env.background && skyMode();
    sky.setOn(hdrSky || procSky, hdrSky);
    proc.mesh.visible = procSky;
    showBackground = env.background && !hdrSky && !procSky && !!dayEnv;
    if (hdrSky || procSky) {
      // Arrière-plan : le ciel HDR (jour / nuit), dessiné par sa propre sphère.
      scene.background = null;
    } else if (showBackground) {
      // Couleur unie affichée en fond : sa carte préfiltrée.
      scene.background = dayEnv!.texture;
      scene.backgroundIntensity = env.intensity;
    } else {
      scene.background = fallbackBackground;
      scene.backgroundIntensity = 1;
    }
  }

  function sync() {
    scene.environmentIntensity = env.intensity;
    // Ciel procédural : orienté par le soleil de la scène, pas de rotation propre.
    const rot = skyMode() ? 0 : env.rotation;
    const rad = (rot * Math.PI) / 180;
    scene.environmentRotation.set(0, rad, 0);
    scene.backgroundRotation.set(0, rad, 0);
    sky.setRotation(rot);
    // Ciel procédural : l'intensité ne règle que sa lumière sur la scène ; le ciel affiché
    // (et la brume qui s'y fond) garde la luminosité du shader (exposure).
    proc.setIntensity(1);
    proc.set({ ...DEFAULT_SKY_SHADER, ...env.sky });
    sky.uniforms.uSkyIntensity.value = skyMode() ? 1 : env.intensity;
    uniforms.uEnvTint.value.set(env.tint);
    if (showBackground) scene.backgroundIntensity = env.intensity;
    applyProbe();
  }

  sync();
  pending = rebuild();

  return {
    uniforms,
    apply,
    setProbeFree,
    /**
     * Lumière moyenne du ciel (radiance, toutes directions) quand le ciel éclaire la scène :
     * dans `out`, et true. Sinon false (lumière unie : voir la couleur de l'environnement).
     */
    skyAmbient(out: Color) {
      if (!skyProbe.parent) return false;
      const c = skyProbe.sh.coefficients[0];
      out.setRGB(c.x, c.y, c.z).multiplyScalar(0.282095 * skyProbe.intensity);
      return true;
    },
    /** Prêt quand la carte d'environnement (et le HDR éventuel) est calculée. */
    ready: () => pending,
    get settings(): Readonly<typeof env> {
      return env;
    },
    /** Réglages à chaud (back-office) ; la carte n'est recalculée que si couleur ou fichier changent. */
    set(patch: EnvironmentDef) {
      Object.assign(env, patch);
      sync();
      if (patch.dawn || patch.dusk) applyMix(true);
      pending = pending.then(rebuild).then(syncBackground);
      return pending;
    },
    /**
     * Soleil de la scène (chaque image, avant update) : hauteur (°) et part du lever
     * (0 : coucher, 1 : lever), pour la lumière en dégradé.
     */
    setSun(elevation: number, rising: number) {
      sunElevation = elevation;
      sunRising = rising;
    },
    /**
     * Capture des sondes : lumière globale coupée ; le fond (vu par les ouvertures) est la
     * source de cette lumière : ciel cuit (sans disque solaire), couleur du dégradé, ou
     * couleur unie, à l'intensité et la teinte de l'environnement. false : remise en état.
     */
    setCapture(on: boolean) {
      if (on) {
        skyProbe.removeFromParent();
        scene.environment = null;
        proc.mesh.visible = false;
        sky.mesh.visible = false;
        if ((skyLit() && !rampLit()) || hdrLit()) {
          scene.background = skyLit() ? proc.texture : day;
          scene.backgroundIntensity = env.intensity;
        } else {
          const c = rampLit() ? rampColor(fullRamp(env.skyLightRamp), sunElevation, sunRising, captureColor) : captureColor.set(env.color);
          c.multiply(tintColor.set(env.tint)).multiplyScalar(env.intensity);
          scene.background = c;
          scene.backgroundIntensity = 1;
        }
        scene.backgroundRotation.set(0, 0, 0);
        return;
      }
      syncProbe();
      applyMix(true);
      syncBackground();
      sync();
    },
    /** Heure de la scène (chaque image) : fondu jour / nuit des images HDR. */
    setHour(h: number) {
      hour = h;
      applyMix();
    },
    /**
     * Chaque image : ciel procédural recalculé s'il a changé (soleil, réglages, nuages), et
     * sa lumière si le ciel éclaire la scène.
     */
    update(now: number) {
      if (!skyMode() || built.indexOf('sky:') !== 0) return;
      proc.setTime(now / 1000);
      // Harmoniques : relues par le ciel lui-même à la cuisson (abonnement plus haut).
      if (useProbe()) {
        proc.bake(now);
        if (rampLit()) rampSH();
        smoothProbe(now);
        return;
      }
      // Carte préfiltrée (sans rendu flottant) : coûteuse, recalcul espacé.
      if (!proc.bake(now, false, true)) return;
      if (skyLit()) {
        perfCount('Lumière du ciel préfiltrée (PMREM)');
        skyEnv = pmrem.fromEquirectangular(proc.texture, skyEnv as never);
        scene.environment = skyEnv.texture;
      }
    },
    /** Part de la nuit actuelle (0 : jour, 1 : nuit). */
    get nightMix() {
      return mix;
    },
    /** Fond de scène hors environnement (couleur de la brume ou fond de debug). */
    setFallbackBackground(bg: Scene['background']) {
      fallbackBackground = bg;
      if (!showBackground && !sky.mesh.visible) scene.background = bg;
    },
    dispose() {
      skyProbe.removeFromParent();
      for (const t of [dayEnv, nightEnv, mixEnv, blendRT, skyEnv]) t?.dispose();
      proc.dispose();
      for (const t of hdrs.values()) t.dispose();
      blendQuad.dispose();
      blendMat.dispose();
      sky.dispose();
      pmrem.dispose();
    },
  };
}
export type Lighting = ReturnType<typeof createLighting>;
