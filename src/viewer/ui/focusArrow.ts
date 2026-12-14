import { CanvasTexture, Mesh, MeshBasicMaterial, PlaneGeometry, SRGBColorSpace, type OrthographicCamera, type PerspectiveCamera, type Scene, type Vector3 } from 'three';

/** Flèche d'origine : noire et pleine (forme « navigation-2 » de Lucide). */
/** Flèche par défaut : « navigation-vertical » de Lucide, remplie en noir. */
export const FOCUS_ARROW_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="#111" stroke="#111" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5.43 20.9a1 1 0 0 1-1.36-1.28l7-17a1 1 0 0 1 1.85 0l7 17a1 1 0 0 1-1.35 1.28l-5.28-2.5a3 3 0 0 0-2.58 0z"/></svg>';

export interface FocusArrowLook {
  /** Icône (SVG) ; absente : la flèche d'origine. */
  svg?: string;
  /** Taille à l'écran (px). */
  sizePx: number;
  /** Contour blanc (px à l'écran). */
  outlinePx: number;
}

const TEX = 256;
const PAD = 40;

/**
 * Vue extérieure : flèche posée à plat au point visé par un clic, orientée dans le sens du
 * déplacement du point de focus. Elle apparaît puis s'efface pendant le trajet de la caméra.
 * Toujours visible (sans test de profondeur), taille constante à l'écran.
 */
export function createFocusArrow(scene: Scene, layer?: number) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = TEX;
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  const mat = new MeshBasicMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false, toneMapped: false, opacity: 0 });
  const geo = new PlaneGeometry(1, 1);
  // À plat : le haut de l'image pointe vers -Z.
  geo.rotateX(-Math.PI / 2);
  const mesh = new Mesh(geo, mat);
  mesh.name = 'focus-arrow';
  mesh.renderOrder = 2000;
  mesh.frustumCulled = false;
  mesh.visible = false;
  if (layer !== undefined) mesh.layers.set(layer);
  scene.add(mesh);

  let drawn = '';
  let look: FocusArrowLook = { sizePx: 44, outlinePx: 3 };
  let anim: { t: number; dur: number } | null = null;

  /** Dessine l'icône, noire, avec un contour blanc (silhouette élargie, quelle que soit l'icône). */
  function draw(l: FocusArrowLook) {
    const svg = (l.svg || FOCUS_ARROW_SVG).replace(/currentColor/g, '#111');
    const key = `${svg}|${l.sizePx}|${l.outlinePx}`;
    if (key === drawn) return;
    drawn = key;
    const a = TEX - 2 * PAD;
    const src = svg.replace(/<svg\b/, `<svg width="${a}" height="${a}"`);
    const img = new Image();
    img.onload = () => {
      if (drawn !== key) return;
      const ctx = canvas.getContext('2d')!;
      ctx.clearRect(0, 0, TEX, TEX);
      // Silhouette blanche de l'icône, décalée tout autour : le contour.
      const sil = document.createElement('canvas');
      sil.width = sil.height = TEX;
      const s = sil.getContext('2d')!;
      s.drawImage(img, PAD, PAD, a, a);
      s.globalCompositeOperation = 'source-in';
      s.fillStyle = '#fff';
      s.fillRect(0, 0, TEX, TEX);
      const r = (l.outlinePx * a) / Math.max(l.sizePx, 1);
      if (r > 0) {
        const steps = 24;
        for (let k = 0; k < steps; k++) {
          const t = (k / steps) * Math.PI * 2;
          ctx.drawImage(sil, Math.cos(t) * r, Math.sin(t) * r);
        }
      }
      ctx.drawImage(img, PAD, PAD, a, a);
      tex.needsUpdate = true;
    };
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(src)}`;
  }

  return {
    /** Pose la flèche en `at`, orientée selon `dir` (x, z), pour `durS` secondes. */
    show(at: Vector3, dir: { x: number; z: number }, durS: number, l: FocusArrowLook) {
      look = l;
      draw(l);
      mesh.position.copy(at);
      mesh.rotation.set(0, Math.atan2(-dir.x, -dir.z), 0);
      mesh.visible = true;
      anim = { t: 0, dur: Math.max(durS, 0.2) };
    },
    hide() {
      anim = null;
      mesh.visible = false;
      mat.opacity = 0;
    },
    /** Chaque image : fondu (entrée sur le premier quart, sortie sur la seconde moitié) et taille. */
    update(dt: number, camera: PerspectiveCamera, viewH: number) {
      if (!anim) return;
      anim.t += dt;
      const u = anim.t / anim.dur;
      if (u >= 1) return this.hide();
      mat.opacity = u < 0.25 ? u / 0.25 : u < 0.5 ? 1 : 1 - (u - 0.5) / 0.5;
      // Taille constante à l'écran : sizePx pour l'icône (l'image a une marge autour).
      const d = camera.position.distanceTo(mesh.position);
      const perPx = (2 * d * Math.tan((camera.fov * Math.PI) / 360)) / Math.max(viewH, 1);
      mesh.scale.setScalar(look.sizePx * perPx * (TEX / (TEX - 2 * PAD)));
    },
    /** Même chose pour une caméra orthogonale (carte) : `viewW` = largeur de la vue en px. */
    updateOrtho(dt: number, camera: OrthographicCamera, viewW: number) {
      if (!anim) return;
      anim.t += dt;
      const u = anim.t / anim.dur;
      if (u >= 1) return this.hide();
      mat.opacity = u < 0.25 ? u / 0.25 : u < 0.5 ? 1 : 1 - (u - 0.5) / 0.5;
      const perPx = (camera.right - camera.left) / camera.zoom / Math.max(viewW, 1);
      mesh.scale.setScalar(look.sizePx * perPx * (TEX / (TEX - 2 * PAD)));
    },
    dispose() {
      scene.remove(mesh);
      geo.dispose();
      mat.dispose();
      tex.dispose();
    },
  };
}
