import { Color, Mesh, MeshBasicMaterial, MeshStandardMaterial, type Material, type Object3D } from 'three';
import type { MaterialDef } from '../config/scene-model';

/**
 * Réglages d'aspect d'un MATÉRIAU de la scène (bibliothèque de scene.json), à chaud :
 * - exposition : multiplie la couleur de base, donc la texture (éclairés et sans ombrage) ;
 * - auto-illumination (éclairés) : la texture émet sa propre lumière, teintée et dosée
 *   (le shader multiplie l'émission par la texture, voir scene/lighting.ts).
 * Valeurs par défaut (exposition 1, sans émission) : rendu inchangé.
 */
type Look = Pick<MaterialDef, 'exposure' | 'emissive' | 'emissiveIntensity'>;
type Colored = (MeshBasicMaterial | MeshStandardMaterial) & { userData: { baseColor?: Color } };

export function createMaterialLook() {
  const byKey = new Map<string, Set<Colored>>();
  const looks = new Map<string, Look>();

  /** Rattache les matériaux de `root` à la clé de matériau `key`. */
  function register(key: string, root: Object3D, look: Look) {
    let set = byKey.get(key);
    if (!set) byKey.set(key, (set = new Set()));
    root.traverse((o) => {
      if (!(o instanceof Mesh)) return;
      for (const m of (Array.isArray(o.material) ? o.material : [o.material]) as Material[]) {
        if (!(m instanceof MeshBasicMaterial || m instanceof MeshStandardMaterial)) continue;
        const c = m as Colored;
        c.userData.baseColor ??= c.color.clone();
        set.add(c);
      }
    });
    apply(key, look);
  }

  function apply(key: string, look: Look) {
    looks.set(key, { ...look });
    const exposure = look.exposure ?? 1;
    for (const m of byKey.get(key) ?? []) {
      m.color.copy(m.userData.baseColor!).multiplyScalar(exposure);
      if (m instanceof MeshStandardMaterial) {
        m.emissive.set(look.emissive ?? '#000000');
        m.emissiveIntensity = look.emissive ? (look.emissiveIntensity ?? 1) : 1;
      }
    }
  }

  return {
    register,
    set: apply,
    /** Réglage actuel d'un matériau (null : matériau inconnu de la scène chargée). */
    get: (key: string): Look | null => (byKey.has(key) ? { exposure: 1, emissive: '#000000', emissiveIntensity: 1, ...looks.get(key) } : null),
  };
}
export type MaterialLook = ReturnType<typeof createMaterialLook>;
