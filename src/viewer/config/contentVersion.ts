/**
 * Empreinte du contenu publié (content.json) : le back-office envoie celle du contenu qu'il a
 * ouvert ; si le fichier a changé depuis, la publication est refusée au lieu d'effacer le
 * travail publié entre-temps. Indépendante de la mise en forme et des fins de ligne.
 */
export function contentVersion(content: string | object): string {
  const text = JSON.stringify(typeof content === 'string' ? JSON.parse(content) : content);
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (b >>> 0).toString(16).padStart(8, '0') + (a >>> 0).toString(16).padStart(8, '0');
}

/** Refus commun au serveur local et à l'espace client. */
export const CONFLICT = 'Le contenu a été publié depuis un autre onglet ou un autre appareil après l’ouverture de cette page.';

/** Le contenu ouvert par le back-office (`base`) est-il encore celui du fichier ? */
export const isStale = (current: string | object, params: URLSearchParams) => params.get('force') !== '1' && params.get('base') !== contentVersion(current);
