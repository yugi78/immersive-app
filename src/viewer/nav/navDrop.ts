import { BufferGeometry, DoubleSide, Float32BufferAttribute, Mesh, MeshBasicMaterial, PlaneGeometry, Raycaster, RingGeometry, ShaderMaterial, Vector2, type OrthographicCamera, type PerspectiveCamera, type Scene } from 'three';
import type { NavMesh, P3 } from './navmesh';

/**
 * Dépose du bonhomme (vue extérieure, carte) : la vue s'assombrit (noir à 50 %), les zones de
 * marche s'éclairent en bleu transparent par-dessus tout, et un anneau montre où le
 * bonhomme se posera. La visée se fait sur les triangles des zones (rien d'autre).
 */
export function createNavDrop(o: { scene: Scene; camera: () => PerspectiveCamera | OrthographicCamera; dom: HTMLElement; nav: () => NavMesh | null; /** Calque aussi rendu par la carte. */ mapLayer?: number }) {
  // Voile noir plein écran (coordonnées d'écran directes).
  const veil = new Mesh(
    new PlaneGeometry(2, 2),
    new ShaderMaterial({
      uniforms: { uA: { value: 0 } },
      vertexShader: 'void main(){ gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: 'uniform float uA; void main(){ gl_FragColor = vec4(0.0, 0.0, 0.0, uA); }',
      transparent: true,
      depthTest: false,
      depthWrite: false,
    }),
  );
  veil.frustumCulled = false;
  veil.renderOrder = 2000;
  const zoneMat = new MeshBasicMaterial({ color: '#3d8bff', transparent: true, opacity: 0, depthTest: false, depthWrite: false, side: DoubleSide });
  const zones = new Mesh(new BufferGeometry(), zoneMat);
  zones.frustumCulled = false;
  zones.renderOrder = 2001;
  const ringMat = new MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0, depthTest: false, depthWrite: false, side: DoubleSide });
  const ring = new Mesh(new RingGeometry(0.9, 1.25, 48), ringMat);
  ring.rotation.x = -Math.PI / 2;
  ring.renderOrder = 2002;
  ring.visible = false;
  veil.visible = zones.visible = false;
  // Aussi dans la carte (sa caméra ne rend que ses calques).
  if (o.mapLayer != null) for (const m of [veil, zones, ring]) m.layers.enable(o.mapLayer);
  o.scene.add(veil, zones, ring);

  let navKey: NavMesh | null = null;
  /** Triangles des zones, relevés de 5 cm (visée et affichage). */
  function syncZones() {
    const nav = o.nav();
    if (nav === navKey) return;
    navKey = nav;
    const g = new BufferGeometry();
    if (nav) {
      const { verts, tris } = nav.geometry();
      const pos: number[] = [];
      for (const t of tris) for (const i of t) pos.push(verts[i][0], verts[i][1] + 0.05, verts[i][2]);
      g.setAttribute('position', new Float32BufferAttribute(pos, 3));
      g.computeBoundingSphere();
    }
    zones.geometry.dispose();
    zones.geometry = g;
  }

  let on = false;
  let amount = 0;
  const ray = new Raycaster();
  const ndc = new Vector2();
  /** Point des zones sous le pointeur (coordonnées écran), ou null. */
  function pick(x: number, y: number): P3 | null {
    const r = o.dom.getBoundingClientRect();
    return pickNdc(new Vector2(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1));
  }
  /** Point des zones sous un point de l'écran (coordonnées normalisées), ou null. */
  function pickNdc(at: Vector2): P3 | null {
    syncZones();
    const nav = o.nav();
    if (!nav) return null;
    ndc.copy(at);
    ray.setFromCamera(ndc, o.camera());
    const hit = ray.intersectObject(zones, false)[0];
    if (!hit) return null;
    return nav.closest(hit.point.x, hit.point.z)?.p ?? null;
  }
  return {
    pickNdc,
    /** Affiche ou retire le voile et les zones (fondu). */
    show(v: boolean) {
      on = v;
      if (v) syncZones();
      if (!v) ring.visible = false;
    },
    get shown() {
      return on;
    },
    /** Survol : l'anneau suit le point visé ; renvoie s'il y a une zone sous le pointeur. */
    hover(x: number, y: number) {
      const p = pick(x, y);
      ring.visible = on && !!p;
      if (p) {
        ring.position.set(p[0], p[1] + 0.08, p[2]);
        // Taille à l'écran à peu près constante, quelle que soit la distance (carte : selon
        // son échelle, l'anneau fait environ 30 px).
        const cam = o.camera();
        if ('isOrthographicCamera' in cam) {
          const perPx = (cam.right - cam.left) / cam.zoom / Math.max(o.dom.clientWidth, 1);
          ring.scale.setScalar(Math.max(0.2, (perPx * 15) / 1.25));
        } else ring.scale.setScalar(Math.max(1, cam.position.distanceTo(ring.position) / 40));
      }
      return !!p;
    },
    pick,
    update(dt: number) {
      amount += ((on ? 1 : 0) - amount) * (1 - Math.exp(-dt * 10));
      if (!on && amount < 0.01) amount = 0;
      veil.visible = zones.visible = amount > 0;
      (veil.material as ShaderMaterial).uniforms.uA.value = 0.5 * amount;
      zoneMat.opacity = 0.45 * amount;
      ringMat.opacity = 0.95 * amount;
    },
  };
}
export type NavDrop = ReturnType<typeof createNavDrop>;
