import { Color, MathUtils, Object3D, OrthographicCamera, SRGBColorSpace, Spherical, Vector3, WebGLRenderTarget, type Scene, type WebGLRenderer } from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { MinimapCamera } from '../config/design';

/** Distance de la caméra au point visé : la projection est orthogonale, elle ne change pas l'image. */
const DIST = 400;

/**
 * Caméra de capture de la mini-carte (onglet Interface › Mini-carte) : orthogonale, de
 * dessus ou de biais (isométrique). L'aperçu montre sa vue, réglable à la souris (glisser :
 * tourner, clic droit : déplacer, molette : cadrer) ; la capture ne dessine que les objets
 * cochés (ni interface, ni repères, ni ciel) et renvoie l'image avec son calage (matrice
 * vue × projection), qui place exactement la caméra de la visite sur l'image.
 */
export function createMinimapCapture(o: {
  renderer: WebGLRenderer;
  scene: Scene;
  dom: HTMLElement;
  /** Racines des objets de l'outliner, par identifiant. */
  roots: () => Map<string, Object3D>;
  /** Carte IGN affichée (pour la capture), ou null. */
  ign: () => Object3D | null;
}) {
  const cam = new OrthographicCamera(-1, 1, 1, -1, 1, DIST * 4);
  const ctl = new OrbitControls(cam, o.dom);
  ctl.enabled = false;
  ctl.screenSpacePanning = true;
  ctl.minPolarAngle = 0.0001;
  ctl.maxPolarAngle = MathUtils.degToRad(89);
  let def: MinimapCamera | null = null;
  let objects: string[] | undefined;
  let onChange: ((c: MinimapCamera) => void) | null = null;
  let syncing = false;
  const aspect = () => Math.max(o.dom.clientWidth, 1) / Math.max(o.dom.clientHeight, 1);

  function frame(a = aspect()) {
    if (!def) return;
    const hw = def.width / 2;
    cam.left = -hw;
    cam.right = hw;
    cam.top = hw / a;
    cam.bottom = -hw / a;
    cam.zoom = 1;
    cam.updateProjectionMatrix();
  }
  function place() {
    if (!def) return;
    syncing = true;
    const t = new Vector3(...def.target);
    const s = new Spherical(DIST, MathUtils.degToRad(90 - Math.min(def.elevation, 89.99)), MathUtils.degToRad(def.azimuth));
    cam.position.setFromSpherical(s).add(t);
    cam.up.set(0, 1, 0);
    ctl.target.copy(t);
    frame();
    ctl.update();
    syncing = false;
  }
  // Geste dans l'aperçu : la caméra modifiée revient en réglages (largeur, angles, point visé).
  ctl.addEventListener('change', () => {
    if (syncing || !def) return;
    const off = cam.position.clone().sub(ctl.target);
    const s = new Spherical().setFromVector3(off);
    def = {
      target: [ctl.target.x, ctl.target.y, ctl.target.z],
      azimuth: Math.round(MathUtils.radToDeg(s.theta) * 10) / 10,
      elevation: Math.round((90 - MathUtils.radToDeg(s.phi)) * 10) / 10,
      width: Math.max(1, def.width / cam.zoom),
    };
    frame();
    onChange?.(def);
  });

  /** Rendu limité aux objets cochés : le reste (ciel, repères, interface 3D) est masqué le temps du rendu. */
  function isolated(draw: () => void) {
    const scene = o.scene;
    const saved = new Map<Object3D, boolean>();
    const set = (x: Object3D, v: boolean) => {
      if (!saved.has(x)) saved.set(x, x.visible);
      x.visible = v;
    };
    const roots = o.roots();
    const keep = new Set<Object3D>();
    for (const [id, r] of roots) if (!objects || objects.includes(id)) keep.add(r);
    const ign = objects?.includes('ign') ? o.ign() : null;
    if (ign) keep.add(ign);
    const isLight = (x: Object3D) => {
      let l = false;
      x.traverse((y) => {
        if ((y as { isLight?: boolean }).isLight) l = true;
      });
      return l;
    };
    // Haut de la scène : seuls le moteur des splats, les lumières et les branches qui
    // mènent à un objet gardé restent visibles.
    const ancestors = new Set<Object3D>();
    for (const r of keep) for (let p = r.parent; p && p !== scene; p = p.parent) ancestors.add(p);
    for (const c of scene.children) {
      if (keep.has(c) || ancestors.has(c)) set(c, true);
      else if (c.name === 'spark' || isLight(c)) continue;
      else set(c, false);
    }
    // Sous un ancêtre commun (scène posée sur la carte) : les objets non cochés sont masqués.
    for (const r of roots.values()) if (!keep.has(r) && r.parent && ancestors.has(r.parent)) set(r, false);
    for (const r of keep) set(r, true);
    const bg = scene.background;
    scene.background = null;
    try {
      draw();
    } finally {
      scene.background = bg;
      for (const [x, v] of saved) x.visible = v;
    }
  }

  return {
    camera: cam,
    get active() {
      return ctl.enabled;
    },
    /** Aperçu par la caméra de capture ; ses gestes renvoient les réglages. */
    start(c: MinimapCamera, objs: string[] | undefined, change: (c: MinimapCamera) => void) {
      def = { ...c };
      objects = objs;
      onChange = change;
      ctl.enabled = true;
      place();
    },
    /** Réglages changés dans le panneau. */
    set(c: MinimapCamera, objs: string[] | undefined) {
      objects = objs;
      if (def && JSON.stringify(c) === JSON.stringify(def)) return;
      def = { ...c };
      place();
    },
    stop() {
      ctl.enabled = false;
      def = null;
      onChange = null;
    },
    /** Une image de l'aperçu (boucle de rendu). */
    render() {
      frame();
      isolated(() => o.renderer.render(o.scene, cam));
    },
    /** Capture : image (grand côté `px`) aux proportions de l'aperçu, et son calage. */
    async capture(px = 2048): Promise<{ blob: Blob; matrix: number[]; width: number; height: number }> {
      if (!def) throw new Error('Caméra de la mini-carte non réglée');
      const a = aspect();
      const w = Math.round(a >= 1 ? px : px * a);
      const h = Math.round(a >= 1 ? px / a : px);
      frame(a);
      cam.updateMatrixWorld();
      const rt = new WebGLRenderTarget(w, h, { samples: 4 });
      rt.texture.colorSpace = SRGBColorSpace;
      const r = o.renderer;
      const prevTarget = r.getRenderTarget();
      const prevColor = r.getClearColor(new Color());
      const prevAlpha = r.getClearAlpha();
      const pixels = new Uint8Array(w * h * 4);
      try {
        r.setRenderTarget(rt);
        r.setClearColor(0x0d0d0d, 1);
        r.clear();
        isolated(() => r.render(o.scene, cam));
        r.readRenderTargetPixels(rt, 0, 0, w, h, pixels);
      } finally {
        r.setRenderTarget(prevTarget);
        r.setClearColor(prevColor, prevAlpha);
        rt.dispose();
      }
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const img = new ImageData(w, h);
      // Pixels lus de bas en haut : image retournée, opaque.
      for (let y = 0; y < h; y++) img.data.set(pixels.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4);
      for (let i = 3; i < img.data.length; i += 4) img.data[i] = 255;
      canvas.getContext('2d')!.putImageData(img, 0, 0);
      const blob = await new Promise<Blob>((ok, ko) => canvas.toBlob((b) => (b ? ok(b) : ko(new Error('Image non créée'))), 'image/webp', 0.9));
      const matrix = cam.projectionMatrix.clone().multiply(cam.matrixWorldInverse).toArray();
      return { blob, matrix: matrix.map((x) => Math.round(x * 1e7) / 1e7), width: w, height: h };
    },
    dispose() {
      ctl.dispose();
    },
  };
}
export type MinimapCapture = ReturnType<typeof createMinimapCapture>;
