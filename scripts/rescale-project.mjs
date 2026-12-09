#!/usr/bin/env node
/**
 * REMISE À L'ÉCHELLE D'UN PROJET : multiplie par un facteur tout ce qui est en unités de la
 * scène (positions, échelles des objets, distances), dans projects/<projet>/scene.json et
 * content.json, autour du point (0, 0, 0).
 *
 *   node scripts/rescale-project.mjs <projet> [facteur]
 *
 * Sans facteur : l'échelle du géoréférencement (geo.scale), pour qu'une unité de la scène
 * vaille un mètre ; la géo-origine reste juste (geo.scale divisé par le facteur, même point
 * Lambert 93 pour chaque point de la scène). Une copie des deux fichiers est gardée à côté
 * (*.avant-echelle-<date>.bak).
 *
 * Restent tels quels : rotations, angles, durées, couleurs, réglages à l'écran, la hauteur
 * des yeux et la vitesse de la marche (déjà pensées en mètres), le rayon de la carte IGN
 * (en mètres Lambert), la portée de la caméra.
 */
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [project, arg] = process.argv.slice(2);
if (!project) {
  console.error('Usage : node scripts/rescale-project.mjs <projet> [facteur]');
  process.exit(1);
}
const dir = join('projects', project);
const scenePath = join(dir, 'scene.json');
const contentPath = join(dir, 'content.json');
const scene = JSON.parse(readFileSync(scenePath, 'utf8'));
const content = JSON.parse(readFileSync(contentPath, 'utf8'));

const f = arg ? Number(arg) : scene.geo?.scale;
if (!Number.isFinite(f) || f <= 0) {
  console.error('Facteur introuvable : donnez-le, ou géoréférencez la scène (geo.scale).');
  process.exit(1);
}
if (Math.abs(f - 1) < 1e-9) {
  console.log('Facteur 1 : rien à faire.');
  process.exit(0);
}

const round = (v) => Math.round(v * 1e4) / 1e4;
const mul = (v, k = f) => (typeof v === 'number' ? round(v * k) : v);
const vec = (p) => (Array.isArray(p) && p.length === 3 && p.every((n) => typeof n === 'number') ? p.map((n) => mul(n)) : p);
const vecs = (a) => (Array.isArray(a) ? a.map(vec) : a);
const rings = (a) => (Array.isArray(a) ? a.map(vecs) : a);
/** Multiplie les champs nommés d'un objet (s'ils existent). */
const fields = (o, keys, k = f) => {
  if (!o) return;
  for (const key of keys) if (typeof o[key] === 'number') o[key] = mul(o[key], k);
};
const zones = (list) => {
  for (const z of list ?? []) {
    z.outline = vecs(z.outline);
    if (z.holes) z.holes = rings(z.holes);
  }
};

// ---- scene.json ---------------------------------------------------------------------------
for (const o of scene.objects ?? []) {
  if (o.transform) {
    o.transform.position = vec(o.transform.position);
    if (Array.isArray(o.transform.scale)) o.transform.scale = o.transform.scale.map((n) => mul(n));
  }
  // Points de recalage : source dans le repère de l'objet (inchangée), cible dans la scène.
  for (const p of o.align?.pairs ?? []) if (p.target) p.target = vec(p.target);
}
const L = scene.lighting;
for (const l of L?.pointLights ?? []) {
  l.position = vec(l.position);
  fields(l, ['range']);
  // Même éclairement aux mêmes endroits (affaiblissement en 1/d²).
  if (typeof l.intensity === 'number' && (l.decay ?? 2) > 0) l.intensity = mul(l.intensity, f ** (l.decay ?? 2));
}
for (const t of L?.timelines ?? []) for (const k of t.keys ?? []) fields(k.values?.render, ['mistStart', 'mistEnd']);
zones(scene.navigation?.zones);
if (scene.geo) {
  scene.geo.scale = Math.round((scene.geo.scale / f) * 1e6) / 1e6;
  for (const p of scene.geo.pairs ?? []) if (p.source) p.source = vec(p.source);
  if (scene.geo.map) {
    fields(scene.geo.map, ['offset']);
    zones(scene.geo.map.cut);
  }
}

// ---- content.json -------------------------------------------------------------------------
const sc = content.scenario ?? {};
fields(sc.intro, ['startHeightAboveGround', 'startDistance']);
if (sc.intro?.waypoints) sc.intro.waypoints = vecs(sc.intro.waypoints);
if (sc.intro?.look) sc.intro.look = vec(sc.intro.look);
for (const s of sc.loop?.shots ?? []) for (const p of s.points ?? []) Object.assign(p, { position: vec(p.position), target: vec(p.target) });
fields(sc.orbit, ['minDistance', 'maxDistance', 'groundMargin']);
fields(sc.orbit?.start, ['distance']);
if (sc.orbit?.start?.target) sc.orbit.start.target = vec(sc.orbit.start.target);
for (const p of Object.values(sc.passages ?? {})) {
  if (p.waypoints) p.waypoints = vecs(p.waypoints);
  if (p.look) p.look = vec(p.look);
}
for (const z of sc.motion?.zones ?? []) {
  if (z.outline) z.outline = vecs(z.outline);
  if (z.center) z.center = vec(z.center);
  fields(z, ['radius']);
}
if (sc.walk?.start) {
  sc.walk.start.position = vec(sc.walk.start.position);
  if (sc.walk.start.look) sc.walk.start.look = vec(sc.walk.start.look);
}
fields(content.focus, ['heightOffset', 'offsetX', 'offsetZ']);
for (const p of content.cutaway?.presets ?? []) {
  fields(p, ['radius', 'feather', 'fadeStartDistance', 'fadeEndDistance', 'cameraRadius', 'height', 'width', 'depth']);
  if (p.center) p.center = vec(p.center);
}
fields(content.mist, ['startDistance', 'endDistance']);
fields(content.dof, ['focusDistance', 'focusRange']);
if (content.tour) {
  fields(content.tour, ['loopSpeed']);
  if (content.tour.hub?.position) content.tour.hub.position = vec(content.tour.hub.position);
  for (const w of content.tour.works ?? []) {
    w.focus = vec(w.focus);
    w.cameraPoints = vecs(w.cameraPoints);
    if (w.bounds) {
      w.bounds.center = vec(w.bounds.center);
      w.bounds.size = vec(w.bounds.size);
    }
  }
}
for (const v of content.ui?.map?.views ?? []) {
  v.center = vec(v.center);
  fields(v, ['width', 'height']);
}
const post = content.post;
fields(post, ['aoRadius', 'atmoHeight', 'atmoMaxDistance', 'haloRadius']);
// Densités et affaiblissement « par unité de longueur » : divisés.
if (post) for (const k of ['atmoDensity', 'atmoFalloff', 'haloDensity']) if (typeof post[k] === 'number') post[k] = Math.round((post[k] / f) * 1e7) / 1e7;

// ---- Écriture -----------------------------------------------------------------------------
const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '');
copyFileSync(scenePath, `${scenePath}.avant-echelle-${stamp}.bak`);
copyFileSync(contentPath, `${contentPath}.avant-echelle-${stamp}.bak`);
writeFileSync(scenePath, JSON.stringify(scene, null, 2) + '\n');
writeFileSync(contentPath, JSON.stringify(content, null, 2) + '\n');
console.log(`Projet « ${project} » remis à l'échelle × ${f}. Copies : *.avant-echelle-${stamp}.bak`);
if (scene.geo) console.log(`geo.scale : ${scene.geo.scale}`);
