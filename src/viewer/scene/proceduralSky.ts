import {
  BackSide,
  Color,
  EquirectangularReflectionMapping,
  FloatType,
  HalfFloatType,
  LinearFilter,
  MathUtils,
  Matrix3,
  Mesh,
  ShaderMaterial,
  SphereGeometry,
  SphericalHarmonics3,
  Vector2,
  UniformsUtils,
  Vector3,
  WebGLRenderTarget,
  type Scene,
  type WebGLRenderer,
} from 'three';
import { Sky } from 'three/examples/jsm/objects/Sky.js';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { DEFAULT_SKY_SHADER, type SkyShaderDef } from '../config/scene-model';
import { perfCount } from '../perfCount';

/**
 * CIEL PROCÉDURAL : le shader de ciel de three (examples/objects/Sky.js, exemple
 * « webgl_shaders_sky »), repris tel quel (diffusion atmosphérique, disque solaire, nuages,
 * exposition et tone mapping ACES comme dans l'exemple), avec :
 * - le soleil de la scène (trajectoire jour / nuit, gizmo, heure) au lieu de ses propres
 *   azimut et hauteur, y compris sous l'horizon (nuit) ;
 * - la taille du disque solaire réglable ;
 * - un coucher (et un lever) plus éclatant, réglable : ciel et nuages embrasés jusqu'à la
 *   fin du crépuscule, puis la nuit ;
 * - la nuit : un dégradé de l'horizon au zénith (« color ramp »), un ciel étoilé avec la
 *   voie lactée, qui tourne avec la trajectoire du soleil, des nuages couleur de nuit
 *   éclairés par la lune, et la lune, à l'opposé du soleil.
 *
 * Deux rendus du même shader : la sphère du ciel (arrière-plan, pleine résolution) et une
 * image équirectangulaire réduite (« cuisson »), recalculée quand le soleil ou un réglage
 * change : elle sert à la lumière de l'environnement et à la couleur de la brume.
 */

/** Shader de l'exemple (types de three : objet sans détail). */
type SkyShaderSource = { vertexShader: string; fragmentShader: string; uniforms: Record<string, { value: unknown }> };
const SKY_SHADER = Sky.SkyShader as unknown as SkyShaderSource;

/** Étapes du dégradé de nuit au plus. */
export const MAX_RAMP_STOPS = 8;
/** Disque solaire de l'exemple (cosinus du demi-angle). */
const SUN_COS = 0.999956676946448443553574619906976478926848692873900859324;

/**
 * Courbes de tone mapping (celles de three) et leurs inverses : le Rendu applique la sienne
 * après exposition (uPostTone : 0 aucune, 1 ACES, 2 AgX, 3 Neutral, 4 Reinhard).
 */
const TONE_GLSL = /* glsl */ `
  uniform int uPostTone;
  uniform float uPostExposure;
  const mat3 SKY_ACES_IN = mat3(vec3(0.59719, 0.07600, 0.02840), vec3(0.35458, 0.90834, 0.13383), vec3(0.04823, 0.01566, 0.83777));
  const mat3 SKY_ACES_OUT = mat3(vec3(1.60475, -0.10208, -0.00327), vec3(-0.53108, 1.10813, -0.07276), vec3(-0.07367, -0.00605, 1.07602));
  /** ACES de three, exposition déjà appliquée. */
  vec3 skyAces(vec3 c) {
    c = SKY_ACES_IN * (c / 0.6);
    vec3 a = c * (c + 0.0245786) - 0.000090537;
    vec3 b = c * (0.983729 * c + 0.432951) + 0.238081;
    return clamp(SKY_ACES_OUT * (a / b), 0.0, 1.0);
  }
  vec3 skyAcesInv(vec3 d) {
    vec3 y = clamp(inverse(SKY_ACES_OUT) * d, 0.0, 0.99);
    // (1 − 0.983729 y) v² + (0.0245786 − 0.432951 y) v − (0.000090537 + 0.238081 y) = 0
    vec3 qa = 1.0 - 0.983729 * y;
    vec3 qb = 0.0245786 - 0.432951 * y;
    vec3 qc = -(0.000090537 + 0.238081 * y);
    vec3 v = (-qb + sqrt(max(qb * qb - 4.0 * qa * qc, 0.0))) / (2.0 * qa);
    return max(inverse(SKY_ACES_IN) * v, 0.0) * 0.6;
  }
  /** Courbe du Rendu (exposition déjà appliquée). */
  vec3 skyCurve(vec3 c) {
    if (uPostTone == 1) return skyAces(c);
    if (uPostTone == 4) return clamp(c / (1.0 + c), 0.0, 1.0);
    // AgX, Neutral : sans inverse exacte, les ajouts restent linéaires (approché).
    return c;
  }
  vec3 skyCurveInv(vec3 d) {
    if (uPostTone == 1) return skyAcesInv(d);
    if (uPostTone == 4) { vec3 x = clamp(d, 0.0, 0.999); return x / (1.0 - x); }
    return d;
  }`;

/** Nuit : dégradé, étoiles, voie lactée et lune, ajoutés après le tone mapping. */
const NIGHT_GLSL = /* glsl */ `
  uniform float uStars;
  uniform float uBake;
  uniform float uMilky;
  uniform mat3 uStarRot;
  uniform vec3 uMoonDir;
  uniform float uMoonOn;
  uniform float uMoonSize;
  uniform vec3 uMoonColor;
  uniform vec3 uNightCloud;
  uniform float uRampPos[${MAX_RAMP_STOPS}];
  uniform vec3 uRampCol[${MAX_RAMP_STOPS}];
  uniform int uRampN;
  float skyHash(vec3 p) {
    p = fract(p * vec3(0.1031, 0.1030, 0.0973));
    p += dot(p, p.yxz + 33.33);
    return fract((p.x + p.y) * p.z);
  }
  /** Dégradé de nuit (« color ramp ») : t = 0 à l'horizon, 1 au zénith. */
  vec3 nightRamp(float t) {
    vec3 c = uRampCol[0];
    for (int i = 1; i < ${MAX_RAMP_STOPS}; i++) {
      if (i >= uRampN) break;
      float a = uRampPos[i - 1];
      float b = uRampPos[i];
      c = mix(c, uRampCol[i], clamp((t - a) / max(b - a, 1e-4), 0.0, 1.0));
    }
    return c;
  }
  /** Bruit de valeur 3D (voie lactée). */
  float skyNoise3(vec3 p) {
    vec3 i = floor(p);
    vec3 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = mix(skyHash(i), skyHash(i + vec3(1, 0, 0)), f.x);
    float b = mix(skyHash(i + vec3(0, 1, 0)), skyHash(i + vec3(1, 1, 0)), f.x);
    float c = mix(skyHash(i + vec3(0, 0, 1)), skyHash(i + vec3(1, 0, 1)), f.x);
    float d = mix(skyHash(i + vec3(0, 1, 1)), skyHash(i + vec3(1, 1, 1)), f.x);
    return mix(mix(a, b, f.y), mix(c, d, f.y), f.z);
  }
  float skyFbm3(vec3 p) {
    float r = 0.0;
    float a = 0.5;
    for (int i = 0; i < 4; i++) {
      r += a * skyNoise3(p);
      a *= 0.5;
      p = p * 2.03 + 7.1;
    }
    return r;
  }
  /** Étoiles : une au plus par cellule d'une grille sur la sphère (repère du ciel). */
  vec3 starLayer(vec3 d, float px, float scale, float density, float bright, float seed) {
    vec3 p = d * scale;
    vec3 cell = floor(p);
    float h = skyHash(cell + seed);
    if (h > density) return vec3(0.0);
    vec3 star = cell + vec3(skyHash(cell + 11.7 + seed), skyHash(cell + 27.3 + seed), skyHash(cell + 41.9 + seed));
    float dist = length(p - star);
    // Taille au moins d'un pixel (pas de scintillement en bougeant) : px, mesuré avant tout
    // branchement (fwidth après un « return » propre à certains pixels n'est pas défini :
    // Intel et Apple y donnent n'importe quoi, des étoiles énormes).
    float r = max(0.07, px * scale * 0.9);
    float a = 1.0 - smoothstep(0.0, r, dist);
    float mag = pow(skyHash(cell + 5.1 + seed), 6.0) * 3.0 + 0.15;
    vec3 tint = mix(vec3(0.75, 0.82, 1.0), vec3(1.0, 0.86, 0.7), skyHash(cell + 3.3 + seed));
    return tint * a * mag * bright;
  }
  /** Ciel étoilé et voie lactée (bande lumineuse, nuages d'étoiles, bande sombre au centre). */
  vec3 starField(vec3 dir) {
    // Taille angulaire d'un pixel : calculée ici, avant tout branchement.
    float px = length(fwidth(dir));
    vec3 d = uStarRot * dir;
    // Plan de la galaxie (incliné) et son centre, plus brillant et plus chaud.
    vec3 n = normalize(vec3(0.35, 0.62, 0.70));
    vec3 core = normalize(cross(n, vec3(0.0, 1.0, 0.0)));
    float off = dot(d, n);
    float band = exp(-off * off / 0.03);
    float toward = max(dot(d, core), 0.0);
    // Bruits calculés seulement dans la bande (le reste du ciel n'en a pas besoin).
    float cloud = 0.5;
    vec3 milky = vec3(0.0);
    if (band * uMilky > 0.004) {
      cloud = skyFbm3(d * 5.0);
      float fine = skyFbm3(d * 22.0 + 3.0);
      float rift = exp(-pow((off - 0.03 * (cloud - 0.5)) / 0.035, 2.0)) * smoothstep(0.35, 0.65, skyFbm3(d * 9.0 + 11.0));
      float glow = band * (0.35 + 0.9 * cloud * cloud) * (0.6 + 0.6 * fine) * (1.0 - 0.75 * rift) * (0.55 + 0.9 * pow(toward, 3.0));
      milky = glow * mix(vec3(0.55, 0.62, 0.85), vec3(1.0, 0.85, 0.65), pow(toward, 4.0)) * 0.16 * uMilky;
    }
    // Image d'éclairage (cuisson) : sans étoiles, plus petites qu'un de ses texels (elles
    // n'y feraient que du bruit) et qui n'éclairent pas la scène.
    if (uBake > 0.5) return milky;
    vec3 s = starLayer(d, px, 140.0, 0.22, 1.0, 0.0);
    // Poussière d'étoiles fines, bien plus dense dans la voie lactée.
    s += starLayer(d, px, 420.0, 0.06 + 0.5 * band * uMilky * cloud, 0.35, 17.0);
    return s * uStars + milky;
  }
  /** Lune : disque éclairé, bord assombri, quelques mers, halo qui s'éteint en douceur. */
  vec3 moonDisc(vec3 dir) {
    float c = dot(dir, uMoonDir);
    float rad = 0.009 * uMoonSize;
    float ang = acos(clamp(c, -1.0, 1.0));
    float halo = exp(-ang / (rad * 2.5)) * 0.06 + exp(-ang / (rad * 18.0)) * 0.025;
    if (ang > rad * 1.05) return uMoonColor * halo;
    float disc = 1.0 - smoothstep(rad * 0.92, rad, ang);
    vec3 up = abs(uMoonDir.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
    vec3 tx = normalize(cross(up, uMoonDir));
    vec3 ty = cross(uMoonDir, tx);
    vec2 q = vec2(dot(dir, tx), dot(dir, ty)) / rad;
    float limb = sqrt(max(0.0, 1.0 - dot(q, q)));
    float maria = 0.78 + 0.22 * smoothstep(0.2, 0.7, skyHash(floor(vec3(q * 3.0, 1.0))) * 0.6 + skyHash(floor(vec3(q * 7.0, 2.0))) * 0.4);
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
      uniform int uCloudDetail;
      uniform float uTwilight;
      uniform float uNight;
      uniform float uSunCos;
      uniform float uSunsetGain;
      uniform float uSunsetGlow;
      uniform vec3 uSunsetTint;
      uniform vec3 uSunFlat;
      #define toneMappingExposure uSkyExposure
      #include <tonemapping_pars_fragment>
      ${TONE_GLSL}
      ${NIGHT_GLSL}`,
    ],
    // Détail des nuages réglable : couches de bruit (fbm) au-delà du réglage ignorées.
    [/for \( int i = 0; i < 4; i \+\+ \) \{(\s*)result \+= amplitude \* noise\( p \);/, 'for ( int i = 0; i < 4; i ++ ) {$1if ( i >= uCloudDetail ) break;$1result += amplitude * noise( p );'],
    // Taille du disque solaire réglable.
    [/const float sunAngularDiameterCos = [\d.]+;/, '#define sunAngularDiameterCos uSunCos'],
    [
      'vec3 direction = normalize( vWorldPosition - cameraPosition );',
      equirect
        ? `float lon = (vUv.x - 0.5) * 2.0 * pi;
      float lat = (vUv.y - 0.5) * pi;
      vec3 direction = vec3(cos(lat) * cos(lon), sin(lat), cos(lat) * sin(lon));
      float skyCloudA = 0.0;
      float skyCloudShade = 1.0;`
        : `vec3 direction = normalize( vWorldPosition - cameraPosition );
      float skyCloudA = 0.0;
      float skyCloudShade = 1.0;`,
    ],
    // Coucher : les nuages restent éclairés (l'exemple les éteint dès que le soleil est bas).
    ['float dayFactor = smoothstep( -0.08, 0.3, vSunDirection.y );', 'float dayFactor = max( smoothstep( -0.08, 0.3, vSunDirection.y ), uSunsetGlow );'],
    ['float alpha = ( 1.0 - exp( depth * cloudDensity * -12.0 ) ) * horizonFade;', 'float alpha = ( 1.0 - exp( depth * cloudDensity * -12.0 ) ) * horizonFade;\n\t\t\t\tskyCloudA = alpha;\n\t\t\t\tskyCloudShade = shade;'],
    [
      /#include <tonemapping_fragment>/,
      `// Coucher plus éclatant, puis crépuscule qui s'éteint jusqu'à la nuit.
      gl_FragColor.rgb *= uSunsetGain * uTwilight * mix(vec3(1.0), uSunsetTint, exp(-max(direction.y, 0.0) / 0.35));
      // Exposition de l'exemple, puis tone mapping UNE seule fois :
      // - Rendu sans tone mapping : celui de l'exemple (ACES), ici ;
      // - Rendu avec tone mapping : radiance brute, la courbe du Rendu l'applique (comme le
      //   tone mapping du renderer dans l'exemple). Les ajouts ci-dessous (lueur du coucher,
      //   nuit) sont choisis en couleurs affichées : compensés par l'inverse de la courbe.
      // Plafond : au-delà, l'ACES affiche déjà blanc (0,97) ; évite que le bloom du Rendu
      // n'embrase tout le ciel autour du soleil.
      vec3 skyRaw = gl_FragColor.rgb * uSkyExposure;
      skyRaw *= min(1.0, (uPostTone == 0 ? 64.0 : 6.0 / uPostExposure) / max(max(skyRaw.r, skyRaw.g), max(skyRaw.b, 1e-6)));
      vec3 skyShown = uPostTone == 0 ? skyAces(skyRaw) : skyCurve(skyRaw * uPostExposure);
      vec3 skyAdd = vec3(0.0);
      // Coucher : lueur orangée sur tout le bas du ciel, plus forte du côté du soleil, rose
      // et violette en face ; elle s'éteint avec le crépuscule.
      if (uSunsetGlow > 0.0) {
        vec2 hz = normalize(direction.xz + 1e-5);
        float side = max(dot(hz, uSunFlat.xz), 0.0);
        float y = max(direction.y, 0.0);
        vec3 warm = mix(vec3(0.30, 0.05, 0.10), vec3(0.85, 0.22, 0.03), side * side);
        vec3 glowCol = warm * exp(-y / mix(0.10, 0.28, side)) + vec3(0.04, 0.01, 0.05) * (1.0 - y);
        skyAdd += glowCol * (0.3 + 0.7 * side) * uSunsetGlow * uTwilight * (1.0 - 0.5 * skyCloudA);
        // Nuages embrasés par en dessous.
        skyAdd += vec3(0.9, 0.28, 0.05) * skyCloudA * skyCloudShade * (0.25 + 0.75 * side) * uSunsetGlow * uTwilight * 0.5;
      }
      // Nuit : dégradé, étoiles, voie lactée et lune (cachées par les nuages et sous l'horizon).
      if (uNight > 0.0) {
        float above = smoothstep(-0.01, 0.06, direction.y);
        float moonSide = max(dot(direction, uMoonDir), 0.0) * uMoonOn;
        vec3 base = nightRamp(clamp(direction.y, 0.0, 1.0));
        // Nuages de nuit : leur couleur, plus claire du côté de la lune.
        vec3 nightCloud = uNightCloud * mix(0.55, 1.0, skyCloudShade) * (1.0 + 1.5 * pow(moonSide, 8.0));
        vec3 night = mix(base, nightCloud, skyCloudA);
        vec3 lights = (starField(direction) + moonDisc(direction) * uMoonOn * (1.0 - 0.6 * skyCloudA)) * above * (1.0 - skyCloudA * 0.9);
        skyAdd += (night + lights * mix(vec3(1.0), Fex, 0.6)) * uNight;
      }
      if (uPostTone == 0) gl_FragColor.rgb = skyShown + skyAdd;
      // Radiance brute + l'écart qui, après la courbe du Rendu, donne exactement l'ajout.
      else {
        // Cible affichée limitée sous le blanc, sans changer sa teinte (étoiles, lune).
        vec3 target = skyShown + skyAdd;
        target /= max(1.0, max(target.r, max(target.g, target.b)) / 0.92);
        gl_FragColor.rgb = skyRaw + max(skyCurveInv(target) - skyCurveInv(skyShown), vec3(0.0)) / uPostExposure;
      }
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

/* Transmission de l'atmosphère vers le soleil (mêmes formules que Sky.js) : couleur de sa lumière. */
const TOTAL_RAYLEIGH = [5.804542996261093e-6, 1.3562911419845635e-5, 3.0265902468824876e-5];
const MIE_CONST = [1.8399918514433978e14, 2.7798023919660528e14, 4.0790479543861094e14];

export function createProceduralSky(scene: Scene, renderer: WebGLRenderer, mobile: boolean) {
  const uniforms = {
    ...(UniformsUtils.clone(SKY_SHADER.uniforms) as Record<'turbidity' | 'rayleigh' | 'mieCoefficient' | 'mieDirectionalG' | 'showSunDisc' | 'cloudCoverage' | 'cloudDensity' | 'cloudElevation' | 'time', { value: number }> & { sunPosition: { value: Vector3 } }),
    uSkyExposure: { value: DEFAULT_SKY_SHADER.exposure },
    uSkyIntensity: { value: 1 },
    uCloudDetail: { value: DEFAULT_SKY_SHADER.cloudDetail },
    uTwilight: { value: 1 },
    uNight: { value: 0 },
    uSunCos: { value: SUN_COS },
    uSunsetGain: { value: 1 },
    uSunsetGlow: { value: 0 },
    uSunsetTint: { value: new Vector3(1, 1, 1) },
    uSunFlat: { value: new Vector3(0, 0, 1) },
    uPostTone: { value: 0 },
    uBake: { value: 0 },
    uPostExposure: { value: 1 },
    uStars: { value: DEFAULT_SKY_SHADER.stars },
    uMilky: { value: DEFAULT_SKY_SHADER.milkyWay },
    uStarRot: { value: new Matrix3() },
    uMoonDir: { value: new Vector3(0, -1, 0) },
    uMoonOn: { value: 0 },
    uMoonSize: { value: DEFAULT_SKY_SHADER.moonSize },
    uMoonColor: { value: new Color('#dfe6ff') },
    uNightCloud: { value: new Color() },
    uRampPos: { value: new Array<number>(MAX_RAMP_STOPS).fill(0) },
    uRampCol: { value: Array.from({ length: MAX_RAMP_STOPS }, () => new Color()) },
    uRampN: { value: 1 },
  };
  const disp = buildShaders(false);
  const material = new ShaderMaterial({
    name: 'CielProcedural',
    uniforms,
    vertexShader: disp.vertex,
    fragmentShader: disp.fragment,
    side: BackSide,
    // Dessiné APRÈS la scène opaque, au fond de la profondeur (z = w) : le test de profondeur
    // écarte tous les pixels déjà couverts (murs, toits). Le shader du ciel, coûteux, ne
    // tourne plus que là où le ciel se voit (avant : sur tout l'écran, puis recouvert).
    depthTest: true,
    depthWrite: false,
    toneMapped: false,
  });
  const mesh = new Mesh(new SphereGeometry(1, 64, 32), material);
  mesh.name = 'ciel-procedural';
  mesh.frustumCulled = false;
  mesh.renderOrder = 1e6;
  mesh.raycast = () => {};
  mesh.visible = false;
  scene.add(mesh);

  // Cuisson équirectangulaire (lumière, brume) : mêmes uniforms, intensité 1 (appliquée ensuite).
  // Sans disque solaire : le soleil éclaire déjà la scène (lumière directionnelle), et sa
  // radiance brute (Rendu avec tone mapping) éblouirait toute la lumière d'environnement.
  const bakeUniforms = { ...uniforms, uSkyIntensity: { value: 1 }, showSunDisc: { value: 0 }, uBake: { value: 1 } };
  const eq = buildShaders(true);
  const bakeMat = new ShaderMaterial({ uniforms: bakeUniforms, vertexShader: eq.vertex, fragmentShader: eq.fragment, depthTest: false, depthWrite: false, toneMapped: false });
  const bakeQuad = new FullScreenQuad(bakeMat);
  const bakeRT = new WebGLRenderTarget(mobile ? 256 : 512, mobile ? 128 : 256, { type: HalfFloatType, depthBuffer: false, minFilter: LinearFilter, magFilter: LinearFilter });
  bakeRT.texture.mapping = EquirectangularReflectionMapping;

  /*
   * LUMIÈRE DU CIEL SUR LA SCÈNE, sans carte préfiltrée (PMREM) : l'image cuite est réduite
   * à 64 × 32 px (moyenne de chaque bloc), relue sans bloquer le GPU, puis résumée en
   * harmoniques sphériques (9 couleurs : le dégradé du ciel selon la direction, côté soleil
   * plus chaud au coucher). C'est exactement ce dont un matériau mat a besoin (rugosité 1,
   * reflets éteints). Coût : une fraction de milliseconde, au lieu d'environ 20 ms par
   * recalcul de la carte préfiltrée sur un petit GPU (saccades quand l'heure défile).
   * Sans rendu en flottant (rare) : null, l'éclairage garde l'ancienne carte préfiltrée.
   */
  const LW = 64;
  const LH = 32;
  const probeSupported = renderer.extensions.has('EXT_color_buffer_float');
  const lightRT = probeSupported ? new WebGLRenderTarget(LW, LH, { type: FloatType, depthBuffer: false }) : null;
  const downMat = new ShaderMaterial({
    uniforms: { tSrc: { value: bakeRT.texture }, uTexel: { value: new Vector2(1 / bakeRT.width, 1 / bakeRT.height) } },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: /* glsl */ `
      uniform sampler2D tSrc;
      uniform vec2 uTexel;
      varying vec2 vUv;
      void main() {
        // 4 × 4 lectures bilinéaires espacées de 2 texels : tout le bloc (8 × 8 texels) moyenné.
        vec3 c = vec3(0.0);
        for (int y = 0; y < 4; y++)
          for (int x = 0; x < 4; x++) c += texture2D(tSrc, vUv + (vec2(float(x), float(y)) - 1.5) * 2.0 * uTexel).rgb;
        gl_FragColor = vec4(c / 16.0, 1.0);
      }`,
    depthTest: false,
    depthWrite: false,
  });
  const downQuad = new FullScreenQuad(downMat);
  /** Lectures en cours (au plus 3, chacune avec son tampon) : une nouvelle à chaque cuisson. */
  const readBuffers = [0, 1, 2].map(() => new Float32Array(LW * LH * 4));
  let lightPixels = readBuffers[0];
  // Base des harmoniques et poids (angle solide) de chaque pixel, calculés une fois.
  const shBasis = new Float32Array(LW * LH * 9);
  const shWeight = new Float32Array(LW * LH);
  {
    const b = new Array<number>(9);
    const d = new Vector3();
    for (let j = 0; j < LH; j++) {
      const lat = ((j + 0.5) / LH - 0.5) * Math.PI;
      for (let i = 0; i < LW; i++) {
        const lon = ((i + 0.5) / LW - 0.5) * 2 * Math.PI;
        // Même direction que la cuisson (vUv → direction).
        d.set(Math.cos(lat) * Math.cos(lon), Math.sin(lat), Math.cos(lat) * Math.sin(lon));
        SphericalHarmonics3.getBasisAt(d, b);
        const k = j * LW + i;
        for (let n = 0; n < 9; n++) shBasis[k * 9 + n] = b[n];
        shWeight[k] = Math.cos(lat);
      }
    }
  }
  const lightSH = new SphericalHarmonics3();
  const lightListeners = new Set<(sh: SphericalHarmonics3) => void>();
  let reading: Promise<void> | null = null;
  const busy = new Set<Float32Array>();
  let readSeq = 0;
  let appliedSeq = 0;
  let readAgain = false;
  let probeOk = probeSupported;
  /** Lumière demandée (le ciel éclaire la scène) : sinon, pas de réduction ni de lecture. */
  let lightWanted = false;

  function projectSH() {
    const c = lightSH.coefficients;
    for (const v of c) v.set(0, 0, 0);
    let total = 0;
    for (let k = 0; k < LW * LH; k++) {
      const w = shWeight[k];
      const r = lightPixels[k * 4] * w;
      const g = lightPixels[k * 4 + 1] * w;
      const bl = lightPixels[k * 4 + 2] * w;
      for (let n = 0; n < 9; n++) {
        const bn = shBasis[k * 9 + n];
        c[n].x += r * bn;
        c[n].y += g * bn;
        c[n].z += bl * bn;
      }
      total += w;
    }
    const norm = (4 * Math.PI) / total;
    for (const v of c) v.multiplyScalar(norm);
  }

  /**
   * Relit l'image réduite sans attendre le GPU (résultat une à deux images plus tard), puis
   * prévient les abonnés. Plusieurs lectures peuvent se chevaucher ; un résultat plus ancien
   * que le dernier appliqué est ignoré.
   */
  function readLight(): Promise<void> {
    if (!lightRT || !probeOk) return Promise.resolve();
    const buf = readBuffers.find((b) => !busy.has(b));
    if (!buf) {
      readAgain = true;
      return reading ?? Promise.resolve();
    }
    busy.add(buf);
    perfCount('Lumière du ciel relue');
    const seq = ++readSeq;
    const p = renderer
      .readRenderTargetPixelsAsync(lightRT, 0, 0, LW, LH, buf)
      .then(() => {
        if (seq < appliedSeq) return;
        appliedSeq = seq;
        lightPixels = buf;
        projectSH();
        for (const l of lightListeners) l(lightSH);
      })
      .catch((err) => {
        probeOk = false;
        console.warn('[ciel] lecture de la lumière du ciel impossible : carte préfiltrée à la place', err);
      })
      .finally(() => {
        busy.delete(buf);
        if (reading === p) reading = null;
        if (readAgain && probeOk) {
          readAgain = false;
          // Image réduite déjà à jour (dernière cuisson) : relue.
          void readLight();
        }
      });
    reading = p;
    return p;
  }

  const cfg: SkyShaderDef = { ...DEFAULT_SKY_SHADER };
  let version = 0;
  let baked = -1;
  let bakedTime = 0;
  let lastBake = -Infinity;
  const sunDir = new Vector3(0, 1, 0);

  /** Uniforms qui dépendent de la hauteur du soleil (et de l'éclat du coucher). */
  function applySun() {
    const el = MathUtils.radToDeg(Math.asin(MathUtils.clamp(sunDir.y, -1, 1)));
    // Crépuscule : le ciel du coucher reste entier jusqu'à −2°, puis s'éteint jusqu'à −12°.
    uniforms.uTwilight.value = MathUtils.smoothstep(el, -12, -2);
    // Coucher : plus le soleil est bas (sous 12°), plus le ciel et les nuages s'embrasent.
    const low = 1 - MathUtils.smoothstep(el, 0, 12);
    uniforms.uSunsetGain.value = 1 + 0.35 * cfg.sunset * low;
    const strength = Math.min(1, cfg.sunset / 3);
    uniforms.uSunsetGlow.value = strength * low;
    // Teinte chaude du coucher (moins de bleu et de vert dans la diffusion).
    const w = strength * low;
    uniforms.uSunsetTint.value.set(1, 1 - 0.35 * w, 1 - 0.7 * w);
    uniforms.uSunFlat.value.set(sunDir.x, 0, sunDir.z);
    if (uniforms.uSunFlat.value.lengthSq() < 1e-8) uniforms.uSunFlat.value.set(0, 0, 1);
    uniforms.uSunFlat.value.normalize();
    uniforms.uNight.value = 1 - MathUtils.smoothstep(el, -8, 2);
    uniforms.showSunDisc.value = cfg.showSunDisc && sunDir.y > -0.02 ? 1 : 0;
  }

  function set(p: Partial<SkyShaderDef>) {
    Object.assign(cfg, p);
    const u = uniforms;
    u.turbidity.value = cfg.turbidity;
    u.rayleigh.value = cfg.rayleigh;
    u.mieCoefficient.value = cfg.mieCoefficient;
    u.mieDirectionalG.value = cfg.mieDirectionalG;
    u.cloudCoverage.value = cfg.cloudCoverage;
    u.cloudDensity.value = cfg.cloudDensity;
    u.cloudElevation.value = cfg.cloudElevation;
    u.uCloudDetail.value = Math.round(MathUtils.clamp(cfg.cloudDetail ?? 4, 1, 4));
    u.uSkyExposure.value = cfg.exposure;
    u.uStars.value = cfg.stars;
    u.uMilky.value = cfg.milkyWay;
    u.uMoonSize.value = cfg.moonSize;
    u.uSunCos.value = Math.cos(Math.acos(SUN_COS) * Math.max(cfg.sunSize, 0.01));
    u.uNightCloud.value.set(cfg.nightCloud);
    // Dégradé : étapes triées par position.
    const stops = [...(cfg.nightRamp?.length ? cfg.nightRamp : DEFAULT_SKY_SHADER.nightRamp)].sort((a, b) => a[0] - b[0]).slice(0, MAX_RAMP_STOPS);
    u.uRampN.value = stops.length;
    stops.forEach(([pos, col], i) => {
      u.uRampPos.value[i] = pos;
      u.uRampCol.value[i].set(col);
    });
    applySun();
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
      // (au-delà de l'exemple, limité à 0°) : la diffusion garde le soleil à 1° au-dessus,
      // le crépuscule puis la nuit prennent le relais.
      const minY = Math.sin((1 * Math.PI) / 180);
      const p = uniforms.sunPosition.value.copy(dir);
      if (p.y < minY) {
        const flat = Math.hypot(p.x, p.z) || 1;
        const k = Math.sqrt(1 - minY * minY) / flat;
        p.set(p.x * k, minY, p.z * k);
      }
      applySun();
      uniforms.uMoonDir.value.copy(dir).negate();
      uniforms.uMoonOn.value = moon ? 1 : 0;
      uniforms.uStarRot.value.copy(starRot);
    },
    /**
     * Couleur de la lumière du soleil traversant l'atmosphère (comme le disque du shader) :
     * blanche-jaune à midi, orangée au coucher ; normalisée (composante la plus forte = 1).
     * Blanc si le réglage est désactivé.
     */
    sunTint(out: Color) {
      if (!cfg.sunColor) return out.setRGB(1, 1, 1);
      const y = Math.max(uniforms.sunPosition.value.y, 0);
      const zen = Math.acos(y);
      const inv = 1 / (Math.cos(zen) + 0.15 * Math.pow(93.885 - (zen * 180) / Math.PI, -1.253));
      const fade = 1 - MathUtils.clamp(1 - Math.exp(y / 450000), 0, 1);
      const rc = cfg.rayleigh - (1 - fade);
      const mie = 0.434 * (0.2 * cfg.turbidity * 10e-18) * cfg.mieCoefficient;
      const c = [0, 1, 2].map((i) => Math.exp(-(TOTAL_RAYLEIGH[i] * rc * 8.4e3 * inv + MIE_CONST[i] * mie * 1.25e3 * inv)));
      const m = Math.max(c[0], c[1], c[2], 1e-6);
      // Adouci : orangé (et non rouge sang) au coucher, comme la lumière perçue.
      return out.setRGB(Math.pow(c[0] / m, 0.4), Math.pow(c[1] / m, 0.4), Math.pow(c[2] / m, 0.4));
    },
    /**
     * Tone mapping du Rendu (aucun : le ciel applique l'ACES de l'exemple ; sinon il laisse
     * le Rendu l'appliquer une seule fois) et son exposition.
     */
    setPostTone(tone: 'none' | 'aces' | 'agx' | 'neutral' | 'reinhard', exposure: number) {
      const t = { none: 0, aces: 1, agx: 2, neutral: 3, reinhard: 4 }[tone] ?? 0;
      const e = Math.max(exposure, 1e-3);
      if (t !== uniforms.uPostTone.value || Math.abs(e - uniforms.uPostExposure.value) > 1e-4) version++;
      uniforms.uPostTone.value = t;
      uniforms.uPostExposure.value = e;
    },
    setIntensity(i: number) {
      uniforms.uSkyIntensity.value = i;
    },
    /** Nuages animés (secondes), comme l'exemple. */
    setTime(t: number) {
      // Nuages figés : le temps ne bouge plus (dessin identique, pas de recalcul pour eux).
      if (cfg.cloudMotion !== false) uniforms.time.value = t;
    },
    /**
     * Recalcule l'image équirectangulaire si le ciel a changé : à CHAQUE image tant qu'il
     * change (soleil, heure, réglages), pour que la brume et la lumière suivent le ciel sans
     * palier (une transition jour / nuit rapide en paliers de 100 à 250 ms « clignotait » :
     * toute l'image change d'un coup). Coût : le ciel sur 512 × 256 px (256 × 128 sur
     * mobile), bien moins que l'écran. Nuages seuls qui dérivent : 4 fois par seconde.
     * `throttled` (lumière par carte préfiltrée, coûteuse) : au plus toutes les 100 ms
     * (250 ms sur mobile). Retourne vrai si elle a été recalculée.
     */
    bake(now: number, force = false, throttled = false) {
      const clouds = cfg.cloudCoverage > 0 && cfg.cloudMotion !== false && now - bakedTime > 250;
      if (!force && baked === version && !clouds) return false;
      if (!force && throttled && now - lastBake < (mobile ? 250 : 100)) return false;
      const prev = renderer.getRenderTarget();
      renderer.setRenderTarget(bakeRT);
      bakeQuad.render(renderer);
      if (lightRT && probeOk && lightWanted) {
        renderer.setRenderTarget(lightRT);
        downQuad.render(renderer);
      }
      renderer.setRenderTarget(prev);
      if (lightRT && probeOk && lightWanted) void readLight();
      baked = version;
      bakedTime = lastBake = now;
      perfCount('Ciel recalculé');
      return true;
    },
    texture: bakeRT.texture,
    /** Vrai si la lumière du ciel peut passer par les harmoniques (sinon : carte préfiltrée). */
    get probeReady() {
      return probeOk;
    },
    /** Lumière du ciel en harmoniques sphériques, à chaque cuisson (abonnement ; retourne le désabonnement). */
    onLight(cb: (sh: SphericalHarmonics3) => void) {
      lightListeners.add(cb);
      return () => lightListeners.delete(cb);
    },
    /** Le ciel éclaire la scène : réduire et relire l'image à chaque cuisson. */
    setLightWanted(on: boolean) {
      lightWanted = on;
    },
    /** Lecture en cours de la lumière (fin de la première cuisson). */
    lightSettled: () => reading ?? Promise.resolve(),
    dispose() {
      lightRT?.dispose();
      downMat.dispose();
      downQuad.dispose();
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
