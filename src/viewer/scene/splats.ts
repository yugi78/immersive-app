import { Group, MathUtils, type Scene, type WebGLRenderer } from 'three';
import { SparkRenderer, SplatMesh } from '@sparkjsdev/spark';
import type { SplatObject } from '../config/scene-model';

/**
 * NUAGES DE SPLATS GAUSSIENS (Spark 2). Un seul rendu Spark pour toute la scène ; chaque
 * objet « splat » de scene.json devient un SplatMesh sous une racine (outliner, visibilité).
 * - .rad : arbre de niveaux de détail chargé par morceaux selon la vue (seuls les morceaux
 *   utiles sont téléchargés) ; .spz / .ply : fichier entier.
 * - Budget par image : nombre de splats affichés choisi par Spark selon l'appareil
 *   (≈ 1 à 1,5 million sur mobile, 2,5 millions sur ordinateur), multiplié par `detail`.
 * - Mobile : pas de splats plus petits que 2 px (invisibles, mais coûteux), détail réduit
 *   sur les bords de l'écran et derrière la caméra (réglages de l'ancienne carte).
 * La lumière des splats est celle de la capture : ombre, sondes et heure ne s'y appliquent pas.
 */
export type SplatsOptions = {
  renderer: WebGLRenderer;
  scene: Scene;
  objects: SplatObject[];
  mobile: boolean;
  /** URL depuis la racine du site (préfixée par la base). */
  url: (file: string) => string;
  onProgress?: (ratio: number) => void;
};

export function createSplats(o: SplatsOptions) {
  const roots = new Map<string, Group>();
  const meshes = new Map<string, SplatMesh>();
  if (!o.objects.length) return { roots, meshes, ready: Promise.resolve(), stats: () => null, setDetail() {}, setEnabled() {}, dispose() {} };

  const spark = new SparkRenderer({
    renderer: o.renderer,
    // Pas de splats sous 2 px sur mobile (1 px sur ordinateur) : gain net, différence invisible.
    lodRenderScale: o.mobile ? 2 : 1,
    // Détail plein au centre (30°), réduit jusqu'aux bords (75°) puis derrière la caméra.
    coneFov0: 30,
    coneFov: 75,
    coneFoveate: 0.4,
    behindFoveate: 0.03,
  });
  spark.name = 'spark';
  o.scene.add(spark);

  const progress = new Map<string, number>();
  const report = () => o.onProgress?.([...progress.values()].reduce((a, b) => a + b, 0) / Math.max(progress.size, 1));
  const ready: Promise<void>[] = [];
  for (const obj of o.objects) {
    const root = new Group();
    root.name = obj.id;
    if (obj.transform) {
      root.position.fromArray(obj.transform.position);
      root.rotation.set(...(obj.transform.rotation.map((d) => MathUtils.degToRad(d)) as [number, number, number]), 'XYZ');
      root.scale.fromArray(obj.transform.scale);
    }
    if (obj.visible === false) root.visible = false;
    const paged = obj.paged ?? obj.file.toLowerCase().endsWith('.rad');
    progress.set(obj.id, 0);
    const mesh = new SplatMesh({
      url: o.url(obj.file),
      paged,
      // Pointage (œuvres, sol) : les splats presque transparents sont ignorés.
      raycastable: true,
      onProgress: (e: ProgressEvent) => {
        if (e.lengthComputable && e.total) progress.set(obj.id, e.loaded / e.total);
        report();
      },
    });
    mesh.name = `${obj.id}:splats`;
    root.add(mesh);
    o.scene.add(root);
    roots.set(obj.id, root);
    meshes.set(obj.id, mesh);
    ready.push(
      mesh.initialized.then(
        () => {
          progress.set(obj.id, 1);
          report();
        },
        (err: unknown) => {
          progress.set(obj.id, 1);
          report();
          console.error(`[splats] ${obj.id} : chargement impossible (${obj.file})`, err);
        },
      ),
    );
  }

  return {
    /** Racine de chaque objet splat (identifiant → groupe). */
    roots,
    meshes,
    /** Fichiers d'index chargés (un .rad continue ensuite à charger ses morceaux selon la vue). */
    ready: Promise.all(ready).then(() => {}),
    /** Splats affichés à la dernière image. */
    stats: () => ({ active: spark.activeSplats }),
    /** Détail (1 : réglage de l'appareil ; 0,5 : moitié moins de splats par image). */
    setDetail(scale: number) {
      spark.lodSplatScale = scale;
    },
    /** Nuages affichés (mode « splat ») ou masqués (mode « mesh ») ; visibilité par objet gardée. */
    setEnabled(on: boolean) {
      spark.visible = on;
      for (const m of meshes.values()) m.visible = on;
    },
    dispose() {
      for (const m of meshes.values()) m.dispose();
      for (const r of roots.values()) r.removeFromParent();
      spark.removeFromParent();
      spark.dispose?.();
    },
  };
}
export type Splats = ReturnType<typeof createSplats>;
