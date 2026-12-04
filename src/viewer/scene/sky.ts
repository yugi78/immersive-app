import { BackSide, Euler, Matrix3, Matrix4, Mesh, ShaderMaterial, SphereGeometry, type Scene, type Texture } from 'three';

/**
 * CIEL HDR (arrière-plan) : image équirectangulaire de jour, et de nuit si fournie,
 * mélangées selon l'heure (fondus du matin et du soir), multipliées par l'intensité de
 * l'environnement. La brume prend la couleur de ce ciel derrière chaque objet (SKY_GLSL,
 * mêmes uniforms) : la ville lointaine s'y fond sans silhouette, comme avec un fond uni.
 *
 * Sphère centrée sur la caméra, dessinée en premier, sans profondeur (comme le fond de
 * scène de three) ; masquée pour les caméras orthographiques (carte).
 */

/** Uniforms partagés par le ciel et la brume. */
export function createSkyUniforms() {
  return {
    /** 1 : le ciel HDR est affiché (la brume prend sa couleur). */
    uSkyOn: { value: 0 },
    tSkyDay: { value: null as Texture | null },
    tSkyNight: { value: null as Texture | null },
    /** Part de la nuit (0 : jour, 1 : nuit). */
    uSkyMix: { value: 0 },
    uSkyIntensity: { value: 1 },
    uSkyRot: { value: new Matrix3() },
  };
}
export type SkyUniforms = ReturnType<typeof createSkyUniforms>;

/** Couleur du ciel dans une direction (monde), après <common> (equirectUv). */
export const SKY_GLSL = /* glsl */ `
  uniform float uSkyOn;
  uniform sampler2D tSkyDay;
  uniform sampler2D tSkyNight;
  uniform float uSkyMix;
  uniform float uSkyIntensity;
  uniform mat3 uSkyRot;
  vec3 skyColor(vec3 dir) {
    vec2 uv = equirectUv(normalize(uSkyRot * dir));
    vec3 c = texture2D(tSkyDay, uv).rgb;
    if (uSkyMix > 0.0) c = mix(c, texture2D(tSkyNight, uv).rgb, uSkyMix);
    return c * uSkyIntensity;
  }`;

const m4 = new Matrix4();
const eu = new Euler();

export function createSky(scene: Scene, uniforms: SkyUniforms) {
  const material = new ShaderMaterial({
    uniforms,
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        // Rotation de la vue seulement : le ciel est à l'infini.
        gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
        gl_Position.z = gl_Position.w;
        // Caméra orthographique (carte) : pas de ciel.
        if (projectionMatrix[3][3] == 1.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      #include <common>
      ${SKY_GLSL}
      varying vec3 vDir;
      void main() {
        gl_FragColor = vec4(skyColor(vDir), 1.0);
        #include <colorspace_fragment>
      }`,
    side: BackSide,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  const mesh = new Mesh(new SphereGeometry(1, 48, 24), material);
  mesh.name = 'ciel-hdr';
  mesh.frustumCulled = false;
  mesh.renderOrder = -1e6;
  mesh.castShadow = mesh.receiveShadow = false;
  mesh.raycast = () => {};
  mesh.visible = false;
  scene.add(mesh);

  return {
    mesh,
    uniforms,
    /** Rotation autour de la verticale (degrés), même sens que l'environnement. */
    setRotation(deg: number) {
      uniforms.uSkyRot.value.setFromMatrix4(m4.makeRotationFromEuler(eu.set(0, (deg * Math.PI) / 180, 0))).transpose();
    },
    /** Brume fondue dans le ciel, et sphère HDR affichée (le ciel procédural a la sienne). */
    setOn(on: boolean, showMesh = on) {
      mesh.visible = showMesh;
      uniforms.uSkyOn.value = on ? 1 : 0;
    },
    dispose() {
      scene.remove(mesh);
      mesh.geometry.dispose();
      material.dispose();
    },
  };
}
export type Sky = ReturnType<typeof createSky>;

/**
 * Part de la nuit à l'heure h (0 : jour, 1 : nuit), avec les fondus du matin [début, fin]
 * (nuit → jour) et du soir [début, fin] (jour → nuit), en heures, en douceur.
 */
export function nightMix(h: number, dawn: readonly [number, number], dusk: readonly [number, number]) {
  const x = ((h % 24) + 24) % 24;
  const ss = (a: number, b: number) => {
    const t = Math.min(Math.max((x - a) / Math.max(b - a, 1e-3), 0), 1);
    return t * t * (3 - 2 * t);
  };
  if (x < dawn[0] || x >= dusk[1]) return 1;
  if (x < dawn[1]) return 1 - ss(dawn[0], dawn[1]);
  if (x < dusk[0]) return 0;
  return ss(dusk[0], dusk[1]);
}
