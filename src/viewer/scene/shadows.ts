import {
  BoxGeometry,
  Color,
  CylinderGeometry,
  BufferGeometry,
  DirectionalLight,
  EdgesGeometry,
  Float32BufferAttribute,
  Group,
  Line,
  LineBasicMaterial,
  LineSegments,
  MathUtils,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshDepthMaterial,
  MeshStandardMaterial,
  Object3D,
  OrthographicCamera,
  PCFShadowMap,
  SphereGeometry,
  Vector3,
  VSMShadowMap,
  WireframeGeometry,
  type Box3,
  type Material,
  type Scene,
  type WebGLRenderer,
} from 'three';
import { DEFAULT_SUN, MAX_CULL_VOLUMES, type CullVolumeDef, type ObjectShadow, type SunDef } from '../config/scene-model';
import { perfCount } from '../perfCount';
import { claimHeavy } from '../frameBudget';

/**
 * SOLEIL (lumière directionnelle unique, ombre portée) et VOLUMES DE CULL D'OMBRE.
 *
 * Soleil : sa lumière s'AJOUTE à celle de l'environnement sur les matériaux éclairés ;
 * dans l'ombre, il n'ajoute rien (la texture garde sa lumière photographiée).
 * Ombre : VSM (bords flous) sur ordinateur, PCF sur mobile (plus léger). La carte d'ombre
 * n'est PAS recalculée à chaque image (`autoUpdate = false`) : seulement quand le soleil,
 * un volume ou un objet change (`invalidate`), juste avant le rendu suivant.
 *
 * Volumes de cull : boîtes / sphères qui percent les ombres sans rien changer à
 * l'affichage. Dans la passe d'ombre seulement, un matériau de profondeur propre à chaque
 * objet (`customDepthMaterial`) jette les fragments situés dans un volume : la lumière
 * passe (fenêtres, oculus…). Au plus MAX_CULL_VOLUMES volumes actifs.
 *
 * Soleil éteint : aucune lumière ajoutée, carte d'ombre désactivée, rendu identique.
 */
export interface ShadowsOptions {
  renderer: WebGLRenderer;
  scene: Scene;
  /** Boîte de l'objet de référence : zone couverte par l'ombre (plus la marge). */
  box: Box3;
  sun?: SunDef;
  volumes?: CullVolumeDef[];
  mobile: boolean;
}

interface Entry {
  root: Object3D;
  flags: ObjectShadow;
  /** Contient au moins un matériau éclairé (reçoit la lumière, donc les ombres). */
  lit: boolean;
  depth: MeshDepthMaterial;
  mask: { value: number };
}

const SUN_COLOR = '#ffd43b';
const MOON_COLOR = '#a9c1ff';
const VOLUME_COLOR = '#ff922b';
const VOLUME_OFF = '#868e96';
const toRad = MathUtils.degToRad;

export function createShadows(opts: ShadowsOptions) {
  const { renderer, scene, box, mobile } = opts;
  const sun = { ...DEFAULT_SUN, ...opts.sun };
  let volumes: CullVolumeDef[] = (opts.volumes ?? []).map((v) => ({ ...v }));
  const entries = new Map<string, Entry>();

  // Type de carte d'ombre global (fixé une fois : en changer recompile tout).
  renderer.shadowMap.type = mobile ? PCFShadowMap : VSMShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.enabled = false;

  const center = box.getCenter(new Vector3());
  const radius = () => box.getSize(new Vector3()).length() / 2 + sun.margin;

  // ---- Lumière -------------------------------------------------------------------
  const light = new DirectionalLight();
  light.name = 'soleil';
  light.target.position.copy(center);
  // Tous les calques : l'ombre ne dépend pas de la caméra qui déclenche son calcul.
  light.shadow.camera.layers.enableAll();
  let inScene = false;
  /** Teinte de la lumière du soleil (ciel procédural), ou null. */
  let sunTint: Color | null = null;

  /** Direction (unitaire) d'un astre à cet azimut / cette hauteur (degrés). */
  const dirOf = (azimuth: number, elevation: number, out = new Vector3()) => {
    const az = toRad(azimuth);
    const el = toRad(MathUtils.clamp(elevation, -89, 89));
    return out.set(Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az));
  };
  /** Direction du soleil (même sous l'horizon : poignée du gizmo). */
  const direction = (out = new Vector3()) => dirOf(sun.azimuth, sun.elevation, out);

  /**
   * Astre qui éclaire : le soleil au-dessus de l'horizon, la lune (miroir) en dessous ; chacun
   * en fondu sur la bande de crépuscule, aucune lumière directe à l'horizon.
   */
  function celestial() {
    const e = sun.elevation;
    const fade = (h: number) => (sun.twilight > 0 ? MathUtils.smoothstep(h, 0, sun.twilight) : h > 0 ? 1 : 0);
    if (e >= 0) return { moon: false, dir: direction(), color: sun.color, intensity: sun.intensity * fade(e) };
    return { moon: true, dir: dirOf(sun.azimuth + 180, -e), color: sun.moonColor, intensity: sun.moon ? sun.moonIntensity * fade(-e) : 0 };
  }

  /** Caméra orthographique de l'ombre ajustée à la boîte de référence (+ marge), vue du soleil. */
  const tmpCam = new OrthographicCamera();
  function fitShadowCamera() {
    const R = radius();
    const eye = celestial().dir.multiplyScalar(R * 2).add(center);
    light.position.copy(eye);
    tmpCam.position.copy(eye);
    tmpCam.lookAt(center);
    tmpCam.updateMatrixWorld();
    const m = sun.margin;
    const min = new Vector3(Infinity, Infinity, Infinity);
    const max = new Vector3(-Infinity, -Infinity, -Infinity);
    const p = new Vector3();
    for (let i = 0; i < 8; i++) {
      p.set(i & 1 ? box.max.x + m : box.min.x - m, i & 2 ? box.max.y + m : box.min.y - m, i & 4 ? box.max.z + m : box.min.z - m);
      p.applyMatrix4(tmpCam.matrixWorldInverse);
      min.min(p);
      max.max(p);
    }
    const cam = light.shadow.camera;
    cam.left = min.x;
    cam.right = max.x;
    cam.bottom = min.y;
    cam.top = max.y;
    // La caméra regarde vers −Z : profondeurs = −z.
    cam.near = Math.max(0.1, -max.z - 1);
    cam.far = -min.z + 1;
    cam.updateProjectionMatrix();
    light.updateMatrixWorld();
    light.target.updateMatrixWorld();
  }

  /** Recompile les matériaux éclairés (ombre activée / désactivée). */
  function refreshMaterials() {
    for (const e of entries.values())
      e.root.traverse((o) => {
        if (!(o instanceof Mesh)) return;
        for (const mt of (Array.isArray(o.material) ? o.material : [o.material]) as Material[]) if (mt instanceof MeshStandardMaterial) mt.needsUpdate = true;
      });
  }

  function syncSun() {
    const want = sun.enabled;
    if (want !== inScene) {
      if (want) scene.add(light, light.target);
      else scene.remove(light, light.target);
      inScene = want;
    }
    const shadows = want && sun.shadows;
    if (renderer.shadowMap.enabled !== shadows || light.castShadow !== shadows) {
      renderer.shadowMap.enabled = shadows;
      light.castShadow = shadows;
      refreshMaterials();
    }
    const sky = celestial();
    light.color.set(sky.color);
    // Ciel procédural : la lumière du soleil prend la couleur que lui donne l'atmosphère.
    if (!sky.moon && sunTint) light.color.multiply(sunTint);
    // Intensité 1 : face au soleil, un matériau reçoit en plus l'équivalent de sa texture
    // (l'éclairage direct diffus vaut couleur × albedo / π).
    light.intensity = sky.intensity * Math.PI;
    const res = mobile ? Math.min(sun.resolution, 1024) : sun.resolution;
    // Flou exprimé pour une carte de 2048 px : même largeur au sol quelle que soit la
    // résolution. Mobile (PCF, 5 échantillons) : plafonné, au-delà le bord devient bruité.
    const radius = sun.softness * (res / 2048);
    light.shadow.radius = mobile ? Math.min(radius, 6) : radius;
    // VSM : plus d'échantillons pour un grand flou (coût au recalcul de l'ombre seulement).
    light.shadow.blurSamples = mobile ? 4 : MathUtils.clamp(Math.ceil(radius), 8, 32);
    light.shadow.bias = sun.bias;
    light.shadow.normalBias = sun.normalBias;
    if (light.shadow.mapSize.x !== res) {
      light.shadow.mapSize.set(res, res);
      light.shadow.map?.dispose();
      light.shadow.map = null;
    }
    fitShadowCamera();
    placeSunHandle();
    invalidate();
  }

  // ---- Volumes de cull -------------------------------------------------------------
  const cullUniforms = {
    uCullInv: { value: Array.from({ length: MAX_CULL_VOLUMES }, () => new Matrix4()) },
    uCullShape: { value: new Array<number>(MAX_CULL_VOLUMES).fill(0) },
    uCullCount: { value: 0 },
  };
  const vertexPars = /* glsl */ `
    varying vec3 vCullPos;`;
  const vertexMain = /* glsl */ `
    #include <project_vertex>
    vCullPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`;
  const fragmentPars = /* glsl */ `
    varying vec3 vCullPos;
    uniform mat4 uCullInv[${MAX_CULL_VOLUMES}];
    uniform float uCullShape[${MAX_CULL_VOLUMES}];
    uniform int uCullCount;
    uniform int uCullMask;`;
  // Volume unité : boîte de côté 1 ou sphère de diamètre 1, centrées sur l'origine.
  const fragmentMain = /* glsl */ `
    void main() {
      for (int i = 0; i < ${MAX_CULL_VOLUMES}; i++) {
        if (i >= uCullCount) break;
        if (((uCullMask >> i) & 1) == 0) continue;
        vec3 q = (uCullInv[i] * vec4(vCullPos, 1.0)).xyz;
        // 0 boîte, 1 sphère, 2 cylindre (axe vertical local) ; formes unitaires (diamètre / côté 1).
        bool inside = uCullShape[i] > 1.5 ? (dot(q.xz, q.xz) <= 0.25 && abs(q.y) <= 0.5)
          : uCullShape[i] > 0.5 ? dot(q, q) <= 0.25 : all(lessThanEqual(abs(q), vec3(0.5)));
        if (inside) discard;
      }`;

  /** Matériau de profondeur d'un objet : percé par les volumes de son masque. */
  function depthMaterial() {
    const m = new MeshDepthMaterial();
    const mask = { value: 0 };
    m.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, cullUniforms, { uCullMask: mask });
      shader.vertexShader = shader.vertexShader.replace('#include <common>', `#include <common>\n${vertexPars}`).replace('#include <project_vertex>', vertexMain);
      shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>\n${fragmentPars}`).replace('void main() {', fragmentMain);
    };
    m.customProgramCacheKey = () => 'cull-volumes';
    return { m, mask };
  }

  // Repères (back-office) : soleil et volumes en filaire, masqués par défaut.
  const helpers = new Group();
  helpers.name = 'lighting-helpers';
  helpers.visible = false;
  scene.add(helpers);
  const boxEdges = new EdgesGeometry(new BoxGeometry(1, 1, 1));
  const sphereWire = new WireframeGeometry(new SphereGeometry(0.5, 16, 8));
  const cylinderEdges = new EdgesGeometry(new CylinderGeometry(0.5, 0.5, 1, 24));
  const volumeMats = {
    on: new LineBasicMaterial({ color: VOLUME_COLOR, depthTest: false, transparent: true, opacity: 0.9 }),
    off: new LineBasicMaterial({ color: VOLUME_OFF, depthTest: false, transparent: true, opacity: 0.5 }),
    // Volumes non sélectionnés (affichés pendant qu'un autre l'est) : mêmes couleurs, plus transparents.
    onDim: new LineBasicMaterial({ color: VOLUME_COLOR, depthTest: false, transparent: true, opacity: 0.22 }),
    offDim: new LineBasicMaterial({ color: VOLUME_OFF, depthTest: false, transparent: true, opacity: 0.15 }),
  };
  const volumeObjects = new Map<string, { obj: Group; lines: LineSegments; shape: CullVolumeDef['shape']; active?: boolean }>();
  /**
   * Volume sélectionné dans le back-office. Aucun : repères masqués (vue dégagée) ; sinon,
   * tous affichés, le sélectionné net et les autres plus transparents.
   */
  let focused: string | null = null;
  function paintVolumes() {
    for (const [id, rec] of volumeObjects) {
      rec.obj.visible = focused !== null;
      const sel = id === focused;
      rec.lines.material = rec.active ? (sel ? volumeMats.on : volumeMats.onDim) : sel ? volumeMats.off : volumeMats.offDim;
    }
  }

  function volumeObject(v: CullVolumeDef) {
    let rec = volumeObjects.get(v.id);
    if (rec && rec.shape !== v.shape) {
      helpers.remove(rec.obj);
      rec = undefined;
    }
    if (!rec) {
      const obj = new Group();
      obj.name = `volume:${v.id}`;
      const lines = new LineSegments(v.shape === 'sphere' ? sphereWire : v.shape === 'cylinder' ? cylinderEdges : boxEdges, volumeMats.on);
      lines.renderOrder = 997;
      obj.add(lines);
      helpers.add(obj);
      rec = { obj, lines, shape: v.shape };
      volumeObjects.set(v.id, rec);
    }
    rec.obj.position.fromArray(v.position);
    rec.obj.rotation.set(toRad(v.rotation[0]), toRad(v.rotation[1]), toRad(v.rotation[2]), 'XYZ');
    rec.obj.scale.fromArray(v.scale.map((s) => Math.max(Math.abs(s), 1e-3)));
    rec.obj.updateMatrixWorld(true);
    return rec;
  }

  /** Volumes actifs (dans la limite), dans l'ordre de la liste. */
  const activeVolumes = () => volumes.filter((v) => v.enabled !== false).slice(0, MAX_CULL_VOLUMES);

  /** Uniforms des volumes et masque de chaque objet. */
  function syncVolumes() {
    const active = activeVolumes();
    const seen = new Set<string>();
    for (const v of volumes) {
      const rec = volumeObject(v);
      rec.active = active.includes(v);
      seen.add(v.id);
    }
    for (const [id, rec] of volumeObjects)
      if (!seen.has(id)) {
        helpers.remove(rec.obj);
        volumeObjects.delete(id);
      }
    paintVolumes();
    active.forEach((v, i) => {
      cullUniforms.uCullInv.value[i].copy(volumeObjects.get(v.id)!.obj.matrixWorld).invert();
      cullUniforms.uCullShape.value[i] = v.shape === 'cylinder' ? 2 : v.shape === 'sphere' ? 1 : 0;
    });
    cullUniforms.uCullCount.value = active.length;
    for (const [id, e] of entries) {
      let mask = 0;
      if (e.flags.cull !== false) active.forEach((v, i) => (!v.targets?.length || v.targets.includes(id)) && (mask |= 1 << i));
      e.mask.value = mask;
    }
  }

  // ---- Objets ------------------------------------------------------------------------
  const isLit = (root: Object3D) => {
    let lit = false;
    root.traverse((o) => {
      if (o instanceof Mesh && (Array.isArray(o.material) ? o.material : [o.material]).some((m) => m instanceof MeshStandardMaterial)) lit = true;
    });
    return lit;
  };
  /** Réglages effectifs : par défaut, un objet éclairé projette, reçoit et est percé. */
  const resolved = (e: Entry) => ({
    cast: e.flags.cast ?? e.lit,
    receive: e.lit && (e.flags.receive ?? true),
    cull: e.flags.cull ?? true,
  });
  function syncObject(e: Entry) {
    const f = resolved(e);
    e.root.traverse((o) => {
      if (!(o instanceof Mesh)) return;
      o.castShadow = f.cast;
      o.receiveShadow = f.receive;
      o.customDepthMaterial = f.cull ? e.depth : undefined;
    });
  }

  // ---- Poignée du soleil (gizmo) -------------------------------------------------------
  const sunHandle = new Mesh(new SphereGeometry(1, 16, 12), new MeshBasicMaterial({ color: SUN_COLOR, depthTest: false, transparent: true }));
  sunHandle.name = 'soleil';
  sunHandle.renderOrder = 999;
  const sunLine = new Line(new BufferGeometry(), new LineBasicMaterial({ color: SUN_COLOR, depthTest: false, transparent: true, opacity: 0.7 }));
  sunLine.renderOrder = 998;
  // Lune : repère seulement (toujours à l'opposé du soleil), non déplaçable.
  const moonHandle = new Mesh(sunHandle.geometry, new MeshBasicMaterial({ color: MOON_COLOR, depthTest: false, transparent: true }));
  moonHandle.name = 'lune';
  moonHandle.renderOrder = 999;
  helpers.add(sunHandle, sunLine, moonHandle);
  let handleDist = radius() * 0.9;
  sunHandle.scale.setScalar(radius() * 0.025);

  /** Poignée sur la direction du soleil ; sa distance au centre est conservée (déplacement au gizmo). */
  function placeSunHandle() {
    const d = sunHandle.position.distanceTo(center);
    const cur = d > 1e-3 ? sunHandle.position.clone().sub(center).divideScalar(d) : null;
    const dir = direction();
    // Seuil (0,3°) au-dessus de l'arrondi des angles : la poignée ne saute pas pendant un déplacement au gizmo.
    if (!cur || cur.angleTo(dir) > 0.005) {
      if (d > 1e-3) handleDist = d;
      sunHandle.position.copy(dir.multiplyScalar(handleDist).add(center));
    }
    sunHandle.updateMatrixWorld();
    moonHandle.position.copy(center).multiplyScalar(2).sub(sunHandle.position);
    moonHandle.scale.copy(sunHandle.scale).multiplyScalar(0.8);
    moonHandle.updateMatrixWorld();
    const from = sun.moon ? moonHandle.position : center;
    sunLine.geometry.setAttribute('position', new Float32BufferAttribute([...from.toArray(), ...sunHandle.position.toArray()], 3));
    sunLine.geometry.computeBoundingSphere();
    sunHandle.visible = sunLine.visible = sun.enabled;
    moonHandle.visible = sun.enabled && sun.moon;
    // L'astre qui n'éclaire pas est estompé.
    const day = sun.elevation >= 0;
    (sunHandle.material as MeshBasicMaterial).opacity = day ? 1 : 0.35;
    (moonHandle.material as MeshBasicMaterial).opacity = day ? 0.35 : 1;
  }

  // ---- Mise à jour de la carte d'ombre -------------------------------------------------
  let dirty = true;
  let updates = 0;
  // Cadence maximale des recalculs (heure qui défile, gizmo) : le dernier état est
  // toujours calculé, avec au plus ce retard. Ordinateur : à chaque image (≈ 1 à 1,5 ms),
  // sinon les ombres avancent par à-coups quand le soleil défile. Mobile : 15 par seconde,
  // 4 par seconde pendant un trajet de caméra (l'ombre bouge peu à l'œil, la fluidité prime).
  let moving = false;
  const minInterval = () => (mobile ? (moving ? 250 : 66) : 0);
  let lastUpdate = -Infinity;
  function invalidate() {
    dirty = true;
  }
  /** Caméra en trajet (visite) : recalculs espacés sur mobile. */
  function setMoving(on: boolean) {
    moving = on;
  }
  /** Avant le rendu principal : un seul recalcul de la carte d'ombre si quelque chose a changé. */
  function beforeRender() {
    if (!dirty) return;
    const now = performance.now();
    if (renderer.shadowMap.enabled && now - lastUpdate < minInterval()) return;
    // Un seul calcul lourd par image (sondes, tuile…) : sinon retenté à l'image suivante.
    if (renderer.shadowMap.enabled && !claimHeavy('ombre')) return;
    dirty = false;
    syncVolumes();
    if (renderer.shadowMap.enabled) {
      renderer.shadowMap.needsUpdate = true;
      lastUpdate = now;
      updates++;
      perfCount('Ombre du soleil recalculée');
    }
  }

  syncSun();
  syncVolumes();

  return {
    light,
    /** Repères (poignée du soleil, volumes) : back-office seulement. */
    showHelpers(on: boolean) {
      helpers.visible = on;
    },
    /** Volume sélectionné (net, les autres plus transparents) ; null : repères de volumes masqués. */
    focusVolume(id: string | null) {
      focused = id;
      paintVolumes();
    },
    /** Inscrit un objet (racine) : ombres projetées / reçues, percé par les volumes. */
    addObject(id: string, root: Object3D, flags: ObjectShadow = {}) {
      const { m, mask } = depthMaterial();
      const e: Entry = { root, flags: { ...flags }, lit: isLit(root), depth: m, mask };
      entries.set(id, e);
      syncObject(e);
      invalidate();
    },
    setObjectShadow(id: string, flags: ObjectShadow | undefined) {
      const e = entries.get(id);
      if (!e) return;
      e.flags = { ...flags };
      syncObject(e);
      invalidate();
    },
    /** Réglages effectifs d'un objet (valeurs par défaut comprises). */
    objectShadow(id: string) {
      const e = entries.get(id);
      return e ? { ...resolved(e), lit: e.lit } : null;
    },
    get sun(): Readonly<typeof sun> {
      return sun;
    },
    setSun(patch: SunDef) {
      Object.assign(sun, patch);
      syncSun();
    },
    /**
     * Teinte multipliée à la couleur du soleil (pas de la lune) : la couleur que lui donne
     * le ciel procédural ; null : aucune. Ne touche qu'à la couleur de la lumière.
     */
    setSunTint(tint: Color | null) {
      if (!tint && !sunTint) return;
      sunTint = tint ? (sunTint ?? new Color()).copy(tint) : null;
      const sky = celestial();
      light.color.set(sky.color);
      if (!sky.moon && sunTint) light.color.multiply(sunTint);
    },
    /** Azimut / hauteur correspondant à la position actuelle de la poignée (gizmo). */
    sunFromHandle() {
      const d = sunHandle.position.clone().sub(center).normalize();
      const r1 = (x: number) => Math.round(x * 10) / 10;
      return { azimuth: r1(MathUtils.radToDeg(Math.atan2(d.x, d.z))), elevation: r1(MathUtils.radToDeg(Math.asin(MathUtils.clamp(d.y, -1, 1)))) };
    },
    sunHandle,
    /** Centre de la scène et distance de la poignée du soleil (repère du cycle). */
    center,
    get handleDistance() {
      return handleDist;
    },
    get volumes(): readonly CullVolumeDef[] {
      return volumes;
    },
    /** Remplace la liste des volumes (ajout, suppression, déplacement, activation). */
    setVolumes(list: CullVolumeDef[]) {
      volumes = list.map((v) => ({ ...v }));
      syncVolumes();
      invalidate();
    },
    /** Volumes actifs (matrices, formes) : repris par la capture des sondes (ouvertures). */
    cullUniforms,
    /** Repère 3D d'un volume (cible du gizmo). */
    volumeObject: (id: string) => volumeObjects.get(id)?.obj ?? null,
    /** Un objet a bougé ou changé de visibilité : l'ombre sera recalculée. */
    invalidate,
    setMoving,
    beforeRender,
    /** Coût : volumes actifs, mémoire de la carte d'ombre, nombre de recalculs. */
    stats() {
      const s = light.shadow.mapSize.x;
      // VSM : RG demi-flottant (4 o) + profondeur flottante (4 o) + passe de flou (4 o) ; PCF : profondeur 32 bits.
      const bytes = renderer.shadowMap.enabled ? s * s * (mobile ? 4 : 12) : 0;
      return { activeVolumes: activeVolumes().length, max: MAX_CULL_VOLUMES, mapMB: Math.round(bytes / 1048576), mapSize: s, updates, type: mobile ? 'PCF' : 'VSM' };
    },
    dispose() {
      scene.remove(helpers, light, light.target);
      light.shadow.map?.dispose();
      light.dispose();
      for (const e of entries.values()) e.depth.dispose();
      boxEdges.dispose();
      sphereWire.dispose();
      cylinderEdges.dispose();
      volumeMats.on.dispose();
      volumeMats.off.dispose();
      sunHandle.geometry.dispose();
      (sunHandle.material as Material).dispose();
      (moonHandle.material as Material).dispose();
      sunLine.geometry.dispose();
      (sunLine.material as Material).dispose();
      renderer.shadowMap.enabled = false;
    },
  };
}
export type Shadows = ReturnType<typeof createShadows>;
