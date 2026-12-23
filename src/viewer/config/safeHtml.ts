/**
 * Nettoyage des textes riches et des icônes SVG. Sans DOM : le même code sert au serveur
 * (publication, fonctions Cloudflare comprises) et au site.
 *
 * Principe : liste blanche. Rien n'est recopié tel quel : chaque balise permise est réécrite
 * avec ses seuls attributs permis, tout le reste disparaît, et un « < » isolé devient du texte.
 */
const TAG = /<(\/?)([a-z][\w:-]*)((?:[^"'<>]|"[^"]*"|'[^']*')*)>/giy;
const ATTR = /([^\s"'<>/=]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'<>]+))?/g;
/** Balises dont le contenu part avec elles. */
const DROP = new Set(['script', 'style', 'iframe', 'object', 'embed', 'noscript', 'template', 'foreignobject', 'title', 'textarea', 'math']);

type Attrs = (tag: string, name: string, value: string) => string | null;

const quote = (v: string) => v.replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function rewrite(src: string, tags: ReadonlySet<string>, empty: ReadonlySet<string>, attr: Attrs, extra?: (tag: string) => string): string {
  let out = '';
  let i = 0;
  const open: string[] = [];
  while (i < src.length) {
    const lt = src.indexOf('<', i);
    if (lt < 0) return out + src.slice(i).replace(/>/g, '&gt;') + open.reverse().map((t) => `</${t}>`).join('');
    out += src.slice(i, lt).replace(/>/g, '&gt;');
    if (src.startsWith('<!--', lt)) {
      const end = src.indexOf('-->', lt + 4);
      i = end < 0 ? src.length : end + 3;
      continue;
    }
    TAG.lastIndex = lt;
    const m = TAG.exec(src);
    if (!m) {
      out += '&lt;';
      i = lt + 1;
      continue;
    }
    i = TAG.lastIndex;
    const closing = !!m[1];
    const tag = m[2];
    if (!tags.has(tag) && !tags.has(tag.toLowerCase())) {
      if (!closing && DROP.has(tag.toLowerCase()) && !/\/\s*$/.test(m[3])) {
        const end = src.toLowerCase().indexOf(`</${tag.toLowerCase()}`, i);
        const gt = end < 0 ? -1 : src.indexOf('>', end);
        i = gt < 0 ? src.length : gt + 1;
      }
      continue;
    }
    const name = tags.has(tag) ? tag : tag.toLowerCase();
    if (closing) {
      // Fermeture d'une balise ouverte ici seulement (et de celles restées ouvertes dedans).
      const at = open.lastIndexOf(name);
      if (at >= 0) for (const t of open.splice(at).reverse()) out += `</${t}>`;
      continue;
    }
    let attrs = '';
    const seen = new Set<string>();
    for (const a of m[3].matchAll(ATTR)) {
      const raw = a[2] ?? '';
      const kept = seen.has(a[1]) ? null : attr(name, a[1], /^["']/.test(raw) ? raw.slice(1, -1) : raw);
      if (kept === null) continue;
      seen.add(a[1]);
      attrs += ` ${a[1]}="${quote(kept)}"`;
    }
    const alone = empty.has(name) || /\/\s*$/.test(m[3]);
    out += `<${name}${attrs}${extra?.(name) ?? ''}${alone && !empty.has(name) ? '/' : ''}>`;
    if (!alone) open.push(name);
  }
  return out + open.reverse().map((t) => `</${t}>`).join('');
}

const HTML_TAGS = new Set(['p', 'br', 'b', 'strong', 'i', 'em', 'u', 's', 'sub', 'sup', 'small', 'ul', 'ol', 'li', 'a', 'div', 'span', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'code', 'pre', 'hr', 'img']);
const HTML_EMPTY = new Set(['br', 'hr', 'img']);

/** Texte riche : mise en forme, liens http(s) / mail / internes, images du site ou https. */
export function cleanHtml(html: string): string {
  return rewrite(
    html ?? '',
    HTML_TAGS,
    HTML_EMPTY,
    (tag, name, v) => {
      if (tag === 'a' && name === 'href') return /^(https?:\/\/|mailto:|tel:|#|\/(?!\/))/i.test(v) ? v : null;
      if (tag === 'img' && name === 'src') return /^(https:\/\/|\/(?!\/))/i.test(v) ? v : null;
      if (tag === 'img' && (name === 'alt' || ((name === 'width' || name === 'height') && /^\d{1,5}$/.test(v)))) return v;
      if (name === 'style') return /^\s*text-align:\s*(left|right|center|justify);?\s*$/i.test(v) ? v : null;
      return null;
    },
    (tag) => (tag === 'a' ? ' target="_blank" rel="noopener"' : ''),
  );
}

const SVG_TAGS = new Set(['svg', 'g', 'path', 'circle', 'ellipse', 'rect', 'line', 'polyline', 'polygon', 'defs', 'symbol', 'use', 'linearGradient', 'radialGradient', 'stop', 'clipPath', 'mask', 'pattern', 'text', 'tspan']);
/** Attributs de dessin (aucun gestionnaire d'évènement, aucune adresse extérieure). */
const SVG_ATTR = /^(viewBox|preserveAspectRatio|xmlns|xmlns:xlink|version|id|class|role|focusable|aria-[a-z]+|d|points|pathLength|x|y|x1|y1|x2|y2|cx|cy|r|rx|ry|fx|fy|dx|dy|width|height|offset|transform|opacity|color|overflow|display|visibility|fill(-[a-z]+)?|stroke(-[a-z]+)?|stop-[a-z]+|clip-[a-z]+|clipPathUnits|mask(Units|ContentUnits)?|gradient(Units|Transform)|pattern(Units|ContentUnits|Transform)|spreadMethod|vector-effect|shape-rendering|text-[a-z]+|font-[a-z]+|letter-spacing|dominant-baseline|style|href|xlink:href)$/;

/** Icône SVG seule, 20 000 caractères au plus ; chaîne vide si ce n'en est pas une. */
export function cleanSvgMarkup(markup: string): string {
  const m = /<svg[\s>][\s\S]*<\/svg>/i.exec(markup ?? '');
  if (!m || m[0].length > 20000) return '';
  return rewrite(m[0], SVG_TAGS, new Set(), (_tag, name, v) => {
    if (!SVG_ATTR.test(name)) return null;
    if (name === 'href' || name === 'xlink:href') return /^#[\w-]+$/.test(v) ? v : null;
    // url(…) : seulement vers un élément du même SVG ; pas de CSS échappé ni importé.
    if (/url\s*\(/i.test(v) && !/^(?:(?!url\s*\()[\s\S]|url\(\s*#[\w-]+\s*\))*$/i.test(v)) return null;
    if (name === 'style' && /[\\@]|expression|javascript/i.test(v)) return null;
    return v;
  });
}
