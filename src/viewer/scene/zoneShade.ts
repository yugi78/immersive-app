import { DataTexture, DataUtils, FloatType, HalfFloatType, LinearFilter, Matrix4, Mesh, Quaternion, RGBAFormat, Euler, MathUtils, Vector3, Vector4, type Camera, type Material, type Object3D } from 'three';
import type { TourHotspot, TourZoneConfig, Vec3 } from '../config/types';

/**
 * Points d'intérêt « zone » : ce qui est dans les formes (boîte, sphère, cylindre) et les
 * tracés du point actif garde sa couleur ; le reste s'assombrit (noir à `dim`, en couleurs
 * d'écran), avec un dégradé de `fade` m autour des zones.
 *
 * Même calcul pour les maillages (fragment, position du pixel) et les splats (sommet,
 * centre du splat, dans le shader de Spark). Les tracés sont précalculés en une carte des
 * distances vue de dessus (une texture), lue une fois par pixel.
 */

/** Formes par point au plus (tableaux de uniforms : le shader de Spark en a déjà beaucoup). */
export const ZONE_MAX_SHAPES = 8;
/** Taille de la carte des tracés (texels par côté au plus) et finesse (m par texel au moins). */
const FIELD_MAX = 256;
const FIELD_MIN_STEP = 0.25;
/** Fondu d'un point à l'autre (s), dans chaque sens. */
const FADE_S = 0.4;

export const ZONE_DEFAULTS: TourZoneConfig = { dim: 0.5, margin: 2, fade: 4 };

const GLSL = /* glsl */ `
uniform float uZoneAmt;
uniform float uZoneDim;
uniform float uZoneFade;
uniform float uZoneMargin;
uniform int uZoneN;
uniform mat4 uZoneMat[${ZONE_MAX_SHAPES}];
uniform vec4 uZoneShape[${ZONE_MAX_SHAPES}];
uniform sampler2D uZoneField;
uniform float uZoneFieldOn;
uniform vec4 uZoneFieldBox;
/** Distance signée (m) à une forme : négative dedans. */
float zoneSd(int i, vec3 p) {
  vec3 q = (uZoneMat[i] * vec4(p, 1.0)).xyz;
  vec4 s = uZoneShape[i];
  vec3 h = s.xyz;
  if (s.w < 0.5) {
    vec3 d = abs(q) - h;
    return length(max(d, 0.0)) + min(max(d.x, max(d.y, d.z)), 0.0);
  }
  if (s.w < 1.5) return (length(q / h) - 1.0) * min(h.x, min(h.y, h.z));
  vec2 w = vec2((length(q.xz / h.xz) - 1.0) * min(h.x, h.z), abs(q.y) - h.y);
  return length(max(w, 0.0)) + min(max(w.x, w.y), 0.0);
}
/** Facteur de couleur (couleurs d'écran) : 1 dans la zone, 1 - dim loin dehors. */
float zoneShade(vec3 p) {
  if (uZoneAmt <= 0.0) return 1.0;
  float d = 1e9;
  for (int i = 0; i < ${ZONE_MAX_SHAPES}; i++) {
    if (i >= uZoneN) break;
    d = min(d, zoneSd(i, p));
  }
  if (uZoneFieldOn > 0.5) {
    vec2 uv = (p.xz - uZoneFieldBox.xy) / uZoneFieldBox.zw;
    if (uv.x >= 0.0 && uv.y >= 0.0 && uv.x <= 1.0 && uv.y <= 1.0) {
      vec4 f = texture(uZoneField, uv);
      // Distance au tracé (moins la marge), et hors de sa tranche de hauteur.
      d = min(d, max(f.r - uZoneMargin, max(f.b - p.y, p.y - f.g)));
    }
  }
  return 1.0 - uZoneDim * uZoneAmt * smoothstep(0.0, max(uZoneFade, 1e-3), d);
}
`;

type Ring = Vec3[];

/**
 * Carte des distances des tracés, vue de dessus : R = distance horizontale (m, négative à
 * l'intérieur d'un tracé fermé hors de ses trous), G / B = haut et bas de la tranche
 * éclairée du tracé le plus proche.
 */
function buildField(h: TourHotspot, reach: number) {
  const traces = (h.traces ?? []).filter((t) => t.points.length >= 2);
  if (!traces.length) return null;
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const t of traces)
    for (const p of t.points) {
      x0 = Math.min(x0, p[0]);
      z0 = Math.min(z0, p[2]);
      x1 = Math.max(x1, p[0]);
      z1 = Math.max(z1, p[2]);
    }
  x0 -= reach;
  z0 -= reach;
  x1 += reach;
  z1 += reach;
  const step = Math.max(FIELD_MIN_STEP, Math.max(x1 - x0, z1 - z0) / FIELD_MAX);
  const W = Math.max(2, Math.ceil((x1 - x0) / step));
  const H = Math.max(2, Math.ceil((z1 - z0) / step));
  const data = new Float32Array(W * H * 4);
  const segs = traces.map((t) => {
    const rings: Ring[] = t.closed ? [t.points, ...(t.holes ?? [])] : [t.points];
    const s: number[] = [];
    for (const r of rings) {
      const n = t.closed ? r.length : r.length - 1;
      for (let i = 0; i < n; i++) {
        const a = r[i];
        const b = r[(i + 1) % r.length];
        s.push(a[0], a[2], b[0], b[2]);
      }
    }
    const ys = t.points.map((p) => p[1]);
    return { t, s, top: Math.max(...ys) + t.height, bottom: Math.min(...ys) - 3 };
  });
  for (let j = 0; j < H; j++) {
    const z = z0 + (j + 0.5) * step;
    for (let i = 0; i < W; i++) {
      const x = x0 + (i + 0.5) * step;
      let best = Infinity;
      let top = 0;
      let bottom = 0;
      for (const g of segs) {
        let d2 = Infinity;
        let inside = false;
        const s = g.s;
        for (let k = 0; k < s.length; k += 4) {
          const ax = s[k], az = s[k + 1], bx = s[k + 2], bz = s[k + 3];
          const ex = bx - ax, ez = bz - az;
          const l = ex * ex + ez * ez;
          const u = l > 0 ? Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / l)) : 0;
          const dx = x - ax - u * ex, dz = z - az - u * ez;
          d2 = Math.min(d2, dx * dx + dz * dz);
          // Pair-impair sur tous les anneaux : les trous se retranchent.
          if (g.t.closed && az > z !== bz > z && x < ax + ((z - az) / (bz - az)) * ex) inside = !inside;
        }
        const d = inside ? -Math.sqrt(d2) : Math.sqrt(d2);
        if (d < best) {
          best = d;
          top = g.top;
          bottom = g.bottom;
        }
      }
      const o = (j * W + i) * 4;
      data[o] = best;
      data[o + 1] = top;
      data[o + 2] = bottom;
      data[o + 3] = 1;
    }
  }
  return { data, W, H, box: new Vector4(x0, z0, W * step, H * step) };
}

const SHAPE_TYPE = { box: 0, sphere: 1, cylinder: 2 } as const;

export function createZoneShade(initial?: TourZoneConfig) {
  const cfg: TourZoneConfig = { ...ZONE_DEFAULTS, ...initial };
  const blank = new DataTexture(new Float32Array(4), 1, 1, RGBAFormat, FloatType);
  blank.needsUpdate = true;
  const uniforms = {
    uZoneAmt: { value: 0 },
    uZoneDim: { value: cfg.dim },
    uZoneFade: { value: cfg.fade },
    uZoneMargin: { value: cfg.margin },
    uZoneN: { value: 0 },
    uZoneMat: { value: Array.from({ length: ZONE_MAX_SHAPES }, () => new Matrix4()) },
    uZoneShape: { value: Array.from({ length: ZONE_MAX_SHAPES }, () => new Vector4()) },
    uZoneField: { value: blank as DataTexture },
    uZoneFieldOn: { value: 0 },
    uZoneFieldBox: { value: new Vector4(0, 0, 1, 1) },
    /** Splats : caméra du rendu en cours (vue → monde). */
    uZoneCamWorld: { value: new Matrix4() },
  };

  // ---- Maillages : facteur appliqué au pixel, en couleurs linéaires -----------------
  function applyToMaterial(material: Material) {
    const prevCompile = material.onBeforeCompile.bind(material);
    const prevKey = material.customProgramCacheKey.bind(material);
    material.onBeforeCompile = (shader, renderer) => {
      prevCompile(shader, renderer);
      Object.assign(shader.uniforms, uniforms);
      if (!shader.vertexShader.includes('#include <project_vertex>') || !shader.fragmentShader.includes('#include <opaque_fragment>')) return;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vZoneWorld;')
        .replace('#include <project_vertex>', '#include <project_vertex>\nvZoneWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\nvarying vec3 vZoneWorld;\n${GLSL}`)
        // Avant la brume (injectée juste après le même repère) : le lointain reste fondu dans le ciel.
        .replace('#include <opaque_fragment>', '#include <opaque_fragment>\ngl_FragColor.rgb *= pow(zoneShade(vZoneWorld), 2.2);');
    };
    material.customProgramCacheKey = () => `${prevKey()}|zone`;
    material.needsUpdate = true;
  }
  const done = new WeakSet<Material>();
  function apply(root: Object3D) {
    root.traverse((o) => {
      if (!(o instanceof Mesh)) return;
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
        if (done.has(m)) continue;
        done.add(m);
        applyToMaterial(m);
      }
    });
  }

  // ---- Splats : facteur appliqué à la couleur du splat (son centre), linéaire comme les maillages ----
  function applyToSpark(spark: Object3D & { material: Material }) {
    const mat = spark.material as unknown as { vertexShader: string; uniforms: Record<string, unknown>; needsUpdate: boolean };
    const vs = mat.vertexShader;
    const at = 'vRgba = rgba;\n';
    if (!vs.includes(at) || !vs.includes('vec3 viewCenter')) {
      console.warn('[zones] shader Spark inattendu : les splats ne seront pas assombris');
      return;
    }
    const head = vs.indexOf('void main');
    mat.vertexShader = `${vs.slice(0, head)}uniform mat4 uZoneCamWorld;\n${GLSL}\n${vs.slice(head)}`.replace(
      at,
      `${at}    vRgba.rgb *= pow(zoneShade((uZoneCamWorld * vec4(viewCenter, 1.0)).xyz), 2.2);\n`,
    );
    Object.assign(mat.uniforms, uniforms);
    mat.needsUpdate = true;
    // Caméra du rendu (vue, flou de profondeur, pointage) : lue juste avant chaque dessin.
    const prev = spark.onBeforeRender.bind(spark);
    spark.onBeforeRender = (renderer, scene, camera: Camera, ...rest) => {
      uniforms.uZoneCamWorld.value.copy(camera.matrixWorld);
      prev(renderer, scene, camera, ...rest);
    };
  }

  // ---- Point actif et fondu -----------------------------------------------------------
  let current: TourHotspot | null = null;
  let target: TourHotspot | null = null;
  let builtKey = '';
  let fieldKey = '';
  const keyOf = (h: TourHotspot | null) => (h ? JSON.stringify([h.shapes ?? [], h.traces ?? []]) : '');
  const q = new Quaternion();
  const e = new Euler();
  const m = new Matrix4();

  function load(h: TourHotspot | null) {
    current = h;
    builtKey = keyOf(h);
    const shapes = (h?.shapes ?? []).slice(0, ZONE_MAX_SHAPES);
    uniforms.uZoneN.value = shapes.length;
    shapes.forEach((f, i) => {
      // Monde → repère de la forme (sans échelle : distances en mètres).
      e.set(...(f.rotation.map((d) => MathUtils.degToRad(d)) as Vec3));
      m.compose(new Vector3(...f.position), q.setFromEuler(e), new Vector3(1, 1, 1));
      uniforms.uZoneMat.value[i].copy(m).invert();
      uniforms.uZoneShape.value[i].set(f.scale[0] / 2, f.scale[1] / 2, f.scale[2] / 2, SHAPE_TYPE[f.shape]);
    });
    loadField(h);
  }
  function loadField(h: TourHotspot | null) {
    const key = `${keyOf(h)}|${cfg.margin}|${cfg.fade}`;
    if (key === fieldKey) return;
    fieldKey = key;
    const f = h ? buildField(h, cfg.margin + cfg.fade + 2) : null;
    if (uniforms.uZoneField.value !== blank) uniforms.uZoneField.value.dispose();
    if (!f) {
      uniforms.uZoneField.value = blank;
      uniforms.uZoneFieldOn.value = 0;
      return;
    }
    // Demi-flottants : filtrage linéaire possible partout (les flottants 32 bits ne le sont pas sur iPhone).
    const half = new Uint16Array(f.data.length);
    for (let i = 0; i < half.length; i++) half[i] = DataUtils.toHalfFloat(Math.max(-60000, Math.min(60000, f.data[i])));
    const tex = new DataTexture(half, f.W, f.H, RGBAFormat, HalfFloatType);
    tex.minFilter = tex.magFilter = LinearFilter;
    tex.needsUpdate = true;
    uniforms.uZoneField.value = tex;
    uniforms.uZoneFieldOn.value = 1;
    uniforms.uZoneFieldBox.value.copy(f.box);
  }

  let suspended = false;
  const hasZone = (h: TourHotspot | null) => !!h && h.kind === 'zone' && !!(h.shapes?.length || h.traces?.length);

  return {
    uniforms,
    apply,
    applyToSpark,
    /** Réglages généraux (assombrissement, marge, dégradé). */
    set(patch: Partial<TourZoneConfig> | undefined) {
      Object.assign(cfg, ZONE_DEFAULTS, patch ?? {});
      uniforms.uZoneDim.value = cfg.dim;
      uniforms.uZoneFade.value = cfg.fade;
      uniforms.uZoneMargin.value = cfg.margin;
      if (current) loadField(current);
    },
    /** Point actif (ou null) : la zone change en fondu. */
    setActive(h: TourHotspot | null) {
      target = hasZone(h) ? h : null;
      // Même point retouché (back-office) : formes mises à jour sans fondu.
      if (target && current && target.id === current.id && keyOf(target) !== builtKey) load(target);
      else if (target && current && target.id === current.id) current = target;
    },
    /**
     * Surbrillance suspendue (carte ouverte) : coupée aussitôt, le point actif est gardé et la
     * zone revient en fondu à la reprise.
     */
    suspend(on: boolean) {
      suspended = on;
      if (on) uniforms.uZoneAmt.value = 0;
    },
    /** À chaque image. */
    update(dt: number) {
      const a = uniforms.uZoneAmt;
      if (suspended) {
        a.value = 0;
        return;
      }
      const same = target?.id === current?.id;
      if (same && target) a.value = Math.min(1, a.value + dt / FADE_S);
      else if (a.value > 0) a.value = Math.max(0, a.value - dt / FADE_S);
      else {
        load(target);
        if (!target) a.value = 0;
      }
    },
  };
}

export type ZoneShade = ReturnType<typeof createZoneShade>;
