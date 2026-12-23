/**
 * Préfixe un chemin absolu de `public/` (« /models/x.glb ») par la base du site
 * (`base` dans astro.config.mjs, ex. « /pantheon » sur GitHub Pages). Les URL
 * de scene.json restent écrites depuis la racine, sans connaître la base.
 */
export function withBase(url: string): string {
  if (!url.startsWith('/') || url.startsWith('//')) return url;
  return import.meta.env.BASE_URL.replace(/\/$/, '') + url;
}

/**
 * Petites copies des images d'un projet, faites par integrations/mini-images.ts :
 * - pastille : point d'œuvre, repère de la frise ;
 * - carte : vignette, carte d'œuvre, bulle ;
 * - fiche : image d'une fiche (l'original s'ouvre en grand).
 * `outside` : le plus petit côté atteint la taille (une image panoramique est recadrée à
 * l'affichage, elle resterait floue si on ne comptait que sa largeur).
 */
export const MINI_SIZES = {
  pastille: { width: 192, height: 192, fit: 'outside' },
  carte: { width: 640, height: 480, fit: 'outside' },
  fiche: { width: 1600, height: 1600, fit: 'inside' },
} as const;
export type MiniSize = keyof typeof MINI_SIZES;

const MEDIA = /^(.*\/projects\/[a-z0-9][a-z0-9-]*\/media\/)([^/?#]+\.(?:webp|jpe?g|png|avif))$/i;
/** Adresse de la petite copie ; inchangée si l'image n'est pas dans media/ d'un projet. */
export function mini(url: string, size: MiniSize): string {
  const m = MEDIA.exec(url);
  return m ? `${m[1]}mini/${size}/${m[2]}.webp` : url;
}
const MINI = /^(.*\/projects\/([a-z0-9][a-z0-9-]*)\/media\/)mini\/(pastille|carte|fiche)\/([^/?#]+\.(?:webp|jpe?g|png|avif))\.webp$/i;
/** Adresse de l'originale. */
export const original = (url: string) => url.replace(MINI, '$1$4');
/** Projet, taille et fichier demandés (null : pas une petite copie). */
export function parseMini(path: string): { slug: string; size: MiniSize; file: string } | null {
  const m = MINI.exec(path);
  if (!m) return null;
  try {
    const file = decodeURIComponent(m[4]);
    return /[\\/]/.test(file) ? null : { slug: m[2], size: m[3] as MiniSize, file };
  } catch {
    return null;
  }
}
