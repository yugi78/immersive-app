import {
  BackSide,
  Color,
  EquirectangularReflectionMapping,
  HalfFloatType,
  LinearFilter,
  Matrix3,
  Mesh,
  ShaderMaterial,
  SphereGeometry,
  UniformsUtils,
  Vector3,
  WebGLRenderTarget,
  type Scene,
  type WebGLRenderer,
} from 'three';
import { Sky } from 'three/examples/jsm/objects/Sky.js';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { DEFAULT_SKY_SHADER, type SkyShaderDef } from '../config/scene-model';

/**
 * CIEL PROCÉDURAL : le shader de ciel de three (examples/objects/Sky.js, exemple
 * « webgl_shaders_sky »), repris tel quel (diffusion atmosphérique, disque solaire, nuages,
 * exposition et tone mapping ACES comme dans l'exemple), avec :
 * - le soleil de la scène (trajectoire jour / nuit, gizmo, heure) au lieu de ses propres
 *   azimut et hauteur, y compris sous l'horizon (nuit) ;
 * - un ciel étoilé, qui tourne avec la trajectoire du soleil et apparaît la nuit ;
 * - la lune, à l'opposé du soleil (comme la lumière de lune de la scène).
 *
 * Deux rendus du même shader : la sphère du ciel (arrière-plan, pleine résolution) et une
 * image équirectangulaire réduite (« cuisson »), recalculée quand le soleil ou un réglage
 * change : elle sert à la lumière de l'environnement et à la couleur de la brume.
 */

/** Shader de l'exemple (types de three : objet sans détail). */
type SkyShaderSource = { vertexShader: string; fragmentShader: string; uniforms: Record<string, { value: unknown }> };
const SKY_SHADER = Sky.SkyShader as unknown as SkyShaderSource;

/** Étoiles et lune, ajoutées avant les nuages (qui les cachent), en luminance du ciel. */
const NIGHT_GLSL = /* glsl */ `
  uniform float uStars;
  uniform mat3 uStarRot;
  uniform vec3 uMoonDir;
  uniform float uMoonOn;
  uniform float uMoonSize;
  uniform vec3 uMoonColor;
  float skyHash(vec3 p) {
    p = fract(p * vec3(0.1031, 0.1030, 0.0973));
    p += dot(p, p.yxz + 33.33);
    return fract((p.x + p.y) * p.z);
  }
  /** Étoiles : une au plus par cellule d'une grille sur la sphère (repère du ciel). */
  vec3 starField(vec3 dir) {
    vec3 d = uStarRot * dir;
    vec3 p = d * 140.0;
    vec3 cell = floor(p);
    float h = skyHash(cell);
    if (h > 0.22) return vec3(0.0);
    vec3 star = cell + vec3(skyHash(cell + 11.7), skyHash(cell + 27.3), skyHash(cell + 41.9));
    float dist = length(p - star);
    // Taille au moins d'un pixel (pas de scintillement en bougeant).
    float r = max(0.07, length(fwidth(p)) * 0.9);
    float a = 1.0 - smoothstep(0.0, r, dist);
    float mag = pow(skyHash(cell + 5.1), 6.0) * 3.0 + 0.15;
    vec3 tint = mix(vec3(0.75, 0.82, 1.0), vec3(1.0, 0.86, 0.7), skyHash(cell + 3.3));
    return tint * a * mag;
  }
  /** Lune : disque éclairé, bord assombri, quelques mers. */
  vec3 moonDisc(vec3 dir) {
    float c = dot(dir, uMoonDir);
    float rad = 0.009 * uMoonSize;
    float ang = acos(clamp(c, -1.0, 1.0));
    if (ang > rad * 1.6) return vec3(0.0);
    float disc = 1.0 - smoothstep(rad * 0.92, rad, ang);
    vec3 up = abs(uMoonDir.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
    vec3 tx = normalize(cross(up, uMoonDir));
    vec3 ty = cross(uMoonDir, tx);
    vec2 q = vec2(dot(dir, tx), dot(dir, ty)) / rad;
    float limb = sqrt(max(0.0, 1.0 - dot(q, q)));
    float maria = 0.78 + 0.22 * smoothstep(0.2, 0.7, skyHash(floor(vec3(q * 3.0, 1.0))) * 0.6 + skyHash(floor(vec3(q * 7.0, 2.0))) * 0.4);
    float halo = exp(-ang / (rad * 4.0)) * 0.12;
    return uMoonColor * (disc * mix(0.55, 1.0, limb) * maria * 3.0 + halo);
  }`;

/** Shader de three : soleil uniforme fourni, sphère centrée sur la caméra, nuit ajoutée. */
function buildShaders(equirect: boolean) {
  const src = SKY_SHADER;
  let vertex = src.vertexShader;
  const vertexMain = equirect
    ? `vUv = uv;
      vWorldPosition = cameraPosition;
      gl_Position = vec4(position.xy, 0.0, 1.0);`
    : `vWorldPosition = cameraPosition + position;
      gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
      gl_Position.z = gl_Position.w;
      // Caméra orthographique (carte) : pas de ciel.
      if (projectionMatrix[3][3] == 1.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);`;
  const vm = /vec4 worldPosition = modelMatrix \* vec4\( position, 1\.0 \);[\s\S]*?\/\/ set z to camera\.far/;
  if (!vm.test(vertex)) throw new Error('Sky.js : vertex shader inattendu');
  vertex = vertex.replace(vm, vertexMain);
  vertex = (equirect ? 'varying vec2 vUv;\n' : '') + vertex;

  let fragment = src.fragmentShader;
  const fixes: [string | RegExp, string][] = [
    [
      'varying vec3 vWorldPosition;',
      `varying vec3 vWorldPosition;
      ${equirect ? 'varying vec2 vUv;' : ''}
      uniform float uSkyIntensity;
      uniform float uTwilight;
      uniform float uSunTrueY;
      #define toneMappingExposure uSkyExposure
      #include <tonemapping_pars_fragment>
      ${NIGHT_GLSL}`,
    ],
    [
      'vec3 direction = normalize( vWorldPosition - cameraPosition );',
      equirect
        ? `float lon = (vUv.x - 0.5) * 2.0 * pi;
      float lat = (vUv.y - 0.5) * pi;
      vec3 direction = vec3(cos(lat) * cos(lon), sin(lat), cos(lat) * sin(lon));
      float skyCloudA = 0.0;`
        : `vec3 direction = normalize( vWorldPosition - cameraPosition );
      float skyCloudA = 0.0;`,
    ],
    ['float alpha = ( 1.0 - exp( depth * cloudDensity * -12.0 ) ) * horizonFade;', 'float alpha = ( 1.0 - exp( depth * cloudDensity * -12.0 ) ) * horizonFade;\n\t\t\t\tskyCloudA = alpha;'],
    [
      /#include <tonemapping_fragment>/,
      `// Exposition et tone mapping ACES de l'exemple de three, toujours : le ciel (et la
      // lumière qu'il donne) reste dans la plage d'une couleur unie (blanc = 1).
      // Crépuscule (soleil sous l'horizon) : couleurs du coucher qui s'éteignent.
      gl_FragColor.rgb = mix(vec3(0.0, 0.0003, 0.00075), gl_FragColor.rgb, uTwilight);
      gl_FragColor.rgb = ACESFilmicToneMapping(gl_FragColor.rgb);
      // Nuit : étoiles et lune (cachées par les nuages et sous l'horizon).
      float above = smoothstep(-0.01, 0.06, direction.y);
      float night = 1.0 - smoothstep(-0.12, 0.05, uSunTrueY);
      vec3 nightLight = starField(direction) * uStars * night + moonDisc(direction) * uMoonOn;
      gl_FragColor.rgb += nightLight * above * (1.0 - skyCloudA) * mix(vec3(1.0), Fex, 0.6);
      gl_FragColor.rgb *= uSkyIntensity;`,
    ],
  ];
  for (const [a, b] of fixes) {
    const ok = typeof a === 'string' ? fragment.includes(a) : a.test(fragment);
    if (!ok) throw new Error(`Sky.js : fragment shader inattendu (${String(a)})`);
    fragment = fragment.replace(a, b);
  }
  return { vertex, fragment };
}

export function createProceduralSky(scene: Scene, renderer: WebGLRenderer, mobile: boolean) {
  const uniforms = {
    ...(UniformsUtils.clone(SKY_SHADER.uniforms) as Record<'turbidity' | 'rayleigh' | 'mieCoefficient' | 'mieDirectionalG' | 'showSunDisc' | 'cloudCoverage' | 'cloudDensity' | 'cloudElevation' | 'time', { value: number }> & { sunPosition: { value: Vector3 } }),
    uSkyExposure: { value: DEFAULT_SKY_SHADER.exposure },
    uSkyIntensity: { value: 1 },
    uTwilight: { value: 1 },
    uSunTrueY: { value: 1 },
    uStars: { value: DEFAULT_SKY_SHADER.stars },
    uStarRot: { value: new Matrix3() },
    uMoonDir: { value: new Vector3(0, -1, 0) },
    uMoonOn: { value: 0 },
    uMoonSize: { value: DEFAULT_SKY_SHADER.moonSize },
    uMoonColor: { value: new Color('#dfe6ff') },
  };
  const disp = buildShaders(false);
  const material = new ShaderMaterial({
    name: 'CielProcedural',
    uniforms,
    vertexShader: disp.vertex,
    fragmentShader: disp.fragment,
    side: BackSide,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  const mesh = new Mesh(new SphereGeometry(1, 64, 32), material);
  mesh.name = 'ciel-procedural';
  mesh.frustumCulled = false;
  mesh.renderOrder = -1e6;
  mesh.raycast = () => {};
  mesh.visible = false;
  scene.add(mesh);

  // Cuisson équirectangulaire (lumière, brume) : mêmes uniforms, intensité 1 (appliquée ensuite).
  const bakeUniforms = { ...uniforms, uSkyIntensity: { value: 1 } };
  const eq = buildShaders(true);
  const bakeMat = new ShaderMaterial({ uniforms: bakeUniforms, vertexShader: eq.vertex, fragmentShader: eq.fragment, depthTest: false, depthWrite: false, toneMapped: false });
  const bakeQuad = new FullScreenQuad(bakeMat);
  const bakeRT = new WebGLRenderTarget(mobile ? 256 : 512, mobile ? 128 : 256, { type: HalfFloatType, depthBuffer: false, minFilter: LinearFilter, magFilter: LinearFilter });
  bakeRT.texture.mapping = EquirectangularReflectionMapping;

  const cfg: SkyShaderDef = { ...DEFAULT_SKY_SHADER };
  let version = 0;
  let baked = -1;
  let bakedTime = 0;
  let lastBake = -Infinity;
  const sunDir = new Vector3();

  function set(p: Partial<SkyShaderDef>) {
    Object.assign(cfg, p);
    const u = uniforms;
    u.turbidity.value = cfg.turbidity;
    u.rayleigh.value = cfg.rayleigh;
    u.mieCoefficient.value = cfg.mieCoefficient;
    u.mieDirectionalG.value = cfg.mieDirectionalG;
    u.showSunDisc.value = cfg.showSunDisc ? 1 : 0;
    u.cloudCoverage.value = cfg.cloudCoverage;
    u.cloudDensity.value = cfg.cloudDensity;
    u.cloudElevation.value = cfg.cloudElevation;
    u.uSkyExposure.value = cfg.exposure;
    u.uStars.value = cfg.stars;
    u.uMoonSize.value = cfg.moonSize;
    version++;
  }
  set({});

  return {
    mesh,
    get settings(): Readonly<SkyShaderDef> {
      return cfg;
    },
    set,
    /** Soleil de la scène (direction vers le soleil), lune (à l'opposé) et repère des étoiles. */
    setSun(dir: Vector3, moon: boolean, starRot: Matrix3) {
      if (dir.angleTo(sunDir) > 1e-4 || uniforms.uMoonOn.value !== (moon ? 1 : 0)) version++;
      sunDir.copy(dir);
      // Vecteur unitaire, comme l'exemple (setFromSphericalCoords( 1, … )). Sous l'horizon
      // (au-delà de l'exemple, limité à 0°) : la diffusion garde le soleil à 1° au-dessus et
      // s'éteint progressivement jusqu'à −14° (crépuscule), puis la nuit.
      const minY = Math.sin((1 * Math.PI) / 180);
      const p = uniforms.sunPosition.value.copy(dir);
      if (p.y < minY) {
        const flat = Math.hypot(p.x, p.z) || 1;
        const k = Math.sqrt(1 - minY * minY) / flat;
        p.set(p.x * k, minY, p.z * k);
      }
      const t = Math.min(Math.max((dir.y - Math.sin((-14 * Math.PI) / 180)) / (minY - Math.sin((-14 * Math.PI) / 180)), 0), 1);
      uniforms.uTwilight.value = t * t * (3 - 2 * t);
      uniforms.uSunTrueY.value = dir.y;
      uniforms.showSunDisc.value = cfg.showSunDisc && dir.y > -0.02 ? 1 : 0;
      uniforms.uMoonDir.value.copy(dir).negate();
      uniforms.uMoonOn.value = moon ? 1 : 0;
      uniforms.uStarRot.value.copy(starRot);
    },
    setIntensity(i: number) {
      uniforms.uSkyIntensity.value = i;
    },
    /** Nuages animés (secondes), comme l'exemple. */
    setTime(t: number) {
      uniforms.time.value = t;
    },
    /**
     * Recalcule l'image équirectangulaire si le ciel a changé (au plus toutes les 100 ms,
     * 250 ms sur mobile ; nuages : toutes les 2 s). Retourne vrai si elle a été recalculée.
     */
    bake(now: number, force = false) {
      const clouds = cfg.cloudCoverage > 0 && now - bakedTime > 2000;
      if (!force && baked === version && !clouds) return false;
      if (!force && now - lastBake < (mobile ? 250 : 100)) return false;
      const prev = renderer.getRenderTarget();
      renderer.setRenderTarget(bakeRT);
      bakeQuad.render(renderer);
      renderer.setRenderTarget(prev);
      baked = version;
      bakedTime = lastBake = now;
      return true;
    },
    texture: bakeRT.texture,
    dispose() {
      scene.remove(mesh);
      mesh.geometry.dispose();
      material.dispose();
      bakeMat.dispose();
      bakeQuad.dispose();
      bakeRT.dispose();
    },
  };
}
export type ProceduralSky = ReturnType<typeof createProceduralSky>;
