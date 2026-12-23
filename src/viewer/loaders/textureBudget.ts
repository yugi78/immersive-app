import type { CompressedTexture, Material, Mesh, Object3D, Texture } from 'three';

/**
 * MÉMOIRE DES TEXTURES (mobile), pour tout projet et tout format d'image.
 * Une texture 8192 × 8192 pèse ≈ 90 Mo compressée (KTX2) et ≈ 360 Mo sinon (JPEG, WebP : la
 * carte graphique la garde décodée). Safari ferme la page bien avant ce que le modèle demande.
 * 1. aucune texture au-delà de `side` pixels ;
 * 2. toutes ensemble sous `totalMB` : la plus lourde est divisée par deux, puis la suivante…
 */
export const MOBILE_TEXTURES = { side: 4096, totalMB: 192 };
/** Côté en dessous duquel une texture n'est plus réduite. */
const FLOOR = 1024;

type Sized = { width: number; height: number };
const side = (t: Texture) => Math.max((t.image as Sized).width, (t.image as Sized).height);

/** Poids sur la carte graphique (octets), niveaux réduits compris. */
export function textureBytes(t: Texture): number {
  if ((t as CompressedTexture).isCompressedTexture) return ((t as CompressedTexture).mipmaps ?? []).reduce((a, m) => a + ((m.data as ArrayBufferView | null)?.byteLength ?? 0), 0);
  const i = t.image as Sized;
  return i.width * i.height * 4 * (t.generateMipmaps ? 4 / 3 : 1);
}

function texturesOf(roots: Object3D[]): Texture[] {
  // Une même image partagée par plusieurs textures n'est comptée (et réduite) qu'une fois.
  const found = new Map<unknown, Texture>();
  for (const root of roots)
    root.traverse((o) => {
      for (const m of ([] as (Material | undefined)[]).concat((o as Mesh).material))
        for (const v of m ? Object.values(m) : []) {
          const t = v as Texture | null;
          if (!t?.isTexture || !(t.image as Sized | null)?.width || (t as { isDataTexture?: boolean }).isDataTexture) continue;
          found.set((t as CompressedTexture).isCompressedTexture ? t : t.source, t);
        }
    });
  return [...found.values()];
}

/** Réduit une texture à `max` pixels de côté au plus ; faux si c'est impossible. */
async function reduce(t: Texture, max: number): Promise<boolean> {
  if (side(t) <= max) return true;
  const c = t as CompressedTexture;
  if (c.isCompressedTexture) {
    // Compressée : ses plus grands niveaux sont retirés.
    const levels = c.mipmaps ?? [];
    let skip = 0;
    while (skip < levels.length - 1 && Math.max(levels[skip].width, levels[skip].height) > max) skip++;
    if (!skip) return false;
    c.mipmaps = levels.slice(skip);
    c.image = { width: c.mipmaps[0].width, height: c.mipmaps[0].height } as CompressedTexture['image'];
  } else {
    const img = t.image as ImageBitmap;
    const k = max / side(t);
    const w = Math.max(1, Math.round(img.width * k));
    const h = Math.max(1, Math.round(img.height * k));
    try {
      t.image = await createImageBitmap(img, { resizeWidth: w, resizeHeight: h, resizeQuality: 'high', premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    } catch {
      return false;
    }
    // Image d'origine rendue tout de suite (sinon elle attend le ramasse-miettes).
    img.close?.();
  }
  t.needsUpdate = true;
  return true;
}

export async function fitTextures(roots: Object3D[], limit: typeof MOBILE_TEXTURES) {
  const list = texturesOf(roots);
  for (const t of list) await reduce(t, limit.side);
  const stuck = new Set<Texture>();
  for (;;) {
    const total = list.reduce((a, t) => a + textureBytes(t), 0);
    if (total <= limit.totalMB * 1e6) return total;
    const big = list.filter((t) => !stuck.has(t) && side(t) > FLOOR).sort((a, b) => textureBytes(b) - textureBytes(a))[0];
    if (!big) return total;
    if (!(await reduce(big, Math.max(FLOOR, Math.ceil(side(big) / 2))))) stuck.add(big);
  }
}
