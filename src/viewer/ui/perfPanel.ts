import { PointLight, type Object3D, type Scene, type WebGLRenderer } from 'three';
import type { PostCompare } from '../config/post';

/**
 * PANNEAU DE DIAGNOSTIC (adresse `?perf`, en ligne aussi) : images par seconde en direct et
 * interrupteurs pour couper un à un les éléments lourds, pour trouver ce qui coûte sur un
 * appareil donné. Rien n'est enregistré : un rechargement remet tout comme avant.
 */

export type PerfHooks = {
  renderer: WebGLRenderer;
  scene: Scene;
  /** Objets de la scène : identifiant, nom, racine (null : pas chargé). */
  objects: { id: string; name: string; root: () => Object3D | null }[];
  post: {
    setCompare(p: Partial<PostCompare>): void;
    setBypass(on: boolean): void;
    set(p: Record<string, unknown>): void;
    readonly settings: { atmoEnabled: boolean; haloEnabled: boolean; bloomEnabled: boolean; aoEnabled: boolean; quality: string };
    stats(): Record<string, unknown>;
  };
  /** Ciel procédural affiché (sinon fond uni) / recalcul du ciel et de sa lumière. */
  sky: { mesh: Object3D | null };
  probes: { off(on: boolean): void };
  shadows: { off(on: boolean): void };
  dof: { off(on: boolean): void };
  /** Densité de pixels du rendu (le redimensionnement suit). */
  setPixelRatio(r: number): void;
};

type Toggle = { id: string; label: string; group: string; note?: string; set(off: boolean): void; each?: (off: boolean) => void };

export function createPerfPanel(container: HTMLElement, h: PerfHooks) {
  /** Éléments coupés. */
  const off = new Set<string>();
  /** Ciel : recalcul figé (lu par le viewer à chaque image). */
  const state = { skyFrozen: false };
  const toggles: Toggle[] = [];
  const add = (t: Toggle) => toggles.push(t);

  // Objets de la scène (ville, maquette, scan…) : masqués tant qu'ils sont coupés.
  const saved = new Map<string, boolean>();
  for (const o of h.objects)
    add({
      id: `obj:${o.id}`,
      label: o.name,
      group: 'Objets',
      set: () => {},
      each: (isOff) => {
        const r = o.root();
        if (!r) return;
        if (isOff) {
          if (!saved.has(o.id)) saved.set(o.id, r.visible);
          r.visible = false;
        } else if (saved.has(o.id)) {
          r.visible = saved.get(o.id)!;
          saved.delete(o.id);
        }
      },
    });

  const cmp = (key: keyof PostCompare) => (isOff: boolean) => h.post.setCompare({ [key]: isOff });
  const s = h.post.settings;
  add({ id: 'sky', label: 'Ciel (shader) affiché', group: 'Ciel et lumière', note: 'coupé : fond sans ciel', set: () => {}, each: (isOff) => { if (isOff && h.sky.mesh) h.sky.mesh.visible = false; } });
  add({ id: 'skyBake', label: 'Ciel recalculé (nuages, lumière du ciel)', group: 'Ciel et lumière', note: 'coupé : figé', set: (isOff) => (state.skyFrozen = isOff) });
  add({ id: 'probes', label: 'Sondes de lumière', group: 'Ciel et lumière', set: (isOff) => h.probes.off(isOff) });
  add({ id: 'shadows', label: 'Ombre du soleil', group: 'Ciel et lumière', set: (isOff) => h.shadows.off(isOff) });
  add({
    id: 'lamps',
    label: 'Lumières ponctuelles',
    group: 'Ciel et lumière',
    set: () => {},
    each: (isOff) => h.scene.traverse((x) => { if (x instanceof PointLight) x.visible = !isOff; }),
  });
  add({ id: 'post', label: 'Post-traitement (tout)', group: 'Effets', note: 'coupé : rendu direct', set: (isOff) => h.post.setBypass(isOff) });
  add({ id: 'atmo', label: 'Atmosphère', group: 'Effets', note: s.atmoEnabled ? undefined : 'non activée dans le contenu', set: cmp('atmo') });
  add({ id: 'atmoShafts', label: 'Rais de soleil', group: 'Effets', set: cmp('atmoShafts') });
  add({ id: 'atmoProbes', label: 'Lumière des sondes dans l’air', group: 'Effets', set: cmp('atmoProbes') });
  add({ id: 'halos', label: 'Halos des lumières', group: 'Effets', note: s.haloEnabled ? undefined : 'non activés dans le contenu', set: cmp('halos') });
  add({ id: 'bloom', label: 'Bloom', group: 'Effets', note: s.bloomEnabled ? undefined : 'non activé dans le contenu', set: cmp('bloom') });
  add({ id: 'ao', label: 'Occlusion ambiante', group: 'Effets', note: s.aoEnabled ? undefined : 'non activée dans le contenu', set: cmp('ao') });
  add({ id: 'dof', label: 'Flou de profondeur', group: 'Effets', set: (isOff) => h.dof.off(isOff) });

  // ---- Interface ------------------------------------------------------------------------
  const el = document.createElement('div');
  el.className = 'pv-perf';
  el.innerHTML = `
    <style>
      .pv-perf { position: fixed; top: 8px; left: 8px; z-index: 99999; max-height: min(70vh, calc(100% - 16px)); overflow: auto; width: min(300px, calc(100vw - 16px));
        background: rgba(18, 18, 20, 0.86); color: #f1f3f5; font: 12px/1.35 system-ui, sans-serif; border-radius: 10px; padding: 8px 10px;
        -webkit-backdrop-filter: blur(6px); backdrop-filter: blur(6px); touch-action: pan-y; }
      .pv-perf b { font-size: 20px; font-variant-numeric: tabular-nums; }
      .pv-perf .pv-perf__ms { font-variant-numeric: tabular-nums; opacity: .85; }
      .pv-perf .pv-perf__info { opacity: .6; font-size: 11px; margin: 2px 0 4px; word-break: break-word; }
      .pv-perf h4 { margin: 8px 0 2px; font-size: 11px; text-transform: uppercase; letter-spacing: .04em; opacity: .65; }
      .pv-perf label { display: flex; align-items: center; gap: 8px; padding: 5px 0; cursor: pointer; }
      .pv-perf input { width: 18px; height: 18px; margin: 0; flex: none; }
      .pv-perf small { opacity: .55; }
      .pv-perf button, .pv-perf select { font: inherit; color: inherit; background: #2b2d31; border: 1px solid #45474d; border-radius: 6px; padding: 4px 8px; }
      .pv-perf .pv-perf__row { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; margin-top: 4px; }
      .pv-perf.is-min .pv-perf__body, .pv-perf.is-min .pv-perf__info { display: none; }
    </style>
    <div class="pv-perf__row" style="justify-content: space-between; margin: 0">
      <span><b class="pv-perf__fps">–</b> i/s <span class="pv-perf__ms"></span></span>
      <button type="button" class="pv-perf__min">Réduire</button>
    </div>
    <div class="pv-perf__info"></div>
    <div class="pv-perf__body"></div>`;
  container.appendChild(el);
  // Petit écran : réduit au départ (la ligne des images par seconde seule).
  const startMin = window.innerWidth < 600;
  if (startMin) el.classList.add('is-min');
  const fpsEl = el.querySelector('.pv-perf__fps') as HTMLElement;
  const msEl = el.querySelector('.pv-perf__ms') as HTMLElement;
  const info = el.querySelector('.pv-perf__info') as HTMLElement;
  const body = el.querySelector('.pv-perf__body') as HTMLElement;
  const minBtn = el.querySelector('.pv-perf__min') as HTMLButtonElement;
  if (startMin) minBtn.textContent = 'Ouvrir';
  minBtn.onclick = () => {
    el.classList.toggle('is-min');
    minBtn.textContent = el.classList.contains('is-min') ? 'Ouvrir' : 'Réduire';
  };
  // Les gestes sur le panneau ne font pas tourner la scène.
  for (const ev of ['pointerdown', 'wheel', 'touchstart'] as const) el.addEventListener(ev, (e) => e.stopPropagation(), { passive: true });

  // Résolution et qualité.
  const dpr = window.devicePixelRatio || 1;
  const res = document.createElement('div');
  res.innerHTML = `<h4>Résolution</h4>`;
  const row = document.createElement('div');
  row.className = 'pv-perf__row';
  const sel = document.createElement('select');
  const current = h.renderer.getPixelRatio();
  const ratios = [...new Set([0.5, 0.75, 1, 1.5, 2, Math.min(dpr, 3), current].map((x) => Math.round(x * 100) / 100))].filter((x) => x <= Math.max(dpr, current)).sort((a, b) => a - b);
  for (const r of ratios) {
    const o = document.createElement('option');
    o.value = String(r);
    o.textContent = `${r} px / point${r === current ? ' (actuel)' : ''}${r === dpr ? ' (écran)' : ''}`;
    o.selected = r === current;
    sel.appendChild(o);
  }
  sel.onchange = () => h.setPixelRatio(Number(sel.value));
  const lowLabel = document.createElement('label');
  lowLabel.innerHTML = `<input type="checkbox"> Qualité basse (effets)`;
  const lowBox = lowLabel.querySelector('input')!;
  lowBox.checked = h.post.settings.quality === 'low';
  const quality0 = h.post.settings.quality;
  lowBox.onchange = () => h.post.set({ quality: lowBox.checked ? 'low' : quality0 === 'low' ? 'high' : quality0 });
  row.append(sel);
  res.append(row, lowLabel);
  body.appendChild(res);

  let group = '';
  for (const t of toggles) {
    if (t.group !== group) {
      group = t.group;
      const g = document.createElement('h4');
      g.textContent = group;
      body.appendChild(g);
    }
    const l = document.createElement('label');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = true;
    box.onchange = () => {
      const isOff = !box.checked;
      if (isOff) off.add(t.id);
      else off.delete(t.id);
      t.set(isOff);
      t.each?.(isOff);
    };
    const txt = document.createElement('span');
    txt.textContent = t.label;
    if (t.note) {
      const n = document.createElement('small');
      n.textContent = ` (${t.note})`;
      txt.appendChild(n);
    }
    l.append(box, txt);
    body.appendChild(l);
  }
  const allRow = document.createElement('div');
  allRow.className = 'pv-perf__row';
  const all = (on: boolean) => {
    for (const box of body.querySelectorAll<HTMLInputElement>('label input[type=checkbox]')) {
      if (box === lowBox || box.checked === on) continue;
      box.checked = on;
      box.dispatchEvent(new Event('change'));
    }
  };
  const bOn = document.createElement('button');
  bOn.type = 'button';
  bOn.textContent = 'Tout activer';
  bOn.onclick = () => all(true);
  const bOff = document.createElement('button');
  bOff.type = 'button';
  bOff.textContent = 'Tout couper';
  bOff.onclick = () => all(false);
  allRow.append(bOn, bOff);
  body.appendChild(allRow);

  // Matériel (nom du GPU si le navigateur le donne).
  const gl = h.renderer.getContext();
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  const gpu = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : '';

  // ---- Mesure -----------------------------------------------------------------------------
  let last = performance.now();
  let frames = 0;
  let worst = 0;
  let sum = 0;
  let shown = last;
  const size = { w: 0, h: 0 };
  return {
    /** Ciel figé : le viewer saute le recalcul du ciel. */
    get skyFrozen() {
      return state.skyFrozen;
    },
    /** À chaque image (avant le rendu) : réapplique les coupures et compte l'image. */
    tick() {
      for (const t of toggles) if (t.each && off.has(t.id)) t.each(true);
      const now = performance.now();
      const dt = now - last;
      last = now;
      frames++;
      sum += dt;
      worst = Math.max(worst, dt);
      if (now - shown >= 500) {
        const fps = (frames * 1000) / (now - shown);
        fpsEl.textContent = fps.toFixed(0);
        fpsEl.style.color = fps >= 50 ? '#8ce99a' : fps >= 30 ? '#ffd43b' : '#ff8787';
        msEl.textContent = `· ${(sum / frames).toFixed(1)} ms · pire ${worst.toFixed(0)} ms`;
        const c = h.renderer.domElement;
        if (c.width !== size.w || c.height !== size.h || !info.textContent) {
          size.w = c.width;
          size.h = c.height;
          info.textContent = `${c.width}×${c.height} px · ${h.renderer.getPixelRatio()} px/pt${gpu ? ` · ${gpu}` : ''}`;
        }
        frames = 0;
        sum = 0;
        worst = 0;
        shown = now;
      }
    },
    dispose() {
      el.remove();
    },
  };
}
