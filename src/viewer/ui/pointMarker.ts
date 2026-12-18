import { cleanSvg, type DesignConfig } from '../config/design';
import type { PointMarker } from '../config/types';

/** Encre lisible sur une couleur (#rrggbb) : noire sur fond clair, blanche sinon. */
function inkOn(hex: string) {
  const n = parseInt(hex.slice(1), 16);
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const l = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  return l > 0.4 ? '#111111' : '#ffffff';
}

/**
 * Apparence d'un point (œuvre, point d'intérêt) : couleur du design (variable --pv-c-<id> :
 * changer la couleur dans les styles change tous les points qui l'utilisent) et icône. Le
 * centre du point ne bouge pas (le rond grandit autour) : son placement reste exact.
 */
export function applyMarker(el: HTMLElement, m: PointMarker | undefined, design: DesignConfig | undefined) {
  const c = m?.color ? design?.colors.find((x) => x.id === m.color) : undefined;
  const hex = c && /^#[0-9a-f]{6}$/i.test(c.value) ? c.value : null;
  el.classList.toggle('has-color', !!hex);
  if (c && hex) {
    el.style.setProperty('--pt-c', `var(--pv-c-${c.id.replace(/[^\w-]/g, '')}, ${hex})`);
    el.style.setProperty('--pt-ink', inkOn(hex));
  } else {
    el.style.removeProperty('--pt-c');
    el.style.removeProperty('--pt-ink');
  }
  const svg = m?.icon ? cleanSvg(m.icon) : '';
  el.classList.toggle('has-icon', !!svg);
  let i = el.querySelector<HTMLElement>(':scope > .pv-pt-icon');
  if (svg) {
    if (!i) {
      i = document.createElement('span');
      i.className = 'pv-pt-icon';
      i.setAttribute('aria-hidden', 'true');
      el.prepend(i);
    }
    if (i.dataset.svg !== svg) {
      i.innerHTML = svg;
      i.dataset.svg = svg;
    }
  } else i?.remove();
}
