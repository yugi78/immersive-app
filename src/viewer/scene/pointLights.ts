import { Group, LineBasicMaterial, LineSegments, Mesh, MeshBasicMaterial, PointLight, SphereGeometry, WireframeGeometry, type Object3D, type Scene } from 'three';
import { DEFAULT_POINT_LIGHT, MAX_POINT_LIGHTS, type PointLightDef } from '../config/scene-model';

/**
 * LUMIÈRES PONCTUELLES, sans ombre. Leur nombre est limité (8 sur ordinateur, 4 sur mobile) :
 * chaque lumière ajoute un calcul par pixel à tous les matériaux éclairés. Les lumières
 * désactivées sont retirées de la scène (aucun coût) ; ajouter ou retirer une lumière
 * recompile les matériaux éclairés (bref à-coup, au réglage seulement).
 *
 * Repères (back-office) : une petite sphère de la couleur de la lumière (cible du gizmo)
 * et sa portée en filaire léger, affichée seulement pour la lumière sélectionnée.
 */
interface Rec {
  handle: Group;
  light: PointLight;
  bulb: Mesh;
  reach: LineSegments;
}

export function createPointLights(scene: Scene, initial: PointLightDef[] | undefined, mobile: boolean) {
  const max = mobile ? MAX_POINT_LIGHTS.mobile : MAX_POINT_LIGHTS.desktop;
  let list: PointLightDef[] = [];
  const recs = new Map<string, Rec>();
  let focused: string | null = null;
  const helpers = new Group();
  helpers.name = 'point-light-helpers';
  helpers.visible = false;
  scene.add(helpers);
  const bulbGeo = new SphereGeometry(0.25, 12, 8);
  const reachGeo = new WireframeGeometry(new SphereGeometry(1, 16, 8));

  const active = () => list.filter((l) => l.enabled !== false).slice(0, max);

  function rec(def: PointLightDef) {
    let r = recs.get(def.id);
    if (!r) {
      const handle = new Group();
      handle.name = `lumière:${def.id}`;
      const bulb = new Mesh(bulbGeo, new MeshBasicMaterial({ depthTest: false, transparent: true }));
      bulb.renderOrder = 999;
      const reach = new LineSegments(reachGeo, new LineBasicMaterial({ transparent: true, opacity: 0.18, depthTest: false }));
      reach.renderOrder = 996;
      handle.add(bulb, reach);
      helpers.add(handle);
      const light = new PointLight();
      light.castShadow = false;
      r = { handle, light, bulb, reach };
      recs.set(def.id, r);
    }
    return r;
  }

  function set(next: PointLightDef[]) {
    list = next.map((l) => ({ ...l }));
    const on = new Set(active().map((l) => l.id));
    const seen = new Set<string>();
    for (const def of list) {
      seen.add(def.id);
      const r = rec(def);
      const d = { ...DEFAULT_POINT_LIGHT, ...def };
      r.handle.position.fromArray(d.position);
      r.handle.updateMatrixWorld(true);
      r.light.position.copy(r.handle.position);
      r.light.color.set(d.color);
      // Comme le soleil : intensité 1 → à 1 m, l'équivalent de la texture (diffus = couleur × albedo / π).
      r.light.intensity = d.intensity * Math.PI;
      r.light.distance = d.range;
      r.light.decay = d.decay;
      (r.bulb.material as MeshBasicMaterial).color.set(on.has(def.id) ? d.color : '#868e96');
      (r.reach.material as LineBasicMaterial).color.set(d.color);
      r.reach.visible = def.id === focused && on.has(def.id) && d.range > 0;
      r.reach.scale.setScalar(Math.max(d.range, 0.01));
      const want = on.has(def.id);
      if (want && !r.light.parent) scene.add(r.light);
      if (!want && r.light.parent) r.light.removeFromParent();
    }
    for (const [id, r] of recs)
      if (!seen.has(id)) {
        r.light.removeFromParent();
        r.light.dispose();
        helpers.remove(r.handle);
        (r.bulb.material as MeshBasicMaterial).dispose();
        (r.reach.material as LineBasicMaterial).dispose();
        recs.delete(id);
      }
  }

  set(initial ?? []);

  return {
    max,
    get list(): readonly PointLightDef[] {
      return list;
    },
    set,
    /** Repère d'une lumière (cible du gizmo de déplacement). */
    object: (id: string): Object3D | null => recs.get(id)?.handle ?? null,
    showHelpers(on: boolean) {
      helpers.visible = on;
    },
    /** Lumière sélectionnée : seule sa portée est affichée ; null : aucune. */
    focus(id: string | null) {
      focused = id;
      set(list);
    },
    stats: () => ({ active: active().length, max }),
    /** Lumières allumées dans la scène (halos de l'atmosphère). */
    lit(): PointLight[] {
      const out: PointLight[] = [];
      for (const r of recs.values()) if (r.light.parent && r.light.intensity > 0) out.push(r.light);
      return out;
    },
    dispose() {
      set([]);
      scene.remove(helpers);
      bulbGeo.dispose();
      reachGeo.dispose();
    },
  };
}
export type PointLights = ReturnType<typeof createPointLights>;
