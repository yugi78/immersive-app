/**
 * Colonne « contenu » : la fiche d'une œuvre en texte, dans l'ordre de ses blocs.
 *
 *   - un bloc par paragraphe, séparés par une ligne vide ;
 *   - une image : une ligne seule « ![légende](chemin) » ;
 *   - un texte : du HTML simple (gras, italique, souligné, listes, liens) ou du texte
 *     brut (un retour à la ligne devient un saut de ligne).
 *
 * L'export d'une fiche puis sa relecture redonnent exactement les mêmes blocs. Le HTML
 * venu de la source est nettoyé : seules les balises de mise en forme sont gardées.
 */
import type { ContentBlock } from '../../src/viewer/config/types.ts';

const IMAGE = /^!\[((?:\\.|[^\]\\])*)\]\((\S+)\)$/;
const escAlt = (s: string) => s.replace(/\\/g, '\\\\').replace(/\]/g, '\\]');
const unescAlt = (s: string) => s.replace(/\\(.)/g, '$1');

export function blocksToText(blocks: ContentBlock[]): string {
  return blocks
    .map((b) => (b.type === 'image' ? `![${escAlt(b.alt ?? '')}](${b.src})` : b.html.replace(/\r?\n/g, '<br>')))
    .join('\n\n');
}

export function textToBlocks(text: string): ContentBlock[] {
  return text
    .replace(/\r\n?/g, '\n')
    .split(/\n[ \t]*\n/)
    .map((chunk) => chunk.trim())
    .filter(Boolean)
    .map((chunk): ContentBlock => {
      const img = IMAGE.exec(chunk);
      if (img) return { type: 'image', src: img[2], alt: unescAlt(img[1]) };
      if (/<\/?[a-z][^>]*>/i.test(chunk)) return { type: 'text', html: cleanHtml(chunk) };
      return { type: 'text', html: escapeText(chunk).replace(/\n/g, '<br>') };
    });
}

const escapeText = (s: string) => s.replace(/&(?![a-z]+;|#\d+;)/gi, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const ALLOWED = new Set(['p', 'br', 'div', 'span', 'b', 'strong', 'i', 'em', 'u', 's', 'ul', 'ol', 'li', 'a']);
const SAFE_HREF = /^(https?:\/\/|mailto:|\/|#)/i;

/**
 * HTML gardé : balises de mise en forme, liens http(s), relatifs ou mailto ; tout le reste
 * (scripts, styles, attributs, gestionnaires d'évènements) est retiré. Le HTML déjà propre
 * (celui du back-office) ressort inchangé.
 */
export function cleanHtml(html: string): string {
  const src = html.replace(/<(script|style|iframe|object)[\s\S]*?<\/\1\s*>/gi, '').replace(/<!--[\s\S]*?-->/g, '');
  let out = '';
  let i = 0;
  const tag = /<(\/?)([a-z][a-z0-9]*)\b([^<>]*)>/gi;
  for (let m = tag.exec(src); m; m = tag.exec(src)) {
    out += escapeText(src.slice(i, m.index));
    i = m.index + m[0].length;
    const [, close, rawName, attrs] = m;
    const name = rawName.toLowerCase();
    if (!ALLOWED.has(name)) continue;
    if (close) {
      out += `</${name}>`;
      continue;
    }
    if (name !== 'a') {
      out += name === 'br' ? '<br>' : `<${name}>`;
      continue;
    }
    // Lien : href sûr, target et rel gardés, dans leur ordre d'origine.
    const kept: string[] = [];
    for (const a of attrs.matchAll(/([a-z-]+)\s*=\s*"([^"]*)"/gi)) {
      const k = a[1].toLowerCase();
      if ((k === 'href' && SAFE_HREF.test(a[2])) || k === 'target' || k === 'rel') kept.push(`${k}="${a[2]}"`);
    }
    out += kept.length ? `<a ${kept.join(' ')}>` : '<a>';
  }
  return out + escapeText(src.slice(i));
}
