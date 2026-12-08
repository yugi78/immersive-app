import { PointLight, type Object3D, type Scene, type WebGLRenderer } from 'three';
import type { PostCompare } from '../config/post';
import { perfCounts } from '../perfCount';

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
  /** Nuages de splats (absent : aucun) : splats affichés, détail (1 : réglage de l'appareil). */
  splats?: { stats(): { active: number } | null; setDetail(scale: number): void };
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
      .pv-perf canvas { display: block; width: 100%; height: 44px; margin-top: 4px; border-radius: 4px; background: rgba(255,255,255,.05); }
      .pv-perf .pv-perf__log { font-size: 11px; font-variant-numeric: tabular-nums; white-space: pre-wrap; opacity: .9; }
    </style>
    <div class="pv-perf__row" style="justify-content: space-between; margin: 0">
      <span><b class="pv-perf__fps">–</b> i/s <span class="pv-perf__ms"></span></span>
      <button type="button" class="pv-perf__min">Réduire</button>
    </div>
    <canvas class="pv-perf__graph" width="300" height="44"></canvas>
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
  const graph = el.querySelector('.pv-perf__graph') as HTMLCanvasElement;
  const g2 = graph.getContext('2d')!;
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
  // Nuages de splats : nombre de splats affichés par image (budget choisi par Spark × détail).
  if (h.splats) {
    const sRow = document.createElement('div');
    sRow.className = 'pv-perf__row';
    const dSel = document.createElement('select');
    for (const d of [0.25, 0.5, 0.75, 1, 1.5, 2]) {
      const o = document.createElement('option');
      o.value = String(d);
      o.textContent = `Détail des splats × ${d}`;
      o.selected = d === 1;
      dSel.appendChild(o);
    }
    const splats = h.splats;
    dSel.onchange = () => splats.setDetail(Number(dSel.value));
    sRow.append(dSel);
    res.append(sRow);
  }
  body.appendChild(res);

  // Saccades : images lentes et calculs ponctuels tombés dessus (ou juste avant).
  const jank = document.createElement('div');
  jank.innerHTML = `<h4>Saccades</h4><div class="pv-perf__log pv-perf__rate"></div><div class="pv-perf__log pv-perf__jank" style="margin-top:4px">Aucune image lente pour l’instant.</div>`;
  const rateEl = jank.querySelector('.pv-perf__rate') as HTMLElement;
  const jankEl = jank.querySelector('.pv-perf__jank') as HTMLElement;
  const clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.textContent = 'Effacer';
  clearBtn.style.marginTop = '4px';
  clearBtn.onclick = () => {
    jankLog.length = 0;
    jankEl.textContent = 'Aucune image lente pour l’instant.';
  };
  jank.append(clearBtn);
  body.appendChild(jank);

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
  /** Temps des dernières images (ms) et temps de calcul JavaScript de chacune. */
  const HIST = 150;
  const hist = new Float32Array(HIST);
  const work = new Float32Array(HIST);
  let head = 0;
  let frameStart = 0;
  let workSum = 0;
  /** Compteurs : image précédente, il y a deux images, début de la seconde affichée. */
  let prevSnap = new Map<string, number>();
  let prev2Snap = new Map<string, number>();
  let rateSnap = new Map<string, number>();
  let rateAt = last;
  const jankLog: string[] = [];
  const snap = () => {
    const m = new Map(perfCounts());
    m.set('Shader compilé', h.renderer.info.programs?.length ?? 0);
    return m;
  };
  const diff = (a: Map<string, number>, b: Map<string, number>) => {
    const out: string[] = [];
    for (const [k, v] of a) {
      const d = v - (b.get(k) ?? 0);
      if (d > 0) out.push(d > 1 ? `${k} ×${d}` : k);
    }
    return out;
  };
  function draw() {
    const W = graph.width;
    const H = graph.height;
    const scale = H / 66; // échelle : 0 à 66 ms
    g2.clearRect(0, 0, W, H);
    g2.fillStyle = 'rgba(255,255,255,.25)';
    for (const ms of [16.7, 33.3]) g2.fillRect(0, H - ms * scale, W, 1);
    const bw = W / HIST;
    for (let i = 0; i < HIST; i++) {
      const k = (head + i) % HIST;
      const v = hist[k];
      if (!v) continue;
      g2.fillStyle = v > 50 ? '#ff8787' : v > 25 ? '#ffd43b' : '#8ce99a';
      const hh = Math.min(v * scale, H);
      g2.fillRect(i * bw, H - hh, Math.max(bw - 0.5, 1), hh);
      g2.fillStyle = 'rgba(116,192,252,.9)';
      const wh = Math.min(work[k] * scale, H);
      g2.fillRect(i * bw, H - wh, Math.max(bw - 0.5, 1), Math.max(wh, 0));
    }
  }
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
      frameStart = now;
      // Image lente : plus de 50 ms, ou plus du double de la moyenne de la seconde passée.
      const cur = snap();
      const avg = frames ? sum / frames : 16.7;
      if (dt > 50 || (frames > 10 && dt > 2.2 * avg && dt > 25)) {
        const what = diff(cur, prev2Snap);
        const t = new Date();
        const hms = `${String(t.getMinutes()).padStart(2, '0')}:${String(t.getSeconds()).padStart(2, '0')}`;
        jankLog.unshift(`${hms}  ${dt.toFixed(0)} ms (calcul JS ${work[head].toFixed(0)} ms) : ${what.length ? what.join(', ') : 'rien de repéré (carte graphique ou navigateur)'}`);
        jankLog.length = Math.min(jankLog.length, 8);
        jankEl.textContent = jankLog.join('\n');
      }
      prev2Snap = prevSnap;
      prevSnap = cur;
      hist[head] = dt;
      head = (head + 1) % HIST;
      work[head] = 0;
      frames++;
      sum += dt;
      worst = Math.max(worst, dt);
      if (now - shown >= 500) {
        const fps = (frames * 1000) / (now - shown);
        fpsEl.textContent = fps.toFixed(0);
        fpsEl.style.color = fps >= 50 ? '#8ce99a' : fps >= 30 ? '#ffd43b' : '#ff8787';
        msEl.textContent = `· ${(sum / frames).toFixed(1)} ms · pire ${worst.toFixed(0)} ms · JS ${(workSum / frames).toFixed(1)} ms`;
        draw();
        // Calculs ponctuels par seconde.
        const per = (now - rateAt) / 1000;
        const rates: string[] = [];
        for (const [k, v] of cur) {
          const d = v - (rateSnap.get(k) ?? 0);
          if (d > 0) rates.push(`${k} : ${(d / per).toFixed(1)}/s`);
        }
        rateEl.textContent = rates.length ? rates.join('\n') : 'Aucun calcul ponctuel en ce moment.';
        rateSnap = cur;
        rateAt = now;
        const c = h.renderer.domElement;
        if (c.width !== size.w || c.height !== size.h || !info.textContent) {
          size.w = c.width;
          size.h = c.height;
          info.textContent = `${c.width}×${c.height} px · ${h.renderer.getPixelRatio()} px/pt${gpu ? ` · ${gpu}` : ''}`;
        }
        const st = h.splats?.stats();
        if (st) msEl.textContent += ` · ${(st.active / 1e6).toFixed(2)} M splats`;
        frames = 0;
        sum = 0;
        workSum = 0;
        worst = 0;
        shown = now;
      }
    },
    /** Fin de l'image (après le rendu) : temps de calcul JavaScript de l'image. */
    done() {
      const w = performance.now() - frameStart;
      work[head] = w;
      workSum += w;
    },
    dispose() {
      el.remove();
    },
  };
}
